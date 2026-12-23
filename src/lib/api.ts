import type {
  PublicAppConfig,
  SearchSource,
  AdminDashboardData,
  AdminUserRecord,
  AdminLogEntry,
  AdminAuditEntry,
  AppBuilderPlatform,
  AppProject,
  AppProjectFile,
  AppValidationIssue,
  AppBuilderEnvInfo,
  AppBuildStage,
  AppBuildLogEntry,
  GitHubBuildType,
  GitHubPublicConfig,
  GitHubTestResult,
  GitHubPushResult,
  GitHubWorkflowRun,
  GitHubRunLogs,
  GitHubRelease,
} from '../types';
import {
  hasStandaloneGeminiKey,
  isKnownStaticHost,
  getStandaloneModel,
  standaloneStreamChat,
  standaloneSendChat,
  standaloneStreamCode,
  standaloneSendSearch,
  standaloneSendVision,
  standaloneSendDocument,
  standaloneSendTools,
} from './standaloneGemini';

export interface ApiError extends Error {
  status?: number;
  code?: string;
  model?: string;
  endpoint?: string;
  apiBaseUrl?: string;
}

// Configurable backend base URL for standalone hosting or Capacitor/WebView APK builds.
// Leave VITE_API_BASE_URL unset only when frontend and backend share the exact same origin.
const RAW_API_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim();

function parseApiBase(raw: string): { url: string; warning: string | null } {
  if (!raw) return { url: '', warning: null };
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        url: '',
        warning: `Invalid VITE_API_BASE_URL protocol "${parsed.protocol}" in "${raw}". Expected http:// or https://.`,
      };
    }
    return { url: parsed.toString().replace(/\/+$/, ''), warning: null };
  } catch {
    return {
      url: '',
      warning: `Invalid VITE_API_BASE_URL "${raw}". Expected a full URL like https://your-backend.example.com.`,
    };
  }
}

const parsedApiBase = parseApiBase(RAW_API_BASE);
export const API_BASE_URL = parsedApiBase.url;
export const API_BASE_URL_WARNING = parsedApiBase.warning;

if (API_BASE_URL_WARNING && typeof console !== 'undefined') {
  console.error('[MOHIT API Config]', API_BASE_URL_WARNING);
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}

export function createApiError(
  message: string,
  details: { status?: number; code?: string; model?: string; endpoint?: string } = {}
): ApiError {
  const err = new Error(message) as ApiError;
  if (details.status !== undefined) err.status = details.status;
  if (details.code) err.code = details.code;
  if (details.model) err.model = details.model;
  if (details.endpoint) err.endpoint = details.endpoint;
  err.apiBaseUrl = API_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : '(same-origin)');
  return err;
}

export function formatApiError(err: unknown, fallback = 'Request failed.'): string {
  const apiErr = (err && typeof err === 'object' ? err : {}) as Partial<ApiError>;
  const rawMsg =
    err instanceof Error && err.message.trim()
      ? err.message.trim()
      : fallback;
  const tags: string[] = [];
  if (typeof apiErr.status === 'number' && !new RegExp(`\\b${apiErr.status}\\b`).test(rawMsg)) {
    tags.push(`HTTP ${apiErr.status}`);
  }
  if (apiErr.code && !rawMsg.includes(apiErr.code)) {
    tags.push(apiErr.code);
  }
  if (apiErr.model && !rawMsg.includes(apiErr.model)) {
    tags.push(`model: ${apiErr.model}`);
  }
  const prefix = tags.length > 0 ? `[${tags.join(' | ')}] ` : '';
  const configNote =
    API_BASE_URL_WARNING && !rawMsg.includes('VITE_API_BASE_URL')
      ? ` (${API_BASE_URL_WARNING})`
      : '';
  return `${prefix}${rawMsg}${configNote}`;
}

function formatNetworkError(url: string): string {
  const target = API_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : 'backend');
  const warnNote = API_BASE_URL_WARNING ? ` ${API_BASE_URL_WARNING}` : '';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'You appear to be offline. Check your internet connection and try again.';
  }
  if (url.includes('/api/')) {
    return `Network/CORS error (Failed to fetch) calling ${url} (API_BASE_URL: ${target}). Check that the backend is running, HTTPS matches, and CORS_ORIGINS includes this app origin.${warnNote}`;
  }
  return `Network/CORS error (Failed to fetch) calling ${url}. Check your internet connection, HTTPS certificate, or CORS settings.${warnNote}`;
}

function formatStatusError(status: number, serverMessage?: string, endpoint?: string): string {
  const target = API_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : 'backend');
  const where = endpoint ? ` at ${endpoint}` : '';
  if (serverMessage && serverMessage.trim()) return serverMessage.trim();
  if (status === 401) {
    return `Authentication required (HTTP 401)${where}. Please sign in again or check your backend credentials.`;
  }
  if (status === 403) {
    return `Access denied (HTTP 403)${where}. Your API key, account, feature toggle, or CORS origin may be restricted.`;
  }
  if (status === 404) {
    return `Endpoint or model not found (HTTP 404)${where}. Verify VITE_API_BASE_URL (${target}) points to the running MOHIT backend and the configured model exists.`;
  }
  if (status === 429) {
    return `Rate limit or quota exceeded (HTTP 429)${where}. Please wait briefly or check API billing/quota.`;
  }
  return `Request failed (HTTP ${status})${where}.`;
}

