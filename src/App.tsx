import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  MessageSquare,
  Mic,
  Code2,
  Globe,
  Image as ImageIcon,
  Wrench,
  Brain,
  Settings,
  ShieldCheck,
  Plus,
  Search,
  Trash2,
  Menu,
  X,
  Sun,
  Moon,
  AlertCircle,
  Smartphone,
  RefreshCw,
  GitBranch,
} from 'lucide-react';
import { auth, testFirestoreConnection } from './lib/firebase';
import {
  loadLocalPrefs,
  saveLocalPrefs,
  syncUserProfileToCloud,
  updateCloudPrefs,
  loadConversations,
  createConversation,
  updateConversationMeta,
  removeConversation,
  loadMessages,
  addMessage,
  loadMemories,
  saveMemory,
  updateMemory,
  deleteMemory,
  loadTasks,
  addTask,
  updateTask,
  removeTask,
  loadImageHistory,
  saveImageRecord,
  deleteImageRecord,
  makeId,
} from './lib/storage';
import { fetchHealth, streamChatApi, sendTtsApi, syncUserMetadata, formatApiError, resolveApiUrl, getEffectiveBackendApiUrl, type ApiError } from './lib/api';
import { ChatView } from './components/ChatView';
import { VoiceView } from './components/VoiceView';
import { CodeView } from './components/CodeView';
import { SearchView } from './components/SearchView';
import { StudioView } from './components/StudioView';
import { ToolsView } from './components/ToolsView';
import { MemoryView } from './components/MemoryView';
import { SettingsView } from './components/SettingsView';
import { AdminView } from './components/AdminView';
import { AppBuilderView } from './components/AppBuilderView';
import { GitHubView } from './components/GitHubView';
import { PWAInstallButton, OfflineIndicator } from './components/PwaControls';
import type {
  AppView,
  ChatMessage,
  Conversation,
  ImageRecord,
  MemoryCategory,
  MemoryItem,
  PublicAppConfig,
  TaskItem,
  TaskPriority,
  UserPreferences,
} from './types';

