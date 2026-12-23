import { GoogleGenAI } from '@google/genai';
import type { SearchSource } from '../types';

export const STANDALONE_KEY_STORAGE = 'mohit_standalone_gemini_key';
export const STANDALONE_MODEL_STORAGE = 'mohit_standalone_gemini_model';

export const STANDALONE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-helium',
  'gemini-4-neon',
  'gemini-4-carbon',
] as const;

export type StandaloneModel = (typeof STANDALONE_MODELS)[number];

const DEFAULT_MODEL: StandaloneModel = 'gemini-3.5-flash-lite';

export interface StandaloneGeminiError extends Error {
  status?: number;
  code?: string;
  model?: string;
  endpoint?: string;
  apiBaseUrl?: string;
}

export function getStoredGeminiKey(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(STANDALONE_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function setStoredGeminiKey(key: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = key.trim();
  try {
    if (trimmed) {
      window.localStorage.setItem(STANDALONE_KEY_STORAGE, trimmed);
    } else {
      window.localStorage.removeItem(STANDALONE_KEY_STORAGE);
    }
  } catch {
    // Ignore storage quota/privacy errors
  }
}

export function getEnvGeminiKey(): string {
  return (import.meta.env.VITE_GEMINI_API_KEY || '').trim();
}

export function getGeminiKeySource(): 'localStorage' | 'env' | 'none' {
  if (getStoredGeminiKey()) return 'localStorage';
  if (getEnvGeminiKey()) return 'env';
  return 'none';
}

export function getEffectiveGeminiKey(): string {
  return getStoredGeminiKey() || getEnvGeminiKey();
}

export function hasStandaloneGeminiKey(): boolean {
  return getEffectiveGeminiKey().length > 0;
}

export function getStandaloneModel(): StandaloneModel {
  if (typeof window === 'undefined') return DEFAULT_MODEL;
  try {
    const saved = (window.localStorage.getItem(STANDALONE_MODEL_STORAGE) || '').trim();
    if ((STANDALONE_MODELS as readonly string[]).includes(saved)) {
      return saved as StandaloneModel;
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_MODEL;
}

export function setStandaloneModel(model: StandaloneModel): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STANDALONE_MODEL_STORAGE, model);
  } catch {
    // Ignore storage errors
  }
}

export function isKnownStaticHost(): boolean {
  if (typeof window === 'undefined') return false;
  const { protocol, hostname } = window.location;
  if (protocol === 'capacitor:' || protocol === 'ionic:' || protocol === 'file:') {
    return true;
  }
  if (hostname.endsWith('.github.io')) {
    return true;
  }
  // Capacitor Android WebView sets window.Capacitor even on https://localhost
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
    return true;
  }
  return false;
}

function redactKey(text: string, key?: string): string {
  let out = String(text || '');
  if (key && key.length >= 6) {
    out = out.split(key).join('[REDACTED_API_KEY]');
  }
  return out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]');
}