async function readErrorPayload(res: Response): Promise<{ error?: string; code?: string; model?: string; status?: number }> {
  const contentType = res.headers.get('content-type') || '';
  const rawText = await res.text().catch(() => '');
  if (!rawText) return {};
  if (contentType.includes('application/json') || rawText.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawText) as { error?: unknown; code?: unknown; model?: unknown; status?: unknown };
      return {
        error: typeof parsed.error === 'string' ? parsed.error : undefined,
        code: typeof parsed.code === 'string' ? parsed.code : undefined,
        model: typeof parsed.model === 'string' ? parsed.model : undefined,
        status: typeof parsed.status === 'number' ? parsed.status : undefined,
      };
    } catch {
      // Fall through to plain text snippet
    }
  }
  const snippet = rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return {
    error: snippet
      ? `HTTP ${res.status} (${contentType || 'non-JSON response'}): ${snippet}`
      : undefined,
  };
}

async function apiFetch(
  input: string,
  init: RequestInit = {},
  timeoutMs = 32_000
): Promise<Response> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw createApiError('You appear to be offline. Please check your internet connection and try again.', {
      code: 'OFFLINE',
      endpoint: input,
    });
  }

  const url = resolveApiUrl(input);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw createApiError(`The request timed out after ${Math.round(timeoutMs / 1000)}s.`, {
        status: 504,
        code: 'CLIENT_TIMEOUT',
        endpoint: url,
      });
    }
    if (err instanceof TypeError) {
      throw createApiError(formatNetworkError(url), {
        code: 'NETWORK_OR_CORS',
        endpoint: url,
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await readErrorPayload(res);
    throw createApiError(formatStatusError(res.status, data.error, res.url || undefined), {
      status: res.status,
      code: data.code || `HTTP_${res.status}`,
      model: data.model,
      endpoint: res.url || undefined,
    });
  }
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();
  if (!text.trim()) {
    throw createApiError(`Backend returned an empty HTTP ${res.status} body.`, {
      status: res.status,
      code: 'EMPTY_RESPONSE',
      endpoint: res.url || undefined,
    });
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw createApiError(
      `Expected JSON from backend (${res.url || 'endpoint'}) but received ${contentType || 'unknown content'}: ${text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)}`,
      {
        status: res.status,
        code: 'INVALID_JSON_RESPONSE',
        endpoint: res.url || undefined,
      }
    );
  }
}

let sameOriginBackendProbe: Promise<boolean> | null = null;

export function resetBackendProbeCache(): void {
  sameOriginBackendProbe = null;
}

async function probeSameOriginBackend(): Promise<boolean> {
  if (isKnownStaticHost()) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (!sameOriginBackendProbe) {
    sameOriginBackendProbe = (async () => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4_000);
        try {
          const res = await fetch('/api/health', {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          });
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (!res.ok || !ct.includes('application/json')) return false;
          const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
          return Boolean(data && data.ok === true);
        } finally {
          clearTimeout(timer);
        }
      } catch {
        return false;
      }
    })();
  }
  return sameOriginBackendProbe;
}

async function resolveTransport(): Promise<'standalone' | 'backend' | 'missing-config'> {
  if (hasStandaloneGeminiKey()) return 'standalone';
  if (API_BASE_URL) return 'backend';
  if (isKnownStaticHost()) return 'missing-config';
  const hasBackend = await probeSameOriginBackend();
  return hasBackend ? 'backend' : 'missing-config';
}

function throwStandaloneKeyRequired(): never {
  throw createApiError(
    'No Gemini API Key or backend URL is configured. Open Settings → Gemini API Key to add your key and use MOHIT 100% standalone (or set VITE_API_BASE_URL for a hosted server).',
    {
      code: 'STANDALONE_KEY_REQUIRED',
      endpoint: 'direct:@google/genai',
    }
  );
}

function buildStandaloneHealth(): PublicAppConfig & { geminiConfigured: boolean; status: string } {
  return {
    status: 'operational',
    appVersion: '2.0.0',
    systemAnnouncement: '',
    applicationEnabled: true,
    maintenanceMode: false,
    newUserRegistration: true,
    defaultModel: getStandaloneModel(),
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
    geminiConfigured: hasStandaloneGeminiKey(),
  };
}

export async function fetchHealth(): Promise<PublicAppConfig & { geminiConfigured: boolean; status: string }> {
  const transport = await resolveTransport();
  if (transport === 'standalone' || transport === 'missing-config') {
    return buildStandaloneHealth();
  }
  const res = await apiFetch('/api/health', {}, 10_000);
  return parseJsonOrThrow(res);
}

