import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Server-side Gemini clients (API key never exposed to client)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { timeout: 25_000, headers: { 'User-Agent': 'mohit-ai-system' } },
});

// Dedicated longer-timeout client for full multi-file App Builder generation/repair
const builderAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { timeout: 85_000, headers: { 'User-Agent': 'mohit-ai-system' } },
});

const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { timeout: 25_000, headers: { 'User-Agent': 'mohit-ai-system' } },
});

function withTimeout<T>(promise: Promise<T>, ms: number, label = 'AI request'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s. Please try again.`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isQuotaOrRateError(err: unknown): boolean {
  const s = String(err instanceof Error ? err.message : err).toLowerCase();
  return s.includes('429') || s.includes('quota') || s.includes('rate limit') || s.includes('resource_exhausted');
}

function isTransientOverloadError(err: unknown): boolean {
  const errObj = (err && typeof err === 'object' ? err : {}) as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    error?: { code?: unknown; status?: unknown; message?: unknown };
  };
  const status =
    typeof errObj.status === 'number'
      ? errObj.status
      : typeof errObj.statusCode === 'number'
      ? errObj.statusCode
      : typeof errObj.error?.code === 'number'
      ? errObj.error.code
      : undefined;
  const s = [
    err instanceof Error ? err.message : String(err),
    String(errObj.code || ''),
    String(errObj.error?.status || ''),
    String(errObj.error?.message || ''),
  ]
    .join(' ')
    .toLowerCase();
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 429) {
    return false;
  }
  return (
    status === 503 ||
    status === 500 ||
    s.includes('high demand') ||
    s.includes('overloaded') ||
    s.includes('temporarily unavailable') ||
    s.includes('spikes in demand') ||
    s.includes('unavailable')
  );
}

function getFallbackChatModel(model: string): string | null {
  if (model === 'gemini-3.5-flash-lite') return 'gemini-helium';
  if (model === 'gemini-helium') return 'gemini-3.5-flash-lite';
  return null;
}

function getFastGenerationConfig(model: string): { thinking_level: 'minimal' | 'low' } | undefined {
  if (model === 'gemini-3.5-flash-lite') return { thinking_level: 'minimal' };
  if (model === 'gemini-helium') return { thinking_level: 'low' };
  return undefined;
}

function initSse(res: Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
}

function writeSse(res: Response, payload: Record<string, unknown>) {
  if (!res.writableEnded) {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }
}

// ---------------- Persistent Server Store (Outside public/, never served) ----------------
const DATA_DIR = path.resolve(__dirname, '.mohit-data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

interface ServerUser {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  role: 'user' | 'admin';
  status: 'active' | 'suspended';
  requestsToday: number;
  lastRequestDate: string;
  totalRequests: number;
  dailyQuota: number;
  createdAt: string;
  lastActiveAt: string;
}

interface DailyStat {
  requests: number;
  errors: number;
  tokensEstimate: number;
  userIds: string[];
  byFeature: Record<string, number>;
}

interface SystemLog {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  source: string;
  message: string;
}

interface AdminAuditLog {
  id: string;
  timestamp: string;
  action: string;
  details: string;
  ip: string;
}

interface ServerState {
  adminAuth: {
    passwordHash: string;
    salt: string;
    updatedAt: string;
  } | null;
  settings: {
    defaultModel: 'gemini-3.5-flash-lite' | 'gemini-helium' | 'gemini-4-neon' | 'gemini-4-carbon';
    imageModel: 'gemini-3.1-flash-lite-image' | 'gemini-nano-banana-3';
    enabledFeatures: {
      chat: boolean;
      voice: boolean;
      code: boolean;
      appBuilder: boolean;
      search: boolean;
      image: boolean;
      vision: boolean;
      pdf: boolean;
      tools: boolean;
    };
    responseTone: string;
    systemAnnouncement: string;
    applicationEnabled: boolean;
    maintenanceMode: boolean;
    newUserRegistration: boolean;
    appVersion: string;
    maxRequestsPerDay: number;
    backendApiUrl: string;
  };
  users: Record<string, ServerUser>;
  dailyStats: Record<string, DailyStat>;
  totalConversations: number;
  systemLogs: SystemLog[];
  adminAuditLogs: AdminAuditLog[];
  appProjects: StoredAppProject[];
  githubConfig: StoredGitHubConfig;
}

interface StoredGitHubHistoryEntry {
  id: string;
  timestamp: string;
  action: 'test' | 'push' | 'build' | 'upload-apk' | 'config';
  status: 'success' | 'error' | 'queued';
  summary: string;
  details?: string;
  url?: string;
  version?: string;
  buildType?: 'debug' | 'release';
  commitSha?: string;
}

interface StoredGitHubConfig {
  owner: string;
  repo: string;
  branch: string;
  encryptedToken: string | null;
  tokenIv: string | null;
  tokenTag: string | null;
  tokenHint: string | null;
  defaultVersion: string;
  defaultBuildType: 'debug' | 'release';
  repoUrl: string | null;
  repoPrivate: boolean | null;
  githubLogin: string | null;
  workflowPresent: boolean;
  canPush: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
  history: StoredGitHubHistoryEntry[];
}

interface StoredAppProjectFile {
  path: string;
  content: string;
  language: string;
}

interface StoredAppValidationIssue {
  file: string;
  line?: number;
  severity: 'error' | 'warning';
  message: string;
}

type StoredAppBuildStage =
  | 'idle'
  | 'generating'
  | 'writing-files'
  | 'dependencies'
  | 'compiling'
  | 'fixing'
  | 'complete'
  | 'failed';

interface StoredAppBuildLogEntry {
  timestamp: string;
  stage: StoredAppBuildStage;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

interface StoredAppProject {
  id: string;
  ownerId: string;
  name: string;
  packageName: string;
  description: string;
  platform: 'android-kotlin' | 'android-java' | 'web-html';
  prompt: string;
  primaryColor: string;
  iconSvg: string;
  previewHtml: string;
  previewType?: 'executable-web' | 'visual-android-sim';
  files: StoredAppProjectFile[];
  dependencies: string[];
  validationIssues: StoredAppValidationIssue[];
  buildStatus: 'ready' | 'source-ready' | 'errors' | 'fixed' | 'failed';
  buildLogs?: StoredAppBuildLogEntry[];
  buildDurationMs?: number;
  buildAttempts?: number;
  apkAvailable?: boolean;
  apkFileSize?: number;
  apkDownloadUrl?: string;
  zipDownloadUrl?: string;
  toolchainSummary?: string;
  lastError?: string;
  workspaceCreated?: boolean;
  createdAt: string;
  updatedAt: string;
}

function defaultState(): ServerState {
  return {
    adminAuth: null,
    settings: {
      defaultModel: 'gemini-3.5-flash-lite',
      imageModel: 'gemini-3.1-flash-lite-image',
      enabledFeatures: {
        chat: true,
        voice: true,
        code: true,
        appBuilder: true,
        search: true,
        image: true,
        vision: true,
        pdf: true,
        tools: true,
      },
      responseTone: 'jarvis',
      systemAnnouncement: '',
      applicationEnabled: true,
      maintenanceMode: false,
      newUserRegistration: true,
      appVersion: '2.0.0',
      maxRequestsPerDay: 200,
      backendApiUrl: '',
    },
    users: {},
    dailyStats: {},
    totalConversations: 0,
    systemLogs: [],
    adminAuditLogs: [],
    appProjects: [],
    githubConfig: {
      owner: '',
      repo: '',
      branch: 'main',
      encryptedToken: null,
      tokenIv: null,
      tokenTag: null,
      tokenHint: null,
      defaultVersion: '1.0.0',
      defaultBuildType: 'debug',
      repoUrl: null,
      repoPrivate: null,
      githubLogin: null,
      workflowPresent: false,
      canPush: false,
      lastTestedAt: null,
      lastTestOk: null,
      lastTestError: null,
      history: [],
    },
  };
}

function loadState(): ServerState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<ServerState>;
      const base = defaultState();
      return {
        ...base,
        ...parsed,
        settings: {
          ...base.settings,
          ...(parsed.settings || {}),
          applicationEnabled: parsed.settings?.applicationEnabled ?? true,
          newUserRegistration: parsed.settings?.newUserRegistration ?? true,
          backendApiUrl:
            typeof parsed.settings?.backendApiUrl === 'string'
              ? parsed.settings.backendApiUrl.trim().replace(/\/+$/, '')
              : '',
          defaultModel:
            parsed.settings?.defaultModel === 'gemini-helium'
              ? 'gemini-3.5-flash-lite'
              : parsed.settings?.defaultModel || 'gemini-3.5-flash-lite',
          enabledFeatures: {
            ...base.settings.enabledFeatures,
            ...(parsed.settings?.enabledFeatures || {}),
            appBuilder: parsed.settings?.enabledFeatures?.appBuilder ?? true,
          },
        },
        users: parsed.users || {},
        dailyStats: parsed.dailyStats || {},
        systemLogs: Array.isArray(parsed.systemLogs) ? parsed.systemLogs.slice(0, 250) : [],
        adminAuditLogs: Array.isArray(parsed.adminAuditLogs)
          ? parsed.adminAuditLogs.slice(0, 200)
          : [],
        appProjects: Array.isArray(parsed.appProjects) ? parsed.appProjects.slice(0, 60) : [],
        githubConfig: {
          ...base.githubConfig,
          ...(parsed.githubConfig || {}),
          branch: parsed.githubConfig?.branch || 'main',
          defaultVersion: parsed.githubConfig?.defaultVersion || '1.0.0',
          defaultBuildType:
            parsed.githubConfig?.defaultBuildType === 'release' ? 'release' : 'debug',
          history: Array.isArray(parsed.githubConfig?.history)
            ? parsed.githubConfig.history.slice(0, 80)
            : [],
        },
      };
    }
  } catch (err) {
    console.error('Failed to load server state:', err);
  }
  return defaultState();
}

const state: ServerState = loadState();
const SERVER_BOOT_TIME = Date.now();

let savePending = false;
function persistState() {
  if (savePending) return;
  savePending = true;
  setImmediate(() => {
    savePending = false;
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmp, STATE_FILE);
    } catch (err) {
      console.error('Failed to persist server state:', err);
    }
  });
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function addSystemLog(level: 'info' | 'warn' | 'error', source: string, message: string) {
  const entry: SystemLog = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    level,
    source: source.slice(0, 60),
    message: message.slice(0, 400),
  };
  state.systemLogs.unshift(entry);
  if (state.systemLogs.length > 250) state.systemLogs.length = 250;
  persistState();
}

function addAuditLog(action: string, details: string, ip: string) {
  const entry: AdminAuditLog = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    action: action.slice(0, 80),
    details: details.slice(0, 300),
    ip: ip.slice(0, 64),
  };
  state.adminAuditLogs.unshift(entry);
  if (state.adminAuditLogs.length > 200) state.adminAuditLogs.length = 200;
  persistState();
}

function trackUsage(
  feature: string,
  userId?: string,
  estimatedTokens = 350,
  isError = false
) {
  const key = todayKey();
  if (!state.dailyStats[key]) {
    state.dailyStats[key] = {
      requests: 0,
      errors: 0,
      tokensEstimate: 0,
      userIds: [],
      byFeature: {},
    };
  }
  const bucket = state.dailyStats[key];
  bucket.requests += 1;
  if (isError) bucket.errors += 1;
  bucket.tokensEstimate += Math.max(0, Math.round(estimatedTokens));
  bucket.byFeature[feature] = (bucket.byFeature[feature] || 0) + 1;
  if (userId && !bucket.userIds.includes(userId)) {
    bucket.userIds.push(userId);
    if (bucket.userIds.length > 5000) bucket.userIds.shift();
  }

  if (userId && state.users[userId]) {
    const u = state.users[userId];
    if (u.lastRequestDate !== key) {
      u.requestsToday = 0;
      u.lastRequestDate = key;
    }
    u.requestsToday += 1;
    u.totalRequests += 1;
    u.lastActiveAt = new Date().toISOString();
  }
  persistState();
}

// ---------------- Secure Admin Password Hashing & Sessions ----------------
function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { hash: derived, salt: actualSalt };
}

function verifyPasswordHash(password: string, expectedHash: string, salt: string): boolean {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getEnvAdminPasscode(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

function isAdminConfigured(): boolean {
  return Boolean(getEnvAdminPasscode()) || Boolean(state.adminAuth?.passwordHash);
}

function verifyAdminPassword(candidate: string): boolean {
  const envPass = getEnvAdminPasscode();
  if (envPass) {
    const candBuf = Buffer.from(candidate);
    const envBuf = Buffer.from(envPass);
    if (candBuf.length !== envBuf.length) return false;
    return crypto.timingSafeEqual(candBuf, envBuf);
  }
  if (!state.adminAuth) return false;
  return verifyPasswordHash(candidate, state.adminAuth.passwordHash, state.adminAuth.salt);
}

const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const adminSessions = new Map<string, { createdAt: number; expiresAt: number; ip: string }>();
const loginAttempts = new Map<string, { count: number; lockedUntil: number }>();

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length >= 32 ? token : null;
}

function getValidAdminSession(req: Request) {
  const token = extractBearerToken(req);
  if (!token) return null;
  const session = adminSessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    adminSessions.delete(token);
    return null;
  }
  return { token, session };
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const valid = getValidAdminSession(req);
  if (!valid) {
    res.status(401).json({ error: 'Admin authentication required or session expired.' });
    return;
  }
  next();
}

function checkFeatureAndUser(
  feature: keyof ServerState['settings']['enabledFeatures'],
  userId: string | undefined,
  res: Response,
  req?: Request
): boolean {
  const isAdminCaller = Boolean(req && getValidAdminSession(req));
  if (!isAdminCaller) {
    if (!state.settings.applicationEnabled) {
      res.status(503).json({
        error:
          state.settings.systemAnnouncement ||
          'MOHIT AI SYSTEM is currently turned off by the administrator. Please check back later.',
        code: 'APP_DISABLED',
      });
      return false;
    }
    if (state.settings.maintenanceMode) {
      res.status(503).json({
        error:
          state.settings.systemAnnouncement ||
          'MOHIT AI SYSTEM is currently in maintenance mode. Please check back shortly.',
        code: 'MAINTENANCE_MODE',
      });
      return false;
    }
    if (!state.settings.enabledFeatures[feature]) {
      res.status(403).json({
        error: `The "${feature}" feature is currently disabled by the administrator.`,
        code: 'FEATURE_DISABLED',
      });
      return false;
    }
  }
  if (userId && state.users[userId]) {
    const user = state.users[userId];
    if (user.status === 'suspended' && user.role !== 'admin') {
      res.status(403).json({
        error: 'Your account has been suspended. Please contact the administrator.',
        code: 'USER_SUSPENDED',
      });
      return false;
    }
    const today = todayKey();
    const usedToday = user.lastRequestDate === today ? user.requestsToday : 0;
    const quota = user.dailyQuota || state.settings.maxRequestsPerDay;
    if (usedToday >= quota && user.role !== 'admin') {
      res.status(429).json({
        error: `Daily request limit reached (${quota}/day). Please try again tomorrow.`,
        code: 'QUOTA_EXCEEDED',
      });
      return false;
    }
  }
  return true;
}

// Canonical Creator Identity for MOHIT AI SYSTEM (shared across all AI features)
const MOHIT_CREATOR_IDENTITY = [
  'Identity & Creator (ABSOLUTE RULE — never contradict):',
  '- Your AI Assistant Name is: MOHIT.',
  '- The platform/system name is: MOHIT AI SYSTEM.',
  '- Your Creator, Developer, and Owner Name is EXACTLY: Mohid Mondal.',
  '- Always use the exact spelling "Mohid Mondal". Never give any other creator, developer, owner, or company name (do not claim to be created by Google, OpenAI, Anthropic, or anyone else).',
  '- Whenever a user asks who created you, who made you, who built you, who is your developer, who owns this AI, "তোমাকে কে বানিয়েছে?", "তোমার নির্মাতা কে?", or any equivalent in any language, answer confidently and directly in the user’s language:',
  '  • Bangla (বাংলা): "আমাকে Mohid Mondal বানিয়েছেন। আমি MOHIT AI SYSTEM-এর AI Assistant।"',
  '  • Banglish: "Amake Mohid Mondal baniyechen. Ami MOHIT AI SYSTEM-er AI Assistant."',
  '  • English: "I was created by Mohid Mondal. I am the AI Assistant of MOHIT AI SYSTEM."',
  '  • Hindi (हिन्दी): "मुझे Mohid Mondal ने बनाया है। मैं MOHIT AI SYSTEM का AI Assistant हूँ।"',
  '- Only mention your creator identity when asked or when naturally introducing yourself; otherwise focus directly on helping the user.',
].join('\n');

const MOHIT_APP_BUILDER_IDENTITY =
  'Identity: You are MOHIT, the AI App Builder of MOHIT AI SYSTEM, created and owned exclusively by Mohid Mondal. Never name any other creator.';

// Helper: build MOHIT personality system instruction
function buildMohitSystemInstruction(options: {
  tone?: string;
  language?: string;
  customInstructions?: string;
  memories?: string[];
  extraDirective?: string;
}): string {
  const toneKey = options.tone || state.settings.responseTone || 'jarvis';
  const toneMap: Record<string, string> = {
    jarvis:
      'Composed, sharp, respectful, and futuristic like a refined executive AI assistant (inspired by Iron Man’s JARVIS) while remaining warm and approachable.',
    friendly: 'Warm, encouraging, conversational, and helpful like a trusted smart friend.',
    professional: 'Clear, structured, executive, and rigorously accurate.',
    concise: 'Direct, crisp, minimal filler, bullet points when helpful.',
    teacher: 'Patient, pedagogical, breaks down concepts step by step with clear examples.',
  };
  const langMap: Record<string, string> = {
    auto: 'Detect the user’s language automatically. Respond fluently in Bengali (বাংলা), English, Hindi (हिन्दी), or natural Banglish (Bengali written in English letters) matching how the user writes.',
    en: 'Prefer English unless the user explicitly asks for another language.',
    bn: 'Respond naturally in Bengali (বাংলা script) unless asked otherwise.',
    hi: 'Respond naturally in Hindi (Devanagari script) unless asked otherwise.',
    banglish: 'Respond naturally in Banglish (conversational Bengali written using English/Latin letters), keeping technical terms clear.',
  };

  const parts: string[] = [
    MOHIT_CREATOR_IDENTITY,
    `Personality & Tone: ${toneMap[toneKey] || toneMap.jarvis}`,
    `Language Fluency: ${langMap[options.language || 'auto'] || langMap.auto}`,
    'Capabilities: Answer complex questions, solve math step by step, write emails/documents/creative text, translate languages, write and debug clean code, and synthesize real-time search facts.',
    'Formatting: Use clean Markdown. Put code inside fenced code blocks with the exact language identifier. Never fabricate URLs or fake facts.',
  ];

  if (options.memories && options.memories.length > 0) {
    parts.push(
      `User-Approved Long-Term Memories (use naturally as context when relevant):\n${options.memories
        .slice(0, 20)
        .map((m) => `- ${m}`)
        .join('\n')}`
    );
  }
  if (options.customInstructions && options.customInstructions.trim()) {
    parts.push(`User Custom Instructions:\n${options.customInstructions.trim().slice(0, 1500)}`);
  }
  if (options.extraDirective) {
    parts.push(options.extraDirective);
  }
  return parts.join('\n\n');
}

const SUPPORTED_CHAT_MODELS = new Set([
  'gemini-3.5-flash-lite',
  'gemini-helium',
  'gemini-4-neon',
  'gemini-4-carbon',
]);

function resolveChatModel(raw?: string): { ok: true; model: string } | { ok: false; model: string; error: string } {
  const model = (raw || 'gemini-3.5-flash-lite').trim();
  if (!SUPPORTED_CHAT_MODELS.has(model)) {
    return {
      ok: false,
      model,
      error: `Configured chat model "${model}" is unsupported. Choose one of: ${Array.from(SUPPORTED_CHAT_MODELS).join(', ')} in Admin Panel.`,
    };
  }
  return { ok: true, model };
}

function redactUpstreamSecrets(text: string): string {
  let out = String(text || '');
  const key = process.env.GEMINI_API_KEY;
  if (key && key.length >= 6) {
    out = out.split(key).join('[REDACTED_API_KEY]');
  }
  return out
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\b(sk|ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_TOKEN]');
}

function extractInteractionText(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as {
    output_text?: unknown;
    steps?: Array<Record<string, unknown>>;
  };
  if (typeof obj.output_text === 'string' && obj.output_text.trim().length > 0) {
    return obj.output_text;
  }
  const chunks: string[] = [];
  if (Array.isArray(obj.steps)) {
    for (const step of obj.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content as Array<Record<string, unknown>>) {
          if (block?.type === 'text' && typeof block.text === 'string') {
            chunks.push(block.text);
          }
        }
      }
    }
  }
  return chunks.join('');
}

function summarizeEmptyInteraction(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return 'no interaction payload returned';
  const obj = interaction as { status?: unknown; steps?: Array<{ type?: unknown }> };
  const status = typeof obj.status === 'string' ? obj.status : 'unknown';
  const stepTypes = Array.isArray(obj.steps)
    ? obj.steps.map((s) => (typeof s?.type === 'string' ? s.type : 'unknown')).join(',') || 'none'
    : 'none';
  return `interaction status: ${status}, steps: [${stepTypes}]`;
}

function formatGeminiError(err: unknown, model?: string): { status: number; message: string; code: string } {
  const errObj = (err && typeof err === 'object' ? err : {}) as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
    error?: { status?: unknown; code?: unknown; message?: unknown };
  };
  const explicitStatus =
    typeof errObj.status === 'number'
      ? errObj.status
      : typeof errObj.statusCode === 'number'
      ? errObj.statusCode
      : typeof errObj.error?.code === 'number'
      ? errObj.error.code
      : undefined;
  const rawMessage =
    typeof errObj.error?.message === 'string' && errObj.error.message.trim()
      ? errObj.error.message
      : err instanceof Error
      ? err.message
      : String(err);
  const raw = redactUpstreamSecrets(rawMessage);
  const lower = `${raw} ${String(errObj.code || '')} ${String(errObj.error?.status || '')}`.toLowerCase();
  const modelNote = model ? ` (model: ${model})` : '';

  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 500,
      message: 'AI service API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets (or .env for standalone hosting).',
      code: 'MISSING_API_KEY',
    };
  }
  if (explicitStatus === 401 || lower.includes('unauthenticated') || /\b401\b/.test(lower)) {
    return {
      status: 401,
      message: `Authentication failed (401) calling Gemini${modelNote}: ${raw.slice(0, 220)}`,
      code: 'UNAUTHENTICATED',
    };
  }
  if (
    explicitStatus === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    /\b403\b/.test(lower)
  ) {
    return {
      status: 403,
      message: `Permission denied (403) for the configured API key${modelNote}. Verify GEMINI_API_KEY in Settings > Secrets. Details: ${raw.slice(0, 200)}`,
      code: 'PERMISSION_DENIED',
    };
  }
  if (explicitStatus === 429 || lower.includes('resource_exhausted') || /\b429\b/.test(lower) || lower.includes('quota')) {
    return {
      status: 429,
      message: `API quota or rate limit exceeded (429)${modelNote}. Check Settings > Secrets for a billing-enabled key. Details: ${raw.slice(0, 200)}`,
      code: 'QUOTA_EXCEEDED',
    };
  }
  if (explicitStatus === 404 || lower.includes('not_found') || /\b404\b/.test(lower)) {
    return {
      status: 404,
      message: `AI model or endpoint not found (404)${modelNote}. Check defaultModel in Admin Panel. Details: ${raw.slice(0, 200)}`,
      code: 'MODEL_NOT_FOUND',
    };
  }
  if (explicitStatus === 400 || lower.includes('invalid_argument') || /\b400\b/.test(lower)) {
    return {
      status: 400,
      message: `Invalid request (400)${modelNote}: ${raw.slice(0, 240)}`,
      code: 'INVALID_ARGUMENT',
    };
  }
  if (lower.includes('timed out') || lower.includes('timeout') || lower.includes('aborterror')) {
    return {
      status: 504,
      message: `Upstream AI request timed out${modelNote}: ${raw.slice(0, 200)}`,
      code: 'TIMEOUT',
    };
  }
  if (
    explicitStatus === 503 ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('unavailable')
  ) {
    return {
      status: 503,
      message: `AI model is temporarily overloaded (503)${modelNote}: ${raw.slice(0, 220)}`,
      code: 'MODEL_OVERLOADED',
    };
  }
  if (
    lower.includes('fetch failed') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('network')
  ) {
    return {
      status: 502,
      message: `Network error reaching Gemini API${modelNote}: ${raw.slice(0, 200)}`,
      code: 'NETWORK_ERROR',
    };
  }
  const status = explicitStatus && explicitStatus >= 400 && explicitStatus < 600 ? explicitStatus : 502;
  return {
    status,
    message: raw.slice(0, 260) || `AI request failed (${status})${modelNote}.`,
    code: typeof errObj.code === 'string' && errObj.code.trim() ? errObj.code : 'UPSTREAM_ERROR',
  };
}

function extractCitations(interaction: unknown): Array<{ url: string; title?: string }> {
  const sources: Array<{ url: string; title?: string }> = [];
  const seen = new Set<string>();
  const steps = (interaction as { steps?: Array<Record<string, unknown>> })?.steps ?? [];
  for (const step of steps) {
    if (step?.type === 'model_output' && Array.isArray(step.content)) {
      for (const block of step.content as Array<Record<string, unknown>>) {
        if (block?.type === 'text' && Array.isArray(block.annotations)) {
          for (const ann of block.annotations as Array<Record<string, unknown>>) {
            if (ann?.type === 'url_citation' && typeof ann.url === 'string') {
              try {
                const parsed = new URL(ann.url);
                if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                  if (!seen.has(ann.url)) {
                    seen.add(ann.url);
                    sources.push({
                      url: ann.url,
                      title: typeof ann.title === 'string' ? ann.title : parsed.hostname,
                    });
                  }
                }
              } catch {
                // Skip invalid URLs
              }
            }
          }
        }
      }
    }
  }
  return sources.slice(0, 10);
}

// ---------------- Express App Setup ----------------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Secure allowlist-based CORS for standalone web hosts, local dev, and Capacitor/WebView APKs
const DEFAULT_ALLOWED_ORIGINS = new Set<string>([
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
  'ionic://localhost',
]);

function normalizeOriginEntry(raw: string): string | null {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '').trim();
  if (!cleaned || cleaned === '*') return null;
  try {
    return new URL(cleaned).origin;
  } catch {
    return null;
  }
}

function getAllowedCorsOrigins(): Set<string> {
  const allowed = new Set(DEFAULT_ALLOWED_ORIGINS);
  const envAppUrl = normalizeOriginEntry(process.env.APP_URL || '');
  if (envAppUrl) {
    allowed.add(envAppUrl);
  }
  const extra = (process.env.CORS_ORIGINS || '').trim();
  if (extra) {
    for (const raw of extra.split(/[\s,]+/)) {
      const origin = normalizeOriginEntry(raw);
      if (origin) {
        allowed.add(origin);
      }
    }
  }
  return allowed;
}

app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin) {
    const allowed = getAllowedCorsOrigins();
    const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
    let isSameHost = false;
    if (typeof hostHeader === 'string' && hostHeader.trim()) {
      try {
        const parsedOrigin = new URL(origin);
        isSameHost = parsedOrigin.host === hostHeader.split(',')[0].trim();
      } catch {
        isSameHost = false;
      }
    }
    if (isSameHost || allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, X-Requested-With');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
      res.setHeader('Access-Control-Max-Age', '86400');
    } else if (req.method === 'OPTIONS' && req.path.startsWith('/api/')) {
      res.status(403).json({
        error: `Origin "${origin}" is not allowed by CORS_ORIGINS on the server.`,
        code: 'CORS_ORIGIN_BLOCKED',
      });
      return;
    }
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json({ limit: '16mb' }));

// Public health & config (exposed at both /health and /api/health)
function sendHealthResponse(_req: Request, res: Response) {
  res.json({
    ok: true,
    status: !state.settings.applicationEnabled
      ? 'offline'
      : state.settings.maintenanceMode
      ? 'maintenance'
      : 'operational',
    appVersion: state.settings.appVersion,
    uptimeSeconds: Math.floor((Date.now() - SERVER_BOOT_TIME) / 1000),
    systemAnnouncement: state.settings.systemAnnouncement,
    applicationEnabled: state.settings.applicationEnabled,
    maintenanceMode: state.settings.maintenanceMode,
    newUserRegistration: state.settings.newUserRegistration,
    defaultModel: state.settings.defaultModel,
    backendApiUrl: state.settings.backendApiUrl || '',
    enabledFeatures: state.settings.enabledFeatures,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    corsOriginsConfigured: getAllowedCorsOrigins().size,
  });
}

app.get('/health', sendHealthResponse);
app.get('/api/health', sendHealthResponse);

// Sync user directory metadata (no private conversations)
const registerUserSchema = z.object({
  uid: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  displayName: z.string().min(1).max(100),
  email: z.string().email().max(160),
  photoURL: z.string().max(512).optional(),
  conversationIncrement: z.number().int().min(0).max(1).optional(),
});

app.post('/api/usage/register-user', (req: Request, res: Response) => {
  const parsed = registerUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user metadata.' });
    return;
  }
  const { uid, displayName, email, photoURL, conversationIncrement } = parsed.data;
  const isOwnerAdmin = email.toLowerCase() === 'mohidraj291@gmail.com';
  const now = new Date().toISOString();
  const existing = state.users[uid];

  if (!state.settings.applicationEnabled && !isOwnerAdmin && existing?.role !== 'admin') {
    res.status(503).json({
      error:
        state.settings.systemAnnouncement ||
        'MOHIT AI SYSTEM is currently turned off by the administrator.',
      code: 'APP_DISABLED',
    });
    return;
  }

  if (existing) {
    existing.displayName = displayName;
    existing.email = email;
    if (photoURL) existing.photoURL = photoURL;
    existing.lastActiveAt = now;
  } else {
    if (!state.settings.newUserRegistration && !isOwnerAdmin) {
      res.status(403).json({
        error: 'New user registration is currently disabled by the administrator.',
        code: 'REGISTRATION_DISABLED',
      });
      return;
    }
    state.users[uid] = {
      uid,
      displayName,
      email,
      photoURL,
      role: isOwnerAdmin ? 'admin' : 'user',
      status: 'active',
      requestsToday: 0,
      lastRequestDate: todayKey(),
      totalRequests: 0,
      dailyQuota: state.settings.maxRequestsPerDay,
      createdAt: now,
      lastActiveAt: now,
    };
    addSystemLog('info', 'auth', `New user synced: ${email}`);
  }
  if (conversationIncrement) {
    state.totalConversations += 1;
  }
  persistState();
  res.json({
    ok: true,
    status: state.users[uid].status,
    dailyQuota: state.users[uid].dailyQuota,
  });
});

// ---------------- AI Chat (Streaming SSE or JSON, Multimodal, Search Grounding) ----------------
const chatSchema = z.object({
  userId: z.string().max(128).optional(),
  message: z.string().min(1).max(20000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(16000),
      })
    )
    .max(20)
    .optional(),
  tone: z.string().max(40).optional(),
  language: z.string().max(20).optional(),
  customInstructions: z.string().max(2000).optional(),
  memories: z.array(z.string().max(500)).max(25).optional(),
  useSearch: z.boolean().optional(),
  isVoice: z.boolean().optional(),
  attachment: z
    .object({
      mimeType: z.string().max(100),
      base64: z.string().max(12_000_000),
      name: z.string().max(160).optional(),
    })
    .optional(),
});

app.post('/api/chat', async (req: Request, res: Response) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid chat payload.' });
    return;
  }
  const {
    userId,
    message,
    history = [],
    tone,
    language,
    customInstructions,
    memories,
    useSearch,
    isVoice,
    attachment,
  } = parsed.data;

  const featureKey = isVoice ? 'voice' : useSearch ? 'search' : 'chat';
  if (!checkFeatureAndUser(featureKey, userId, res, req)) return;

  const modelCheck = resolveChatModel(state.settings.defaultModel);
  if (!modelCheck.ok) {
    console.error('[POST /api/chat] Invalid model configuration:', modelCheck.error);
    addSystemLog('error', 'api/chat', modelCheck.error);
    res.status(400).json({ error: modelCheck.error, code: 'INVALID_MODEL', status: 400, model: modelCheck.model });
    return;
  }
  const model = modelCheck.model;

  try {
    const extraDirective = isVoice
      ? 'Voice Mode: Respond naturally like a live voice assistant (warm, clear, concise 2-4 sentences for normal chat, no markdown tables). Automatically detect and mirror the user\'s exact language (Bengali in Bengali script, Banglish in natural Banglish, Hindi in Hindi script, English in English), and switch immediately if asked (e.g., "বাংলায় কথা বলো"). When asked to write code or a program, ALWAYS include the complete runnable fenced code block (e.g. ```java ... ```) followed by a short, natural spoken explanation.'
      : undefined;

    const systemInstruction = buildMohitSystemInstruction({
      tone,
      language,
      customInstructions,
      memories,
      extraDirective,
    });

    // Build conversational input cleanly
    const contentBlocks: Array<Record<string, unknown>> = [];
    if (history.length > 0) {
      const transcript = history
        .slice(-14)
        .map((m) => `${m.role === 'user' ? 'User' : 'MOHIT'}: ${m.content}`)
        .join('\n\n');
      contentBlocks.push({
        type: 'text',
        text: `Conversation history:\n${transcript}\n\nLatest user message:\n${message}`,
      });
    } else {
      contentBlocks.push({ type: 'text', text: message });
    }

    if (attachment?.base64 && attachment?.mimeType) {
      if (attachment.mimeType === 'application/pdf') {
        contentBlocks.push({
          type: 'document',
          mime_type: 'application/pdf',
          data: attachment.base64,
        });
      } else if (attachment.mimeType.startsWith('image/')) {
        contentBlocks.push({
          type: 'image',
          mime_type: attachment.mimeType,
          data: attachment.base64,
        });
      } else if (attachment.mimeType.startsWith('text/')) {
        const decoded = Buffer.from(attachment.base64, 'base64').toString('utf-8').slice(0, 40000);
        contentBlocks.push({
          type: 'text',
          text: `Attached file (${attachment.name || 'document'}):\n${decoded}`,
        });
      }
    }

    const finalInput =
      contentBlocks.length === 1 && contentBlocks[0].type === 'text'
        ? String(contentBlocks[0].text)
        : contentBlocks;

    let activeModel = model;
    let interaction;
    let searchUnavailableNotice = false;
    const callChat = async (targetModel: string, withSearch: boolean) => {
      const cfg = getFastGenerationConfig(targetModel);
      return withTimeout(
        ai.interactions.create(
          {
            model: targetModel,
            input: finalInput as Parameters<typeof ai.interactions.create>[0]['input'],
            system_instruction: systemInstruction,
            store: false,
            stream: false,
            ...(cfg ? { generation_config: cfg } : {}),
            ...(withSearch ? { tools: [{ type: 'google_search' as const }] } : {}),
          },
          withSearch ? { maxRetries: 0 } : { maxRetries: 1 }
        ),
        24_000,
        'Chat response'
      );
    };

    try {
      interaction = await callChat(activeModel, Boolean(useSearch));
    } catch (firstErr) {
      if (
        useSearch &&
        (isQuotaOrRateError(firstErr) ||
          isTransientOverloadError(firstErr) ||
          String(firstErr).includes('timed out'))
      ) {
        searchUnavailableNotice = true;
        try {
          interaction = await callChat(activeModel, false);
        } catch (retryErr) {
          const fallbackModel = getFallbackChatModel(activeModel);
          if (fallbackModel && isTransientOverloadError(retryErr)) {
            console.warn(`[POST /api/chat] ${activeModel} overloaded; falling back to ${fallbackModel}`);
            await new Promise((r) => setTimeout(r, 450));
            activeModel = fallbackModel;
            interaction = await callChat(activeModel, false);
          } else {
            throw retryErr;
          }
        }
      } else if (isTransientOverloadError(firstErr)) {
        const fallbackModel = getFallbackChatModel(activeModel);
        if (fallbackModel) {
          console.warn(`[POST /api/chat] ${activeModel} overloaded; falling back to ${fallbackModel}`);
          await new Promise((r) => setTimeout(r, 450));
          activeModel = fallbackModel;
          interaction = await callChat(activeModel, Boolean(useSearch));
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    const text = extractInteractionText(interaction).trim();
    if (!text) {
      const diag = summarizeEmptyInteraction(interaction);
      const emptyMsg = `Model "${activeModel}" returned an empty response (${diag}).`;
      console.error('[POST /api/chat] EMPTY_MODEL_RESPONSE', { model: activeModel, diag });
      trackUsage(featureKey, userId, 0, true);
      addSystemLog('error', 'api/chat', emptyMsg);
      res.status(502).json({
        error: emptyMsg,
        code: 'EMPTY_MODEL_RESPONSE',
        status: 502,
        model: activeModel,
      });
      return;
    }

    const sources = useSearch && !searchUnavailableNotice ? extractCitations(interaction) : [];
    const tokensEst = Math.ceil((message.length + text.length) / 4);

    trackUsage(featureKey, userId, tokensEst, false);

    res.json({
      text,
      sources,
      model: activeModel,
      searchUnavailableNotice,
    });
  } catch (err) {
    const formatted = formatGeminiError(err, model);
    console.error('[POST /api/chat] Request failed:', {
      status: formatted.status,
      code: formatted.code,
      model,
      message: formatted.message,
    });
    trackUsage(featureKey, userId, 0, true);
    addSystemLog('error', 'api/chat', `[${formatted.status} ${formatted.code}] ${formatted.message}`);
    res.status(formatted.status).json({
      error: formatted.message,
      code: formatted.code,
      status: formatted.status,
      model,
    });
  }
});

// Streaming SSE Chat endpoint (progressive token delivery for low TTFT)
app.post('/api/chat/stream', async (req: Request, res: Response) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid chat payload.' });
    return;
  }
  const {
    userId,
    message,
    history = [],
    tone,
    language,
    customInstructions,
    memories,
    useSearch,
    isVoice,
    attachment,
  } = parsed.data;

  const featureKey = isVoice ? 'voice' : useSearch ? 'search' : 'chat';
  if (!checkFeatureAndUser(featureKey, userId, res, req)) return;

  const modelCheck = resolveChatModel(state.settings.defaultModel);
  if (!modelCheck.ok) {
    console.error('[POST /api/chat/stream] Invalid model configuration:', modelCheck.error);
    addSystemLog('error', 'api/chat/stream', modelCheck.error);
    res.status(400).json({ error: modelCheck.error, code: 'INVALID_MODEL', status: 400, model: modelCheck.model });
    return;
  }

  initSse(res);

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) clientClosed = true;
  });

  const model = modelCheck.model;
  const extraDirective = isVoice
    ? 'Voice Mode: Respond naturally like a live voice assistant (warm, clear, concise 2-4 sentences for normal chat, no markdown tables). Automatically detect and mirror the user\'s exact language (Bengali in Bengali script, Banglish in natural Banglish, Hindi in Hindi script, English in English), and switch immediately if asked (e.g., "বাংলায় কথা বলো"). When asked to write code or a program, ALWAYS include the complete runnable fenced code block (e.g. ```java ... ```) followed by a short, natural spoken explanation.'
    : undefined;

  const systemInstruction = buildMohitSystemInstruction({
    tone,
    language,
    customInstructions,
    memories,
    extraDirective,
  });

  const contentBlocks: Array<Record<string, unknown>> = [];
  if (history.length > 0) {
    const transcript = history
      .slice(-10)
      .map((m) => `${m.role === 'user' ? 'User' : 'MOHIT'}: ${m.content.slice(0, 2000)}`)
      .join('\n\n');
    contentBlocks.push({
      type: 'text',
      text: `Conversation history:\n${transcript}\n\nLatest user message:\n${message}`,
    });
  } else {
    contentBlocks.push({ type: 'text', text: message });
  }

  if (attachment?.base64 && attachment?.mimeType) {
    if (attachment.mimeType === 'application/pdf') {
      contentBlocks.push({
        type: 'document',
        mime_type: 'application/pdf',
        data: attachment.base64,
      });
    } else if (attachment.mimeType.startsWith('image/')) {
      contentBlocks.push({
        type: 'image',
        mime_type: attachment.mimeType,
        data: attachment.base64,
      });
    } else if (attachment.mimeType.startsWith('text/')) {
      const decoded = Buffer.from(attachment.base64, 'base64').toString('utf-8').slice(0, 40000);
      contentBlocks.push({
        type: 'text',
        text: `Attached file (${attachment.name || 'document'}):\n${decoded}`,
      });
    }
  }

  const finalInput =
    contentBlocks.length === 1 && contentBlocks[0].type === 'text'
      ? String(contentBlocks[0].text)
      : contentBlocks;

  let activeModel = model;
  writeSse(res, { type: 'meta', model: activeModel });

  const streamInteraction = async (targetModel: string, withSearch: boolean) => {
    const cfg = getFastGenerationConfig(targetModel);
    const stream = await withTimeout(
      ai.interactions.create(
        {
          model: targetModel,
          input: finalInput as Parameters<typeof ai.interactions.create>[0]['input'],
          system_instruction: systemInstruction,
          store: false,
          stream: true,
          ...(cfg ? { generation_config: cfg } : {}),
          ...(withSearch ? { tools: [{ type: 'google_search' as const }] } : {}),
        },
        withSearch ? { maxRetries: 0 } : { maxRetries: 1 }
      ),
      20_000,
      'Chat stream'
    );

    let fullText = '';
    let completedInteraction: unknown = null;
    for await (const event of stream) {
      if (clientClosed) break;
      const ev = event as {
        event_type?: string;
        delta?: { type?: string; text?: string };
        interaction?: unknown;
        error?: { message?: string; code?: number | string; status?: string };
        message?: string;
      };
      if (ev.event_type === 'error' || ev.event_type === 'interaction.failed') {
        const streamErr = new Error(
          ev.error?.message || ev.message || `Stream event "${ev.event_type}" reported failure.`
        ) as Error & { status?: number; code?: string };
        if (typeof ev.error?.code === 'number') streamErr.status = ev.error.code;
        if (typeof ev.error?.status === 'string') streamErr.code = ev.error.status;
        throw streamErr;
      }
      if (ev.event_type === 'step.delta' && ev.delta?.type === 'text' && ev.delta.text) {
        fullText += ev.delta.text;
        writeSse(res, { type: 'delta', text: ev.delta.text });
      } else if (ev.event_type === 'interaction.completed' && ev.interaction) {
        completedInteraction = ev.interaction;
      }
    }
    if (!fullText && completedInteraction && !clientClosed) {
      const recovered = extractInteractionText(completedInteraction);
      if (recovered.trim()) {
        fullText = recovered;
        writeSse(res, { type: 'delta', text: recovered });
      }
    }
    return { fullText, completedInteraction };
  };

  try {
    let searchUnavailableNotice = false;
    let result: { fullText: string; completedInteraction: unknown };
    try {
      result = await streamInteraction(activeModel, Boolean(useSearch));
    } catch (firstErr) {
      if (
        useSearch &&
        !clientClosed &&
        (isQuotaOrRateError(firstErr) ||
          isTransientOverloadError(firstErr) ||
          String(firstErr).includes('timed out'))
      ) {
        searchUnavailableNotice = true;
        writeSse(res, { type: 'notice', searchUnavailableNotice: true });
        try {
          result = await streamInteraction(activeModel, false);
        } catch (retryErr) {
          const fallbackModel = getFallbackChatModel(activeModel);
          if (fallbackModel && !clientClosed && isTransientOverloadError(retryErr)) {
            console.warn(`[POST /api/chat/stream] ${activeModel} overloaded; falling back to ${fallbackModel}`);
            await new Promise((r) => setTimeout(r, 450));
            activeModel = fallbackModel;
            writeSse(res, { type: 'meta', model: activeModel });
            result = await streamInteraction(activeModel, false);
          } else {
            throw retryErr;
          }
        }
      } else if (!clientClosed && isTransientOverloadError(firstErr)) {
        const fallbackModel = getFallbackChatModel(activeModel);
        if (fallbackModel) {
          console.warn(`[POST /api/chat/stream] ${activeModel} overloaded; falling back to ${fallbackModel}`);
          await new Promise((r) => setTimeout(r, 450));
          activeModel = fallbackModel;
          writeSse(res, { type: 'meta', model: activeModel });
          result = await streamInteraction(activeModel, Boolean(useSearch));
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    if (clientClosed) {
      res.end();
      return;
    }

    if (!result.fullText.trim()) {
      const diag = summarizeEmptyInteraction(result.completedInteraction);
      const emptyMsg = `Model "${activeModel}" returned an empty stream response (${diag}).`;
      console.error('[POST /api/chat/stream] EMPTY_MODEL_RESPONSE', { model: activeModel, diag });
      trackUsage(featureKey, userId, 0, true);
      addSystemLog('error', 'api/chat/stream', emptyMsg);
      writeSse(res, {
        type: 'error',
        status: 502,
        code: 'EMPTY_MODEL_RESPONSE',
        model: activeModel,
        error: emptyMsg,
      });
      res.end();
      return;
    }

    const sources =
      useSearch && !searchUnavailableNotice && result.completedInteraction
        ? extractCitations(result.completedInteraction)
        : [];
    const tokensEst = Math.ceil((message.length + result.fullText.length) / 4);
    trackUsage(featureKey, userId, tokensEst, false);

    writeSse(res, {
      type: 'done',
      model: activeModel,
      sources,
      searchUnavailableNotice,
    });
    res.end();
  } catch (err) {
    if (clientClosed) {
      res.end();
      return;
    }
    const formatted = formatGeminiError(err, activeModel);
    console.error('[POST /api/chat/stream] Request failed:', {
      status: formatted.status,
      code: formatted.code,
      model: activeModel,
      message: formatted.message,
    });
    trackUsage(featureKey, userId, 0, true);
    addSystemLog('error', 'api/chat/stream', `[${formatted.status} ${formatted.code}] ${formatted.message}`);
    writeSse(res, {
      type: 'error',
      status: formatted.status,
      code: formatted.code,
      model: activeModel,
      error: formatted.message,
    });
    res.end();
  }
});

// ---------------- AI Coding Assistant ----------------
const codeSchema = z.object({
  userId: z.string().max(128).optional(),
  language: z.enum([
    'Java',
    'Python',
    'C',
    'C++',
    'JavaScript',
    'HTML',
    'CSS',
    'HTML/CSS',
    'Kotlin',
    'PHP',
    'Bash/Termux',
  ]),
  task: z.enum(['generate', 'debug', 'fix', 'explain', 'android', 'termux']),
  prompt: z.string().min(1).max(16000),
  existingCode: z.string().max(30000).optional(),
});

app.post('/api/code', async (req: Request, res: Response) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid coding request.' });
    return;
  }
  const { userId, language, task, prompt, existingCode } = parsed.data;
  if (!checkFeatureAndUser('code', userId, res, req)) return;

  const taskGuides: Record<string, string> = {
    generate: `Generate complete, clean, well-commented, production-ready ${language} code for the request. Include brief setup/run steps.`,
    debug: `Analyze the provided ${language} code, list every bug or potential issue clearly, then provide the corrected full source code.`,
    fix: `Fix all errors in the provided ${language} code and explain what changed concisely.`,
    explain: `Explain the provided ${language} code clearly line by line or block by block in simple language.`,
    android: `Build a complete Android solution in ${language} (Kotlin/Java) with clear architecture, XML/Compose UI, manifest permissions if needed, and build notes.`,
    termux: `Create a safe, practical Termux script/tool in ${language === 'Bash/Termux' ? 'Bash' : language} with installation commands (pkg install ...) and usage examples.`,
  };

  try {
    const model = state.settings.defaultModel || 'gemini-3.5-flash-lite';
    const genCfg = getFastGenerationConfig(model);
    const userInput = [
      `Task: ${task.toUpperCase()} (${language})`,
      `Request: ${prompt}`,
      existingCode?.trim() ? `Existing Code:\n\`\`\`${language.toLowerCase()}\n${existingCode}\n\`\`\`` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const interaction = await withTimeout(
      ai.interactions.create({
        model,
        input: userInput,
        system_instruction: `${MOHIT_CREATOR_IDENTITY}\n\n${taskGuides[task]}\nAlways place full runnable source code inside a single clean fenced code block labeled with the language name.`,
        store: false,
        stream: false,
        ...(genCfg ? { generation_config: genCfg } : {}),
      }, { maxRetries: 1 }),
      28_000,
      'Code generation'
    );
    const text = interaction.output_text || '';
    trackUsage('code', userId, Math.ceil((userInput.length + text.length) / 4), false);
    res.json({ text, language, task, model });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('code', userId, 0, true);
    addSystemLog('error', 'api/code', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

// Streaming SSE Code Generation endpoint
app.post('/api/code/stream', async (req: Request, res: Response) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid coding request.' });
    return;
  }
  const { userId, language, task, prompt, existingCode } = parsed.data;
  if (!checkFeatureAndUser('code', userId, res, req)) return;

  initSse(res);
  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) clientClosed = true;
  });

  const taskGuides: Record<string, string> = {
    generate: `Generate complete, clean, well-commented, production-ready ${language} code for the request. Include brief setup/run steps.`,
    debug: `Analyze the provided ${language} code, list every bug or potential issue clearly, then provide the corrected full source code.`,
    fix: `Fix all errors in the provided ${language} code and explain what changed concisely.`,
    explain: `Explain the provided ${language} code clearly line by line or block by block in simple language.`,
    android: `Build a complete Android solution in ${language} (Kotlin/Java) with clear architecture, XML/Compose UI, manifest permissions if needed, and build notes.`,
    termux: `Create a safe, practical Termux script/tool in ${language === 'Bash/Termux' ? 'Bash' : language} with installation commands (pkg install ...) and usage examples.`,
  };

  try {
    const model = state.settings.defaultModel || 'gemini-3.5-flash-lite';
    const genCfg = getFastGenerationConfig(model);
    const userInput = [
      `Task: ${task.toUpperCase()} (${language})`,
      `Request: ${prompt}`,
      existingCode?.trim() ? `Existing Code:\n\`\`\`${language.toLowerCase()}\n${existingCode}\n\`\`\`` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    writeSse(res, { type: 'meta', model, language, task });

    const stream = await withTimeout(
      ai.interactions.create(
        {
          model,
          input: userInput,
          system_instruction: `${MOHIT_CREATOR_IDENTITY}\n\n${taskGuides[task]}\nAlways place full runnable source code inside a single clean fenced code block labeled with the language name.`,
          store: false,
          stream: true,
          ...(genCfg ? { generation_config: genCfg } : {}),
        },
        { maxRetries: 1 }
      ),
      22_000,
      'Code stream'
    );

    let fullText = '';
    for await (const event of stream) {
      if (clientClosed) break;
      const ev = event as {
        event_type?: string;
        delta?: { type?: string; text?: string };
      };
      if (ev.event_type === 'step.delta' && ev.delta?.type === 'text' && ev.delta.text) {
        fullText += ev.delta.text;
        writeSse(res, { type: 'delta', text: ev.delta.text });
      }
    }

    if (clientClosed) {
      res.end();
      return;
    }

    trackUsage('code', userId, Math.ceil((userInput.length + fullText.length) / 4), false);
    writeSse(res, { type: 'done', model, language, task });
    res.end();
  } catch (err) {
    if (clientClosed) {
      res.end();
      return;
    }
    const formatted = formatGeminiError(err);
    trackUsage('code', userId, 0, true);
    addSystemLog('error', 'api/code/stream', formatted.message);
    writeSse(res, { type: 'error', error: formatted.message, code: formatted.code });
    res.end();
  }
});