export default function App() {
  const [view, setView] = useState<AppView>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [splashVisible, setSplashVisible] = useState(true);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<UserPreferences>(() => loadLocalPrefs());
  const [appConfig, setAppConfig] = useState<PublicAppConfig | null>(null);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [convSearch, setConvSearch] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const [useSearch, setUseSearch] = useState(false);

  const chatAbortRef = useRef<AbortController | null>(null);
  const inFlightChatRef = useRef(false);
  const streamBufRef = useRef('');
  const streamRafRef = useRef<number | null>(null);

  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [imageHistory, setImageHistory] = useState<ImageRecord[]>([]);

  // Global TTS playback
  const [isSpeaking, setIsSpeaking] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Quick splash screen
  useEffect(() => {
    const timer = setTimeout(() => setSplashVisible(false), 900);
    return () => clearTimeout(timer);
  }, []);

  // Theme sync on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (prefs.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', prefs.theme === 'dark' ? '#090D16' : '#F8FAFC');
    }
  }, [prefs.theme]);

  // Load health/public config
  const refreshConfig = useCallback(async () => {
    try {
      const h = await fetchHealth();
      setAppConfig(h);
    } catch {
      // Ignore offline
    }
  }, []);

  useEffect(() => {
    refreshConfig();
    testFirestoreConnection();
  }, [refreshConfig]);

  // Re-check app online/maintenance status on reconnect, tab focus, or every 30s while paused
  useEffect(() => {
    const onOnline = () => refreshConfig();
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshConfig();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);

    const needsPolling = appConfig?.applicationEnabled === false || Boolean(appConfig?.maintenanceMode);
    const poll = needsPolling ? window.setInterval(refreshConfig, 30_000) : null;

    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      if (poll !== null) window.clearInterval(poll);
    };
  }, [appConfig?.applicationEnabled, appConfig?.maintenanceMode, refreshConfig]);

  // Firebase Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setAuthReady(true);
      const uid = u?.uid || null;
      try {
        if (u) {
          const syncedPrefs = await syncUserProfileToCloud(
            u.uid,
            u.email || '',
            u.displayName || prefs.displayName || 'User',
            u.photoURL || undefined,
            prefs
          );
          setPrefs(syncedPrefs);
          saveLocalPrefs(syncedPrefs);
          syncUserMetadata({
            uid: u.uid,
            displayName: syncedPrefs.displayName,
            email: u.email || '',
            photoURL: u.photoURL || undefined,
          }).catch(() => {});
        }
        const [convs, mems, tsks, imgs] = await Promise.all([
          loadConversations(uid),
          loadMemories(uid),
          loadTasks(uid),
          loadImageHistory(uid),
        ]);
        setConversations(convs);
        setMemories(mems);
        setTasks(tsks);
        setImageHistory(imgs);
        if (convs.length > 0 && !activeConvId) {
          setActiveConvId(convs[0].id);
          const msgs = await loadMessages(uid, convs[0].id);
          setMessages(msgs);
        } else if (convs.length === 0) {
          setActiveConvId(null);
          setMessages([]);
        }
      } catch (err) {
        console.error('Data sync error:', err);
      }
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Support #/admin hash shortcut
  useEffect(() => {
    const checkHash = () => {
      if (window.location.hash === '#/admin') setView('admin');
    };
    checkHash();
    window.addEventListener('hashchange', checkHash);
    return () => window.removeEventListener('hashchange', checkHash);
  }, []);

  const uid = user?.uid || null;

  const activeMemoriesText = useMemo(
    () => memories.filter((m) => m.enabled).map((m) => `[${m.category}] ${m.content}`),
    [memories]
  );

  const filteredConversations = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.title.toLowerCase().includes(q) || c.lastMessagePreview.toLowerCase().includes(q)
    );
  }, [conversations, convSearch]);

  const activeConv = conversations.find((c) => c.id === activeConvId) || null;

  const handleUpdatePrefs = async (next: UserPreferences) => {
    setPrefs(next);
    saveLocalPrefs(next);
    if (uid) {
      await updateCloudPrefs(uid, next).catch(() => {});
    }
  };

  const handleSelectConversation = async (convId: string) => {
    setActiveConvId(convId);
    setChatError(null);
    setChatNotice(null);
    setView('chat');
    setSidebarOpen(false);
    try {
      const msgs = await loadMessages(uid, convId);
      setMessages(msgs);
    } catch {
      setMessages([]);
    }
  };

  const handleNewChat = () => {
    setActiveConvId(null);
    setMessages([]);
    setChatError(null);
    setChatNotice(null);
    setView('chat');
    setSidebarOpen(false);
  };

  const handleDeleteConversation = async (convId: string) => {
    await removeConversation(uid, convId);
    const next = conversations.filter((c) => c.id !== convId);
    setConversations(next);
    if (activeConvId === convId) {
      setActiveConvId(null);
      setMessages([]);
    }
  };

  const handleClearAllConversations = async () => {
    await Promise.all(conversations.map((c) => removeConversation(uid, c.id)));
    setConversations([]);
    setActiveConvId(null);
    setMessages([]);
  };

  const handleStopGeneration = useCallback(() => {
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    if (streamRafRef.current !== null) {
      cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
    inFlightChatRef.current = false;
    setStreamingMsgId(null);
    setChatLoading(false);
  }, []);

  const handleSendMessage = async (
    text: string,
    attachment?: { mimeType: string; base64: string; name: string }
  ) => {
    if (inFlightChatRef.current) return;
    inFlightChatRef.current = true;
    setChatLoading(true);
    setChatError(null);
    setChatNotice(null);

    const priorHistory = messages.slice(-10).map((m) => ({ role: m.role, content: m.content }));
    let convId = activeConvId;
    let isNew = false;

    const assistantId = makeId('msg');
    streamBufRef.current = '';
    const abortController = new AbortController();
    chatAbortRef.current = abortController;

    const flushStreamChunk = () => {
      streamRafRef.current = null;
      const latestText = streamBufRef.current;
      setMessages((prev) => {
        const exists = prev.some((m) => m.id === assistantId);
        if (!exists) {
          return [
            ...prev,
            { id: assistantId, role: 'assistant', content: latestText, createdAt: Date.now() },
          ];
        }
        return prev.map((m) => (m.id === assistantId ? { ...m, content: latestText } : m));
      });
    };

    try {
      if (!convId) {
        const title = text.slice(0, 48) + (text.length > 48 ? '…' : '');
        const mode = useSearch ? 'search' : 'chat';
        let created: Conversation;
        try {
          created = await createConversation(uid, title, mode);
        } catch {
          const now = Date.now();
          created = {
            id: makeId('conv'),
            ownerId: uid || 'local',
            title,
            mode,
            messageCount: 0,
            lastMessagePreview: '',
            pinned: false,
            createdAt: now,
            updatedAt: now,
          };
        }
        convId = created.id;
        isNew = true;
        setActiveConvId(convId);
        setConversations((prev) => [created, ...prev]);
        if (uid && user?.email) {
          syncUserMetadata({
            uid,
            displayName: prefs.displayName,
            email: user.email,
            conversationIncrement: 1,
          }).catch(() => {});
        }
      }

      const fallbackUserMsg: ChatMessage = {
        id: makeId('msg'),
        role: 'user',
        content: text,
        attachmentName: attachment?.name,
        attachmentType: attachment?.mimeType,
        createdAt: Date.now(),
      };
      setMessages((prev) => [...prev, fallbackUserMsg]);

      // Persist user message without blocking the AI stream
      addMessage(uid, convId, {
        role: 'user',
        content: text,
        attachmentName: attachment?.name,
        attachmentType: attachment?.mimeType,
      }).catch(() => {});

      const res = await streamChatApi(
        {
          userId: uid || undefined,
          message: text,
          history: priorHistory,
          tone: prefs.assistantTone,
          language: prefs.preferredLanguage,
          customInstructions: prefs.customInstructions,
          memories: activeMemoriesText,
          useSearch,
          attachment,
        },
        {
          onDelta: (chunk) => {
            if (!streamBufRef.current) {
              setStreamingMsgId(assistantId);
            }
            streamBufRef.current += chunk;
            if (streamRafRef.current === null) {
              streamRafRef.current = requestAnimationFrame(flushStreamChunk);
            }
          },
          onNotice: () => {
            setChatNotice(
              'Live web search quota is unavailable on this API key — answered from general knowledge without live web citations.'
            );
          },
        },
        abortController.signal
      );

      if (streamRafRef.current !== null) {
        cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }

      // Commit final text + citations cleanly
      setMessages((prev) => {
        const exists = prev.some((m) => m.id === assistantId);
        if (!exists) {
          return [
            ...prev,
            {
              id: assistantId,
              role: 'assistant',
              content: res.text,
              sources: res.sources,
              createdAt: Date.now(),
            },
          ];
        }
        return prev.map((m) =>
          m.id === assistantId ? { ...m, content: res.text, sources: res.sources } : m
        );
      });

      if (res.searchUnavailableNotice) {
        setChatNotice(
          'Live web search quota is unavailable on this API key — answered from general knowledge without live web citations.'
        );
      }

      // Persist assistant message and conversation metadata in the background
      addMessage(uid, convId, {
        role: 'assistant',
        content: res.text,
        sources: res.sources,
      }).catch(() => {});

      const preview = res.text.replace(/[#*`_]/g, '').slice(0, 120);
      const nextCount = priorHistory.length + 2;
      updateConversationMeta(uid, convId, {
        messageCount: nextCount,
        lastMessagePreview: preview,
      }).catch(() => {});

      setConversations((prev) => {
        const mapped = prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                messageCount: Math.max(c.messageCount + 2, nextCount),
                lastMessagePreview: preview,
                updatedAt: Date.now(),
              }
            : c
        );
        return isNew ? mapped : mapped.sort((a, b) => b.updatedAt - a.updatedAt);
      });
    } catch (err) {
      if (streamRafRef.current !== null) {
        cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        // User intentionally stopped generation; keep partial text if any
        if (convId && streamBufRef.current) {
          addMessage(uid, convId, {
            role: 'assistant',
            content: streamBufRef.current,
          }).catch(() => {});
        }
      } else {
        const apiErr = (err && typeof err === 'object' ? err : {}) as Partial<ApiError>;
        console.error('[MOHIT Chat Error]', {
          status: apiErr.status,
          code: apiErr.code,
          model: apiErr.model,
          endpoint: apiErr.endpoint || resolveApiUrl('/api/chat/stream'),
          apiBaseUrl: apiErr.apiBaseUrl || getEffectiveBackendApiUrl() || window.location.origin,
          message: err instanceof Error ? err.message : String(err),
          err,
        });
        setMessages((prev) => prev.filter((m) => m.id !== assistantId || m.content.trim().length > 0));
        setChatError(formatApiError(err, 'Could not reach MOHIT right now. Please try again.'));
      }
    } finally {
      inFlightChatRef.current = false;
      chatAbortRef.current = null;
      setStreamingMsgId(null);
      setChatLoading(false);
    }
  };

  // Speech Output
  const stopSpeaking = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // Ignore partial WebView speechSynthesis stubs
    }
    setIsSpeaking(false);
  };

  const speakText = async (text: string) => {
    stopSpeaking();
    const clean = text.replace(/[#*`_~]/g, '').replace(/https?:\/\/\S+/g, '').slice(0, 1200);
    setIsSpeaking(true);
    if (prefs.useNeuralTts) {
      try {
        const res = await sendTtsApi({ userId: uid || undefined, text: clean, voice: 'Charon' });
        const audio = new Audio(`data:${res.mimeType};base64,${res.audioBase64}`);
        audioRef.current = audio;
        audio.onended = () => setIsSpeaking(false);
        audio.onerror = () => setIsSpeaking(false);
        await audio.play();
        return;
      } catch {
        // Fallback to browser TTS
      }
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        const utter = new SpeechSynthesisUtterance(clean);
        utter.onend = () => setIsSpeaking(false);
        utter.onerror = () => setIsSpeaking(false);
        window.speechSynthesis.speak(utter);
      } catch {
        setIsSpeaking(false);
      }
    } else {
      setIsSpeaking(false);
    }
  };

  const handleExportChat = (format: 'md' | 'txt' | 'json') => {
    const title = (activeConv?.title || 'mohit-conversation').replace(/[^a-z0-9-_]/gi, '_');
    let content = '';
    if (format === 'json') {
      content = JSON.stringify({ title: activeConv?.title, messages }, null, 2);
    } else if (format === 'md') {
      content = `# ${activeConv?.title || 'MOHIT Conversation'}\n\n${messages
        .map((m) => `### ${m.role === 'user' ? 'You' : 'MOHIT'}\n\n${m.content}`)
        .join('\n\n---\n\n')}`;
    } else {
      content = messages
        .map((m) => `${m.role === 'user' ? 'You' : 'MOHIT'}:\n${m.content}`)
        .join('\n\n----------------------------\n\n');
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Memories handlers
  const handleAddMemory = async (category: MemoryCategory, content: string) => {
    const item = await saveMemory(uid, category, content);
    setMemories((prev) => [item, ...prev]);
  };
  const handleUpdateMemory = async (
    id: string,
    updates: Partial<Pick<MemoryItem, 'category' | 'content' | 'enabled'>>
  ) => {
    await updateMemory(uid, id, updates);
    setMemories((prev) =>
      prev.map((m) => (m.id === id ? { ...m, ...updates, updatedAt: Date.now() } : m))
    );
  };
  const handleDeleteMemory = async (id: string) => {
    await deleteMemory(uid, id);
    setMemories((prev) => prev.filter((m) => m.id !== id));
  };

  // Tasks handlers
  const handleAddTask = async (task: {
    title: string;
    notes?: string;
    priority: TaskPriority;
    dueDate?: string;
  }) => {
    const item = await addTask(uid, task);
    setTasks((prev) => [item, ...prev]);
  };
  const handleToggleTask = async (id: string, completed: boolean) => {
    await updateTask(uid, id, { completed });
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, completed } : t)));
  };
  const handleDeleteTask = async (id: string) => {
    await removeTask(uid, id);
    setTasks((prev) => prev.filter((t) => t.id !== id));
  };

  // Image studio handlers
  const handleAddImageRecord = async (record: Omit<ImageRecord, 'id' | 'ownerId' | 'createdAt'>) => {
    const item = await saveImageRecord(uid, record);
    setImageHistory((prev) => [item, ...prev]);
  };
  const handleDeleteImageRecord = async (id: string) => {
    await deleteImageRecord(uid, id);
    setImageHistory((prev) => prev.filter((i) => i.id !== id));
  };

  const NAV_ITEMS: Array<{
    id: AppView;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'chat', label: 'Chat', icon: MessageSquare },
    { id: 'voice', label: 'Voice', icon: Mic },
    { id: 'builder', label: 'App Builder', icon: Smartphone },
    { id: 'github', label: 'GitHub CI/CD', icon: GitBranch },
    { id: 'code', label: 'Code', icon: Code2 },
    { id: 'search', label: 'Search', icon: Globe },
    { id: 'studio', label: 'Studio', icon: ImageIcon },
    { id: 'tools', label: 'Tools', icon: Wrench },
    { id: 'memory', label: 'Memory', icon: Brain },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const MOBILE_TABS: AppView[] = ['chat', 'voice', 'code', 'studio', 'tools'];

  if (splashVisible) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#090D16] text-white">
        <img
          src="/mohit-icon.jpg"
          alt="MOHIT AI SYSTEM"
          className="h-24 w-24 rounded-3xl object-cover shadow-2xl"
        />
        <h1 className="mt-5 font-display text-2xl font-semibold tracking-wide text-white">
          MOHIT AI SYSTEM
        </h1>
        <p className="mt-1.5 text-xs text-slate-400">Personal AI Assistant</p>
      </div>
    );
  }

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-slate-50 text-slate-900 dark:bg-[#090D16] dark:text-slate-100">
      {/* Desktop Sidebar & Mobile Drawer */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-xs lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[264px] shrink-0 flex-col border-r border-slate-200 bg-white transition-transform duration-200 dark:border-slate-800/80 dark:bg-[#0B111E] lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand */}
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => {
              setView('chat');
              setSidebarOpen(false);
            }}
            className="flex items-center gap-2.5 text-left"
          >
            <img
              src="/mohit-icon.jpg"
              alt="MOHIT"
              className="h-7 w-7 rounded-lg object-cover"
            />
            <span className="font-display text-sm font-semibold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
              MOHIT AI
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* New Chat Button */}
        <div className="p-3">
          <button
            type="button"
            onClick={handleNewChat}
            className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-xs font-medium text-white transition hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
          >
            <Plus className="h-4 w-4" />
            <span>New Conversation</span>
          </button>
        </div>

        {/* Primary Nav */}
        <nav className="space-y-0.5 px-2.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setView(item.id);
                  setSidebarOpen(false);
                }}
                className={`flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-xs font-medium transition ${
                  active
                    ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Conversation History */}
        <div className="mt-4 flex min-h-0 flex-1 flex-col border-t border-slate-200 px-3 pt-3 dark:border-slate-800/80">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={convSearch}
              onChange={(e) => setConvSearch(e.target.value)}
              placeholder="Search chats..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="flex-1 space-y-1 overflow-y-auto pb-3">
            {filteredConversations.length === 0 ? (
              <p className="px-2 py-6 text-center text-[11px] text-slate-400">
                No conversations yet
              </p>
            ) : (
              filteredConversations.map((c) => (
                <div
                  key={c.id}
                  className={`group flex items-center justify-between rounded-lg px-2.5 py-2 transition ${
                    activeConvId === c.id && view === 'chat'
                      ? 'bg-slate-200/70 text-slate-900 dark:bg-slate-800 dark:text-white'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectConversation(c.id)}
                    className="min-w-0 flex-1 truncate text-left text-xs"
                  >
                    {c.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteConversation(c.id)}
                    className="ml-1 hidden rounded p-1 text-slate-400 hover:text-red-500 group-hover:block"
                    aria-label="Delete conversation"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="space-y-2 border-t border-slate-200 p-3 dark:border-slate-800/80">
          <PWAInstallButton />
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setView('admin');
                setSidebarOpen(false);
              }}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition ${
                view === 'admin'
                  ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Admin</span>
            </button>
            <button
              type="button"
              onClick={() =>
                handleUpdatePrefs({
                  ...prefs,
                  theme: prefs.theme === 'dark' ? 'light' : 'dark',
                })
              }
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
              title="Toggle theme"
              aria-label="Toggle light or dark theme"
            >
              {prefs.theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
          {authReady && (
            <button
              type="button"
              onClick={() => {
                setView('settings');
                setSidebarOpen(false);
              }}
              className="w-full truncate text-left text-[11px] text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
            >
              {user ? `Signed in: ${user.email}` : 'Guest mode · Sign in to sync'}
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact Top Bar (<= 52px on mobile) */}
        <header className="pt-safe flex h-13 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white/90 px-3 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#090D16]/90 md:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="truncate font-display text-sm font-semibold text-slate-900 dark:text-white">
              {view === 'chat'
                ? 'MOHIT'
                : view === 'voice'
                ? 'Voice Assistant'
                : view === 'builder'
                ? 'AI App Builder'
                : view === 'code'
                ? 'Coding Studio'
                : view === 'search'
                ? 'Live Search'
                : view === 'studio'
                ? 'Image Studio'
                : view === 'tools'
                ? 'AI Tools'
                : view === 'memory'
                ? 'Memory'
                : view === 'admin'
                ? 'Admin Panel'
                : 'Settings'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="lg:hidden">
              <PWAInstallButton compact />
            </div>
            <button
              type="button"
              onClick={handleNewChat}
              className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800 lg:hidden"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* System Announcement / Maintenance Banner */}
        {(appConfig?.systemAnnouncement || appConfig?.maintenanceMode) &&
          appConfig?.applicationEnabled !== false &&
          view !== 'admin' && (
          <div
            className={`flex items-center gap-2 border-b px-4 py-2 text-xs font-medium ${
              appConfig.maintenanceMode
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-sky-500/20 bg-sky-500/10 text-sky-700 dark:text-sky-300'
            }`}
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {appConfig.maintenanceMode
                ? 'Maintenance mode is active. AI requests are temporarily paused.'
                : appConfig.systemAnnouncement}
            </span>
          </div>
        )}

        {/* Active View Viewport */}
        <main className="min-h-0 flex-1 overflow-hidden pb-16 lg:pb-0">
          {appConfig && appConfig.applicationEnabled === false && view !== 'admin' ? (
            <div className="flex h-full items-center justify-center p-6">
              <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 text-center shadow-lg dark:border-slate-800 dark:bg-[#0B111E]">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/10 text-red-500">
                  <AlertCircle className="h-7 w-7" />
                </div>
                <h2 className="mt-4 font-display text-xl font-semibold text-slate-900 dark:text-white">
                  MOHIT AI is Temporarily Offline
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  {appConfig.systemAnnouncement ||
                    'Access to the application is currently paused by the administrator. Please check back soon.'}
                </p>
                <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
                  <button
                    type="button"
                    onClick={refreshConfig}
                    className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Check Status Again</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setView('admin')}
                    className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 px-4 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Admin Panel</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {view === 'chat' && (
                <ChatView
                  messages={messages}
                  loading={chatLoading}
                  streamingMsgId={streamingMsgId}
                  error={chatError}
                  notice={chatNotice}
                  prefs={prefs}
                  activeTitle={activeConv?.title || 'New Conversation'}
                  useSearch={useSearch}
                  onToggleSearch={() => setUseSearch((s) => !s)}
                  onSendMessage={handleSendMessage}
                  onStopGeneration={handleStopGeneration}
                  onSaveMemory={(content) => handleAddMemory('fact', content)}
                  onSpeakText={speakText}
                  onStopSpeaking={stopSpeaking}
                  isSpeaking={isSpeaking}
                  onExportChat={handleExportChat}
                  onNavigate={setView}
                />
              )}

              {view === 'voice' && (
                <VoiceView
                  userId={uid || undefined}
                  prefs={prefs}
                  memories={activeMemoriesText}
                  onUpdateWakeWord={(wakeWord) => handleUpdatePrefs({ ...prefs, wakeWord })}
                />
              )}

              {view === 'builder' && (
                <AppBuilderView
                  userId={uid || undefined}
                  featureDisabled={appConfig?.enabledFeatures?.appBuilder === false}
                  onOpenGitHub={() => setView('github')}
                />
              )}

              {view === 'github' && (
                <GitHubView
                  userId={uid || undefined}
                  adminToken={adminToken}
                  onAdminTokenChange={setAdminToken}
                />
              )}

              {view === 'code' && <CodeView userId={uid || undefined} />}

          {view === 'search' && <SearchView userId={uid || undefined} />}

          {view === 'studio' && (
            <StudioView
              userId={uid || undefined}
              history={imageHistory}
              onAddRecord={handleAddImageRecord}
              onDeleteRecord={handleDeleteImageRecord}
            />
          )}

          {view === 'tools' && (
            <ToolsView
              userId={uid || undefined}
              tasks={tasks}
              onAddTask={handleAddTask}
              onToggleTask={handleToggleTask}
              onDeleteTask={handleDeleteTask}
            />
          )}

          {view === 'memory' && (
            <MemoryView
              memories={memories}
              onAdd={handleAddMemory}
              onUpdate={handleUpdateMemory}
              onDelete={handleDeleteMemory}
            />
          )}

          {view === 'settings' && (
            <SettingsView
              user={user}
              prefs={prefs}
              onUpdatePrefs={handleUpdatePrefs}
              onClearAllConversations={handleClearAllConversations}
              onNavigate={setView}
            />
          )}

          {view === 'admin' && (
            <AdminView
              onBack={() => setView('chat')}
              onSettingsChanged={refreshConfig}
              sharedToken={adminToken}
              onSharedTokenChange={setAdminToken}
            />
          )}
            </>
          )}
        </main>

        {/* Mobile Bottom Thumb-Zone Navigation Bar (64px) */}
        {!(appConfig && appConfig.applicationEnabled === false && view !== 'admin') && (
          <nav className="pb-safe fixed bottom-0 left-0 right-0 z-30 grid h-16 grid-cols-5 items-center border-t border-slate-200 bg-white/95 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#0B111E]/95 lg:hidden">
            {MOBILE_TABS.map((tabId) => {
              const item = NAV_ITEMS.find((n) => n.id === tabId)!;
              const Icon = item.icon;
              const active = view === tabId;
              return (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setView(tabId)}
                  className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition ${
                    active ? 'text-sky-600 dark:text-sky-400' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <Icon className="h-5 w-5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>

      <OfflineIndicator />
    </div>
  );
}