function formatStandaloneError(err: unknown, model: string, apiKey: string): StandaloneGeminiError {
  const errObj = (err && typeof err === 'object' ? err : {}) as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    error?: { code?: unknown; status?: unknown; message?: unknown };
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
  const raw = redactKey(rawMessage, apiKey);
  const lower = `${raw} ${String(errObj.code || '')} ${String(errObj.error?.status || '')}`.toLowerCase();

  let status = explicitStatus;
  let code = typeof errObj.code === 'string' ? errObj.code : 'GEMINI_ERROR';
  let message = raw.slice(0, 260) || `Gemini request failed (model: ${model}).`;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    status = undefined;
    code = 'OFFLINE';
    message = 'You appear to be offline. Check your internet connection and try again.';
  } else if (explicitStatus === 401 || lower.includes('unauthenticated') || /\b401\b/.test(lower)) {
    status = 401;
    code = 'UNAUTHENTICATED';
    message = `Authentication failed (401) calling Gemini (model: ${model}). Check your Gemini API Key in Settings.`;
  } else if (
    explicitStatus === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    /\b403\b/.test(lower)
  ) {
    status = 403;
    code = 'PERMISSION_DENIED';
    message = `API key invalid or access denied (403) (model: ${model}). Verify your Gemini API Key in Settings and its HTTP referrer restrictions. Details: ${raw.slice(0, 180)}`;
  } else if (explicitStatus === 429 || lower.includes('resource_exhausted') || /\b429\b/.test(lower) || lower.includes('quota')) {
    status = 429;
    code = 'QUOTA_EXCEEDED';
    message = `API quota or rate limit exceeded (429) (model: ${model}). Wait briefly, switch to gemini-3.5-flash-lite in Settings, or check billing in Google AI Studio. Details: ${raw.slice(0, 160)}`;
  } else if (explicitStatus === 404 || lower.includes('not_found') || /\b404\b/.test(lower)) {
    status = 404;
    code = 'MODEL_NOT_FOUND';
    message = `Model "${model}" was not found (404). Try switching to gemini-3.5-flash-lite in Settings.`;
  } else if (explicitStatus === 400 || lower.includes('invalid_argument') || /\b400\b/.test(lower)) {
    status = 400;
    code = 'INVALID_ARGUMENT';
    message = `Invalid request (400) (model: ${model}): ${raw.slice(0, 220)}`;
  } else if (lower.includes('failed to fetch') || lower.includes('network') || lower.includes('cors')) {
    status = undefined;
    code = 'NETWORK_OR_CORS';
    message = `Network error reaching Google Gemini API (model: ${model}). Check your internet connection or API key referrer rules.`;
  }

  const out = new Error(message) as StandaloneGeminiError;
  if (status !== undefined) out.status = status;
  out.code = code;
  out.model = model;
  out.endpoint = 'direct:@google/genai';
  out.apiBaseUrl = 'https://generativelanguage.googleapis.com';
  return out;
}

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

function buildStandaloneSystemInstruction(options: {
  tone?: string;
  language?: string;
  customInstructions?: string;
  memories?: string[];
  extraDirective?: string;
}): string {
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
    `Personality & Tone: ${toneMap[options.tone || 'jarvis'] || toneMap.jarvis}`,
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

function getFastConfig(model: string): { thinking_level: 'minimal' | 'low' } | undefined {
  if (model === 'gemini-3.5-flash-lite') return { thinking_level: 'minimal' };
  if (model === 'gemini-helium') return { thinking_level: 'low' };
  return undefined;
}

function extractText(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as { output_text?: unknown; steps?: Array<Record<string, unknown>> };
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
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

function extractCitations(interaction: unknown): SearchSource[] {
  const sources: SearchSource[] = [];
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
                if (
                  (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
                  !seen.has(ann.url)
                ) {
                  seen.add(ann.url);
                  sources.push({
                    url: ann.url,
                    title: typeof ann.title === 'string' ? ann.title : parsed.hostname,
                  });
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
  return sources;
}

function decodeBase64ToText(base64: string): string {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes).slice(0, 40_000);
  } catch {
    return '';
  }
}

function isQuotaError(err: unknown): boolean {
  const s = String(err instanceof Error ? err.message : err).toLowerCase();
  return s.includes('429') || s.includes('quota') || s.includes('rate limit') || s.includes('resource_exhausted');
}

function createBrowserClient(timeoutMs = 30_000): { ai: GoogleGenAI; apiKey: string; model: StandaloneModel } {
  const apiKey = getEffectiveGeminiKey();
  if (!apiKey) {
    const err = new Error(
      'No Gemini API key configured. Open Settings → Gemini API Key to add your key for standalone mode.'
    ) as StandaloneGeminiError;
    err.code = 'STANDALONE_KEY_REQUIRED';
    err.endpoint = 'direct:@google/genai';
    throw err;
  }
  const model = getStandaloneModel();
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: timeoutMs },
  });
  return { ai, apiKey, model };
}

function buildChatInput(
  message: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
  attachment?: { mimeType: string; base64: string; name?: string }
) {
  const blocks: Array<Record<string, unknown>> = [];
  if (history.length > 0) {
    const transcript = history
      .slice(-12)
      .map((m) => `${m.role === 'user' ? 'User' : 'MOHIT'}: ${m.content.slice(0, 2000)}`)
      .join('\n\n');
    blocks.push({
      type: 'text',
      text: `Conversation history:\n${transcript}\n\nLatest user message:\n${message}`,
    });
  } else {
    blocks.push({ type: 'text', text: message });
  }

  if (attachment?.base64 && attachment?.mimeType) {
    if (attachment.mimeType === 'application/pdf') {
      blocks.push({ type: 'document', mime_type: 'application/pdf', data: attachment.base64 });
    } else if (attachment.mimeType.startsWith('image/')) {
      blocks.push({ type: 'image', mime_type: attachment.mimeType, data: attachment.base64 });
    } else if (attachment.mimeType.startsWith('text/')) {
      blocks.push({
        type: 'text',
        text: `Attached file (${attachment.name || 'document'}):\n${decodeBase64ToText(attachment.base64)}`,
      });
    }
  }

  return blocks.length === 1 && blocks[0].type === 'text'
    ? String(blocks[0].text)
    : blocks;
}