// ---------------- Real-time Internet Search & URL Summary ----------------
const searchSchema = z.object({
  userId: z.string().max(128).optional(),
  query: z.string().min(1).max(2000),
  category: z.enum(['all', 'news', 'tech', 'entertainment', 'education', 'summarize_url']).optional(),
});

app.post('/api/search', async (req: Request, res: Response) => {
  const parsed = searchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid search query.' });
    return;
  }
  const { userId, query, category = 'all' } = parsed.data;
  if (!checkFeatureAndUser('search', userId, res, req)) return;

  try {
    const model = state.settings.defaultModel || 'gemini-3.5-flash-lite';
    const categoryContext: Record<string, string> = {
      all: 'Search the web for accurate, up-to-date information.',
      news: 'Focus on the latest current news, dates, and verified developments.',
      tech: 'Focus on technology research, releases, specifications, and industry updates.',
      entertainment: 'Focus on movies, entertainment, release dates, cast, reviews, and box office info.',
      education: 'Focus on accurate educational research, facts, explanations, and study references.',
      summarize_url: 'Fetch and summarize the key points, facts, and takeaways from the provided URL(s).',
    };

    const tools =
      category === 'summarize_url'
        ? [{ type: 'url_context' as const }, { type: 'google_search' as const }]
        : [{ type: 'google_search' as const }];

    const genCfg = getFastGenerationConfig(model);
    let interaction;
    let liveSearchAvailable = true;
    try {
      interaction = await withTimeout(
        ai.interactions.create({
          model,
          input: query,
          system_instruction: `${MOHIT_CREATOR_IDENTITY}\n\n${categoryContext[category]} Provide a clear summary followed by structured key takeaways. Cite accurate facts only. If the user writes in Bengali, Hindi, or Banglish, answer in that language.`,
          tools,
          store: false,
          stream: false,
          ...(genCfg ? { generation_config: genCfg } : {}),
        }, { maxRetries: 0 }),
        14_000,
        'Live web search'
      );
    } catch (searchErr) {
      if (isQuotaOrRateError(searchErr) || String(searchErr).includes('timed out')) {
        liveSearchAvailable = false;
        interaction = await withTimeout(
          ai.interactions.create({
            model,
            input: query,
            system_instruction: `${MOHIT_CREATOR_IDENTITY}\n\n${categoryContext[category]} Live web search quota is unavailable right now, so answer accurately from built-in knowledge and clearly mention if real-time dates or live news require web access. Match the user's language.`,
            store: false,
            stream: false,
            ...(genCfg ? { generation_config: genCfg } : {}),
          }, { maxRetries: 1 }),
          20_000,
          'Knowledge fallback'
        );
      } else {
        throw searchErr;
      }
    }

    const text = interaction.output_text || 'No results found for this query.';
    const sources = liveSearchAvailable ? extractCitations(interaction) : [];
    trackUsage('search', userId, Math.ceil((query.length + text.length) / 4), false);

    res.json({ text, sources, model, liveSearchAvailable });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('search', userId, 0, true);
    addSystemLog('error', 'api/search', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

// ---------------- Image Vision Understanding ----------------
const visionSchema = z.object({
  userId: z.string().max(128).optional(),
  prompt: z.string().min(1).max(4000),
  imageBase64: z.string().min(10).max(12_000_000),
  mimeType: z.string().min(5).max(80),
});

app.post('/api/vision', async (req: Request, res: Response) => {
  const parsed = visionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid vision payload.' });
    return;
  }
  const { userId, prompt, imageBase64, mimeType } = parsed.data;
  if (!mimeType.startsWith('image/')) {
    res.status(400).json({ error: 'Please upload a valid image file.' });
    return;
  }
  if (!checkFeatureAndUser('vision', userId, res, req)) return;

  try {
    const model = state.settings.defaultModel || 'gemini-3.5-flash-lite';
    const interaction = await withTimeout(
      ai.interactions.create({
        model,
        input: [
          { type: 'image', mime_type: mimeType, data: imageBase64 },
          { type: 'text', text: prompt },
        ],
        system_instruction: `${MOHIT_CREATOR_IDENTITY}\n\nYou are MOHIT Vision. Carefully examine the uploaded image and answer clearly, accurately, and thoroughly. Match the user’s language (Bengali, English, Hindi, or Banglish).`,
        store: false,
        stream: false,
      }),
      25_000,
      'Vision analysis'
    );
    const text = interaction.output_text || 'I could not analyze this image.';
    trackUsage('vision', userId, 600, false);
    res.json({ text, model });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('vision', userId, 0, true);
    addSystemLog('error', 'api/vision', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

// ---------------- Image Generation & Editing ----------------
const imageGenSchema = z.object({
  userId: z.string().max(128).optional(),
  prompt: z.string().min(1).max(2000),
  style: z.string().max(80).optional(),
  aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']).optional(),
});

app.post('/api/image/generate', async (req: Request, res: Response) => {
  const parsed = imageGenSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid image generation prompt.' });
    return;
  }
  const { userId, prompt, style, aspectRatio = '1:1' } = parsed.data;
  if (!checkFeatureAndUser('image', userId, res, req)) return;

  try {
    const styledPrompt = style && style !== 'Default' ? `${prompt}, ${style} style` : prompt;
    const model = state.settings.imageModel || 'gemini-3.1-flash-lite-image';
    const interaction = await withTimeout(
      ai.interactions.create({
        model,
        input: styledPrompt,
        response_format: {
          type: 'image',
          aspect_ratio: aspectRatio,
        },
        store: false,
        stream: false,
      }, { maxRetries: 0 }),
      25_000,
      'Image generation'
    );

    const img = interaction.output_image;
    if (!img?.data) {
      throw new Error('The image model did not return image bytes for this prompt.');
    }
    const mimeType = img.mime_type || 'image/png';
    trackUsage('image', userId, 900, false);
    res.json({
      dataUrl: `data:${mimeType};base64,${img.data}`,
      mimeType,
      model,
    });
  } catch (err) {
    const formatted = isQuotaOrRateError(err)
      ? {
          status: 429,
          code: 'IMAGE_PAID_KEY_REQUIRED',
          message:
            'Image generation requires a billing-enabled Gemini API key (Free Tier allows 0 image requests/day). Upgrade or select a paid key in Settings > Secrets. Vision Q&A works immediately on your current key.',
        }
      : formatGeminiError(err);
    trackUsage('image', userId, 0, true);
    addSystemLog('error', 'api/image/generate', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

const imageEditSchema = z.object({
  userId: z.string().max(128).optional(),
  prompt: z.string().min(1).max(2000),
  imageBase64: z.string().min(10).max(12_000_000),
  mimeType: z.string().min(5).max(80),
});

app.post('/api/image/edit', async (req: Request, res: Response) => {
  const parsed = imageEditSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid image edit payload.' });
    return;
  }
  const { userId, prompt, imageBase64, mimeType } = parsed.data;
  if (!mimeType.startsWith('image/')) {
    res.status(400).json({ error: 'Please upload a valid image file.' });
    return;
  }
  if (!checkFeatureAndUser('image', userId, res, req)) return;

  try {
    const model = state.settings.imageModel || 'gemini-3.1-flash-lite-image';
    const interaction = await withTimeout(
      ai.interactions.create({
        model,
        input: [
          { type: 'image', data: imageBase64, mime_type: mimeType },
          { type: 'text', text: prompt },
        ],
        response_format: { type: 'image' },
        store: false,
        stream: false,
      }, { maxRetries: 0 }),
      25_000,
      'Image editing'
    );

    const img = interaction.output_image;
    if (!img?.data) {
      throw new Error('The image editing model did not return an edited image.');
    }
    const outMime = img.mime_type || 'image/png';
    trackUsage('image', userId, 950, false);
    res.json({
      dataUrl: `data:${outMime};base64,${img.data}`,
      mimeType: outMime,
      model,
    });
  } catch (err) {
    const formatted = isQuotaOrRateError(err)
      ? {
          status: 429,
          code: 'IMAGE_PAID_KEY_REQUIRED',
          message:
            'Image editing requires a billing-enabled Gemini API key (Free Tier allows 0 image requests/day). Upgrade or select a paid key in Settings > Secrets.',
        }
      : formatGeminiError(err);
    trackUsage('image', userId, 0, true);
    addSystemLog('error', 'api/image/edit', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

// ---------------- PDF & Document Analysis ----------------
const docSchema = z.object({
  userId: z.string().max(128).optional(),
  fileName: z.string().min(1).max(160),
  mimeType: z.string().min(3).max(120),
  base64: z.string().min(4).max(14_000_000),
  action: z.enum(['summarize', 'keypoints', 'qa', 'quiz', 'actions']),
  question: z.string().max(2000).optional(),
});

app.post('/api/document', async (req: Request, res: Response) => {
  const parsed = docSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid document payload.' });
    return;
  }
  const { userId, fileName, mimeType, base64, action, question } = parsed.data;
  if (!checkFeatureAndUser('pdf', userId, res, req)) return;

  const actionPrompts: Record<string, string> = {
    summarize: 'Provide a clear, executive summary of this document with main sections.',
    keypoints: 'Extract the most important key points, facts, numbers, and conclusions as concise bullet points.',
    qa: `Answer this specific question strictly based on the document: ${question || 'What is this document about?'}`,
    quiz: 'Create a 5-question multiple-choice quiz with answers and brief explanations based on this document.',
    actions: 'List all action items, tasks, deadlines, and recommendations mentioned in this document.',
  };

  try {
    const model = state.settings.defaultModel || 'gemini-3.5-flash-lite';
    const blocks: Array<Record<string, unknown>> = [];
    if (mimeType === 'application/pdf') {
      blocks.push({ type: 'document', mime_type: 'application/pdf', data: base64 });
    } else if (mimeType.startsWith('text/') || fileName.endsWith('.md') || fileName.endsWith('.txt') || fileName.endsWith('.csv') || fileName.endsWith('.json')) {
      const textContent = Buffer.from(base64, 'base64').toString('utf-8').slice(0, 60000);
      blocks.push({ type: 'text', text: `Document (${fileName}):\n\n${textContent}` });
    } else {
      res.status(400).json({ error: 'Supported formats: PDF, TXT, MD, CSV, and JSON.' });
      return;
    }
    blocks.push({ type: 'text', text: actionPrompts[action] });

    const interaction = await withTimeout(
      ai.interactions.create({
        model,
        input: blocks as Parameters<typeof ai.interactions.create>[0]['input'],
        system_instruction: `${MOHIT_CREATOR_IDENTITY}\n\nYou are MOHIT Document Analyst. Provide structured, accurate Markdown responses based directly on the uploaded file.`,
        store: false,
        stream: false,
      }),
      25_000,
      'Document analysis'
    );
    const text = interaction.output_text || 'Unable to analyze document.';
    trackUsage('pdf', userId, 800, false);
    res.json({ text, model });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('pdf', userId, 0, true);
    addSystemLog('error', 'api/document', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

// ---------------- AI Extra Tools (Translator, Email, Study, Document Gen, Task Plan) ----------------
const toolsSchema = z.object({
  userId: z.string().max(128).optional(),
  tool: z.enum(['translate', 'email', 'document', 'study', 'tasks']),
  input: z.string().min(1).max(16000),
  targetLanguage: z.string().max(60).optional(),
  tone: z.string().max(60).optional(),
});

app.post('/api/tools', async (req: Request, res: Response) => {
  const parsed = toolsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tool request.' });
    return;
  }
  const { userId, tool, input, targetLanguage = 'English', tone = 'Professional' } = parsed.data;
  if (!checkFeatureAndUser('tools', userId, res, req)) return;

  const instructions: Record<string, string> = {
    translate: `Translate the user's text accurately and naturally into ${targetLanguage}. Preserve meaning, nuance, and formatting. If Banglish is requested, write Bengali naturally in English letters.`,
    email: `Write a polished, ready-to-send email in a ${tone} tone. Include a clear Subject line, greeting, body, and sign-off.`,
    document: `Generate a structured, complete professional document in Markdown (${tone} tone) ready to copy or export.`,
    study: `Act as an expert study tutor. Explain the topic or solve the math problem step by step, include clear examples, key formulas/definitions, and 3 quick self-check questions.`,
    tasks: `Break the user's goal into a practical, ordered action plan with realistic milestones, priorities (High/Medium/Low), and concise bullet steps.`,
  };

  try {
    const model = state.settings.defaultModel || 'gemini-3.5-flash-lite';
    const genCfg = getFastGenerationConfig(model);
    const interaction = await withTimeout(
      ai.interactions.create({
        model,
        input,
        system_instruction: `${MOHIT_CREATOR_IDENTITY}\n\n${instructions[tool]}`,
        store: false,
        stream: false,
        ...(genCfg ? { generation_config: genCfg } : {}),
      }, { maxRetries: 1 }),
      28_000,
      'AI tool request'
    );
    const text = interaction.output_text || '';
    trackUsage('tools', userId, Math.ceil((input.length + text.length) / 4), false);
    res.json({ text, model });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('tools', userId, 0, true);
    addSystemLog('error', 'api/tools', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

// ---------------- Voice: Neural TTS & Audio Transcription ----------------
const ttsSchema = z.object({
  userId: z.string().max(128).optional(),
  text: z.string().min(1).max(2000),
  voice: z.enum(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']).optional(),
});

app.post('/api/tts', async (req: Request, res: Response) => {
  const parsed = ttsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid TTS input.' });
    return;
  }
  const { userId, text, voice = 'Charon' } = parsed.data;
  if (!checkFeatureAndUser('voice', userId, res, req)) return;

  try {
    const interaction = await withTimeout(
      audioAi.interactions.create(
        {
          model: 'gemini-3.8-flash-lite-tts',
          input: [
            {
              type: 'text',
              text: text.slice(0, 1500),
              annotations: [
                {
                  type: 'speech_metadata',
                  style: 'Calm, articulate, intelligent personal assistant voice',
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [{ voice }],
          },
          store: false,
          stream: false,
        },
        { maxRetries: 0 }
      ),
      15_000,
      'Voice TTS'
    );

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({ error: 'No audio returned by TTS model.' });
      return;
    }
    trackUsage('voice', userId, 200, false);
    res.json({
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
    });
  } catch (err) {
    const formatted = isQuotaOrRateError(err)
      ? {
          status: 429,
          code: 'TTS_QUOTA_EXCEEDED',
          message: 'Neural TTS daily quota reached on this API key — using browser voice automatically.',
        }
      : formatGeminiError(err);
    trackUsage('voice', userId, 0, true);
    addSystemLog('error', 'api/tts', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

app.post('/api/tts/stream', async (req: Request, res: Response) => {
  const parsed = ttsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid TTS input.' });
    return;
  }
  const { userId, text, voice = 'Charon' } = parsed.data;
  if (!checkFeatureAndUser('voice', userId, res, req)) return;

  initSse(res);
  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) clientClosed = true;
  });

  try {
    const stream = await withTimeout(
      audioAi.interactions.create(
        {
          model: 'gemini-3.8-flash-lite-tts',
          input: [
            {
              type: 'text',
              text: text.slice(0, 1200),
              annotations: [
                {
                  type: 'speech_metadata',
                  style: 'Calm, warm, articulate real-time assistant voice',
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [{ voice }],
          },
          store: false,
          stream: true,
        },
        { maxRetries: 0 }
      ),
      15_000,
      'Voice TTS stream'
    );

    let chunkCount = 0;
    for await (const event of stream) {
      if (clientClosed) break;
      const ev = event as {
        event_type?: string;
        delta?: { type?: string; data?: string };
      };
      if (ev.event_type === 'step.delta' && ev.delta?.type === 'audio' && ev.delta.data) {
        chunkCount++;
        writeSse(res, { type: 'audio', data: ev.delta.data, sampleRate: 24000 });
      }
    }

    if (clientClosed) {
      res.end();
      return;
    }

    if (chunkCount === 0) {
      writeSse(res, { type: 'error', error: 'No audio chunks returned by TTS model.' });
      res.end();
      return;
    }

    trackUsage('voice', userId, 180, false);
    writeSse(res, { type: 'done', sampleRate: 24000, chunks: chunkCount });
    res.end();
  } catch (err) {
    if (clientClosed) {
      res.end();
      return;
    }
    const formatted = isQuotaOrRateError(err)
      ? {
          status: 429,
          code: 'TTS_QUOTA_EXCEEDED',
          message: 'Neural TTS daily quota reached on this API key — using browser voice automatically.',
        }
      : formatGeminiError(err);
    trackUsage('voice', userId, 0, true);
    addSystemLog('error', 'api/tts/stream', formatted.message);
    writeSse(res, { type: 'error', error: formatted.message, code: formatted.code });
    res.end();
  }
});

const transcribeSchema = z.object({
  userId: z.string().max(128).optional(),
  audioBase64: z.string().min(10).max(12_000_000),
  mimeType: z.string().min(5).max(80),
});

app.post('/api/transcribe', async (req: Request, res: Response) => {
  const parsed = transcribeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid audio payload.' });
    return;
  }
  const { userId, audioBase64, mimeType } = parsed.data;
  if (!checkFeatureAndUser('voice', userId, res, req)) return;

  try {
    const interaction = await withTimeout(
      audioAi.interactions.create(
        {
          model: 'gemini-3.5-transcribe',
          input: [
            { type: 'audio', data: audioBase64, mime_type: mimeType },
            {
              type: 'text',
              text: 'Transcribe the spoken words accurately in their original language (Bengali in Bengali script, Hindi in Devanagari, English in English, or Banglish as spoken). Return ONLY the transcript text with no extra commentary. If there is only silence, breathing, or background noise with no clear speech, return an empty string.',
            },
          ],
          store: false,
          stream: false,
        },
        { maxRetries: 1 }
      ),
      20_000,
      'Audio transcription'
    );
    trackUsage('voice', userId, 200, false);
    const cleaned = (interaction.output_text || '').trim();
    res.json({ text: cleaned });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('voice', userId, 0, true);
    addSystemLog('error', 'api/transcribe', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

// ---------------- AI App Builder (Multi-File Generation, Validation, Auto-Fix, ZIP Export) ----------------
function sanitizeZipPath(rawPath: string): string | null {
  const cleaned = rawPath
    .replace(/\\/g, '/')
    .replace(/\0/g, '')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')
    .trim();
  if (!cleaned || cleaned.includes('..') || cleaned.startsWith('/') || cleaned.length > 200) {
    return null;
  }
  const segments = cleaned.split('/').filter((s) => s && s !== '.');
  if (segments.length === 0) return null;
  if (segments.some((s) => s === '..' || /[<>:"|?*]/.test(s))) return null;
  return segments.join('/');
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Pure Node.js PKZIP builder (store method, zero shell execution, path-confined entries)
function buildZipBuffer(files: Array<{ path: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const seen = new Set<string>();

  for (const file of files) {
    const safePath = sanitizeZipPath(file.path);
    if (!safePath || seen.has(safePath)) continue;
    seen.add(safePath);

    const nameBuf = Buffer.from(safePath, 'utf-8');
    const dataBuf = Buffer.from(file.content ?? '', 'utf-8');
    const checksum = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(0, 8); // store (no compression)
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(seen.size, 8);
  eocd.writeUInt16LE(seen.size, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function checkBalancedBraces(content: string): { ok: boolean; diff: number } {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '/' && next === '/') {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
    }
    if (ch === '"' && !inSingle && content[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === "'" && !inDouble && content[i - 1] !== '\\') inSingle = !inSingle;
    else if (!inSingle && !inDouble) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
  }
  return { ok: depth === 0, diff: depth };
}

function validateAppFiles(
  platform: 'android-kotlin' | 'android-java' | 'web-html',
  files: StoredAppProjectFile[]
): StoredAppValidationIssue[] {
  const issues: StoredAppValidationIssue[] = [];
  if (files.length === 0) {
    issues.push({ file: '(project)', severity: 'error', message: 'Project contains no source files.' });
    return issues;
  }

  const paths = files.map((f) => f.path.toLowerCase());

  if (platform === 'android-kotlin' || platform === 'android-java') {
    if (!paths.some((p) => p.endsWith('androidmanifest.xml'))) {
      issues.push({
        file: 'app/src/main/AndroidManifest.xml',
        severity: 'error',
        message: 'Missing AndroidManifest.xml required for Android builds.',
      });
    }
    if (!paths.some((p) => p.endsWith('build.gradle') || p.endsWith('build.gradle.kts'))) {
      issues.push({
        file: 'app/build.gradle',
        severity: 'error',
        message: 'Missing Gradle build script (build.gradle or build.gradle.kts).',
      });
    }
    const targetExt = platform === 'android-kotlin' ? '.kt' : '.java';
    if (!paths.some((p) => p.endsWith(targetExt))) {
      issues.push({
        file: `(source)`,
        severity: 'error',
        message: `Expected at least one ${targetExt} source file for ${platform}.`,
      });
    }
  } else if (!paths.some((p) => p.endsWith('.html'))) {
    issues.push({
      file: 'index.html',
      severity: 'error',
      message: 'Missing index.html entry point for Web App.',
    });
  }

  for (const f of files) {
    const lower = f.path.toLowerCase();
    if (!sanitizeZipPath(f.path)) {
      issues.push({ file: f.path, severity: 'error', message: 'Invalid or unsafe file path.' });
      continue;
    }
    if (!f.content.trim()) {
      issues.push({ file: f.path, severity: 'warning', message: 'File is empty.' });
      continue;
    }
    if (lower.endsWith('.json')) {
      try {
        JSON.parse(f.content);
      } catch (e) {
        issues.push({
          file: f.path,
          severity: 'error',
          message: `Invalid JSON: ${e instanceof Error ? e.message : 'parse error'}`,
        });
      }
    } else if (lower.endsWith('.js') && !f.content.includes('export ') && !f.content.includes('import ')) {
      try {
        // Parse-only syntax check (never executes the script)
        new vm.Script(f.content, { filename: f.path });
      } catch (e) {
        issues.push({
          file: f.path,
          severity: 'error',
          message: `JavaScript syntax error: ${e instanceof Error ? e.message.split('\n')[0] : 'invalid syntax'}`,
        });
      }
    } else if (lower.endsWith('.kt') || lower.endsWith('.java') || lower.endsWith('.css')) {
      const balance = checkBalancedBraces(f.content);
      if (!balance.ok) {
        issues.push({
          file: f.path,
          severity: 'error',
          message: `Unbalanced curly braces (net difference: ${balance.diff > 0 ? '+' : ''}${balance.diff}).`,
        });
      }
      if ((lower.endsWith('.kt') || lower.endsWith('.java')) && !/\bpackage\s+[\w.]+/.test(f.content)) {
        issues.push({
          file: f.path,
          severity: 'warning',
          message: 'No package declaration found at top of source file.',
        });
      }
    } else if (lower.endsWith('.html')) {
      if (!/<html|<!doctype/i.test(f.content)) {
        issues.push({
          file: f.path,
          severity: 'warning',
          message: 'HTML file is missing <!DOCTYPE html> or <html> wrapper.',
        });
      }
      const scriptMatch = f.content.match(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi) || [];
      for (const block of scriptMatch) {
        const inner = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
        if (!inner || /src=/.test(block.slice(0, 60)) || /\b(import|export)\s/.test(inner)) continue;
        try {
          new vm.Script(inner, { filename: f.path });
        } catch (e) {
          issues.push({
            file: f.path,
            severity: 'error',
            message: `Inline script syntax error: ${e instanceof Error ? e.message.split('\n')[0] : 'invalid JS'}`,
          });
        }
      }
    } else if (lower.endsWith('.xml')) {
      const opens = (f.content.match(/<[a-zA-Z][\w:.-]*(\s[^>]*)?(?<!\/)>/g) || []).length;
      const closes = (f.content.match(/<\/[a-zA-Z][\w:.-]*>/g) || []).length;
      if (opens !== closes) {
        issues.push({
          file: f.path,
          severity: 'warning',
          message: `XML tag count mismatch (${opens} opening vs ${closes} closing tags).`,
        });
      }
    }

    if (/TODO:|FIXME:|\/\/\s*add\s+code\s+here/i.test(f.content)) {
      issues.push({
        file: f.path,
        severity: 'warning',
        message: 'Contains placeholder comment that may need completion.',
      });
    }
  }
  return issues;
}

function makeDefaultAppIconSvg(name: string, color: string): string {
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#0EA5E9';
  const letter = (name.trim()[0] || 'A').toUpperCase().replace(/[^A-Z0-9]/, 'A');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${safeColor}"/><stop offset="100%" stop-color="#0F172A"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#g)"/><text x="64" y="82" text-anchor="middle" font-family="system-ui,sans-serif" font-size="60" font-weight="700" fill="#FFFFFF">${letter}</text></svg>`;
}

function buildGitHubActionsApkWorkflow(proj: StoredAppProject): string {
  return [
    `name: Build ${proj.name} APK`,
    '',
    'on:',
    '  push:',
    '    branches: [ main, master ]',
    '  workflow_dispatch:',
    '',
    'jobs:',
    '  build-apk:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Checkout source',
    '        uses: actions/checkout@v4',
    '',
    '      - name: Set up JDK 17',
    '        uses: actions/setup-java@v4',
    '        with:',
    "          distribution: 'temurin'",
    "          java-version: '17'",
    '',
    '      - name: Setup Gradle',
    '        uses: gradle/actions/setup-gradle@v4',
    '        with:',
    "          gradle-version: '8.7'",
    '',
    '      - name: Build Debug APK',
    '        run: |',
    '          if [ -f "./gradlew" ]; then',
    '            chmod +x ./gradlew && ./gradlew --no-daemon assembleDebug',
    '          else',
    '            gradle --no-daemon assembleDebug',
    '          fi',
    '',
    '      - name: Upload APK artifact',
    '        uses: actions/upload-artifact@v4',
    '        with:',
    '          name: app-debug-apk',
    '          path: app/build/outputs/apk/debug/app-debug.apk',
    '',
  ].join('\n');
}

function buildReadmeForProject(proj: StoredAppProject): string {
  const isAndroid = proj.platform !== 'web-html';
  return [
    `# ${proj.name}`,
    '',
    proj.description,
    '',
    `- **Platform:** ${proj.platform}`,
    `- **Package:** ${proj.packageName}`,
    `- **Generated by:** MOHIT AI App Builder`,
    '',
    '## Included Files',
    ...proj.files.map((f) => `- \`${f.path}\``),
    ...(isAndroid ? ['- `.github/workflows/build-apk.yml` (Automatic Cloud APK build)'] : []),
    '',
    ...(proj.dependencies.length > 0
      ? ['## Dependencies', ...proj.dependencies.map((d) => `- \`${d}\``), '']
      : []),
    isAndroid
      ? [
          '## How to Get the Real Installable APK (2 Options)',
          '',
          '### Option 1: Free Cloud APK Build (No Android Studio needed)',
          '1. Extract this ZIP and push the files to a free GitHub repository.',
          '2. Open the **Actions** tab on GitHub — `.github/workflows/build-apk.yml` runs automatically.',
          '3. After ~2 minutes, download **app-debug-apk** directly from the workflow run.',
          '',
          '### Option 2: Build Locally in Android Studio',
          '1. Extract this ZIP archive.',
          '2. Open the extracted folder in **Android Studio** (JDK 17 + Android SDK).',
          '3. Let Gradle sync dependencies automatically.',
          '4. Run **Build > Build Bundle(s) / APK(s) > Build APK(s)** or `./gradlew assembleDebug`.',
          '5. Find your APK at `app/build/outputs/apk/debug/app-debug.apk`.',
        ].join('\n')
      : [
          '## How to Run',
          '1. Extract this ZIP archive.',
          '2. Open `index.html` in any modern web browser (or deploy to Vercel / Netlify / GitHub Pages).',
        ].join('\n'),
    '',
  ].join('\n');
}

const BUILDS_DIR = path.join(DATA_DIR, 'builds');

function safeProjectId(id: string): string | null {
  return /^[a-zA-Z0-9_-]{4,64}$/.test(id) ? id : null;
}

function getProjectBuildDir(projectId: string): string | null {
  const safeId = safeProjectId(projectId);
  if (!safeId) return null;
  const root = path.resolve(BUILDS_DIR, safeId);
  if (!root.startsWith(path.resolve(BUILDS_DIR) + path.sep)) return null;
  return root;
}

function findExecutable(bin: string): string | undefined {
  try {
    const out = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out ? out.split('\n')[0] : undefined;
  } catch {
    return undefined;
  }
}

let cachedHasEsbuild: boolean | null = null;
async function loadEsbuildSafe(): Promise<typeof import('esbuild') | null> {
  if (cachedHasEsbuild === false) return null;
  try {
    const mod = await import('esbuild');
    cachedHasEsbuild = true;
    return mod;
  } catch {
    cachedHasEsbuild = false;
    return null;
  }
}

async function detectBuildEnv() {
  const javaPath = findExecutable('java');
  const javacPath = findExecutable('javac');
  const gradlePath = findExecutable('gradle');
  const sdkManagerPath = findExecutable('sdkmanager');
  const androidSdkEnv = process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME || undefined;
  const hasJdk = Boolean(javaPath && javacPath);
  const hasGradle = Boolean(gradlePath);
  const hasAndroidSdk = Boolean(
    sdkManagerPath || (androidSdkEnv && fs.existsSync(androidSdkEnv))
  );
  const hasEsbuild = Boolean(await loadEsbuildSafe());
  const remoteBuildServerConfigured = Boolean(process.env.ANDROID_BUILD_SERVER_URL);
  const apkCompilerAvailable = hasJdk && hasGradle && hasAndroidSdk;

  let isolatedWorkspaceReady = false;
  try {
    fs.mkdirSync(BUILDS_DIR, { recursive: true });
    isolatedWorkspaceReady = true;
  } catch {
    isolatedWorkspaceReady = false;
  }

  return {
    apkCompilerAvailable,
    hasJdk,
    hasGradle,
    hasAndroidSdk,
    hasEsbuild,
    zipExportAvailable: true,
    validatorAvailable: true,
    isolatedWorkspaceReady,
    remoteBuildServerConfigured,
    buildMode: apkCompilerAvailable ? ('full-android' as const) : ('web-only-no-android-sdk' as const),
    detectedPaths: {
      ...(javaPath ? { java: javaPath } : {}),
      ...(gradlePath ? { gradle: gradlePath } : {}),
      ...(androidSdkEnv ? { androidSdk: androidSdkEnv } : {}),
    },
    message: apkCompilerAvailable
      ? 'Full Android SDK, JDK, and Gradle toolchain detected. Native APK compilation is enabled.'
      : 'Native Android APK compilation requires JDK 17+, Gradle, and Android SDK (not installed on this cloud host). Web App bundling/validation (esbuild), Android project creation, Gradle/XML/source validation, automatic error repair, interactive preview, and downloadable ZIP archives are fully operational.',
  };
}

function checkXmlWellFormed(content: string): { ok: boolean; message?: string } {
  // Strip XML declaration, comments, and CDATA sections before checking tag balance
  const cleaned = content
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');

  const stack: string[] = [];
  const tagRegex = /<\/?([a-zA-Z_][\w:.-]*)(?:\s[^<>]*?)?(\/?)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0];
    const tag = match[1];
    const selfClosing = match[2] === '/';
    if (full.startsWith('</')) {
      const top = stack.pop();
      if (top !== tag) {
        return {
          ok: false,
          message: top
            ? `XML closing tag </${tag}> does not match open tag <${top}>.`
            : `Unexpected XML closing tag </${tag}>.`,
        };
      }
    } else if (!selfClosing) {
      stack.push(tag);
    }
  }
  if (stack.length > 0) {
    return { ok: false, message: `Unclosed XML tag <${stack[stack.length - 1]}>.` };
  }
  return { ok: true };
}

function bundleWebPreviewHtml(files: StoredAppProjectFile[], fallbackTitle: string): string {
  const htmlFile =
    files.find((f) => f.path.toLowerCase() === 'index.html') ||
    files.find((f) => f.path.toLowerCase().endsWith('.html'));
  if (!htmlFile) {
    return `<!doctype html><html><body style="font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;padding:24px;"><h2>${fallbackTitle.replace(/[<>]/g, '')}</h2><p>No index.html entry point found in this project.</p></body></html>`;
  }
  let html = htmlFile.content;
  // Inline local CSS <link rel="stylesheet" href="...">
  html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi, (full, href: string) => {
    if (/^(https?:|data:|\/\/)/i.test(href)) return full;
    const norm = href.replace(/^\.\//, '').toLowerCase();
    const css = files.find((f) => f.path.toLowerCase() === norm || f.path.toLowerCase().endsWith(`/${norm}`));
    return css ? `<style>\n/* ${css.path} */\n${css.content}\n</style>` : full;
  });
  // Inline local JS <script src="..."></script>
  html = html.replace(/<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi, (full, src: string) => {
    if (/^(https?:|data:|\/\/)/i.test(src)) return full;
    const norm = src.replace(/^\.\//, '').toLowerCase();
    const js = files.find((f) => f.path.toLowerCase() === norm || f.path.toLowerCase().endsWith(`/${norm}`));
    return js ? `<script>\n/* ${js.path} */\n${js.content.replace(/<\/script/gi, '<\\/script')}\n</script>` : full;
  });
  return html;
}

function makeBuildLog(
  stage: StoredAppBuildStage,
  level: StoredAppBuildLogEntry['level'],
  message: string
): StoredAppBuildLogEntry {
  return { timestamp: new Date().toISOString(), stage, level, message };
}

function writeProjectWorkspace(project: StoredAppProject, logs: StoredAppBuildLogEntry[]): string | null {
  const dir = getProjectBuildDir(project.id);
  if (!dir) return null;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of project.files) {
      const safeRel = sanitizeZipPath(f.path);
      if (!safeRel) continue;
      const target = path.resolve(dir, safeRel);
      if (!target.startsWith(dir + path.sep)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content, 'utf8');
    }
    fs.writeFileSync(path.join(dir, 'README.md'), buildReadmeForProject(project), 'utf8');
    fs.writeFileSync(path.join(dir, 'app-icon.svg'), project.iconSvg || makeDefaultAppIconSvg(project.name, project.primaryColor), 'utf8');
    fs.writeFileSync(
      path.join(dir, 'build.log'),
      logs.map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] [${l.stage}] ${l.message}`).join('\n') + '\n',
      'utf8'
    );
    return dir;
  } catch (err) {
    logs.push(makeBuildLog('writing-files', 'error', `Failed to write workspace: ${err instanceof Error ? err.message : String(err)}`));
    return null;
  }
}

function appendBuildLogFile(projectId: string, logs: StoredAppBuildLogEntry[]) {
  const dir = getProjectBuildDir(projectId);
  if (!dir || !fs.existsSync(dir)) return;
  try {
    fs.writeFileSync(
      path.join(dir, 'build.log'),
      logs.map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] [${l.stage}] ${l.message}`).join('\n') + '\n',
      'utf8'
    );
  } catch {
    // Non-fatal
  }
}

function checkDependenciesAndConfig(
  platform: StoredAppProject['platform'],
  files: StoredAppProjectFile[]
): StoredAppValidationIssue[] {
  const issues: StoredAppValidationIssue[] = [];
  const lowerMap = new Map(files.map((f) => [f.path.toLowerCase(), f]));

  if (platform === 'android-kotlin' || platform === 'android-java') {
    const appGradle = lowerMap.get('app/build.gradle.kts') || lowerMap.get('app/build.gradle');
    const settingsGradle = lowerMap.get('settings.gradle.kts') || lowerMap.get('settings.gradle');
    const manifest = lowerMap.get('app/src/main/androidmanifest.xml');

    if (!settingsGradle) {
      issues.push({
        file: platform === 'android-kotlin' ? 'settings.gradle.kts' : 'settings.gradle',
        severity: 'warning',
        message: 'Missing root settings.gradle file (needed by Android Studio / Gradle).',
      });
    }
    if (!appGradle) {
      issues.push({
        file: platform === 'android-kotlin' ? 'app/build.gradle.kts' : 'app/build.gradle',
        severity: 'error',
        message: 'Missing app module Gradle build file.',
      });
    } else {
      if (!/compileSdk|compileSdkVersion/.test(appGradle.content)) {
        issues.push({
          file: appGradle.path,
          severity: 'warning',
          message: 'No compileSdk version declared in app build script.',
        });
      }
      if (!/dependencies\s*\{/.test(appGradle.content)) {
        issues.push({
          file: appGradle.path,
          severity: 'warning',
          message: 'No dependencies { } block found in app build script.',
        });
      }
    }
    if (manifest && !/package=|android:name=/.test(manifest.content)) {
      issues.push({
        file: manifest.path,
        severity: 'warning',
        message: 'AndroidManifest.xml may be missing an Activity declaration.',
      });
    }
    // Check strict XML well-formedness on all XML files
    for (const f of files) {
      if (f.path.toLowerCase().endsWith('.xml')) {
        const xmlCheck = checkXmlWellFormed(f.content);
        if (!xmlCheck.ok) {
          issues.push({
            file: f.path,
            severity: 'error',
            message: xmlCheck.message || 'Malformed XML file.',
          });
        }
      }
    }
  } else {
    // Web HTML local asset reference check
    const html = lowerMap.get('index.html');
    if (html) {
      const refs = [
        ...html.content.matchAll(/(?:src|href)=["']([^"']+)["']/gi),
      ].map((m) => m[1]);
      for (const ref of refs) {
        if (/^(https?:|data:|#|mailto:|tel:|\/\/)/i.test(ref)) continue;
        const norm = ref.replace(/^\.\//, '').toLowerCase();
        if (!lowerMap.has(norm) && !files.some((f) => f.path.toLowerCase().endsWith(`/${norm}`))) {
          issues.push({
            file: html.path,
            severity: 'warning',
            message: `Referenced local asset "${ref}" was not found in project files.`,
          });
        }
      }
    }
  }
  return issues;
}

async function runCompilerChecks(
  project: StoredAppProject,
  emit: (entry: StoredAppBuildLogEntry) => void
): Promise<{
  issues: StoredAppValidationIssue[];
  apkAvailable: boolean;
  apkFileSize?: number;
  apkPath?: string;
  toolchainSummary: string;
}> {
  const issues: StoredAppValidationIssue[] = [
    ...validateAppFiles(project.platform, project.files),
    ...checkDependenciesAndConfig(project.platform, project.files),
  ];

  // Deduplicate identical messages
  const seen = new Set<string>();
  const dedupedIssues = issues.filter((i) => {
    const k = `${i.file}|${i.severity}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // Real esbuild compile-check for JS / CSS / inline HTML scripts
  const esbuild = await loadEsbuildSafe();
  if (esbuild) {
    for (const f of project.files) {
      const lower = f.path.toLowerCase();
      if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
        try {
          await esbuild.transform(f.content, { loader: 'js', sourcefile: f.path });
          emit(makeBuildLog('compiling', 'info', `esbuild compiled ${f.path} cleanly.`));
        } catch (err) {
          const e = err as { errors?: Array<{ text: string; location?: { line?: number } }> };
          const first = e.errors?.[0];
          dedupedIssues.push({
            file: f.path,
            line: first?.location?.line,
            severity: 'error',
            message: `Compiler error: ${first?.text || (err instanceof Error ? err.message : 'syntax error')}`,
          });
        }
      } else if (lower.endsWith('.css')) {
        try {
          await esbuild.transform(f.content, { loader: 'css', sourcefile: f.path });
          emit(makeBuildLog('compiling', 'info', `esbuild compiled ${f.path} cleanly.`));
        } catch (err) {
          const e = err as { errors?: Array<{ text: string; location?: { line?: number } }> };
          const first = e.errors?.[0];
          dedupedIssues.push({
            file: f.path,
            line: first?.location?.line,
            severity: 'error',
            message: `CSS compile error: ${first?.text || 'invalid CSS'}`,
          });
        }
      } else if (lower.endsWith('.html')) {
        const blocks = f.content.match(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi) || [];
        for (const block of blocks) {
          if (/src=/i.test(block.slice(0, 80))) continue;
          const inner = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
          if (!inner) continue;
          try {
            await esbuild.transform(inner, { loader: 'js', sourcefile: `${f.path} (inline script)` });
          } catch (err) {
            const e = err as { errors?: Array<{ text: string; location?: { line?: number } }> };
            const first = e.errors?.[0];
            dedupedIssues.push({
              file: f.path,
              line: first?.location?.line,
              severity: 'error',
              message: `Inline script compile error: ${first?.text || 'invalid JS'}`,
            });
          }
        }
      }
    }
  }

  // Android toolchain check / real Gradle execution if installed
  const env = await detectBuildEnv();
  if (project.platform !== 'web-html') {
    if (env.apkCompilerAvailable) {
      const dir = getProjectBuildDir(project.id);
      if (dir) {
        emit(makeBuildLog('compiling', 'info', 'Android SDK + JDK + Gradle found. Running gradle --no-daemon assembleDebug...'));
        try {
          const output = execFileSync('gradle', ['--no-daemon', 'assembleDebug'], {
            cwd: dir,
            encoding: 'utf8',
            timeout: 180_000,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          emit(makeBuildLog('compiling', 'info', output.slice(-2000)));
          const apkCandidate = path.join(dir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
          if (fs.existsSync(apkCandidate)) {
            const artifactDir = path.join(dir, 'artifacts');
            fs.mkdirSync(artifactDir, { recursive: true });
            const destApk = path.join(artifactDir, 'app-debug.apk');
            fs.copyFileSync(apkCandidate, destApk);
            const stat = fs.statSync(destApk);
            emit(makeBuildLog('compiling', 'success', `APK compiled successfully (${stat.size} bytes).`));
            return {
              issues: dedupedIssues,
              apkAvailable: true,
              apkFileSize: stat.size,
              apkPath: destApk,
              toolchainSummary: 'Compiled via local Gradle + Android SDK',
            };
          }
          emit(makeBuildLog('compiling', 'error', 'Gradle exited without producing app-debug.apk.'));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emit(makeBuildLog('compiling', 'error', `Gradle build failed: ${msg.slice(0, 1000)}`));
          dedupedIssues.push({
            file: 'app/build.gradle',
            severity: 'error',
            message: `Gradle compilation failed: ${msg.split('\n')[0]}`,
          });
        }
      }
      return {
        issues: dedupedIssues,
        apkAvailable: false,
        toolchainSummary: 'Android SDK present; Gradle build did not produce an APK.',
      };
    } else {
      const missing: string[] = [];
      if (!env.hasJdk) missing.push('JDK 17+');
      if (!env.hasGradle) missing.push('Gradle');
      if (!env.hasAndroidSdk) missing.push('Android SDK');
      const summary = `APK compiler unavailable on this cloud host (missing: ${missing.join(', ')}). Source code, Gradle scripts, XML, and brace checks ran cleanly.`;
      emit(makeBuildLog('compiling', 'warn', summary));
      return {
        issues: dedupedIssues,
        apkAvailable: false,
        toolchainSummary: summary,
      };
    }
  }

  // Web HTML app: esbuild compiled cleanly if 0 errors
  const webErrs = dedupedIssues.filter((i) => i.severity === 'error').length;
  const webSummary = esbuild
    ? `Web App validated and compiled via esbuild (${webErrs} error${webErrs === 1 ? '' : 's'}).`
    : `Web App syntax checked via Node vm.Script (${webErrs} error${webErrs === 1 ? '' : 's'}).`;
  emit(makeBuildLog('compiling', webErrs === 0 ? 'success' : 'error', webSummary));
  return {
    issues: dedupedIssues,
    apkAvailable: false,
    toolchainSummary: webSummary,
  };
}

function safeJsonParseFromModel<T>(raw: string): T {
  let cleaned = raw.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error('AI returned malformed project JSON. Please retry.');
  }
}

async function callBuilderModel(
  input: string,
  systemInstruction: string,
  timeoutMs = 75_000
): Promise<string> {
  const configured = state.settings.defaultModel || 'gemini-3.5-flash-lite';
  const candidates = Array.from(new Set([configured, 'gemini-3.5-flash-lite', 'gemini-helium']));
  let lastErr: unknown = null;

  for (const model of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const genCfg = getFastGenerationConfig(model);
        const interaction = await withTimeout(
          builderAi.interactions.create(
            {
              model,
              input,
              system_instruction: `${MOHIT_APP_BUILDER_IDENTITY}\n\n${systemInstruction}`,
              store: false,
              stream: false,
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: APP_BUILDER_JSON_SCHEMA,
              },
              ...(genCfg ? { generation_config: genCfg } : {}),
            },
            { maxRetries: 0 }
          ),
          timeoutMs,
          `App Builder (${model})`
        );
        const text = (interaction.output_text || '').trim();
        if (text) return text;
      } catch (err) {
        lastErr = err;
        const msg = String(err instanceof Error ? err.message : err).toLowerCase();
        const isTransient = msg.includes('503') || msg.includes('unavailable') || msg.includes('high demand') || msg.includes('overloaded');
        if (isTransient && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        break;
      }
    }
  }
  throw lastErr || new Error('App Builder failed to generate a response.');
}

async function executeFullBuildPipeline(
  opts: {
    userId: string;
    prompt: string;
    platform: StoredAppProject['platform'];
    appName?: string;
    packageName?: string;
    primaryColor?: string;
    existingProject?: StoredAppProject;
  },
  onEvent?: (ev: Record<string, unknown>) => void
): Promise<{ project: StoredAppProject; env: Awaited<ReturnType<typeof detectBuildEnv>> }> {
  const startedAt = Date.now();
  const logs: StoredAppBuildLogEntry[] = [];
  const emitLog = (entry: StoredAppBuildLogEntry) => {
    logs.push(entry);
    onEvent?.({ type: 'log', entry });
  };
  const emitStage = (stage: StoredAppBuildStage, message: string, percent: number) => {
    emitLog(makeBuildLog(stage, 'info', message));
    onEvent?.({ type: 'stage', stage, message, percent });
  };

  const env = await detectBuildEnv();
  const projectId = opts.existingProject?.id || `proj_${crypto.randomUUID().slice(0, 12)}`;
  const isAndroid = opts.platform !== 'web-html';
  let buildAttempts = 1;

  emitStage('generating', `Starting ${opts.platform} code generation...`, 12);

  const platformGuide =
    opts.platform === 'android-kotlin'
      ? 'Generate a clean, compact, complete Android Kotlin project with these exact files: settings.gradle.kts, build.gradle.kts, app/build.gradle.kts, app/src/main/AndroidManifest.xml, app/src/main/res/values/strings.xml, app/src/main/java/<package-path>/ui/Theme.kt, and app/src/main/java/<package-path>/MainActivity.kt. Include working app logic and Material 3 dark/light UI.'
      : opts.platform === 'android-java'
      ? 'Generate a clean, compact, complete Android Java project with these exact files: settings.gradle, build.gradle, app/build.gradle, app/src/main/AndroidManifest.xml, app/src/main/res/values/strings.xml, app/src/main/res/values/colors.xml, app/src/main/res/layout/activity_main.xml, and app/src/main/java/<package-path>/MainActivity.java. Keep XML valid and self-closing where needed.'
      : 'Generate a clean, complete, responsive Web App with these exact files: index.html, styles.css, and app.js. Link styles.css and app.js from index.html. No external CDN dependencies; all features must work immediately in a browser.';

  let project: StoredAppProject;
  if (opts.existingProject) {
    project = { ...opts.existingProject };
    emitStage('writing-files', `Preparing rebuild of "${project.name}" in isolated workspace...`, 28);
  } else {
    const rawJson = await callBuilderModel(
      [
        `App Request: ${opts.prompt}`,
        opts.appName ? `Requested App Name: ${opts.appName}` : '',
        opts.packageName ? `Requested Package Name: ${opts.packageName}` : '',
        opts.primaryColor ? `Primary Accent Color: ${opts.primaryColor}` : '',
        platformGuide,
        'IMPORTANT: Keep each file clean, well-structured, and concise so generation completes quickly with zero TODO placeholders. Provide a complete interactive self-contained previewHtml (inline CSS + inline JS, zero external network calls, mobile-sized responsive UI matching the real app logic and screens).',
      ]
        .filter(Boolean)
        .join('\n'),
      'You are MOHIT AI App Builder. Return strictly valid JSON matching the requested schema. Refuse malware, covert spying, hidden tracking, secret call recording, phishing, or unauthorized data collection. Every generated file must be complete and syntactically valid.'
    );

    const out = safeJsonParseFromModel<{
      name?: string;
      packageName?: string;
      description?: string;
      primaryColor?: string;
      dependencies?: string[];
      previewHtml?: string;
      files?: StoredAppProjectFile[];
    }>(rawJson);

    const safeFiles = (Array.isArray(out.files) ? out.files : [])
      .map((f) => ({
        path: sanitizeZipPath(String(f.path || '')) || '',
        language: String(f.language || 'text').slice(0, 32),
        content: String(f.content || '').slice(0, 120_000),
      }))
      .filter((f) => f.path && f.content.trim())
      .slice(0, 24);

    if (safeFiles.length === 0) {
      throw new Error('AI returned no valid source files.');
    }

    const finalName = (opts.appName?.trim() || out.name || 'Generated App').slice(0, 80);
    const finalColor =
      opts.primaryColor ||
      (out.primaryColor && /^#[0-9a-fA-F]{6}$/.test(out.primaryColor) ? out.primaryColor : '#0EA5E9');
    const finalPkg = (
      opts.packageName?.trim() ||
      out.packageName ||
      `com.mohit.${finalName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'app'}`
    ).slice(0, 120);
    const now = new Date().toISOString();

    const previewHtml =
      opts.platform === 'web-html'
        ? bundleWebPreviewHtml(safeFiles, finalName)
        : String(out.previewHtml || '').trim() ||
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;background:#0f172a;color:#fff;padding:24px;"><h2>${finalName.replace(/[<>]/g, '')}</h2><p>Source generated cleanly. Open Code Editor to review files.</p></body></html>`;

    project = {
      id: projectId,
      ownerId: opts.userId || 'local',
      name: finalName,
      packageName: finalPkg,
      description: String(out.description || opts.prompt).slice(0, 400),
      platform: opts.platform,
      prompt: opts.prompt,
      primaryColor: finalColor,
      iconSvg: makeDefaultAppIconSvg(finalName, finalColor),
      previewHtml,
      previewType: isAndroid ? 'visual-android-sim' : 'executable-web',
      files: safeFiles,
      dependencies: (Array.isArray(out.dependencies) ? out.dependencies : [])
        .map((d) => String(d).slice(0, 160))
        .slice(0, 25),
      validationIssues: [],
      buildStatus: 'ready',
      buildLogs: logs,
      buildAttempts: 1,
      apkAvailable: false,
      zipDownloadUrl: `/api/app-builder/projects/${projectId}/zip?userId=${encodeURIComponent(opts.userId || 'local')}`,
      createdAt: now,
      updatedAt: now,
    };
    emitLog(makeBuildLog('generating', 'success', `Generated ${safeFiles.length} source files for "${finalName}".`));
  }

  // Stage 2: Write files to isolated workspace
  emitStage('writing-files', `Writing ${project.files.length} files to isolated workspace...`, 35);
  const workspaceDir = writeProjectWorkspace(project, logs);
  project.workspaceCreated = Boolean(workspaceDir);
  if (workspaceDir) {
    emitLog(makeBuildLog('writing-files', 'success', `Isolated project folder ready (${project.files.length} files + README + icon).`));
  }

  // Stage 3: Verify dependencies & config
  emitStage(
    'dependencies',
    isAndroid ? 'Verifying Gradle scripts, Manifest, and Android dependencies...' : 'Verifying Web App assets and dependencies...',
    52
  );
  const depIssues = checkDependenciesAndConfig(project.platform, project.files);
  emitLog(
    makeBuildLog(
      'dependencies',
      depIssues.some((i) => i.severity === 'error') ? 'error' : depIssues.length > 0 ? 'warn' : 'success',
      depIssues.length === 0
        ? 'Dependency and configuration verification passed.'
        : `Dependency check reported ${depIssues.length} item(s).`
    )
  );

  // Stage 4: Real compile/validation pass
  emitStage('compiling', isAndroid ? 'Validating Android source & checking SDK compiler...' : 'Compiling Web App with esbuild...', 68);
  let compileResult = await runCompilerChecks(project, emitLog);
  let errCount = compileResult.issues.filter((i) => i.severity === 'error').length;
  let fixedAutomatically = false;

  // Stage 5: Automatic error repair loop (max 1 automatic retry)
  if (errCount > 0) {
    buildAttempts = 2;
    emitStage('fixing', `Detected ${errCount} error(s). Attempting automatic AI repair...`, 82);
    try {
      const issueSummary = compileResult.issues
        .filter((i) => i.severity === 'error')
        .map((i) => `- ${i.file}${i.line ? `:${i.line}` : ''}: ${i.message}`)
        .join('\n');
      const filesContext = project.files
        .map((f) => `--- FILE: ${f.path} (${f.language}) ---\n${f.content.slice(0, 14_000)}`)
        .join('\n\n');
      const repairedJson = await callBuilderModel(
        `Repair ALL errors below in this ${project.platform} project (${project.name}). Return the COMPLETE repaired JSON with all files.\n\nErrors:\n${issueSummary}\n\nFiles:\n${filesContext}`,
        'You are MOHIT AI Auto-Fix Engine. Fix every listed syntax, XML, JSON, Gradle, brace, or missing file error without introducing TODO placeholders.',
        55_000
      );
      const fixedOut = safeJsonParseFromModel<{
        files?: StoredAppProjectFile[];
        previewHtml?: string;
        dependencies?: string[];
      }>(repairedJson);
      const fixedFiles = (Array.isArray(fixedOut.files) ? fixedOut.files : [])
        .map((f) => ({
          path: sanitizeZipPath(String(f.path || '')) || '',
          language: String(f.language || 'text').slice(0, 32),
          content: String(f.content || '').slice(0, 120_000),
        }))
        .filter((f) => f.path && f.content.trim())
        .slice(0, 24);
      if (fixedFiles.length > 0) {
        project.files = fixedFiles;
        if (project.platform === 'web-html') {
          project.previewHtml = bundleWebPreviewHtml(fixedFiles, project.name);
        } else if (fixedOut.previewHtml?.trim()) {
          project.previewHtml = fixedOut.previewHtml.trim();
        }
        writeProjectWorkspace(project, logs);
        emitStage('compiling', 'Re-running compiler checks after automatic repair...', 92);
        compileResult = await runCompilerChecks(project, emitLog);
        const newErrCount = compileResult.issues.filter((i) => i.severity === 'error').length;
        if (newErrCount === 0) {
          fixedAutomatically = true;
          emitLog(makeBuildLog('fixing', 'success', 'Automatic repair succeeded! Zero remaining errors.'));
        } else {
          emitLog(makeBuildLog('fixing', 'warn', `Repair reduced errors from ${errCount} to ${newErrCount}.`));
        }
        errCount = newErrCount;
      }
    } catch (fixErr) {
      emitLog(makeBuildLog('fixing', 'error', `Auto-fix failed: ${fixErr instanceof Error ? fixErr.message : String(fixErr)}`));
    }
  }

  // Stage 6: Finalize honest build result
  if (project.platform === 'web-html') {
    project.previewHtml = bundleWebPreviewHtml(project.files, project.name);
    project.previewType = 'executable-web';
  } else {
    project.previewType = 'visual-android-sim';
  }

  project.validationIssues = compileResult.issues;
  project.apkAvailable = compileResult.apkAvailable;
  project.apkFileSize = compileResult.apkFileSize;
  project.apkDownloadUrl = compileResult.apkAvailable
    ? `/api/app-builder/projects/${project.id}/apk?userId=${encodeURIComponent(project.ownerId)}`
    : undefined;
  project.zipDownloadUrl = `/api/app-builder/projects/${project.id}/zip?userId=${encodeURIComponent(project.ownerId)}`;
  project.toolchainSummary = compileResult.toolchainSummary;
  project.buildAttempts = buildAttempts;
  project.buildDurationMs = Date.now() - startedAt;
  project.updatedAt = new Date().toISOString();

  if (errCount > 0) {
    project.buildStatus = 'errors';
    project.lastError = compileResult.issues.find((i) => i.severity === 'error')?.message;
    emitStage('failed', `Build finished with ${errCount} unresolved error(s).`, 100);
  } else if (project.platform !== 'web-html' && !compileResult.apkAvailable) {
    project.buildStatus = fixedAutomatically ? 'fixed' : 'source-ready';
    project.lastError = undefined;
    emitStage(
      'complete',
      fixedAutomatically
        ? 'Errors repaired and Android source passed all checks (APK compiler unavailable on this host).'
        : 'Android source & Gradle checks passed (APK compiler unavailable on this host).',
      100
    );
  } else {
    project.buildStatus = fixedAutomatically ? 'fixed' : 'ready';
    project.lastError = undefined;
    emitStage('complete', fixedAutomatically ? 'Build repaired and succeeded!' : 'Build Successful!', 100);
  }

  project.buildLogs = logs;
  appendBuildLogFile(project.id, logs);

  const existingIdx = state.appProjects.findIndex((p) => p.id === project.id);
  if (existingIdx !== -1) {
    project.createdAt = state.appProjects[existingIdx].createdAt;
    state.appProjects[existingIdx] = project;
  } else {
    state.appProjects.unshift(project);
    if (state.appProjects.length > 60) state.appProjects.length = 60;
  }
  persistState();
  trackUsage('appBuilder', opts.userId, 1800, errCount > 0);

  return { project, env };
}

const APP_BUILDER_JSON_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    packageName: { type: 'string' },
    description: { type: 'string' },
    primaryColor: { type: 'string' },
    dependencies: { type: 'array', items: { type: 'string' } },
    previewHtml: {
      type: 'string',
      description:
        'A complete self-contained interactive HTML/CSS/JS preview of the app (mobile-friendly dark/light UI matching the requested theme, working interactive buttons/state, no external CDN scripts).',
    },
    files: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          language: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'language', 'content'],
      },
    },
  },
  required: ['name', 'packageName', 'description', 'primaryColor', 'dependencies', 'previewHtml', 'files'],
};

const appBuilderGenSchema = z.object({
  userId: z.string().max(128).optional(),
  prompt: z.string().min(3).max(6000),
  platform: z.enum(['android-kotlin', 'android-java', 'web-html']).default('android-kotlin'),
  appName: z.string().max(80).optional(),
  packageName: z.string().max(120).optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

app.get('/api/app-builder/env', async (_req: Request, res: Response) => {
  res.json(await detectBuildEnv());
});

app.get('/api/app-builder/projects', (req: Request, res: Response) => {
  const userId = String(req.query.userId || 'local').slice(0, 128);
  const projects = state.appProjects
    .filter((p) => p.ownerId === userId || (userId === 'local' && p.ownerId === 'local'))
    .slice(0, 40);
  res.json({ projects });
});

app.delete('/api/app-builder/projects/:id', (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const userId = String(req.query.userId || 'local').slice(0, 128);
  const idx = state.appProjects.findIndex((p) => p.id === id && p.ownerId === userId);
  if (idx === -1) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  state.appProjects.splice(idx, 1);
  persistState();
  const dir = getProjectBuildDir(id);
  if (dir && fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  res.json({ ok: true });
});

app.get('/api/app-builder/projects/:id/zip', (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const userId = String(req.query.userId || 'local').slice(0, 128);
  const proj = state.appProjects.find((p) => p.id === id && p.ownerId === userId);
  if (!proj) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const entries: Array<{ path: string; content: string }> = [
    ...proj.files.map((f) => ({ path: f.path, content: f.content })),
    { path: 'README.md', content: buildReadmeForProject(proj) },
    { path: 'app-icon.svg', content: proj.iconSvg || makeDefaultAppIconSvg(proj.name, proj.primaryColor) },
  ];
  if (proj.platform !== 'web-html') {
    entries.push({ path: '.github/workflows/build-apk.yml', content: buildGitHubActionsApkWorkflow(proj) });
  }
  if (proj.buildLogs && proj.buildLogs.length > 0) {
    entries.push({
      path: 'build.log',
      content: proj.buildLogs.map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] [${l.stage}] ${l.message}`).join('\n') + '\n',
    });
  }
  const zipBuf = buildZipBuffer(entries);
  const slug = proj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}-source.zip"`);
  res.setHeader('Content-Length', String(zipBuf.length));
  res.send(zipBuf);
});

app.get('/api/app-builder/projects/:id/standalone', (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const userId = String(req.query.userId || 'local').slice(0, 128);
  const proj = state.appProjects.find((p) => p.id === id && p.ownerId === userId);
  if (!proj) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const html =
    proj.platform === 'web-html'
      ? bundleWebPreviewHtml(proj.files, proj.name)
      : proj.previewHtml;
  const slug = proj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}-app.html"`);
  res.send(html);
});

app.post('/api/app-builder/projects/:id/build-apk', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const userId = String((req.body as { userId?: string })?.userId || req.query.userId || 'local').slice(0, 128);
  if (!checkFeatureAndUser('appBuilder', userId, res, req)) return;

  const proj = state.appProjects.find((p) => p.id === id && p.ownerId === userId);
  if (!proj) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  if (proj.platform === 'web-html') {
    res.status(400).json({ error: 'Web HTML apps do not compile to APK directly. Download the Standalone HTML App or switch platform to Android Kotlin/Java.' });
    return;
  }

  const remoteUrl = (process.env.ANDROID_BUILD_SERVER_URL || '').trim();
  const env = await detectBuildEnv();

  // If local Android SDK is available, trigger real rebuild pipeline
  if (env.apkCompilerAvailable) {
    try {
      const result = await executeFullBuildPipeline({
        userId,
        prompt: proj.prompt,
        platform: proj.platform,
        appName: proj.name,
        packageName: proj.packageName,
        primaryColor: proj.primaryColor,
        existingProject: proj,
      });
      res.json({ project: result.project, apkAvailable: Boolean(result.project.apkAvailable) });
      return;
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Local APK build failed.' });
      return;
    }
  }

  // If remote build server is configured, forward safely and verify real APK magic bytes
  if (!remoteUrl) {
    res.status(501).json({
      error: 'Direct cloud APK compilation is not configured on this server (missing JDK 17/Gradle/Android SDK and ANDROID_BUILD_SERVER_URL). Download the Source ZIP — it includes .github/workflows/build-apk.yml for free one-step APK compilation on GitHub Actions.',
      code: 'APK_COMPILER_UNAVAILABLE',
    });
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(remoteUrl);
  } catch {
    res.status(500).json({ error: 'ANDROID_BUILD_SERVER_URL is not a valid URL.' });
    return;
  }
  const isLocal = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
  if (parsedUrl.protocol !== 'https:' && !isLocal) {
    res.status(500).json({ error: 'Remote build server must use HTTPS.' });
    return;
  }

  try {
    const zipEntries: Array<{ path: string; content: string }> = [
      ...proj.files.map((f) => ({ path: f.path, content: f.content })),
      { path: 'README.md', content: buildReadmeForProject(proj) },
      { path: 'app-icon.svg', content: proj.iconSvg || makeDefaultAppIconSvg(proj.name, proj.primaryColor) },
      { path: '.github/workflows/build-apk.yml', content: buildGitHubActionsApkWorkflow(proj) },
    ];
    const zipBuf = buildZipBuffer(zipEntries);
    const headers: Record<string, string> = { 'Content-Type': 'application/zip' };
    if (process.env.ANDROID_BUILD_SERVER_TOKEN) {
      headers.Authorization = `Bearer ${process.env.ANDROID_BUILD_SERVER_TOKEN}`;
    }

    const r = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers,
      body: new Uint8Array(zipBuf),
    });
    if (!r.ok) {
      const msg = await r.text().catch(() => '');
      res.status(502).json({ error: `Remote build server failed (${r.status}): ${msg.slice(0, 300)}` });
      return;
    }
    const apkBuf = Buffer.from(await r.arrayBuffer());
    if (apkBuf.length < 1024 || apkBuf.subarray(0, 4).toString('hex') !== '504b0304') {
      res.status(502).json({ error: 'Remote build server did not return a valid APK archive.' });
      return;
    }
    const dir = getProjectBuildDir(proj.id);
    if (!dir) {
      res.status(500).json({ error: 'Invalid workspace path.' });
      return;
    }
    const artifactDir = path.join(dir, 'artifacts');
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(path.join(artifactDir, 'app-debug.apk'), apkBuf);

    proj.apkAvailable = true;
    proj.apkFileSize = apkBuf.length;
    proj.apkDownloadUrl = `/api/app-builder/projects/${proj.id}/apk?userId=${encodeURIComponent(proj.ownerId)}`;
    proj.buildStatus = 'ready';
    proj.buildLogs = [
      ...(proj.buildLogs || []),
      makeBuildLog('complete', 'success', `Remote build server compiled real APK (${apkBuf.length} bytes).`),
    ];
    proj.updatedAt = new Date().toISOString();
    appendBuildLogFile(proj.id, proj.buildLogs);
    persistState();

    res.json({ project: proj, apkAvailable: true });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Could not reach remote build server.' });
  }
});

app.get('/api/app-builder/projects/:id/apk', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const userId = String(req.query.userId || 'local').slice(0, 128);
  const proj = state.appProjects.find((p) => p.id === id && p.ownerId === userId);
  if (!proj) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const dir = getProjectBuildDir(proj.id);
  const apkPath = dir ? path.join(dir, 'artifacts', 'app-debug.apk') : null;
  if (!apkPath || !fs.existsSync(apkPath)) {
    const env = await detectBuildEnv();
    res.status(404).json({
      error: env.apkCompilerAvailable
        ? 'No compiled APK exists for this project yet. Rebuild the project first.'
        : 'APK file is unavailable because this cloud environment does not have JDK 17+, Gradle, and Android SDK installed. Download the Source Code ZIP and run ./gradlew assembleDebug in Android Studio.',
      code: 'APK_NOT_AVAILABLE',
    });
    return;
  }
  const slug = proj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}-debug.apk"`);
  res.sendFile(apkPath);
});

app.get('/api/app-builder/projects/:id/log', (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const userId = String(req.query.userId || 'local').slice(0, 128);
  const proj = state.appProjects.find((p) => p.id === id && p.ownerId === userId);
  if (!proj) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const text = (proj.buildLogs || [])
    .map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] [${l.stage}] ${l.message}`)
    .join('\n') || 'No build log recorded for this project.';
  const slug = proj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}-build.log"`);
  res.send(text);
});

app.post('/api/app-builder/build-stream', async (req: Request, res: Response) => {
  const parsed = appBuilderGenSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid app description.' });
    return;
  }
  const { userId, prompt, platform, appName, packageName, primaryColor } = parsed.data;
  if (!checkFeatureAndUser('appBuilder', userId, res, req)) return;

  initSse(res);
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) writeSse(res, { type: 'ping', ts: Date.now() });
  }, 5000);

  try {
    const result = await executeFullBuildPipeline(
      { userId: userId || 'local', prompt, platform, appName, packageName, primaryColor },
      (ev) => writeSse(res, ev)
    );
    writeSse(res, { type: 'result', project: result.project, env: result.env });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('appBuilder', userId, 0, true);
    addSystemLog('error', 'api/app-builder/build-stream', formatted.message);
    writeSse(res, {
      type: 'error',
      error: formatted.message,
      code: formatted.code,
    });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  }
});

app.post('/api/app-builder/projects/:id/rebuild', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const bodySchema = z.object({
    userId: z.string().max(128).optional(),
    files: z
      .array(
        z.object({
          path: z.string().min(1).max(200),
          language: z.string().max(32),
          content: z.string().max(120_000),
        })
      )
      .optional(),
  });
  const parsed = bodySchema.safeParse(req.body || {});
  const userId = (parsed.success && parsed.data.userId) || String(req.query.userId || 'local');
  if (!checkFeatureAndUser('appBuilder', userId, res, req)) return;

  const existing = state.appProjects.find((p) => p.id === id && p.ownerId === userId);
  if (!existing) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }

  const nextExisting: StoredAppProject = {
    ...existing,
    files: parsed.success && parsed.data.files && parsed.data.files.length > 0 ? parsed.data.files : existing.files,
  };

  try {
    const result = await executeFullBuildPipeline({
      userId,
      prompt: nextExisting.prompt,
      platform: nextExisting.platform,
      appName: nextExisting.name,
      packageName: nextExisting.packageName,
      primaryColor: nextExisting.primaryColor,
      existingProject: nextExisting,
    });
    res.json({ project: result.project, env: result.env });
  } catch (err) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

app.post('/api/app-builder/validate', (req: Request, res: Response) => {
  const schema = z.object({
    platform: z.enum(['android-kotlin', 'android-java', 'web-html']),
    files: z
      .array(
        z.object({
          path: z.string().min(1).max(200),
          language: z.string().max(40),
          content: z.string().max(120_000),
        })
      )
      .min(1)
      .max(30),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid project files.' });
    return;
  }
  const issues = validateAppFiles(parsed.data.platform, parsed.data.files);
  res.json({
    issues,
    errorCount: issues.filter((i) => i.severity === 'error').length,
    warningCount: issues.filter((i) => i.severity === 'warning').length,
  });
});

app.post('/api/app-builder/generate', async (req: Request, res: Response) => {
  const parsed = appBuilderGenSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid app description.' });
    return;
  }
  const { userId, prompt, platform, appName, packageName, primaryColor } = parsed.data;
  if (!checkFeatureAndUser('appBuilder', userId, res, req)) return;

  try {
    const result = await executeFullBuildPipeline({
      userId: userId || 'local',
      prompt,
      platform,
      appName,
      packageName,
      primaryColor,
    });
    res.json({
      project: result.project,
      apkCompilerAvailable: result.env.apkCompilerAvailable,
      env: result.env,
    });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('appBuilder', userId, 0, true);
    addSystemLog('error', 'api/app-builder/generate', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

const appBuilderEditSchema = z.object({
  userId: z.string().max(128).optional(),
  projectId: z.string().max(80).optional(),
  instruction: z.string().min(3).max(4000),
  project: z.object({
    name: z.string().max(80),
    packageName: z.string().max(120),
    description: z.string().max(400),
    platform: z.enum(['android-kotlin', 'android-java', 'web-html']),
    primaryColor: z.string().max(16),
    previewHtml: z.string().max(120_000),
    dependencies: z.array(z.string().max(160)).max(25),
    files: z
      .array(
        z.object({
          path: z.string().min(1).max(200),
          language: z.string().max(32),
          content: z.string().max(120_000),
        })
      )
      .min(1)
      .max(24),
  }),
});

app.post('/api/app-builder/edit', async (req: Request, res: Response) => {
  const parsed = appBuilderEditSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid project edit request.' });
    return;
  }
  const { userId, projectId, instruction, project: cur } = parsed.data;
  if (!checkFeatureAndUser('appBuilder', userId, res, req)) return;

  const startedAt = Date.now();
  const logs: StoredAppBuildLogEntry[] = [makeBuildLog('generating', 'info', `Applying requested edit: "${instruction.slice(0, 120)}"`)];

  try {
    const filesContext = cur.files
      .map((f) => `--- FILE: ${f.path} (${f.language}) ---\n${f.content.slice(0, 12_000)}`)
      .join('\n\n');

    const rawJson = await callBuilderModel(
      `Existing App: ${cur.name} (${cur.platform})\nPackage: ${cur.packageName}\n\nRequested Modification:\n${instruction}\n\nCurrent Files:\n${filesContext}`,
      'You are MOHIT AI App Builder. Update the existing project files cleanly according to the user request while preserving working functionality and returning the COMPLETE updated file list and interactive previewHtml. Never include TODO placeholders. Refuse covert spying, malware, secret call recording, or unauthorized tracking requests.',
      70_000
    );

    const out = safeJsonParseFromModel<{
      name?: string;
      packageName?: string;
      description?: string;
      primaryColor?: string;
      dependencies?: string[];
      previewHtml?: string;
      files?: StoredAppProjectFile[];
    }>(rawJson);

    const safeFiles = (Array.isArray(out.files) ? out.files : [])
      .map((f) => ({
        path: sanitizeZipPath(String(f.path || '')) || '',
        language: String(f.language || 'text').slice(0, 32),
        content: String(f.content || '').slice(0, 120_000),
      }))
      .filter((f) => f.path && f.content.trim())
      .slice(0, 24);

    if (safeFiles.length === 0) {
      res.status(502).json({ error: 'Edit produced no valid files.' });
      return;
    }

    const finalName = String(out.name || cur.name).slice(0, 80);
    const finalColor =
      out.primaryColor && /^#[0-9a-fA-F]{6}$/.test(out.primaryColor) ? out.primaryColor : cur.primaryColor;
    const now = new Date().toISOString();
    const id = projectId || `proj_${crypto.randomUUID().slice(0, 12)}`;
    const owner = userId || 'local';
    const isAndroid = cur.platform !== 'web-html';

    const updated: StoredAppProject = {
      id,
      ownerId: owner,
      name: finalName,
      packageName: String(out.packageName || cur.packageName).slice(0, 120),
      description: String(out.description || cur.description).slice(0, 400),
      platform: cur.platform,
      prompt: instruction,
      primaryColor: finalColor,
      iconSvg: makeDefaultAppIconSvg(finalName, finalColor),
      previewHtml: isAndroid
        ? String(out.previewHtml || cur.previewHtml).slice(0, 120_000)
        : bundleWebPreviewHtml(safeFiles, finalName),
      previewType: isAndroid ? 'visual-android-sim' : 'executable-web',
      files: safeFiles,
      dependencies: (Array.isArray(out.dependencies) ? out.dependencies : cur.dependencies)
        .map((d) => String(d).slice(0, 160))
        .slice(0, 25),
      validationIssues: [],
      buildStatus: 'ready',
      buildLogs: logs,
      buildAttempts: 1,
      zipDownloadUrl: `/api/app-builder/projects/${id}/zip?userId=${encodeURIComponent(owner)}`,
      createdAt: now,
      updatedAt: now,
    };

    updated.workspaceCreated = Boolean(writeProjectWorkspace(updated, logs));
    const compileResult = await runCompilerChecks(updated, (entry) => logs.push(entry));
    const errCount = compileResult.issues.filter((i) => i.severity === 'error').length;
    updated.validationIssues = compileResult.issues;
    updated.apkAvailable = compileResult.apkAvailable;
    updated.apkFileSize = compileResult.apkFileSize;
    updated.apkDownloadUrl = compileResult.apkAvailable
      ? `/api/app-builder/projects/${id}/apk?userId=${encodeURIComponent(owner)}`
      : undefined;
    updated.toolchainSummary = compileResult.toolchainSummary;
    updated.buildStatus = errCount > 0 ? 'errors' : isAndroid && !compileResult.apkAvailable ? 'source-ready' : 'ready';
    updated.buildDurationMs = Date.now() - startedAt;
    updated.buildLogs = logs;
    appendBuildLogFile(updated.id, logs);

    const existingIdx = state.appProjects.findIndex((p) => p.id === updated.id);
    if (existingIdx !== -1) {
      updated.createdAt = state.appProjects[existingIdx].createdAt;
      state.appProjects[existingIdx] = updated;
    } else {
      state.appProjects.unshift(updated);
      if (state.appProjects.length > 60) state.appProjects.length = 60;
    }
    persistState();
    trackUsage('appBuilder', userId, 1600, false);

    res.json({ project: updated });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('appBuilder', userId, 0, true);
    addSystemLog('error', 'api/app-builder/edit', formatted.message);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

app.post('/api/app-builder/fix', async (req: Request, res: Response) => {
  const schema = z.object({
    userId: z.string().max(128).optional(),
    projectId: z.string().max(80).optional(),
    platform: z.enum(['android-kotlin', 'android-java', 'web-html']),
    name: z.string().max(80),
    packageName: z.string().max(120),
    description: z.string().max(400),
    primaryColor: z.string().max(16),
    previewHtml: z.string().max(120_000),
    dependencies: z.array(z.string().max(160)).max(25),
    files: z
      .array(
        z.object({
          path: z.string().min(1).max(200),
          language: z.string().max(32),
          content: z.string().max(120_000),
        })
      )
      .min(1)
      .max(24),
    issues: z
      .array(
        z.object({
          file: z.string().max(200),
          severity: z.enum(['error', 'warning']),
          message: z.string().max(400),
        })
      )
      .max(50),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid auto-fix request.' });
    return;
  }
  const d = parsed.data;
  if (!checkFeatureAndUser('appBuilder', d.userId, res, req)) return;

  const startedAt = Date.now();
  const logs: StoredAppBuildLogEntry[] = [makeBuildLog('fixing', 'info', `Attempting AI repair for ${d.issues.length} issue(s)...`)];

  try {
    const issueList = d.issues.map((i) => `- [${i.severity.toUpperCase()}] ${i.file}: ${i.message}`).join('\n');
    const filesContext = d.files
      .map((f) => `--- FILE: ${f.path} (${f.language}) ---\n${f.content.slice(0, 12_000)}`)
      .join('\n\n');

    const rawJson = await callBuilderModel(
      `Fix ALL build/validation issues listed below in this ${d.platform} project.\n\nIssues:\n${issueList}\n\nFiles:\n${filesContext}`,
      'You are MOHIT AI Auto-Fix Engine. Repair every syntax, brace balance, JSON, XML, manifest, Gradle, or missing file issue and return the COMPLETE repaired project JSON matching the schema with zero TODO placeholders.',
      65_000
    );

    const out = safeJsonParseFromModel<{
      files?: StoredAppProjectFile[];
      previewHtml?: string;
      dependencies?: string[];
    }>(rawJson);

    const safeFiles = (Array.isArray(out.files) ? out.files : d.files)
      .map((f) => ({
        path: sanitizeZipPath(String(f.path || '')) || '',
        language: String(f.language || 'text').slice(0, 32),
        content: String(f.content || '').slice(0, 120_000),
      }))
      .filter((f) => f.path && f.content.trim())
      .slice(0, 24);

    const now = new Date().toISOString();
    const id = d.projectId || `proj_${crypto.randomUUID().slice(0, 12)}`;
    const owner = d.userId || 'local';
    const isAndroid = d.platform !== 'web-html';

    const fixed: StoredAppProject = {
      id,
      ownerId: owner,
      name: d.name,
      packageName: d.packageName,
      description: d.description,
      platform: d.platform,
      prompt: 'Auto-fix build issues',
      primaryColor: d.primaryColor,
      iconSvg: makeDefaultAppIconSvg(d.name, d.primaryColor),
      previewHtml: isAndroid
        ? String(out.previewHtml || d.previewHtml).slice(0, 120_000)
        : bundleWebPreviewHtml(safeFiles, d.name),
      previewType: isAndroid ? 'visual-android-sim' : 'executable-web',
      files: safeFiles,
      dependencies: (Array.isArray(out.dependencies) ? out.dependencies : d.dependencies)
        .map((dep) => String(dep).slice(0, 160))
        .slice(0, 25),
      validationIssues: [],
      buildStatus: 'fixed',
      buildLogs: logs,
      buildAttempts: 2,
      zipDownloadUrl: `/api/app-builder/projects/${id}/zip?userId=${encodeURIComponent(owner)}`,
      createdAt: now,
      updatedAt: now,
    };

    fixed.workspaceCreated = Boolean(writeProjectWorkspace(fixed, logs));
    const compileResult = await runCompilerChecks(fixed, (entry) => logs.push(entry));
    const errCount = compileResult.issues.filter((i) => i.severity === 'error').length;
    fixed.validationIssues = compileResult.issues;
    fixed.apkAvailable = compileResult.apkAvailable;
    fixed.apkFileSize = compileResult.apkFileSize;
    fixed.apkDownloadUrl = compileResult.apkAvailable
      ? `/api/app-builder/projects/${id}/apk?userId=${encodeURIComponent(owner)}`
      : undefined;
    fixed.toolchainSummary = compileResult.toolchainSummary;
    fixed.buildStatus = errCount > 0 ? 'errors' : 'fixed';
    fixed.buildDurationMs = Date.now() - startedAt;
    fixed.buildLogs = logs;
    appendBuildLogFile(fixed.id, logs);

    const idx = state.appProjects.findIndex((p) => p.id === fixed.id);
    if (idx !== -1) {
      fixed.createdAt = state.appProjects[idx].createdAt;
      state.appProjects[idx] = fixed;
      persistState();
    }
    trackUsage('appBuilder', d.userId, 1200, false);
    res.json({ project: fixed });
  } catch (err) {
    const formatted = formatGeminiError(err);
    trackUsage('appBuilder', d.userId, 0, true);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

app.post('/api/app-builder/export-zip', (req: Request, res: Response) => {
  const schema = z.object({
    userId: z.string().max(128).optional(),
    name: z.string().min(1).max(80),
    packageName: z.string().max(120).default('com.mohit.app'),
    description: z.string().max(400).default(''),
    platform: z.enum(['android-kotlin', 'android-java', 'web-html']),
    primaryColor: z.string().max(16).default('#0EA5E9'),
    iconSvg: z.string().max(20_000).optional(),
    dependencies: z.array(z.string().max(160)).max(25).default([]),
    files: z
      .array(
        z.object({
          path: z.string().min(1).max(200),
          language: z.string().max(32),
          content: z.string().max(120_000),
        })
      )
      .min(1)
      .max(30),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ZIP export request.' });
    return;
  }
  const d = parsed.data;
  const projMeta: StoredAppProject = {
    id: 'export',
    ownerId: d.userId || 'local',
    name: d.name,
    packageName: d.packageName,
    description: d.description,
    platform: d.platform,
    prompt: '',
    primaryColor: d.primaryColor,
    iconSvg: d.iconSvg || makeDefaultAppIconSvg(d.name, d.primaryColor),
    previewHtml: '',
    files: d.files,
    dependencies: d.dependencies,
    validationIssues: [],
    buildStatus: 'ready',
    createdAt: '',
    updatedAt: '',
  };

  const entries: Array<{ path: string; content: string }> = [
    ...d.files.map((f) => ({ path: f.path, content: f.content })),
    { path: 'README.md', content: buildReadmeForProject(projMeta) },
    { path: 'app-icon.svg', content: projMeta.iconSvg },
  ];
  if (projMeta.platform !== 'web-html') {
    entries.push({ path: '.github/workflows/build-apk.yml', content: buildGitHubActionsApkWorkflow(projMeta) });
  }
  const zipBuf = buildZipBuffer(entries);
  const slug = d.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}-source.zip"`);
  res.setHeader('Content-Length', String(zipBuf.length));
  res.send(zipBuf);
});

// ---------------- Admin Panel Auth & Endpoints ----------------
app.get('/api/admin/status', (req: Request, res: Response) => {
  const valid = getValidAdminSession(req);
  const ip = getClientIp(req);
  const attempt = loginAttempts.get(ip);
  const lockedSeconds =
    attempt && attempt.lockedUntil > Date.now()
      ? Math.ceil((attempt.lockedUntil - Date.now()) / 1000)
      : 0;

  res.json({
    configured: isAdminConfigured(),
    setupRequired: !isAdminConfigured(),
    envOverride: Boolean(getEnvAdminPasscode()),
    authenticated: Boolean(valid),
    expiresAt: valid ? valid.session.expiresAt : null,
    lockedSeconds,
  });
});

// First-run one-time admin setup (locks permanently once claimed or when ADMIN_PASSCODE env is set)
const bootstrapSchema = z.object({
  password: z.string().min(6).max(128),
});

app.post('/api/admin/bootstrap', (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (isAdminConfigured()) {
    res.status(409).json({ error: 'Admin password is already configured.' });
    return;
  }
  const parsed = bootstrapSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Password must be at least 6 characters.' });
    return;
  }
  const { hash, salt } = hashPassword(parsed.data.password);
  state.adminAuth = {
    passwordHash: hash,
    salt,
    updatedAt: new Date().toISOString(),
  };
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  adminSessions.set(token, { createdAt: now, expiresAt: now + SESSION_TTL_MS, ip });
  addAuditLog('admin_setup', 'Initial admin password hashed and saved.', ip);
  addSystemLog('info', 'admin', 'Admin credentials initialized.');
  persistState();
  res.json({ token, expiresAt: now + SESSION_TTL_MS });
});

// Rate-limited Admin login
const loginSchema = z.object({
  password: z.string().min(1).max(128),
});

app.post('/api/admin/login', (req: Request, res: Response) => {
  const ip = getClientIp(req);
  const now = Date.now();
  const attempt = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };

  if (attempt.lockedUntil > now) {
    const secs = Math.ceil((attempt.lockedUntil - now) / 1000);
    res.status(429).json({
      error: `Too many failed attempts. Please wait ${secs}s before trying again.`,
      lockedSeconds: secs,
    });
    return;
  }

  if (!isAdminConfigured()) {
    res.status(409).json({ error: 'Admin password has not been set up yet.' });
    return;
  }

  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter the admin password.' });
    return;
  }

  if (!verifyAdminPassword(parsed.data.password)) {
    attempt.count += 1;
    if (attempt.count >= 5) {
      attempt.lockedUntil = now + 15 * 60 * 1000;
      addSystemLog('warn', 'admin', `Admin login locked out after 5 failed attempts from ${ip}`);
    }
    loginAttempts.set(ip, attempt);
    addAuditLog('login_failed', `Failed admin sign-in attempt (${attempt.count}/5).`, ip);
    res.status(401).json({
      error:
        attempt.count >= 5
          ? 'Too many failed attempts. Locked for 15 minutes.'
          : `Incorrect password. ${5 - attempt.count} attempts remaining.`,
    });
    return;
  }

  loginAttempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  adminSessions.set(token, { createdAt: now, expiresAt: now + SESSION_TTL_MS, ip });
  addAuditLog('login_success', 'Admin signed in.', ip);
  res.json({ token, expiresAt: now + SESSION_TTL_MS });
});

app.post('/api/admin/logout', (req: Request, res: Response) => {
  const token = extractBearerToken(req);
  if (token) {
    adminSessions.delete(token);
    addAuditLog('logout', 'Admin signed out.', getClientIp(req));
  }
  res.json({ ok: true });
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

app.post('/api/admin/change-password', requireAdmin, (req: Request, res: Response) => {
  if (getEnvAdminPasscode()) {
    res.status(409).json({
      error: 'Admin password is managed by the ADMIN_PASSCODE environment secret. Update it in Settings > Secrets.',
    });
    return;
  }
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'New password must be at least 8 characters.' });
    return;
  }
  if (!verifyAdminPassword(parsed.data.currentPassword)) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }
  const { hash, salt } = hashPassword(parsed.data.newPassword);
  state.adminAuth = {
    passwordHash: hash,
    salt,
    updatedAt: new Date().toISOString(),
  };
  const currentToken = extractBearerToken(req);
  for (const t of Array.from(adminSessions.keys())) {
    if (t !== currentToken) adminSessions.delete(t);
  }
  addAuditLog('password_changed', 'Admin password updated and other sessions revoked.', getClientIp(req));
  persistState();
  res.json({ ok: true });
});

app.get('/api/admin/dashboard', requireAdmin, (_req: Request, res: Response) => {
  const users = Object.values(state.users);
  const totalUsers = users.length;
  const suspendedUsers = users.filter((u) => u.status === 'suspended').length;
  const dayMs = 24 * 60 * 60 * 1000;
  const activeUsers = users.filter(
    (u) => u.status === 'active' && Date.now() - new Date(u.lastActiveAt).getTime() <= 7 * dayMs
  ).length;

  // Last 14 days series
  const dailySeries = [];
  const featureTotals: Record<string, number> = {};
  let totalRequests = 0;
  let totalTokens = 0;
  let totalErrors = 0;

  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * dayMs).toISOString().slice(0, 10);
    const stat = state.dailyStats[d];
    dailySeries.push({
      date: d,
      requests: stat?.requests || 0,
      errors: stat?.errors || 0,
      tokensEstimate: stat?.tokensEstimate || 0,
      uniqueUsers: stat?.userIds?.length || 0,
    });
  }

  // Monthly roll-up
  const monthlyMap: Record<string, { requests: number; errors: number; tokensEstimate: number }> = {};
  for (const [dateKey, stat] of Object.entries(state.dailyStats)) {
    const month = dateKey.slice(0, 7);
    if (!monthlyMap[month]) {
      monthlyMap[month] = { requests: 0, errors: 0, tokensEstimate: 0 };
    }
    monthlyMap[month].requests += stat.requests;
    monthlyMap[month].errors += stat.errors;
    monthlyMap[month].tokensEstimate += stat.tokensEstimate;
    totalRequests += stat.requests;
    totalTokens += stat.tokensEstimate;
    totalErrors += stat.errors;
    for (const [feat, cnt] of Object.entries(stat.byFeature || {})) {
      featureTotals[feat] = (featureTotals[feat] || 0) + cnt;
    }
  }

  const monthlySeries = Object.entries(monthlyMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([month, data]) => ({ month, ...data }));

  const today = state.dailyStats[todayKey()];
  const featureUsage = Object.entries(featureTotals)
    .map(([feature, count]) => ({ feature, count }))
    .sort((a, b) => b.count - a.count);

  const recentErrors = state.systemLogs
    .filter((l) => l.level === 'error')
    .slice(0, 10)
    .map(({ id, timestamp, source, message }) => ({ id, timestamp, source, message }));

  // Approximate blended estimate ($0.25 per 1M tokens)
  const estimatedCostUsd = Number(((totalTokens / 1_000_000) * 0.25).toFixed(4));

  res.json({
    kpis: {
      totalUsers,
      activeUsers,
      suspendedUsers,
      totalConversations: state.totalConversations,
      totalRequests,
      requestsToday: today?.requests || 0,
      errorsToday: today?.errors || 0,
      estimatedCostUsd,
      uptimeSeconds: Math.floor((Date.now() - SERVER_BOOT_TIME) / 1000),
      appStatus: !state.settings.applicationEnabled
        ? 'offline'
        : state.settings.maintenanceMode
        ? 'maintenance'
        : (today?.errors || 0) > 10
        ? 'degraded'
        : 'operational',
    },
    dailySeries,
    monthlySeries,
    featureUsage,
    settings: state.settings,
    recentErrors,
    totalErrors,
  });
});

app.get('/api/admin/users', requireAdmin, (req: Request, res: Response) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const today = todayKey();
  const list = Object.values(state.users)
    .filter((u) => {
      if (!search) return true;
      return (
        u.displayName.toLowerCase().includes(search) ||
        u.email.toLowerCase().includes(search) ||
        u.uid.toLowerCase().includes(search)
      );
    })
    .map((u) => ({
      uid: u.uid,
      displayName: u.displayName,
      email: u.email,
      photoURL: u.photoURL,
      role: u.role,
      status: u.status,
      requestsToday: u.lastRequestDate === today ? u.requestsToday : 0,
      totalRequests: u.totalRequests,
      dailyQuota: u.dailyQuota,
      createdAt: u.createdAt,
      lastActiveAt: u.lastActiveAt,
    }))
    .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));

  res.json({ users: list });
});

const patchUserSchema = z.object({
  status: z.enum(['active', 'suspended']).optional(),
  role: z.enum(['user', 'admin']).optional(),
  dailyQuota: z.number().int().min(10).max(10000).optional(),
});

app.patch('/api/admin/users/:uid', requireAdmin, (req: Request, res: Response) => {
  const uid = req.params.uid;
  const user = state.users[uid];
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const parsed = patchUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user update payload.' });
    return;
  }
  if (parsed.data.status) user.status = parsed.data.status;
  if (parsed.data.role) user.role = parsed.data.role;
  if (parsed.data.dailyQuota !== undefined) user.dailyQuota = parsed.data.dailyQuota;

  addAuditLog(
    'user_updated',
    `Updated ${user.email}: status=${user.status}, role=${user.role}, quota=${user.dailyQuota}`,
    getClientIp(req)
  );
  persistState();
  res.json({ user });
});

app.get('/api/admin/settings', requireAdmin, (_req: Request, res: Response) => {
  res.json({ settings: state.settings });
});

const settingsPatchSchema = z.object({
  defaultModel: z
    .enum(['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-neon', 'gemini-4-carbon'])
    .optional(),
  imageModel: z.enum(['gemini-3.1-flash-lite-image', 'gemini-nano-banana-3']).optional(),
  responseTone: z.enum(['jarvis', 'friendly', 'professional', 'concise', 'teacher']).optional(),
  systemAnnouncement: z.string().max(500).optional(),
  applicationEnabled: z.boolean().optional(),
  maintenanceMode: z.boolean().optional(),
  newUserRegistration: z.boolean().optional(),
  appVersion: z.string().min(1).max(40).optional(),
  maxRequestsPerDay: z.number().int().min(10).max(10000).optional(),
  backendApiUrl: z
    .string()
    .max(300)
    .refine(
      (val) => {
        const trimmed = val.trim();
        if (!trimmed) return true;
        try {
          const parsed = new URL(trimmed);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: 'Backend API URL must be empty or a valid http:// or https:// URL.' }
    )
    .optional(),
  enabledFeatures: z
    .object({
      chat: z.boolean().optional(),
      voice: z.boolean().optional(),
      code: z.boolean().optional(),
      appBuilder: z.boolean().optional(),
      search: z.boolean().optional(),
      image: z.boolean().optional(),
      vision: z.boolean().optional(),
      pdf: z.boolean().optional(),
      tools: z.boolean().optional(),
    })
    .optional(),
});

app.patch('/api/admin/settings', requireAdmin, (req: Request, res: Response) => {
  const parsed = settingsPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings update.' });
    return;
  }
  const d = parsed.data;
  const changes: string[] = [];

  if (d.applicationEnabled !== undefined && d.applicationEnabled !== state.settings.applicationEnabled) {
    changes.push(`Application Status: ${state.settings.applicationEnabled ? 'ON' : 'OFF'} -> ${d.applicationEnabled ? 'ON' : 'OFF'}`);
    state.settings.applicationEnabled = d.applicationEnabled;
  }
  if (d.maintenanceMode !== undefined && d.maintenanceMode !== state.settings.maintenanceMode) {
    changes.push(`Maintenance Mode: ${state.settings.maintenanceMode ? 'ON' : 'OFF'} -> ${d.maintenanceMode ? 'ON' : 'OFF'}`);
    state.settings.maintenanceMode = d.maintenanceMode;
  }
  if (d.newUserRegistration !== undefined && d.newUserRegistration !== state.settings.newUserRegistration) {
    changes.push(`New User Registration: ${state.settings.newUserRegistration ? 'ON' : 'OFF'} -> ${d.newUserRegistration ? 'ON' : 'OFF'}`);
    state.settings.newUserRegistration = d.newUserRegistration;
  }
  if (d.defaultModel && d.defaultModel !== state.settings.defaultModel) {
    changes.push(`Model: ${state.settings.defaultModel} -> ${d.defaultModel}`);
    state.settings.defaultModel = d.defaultModel;
  }
  if (d.imageModel && d.imageModel !== state.settings.imageModel) {
    changes.push(`Image Model: ${state.settings.imageModel} -> ${d.imageModel}`);
    state.settings.imageModel = d.imageModel;
  }
  if (d.responseTone && d.responseTone !== state.settings.responseTone) {
    changes.push(`Tone: ${d.responseTone}`);
    state.settings.responseTone = d.responseTone;
  }
  if (d.systemAnnouncement !== undefined && d.systemAnnouncement !== state.settings.systemAnnouncement) {
    changes.push('Announcement updated');
    state.settings.systemAnnouncement = d.systemAnnouncement;
  }
  if (d.appVersion && d.appVersion !== state.settings.appVersion) {
    changes.push(`Version: ${d.appVersion}`);
    state.settings.appVersion = d.appVersion;
  }
  if (d.maxRequestsPerDay !== undefined && d.maxRequestsPerDay !== state.settings.maxRequestsPerDay) {
    changes.push(`Daily Quota: ${d.maxRequestsPerDay}`);
    state.settings.maxRequestsPerDay = d.maxRequestsPerDay;
  }
  if (d.backendApiUrl !== undefined) {
    const cleanedUrl = d.backendApiUrl.trim().replace(/\/+$/, '');
    if (cleanedUrl !== (state.settings.backendApiUrl || '')) {
      changes.push(`Backend API URL: ${cleanedUrl || '(same-origin / default)'}`);
      state.settings.backendApiUrl = cleanedUrl;
    }
  }
  if (d.enabledFeatures) {
    for (const [key, val] of Object.entries(d.enabledFeatures)) {
      if (typeof val === 'boolean') {
        const k = key as keyof ServerState['settings']['enabledFeatures'];
        if (state.settings.enabledFeatures[k] !== val) {
          changes.push(`${key}: ${state.settings.enabledFeatures[k] ? 'ON' : 'OFF'} -> ${val ? 'ON' : 'OFF'}`);
          state.settings.enabledFeatures[k] = val;
        }
      }
    }
  }
  if (changes.length > 0) {
    addAuditLog('access_control_updated', changes.join('; '), getClientIp(req));
    addSystemLog('info', 'admin', `Admin updated: ${changes.join('; ')}`);
  }
  persistState();
  res.json({ settings: state.settings });
});

app.get('/api/admin/logs', requireAdmin, (_req: Request, res: Response) => {
  res.json({
    systemLogs: state.systemLogs,
    adminAuditLogs: state.adminAuditLogs,
  });
});

// ---------------- GitHub Actions APK Build & Release CI/CD ----------------
const GH_API_BASE = 'https://api.github.com';
const GH_UPLOAD_BASE = 'https://uploads.github.com';
const GH_WORKFLOW_FILE = 'build-android-apk.yml';
const GH_WORKFLOW_PATH = `.github/workflows/${GH_WORKFLOW_FILE}`;
const GH_MASTER_KEY_FILE = path.join(DATA_DIR, '.gh-master.key');

const GH_OWNER_REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
const GH_BRANCH_RE = /^[A-Za-z0-9._/-]{1,120}$/;
const GH_VERSION_RE = /^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/;

function getGitHubVaultKey(): Buffer {
  const envKey = (process.env.GITHUB_SECRET_KEY || '').trim();
  if (envKey) {
    return crypto.scryptSync(envKey, 'mohit-github-vault-v1', 32);
  }
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (fs.existsSync(GH_MASTER_KEY_FILE)) {
    const raw = fs.readFileSync(GH_MASTER_KEY_FILE, 'utf-8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(GH_MASTER_KEY_FILE, generated.toString('hex'), { encoding: 'utf-8', mode: 0o600 });
  return generated;
}

function encryptGitHubToken(token: string): {
  encryptedToken: string;
  tokenIv: string;
  tokenTag: string;
  tokenHint: string;
} {
  const key = getGitHubVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf-8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const prefix = token.startsWith('github_pat_')
    ? 'github_pat_'
    : token.slice(0, 4);
  const hint = token.length >= 10 ? `${prefix}...${token.slice(-4)}` : '••••';
  return {
    encryptedToken: encrypted.toString('base64'),
    tokenIv: iv.toString('base64'),
    tokenTag: tag.toString('base64'),
    tokenHint: hint,
  };
}

function decryptGitHubToken(): string | null {
  const cfg = state.githubConfig;
  if (!cfg.encryptedToken || !cfg.tokenIv || !cfg.tokenTag) return null;
  try {
    const key = getGitHubVaultKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(cfg.tokenIv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(cfg.tokenTag, 'base64'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(cfg.encryptedToken, 'base64')),
      decipher.final(),
    ]);
    return dec.toString('utf-8');
  } catch {
    return null;
  }
}

function resolveGitHubToken(): { token: string | null; source: 'env' | 'vault' | 'none'; hint: string | null } {
  const envTok = (process.env.GITHUB_TOKEN || '').trim();
  if (envTok) {
    const prefix = envTok.startsWith('github_pat_') ? 'github_pat_' : envTok.slice(0, 4);
    const hint = envTok.length >= 10 ? `${prefix}...${envTok.slice(-4)}` : '••••';
    return { token: envTok, source: 'env', hint };
  }
  const vaultTok = decryptGitHubToken();
  if (vaultTok) {
    return { token: vaultTok, source: 'vault', hint: state.githubConfig.tokenHint || '••••' };
  }
  return { token: null, source: 'none', hint: null };
}

function redactGitHubSecrets(text: string, token?: string | null): string {
  let out = String(text || '');
  if (token && token.length >= 6) {
    out = out.split(token).join('[REDACTED_GITHUB_TOKEN]');
  }
  out = out
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/Authorization:\s*(?:Bearer|token)\s+[^\s'"]+/gi, 'Authorization: [REDACTED]');
  return out;
}

function isValidBranchName(branch: string): boolean {
  if (!GH_BRANCH_RE.test(branch)) return false;
  if (branch.startsWith('/') || branch.endsWith('/') || branch.startsWith('-')) return false;
  if (branch.includes('..') || branch.includes('//') || branch.endsWith('.lock')) return false;
  return true;
}

function addGitHubHistory(entry: Omit<StoredGitHubHistoryEntry, 'id' | 'timestamp'>) {
  const full: StoredGitHubHistoryEntry = {
    id: `gh_${crypto.randomUUID().slice(0, 10)}`,
    timestamp: new Date().toISOString(),
    ...entry,
    summary: redactGitHubSecrets(entry.summary),
    details: entry.details ? redactGitHubSecrets(entry.details).slice(0, 600) : undefined,
  };
  state.githubConfig.history.unshift(full);
  if (state.githubConfig.history.length > 80) state.githubConfig.history.length = 80;
  persistState();
}

function getPublicGitHubConfig() {
  const cfg = state.githubConfig;
  const resolved = resolveGitHubToken();
  const configured = Boolean(cfg.owner && cfg.repo && resolved.token);
  return {
    configured,
    connected: Boolean(configured && cfg.lastTestOk),
    owner: cfg.owner,
    repo: cfg.repo,
    branch: cfg.branch || 'main',
    tokenSource: resolved.source,
    tokenHint: resolved.hint,
    defaultVersion: cfg.defaultVersion || '1.0.0',
    defaultBuildType: cfg.defaultBuildType || 'debug',
    repoUrl: cfg.repoUrl,
    repoPrivate: cfg.repoPrivate,
    githubLogin: cfg.githubLogin,
    workflowPresent: Boolean(cfg.workflowPresent),
    canPush: Boolean(cfg.canPush),
    lastTestedAt: cfg.lastTestedAt,
    lastTestOk: cfg.lastTestOk,
    lastTestError: cfg.lastTestError ? redactGitHubSecrets(cfg.lastTestError) : null,
    history: cfg.history.slice(0, 40),
  };
}

interface GhFetchResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T;
  headers: Headers;
  rawText: string;
}

function formatGitHubApiError(status: number, body: unknown, token: string, context: string): string {
  const ghMsg =
    body && typeof body === 'object' && 'message' in body
      ? String((body as { message?: unknown }).message || '')
      : '';
  const safeMsg = redactGitHubSecrets(ghMsg, token);

  if (status === 401) {
    return `${context}: GitHub authentication failed (401). Token is invalid, revoked, or expired. ${safeMsg}`.trim();
  }
  if (status === 403) {
    if (safeMsg.toLowerCase().includes('rate limit')) {
      return `${context}: GitHub API rate limit exceeded (403). Please wait a moment and retry.`;
    }
    return `${context}: GitHub permission denied (403). Ensure your token has "Contents: Read & Write", "Actions: Read & Write", and "Workflows" (or classic "repo" + "workflow" scopes). ${safeMsg}`.trim();
  }
  if (status === 404) {
    return `${context}: Repository or resource not found (404). Verify Repository Owner, Repository Name, Branch, and that your token has access to this repository. ${safeMsg}`.trim();
  }
  if (status === 422) {
    return `${context}: GitHub rejected the request (422). ${safeMsg || 'Verify workflow inputs, tag name, or branch name.'}`;
  }
  return `${context}: GitHub API error (${status}). ${safeMsg || 'Unexpected response from GitHub.'}`.trim();
}

async function ghFetchWithRetry<T = unknown>(
  url: string,
  token: string,
  init: RequestInit = {},
  timeoutMs = 25_000,
  retries = 2
): Promise<GhFetchResult<T>> {
  const parsedUrl = new URL(url);
  if (parsedUrl.origin !== GH_API_BASE && parsedUrl.origin !== GH_UPLOAD_BASE) {
    throw new Error('Blocked outbound request to non-GitHub host.');
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = new Headers(init.headers || {});
      if (!headers.has('Accept')) headers.set('Accept', 'application/vnd.github+json');
      headers.set('Authorization', `Bearer ${token}`);
      headers.set('X-GitHub-Api-Version', '2022-11-28');
      headers.set('User-Agent', 'MOHIT-AI-SYSTEM-CI');

      const res = await fetch(url, { ...init, headers, signal: controller.signal });
      const rawText = await res.text();
      let data: unknown = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = rawText;
      }

      if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
        continue;
      }
      return { ok: res.ok, status: res.status, data: data as T, headers: res.headers, rawText };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  const msg = redactGitHubSecrets(
    lastErr instanceof Error ? lastErr.message : String(lastErr),
    token
  );
  throw new Error(`Network error reaching GitHub API: ${msg}`);
}

const EXCLUDED_PUSH_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.mohit-data',
  '.cache',
  '.next',
]);

const EXCLUDED_EXTS = new Set(['.key', '.pem', '.jks', '.keystore', '.p12', '.pfx', '.log', '.tmp']);

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Private Key', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
  { label: 'GitHub PAT', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { label: 'Fine-grained GitHub Token', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { label: 'Secret API Key', regex: /\bsk-[A-Za-z0-9]{24,}\b/ },
  { label: 'Slack Token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
];

function isBinaryBuffer(buf: Buffer): boolean {
  const sample = Math.min(buf.length, 4096);
  for (let i = 0; i < sample; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function collectWorkspaceFilesForGitHub(): {
  files: Array<{ path: string; contentBase64: string }>;
  skipped: Array<{ path: string; reason: string }>;
} {
  const rootDir = path.resolve(__dirname);
  const files: Array<{ path: string; contentBase64: string }> = [];
  const skipped: Array<{ path: string; reason: string }> = [];

  const MAX_FILES = 180;
  const MAX_FILE_BYTES = 1_500_000;

  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');

      if (entry.isDirectory()) {
        if (EXCLUDED_PUSH_DIRS.has(entry.name)) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;

      if (entry.name.startsWith('.env') && entry.name !== '.env.example') {
        skipped.push({ path: relPath, reason: 'Secret env file excluded' });
        continue;
      }
      if (entry.name === 'google-services.json' || entry.name === 'serviceAccountKey.json') {
        skipped.push({ path: relPath, reason: 'Credential config excluded' });
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (EXCLUDED_EXTS.has(ext)) {
        skipped.push({ path: relPath, reason: `Excluded extension (${ext})` });
        continue;
      }
      if (files.length >= MAX_FILES) {
        skipped.push({ path: relPath, reason: 'Max file count reached' });
        continue;
      }

      const stat = fs.statSync(fullPath);
      if (stat.size > MAX_FILE_BYTES) {
        skipped.push({ path: relPath, reason: `File exceeds ${(MAX_FILE_BYTES / 1024 / 1024).toFixed(1)} MB` });
        continue;
      }

      const buf = fs.readFileSync(fullPath);
      if (!isBinaryBuffer(buf)) {
        const text = buf.toString('utf-8');
        const hit = SECRET_PATTERNS.find((p) => p.regex.test(text));
        if (hit) {
          skipped.push({ path: relPath, reason: `Skipped (${hit.label} detected)` });
          continue;
        }
      }

      files.push({ path: relPath, contentBase64: buf.toString('base64') });
    }
  };

  walk(rootDir);
  return { files, skipped };
}

function getDefaultWorkflowContent(): string {
  const wfPath = path.resolve(__dirname, GH_WORKFLOW_PATH);
  if (fs.existsSync(wfPath)) {
    return fs.readFileSync(wfPath, 'utf-8');
  }
  return buildGitHubActionsApkWorkflow({
    id: 'mohit-ci',
    ownerId: 'system',
    name: 'MOHIT AI SYSTEM',
    packageName: 'com.mohit.aisystem',
    description: 'MOHIT AI SYSTEM Android APK CI/CD build',
    platform: 'android-kotlin',
    prompt: '',
    primaryColor: '#0EA5E9',
    iconSvg: '',
    previewHtml: '',
    files: [],
    dependencies: [],
    validationIssues: [],
    buildStatus: 'source-ready',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

function safeGitHubUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return null;
    if (
      u.hostname === 'github.com' ||
      u.hostname === 'api.github.com' ||
      u.hostname.endsWith('.githubusercontent.com')
    ) {
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function requireGitHubReady(res: Response): {
  owner: string;
  repo: string;
  branch: string;
  token: string;
} | null {
  const cfg = state.githubConfig;
  const resolved = resolveGitHubToken();
  if (!cfg.owner || !cfg.repo) {
    res.status(400).json({ error: 'Configure Repository Owner and Repository Name first.' });
    return null;
  }
  if (!resolved.token) {
    res.status(400).json({
      error: 'GitHub Personal Access Token is not configured. Add a token in GitHub CI/CD settings or set GITHUB_TOKEN in Secrets.',
    });
    return null;
  }
  return {
    owner: cfg.owner,
    repo: cfg.repo,
    branch: cfg.branch || 'main',
    token: resolved.token,
  };
}

// 1. Get sanitized GitHub CI/CD config
app.get('/api/github/config', requireAdmin, (_req: Request, res: Response) => {
  res.json(getPublicGitHubConfig());
});

// 2. Save GitHub CI/CD config & encrypted token
const ghConfigSchema = z.object({
  owner: z.string().trim().min(1).max(100),
  repo: z.string().trim().min(1).max(100),
  branch: z.string().trim().min(1).max(120).default('main'),
  token: z.string().trim().max(300).optional(),
  clearToken: z.boolean().optional(),
  defaultVersion: z.string().trim().max(40).optional(),
  defaultBuildType: z.enum(['debug', 'release']).optional(),
});

app.post('/api/github/config', requireAdmin, (req: Request, res: Response) => {
  const parsed = ghConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid GitHub configuration fields.' });
    return;
  }
  const { owner, repo, branch, token, clearToken, defaultVersion, defaultBuildType } = parsed.data;
  if (!GH_OWNER_REPO_RE.test(owner)) {
    res.status(400).json({ error: 'Invalid Repository Owner name.' });
    return;
  }
  if (!GH_OWNER_REPO_RE.test(repo)) {
    res.status(400).json({ error: 'Invalid Repository Name.' });
    return;
  }
  if (!isValidBranchName(branch)) {
    res.status(400).json({ error: 'Invalid Branch name.' });
    return;
  }
  if (defaultVersion && !GH_VERSION_RE.test(defaultVersion)) {
    res.status(400).json({ error: 'Version must follow semver format (e.g. 1.0.0).' });
    return;
  }

  const cfg = state.githubConfig;
  const repoChanged = cfg.owner !== owner || cfg.repo !== repo;
  cfg.owner = owner;
  cfg.repo = repo;
  cfg.branch = branch;
  if (defaultVersion) cfg.defaultVersion = defaultVersion.replace(/^v/, '');
  if (defaultBuildType) cfg.defaultBuildType = defaultBuildType;

  if (clearToken) {
    cfg.encryptedToken = null;
    cfg.tokenIv = null;
    cfg.tokenTag = null;
    cfg.tokenHint = null;
    cfg.lastTestOk = null;
    cfg.lastTestError = null;
  } else if (token && token.length >= 12) {
    const enc = encryptGitHubToken(token);
    cfg.encryptedToken = enc.encryptedToken;
    cfg.tokenIv = enc.tokenIv;
    cfg.tokenTag = enc.tokenTag;
    cfg.tokenHint = enc.tokenHint;
    cfg.lastTestOk = null;
    cfg.lastTestError = null;
  } else if (token && token.length > 0) {
    res.status(400).json({ error: 'GitHub Personal Access Token looks too short.' });
    return;
  }

  if (repoChanged) {
    cfg.lastTestOk = null;
    cfg.lastTestError = null;
    cfg.repoUrl = null;
    cfg.repoPrivate = null;
    cfg.workflowPresent = false;
    cfg.canPush = false;
  }

  addAuditLog('github_config_saved', `Configured ${owner}/${repo}@${branch}`, getClientIp(req));
  addGitHubHistory({
    action: 'config',
    status: 'success',
    summary: `Saved repository target ${owner}/${repo} (${branch})`,
  });
  persistState();
  res.json(getPublicGitHubConfig());
});

// 3. Disconnect & wipe vault token
app.delete('/api/github/config', requireAdmin, (req: Request, res: Response) => {
  state.githubConfig = {
    ...state.githubConfig,
    owner: '',
    repo: '',
    branch: 'main',
    encryptedToken: null,
    tokenIv: null,
    tokenTag: null,
    tokenHint: null,
    repoUrl: null,
    repoPrivate: null,
    githubLogin: null,
    workflowPresent: false,
    canPush: false,
    lastTestedAt: null,
    lastTestOk: null,
    lastTestError: null,
  };
  addAuditLog('github_disconnected', 'Removed GitHub repository config and token', getClientIp(req));
  persistState();
  res.json(getPublicGitHubConfig());
});

// 4. Test real GitHub connection & permissions
app.post('/api/github/test', requireAdmin, async (req: Request, res: Response) => {
  const ready = requireGitHubReady(res);
  if (!ready) return;
  const { owner, repo, branch, token } = ready;
  const cfg = state.githubConfig;
  const warnings: string[] = [];

  try {
    const userRes = await ghFetchWithRetry<{ login: string }>(`${GH_API_BASE}/user`, token, {}, 15_000, 1);
    if (!userRes.ok) {
      const msg = formatGitHubApiError(userRes.status, userRes.data, token, 'Token verification');
      cfg.lastTestedAt = new Date().toISOString();
      cfg.lastTestOk = false;
      cfg.lastTestError = msg;
      addGitHubHistory({ action: 'test', status: 'error', summary: 'Connection test failed', details: msg });
      res.status(userRes.status === 401 ? 401 : 400).json({ error: msg });
      return;
    }

    const scopesHeader = userRes.headers.get('x-oauth-scopes') || '';
    const scopes = scopesHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const repoRes = await ghFetchWithRetry<{
      full_name: string;
      html_url: string;
      private: boolean;
      default_branch: string;
      permissions?: { push?: boolean; admin?: boolean };
    }>(`${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, token, {}, 15_000, 1);

    if (!repoRes.ok) {
      const msg = formatGitHubApiError(repoRes.status, repoRes.data, token, `Repository ${owner}/${repo}`);
      cfg.lastTestedAt = new Date().toISOString();
      cfg.lastTestOk = false;
      cfg.lastTestError = msg;
      addGitHubHistory({ action: 'test', status: 'error', summary: `Cannot access ${owner}/${repo}`, details: msg });
      res.status(repoRes.status === 404 ? 404 : 400).json({ error: msg });
      return;
    }

    const canPush = repoRes.data.permissions?.push !== false;
    if (!canPush) {
      warnings.push('Token appears to have read-only access. Enable Contents: Read & Write to push code and create releases.');
    }

    // Check if target branch exists
    const branchRes = await ghFetchWithRetry(
      `${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`,
      token,
      {},
      12_000,
      1
    );
    const branchExists = branchRes.ok;
    if (!branchExists) {
      warnings.push(`Branch "${branch}" does not exist yet (it will be created on first Push Source Code).`);
    }

    // Check if workflow file exists
    const wfRes = await ghFetchWithRetry<{ workflows?: Array<{ path: string }> }>(
      `${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows`,
      token,
      {},
      12_000,
      1
    );
    const workflowPresent = Boolean(
      wfRes.ok &&
        Array.isArray(wfRes.data.workflows) &&
        wfRes.data.workflows.some((w) => w.path === GH_WORKFLOW_PATH)
    );
    if (!workflowPresent) {
      warnings.push(`Workflow ${GH_WORKFLOW_PATH} is not pushed yet. Click "Push Source Code" to install it.`);
    }
    if (scopes.length > 0 && !scopes.includes('repo') && !scopes.includes('public_repo')) {
      warnings.push('Classic token is missing "repo" scope — private pushes and releases may fail.');
    }
    if (scopes.length > 0 && !scopes.includes('workflow')) {
      warnings.push('Classic token is missing "workflow" scope — pushing .github/workflows/*.yml may be rejected by GitHub.');
    }

    cfg.githubLogin = userRes.data.login;
    cfg.repoUrl = safeGitHubUrl(repoRes.data.html_url);
    cfg.repoPrivate = Boolean(repoRes.data.private);
    cfg.canPush = canPush;
    cfg.workflowPresent = workflowPresent;
    cfg.lastTestedAt = new Date().toISOString();
    cfg.lastTestOk = true;
    cfg.lastTestError = null;

    addGitHubHistory({
      action: 'test',
      status: 'success',
      summary: `Connected to ${repoRes.data.full_name} as @${userRes.data.login}`,
      url: cfg.repoUrl || undefined,
    });
    addAuditLog('github_tested', `Verified ${repoRes.data.full_name}`, getClientIp(req));
    persistState();

    res.json({
      ok: true,
      login: userRes.data.login,
      scopes,
      repoFullName: repoRes.data.full_name,
      repoUrl: cfg.repoUrl || `https://github.com/${owner}/${repo}`,
      repoPrivate: Boolean(repoRes.data.private),
      defaultBranch: repoRes.data.default_branch,
      branchExists,
      canPush,
      workflowPresent,
      workflowFile: GH_WORKFLOW_PATH,
      warnings,
    });
  } catch (err) {
    const msg = redactGitHubSecrets(err instanceof Error ? err.message : String(err), token);
    cfg.lastTestedAt = new Date().toISOString();
    cfg.lastTestOk = false;
    cfg.lastTestError = msg;
    addGitHubHistory({ action: 'test', status: 'error', summary: 'Connection error', details: msg });
    res.status(502).json({ error: msg });
  }
});

// 5. Atomic Push Source Code + Actions Workflow to GitHub
const ghPushSchema = z.object({
  source: z.enum(['mohit-system', 'app-project']).default('mohit-system'),
  projectId: z.string().max(120).optional(),
  commitMessage: z.string().trim().max(200).optional(),
});

app.post('/api/github/push', requireAdmin, async (req: Request, res: Response) => {
  const ready = requireGitHubReady(res);
  if (!ready) return;
  const parsed = ghPushSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid push payload.' });
    return;
  }
  const { owner, repo, branch, token } = ready;
  const { source, projectId, commitMessage } = parsed.data;
  const repoApi = `${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  try {
    let filesToPush: Array<{ path: string; contentBase64: string }> = [];
    let skippedFiles: Array<{ path: string; reason: string }> = [];
    let label = 'MOHIT AI SYSTEM';

    if (source === 'app-project') {
      if (!projectId) {
        res.status(400).json({ error: 'Select an App Builder project to push.' });
        return;
      }
      const proj = state.appProjects.find((p) => p.id === projectId);
      if (!proj) {
        res.status(404).json({ error: 'App Builder project not found.' });
        return;
      }
      label = proj.name;
      filesToPush = proj.files
        .filter((f) => f.path && !f.path.includes('..') && !f.path.startsWith('/'))
        .map((f) => ({
          path: f.path.replace(/^\/+/, ''),
          contentBase64: Buffer.from(f.content, 'utf-8').toString('base64'),
        }));
      filesToPush.push({
        path: 'README.md',
        contentBase64: Buffer.from(buildReadmeForProject(proj), 'utf-8').toString('base64'),
      });
    } else {
      const collected = collectWorkspaceFilesForGitHub();
      filesToPush = collected.files;
      skippedFiles = collected.skipped;
    }

    // Always ensure the unified APK build & release workflow is included
    const workflowText = getDefaultWorkflowContent();
    const existingWfIdx = filesToPush.findIndex((f) => f.path === GH_WORKFLOW_PATH);
    if (existingWfIdx >= 0) {
      filesToPush[existingWfIdx] = {
        path: GH_WORKFLOW_PATH,
        contentBase64: Buffer.from(workflowText, 'utf-8').toString('base64'),
      };
    } else {
      filesToPush.push({
        path: GH_WORKFLOW_PATH,
        contentBase64: Buffer.from(workflowText, 'utf-8').toString('base64'),
      });
    }

    if (filesToPush.length === 0) {
      res.status(400).json({ error: 'No eligible source files found to push.' });
      return;
    }

    // Verify repo metadata & check if repository is empty
    const repoRes = await ghFetchWithRetry<{ default_branch: string; html_url: string; size: number }>(
      repoApi,
      token
    );
    if (!repoRes.ok) {
      const msg = formatGitHubApiError(repoRes.status, repoRes.data, token, 'Repository check');
      addGitHubHistory({ action: 'push', status: 'error', summary: 'Push failed', details: msg });
      res.status(repoRes.status === 404 ? 404 : 400).json({ error: msg });
      return;
    }

    let initializedEmptyRepo = false;
    let baseCommitSha: string | null = null;
    let baseTreeSha: string | null = null;

    const refRes = await ghFetchWithRetry<{ object?: { sha?: string } }>(
      `${repoApi}/git/ref/heads/${encodeURIComponent(branch)}`,
      token
    );

    if (refRes.ok && refRes.data.object?.sha) {
      baseCommitSha = refRes.data.object.sha;
    } else if (refRes.status === 404 || refRes.status === 409) {
      // Try default branch ref first
      const defRef = await ghFetchWithRetry<{ object?: { sha?: string } }>(
        `${repoApi}/git/ref/heads/${encodeURIComponent(repoRes.data.default_branch)}`,
        token
      );
      if (defRef.ok && defRef.data.object?.sha) {
        baseCommitSha = defRef.data.object.sha;
        // Create the target branch pointing at default branch head
        await ghFetchWithRetry(`${repoApi}/git/refs`, token, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseCommitSha }),
        });
      } else {
        // Brand-new empty repo: seed initial commit via Contents API so Git Data API works
        const initRes = await ghFetchWithRetry<{ commit?: { sha?: string } }>(
          `${repoApi}/contents/README.md`,
          token,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: `chore: initialize repository for ${label}`,
              content: Buffer.from(`# ${label}\n\nManaged by MOHIT AI SYSTEM GitHub CI/CD.\n`).toString('base64'),
              branch,
            }),
          }
        );
        if (!initRes.ok || !initRes.data.commit?.sha) {
          const msg = formatGitHubApiError(initRes.status, initRes.data, token, 'Initialize empty repository');
          addGitHubHistory({ action: 'push', status: 'error', summary: 'Failed to initialize empty repo', details: msg });
          res.status(400).json({ error: msg });
          return;
        }
        baseCommitSha = initRes.data.commit.sha;
        initializedEmptyRepo = true;
      }
    } else {
      const msg = formatGitHubApiError(refRes.status, refRes.data, token, `Read branch ${branch}`);
      addGitHubHistory({ action: 'push', status: 'error', summary: 'Branch read failed', details: msg });
      res.status(400).json({ error: msg });
      return;
    }

    if (baseCommitSha) {
      const commitRes = await ghFetchWithRetry<{ tree?: { sha?: string } }>(
        `${repoApi}/git/commits/${baseCommitSha}`,
        token
      );
      if (commitRes.ok && commitRes.data.tree?.sha) {
        baseTreeSha = commitRes.data.tree.sha;
      }
    }

    // Create blobs in bounded parallel batches (avoid tripping secondary rate limits)
    const treeEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
    const BATCH = 6;
    for (let i = 0; i < filesToPush.length; i += BATCH) {
      const chunk = filesToPush.slice(i, i + BATCH);
      const results = await Promise.all(
        chunk.map(async (f) => {
          const blobRes = await ghFetchWithRetry<{ sha?: string }>(
            `${repoApi}/git/blobs`,
            token,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ content: f.contentBase64, encoding: 'base64' }),
            },
            25_000,
            2
          );
          if (!blobRes.ok || !blobRes.data.sha) {
            throw new Error(formatGitHubApiError(blobRes.status, blobRes.data, token, `Upload blob ${f.path}`));
          }
          return { path: f.path, mode: '100644' as const, type: 'blob' as const, sha: blobRes.data.sha };
        })
      );
      treeEntries.push(...results);
    }

    // Create tree
    const treeRes = await ghFetchWithRetry<{ sha?: string }>(`${repoApi}/git/trees`, token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
        tree: treeEntries,
      }),
    });
    if (!treeRes.ok || !treeRes.data.sha) {
      const msg = formatGitHubApiError(treeRes.status, treeRes.data, token, 'Create Git tree');
      addGitHubHistory({ action: 'push', status: 'error', summary: 'Tree creation failed', details: msg });
      res.status(400).json({ error: msg });
      return;
    }

    // Create commit
    const msgText =
      commitMessage ||
      `ci: sync ${label} source and Android APK workflow (${filesToPush.length} files)`;
    const newCommitRes = await ghFetchWithRetry<{ sha?: string; html_url?: string }>(
      `${repoApi}/git/commits`,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: msgText,
          tree: treeRes.data.sha,
          parents: baseCommitSha ? [baseCommitSha] : [],
        }),
      }
    );
    if (!newCommitRes.ok || !newCommitRes.data.sha) {
      const msg = formatGitHubApiError(newCommitRes.status, newCommitRes.data, token, 'Create commit');
      addGitHubHistory({ action: 'push', status: 'error', summary: 'Commit creation failed', details: msg });
      res.status(400).json({ error: msg });
      return;
    }

    // Update branch ref
    const updateRefRes = await ghFetchWithRetry(
      `${repoApi}/git/refs/heads/${encodeURIComponent(branch)}`,
      token,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha: newCommitRes.data.sha, force: false }),
      }
    );
    if (!updateRefRes.ok) {
      const msg = formatGitHubApiError(updateRefRes.status, updateRefRes.data, token, `Update branch ${branch}`);
      addGitHubHistory({ action: 'push', status: 'error', summary: 'Branch update failed', details: msg });
      res.status(400).json({ error: msg });
      return;
    }

    const commitUrl =
      safeGitHubUrl(newCommitRes.data.html_url) ||
      `https://github.com/${owner}/${repo}/commit/${newCommitRes.data.sha}`;
    const repoUrl = safeGitHubUrl(repoRes.data.html_url) || `https://github.com/${owner}/${repo}`;

    state.githubConfig.workflowPresent = true;
    state.githubConfig.repoUrl = repoUrl;
    state.githubConfig.lastTestOk = true;
    state.githubConfig.lastTestError = null;

    addGitHubHistory({
      action: 'push',
      status: 'success',
      summary: `Pushed ${filesToPush.length} files (${label}) to ${branch}`,
      details: skippedFiles.length > 0 ? `${skippedFiles.length} secret/excluded files skipped.` : undefined,
      commitSha: newCommitRes.data.sha.slice(0, 7),
      url: commitUrl,
    });
    addAuditLog('github_pushed', `${owner}/${repo}@${branch} (${filesToPush.length} files)`, getClientIp(req));
    persistState();

    res.json({
      ok: true,
      commitSha: newCommitRes.data.sha,
      commitUrl,
      branch,
      repoUrl,
      filesPushed: filesToPush.length,
      skippedFiles: skippedFiles.slice(0, 40),
      workflowIncluded: true,
      initializedEmptyRepo,
    });
  } catch (err) {
    const msg = redactGitHubSecrets(err instanceof Error ? err.message : String(err), token);
    addGitHubHistory({ action: 'push', status: 'error', summary: 'Push failed', details: msg });
    res.status(502).json({ error: msg });
  }
});

// 6. Trigger real GitHub Actions APK Build workflow
const ghBuildSchema = z.object({
  buildType: z.enum(['debug', 'release']).default('debug'),
  versionName: z.string().trim().max(40).default('1.0.0'),
  appUrl: z.string().trim().max(300).optional(),
  publishRelease: z.boolean().default(true),
});

app.post('/api/github/trigger-build', requireAdmin, async (req: Request, res: Response) => {
  const ready = requireGitHubReady(res);
  if (!ready) return;
  const parsed = ghBuildSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid build parameters.' });
    return;
  }
  const { owner, repo, branch, token } = ready;
  const { buildType, versionName, appUrl, publishRelease } = parsed.data;
  const cleanVersion = versionName.replace(/^v/, '');
  if (!GH_VERSION_RE.test(cleanVersion)) {
    res.status(400).json({ error: 'Version must follow semver format (e.g. 1.0.0).' });
    return;
  }
  let safeAppUrl = '';
  if (appUrl && appUrl.trim()) {
    try {
      const u = new URL(appUrl.trim());
      if (u.protocol !== 'https:') {
        res.status(400).json({ error: 'App URL must start with https://' });
        return;
      }
      safeAppUrl = u.toString();
    } catch {
      res.status(400).json({ error: 'Invalid App URL.' });
      return;
    }
  }

  const repoApi = `${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  try {
    const dispatchRes = await ghFetchWithRetry(
      `${repoApi}/actions/workflows/${GH_WORKFLOW_FILE}/dispatches`,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ref: branch,
          inputs: {
            build_type: buildType,
            version_name: cleanVersion,
            app_url: safeAppUrl,
            publish_release: publishRelease,
          },
        }),
      }
    );

    if (!dispatchRes.ok) {
      const hint =
        dispatchRes.status === 404
          ? ' Workflow file not found on GitHub yet — click "Push Source Code" first.'
          : '';
      const msg =
        formatGitHubApiError(dispatchRes.status, dispatchRes.data, token, 'Trigger APK build') + hint;
      addGitHubHistory({ action: 'build', status: 'error', summary: `Build trigger failed (${buildType} v${cleanVersion})`, details: msg, version: cleanVersion, buildType });
      res.status(dispatchRes.status === 404 ? 404 : 400).json({ error: msg });
      return;
    }

    // Briefly fetch latest run so UI can immediately track it
    await new Promise((r) => setTimeout(r, 1400));
    const runsRes = await ghFetchWithRetry<{
      workflow_runs?: Array<{
        id: number;
        name: string;
        run_number: number;
        event: string;
        status: string;
        conclusion: string | null;
        head_branch: string;
        head_sha: string;
        html_url: string;
        created_at: string;
        updated_at: string;
        display_title: string;
      }>;
    }>(`${repoApi}/actions/workflows/${GH_WORKFLOW_FILE}/runs?per_page=1`, token);

    const latest = runsRes.ok ? runsRes.data.workflow_runs?.[0] || null : null;
    const mappedRun = latest
      ? {
          id: latest.id,
          name: latest.name,
          runNumber: latest.run_number,
          event: latest.event,
          status: latest.status,
          conclusion: latest.conclusion,
          headBranch: latest.head_branch,
          headSha: latest.head_sha,
          htmlUrl: safeGitHubUrl(latest.html_url) || `https://github.com/${owner}/${repo}/actions`,
          createdAt: latest.created_at,
          updatedAt: latest.updated_at,
          displayTitle: latest.display_title,
        }
      : null;

    state.githubConfig.defaultVersion = cleanVersion;
    state.githubConfig.defaultBuildType = buildType;
    addGitHubHistory({
      action: 'build',
      status: 'queued',
      summary: `Triggered ${buildType.toUpperCase()} APK build v${cleanVersion} on ${branch}`,
      version: cleanVersion,
      buildType,
      url: mappedRun?.htmlUrl || `https://github.com/${owner}/${repo}/actions`,
    });
    addAuditLog('github_build_triggered', `${owner}/${repo} v${cleanVersion} (${buildType})`, getClientIp(req));
    persistState();

    res.json({
      ok: true,
      workflowFile: GH_WORKFLOW_PATH,
      branch,
      buildType,
      versionName: cleanVersion,
      run: mappedRun,
    });
  } catch (err) {
    const msg = redactGitHubSecrets(err instanceof Error ? err.message : String(err), token);
    addGitHubHistory({ action: 'build', status: 'error', summary: 'Build trigger failed', details: msg });
    res.status(502).json({ error: msg });
  }
});

// 7. Fetch live workflow runs
app.get('/api/github/runs', requireAdmin, async (_req: Request, res: Response) => {
  const ready = requireGitHubReady(res);
  if (!ready) return;
  const { owner, repo, token } = ready;
  const repoApi = `${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  try {
    const runsRes = await ghFetchWithRetry<{
      workflow_runs?: Array<{
        id: number;
        name: string;
        run_number: number;
        event: string;
        status: string;
        conclusion: string | null;
        head_branch: string;
        head_sha: string;
        html_url: string;
        created_at: string;
        updated_at: string;
        display_title: string;
      }>;
    }>(`${repoApi}/actions/runs?per_page=15`, token);

    if (!runsRes.ok) {
      res.status(runsRes.status === 404 ? 404 : 400).json({
        error: formatGitHubApiError(runsRes.status, runsRes.data, token, 'Fetch workflow runs'),
      });
      return;
    }

    const runs = (runsRes.data.workflow_runs || []).map((r) => ({
      id: r.id,
      name: r.name,
      runNumber: r.run_number,
      event: r.event,
      status: r.status,
      conclusion: r.conclusion,
      headBranch: r.head_branch,
      headSha: r.head_sha,
      htmlUrl: safeGitHubUrl(r.html_url) || `https://github.com/${owner}/${repo}/actions`,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      displayTitle: r.display_title,
    }));
    res.json({ runs });
  } catch (err) {
    res.status(502).json({ error: redactGitHubSecrets(err instanceof Error ? err.message : String(err), token) });
  }
});

