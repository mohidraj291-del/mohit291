import React, { useState } from 'react';
import {
  User as UserIcon,
  LogOut,
  Sun,
  Moon,
  ShieldCheck,
  Smartphone,
  Download,
  Trash2,
  Check,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  updateProfile,
  signOut,
  type User,
} from 'firebase/auth';
import { auth, googleProvider } from '../lib/firebase';
import { usePWAInstall } from '../lib/usePWAInstall';
import {
  STANDALONE_MODELS,
  getStoredGeminiKey,
  setStoredGeminiKey,
  getGeminiKeySource,
  getStandaloneModel,
  setStandaloneModel,
  type StandaloneModel,
} from '../lib/standaloneGemini';
import { resetBackendProbeCache } from '../lib/api';
import type { AssistantLanguage, AssistantTone, UserPreferences, AppView } from '../types';

interface SettingsViewProps {
  user: User | null;
  prefs: UserPreferences;
  onUpdatePrefs: (next: UserPreferences) => void;
  onClearAllConversations: () => void;
  onNavigate: (view: AppView) => void;
}

export function SettingsView({
  user,
  prefs,
  onUpdatePrefs,
  onClearAllConversations,
  onNavigate,
}: SettingsViewProps) {
  const [authTab, setAuthTab] = useState<'login' | 'register' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [regName, setRegName] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authMsg, setAuthMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [draft, setDraft] = useState<UserPreferences>(prefs);
  const [savedToast, setSavedToast] = useState(false);
  const [showApkGuide, setShowApkGuide] = useState(false);

  const [geminiKeyDraft, setGeminiKeyDraft] = useState(() => getStoredGeminiKey());
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [keySource, setKeySource] = useState<'localStorage' | 'env' | 'none'>(() => getGeminiKeySource());
  const [standaloneModel, setStandaloneModelState] = useState<StandaloneModel>(() => getStandaloneModel());
  const [keyToast, setKeyToast] = useState<string | null>(null);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const handleSaveGeminiKey = () => {
    setStoredGeminiKey(geminiKeyDraft);
    setStandaloneModel(standaloneModel);
    resetBackendProbeCache();
    const src = getGeminiKeySource();
    setKeySource(src);
    setKeyToast(geminiKeyDraft.trim() ? 'Saved locally. Direct Gemini mode active.' : 'Cleared local key.');
    setTimeout(() => setKeyToast(null), 2400);
  };

  const handleClearGeminiKey = () => {
    setGeminiKeyDraft('');
    setStoredGeminiKey('');
    resetBackendProbeCache();
    setKeySource(getGeminiKeySource());
    setKeyToast('Removed Gemini API key from this device.');
    setTimeout(() => setKeyToast(null), 2400);
  };

  const handleGoogleSignIn = async () => {
    setAuthLoading(true);
    setAuthMsg(null);
    try {
      await signInWithPopup(auth, googleProvider);
      setAuthMsg({ type: 'ok', text: 'Signed in with Google successfully.' });
    } catch (err) {
      setAuthMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Google sign-in failed.',
      });
    } finally {
      setAuthLoading(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthMsg(null);
    try {
      if (authTab === 'login') {
        await signInWithEmailAndPassword(auth, email.trim(), password);
        setAuthMsg({ type: 'ok', text: 'Welcome back! Syncing your cloud history.' });
      } else if (authTab === 'register') {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        if (regName.trim()) {
          await updateProfile(cred.user, { displayName: regName.trim() });
        }
        setAuthMsg({ type: 'ok', text: 'Account created and synced!' });
      } else {
        await sendPasswordResetEmail(auth, email.trim());
        setAuthMsg({ type: 'ok', text: 'Password reset link sent to your email.' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      if (msg.includes('operation-not-allowed')) {
        setAuthMsg({
          type: 'err',
          text: 'Email/Password sign-in is not yet enabled in Firebase Console. Go to Firebase Console → Authentication → Sign-in method and enable Email/Password, or use Google Sign-In above.',
        });
      } else {
        setAuthMsg({ type: 'err', text: msg });
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSavePrefs = () => {
    onUpdatePrefs(draft);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1800);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 overflow-y-auto px-4 py-6 md:px-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
          Profile & Settings
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Manage your account, AI personality, language fluency, theme, privacy controls, and Android installation.
        </p>
      </div>

      {/* User Account Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <UserIcon className="h-4 w-4 text-sky-500" />
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Account & Cloud Sync
            </h3>
          </div>
          {user && (
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          )}
        </div>

        {user ? (
          <div className="flex items-center gap-4">
            {user.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.displayName || 'User'}
                referrerPolicy="no-referrer"
                className="h-12 w-12 rounded-full border border-slate-200 object-cover dark:border-slate-700"
              />
            ) : (
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-sky-500/15 font-display text-lg font-semibold text-sky-600 dark:text-sky-300">
                {(user.displayName || user.email || 'U')[0].toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                {user.displayName || prefs.displayName}
              </p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {user.email} · Cloud sync active
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sign in to sync your conversations, long-term memories, tasks, and preferences securely across devices.
            </p>
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={authLoading}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-slate-900 text-sm font-medium text-white transition hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100"
            >
              <span>Continue with Google</span>
            </button>

            <div className="flex items-center gap-3 text-[11px] text-slate-400">
              <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
              <span>OR EMAIL</span>
              <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
            </div>

            <div className="flex gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              {[
                { id: 'login', label: 'Sign In' },
                { id: 'register', label: 'Create Account' },
                { id: 'reset', label: 'Reset Password' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setAuthTab(t.id as typeof authTab);
                    setAuthMsg(null);
                  }}
                  className={`flex-1 rounded-md py-1.5 text-xs font-medium transition ${
                    authTab === t.id
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleEmailAuth} className="space-y-2.5">
              {authTab === 'register' && (
                <input
                  type="text"
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="Full Name"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
                />
              )}
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email address"
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
              />
              {authTab !== 'reset' && (
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password (min 6 characters)"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
                />
              )}
              <button
                type="submit"
                disabled={authLoading}
                className="flex min-h-[42px] w-full items-center justify-center rounded-xl bg-sky-600 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950"
              >
                {authLoading
                  ? 'Please wait...'
                  : authTab === 'login'
                  ? 'Sign In'
                  : authTab === 'register'
                  ? 'Create Account'
                  : 'Send Reset Email'}
              </button>
            </form>

            {authMsg && (
              <p
                className={`rounded-lg px-3 py-2 text-xs ${
                  authMsg.type === 'ok'
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-500/10 text-red-700 dark:text-red-300'
                }`}
              >
                {authMsg.text}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Standalone Gemini API Key (for GitHub Pages & Android WebView APK) */}
      <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 text-sky-500" />
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Gemini API Key (Standalone Mode)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Run MOHIT directly on GitHub Pages or Android WebView APK without any backend server.
              </p>
            </div>
          </div>
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            {keySource === 'localStorage'
              ? 'Active: Saved on this device'
              : keySource === 'env'
              ? 'Active: Build env (VITE_GEMINI_API_KEY)'
              : 'Not set'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              Gemini API Key
            </label>
            <div className="relative">
              <input
                type={showGeminiKey ? 'text' : 'password'}
                value={geminiKeyDraft}
                onChange={(e) => setGeminiKeyDraft(e.target.value)}
                placeholder="Paste your Gemini API key (stored in localStorage)"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 pr-10 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
              />
              <button
                type="button"
                onClick={() => setShowGeminiKey((v) => !v)}
                aria-label={showGeminiKey ? 'Hide API key' : 'Show API key'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                {showGeminiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              Standalone Model
            </label>
            <select
              value={standaloneModel}
              onChange={(e) => {
                const next = e.target.value as StandaloneModel;
                setStandaloneModelState(next);
                setStandaloneModel(next);
              }}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {STANDALONE_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
        </div>

        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
          Security notice: Your key is stored only in this browser&apos;s localStorage and sent directly to Google&apos;s Gemini API.
          Never commit an API key to a public GitHub repo or expose it in a public site&apos;s build unless restricted by HTTP referrer in Google Cloud Console.
          Get a key from Google AI Studio (aistudio.google.com/apikey).
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSaveGeminiKey}
              className="flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
            >
              <Check className="h-3.5 w-3.5" />
              <span>Save API Key</span>
            </button>
            {(keySource === 'localStorage' || geminiKeyDraft.trim()) && (
              <button
                type="button"
                onClick={handleClearGeminiKey}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Clear Key
              </button>
            )}
          </div>
          {keyToast && (
            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              {keyToast}
            </span>
          )}
        </div>
      </section>

      {/* AI Personality & Theme */}
      <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
        <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
          MOHIT Personality & Appearance
        </h3>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              Your Display Name
            </label>
            <input
              type="text"
              value={draft.displayName}
              onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              Theme
            </label>
            <div className="flex gap-2">
              {[
                { id: 'dark', label: 'Dark Mode', icon: Moon },
                { id: 'light', label: 'Light Mode', icon: Sun },
              ].map((th) => {
                const Icon = th.icon;
                return (
                  <button
                    key={th.id}
                    type="button"
                    onClick={() => {
                      const next = { ...draft, theme: th.id as 'dark' | 'light' };
                      setDraft(next);
                      onUpdatePrefs(next);
                    }}
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition ${
                      draft.theme === th.id
                        ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                        : 'border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{th.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              Preferred Language
            </label>
            <select
              value={draft.preferredLanguage}
              onChange={(e) =>
                setDraft({ ...draft, preferredLanguage: e.target.value as AssistantLanguage })
              }
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="auto">Auto Detect (EN / BN / HI / Banglish)</option>
              <option value="en">English</option>
              <option value="bn">Bengali (বাংলা)</option>
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="banglish">Banglish</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              Assistant Personality
            </label>
            <select
              value={draft.assistantTone}
              onChange={(e) =>
                setDraft({ ...draft, assistantTone: e.target.value as AssistantTone })
              }
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="jarvis">JARVIS Executive (Sharp & Respectful)</option>
              <option value="friendly">Friendly & Casual</option>
              <option value="professional">Professional & Structured</option>
              <option value="concise">Concise & Direct</option>
              <option value="teacher">Teacher (Step-by-step)</option>
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
            Custom AI Instructions
          </label>
          <textarea
            rows={3}
            value={draft.customInstructions}
            onChange={(e) => setDraft({ ...draft, customInstructions: e.target.value })}
            placeholder="Tell MOHIT how you want it to think, format answers, or address you..."
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={draft.useNeuralTts}
              onChange={(e) => setDraft({ ...draft, useNeuralTts: e.target.checked })}
              className="h-4 w-4 rounded accent-sky-500"
            />
            <span>Use Neural AI Voice (falls back to device voice automatically)</span>
          </label>
          <button
            type="button"
            onClick={handleSavePrefs}
            className="flex items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
          >
            {savedToast ? <Check className="h-3.5 w-3.5" /> : null}
            <span>{savedToast ? 'Saved!' : 'Save Preferences'}</span>
          </button>
        </div>
      </section>

      {/* Android App Installation & APK Packaging Guide */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="h-4 w-4 text-sky-500" />
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Android App Installation & APK Build Guide
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Install MOHIT AI SYSTEM directly on Android as an app, or package it as an APK.
              </p>
            </div>
          </div>
          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={install}
              className="flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Install App</span>
            </button>
          )}
          {isInstalled && (
            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              Installed on this device
            </span>
          )}
          {isIOS && !isInstalled && (
            <span className="text-xs text-slate-500">
              iOS Safari: Share → Add to Home Screen
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowApkGuide((s) => !s)}
          className="mt-4 flex items-center gap-1.5 text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
        >
          <span>{showApkGuide ? 'Hide' : 'View'} APK / Capacitor Build Instructions & Project Structure</span>
          {showApkGuide ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showApkGuide && (
          <div className="mt-4 space-y-3 rounded-xl bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-200 overflow-x-auto">
            <p className="text-sky-300 font-semibold">1. Folder Structure</p>
            <pre>{`mohit-ai-system/
├── server.ts                  # Express backend + Gemini API + Admin API
├── firebase-blueprint.json    # Firestore data schema blueprint
├── firestore.rules            # Hardened RBAC security rules
├── public/                    # PWA manifest, service worker & icons
└── src/
    ├── App.tsx                # App shell, navigation & auth state
    ├── lib/                   # Firebase, API client, storage, calculator
    └── components/            # Chat, Voice Orb, Code, Search, Studio, Tools, Memory, Settings, Admin`}</pre>
            <p className="text-sky-300 font-semibold">2. Build Android APK (via Capacitor)</p>
            <pre>{`npm ci
npm run build
npm install --no-save @capacitor/core@6.2.4 @capacitor/cli@6.2.4 @capacitor/android@6.2.4
npx cap init "MOHIT AI SYSTEM" "com.mohit.aisystem" --web-dir=dist
npx cap add android
npx cap sync android
npx cap open android   # Build Signed APK / AAB in Android Studio`}</pre>
            <p className="text-sky-300 font-semibold">3. Environment Secrets (Backend Only)</p>
            <pre>{`GEMINI_API_KEY=<your-gemini-api-key>
PORT=3000
CORS_ORIGINS=https://your-frontend.example.com
VITE_API_BASE_URL=https://your-backend.example.com  # Public URL only, never secrets
ADMIN_PASSCODE=<your-admin-password>   # Optional override; otherwise claim in Admin Panel setup`}</pre>
          </div>
        )}
      </section>

      {/* Admin Access & Privacy */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-sky-500" />
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Admin Panel
              </h3>
            </div>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              Manage users, AI model configuration, announcements, maintenance mode, and system logs.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className="mt-4 w-full rounded-xl border border-sky-500/40 bg-sky-500/10 py-2.5 text-xs font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
          >
            Open Admin Login
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
          <div>
            <div className="flex items-center gap-2">
              <Trash2 className="h-4 w-4 text-red-500" />
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Privacy & Data Controls
              </h3>
            </div>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              Your conversations are private to your account. You can permanently clear all saved threads anytime.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (confirm('Delete all conversation threads? This cannot be undone.')) {
                onClearAllConversations();
              }
            }}
            className="mt-4 w-full rounded-xl border border-red-500/30 bg-red-500/10 py-2.5 text-xs font-medium text-red-600 hover:bg-red-500/20 dark:text-red-300"
          >
            Clear All Conversations
          </button>
        </div>
      </section>
    </div>
  );
}
