import React, { memo, useRef, useState, useEffect, useCallback } from 'react';
import {
  Send,
  Paperclip,
  Globe,
  Mic,
  MicOff,
  Volume2,
  Square,
  BookmarkPlus,
  Copy,
  Check,
  Download,
  X,
  ExternalLink,
  Code2,
  Image as ImageIcon,
  FileText,
  Compass,
} from 'lucide-react';
import { JarvisOrb } from './JarvisOrb';
import { MarkdownRenderer } from './MarkdownRenderer';
import { getStoredBackendApiUrl, setStoredBackendApiUrl } from '../lib/api';
import type { ChatMessage, UserPreferences, AppView } from '../types';

interface ChatViewProps {
  messages: ChatMessage[];
  loading: boolean;
  streamingMsgId?: string | null;
  error: string | null;
  notice?: string | null;
  prefs: UserPreferences;
  activeTitle: string;
  useSearch: boolean;
  onToggleSearch: () => void;
  onSendMessage: (
    text: string,
    attachment?: { mimeType: string; base64: string; name: string }
  ) => void;
  onStopGeneration?: () => void;
  onSaveMemory: (content: string) => void;
  onSpeakText: (text: string) => void;
  onStopSpeaking: () => void;
  isSpeaking: boolean;
  onExportChat: (format: 'md' | 'txt' | 'json') => void;
  onNavigate: (view: AppView) => void;
}