export async function syncUserMetadata(payload: {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  conversationIncrement?: number;
}) {
  const res = await apiFetch(
    '/api/usage/register-user',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    15_000
  );
  return parseJsonOrThrow<{ ok: boolean; status: string; dailyQuota: number }>(res);
}

async function streamSse(
  url: string,
  payload: unknown,
  onEvent: (ev: Record<string, unknown>) => void,
  externalSignal?: AbortSignal,
  idleTimeoutMs = 25_000
): Promise<{ eventsReceived: number; contentType: string }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw createApiError('You appear to be offline. Please check your internet connection and try again.', {
      code: 'OFFLINE',
      endpoint: url,
    });
  }

  const controller = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, idleTimeoutMs);
  };

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  resetIdle();

  const resolvedUrl = resolveApiUrl(url);
  let eventsReceived = 0;

  const dispatchBlock = (rawBlock: string) => {
    const trimmed = rawBlock.trim();
    if (!trimmed) return;
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.replace(/^data:\s?/, ''));
    if (dataLines.length === 0) return;
    const jsonText = dataLines.join('\n').trim();
    if (!jsonText || jsonText === '[DONE]') return;
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      eventsReceived += 1;
      onEvent(parsed);
    } catch (parseErr) {
      console.error('[MOHIT SSE] Failed to parse event chunk:', { url: resolvedUrl, jsonText: jsonText.slice(0, 200), parseErr });
    }
  };

  try {
    const res = await fetch(resolvedUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      const data = await readErrorPayload(res);
      throw createApiError(formatStatusError(res.status, data.error, resolvedUrl), {
        status: res.status,
        code: data.code || `HTTP_${res.status}`,
        model: data.model,
        endpoint: resolvedUrl,
      });
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('text/event-stream')) {
      const bodyText = await res.text().catch(() => '');
      const snippet = bodyText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
      const isHtml = contentType.toLowerCase().includes('text/html') || /^\s*<!doctype html/i.test(bodyText);
      const baseHint = API_BASE_URL
        ? `Verify VITE_API_BASE_URL (${API_BASE_URL}) points to your running MOHIT Express server (not a static SPA host).`
        : 'VITE_API_BASE_URL is unset, so the app called its own origin and hit the SPA HTML fallback. Set VITE_API_BASE_URL in GitHub Variables/Secrets (or .env) before building.';
      throw createApiError(
        `Expected text/event-stream from ${resolvedUrl} but received "${contentType || 'unknown'}". ${isHtml ? baseHint : `Verify the backend returns Content-Type: text/event-stream.`}${snippet && !isHtml ? ` Body: ${snippet}` : ''}`,
        {
          status: res.status,
          code: 'INVALID_STREAM_CONTENT_TYPE',
          endpoint: resolvedUrl,
        }
      );
    }

    if (!res.body) {
      throw createApiError(`Streaming response body is empty from ${resolvedUrl}.`, {
        status: res.status,
        code: 'EMPTY_STREAM_BODY',
        endpoint: resolvedUrl,
      });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      resetIdle();
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        dispatchBlock(part);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const part of buffer.split(/\r?\n\r?\n/)) {
        dispatchBlock(part);
      }
    }

    return { eventsReceived, contentType };
  } catch (err) {
    if (timedOut) {
      throw createApiError(
        `The AI stream timed out after ${Math.round(idleTimeoutMs / 1000)}s waiting for ${resolvedUrl}.`,
        {
          status: 504,
          code: 'STREAM_TIMEOUT',
          endpoint: resolvedUrl,
        }
      );
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof TypeError) {
      throw createApiError(formatNetworkError(resolvedUrl), {
        code: 'NETWORK_OR_CORS',
        endpoint: resolvedUrl,
      });
    }
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

export async function sendChatApi(payload: {
  userId?: string;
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
  const transport = await resolveTransport();
  if (transport === 'standalone') {
    return standaloneSendChat(payload);
  }
  if (transport === 'missing-config') {
    throwStandaloneKeyRequired();
  }
  const res = await apiFetch(
    '/api/chat',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    payload.attachment ? 40_000 : 32_000
  );
  return parseJsonOrThrow(res);
}

export async function streamChatApi(
  payload: {
    userId?: string;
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
  callbacks: {
    onDelta: (chunk: string) => void;
    onNotice?: () => void;
  },
  signal?: AbortSignal
): Promise<{ text: string; sources: SearchSource[]; model: string; searchUnavailableNotice: boolean }> {
  const transport = await resolveTransport();
  if (transport === 'standalone') {
    return standaloneStreamChat(payload, callbacks, signal);
  }
  if (transport === 'missing-config') {
    throwStandaloneKeyRequired();
  }

  const endpoint = resolveApiUrl('/api/chat/stream');
  let fullText = '';
  let sources: SearchSource[] = [];
  let model = '';
  let searchUnavailableNotice = false;
  let streamError: { message: string; status?: number; code?: string; model?: string } | null = null;
  let streamStats = { eventsReceived: 0, contentType: '' };

  try {
    streamStats = await streamSse(
      '/api/chat/stream',
      payload,
      (ev) => {
        const type = ev.type;
        if (type === 'delta' && typeof ev.text === 'string') {
          fullText += ev.text;
          callbacks.onDelta(ev.text);
        } else if (type === 'meta' && typeof ev.model === 'string') {
          model = ev.model;
        } else if (type === 'notice' && ev.searchUnavailableNotice) {
          searchUnavailableNotice = true;
          callbacks.onNotice?.();
        } else if (type === 'done') {
          if (typeof ev.model === 'string') model = ev.model;
          if (Array.isArray(ev.sources)) sources = ev.sources as SearchSource[];
          if (ev.searchUnavailableNotice) searchUnavailableNotice = true;
        } else if (type === 'error') {
          streamError = {
            message:
              typeof ev.error === 'string' && ev.error.trim()
                ? ev.error
                : 'Streaming AI request returned an error.',
            status: typeof ev.status === 'number' ? ev.status : undefined,
            code: typeof ev.code === 'string' ? ev.code : 'STREAM_ERROR',
            model: typeof ev.model === 'string' ? ev.model : model || undefined,
          };
        }
      },
      signal,
      payload.attachment ? 35_000 : 25_000
    );
  } catch (err) {
    const apiErr = err as Partial<ApiError>;
    // Only fall back to non-streaming /api/chat when the /api/chat/stream route itself is missing (404 NOT_FOUND),
    // never mask a missing Gemini model (MODEL_NOT_FOUND) or auth/quota error.
    if (apiErr?.status === 404 && apiErr?.code !== 'MODEL_NOT_FOUND') {
      console.warn('[streamChatApi] /api/chat/stream returned 404 route missing; trying /api/chat fallback:', apiErr);
      const fallback = await sendChatApi(payload);
      if (fallback.searchUnavailableNotice) callbacks.onNotice?.();
      if (fallback.text) callbacks.onDelta(fallback.text);
      return {
        text: fallback.text,
        sources: fallback.sources || [],
        model: fallback.model || model || 'unknown',
        searchUnavailableNotice: Boolean(fallback.searchUnavailableNotice),
      };
    }
    throw err;
  }

  if (streamError) {
    const se = streamError as { message: string; status?: number; code?: string; model?: string };
    throw createApiError(se.message, {
      status: se.status,
      code: se.code,
      model: se.model || model || undefined,
      endpoint,
    });
  }
  if (!fullText.trim()) {
    throw createApiError(
      `No text returned from ${endpoint} (model: ${model || 'unknown'}, events received: ${streamStats.eventsReceived}, content-type: ${streamStats.contentType || 'unknown'}). Check server logs and configured defaultModel.`,
      {
        status: 502,
        code: 'EMPTY_STREAM_RESPONSE',
        model: model || undefined,
        endpoint,
      }
    );
  }
  return { text: fullText, sources, model: model || 'gemini-3.5-flash-lite', searchUnavailableNotice };
}

export async function sendCodeApi(payload: {
  userId?: string;
  language: string;
  task: string;
  prompt: string;
  existingCode?: string;
}): Promise<{ text: string; language: string; task: string; model: string }> {
  const transport = await resolveTransport();
  if (transport === 'standalone') {
    const res = await standaloneStreamCode(payload, () => {});
    return { text: res.text, language: payload.language, task: payload.task, model: res.model };
  }
  if (transport === 'missing-config') {
    throwStandaloneKeyRequired();
  }
  const res = await apiFetch(
    '/api/code',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    35_000
  );
  return parseJsonOrThrow(res);
}

export async function streamCodeApi(
  payload: {
    userId?: string;
    language: string;
    task: string;
    prompt: string;
    existingCode?: string;
  },
  onDelta: (chunk: string) => void,
  signal?: AbortSignal
): Promise<{ text: string; model: string }> {
  const transport = await resolveTransport();
  if (transport === 'standalone') {
    return standaloneStreamCode(payload, onDelta, signal);
  }
  if (transport === 'missing-config') {
    throwStandaloneKeyRequired();
  }

  let fullText = '';
  let model = 'gemini-3.5-flash-lite';
  let streamError: string | null = null;

  try {
    await streamSse(
      '/api/code/stream',
      payload,
      (ev) => {
        if (ev.type === 'delta' && typeof ev.text === 'string') {
          fullText += ev.text;
          onDelta(ev.text);
        } else if (ev.type === 'meta' && typeof ev.model === 'string') {
          model = ev.model;
        } else if (ev.type === 'done' && typeof ev.model === 'string') {
          model = ev.model;
        } else if (ev.type === 'error' && typeof ev.error === 'string') {
          streamError = ev.error;
        }
      },
      signal,
      28_000
    );
  } catch (err) {
    if ((err as { status?: number })?.status === 404 && (err as { code?: string })?.code !== 'MODEL_NOT_FOUND') {
      const fallback = await sendCodeApi(payload);
      if (fallback.text) onDelta(fallback.text);
      return { text: fallback.text, model: fallback.model || model };
    }
    throw err;
  }

  if (streamError) throw new Error(streamError);
  if (!fullText) throw new Error('No code output returned. Please try again.');
  return { text: fullText, model };
}

export async function sendSearchApi(payload: {
  userId?: string;
  query: string;
  category: string;
}): Promise<{ text: string; sources: SearchSource[]; model: string; liveSearchAvailable?: boolean }> {
  const transport = await resolveTransport();
  if (transport === 'standalone') {
    return standaloneSendSearch(payload);
  }
  if (transport === 'missing-config') {
    throwStandaloneKeyRequired();
  }
  const res = await apiFetch(
    '/api/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    35_000
  );
  return parseJsonOrThrow(res);
}

export async function sendVisionApi(payload: {
  userId?: string;
  prompt: string;
  imageBase64: string;
  mimeType: string;
}): Promise<{ text: string; model: string }> {
  const transport = await resolveTransport();
  if (transport === 'standalone') {
    return standaloneSendVision(payload);
  }
  if (transport === 'missing-config') {
    throwStandaloneKeyRequired();
  }
  const res = await apiFetch(
    '/api/vision',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    40_000
  );
  return parseJsonOrThrow(res);
}

export async function sendGenerateImageApi(payload: {
  userId?: string;
  prompt: string;
  style?: string;
  aspectRatio?: string;
}): Promise<{ dataUrl: string; mimeType: string; model: string }> {
  const res = await apiFetch(
    '/api/image/generate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    45_000
  );
  return parseJsonOrThrow(res);
}

export async function sendEditImageApi(payload: {
  userId?: string;
  prompt: string;
  imageBase64: string;
  mimeType: string;
}): Promise<{ dataUrl: string; mimeType: string; model: string }> {
  const res = await apiFetch(
    '/api/image/edit',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    45_000
  );
  return parseJsonOrThrow(res);
}

export async function sendDocumentApi(payload: {
  userId?: string;
  fileName: string;
  mimeType: string;
  base64: string;
  action: 'summarize' | 'keypoints' | 'qa' | 'quiz' | 'actions';
  question?: string;
}): Promise<{ text: string; model: string }> {
  const transport = await resolveTransport();
  if (transport === 'standalone') {
    return standaloneSendDocument(payload);
  }
  if (transport === 'missing-config') {
    throwStandaloneKeyRequired();
  }
  const res = await apiFetch(
    '/api/document',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    40_000
  );
  return parseJsonOrThrow(res);
}

export async function sendToolsApi(payload: {
  userId?: string;
  tool: 'translate' | 'email' | 'document' | 'study' | 'tasks';
  input: string;
  targetLanguage?: string;
  tone?: string;
}): Promise<{ text: string; model: string }> {
  const transport = await resolveTransport();
  if (transport === 'standalone') {
    return standaloneSendTools(payload);
  }
  if (transport === 'missing-config') {
    throwStandaloneKeyRequired();
  }
  const res = await apiFetch(
    '/api/tools',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    32_000
  );
  return parseJsonOrThrow(res);
}

export async function streamTtsApi(
  payload: {
    userId?: string;
    text: string;
    voice?: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  },
  onAudioChunk: (base64Pcm: string, sampleRate: number) => void,
  signal?: AbortSignal
): Promise<{ sampleRate: number; chunks: number }> {
  const transport = await resolveTransport();
  if (transport !== 'backend') {
    throw createApiError('Neural TTS requires a hosted backend; falling back to device voice.', {
      code: 'TTS_BACKEND_UNAVAILABLE',
      endpoint: 'browser:speechSynthesis',
    });
  }
  let sampleRate = 24000;
  let chunks = 0;
  let streamError: string | null = null;
  let streamCode: string | undefined;

  await streamSse(
    '/api/tts/stream',
    payload,
    (ev) => {
      if (ev.type === 'audio' && typeof ev.data === 'string') {
        chunks++;
        if (typeof ev.sampleRate === 'number') sampleRate = ev.sampleRate;
        onAudioChunk(ev.data, sampleRate);
      } else if (ev.type === 'done') {
        if (typeof ev.sampleRate === 'number') sampleRate = ev.sampleRate;
      } else if (ev.type === 'error' && typeof ev.error === 'string') {
        streamError = ev.error;
        if (typeof ev.code === 'string') streamCode = ev.code;
      }
    },
    signal,
    18_000
  );

  if (streamError) {
    const err = new Error(streamError) as Error & { code?: string };
    err.code = streamCode;
    throw err;
  }
  if (chunks === 0) throw new Error('No audio chunks returned.');
  return { sampleRate, chunks };
}

export async function sendTtsApi(
  payload: {
    userId?: string;
    text: string;
    voice?: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  },
  signal?: AbortSignal
): Promise<{ audioBase64: string; mimeType: string }> {
  const transport = await resolveTransport();
  if (transport !== 'backend') {
    throw createApiError('Neural TTS requires a hosted backend; falling back to device voice.', {
      code: 'TTS_BACKEND_UNAVAILABLE',
      endpoint: 'browser:speechSynthesis',
    });
  }
  const res = await apiFetch(
    '/api/tts',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    },
    25_000
  );
  return parseJsonOrThrow(res);
}

export async function sendTranscribeApi(
  payload: {
    userId?: string;
    audioBase64: string;
    mimeType: string;
  },
  signal?: AbortSignal
): Promise<{ text: string }> {
  const res = await apiFetch(
    '/api/transcribe',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    },
    25_000
  );
  return parseJsonOrThrow(res);
}

// -------- Admin API (Bearer token kept strictly in React memory) --------
function adminHeaders(token: string | null): HeadersInit {
  return token
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    : { 'Content-Type': 'application/json' };
}

export async function adminStatusApi(token: string | null) {
  const res = await apiFetch('/api/admin/status', { headers: adminHeaders(token) }, 15_000);
  return parseJsonOrThrow<{
    configured: boolean;
    setupRequired: boolean;
    envOverride: boolean;
    authenticated: boolean;
    expiresAt: number | null;
    lockedSeconds: number;
  }>(res);
}

export async function adminBootstrapApi(password: string) {
  const res = await apiFetch(
    '/api/admin/bootstrap',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    },
    15_000
  );
  return parseJsonOrThrow<{ token: string; expiresAt: number }>(res);
}