export async function standaloneStreamChat(
  payload: {
    message: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    tone?: string;
    language?: string;
    customInstructions?: string;
    memories?: string[];
    useSearch?: boolean;
    isVoice?: boolean;
    attachment?: { mimeType: string; base64: string; name?: string };
  },
  callbacks: { onDelta: (chunk: string) => void; onNotice?: () => void },
  signal?: AbortSignal
): Promise<{ text: string; sources: SearchSource[]; model: string; searchUnavailableNotice: boolean }> {
  const { ai, apiKey, model } = createBrowserClient(payload.attachment ? 45_000 : 30_000);
  const extraDirective = payload.isVoice
    ? 'Voice Mode: Respond naturally like a live voice assistant (warm, clear, concise 2-4 sentences for normal chat, no markdown tables). Automatically detect and mirror the user\'s exact language (Bengali in Bengali script, Banglish in natural Banglish, Hindi in Hindi script, English in English), and switch immediately if asked (e.g., "বাংলায় কথা বলো"). When asked to write code or a program, ALWAYS include the complete runnable fenced code block followed by a short, natural spoken explanation.'
    : undefined;
  const systemInstruction = buildStandaloneSystemInstruction({
    tone: payload.tone,
    language: payload.language,
    customInstructions: payload.customInstructions,
    memories: payload.memories,
    extraDirective,
  });
  const finalInput = buildChatInput(payload.message, payload.history, payload.attachment);
  const genCfg = getFastConfig(model);

  const runStream = async (withSearch: boolean) => {
    const stream = await ai.interactions.create(
      {
        model,
        input: finalInput as Parameters<typeof ai.interactions.create>[0]['input'],
        system_instruction: systemInstruction,
        store: false,
        stream: true,
        ...(genCfg ? { generation_config: genCfg } : {}),
        ...(withSearch ? { tools: [{ type: 'google_search' as const }] } : {}),
      },
      { maxRetries: withSearch ? 0 : 1, signal }
    );
    let fullText = '';
    let completed: unknown = null;
    for await (const event of stream) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const ev = event as {
        event_type?: string;
        delta?: { type?: string; text?: string };
        interaction?: unknown;
        error?: { message?: string; code?: number; status?: string };
      };
      if (ev.event_type === 'error' || ev.event_type === 'interaction.failed') {
        const err = new Error(ev.error?.message || `Gemini stream failed (${ev.event_type}).`) as StandaloneGeminiError;
        if (typeof ev.error?.code === 'number') err.status = ev.error.code;
        if (typeof ev.error?.status === 'string') err.code = ev.error.status;
        throw err;
      }
      if (ev.event_type === 'step.delta' && ev.delta?.type === 'text' && ev.delta.text) {
        fullText += ev.delta.text;
        callbacks.onDelta(ev.delta.text);
      } else if (ev.event_type === 'interaction.completed' && ev.interaction) {
        completed = ev.interaction;
      }
    }
    if (!fullText && completed) {
      const recovered = extractText(completed);
      if (recovered.trim()) {
        fullText = recovered;
        callbacks.onDelta(recovered);
      }
    }
    return { fullText, completed };
  };

  try {
    let searchUnavailableNotice = false;
    let res: { fullText: string; completed: unknown };
    try {
      res = await runStream(Boolean(payload.useSearch));
    } catch (err) {
      if (payload.useSearch && !signal?.aborted && isQuotaError(err)) {
        searchUnavailableNotice = true;
        callbacks.onNotice?.();
        res = await runStream(false);
      } else {
        throw err;
      }
    }
    if (!res.fullText.trim()) {
      const err = new Error(`Model "${model}" returned an empty stream response.`) as StandaloneGeminiError;
      err.status = 502;
      err.code = 'EMPTY_MODEL_RESPONSE';
      err.model = model;
      throw err;
    }
    const sources = payload.useSearch && !searchUnavailableNotice && res.completed ? extractCitations(res.completed) : [];
    return { text: res.fullText, sources, model, searchUnavailableNotice };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if ((err as { name?: string })?.name === 'AbortError') {
      throw new DOMException('Aborted', 'AbortError');
    }
    throw formatStandaloneError(err, model, apiKey);
  }
}