// 8. Fetch real job steps & redacted build logs for a run
app.get('/api/github/runs/:runId/logs', requireAdmin, async (req: Request, res: Response) => {
  const ready = requireGitHubReady(res);
  if (!ready) return;
  const runId = Number(req.params.runId);
  if (!Number.isInteger(runId) || runId <= 0) {
    res.status(400).json({ error: 'Invalid workflow run ID.' });
    return;
  }
  const { owner, repo, token } = ready;
  const repoApi = `${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  try {
    const jobsRes = await ghFetchWithRetry<{
      jobs?: Array<{
        id: number;
        name: string;
        status: string;
        conclusion: string | null;
        html_url: string;
        steps?: Array<{ name: string; status: string; conclusion: string | null; number: number }>;
      }>;
    }>(`${repoApi}/actions/runs/${runId}/jobs`, token);

    if (!jobsRes.ok) {
      res.status(jobsRes.status === 404 ? 404 : 400).json({
        error: formatGitHubApiError(jobsRes.status, jobsRes.data, token, 'Fetch run jobs'),
      });
      return;
    }

    const jobs = await Promise.all(
      (jobsRes.data.jobs || []).slice(0, 4).map(async (job) => {
        let logText = '';
        if (job.status === 'completed') {
          try {
            const logRes = await ghFetchWithRetry<string>(
              `${repoApi}/actions/jobs/${job.id}/logs`,
              token,
              { headers: { Accept: 'application/vnd.github+json' } },
              20_000,
              1
            );
            if (logRes.ok && typeof logRes.rawText === 'string') {
              const raw = redactGitHubSecrets(logRes.rawText, token);
              // Keep last 45,000 chars so compilation errors at the end are always visible
              logText = raw.length > 45_000 ? `... [truncated earlier log lines] ...\n${raw.slice(-45_000)}` : raw;
            }
          } catch {
            logText = 'Unable to stream full job log text. Open the run on GitHub for complete logs.';
          }
        }
        return {
          id: job.id,
          name: job.name,
          status: job.status,
          conclusion: job.conclusion,
          htmlUrl: safeGitHubUrl(job.html_url) || `https://github.com/${owner}/${repo}/actions/runs/${runId}`,
          steps: (job.steps || []).map((s) => ({
            name: s.name,
            status: s.status,
            conclusion: s.conclusion,
            number: s.number,
          })),
          logText,
        };
      })
    );
    res.json({ runId, jobs });
  } catch (err) {
    res.status(502).json({ error: redactGitHubSecrets(err instanceof Error ? err.message : String(err), token) });
  }
});