const STARTERS = [
  {
    label: 'Explain in Bengali',
    prompt: 'সহজ বাংলায় বুঝিয়ে বলো কোয়ান্টাম কম্পিউটিং কীভাবে কাজ করে?',
    view: null as AppView | null,
    icon: Compass,
  },
  {
    label: 'Banglish chat',
    prompt: 'Ajke ekta productive study routine baniye dao college student der jonno.',
    view: null,
    icon: Compass,
  },
  {
    label: 'Write Android Kotlin code',
    prompt: 'Open Coding Studio',
    view: 'code' as AppView,
    icon: Code2,
  },
  {
    label: 'Search latest tech news',
    prompt: 'Open Live Search',
    view: 'search' as AppView,
    icon: Globe,
  },
  {
    label: 'Analyze an image or photo',
    prompt: 'Open Image Studio',
    view: 'studio' as AppView,
    icon: ImageIcon,
  },
  {
    label: 'Summarize a PDF document',
    prompt: 'Open PDF Reader',
    view: 'tools' as AppView,
    icon: FileText,
  },
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

interface MessageRowProps {
  msg: ChatMessage;
  isStreaming: boolean;
  copied: boolean;
  saved: boolean;
  onCopy: (id: string, text: string) => void;
  onSpeak: (text: string) => void;
  onSaveMem: (id: string, text: string) => void;
}

const MessageRow = memo(function MessageRow({
  msg,
  isStreaming,
  copied,
  saved,
  onCopy,
  onSpeak,
  onSaveMem,
}: MessageRowProps) {
  const isUser = msg.role === 'user';
  return (
    <div className={`animate-mohit-in flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && (
        <img
          src="/mohit-avatar.jpg"
          alt="MOHIT"
          className="mt-0.5 h-8 w-8 shrink-0 rounded-full border border-slate-700/60 object-cover"
        />
      )}
      <div
        className={`min-w-0 max-w-[88%] ${
          isUser
            ? 'rounded-2xl rounded-tr-sm bg-sky-600 px-4 py-3 text-sm leading-relaxed text-white dark:bg-sky-500 dark:text-slate-950'
            : 'flex-1 text-slate-900 dark:text-slate-100'
        }`}
      >
        {msg.attachmentName && (
          <div
            className={`mb-2 text-xs font-medium ${
              isUser ? 'text-sky-100 dark:text-slate-900/80' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            Attachment: {msg.attachmentName}
          </div>
        )}
        {isUser ? (
          <p className="whitespace-pre-wrap break-words">{msg.content}</p>
        ) : (
          <>
            <MarkdownRenderer content={msg.content} />
            {isStreaming && (
              <span
                className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-sky-500 align-middle"
                aria-hidden="true"
              />
            )}
            {!isStreaming && msg.sources && msg.sources.length > 0 && (
              <div className="mt-3 border-t border-slate-200 pt-2.5 dark:border-slate-800">
                <p className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                  Sources
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {msg.sources.map((src, i) => (
                    <a
                      key={`${src.url}-${i}`}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-sky-600 hover:underline dark:text-sky-400"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      <span className="max-w-[200px] truncate">{src.title || src.url}</span>
                    </a>
                  ))}
                </div>
              </div>
            )}
            {!isStreaming && (
              <div className="mt-2 flex items-center gap-1 text-slate-500 dark:text-slate-400">
                <button
                  type="button"
                  onClick={() => onCopy(msg.id, msg.content)}
                  className="flex min-h-[32px] items-center gap-1 rounded-md px-2 text-xs transition hover:bg-slate-200/70 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSpeak(msg.content)}
                  className="flex min-h-[32px] items-center gap-1 rounded-md px-2 text-xs transition hover:bg-slate-200/70 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>Listen</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSaveMem(msg.id, msg.content)}
                  className="flex min-h-[32px] items-center gap-1 rounded-md px-2 text-xs transition hover:bg-slate-200/70 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  {saved ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <BookmarkPlus className="h-3.5 w-3.5" />
                  )}
                  <span>{saved ? 'Saved' : 'Remember'}</span>
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});

export function ChatView({
  messages,
  loading,
  streamingMsgId,
  error,
  notice,
  prefs,
  activeTitle,
  useSearch,
  onToggleSearch,
  onSendMessage,
  onStopGeneration,
  onSaveMemory,
  onSpeakText,
  onStopSpeaking,
  isSpeaking,
  onExportChat,
  onNavigate,
}: ChatViewProps) {
  const [input, setInput] = useState('');
  const [attachment, setAttachment] = useState<{
    mimeType: string;
    base64: string;
    name: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedMemId, setSavedMemId] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [backendResetDone, setBackendResetDone] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const lastContentLen = messages[messages.length - 1]?.content.length ?? 0;

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      endRef.current?.scrollIntoView({ behavior: streamingMsgId ? 'auto' : 'smooth' });
    });
    return () => cancelAnimationFrame(id);
  }, [messages.length, lastContentLen, loading, streamingMsgId]);

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = input.trim();
    if ((!trimmed && !attachment) || loading) return;
    setBackendResetDone(false);
    onSendMessage(trimmed || `Analyze the attached file: ${attachment?.name}`, attachment || undefined);
    setInput('');
    setAttachment(null);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setLocalError('Please choose a file smaller than 10 MB.');
      e.target.value = '';
      return;
    }
    setLocalError(null);
    const base64 = await fileToBase64(file);
    setAttachment({
      mimeType: file.type || 'application/octet-stream',
      base64,
      name: file.name,
    });
    e.target.value = '';
  };

  const handleCopy = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Ignore
    }
  }, []);

  const handleSaveMem = useCallback(
    (id: string, text: string) => {
      onSaveMemory(text.slice(0, 600));
      setSavedMemId(id);
      setTimeout(() => setSavedMemId(null), 1800);
    },
    [onSaveMemory]
  );

  const toggleMic = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => Record<string, unknown> })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => Record<string, unknown> })
        .webkitSpeechRecognition;

    if (!SpeechRec) {
      setLocalError('Voice dictation is not supported in this browser. Open the Voice tab or use Chrome/Edge.');
      return;
    }
    setLocalError(null);

    try {
      const rec = new SpeechRec() as {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
        onend: () => void;
        onerror: (ev?: { error?: string }) => void;
        start: () => void;
        stop: () => void;
      };
      rec.lang =
        prefs.preferredLanguage === 'bn'
          ? 'bn-BD'
          : prefs.preferredLanguage === 'hi'
          ? 'hi-IN'
          : 'en-US';
      rec.interimResults = false;
      rec.onresult = (ev) => {
        const last = ev.results[ev.results.length - 1]?.[0]?.transcript || '';
        if (last) setInput((prev) => (prev ? `${prev} ${last}` : last));
      };
      rec.onend = () => setListening(false);
      rec.onerror = (ev) => {
        setListening(false);
        if (ev?.error === 'not-allowed') {
          setLocalError('Microphone permission denied. Please allow mic access in your browser settings.');
        }
      };
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      setLocalError('Could not start voice dictation.');
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* Subtle Chat Header */}
      {messages.length > 0 && (
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-slate-800/80 md:px-6">
          <div className="min-w-0">
            <h2 className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              {activeTitle}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {messages.length} messages · {useSearch ? 'Web search enabled' : 'Standard chat'}
            </p>
          </div>
          <div className="relative flex items-center gap-2 shrink-0">
            {isSpeaking && (
              <button
                type="button"
                onClick={onStopSpeaking}
                className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-600 transition hover:bg-amber-500/20 dark:text-amber-300"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>Stop Audio</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setExportOpen((o) => !o)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export</span>
            </button>
            {exportOpen && (
              <div className="absolute right-0 top-10 z-20 w-40 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                {(['md', 'txt', 'json'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => {
                      onExportChat(fmt);
                      setExportOpen(false);
                    }}
                    className="block w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Export as .{fmt}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Messages Area or Empty Welcome Hero */}
      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
        {messages.length === 0 ? (
          <div className="relative mx-auto flex max-w-4xl flex-col items-center justify-center py-6 text-center md:py-10">
            <div className="relative mb-5 overflow-hidden rounded-full">
              <JarvisOrb state={loading ? 'thinking' : listening ? 'listening' : 'idle'} size={172} />
            </div>
            <h1 className="max-w-xl font-display text-3xl font-semibold tracking-tight text-slate-900 dark:text-white md:text-4xl [text-wrap:balance]">
              How can I assist you, {prefs.displayName.split(' ')[0] || 'friend'}?
            </h1>
            <p className="mt-2.5 max-w-lg text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              Ask in English, Bengali (বাংলা), Hindi (हिन्दी), or Banglish. Switch to Voice, Coding Studio, Live Search, Image Studio, or PDF Reader anytime.
            </p>

            <div className="mt-8 grid w-full max-w-3xl grid-cols-1 gap-3 text-left sm:grid-cols-2 lg:grid-cols-3">
              {STARTERS.map((s) => {
                const Icon = s.icon;
                return (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => {
                      if (s.view) {
                        onNavigate(s.view);
                      } else {
                        onSendMessage(s.prompt);
                      }
                    }}
                    className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 text-left transition hover:border-sky-500/50 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/60 dark:hover:border-sky-400/40 dark:hover:bg-slate-900"
                  >
                    <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                      <span className="text-xs font-medium text-slate-900 dark:text-slate-100">
                        {s.label}
                      </span>
                      <Icon className="h-4 w-4 text-sky-500 transition-transform group-hover:translate-x-0.5" />
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs text-slate-500 dark:text-slate-400">
                      {s.prompt}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-6">
            {messages.map((msg) => (
              <MessageRow
                key={msg.id}
                msg={msg}
                isStreaming={streamingMsgId === msg.id}
                copied={copiedId === msg.id}
                saved={savedMemId === msg.id}
                onCopy={handleCopy}
                onSpeak={onSpeakText}
                onSaveMem={handleSaveMem}
              />
            ))}

            {loading && !streamingMsgId && (
              <div className="flex items-center gap-3 text-sm text-slate-500 dark:text-slate-400">
                <JarvisOrb state="thinking" size={36} />
                <span>MOHIT is thinking...</span>
              </div>
            )}

            {notice && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-300">
                {notice}
              </div>
            )}

            {backendResetDone && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                Reset to default backend. Send your message again.
              </div>
            )}

            {(error || localError) && !backendResetDone && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300">
                <p>{error || localError}</p>
                {(error || localError || '').includes('CORS') && getStoredBackendApiUrl() && (
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setStoredBackendApiUrl('');
                        setLocalError(null);
                        setBackendResetDone(true);
                      }}
                      className="rounded-lg border border-red-500/40 bg-white/80 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-white dark:bg-slate-900 dark:text-red-200"
                    >
                      Reset to Default Backend
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate('admin')}
                      className="rounded-lg border border-slate-300 bg-white/80 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      Open Admin Panel
                    </button>
                  </div>
                )}
              </div>
            )}

            <div ref={endRef} />
          </div>
        )}
      </div>

      {/* Show errors/notices right above the composer when welcome screen is visible */}
      {messages.length === 0 && (error || localError || notice || backendResetDone) && (
        <div className="px-4 pb-2 md:px-6">
          <div className="mx-auto max-w-3xl space-y-2">
            {notice && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-300">
                {notice}
              </div>
            )}
            {backendResetDone && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                Reset to default backend. Send your message again.
              </div>
            )}
            {(error || localError) && !backendResetDone && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
                <p>{error || localError}</p>
                {(error || localError || '').includes('CORS') && getStoredBackendApiUrl() && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setStoredBackendApiUrl('');
                        setLocalError(null);
                        setBackendResetDone(true);
                      }}
                      className="rounded-lg border border-red-500/40 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-white dark:bg-slate-900 dark:text-red-200"
                    >
                      Reset to Default Backend
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate('admin')}
                      className="rounded-lg border border-slate-300 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      Open Admin Panel
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Composer */}
      <div className="border-t border-slate-200 bg-white/80 px-3 py-3 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#090D16]/90 md:px-6">
        <form onSubmit={handleSubmit} className="mx-auto max-w-3xl">
          {attachment && (
            <div className="mb-2 flex items-center justify-between rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
              <span className="truncate">Attached: {attachment.name}</span>
              <button
                type="button"
                onClick={() => setAttachment(null)}
                className="ml-2 rounded p-0.5 hover:bg-slate-200 dark:hover:bg-slate-800"
                aria-label="Remove attachment"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-end gap-2 rounded-2xl border border-slate-300 bg-white p-2 focus-within:border-sky-500 dark:border-slate-700 dark:bg-slate-900/90 dark:focus-within:border-sky-400">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf,.txt,.md,.csv,.json"
              className="hidden"
              onChange={handleFileChange}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              title="Attach image, PDF, or text file"
            >
              <Paperclip className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={onToggleSearch}
              className={`flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium transition ${
                useSearch
                  ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                  : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
              }`}
              title="Toggle live web search"
            >
              <Globe className="h-4 w-4" />
              <span className="hidden sm:inline">Search</span>
            </button>

            <textarea
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder="Message MOHIT in English, বাংলা, हिन्दी, or Banglish..."
              className="max-h-36 min-h-[40px] flex-1 resize-none bg-transparent py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />

            <button
              type="button"
              onClick={toggleMic}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                listening
                  ? 'bg-red-500/15 text-red-500'
                  : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
              }`}
              title={listening ? 'Stop dictation' : 'Voice dictation'}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>

            {loading && onStopGeneration ? (
              <button
                type="button"
                onClick={onStopGeneration}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-slate-950 transition hover:bg-amber-400"
                title="Stop generating"
                aria-label="Stop generating"
              >
                <Square className="h-4 w-4 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={loading || (!input.trim() && !attachment)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                aria-label="Send message"
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