export async function standaloneSendChat(payload: {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  tone?: string;
  language?: string;
  customInstructions?: string;
  memories?: string[];
  useSearch?: boolean;
  isVoice?: boolean;
  attachment?: { mimeType: string; base64: string; name?: string };
}): Promise<{ text: string; sources: SearchSource[]; model: string; searchUnavailableNotice?: boolean }> {
  const { ai, apiKey, model } = createBrowserClient(payload.attachment ? 45_000 : 30_000);
  try {
    const systemInstruction = buildStandaloneSystemInstruction({
      tone: payload.tone,
      language: payload.language,
      customInstructions: payload.customInstructions,
      memories: payload.memories,
    });
    const finalInput = buildChatInput(payload.message, payload.history, payload.attachment);
    const genCfg = getFastConfig(model);
    const interaction = await ai.interactions.create({
      model,
      input: finalInput as Parameters<typeof ai.interactions.create>[0]['input'],
      system_instruction: systemInstruction,
      store: false,
      stream: false,
      ...(genCfg ? { generation_config: genCfg } : {}),
      ...(payload.useSearch ? { tools: [{ type: 'google_search' as const }] } : {}),
    });
    const text = extractText(interaction).trim();
    if (!text) {
      throw new Error(`Model "${model}" returned an empty response.`);
    }
    return {
      text,
      sources: payload.useSearch ? extractCitations(interaction) : [],
      model,
      searchUnavailableNotice: false,
    };
  } catch (err) {
    throw formatStandaloneError(err, model, apiKey);
  }
}

export async function standaloneStreamCode(
  payload: { language: string; task: string; prompt: string; existingCode?: string },
  onDelta: (chunk: string) => void,
  signal?: AbortSignal
): Promise<{ text: string; model: string }> {
  const { ai, apiKey, model } = createBrowserClient(35_000);
  const sys = `${MOHIT_CREATOR_IDENTITY}\n\nYou are MOHIT Code Architect. Write clean, complete, production-ready ${payload.language} code for task "${payload.task}". Include exact fenced code blocks and brief concise explanations.`;
  const input = payload.existingCode
    ? `Task: ${payload.task} (${payload.language})\nRequest: ${payload.prompt}\n\nExisting code:\n\`\`\`\n${payload.existingCode}\n\`\`\``
    : `Task: ${payload.task} (${payload.language})\nRequest: ${payload.prompt}`;
  try {
    const stream = await ai.interactions.create(
      { model, input, system_instruction: sys, store: false, stream: true },
      { maxRetries: 1, signal }
    );
    let fullText = '';
    for await (const event of stream) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const ev = event as { event_type?: string; delta?: { type?: string; text?: string } };
      if (ev.event_type === 'step.delta' && ev.delta?.type === 'text' && ev.delta.text) {
        fullText += ev.delta.text;
        onDelta(ev.delta.text);
      }
    }
    if (!fullText.trim()) throw new Error(`Model "${model}" returned no code output.`);
    return { text: fullText, model };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw formatStandaloneError(err, model, apiKey);
  }
}

export async function standaloneSendSearch(payload: {
  query: string;
  category: string;
}): Promise<{ text: string; sources: SearchSource[]; model: string; liveSearchAvailable?: boolean }> {
  const { ai, apiKey, model } = createBrowserClient(35_000);
  const sys = `${MOHIT_CREATOR_IDENTITY}\n\nProvide an accurate, structured answer for category "${payload.category}". Do not fabricate URLs.`;
  try {
    let interaction;
    let liveSearchAvailable = true;
    try {
      interaction = await ai.interactions.create({
        model,
        input: payload.query,
        system_instruction: sys,
        tools: [{ type: 'google_search' as const }],
        store: false,
      });
    } catch (err) {
      if (isQuotaError(err)) {
        liveSearchAvailable = false;
        interaction = await ai.interactions.create({
          model,
          input: payload.query,
          system_instruction: sys,
          store: false,
        });
      } else {
        throw err;
      }
    }
    const text = extractText(interaction).trim();
    if (!text) throw new Error(`Model "${model}" returned an empty search answer.`);
    return {
      text,
      sources: liveSearchAvailable ? extractCitations(interaction) : [],
      model,
      liveSearchAvailable,
    };
  } catch (err) {
    throw formatStandaloneError(err, model, apiKey);
  }
}