export async function adminLoginApi(password: string) {
  const res = await apiFetch(
    '/api/admin/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    },
    15_000
  );
  return parseJsonOrThrow<{ token: string; expiresAt: number }>(res);
}

export async function adminLogoutApi(token: string) {
  await apiFetch('/api/admin/logout', { method: 'POST', headers: adminHeaders(token) }, 10_000).catch(
    () => {}
  );
}

export async function adminChangePasswordApi(
  token: string,
  currentPassword: string,
  newPassword: string
) {
  const res = await apiFetch(
    '/api/admin/change-password',
    {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify({ currentPassword, newPassword }),
    },
    15_000
  );
  return parseJsonOrThrow<{ ok: boolean }>(res);
}

export async function adminDashboardApi(token: string) {
  const res = await apiFetch('/api/admin/dashboard', { headers: adminHeaders(token) }, 15_000);
  return parseJsonOrThrow<AdminDashboardData>(res);
}

export async function adminUsersApi(token: string, search = '') {
  const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
  const res = await apiFetch(`/api/admin/users${q}`, { headers: adminHeaders(token) }, 15_000);
  return parseJsonOrThrow<{ users: AdminUserRecord[] }>(res);
}

export async function adminPatchUserApi(
  token: string,
  uid: string,
  patch: { status?: 'active' | 'suspended'; role?: 'user' | 'admin'; dailyQuota?: number }
) {
  const res = await apiFetch(
    `/api/admin/users/${encodeURIComponent(uid)}`,
    {
      method: 'PATCH',
      headers: adminHeaders(token),
      body: JSON.stringify(patch),
    },
    15_000
  );
  return parseJsonOrThrow<{ user: AdminUserRecord }>(res);
}