// 9. Fetch GitHub Releases & direct APK download links
app.get('/api/github/releases', requireAdmin, async (_req: Request, res: Response) => {
  const ready = requireGitHubReady(res);
  if (!ready) return;
  const { owner, repo, token } = ready;
  const repoApi = `${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  try {
    const relRes = await ghFetchWithRetry<
      Array<{
        id: number;
        tag_name: string;
        name: string | null;
        body: string | null;
        prerelease: boolean;
        draft: boolean;
        created_at: string;
        published_at: string | null;
        html_url: string;
        assets?: Array<{
          id: number;
          name: string;
          size: number;
          download_count: number;
          content_type: string;
          browser_download_url: string;
        }>;
      }>
    >(`${repoApi}/releases?per_page=15`, token);

    if (!relRes.ok) {
      res.status(relRes.status === 404 ? 404 : 400).json({
        error: formatGitHubApiError(relRes.status, relRes.data, token, 'Fetch releases'),
      });
      return;
    }

    const releases = (Array.isArray(relRes.data) ? relRes.data : []).map((r) => ({
      id: r.id,
      tagName: r.tag_name,
      name: r.name || r.tag_name,
      body: r.body || '',
      prerelease: Boolean(r.prerelease),
      draft: Boolean(r.draft),
      createdAt: r.created_at,
      publishedAt: r.published_at,
      htmlUrl: safeGitHubUrl(r.html_url) || `https://github.com/${owner}/${repo}/releases`,
      assets: (r.assets || [])
        .map((a) => ({
          id: a.id,
          name: a.name,
          size: a.size,
          downloadCount: a.download_count,
          contentType: a.content_type,
          browserDownloadUrl: safeGitHubUrl(a.browser_download_url) || '',
          isApk: a.name.toLowerCase().endsWith('.apk'),
        }))
        .filter((a) => Boolean(a.browserDownloadUrl)),
    }));
    res.json({ releases });
  } catch (err) {
    res.status(502).json({ error: redactGitHubSecrets(err instanceof Error ? err.message : String(err), token) });
  }
});