export async function standaloneSendVision(payload: {
  prompt: string;
  imageBase64: string;
  mimeType: string;
}): Promise<{ text: string; model: string }> {
  const { ai, apiKey, model } = createBrowserClient(40_000);
  try {
    const interaction = await ai.interactions.create({
      model,
      input: [
        { type: 'image', mime_type: payload.mimeType, data: payload.imageBase64 },
        { type: 'text', text: payload.prompt },
      ],
      system_instruction: MOHIT_CREATOR_IDENTITY,
      store: false,
    });
    const text = extractText(interaction).trim();
    if (!text) throw new Error(`Model "${model}" returned an empty vision response.`);
    return { text, model };
  } catch (err) {
    throw formatStandaloneError(err, model, apiKey);
  }
}

export async function standaloneSendDocument(payload: {
  fileName: string;
  mimeType: string;
  base64: string;
  action: 'summarize' | 'keypoints' | 'qa' | 'quiz' | 'actions';
  question?: string;
}): Promise<{ text: string; model: string }> {
  const { ai, apiKey, model } = createBrowserClient(45_000);
  const taskPrompts: Record<typeof payload.action, string> = {
    summarize: 'Provide a clear, structured summary of this document.',
    keypoints: 'Extract the most important key points as concise bullets.',
    qa: payload.question?.trim() || 'Answer key questions about this document.',
    quiz: 'Create a 5-question comprehension quiz with answers based on this document.',
    actions: 'List concrete action items, deadlines, and next steps from this document.',
  };
  const blocks: Array<Record<string, unknown>> =
    payload.mimeType === 'application/pdf'
      ? [
          { type: 'document', mime_type: 'application/pdf', data: payload.base64 },
          { type: 'text', text: `${taskPrompts[payload.action]} (File: ${payload.fileName})` },
        ]
      : [
          {
            type: 'text',
            text: `${taskPrompts[payload.action]}\n\nFile (${payload.fileName}):\n${decodeBase64ToText(payload.base64)}`,
          },
        ];
  try {
    const interaction = await ai.interactions.create({
      model,
      input: blocks as Parameters<typeof ai.interactions.create>[0]['input'],
      system_instruction: MOHIT_CREATOR_IDENTITY,
      store: false,
    });
    const text = extractText(interaction).trim();
    if (!text) throw new Error(`Model "${model}" returned an empty document analysis.`);
    return { text, model };
  } catch (err) {
    throw formatStandaloneError(err, model, apiKey);
  }
}

export async function standaloneSendTools(payload: {
  tool: 'translate' | 'email' | 'document' | 'study' | 'tasks';
  input: string;
  targetLanguage?: string;
  tone?: string;
}): Promise<{ text: string; model: string }> {
  const { ai, apiKey, model } = createBrowserClient(32_000);
  const promptMap: Record<typeof payload.tool, string> = {
    translate: `Translate accurately into ${payload.targetLanguage || 'English'} (tone: ${payload.tone || 'natural'}):\n\n${payload.input}`,
    email: `Write a polished email (tone: ${payload.tone || 'professional'}):\n\n${payload.input}`,
    document: `Draft a structured, clean document based on:\n\n${payload.input}`,
    study: `Explain this topic clearly for studying with key takeaways and examples:\n\n${payload.input}`,
    tasks: `Break this goal into clear, prioritized actionable tasks:\n\n${payload.input}`,
  };
  try {
    const interaction = await ai.interactions.create({
      model,
      input: promptMap[payload.tool],
      system_instruction: MOHIT_CREATOR_IDENTITY,
      store: false,
    });
    const text = extractText(interaction).trim();
    if (!text) throw new Error(`Model "${model}" returned an empty tool output.`);
    return { text, model };
  } catch (err) {
    throw formatStandaloneError(err, model, apiKey);
  }
}