export async function adminPatchSettingsApi(
  token: string,
  patch: Record<string, unknown>
) {
  const res = await apiFetch(
    '/api/admin/settings',
    {
      method: 'PATCH',
      headers: adminHeaders(token),
      body: JSON.stringify(patch),
    },
    15_000
  );
  return parseJsonOrThrow<{ settings: AdminDashboardData['settings'] }>(res);
}

export async function adminLogsApi(token: string) {
  const res = await apiFetch('/api/admin/logs', { headers: adminHeaders(token) }, 15_000);
  return parseJsonOrThrow<{
    systemLogs: AdminLogEntry[];
    adminAuditLogs: AdminAuditEntry[];
  }>(res);
}

// -------- AI App Builder API --------
export async function fetchBuilderEnvApi(): Promise<AppBuilderEnvInfo> {
  const res = await apiFetch('/api/app-builder/env', {}, 12_000);
  return parseJsonOrThrow<AppBuilderEnvInfo>(res);
}

export async function listAppProjectsApi(userId?: string): Promise<{ projects: AppProject[] }> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const res = await apiFetch(`/api/app-builder/projects${q}`, {}, 15_000);
  return parseJsonOrThrow<{ projects: AppProject[] }>(res);
}

export async function deleteAppProjectApi(id: string, userId?: string): Promise<{ ok: boolean }> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const res = await apiFetch(
    `/api/app-builder/projects/${encodeURIComponent(id)}${q}`,
    { method: 'DELETE' },
    15_000
  );
  return parseJsonOrThrow<{ ok: boolean }>(res);
}