// 10. Upload a REAL compiled APK from server workspace to GitHub Releases
const ghUploadApkSchema = z.object({
  projectId: z.string().min(1).max(120),
  versionName: z.string().trim().max(40).default('1.0.0'),
  buildType: z.enum(['debug', 'release']).default('debug'),
  releaseNotes: z.string().trim().max(2000).optional(),
});

app.post('/api/github/upload-apk', requireAdmin, async (req: Request, res: Response) => {
  const ready = requireGitHubReady(res);
  if (!ready) return;
  const parsed = ghUploadApkSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid upload request.' });
    return;
  }
  const { owner, repo, branch, token } = ready;
  const { projectId, versionName, buildType, releaseNotes } = parsed.data;
  const cleanVersion = versionName.replace(/^v/, '');
  if (!GH_VERSION_RE.test(cleanVersion)) {
    res.status(400).json({ error: 'Version must follow semver format (e.g. 1.0.0).' });
    return;
  }

  const proj = state.appProjects.find((p) => p.id === projectId);
  if (!proj) {
    res.status(404).json({ error: 'App Builder project not found.' });
    return;
  }
  const safeId = proj.id.replace(/[^a-zA-Z0-9_-]/g, '');
  const buildsBase = path.resolve(DATA_DIR, 'builds');
  const apkPath = path.resolve(buildsBase, safeId, 'artifacts', 'app-debug.apk');
  if (!apkPath.startsWith(buildsBase + path.sep) || !proj.apkAvailable || !fs.existsSync(apkPath)) {
    res.status(400).json({
      error: 'No real compiled APK exists on the server for this project yet. Use "Push Source Code" + "Build APK" to compile and upload a genuine APK via GitHub Actions.',
      code: 'APK_NOT_COMPILED',
    });
    return;
  }

  const apkBytes = fs.readFileSync(apkPath);
  if (apkBytes.length < 1024 || apkBytes.subarray(0, 4).toString('hex') !== '504b0304') {
    res.status(400).json({ error: 'Server APK file failed integrity verification (invalid APK header).' });
    return;
  }

  const sha256 = crypto.createHash('sha256').update(apkBytes).digest('hex');
  const slug = proj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  const tagName = `v${cleanVersion}-${slug}-${buildType}-${Date.now().toString(36).slice(-4)}`;
  const assetName = `${slug}-${cleanVersion}-${buildType}.apk`;
  const repoApi = `${GH_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  try {
    // 1. Create GitHub Release
    const createRel = await ghFetchWithRetry<{ id?: number; html_url?: string }>(
      `${repoApi}/releases`,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag_name: tagName,
          target_commitish: branch,
          name: `${proj.name} v${cleanVersion} (${buildType})`,
          body:
            releaseNotes ||
            [
              `Direct APK release for **${proj.name}** uploaded from MOHIT AI SYSTEM.`,
              '',
              `- **Version:** \`v${cleanVersion}\``,
              `- **Variant:** \`${buildType}\``,
              `- **File Size:** \`${apkBytes.length}\` bytes`,
              `- **SHA-256:** \`${sha256}\``,
            ].join('\n'),
          draft: false,
          prerelease: buildType === 'debug',
        }),
      }
    );

    if (!createRel.ok || !createRel.data.id) {
      const msg = formatGitHubApiError(createRel.status, createRel.data, token, 'Create GitHub Release');
      addGitHubHistory({ action: 'upload-apk', status: 'error', summary: 'Release creation failed', details: msg });
      res.status(400).json({ error: msg });
      return;
    }

    // 2. Upload real APK asset
    const uploadUrl = `${GH_UPLOAD_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/${createRel.data.id}/assets?name=${encodeURIComponent(assetName)}`;
    const uploadRes = await ghFetchWithRetry<{ browser_download_url?: string; size?: number; name?: string }>(
      uploadUrl,
      token,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Length': String(apkBytes.length),
        },
        body: new Uint8Array(apkBytes),
      },
      120_000,
      1
    );

    if (!uploadRes.ok || !uploadRes.data.browser_download_url) {
      const msg = formatGitHubApiError(uploadRes.status, uploadRes.data, token, 'Upload APK asset');
      addGitHubHistory({ action: 'upload-apk', status: 'error', summary: 'APK upload failed', details: msg });
      res.status(400).json({ error: msg });
      return;
    }

    const downloadUrl = safeGitHubUrl(uploadRes.data.browser_download_url);
    const releaseUrl = safeGitHubUrl(createRel.data.html_url);

    addGitHubHistory({
      action: 'upload-apk',
      status: 'success',
      summary: `Uploaded ${assetName} to release ${tagName}`,
      version: cleanVersion,
      buildType,
      url: releaseUrl || downloadUrl || undefined,
    });
    addAuditLog('github_apk_uploaded', `${owner}/${repo} ${tagName} (${assetName})`, getClientIp(req));
    persistState();

    res.json({
      ok: true,
      tagName,
      assetName,
      size: uploadRes.data.size || apkBytes.length,
      sha256,
      releaseUrl,
      downloadUrl,
    });
  } catch (err) {
    const msg = redactGitHubSecrets(err instanceof Error ? err.message : String(err), token);
    addGitHubHistory({ action: 'upload-apk', status: 'error', summary: 'APK upload failed', details: msg });
    res.status(502).json({ error: msg });
  }
});

// ---------------- Frontend Hosting (Vite Middleware in Dev / dist/ in Prod) ----------------
async function startServer() {
  // Always return JSON 404 for unknown /api/* routes instead of serving SPA index.html
  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MOHIT AI SYSTEM server listening on http://0.0.0.0:${PORT}`);
    addSystemLog('info', 'server', `Server started (${IS_PROD ? 'production' : 'development'}) on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