export async function validateAppProjectApi(
  platform: AppBuilderPlatform,
  files: AppProjectFile[]
): Promise<{ valid: boolean; errorCount: number; warningCount: number; issues: AppValidationIssue[] }> {
  const res = await apiFetch(
    '/api/app-builder/validate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform, files }),
    },
    20_000
  );
  return parseJsonOrThrow(res);
}

export async function generateAppProjectApi(payload: {
  userId?: string;
  prompt: string;
  platform: AppBuilderPlatform;
  appName?: string;
  packageName?: string;
  primaryColor?: string;
}): Promise<{ project: AppProject; apkCompilerAvailable: boolean; env?: AppBuilderEnvInfo }> {
  const res = await apiFetch(
    '/api/app-builder/generate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    115_000
  );
  return parseJsonOrThrow(res);
}

export async function buildAppStreamApi(
  payload: {
    userId?: string;
    prompt: string;
    platform: AppBuilderPlatform;
    appName?: string;
    packageName?: string;
    primaryColor?: string;
  },
  callbacks: {
    onStage?: (stage: AppBuildStage, message: string, percent: number) => void;
    onLog?: (entry: AppBuildLogEntry) => void;
  },
  signal?: AbortSignal
): Promise<{ project: AppProject; env: AppBuilderEnvInfo | null }> {
  let finalProject: AppProject | null = null;
  let finalEnv: AppBuilderEnvInfo | null = null;
  let streamError: string | null = null;

  try {
    await streamSse(
      '/api/app-builder/build-stream',
      payload,
      (ev) => {
        if (ev.type === 'stage' && typeof ev.stage === 'string') {
          callbacks.onStage?.(
            ev.stage as AppBuildStage,
            String(ev.message || ''),
            typeof ev.percent === 'number' ? ev.percent : 0
          );
        } else if (ev.type === 'log' && ev.entry && typeof ev.entry === 'object') {
          callbacks.onLog?.(ev.entry as AppBuildLogEntry);
        } else if (ev.type === 'result' && ev.project) {
          finalProject = ev.project as AppProject;
          finalEnv = (ev.env as AppBuilderEnvInfo) || null;
        } else if (ev.type === 'error' && typeof ev.error === 'string') {
          streamError = ev.error;
        }
      },
      signal,
      95_000
    );
  } catch (err) {
    if ((err as { status?: number })?.status === 404) {
      const fallback = await generateAppProjectApi(payload);
      return { project: fallback.project, env: fallback.env || null };
    }
    throw err;
  }

  if (streamError) throw new Error(streamError);
  if (!finalProject) throw new Error('Build stream ended without returning a project result.');
  return { project: finalProject, env: finalEnv };
}

export async function rebuildAppProjectApi(
  projectId: string,
  payload: { userId?: string; files?: AppProjectFile[] }
): Promise<{ project: AppProject; env: AppBuilderEnvInfo }> {
  const res = await apiFetch(
    `/api/app-builder/projects/${encodeURIComponent(projectId)}/rebuild`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    115_000
  );
  return parseJsonOrThrow(res);
}

export async function downloadProjectZipApi(
  projectId: string,
  projectName: string,
  userId?: string
): Promise<{ blob: Blob; filename: string }> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const res = await apiFetch(`/api/app-builder/projects/${encodeURIComponent(projectId)}/zip${q}`, {}, 30_000);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `ZIP download failed (${res.status})`);
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="([^"]+)"/i);
  const safeBase = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  return { blob: await res.blob(), filename: match?.[1] || `${safeBase}-source.zip` };
}

export async function downloadProjectApkApi(
  projectId: string,
  projectName: string,
  userId?: string
): Promise<{ blob: Blob; filename: string }> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const res = await apiFetch(`/api/app-builder/projects/${encodeURIComponent(projectId)}/apk${q}`, {}, 45_000);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `APK download unavailable (${res.status})`);
  }
  const safeBase = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  return { blob: await res.blob(), filename: `${safeBase}-debug.apk` };
}

export async function downloadProjectLogApi(
  projectId: string,
  projectName: string,
  userId?: string
): Promise<{ blob: Blob; filename: string }> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const res = await apiFetch(`/api/app-builder/projects/${encodeURIComponent(projectId)}/log${q}`, {}, 15_000);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `Log download failed (${res.status})`);
  }
  const safeBase = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  return { blob: await res.blob(), filename: `${safeBase}-build.log` };
}

export async function downloadStandaloneHtmlApi(
  projectId: string,
  projectName: string,
  userId?: string
): Promise<{ blob: Blob; filename: string }> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const res = await apiFetch(`/api/app-builder/projects/${encodeURIComponent(projectId)}/standalone${q}`, {}, 20_000);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `Standalone download failed (${res.status})`);
  }
  const safeBase = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  return { blob: await res.blob(), filename: `${safeBase}-app.html` };
}

export async function triggerRemoteApkBuildApi(
  projectId: string,
  userId?: string
): Promise<{ project: AppProject; apkAvailable: boolean }> {
  const res = await apiFetch(
    `/api/app-builder/projects/${encodeURIComponent(projectId)}/build-apk`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
    },
    180_000
  );
  return parseJsonOrThrow(res);
}

export async function editAppProjectApi(payload: {
  userId?: string;
  projectId?: string;
  instruction: string;
  project: Pick<
    AppProject,
    'name' | 'packageName' | 'description' | 'platform' | 'primaryColor' | 'previewHtml' | 'dependencies' | 'files'
  >;
}): Promise<{ project: AppProject }> {
  const res = await apiFetch(
    '/api/app-builder/edit',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    105_000
  );
  return parseJsonOrThrow(res);
}

export async function fixAppProjectApi(payload: {
  userId?: string;
  projectId?: string;
  platform: AppBuilderPlatform;
  name: string;
  packageName: string;
  description: string;
  primaryColor: string;
  previewHtml: string;
  dependencies: string[];
  files: AppProjectFile[];
  issues: AppValidationIssue[];
}): Promise<{ project: AppProject }> {
  const res = await apiFetch(
    '/api/app-builder/fix',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    105_000
  );
  return parseJsonOrThrow(res);
}

export async function exportAppZipApi(payload: {
  userId?: string;
  name: string;
  packageName: string;
  platform: AppBuilderPlatform;
  description?: string;
  primaryColor?: string;
  iconSvg?: string;
  dependencies?: string[];
  files: AppProjectFile[];
}): Promise<{ blob: Blob; filename: string }> {
  const res = await apiFetch(
    '/api/app-builder/export-zip',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    30_000
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `ZIP export failed (${res.status})`);
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="([^"]+)"/i);
  const safeBase = payload.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mohit-app';
  const filename = match?.[1] || `${safeBase}-source.zip`;
  const blob = await res.blob();
  return { blob, filename };
}

// -------- GitHub Actions APK Build & Release CI/CD API --------
export async function githubGetConfigApi(token: string) {
  const res = await apiFetch('/api/github/config', { headers: adminHeaders(token) }, 15_000);
  return parseJsonOrThrow<GitHubPublicConfig>(res);
}

export async function githubSaveConfigApi(
  token: string,
  payload: {
    owner: string;
    repo: string;
    branch: string;
    token?: string;
    clearToken?: boolean;
    defaultVersion?: string;
    defaultBuildType?: GitHubBuildType;
  }
) {
  const res = await apiFetch(
    '/api/github/config',
    {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify(payload),
    },
    20_000
  );
  return parseJsonOrThrow<GitHubPublicConfig>(res);
}

export async function githubDisconnectApi(token: string) {
  const res = await apiFetch(
    '/api/github/config',
    {
      method: 'DELETE',
      headers: adminHeaders(token),
    },
    15_000
  );
  return parseJsonOrThrow<GitHubPublicConfig>(res);
}

export async function githubTestConnectionApi(token: string) {
  const res = await apiFetch(
    '/api/github/test',
    {
      method: 'POST',
      headers: adminHeaders(token),
    },
    25_000
  );
  return parseJsonOrThrow<GitHubTestResult>(res);
}

export async function githubPushSourceApi(
  token: string,
  payload: {
    source: 'mohit-system' | 'app-project';
    projectId?: string;
    commitMessage?: string;
  }
) {
  const res = await apiFetch(
    '/api/github/push',
    {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify(payload),
    },
    180_000
  );
  return parseJsonOrThrow<GitHubPushResult>(res);
}

export async function githubTriggerBuildApi(
  token: string,
  payload: {
    buildType: GitHubBuildType;
    versionName: string;
    appUrl?: string;
    publishRelease: boolean;
  }
) {
  const res = await apiFetch(
    '/api/github/trigger-build',
    {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify(payload),
    },
    35_000
  );
  return parseJsonOrThrow<{
    ok: boolean;
    workflowFile: string;
    branch: string;
    buildType: GitHubBuildType;
    versionName: string;
    run: GitHubWorkflowRun | null;
  }>(res);
}

export async function githubListRunsApi(token: string) {
  const res = await apiFetch('/api/github/runs', { headers: adminHeaders(token) }, 20_000);
  return parseJsonOrThrow<{ runs: GitHubWorkflowRun[] }>(res);
}

export async function githubGetRunLogsApi(token: string, runId: number) {
  const res = await apiFetch(
    `/api/github/runs/${encodeURIComponent(String(runId))}/logs`,
    { headers: adminHeaders(token) },
    30_000
  );
  return parseJsonOrThrow<GitHubRunLogs>(res);
}

export async function githubListReleasesApi(token: string) {
  const res = await apiFetch('/api/github/releases', { headers: adminHeaders(token) }, 20_000);
  return parseJsonOrThrow<{ releases: GitHubRelease[] }>(res);
}

export async function githubUploadApkApi(
  token: string,
  payload: {
    projectId: string;
    versionName: string;
    buildType: GitHubBuildType;
    releaseNotes?: string;
  }
) {
  const res = await apiFetch(
    '/api/github/upload-apk',
    {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify(payload),
    },
    140_000
  );
  return parseJsonOrThrow<{
    ok: boolean;
    tagName: string;
    assetName: string;
    size: number;
    sha256: string;
    releaseUrl: string | null;
    downloadUrl: string | null;
  }>(res);
}


