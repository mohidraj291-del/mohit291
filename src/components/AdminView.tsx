import React, { useEffect, useState, useCallback } from 'react';
import {
  ShieldCheck,
  Lock,
  LogOut,
  Users,
  BarChart3,
  Cpu,
  Sliders,
  ScrollText,
  KeyRound,
  RefreshCw,
  Search,
  AlertTriangle,
  Check,
  ArrowLeft,
  Power,
  Globe,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  Copy,
} from 'lucide-react';
import {
  adminStatusApi,
  adminBootstrapApi,
  adminLoginApi,
  adminLogoutApi,
  adminDashboardApi,
  adminUsersApi,
  adminPatchUserApi,
  adminPatchSettingsApi,
  adminLogsApi,
  adminChangePasswordApi,
  getStoredBackendApiUrl,
  setStoredBackendApiUrl,
  getBackendApiUrlSource,
  getEnvBackendApiUrl,
  getEffectiveBackendApiUrl,
  getAppOrigin,
  testBackendHealthApi,
  formatApiError,
} from '../lib/api';
import type {
  AdminDashboardData,
  AdminUserRecord,
  AdminLogEntry,
  AdminAuditEntry,
} from '../types';

type AdminTab = 'overview' | 'users' | 'ai' | 'app' | 'logs' | 'security';

function formatUptime(secs: number): string {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${secs % 60}s`;
}

export function AdminView({
  onBack,
  onSettingsChanged,
  sharedToken,
  onSharedTokenChange,
}: {
  onBack: () => void;
  onSettingsChanged: () => void;
  sharedToken?: string | null;
  onSharedTokenChange?: (token: string | null) => void;
}) {
  // Token lives strictly in React memory (never localStorage/sessionStorage)
  const [localToken, setLocalToken] = useState<string | null>(null);
  const token = sharedToken !== undefined ? sharedToken : localToken;
  const setToken = useCallback(
    (next: string | null) => {
      setLocalToken(next);
      onSharedTokenChange?.(next);
    },
    [onSharedTokenChange]
  );
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [setupRequired, setSetupRequired] = useState<boolean>(false);
  const [envOverride, setEnvOverride] = useState<boolean>(false);
  const [checkingStatus, setCheckingStatus] = useState(true);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [systemLogs, setSystemLogs] = useState<AdminLogEntry[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditEntry[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Settings drafts
  const [settingsDraft, setSettingsDraft] = useState<AdminDashboardData['settings'] | null>(null);

  // Backend API URL config (saved in localStorage immediately + synced to backend settings when signed in)
  const [backendUrlDraft, setBackendUrlDraft] = useState<string>(() => getStoredBackendApiUrl() || getEnvBackendApiUrl());
  const [backendUrlSource, setBackendUrlSource] = useState<'admin' | 'env' | 'same-origin'>(() =>
    getBackendApiUrlSource()
  );
  const [backendUrlMsg, setBackendUrlMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingBackend, setTestingBackend] = useState(false);
  const [showLoginBackendConfig, setShowLoginBackendConfig] = useState(false);
  const [copiedOrigin, setCopiedOrigin] = useState(false);

  // Change password form
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [passMsg, setPassMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const handleCopyOrigin = () => {
    const origin = getAppOrigin();
    if (!origin || typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard.writeText(origin).then(() => {
      setCopiedOrigin(true);
      setTimeout(() => setCopiedOrigin(false), 1800);
    }).catch(() => {});
  };

  const checkStatus = useCallback(async (tok: string | null) => {
    try {
      const s = await adminStatusApi(tok);
      setSetupRequired(s.setupRequired);
      setEnvOverride(s.envOverride);
      if (!s.authenticated && tok) {
        setToken(null);
        setExpiresAt(null);
      } else if (s.expiresAt) {
        setExpiresAt(s.expiresAt);
      }
    } catch (err) {
      setAuthError(formatApiError(err, 'Could not reach the configured Backend API URL for admin login.'));
      setShowLoginBackendConfig(true);
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    checkStatus(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadAll = useCallback(
    async (activeToken: string, search = '') => {
      setLoadingData(true);
      try {
        const [dash, uRes, lRes] = await Promise.all([
          adminDashboardApi(activeToken),
          adminUsersApi(activeToken, search),
          adminLogsApi(activeToken),
        ]);
        setDashboard(dash);
        setSettingsDraft(dash.settings);
        setBackendUrlDraft(getStoredBackendApiUrl() || dash.settings.backendApiUrl || getEnvBackendApiUrl());
        setBackendUrlSource(getBackendApiUrlSource());
        setUsers(uRes.users);
        setSystemLogs(lRes.systemLogs);
        setAuditLogs(lRes.adminAuditLogs);
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status === 401) {
          setToken(null);
          setAuthError('Your admin session expired. Please sign in again.');
        }
      } finally {
        setLoadingData(false);
      }
    },
    []
  );

  useEffect(() => {
    if (token) loadAll(token, userSearch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (password.length < 6) {
      setAuthError('Admin password must be at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await adminBootstrapApi(password);
      setSetupRequired(false);
      setToken(res.token);
      setExpiresAt(res.expiresAt);
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Setup failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await adminLoginApi(password);
      setToken(res.token);
      setExpiresAt(res.expiresAt);
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    if (token) await adminLogoutApi(token).catch(() => {});
    setToken(null);
    setExpiresAt(null);
    setDashboard(null);
  };

  const handleSaveSettings = async (patch: Record<string, unknown>, message = 'Settings saved.') => {
    if (!token) return;
    try {
      const res = await adminPatchSettingsApi(token, patch);
      setSettingsDraft(res.settings);
      setSaveNotice(message);
      setTimeout(() => setSaveNotice(null), 2000);
      onSettingsChanged();
      loadAll(token, userSearch);
    } catch (err) {
      setSaveNotice(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleSaveBackendUrl = async () => {
    setBackendUrlMsg(null);
    const saved = setStoredBackendApiUrl(backendUrlDraft);
    if (saved.error) {
      setBackendUrlMsg({ ok: false, text: saved.error });
      return;
    }
    setBackendUrlDraft(saved.url);
    setBackendUrlSource(getBackendApiUrlSource());
    onSettingsChanged();

    if (token) {
      try {
        const res = await adminPatchSettingsApi(token, { backendApiUrl: saved.url });
        setSettingsDraft(res.settings);
        setBackendUrlMsg({
          ok: true,
          text: saved.url
            ? `Backend API URL saved and synced: ${saved.url}`
            : 'Custom Backend API URL cleared. Using build default / same origin.',
        });
      } catch (err) {
        setBackendUrlMsg({
          ok: true,
          text: saved.url
            ? `Saved locally (${saved.url}), but syncing to server failed: ${formatApiError(err)}`
            : 'Cleared locally. Server sync failed.',
        });
      }
    } else {
      setAuthError(null);
      setBackendUrlMsg({
        ok: true,
        text: saved.url
          ? `Backend API URL saved: ${saved.url}. Re-checking admin endpoint...`
          : 'Cleared custom Backend API URL. Re-checking default endpoint...',
      });
      await checkStatus(null);
    }
  };

  const handleResetBackendUrl = async () => {
    setBackendUrlMsg(null);
    setStoredBackendApiUrl('');
    const fallback = getEnvBackendApiUrl();
    setBackendUrlDraft(fallback);
    setBackendUrlSource(getBackendApiUrlSource());
    onSettingsChanged();
    if (token) {
      try {
        const res = await adminPatchSettingsApi(token, { backendApiUrl: '' });
        setSettingsDraft(res.settings);
      } catch {
        // local reset already succeeded
      }
    } else {
      await checkStatus(null);
    }
    setBackendUrlMsg({
      ok: true,
      text: fallback
        ? `Reset to build env default (${fallback}).`
        : 'Reset to same-origin default.',
    });
  };

  const handleTestBackendUrl = async () => {
    setTestingBackend(true);
    setBackendUrlMsg(null);
    try {
      const target = backendUrlDraft.trim();
      const health = await testBackendHealthApi(target || undefined);
      if (!health.geminiConfigured) {
        setBackendUrlMsg({
          ok: false,
          text: `Connected (${health.status}), but GEMINI_API_KEY is NOT configured on that backend server. Set GEMINI_API_KEY in that server's environment variables before using AI chat/voice.`,
        });
      } else {
        setBackendUrlMsg({
          ok: true,
          text: `Connected successfully (${health.status}) · Model: ${health.defaultModel} · Gemini key: Configured on server`,
        });
      }
    } catch (err) {
      setBackendUrlMsg({
        ok: false,
        text: formatApiError(err, 'Could not connect to Backend API URL.'),
      });
    } finally {
      setTestingBackend(false);
    }
  };

  const handleUserAction = async (
    uid: string,
    patch: { status?: 'active' | 'suspended'; dailyQuota?: number; role?: 'user' | 'admin' }
  ) => {
    if (!token) return;
    try {
      await adminPatchUserApi(token, uid, patch);
      const uRes = await adminUsersApi(token, userSearch);
      setUsers(uRes.users);
      setSaveNotice('User updated.');
      setTimeout(() => setSaveNotice(null), 1600);
    } catch (err) {
      setSaveNotice(err instanceof Error ? err.message : 'Failed to update user.');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setPassMsg(null);
    try {
      await adminChangePasswordApi(token, curPass, newPass);
      setCurPass('');
      setNewPass('');
      setPassMsg({ ok: true, text: 'Admin password updated and other sessions revoked.' });
    } catch (err) {
      setPassMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Could not change password.',
      });
    }
  };

  if (checkingStatus) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-slate-500">
        Verifying admin access...
      </div>
    );
  }

  // First-Run Setup or Login Gate
  if (!token) {
    return (
      <div className="h-full overflow-y-auto overscroll-contain">
        <div className="flex min-h-full items-center justify-center px-4 py-10 pb-24 lg:pb-10">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 dark:border-slate-800 dark:bg-slate-900/80">
          <button
            type="button"
            onClick={onBack}
            className="mb-5 flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to MOHIT</span>
          </button>

          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
              {setupRequired ? <ShieldCheck className="h-5 w-5" /> : <Lock className="h-5 w-5" />}
            </div>
            <div>
              <h1 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                {setupRequired ? 'Set Up Admin Password' : 'Admin Panel Sign In'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                MOHIT AI SYSTEM · Protected Management Console
              </p>
            </div>
          </div>

          {setupRequired ? (
            <form onSubmit={handleBootstrap} className="space-y-4">
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                No admin password is configured yet. Create your initial admin password now — it will be securely hashed (scrypt) on the backend and this setup screen will permanently lock.
              </p>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  New Admin Password
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter admin password (e.g. 43214321 or stronger)"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Confirm Password
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
                />
              </div>
              {authError && (
                <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300">
                  {authError}
                </p>
              )}
              <button
                type="submit"
                disabled={authBusy}
                className="min-h-[44px] w-full rounded-xl bg-sky-600 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950"
              >
                {authBusy ? 'Saving...' : 'Claim Admin Access'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Admin Password
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your admin password"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
                />
              </div>
              {authError && (
                <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300">
                  {authError}
                </p>
              )}
              <button
                type="submit"
                disabled={authBusy}
                className="min-h-[44px] w-full rounded-xl bg-sky-600 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950"
              >
                {authBusy ? 'Verifying...' : 'Sign In'}
              </button>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Authenticates against{' '}
                <code className="rounded bg-black/5 px-1 font-mono dark:bg-white/10">
                  {getEffectiveBackendApiUrl() || getAppOrigin() || 'same-origin'}
                </code>{' '}
                with password hashing, 5-attempt lockout, and expiring session tokens.
              </p>
            </form>
          )}

          {/* Collapsible pre-login Backend API URL editor for fresh APK / static hosts */}
          <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowLoginBackendConfig((v) => !v)}
              className="flex w-full items-center justify-between text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
            >
              <span className="flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5 text-sky-500" />
                <span>Backend API URL</span>
              </span>
              {showLoginBackendConfig ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
            {showLoginBackendConfig && (
              <div className="mt-3 space-y-2.5">
                <input
                  type="url"
                  value={backendUrlDraft}
                  onChange={(e) => setBackendUrlDraft(e.target.value)}
                  placeholder="https://your-backend.example.com"
                  spellCheck={false}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-xs font-mono focus:border-sky-500 focus:outline-none dark:border-slate-700"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveBackendUrl}
                    className="rounded-lg bg-sky-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
                  >
                    Save URL
                  </button>
                  <button
                    type="button"
                    onClick={handleTestBackendUrl}
                    disabled={testingBackend}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {testingBackend ? 'Testing...' : 'Test'}
                  </button>
                  <button
                    type="button"
                    onClick={handleResetBackendUrl}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
                  >
                    Reset
                  </button>
                </div>
                {getAppOrigin() && (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-[10px] text-slate-600 dark:bg-slate-800/80 dark:text-slate-300">
                    <span className="min-w-0 truncate font-mono">
                      CORS origin: {getAppOrigin()}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyOrigin}
                      className="inline-flex shrink-0 items-center gap-1 font-medium text-sky-600 hover:underline dark:text-sky-400"
                    >
                      {copiedOrigin ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedOrigin ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                )}
                {backendUrlMsg && (
                  <p
                    className={`rounded-lg px-2.5 py-1.5 text-[11px] ${
                      backendUrlMsg.ok
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'bg-red-500/10 text-red-600 dark:text-red-300'
                    }`}
                  >
                    {backendUrlMsg.text}
                  </p>
                )}
              </div>
            )}
          </div>
          </div>
        </div>
      </div>
    );
  }

  const maxDaily = Math.max(1, ...(dashboard?.dailySeries.map((d) => d.requests) || [1]));

  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      <div className="mx-auto max-w-7xl px-4 py-6 pb-24 md:px-6 lg:pb-12">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="mb-1.5 flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Return to Assistant</span>
          </button>
          <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
            Admin Control Center
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Status: {dashboard?.kpis.appStatus || 'operational'} · Version{' '}
            {dashboard?.settings.appVersion || '2.0.0'}
            {expiresAt
              ? ` · Session expires ${new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadAll(token, userSearch)}
            className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingData ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-500/20 dark:text-red-300"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {saveNotice && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-xs font-medium text-sky-700 dark:text-sky-300">
          <Check className="h-4 w-4" />
          <span>{saveNotice}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="mb-6 flex flex-wrap gap-1.5 overflow-x-auto pb-1">
        {[
          { id: 'overview', label: 'Overview', icon: BarChart3 },
          { id: 'users', label: 'Users', icon: Users },
          { id: 'ai', label: 'AI Models', icon: Cpu },
          { id: 'app', label: 'App Controls', icon: Sliders },
          { id: 'logs', label: 'Logs & Audit', icon: ScrollText },
          { id: 'security', label: 'Security', icon: KeyRound },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as AdminTab)}
              className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition ${
                tab === t.id
                  ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* OVERVIEW */}
      {tab === 'overview' && dashboard && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              { label: 'Registered Users', value: dashboard.kpis.totalUsers },
              { label: 'Active Users (7d)', value: dashboard.kpis.activeUsers },
              { label: 'Total Conversations', value: dashboard.kpis.totalConversations },
              { label: 'Requests Today', value: dashboard.kpis.requestsToday },
              { label: 'Total AI Requests', value: dashboard.kpis.totalRequests },
              { label: 'Errors Today', value: dashboard.kpis.errorsToday },
              { label: 'Est. API Cost (USD)', value: `$${dashboard.kpis.estimatedCostUsd.toFixed(4)}` },
              { label: 'Server Uptime', value: formatUptime(dashboard.kpis.uptimeSeconds) },
            ].map((k) => (
              <div
                key={k.label}
                className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900/60"
              >
                <p className="text-xs text-slate-500 dark:text-slate-400">{k.label}</p>
                <p className="mt-1.5 font-display text-2xl font-semibold text-slate-900 tabular-nums dark:text-white">
                  {k.value}
                </p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* 14-day bar chart */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-8">
              <h3 className="mb-4 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Daily AI Requests (Last 14 Days)
              </h3>
              <div className="flex h-44 items-end gap-2">
                {dashboard.dailySeries.map((day) => {
                  const pct = Math.max(4, Math.round((day.requests / maxDaily) * 100));
                  return (
                    <div key={day.date} className="flex flex-1 flex-col items-center gap-1.5">
                      <span className="text-[10px] text-slate-400 tabular-nums">{day.requests}</span>
                      <div className="relative flex h-28 w-full items-end overflow-hidden rounded-md bg-slate-100 dark:bg-slate-800/60">
                        <div
                          className="w-full rounded-md bg-sky-500 transition-all"
                          style={{ height: `${pct}%` }}
                          title={`${day.date}: ${day.requests} requests, ${day.errors} errors`}
                        />
                      </div>
                      <span className="text-[10px] text-slate-500 tabular-nums">
                        {day.date.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Feature usage */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-4">
              <h3 className="mb-4 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Usage by Feature
              </h3>
              {dashboard.featureUsage.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-500">No API requests recorded yet.</p>
              ) : (
                <div className="space-y-3">
                  {dashboard.featureUsage.map((f) => {
                    const pct = Math.round(
                      (f.count / Math.max(1, dashboard.kpis.totalRequests)) * 100
                    );
                    return (
                      <div key={f.feature}>
                        <div className="mb-1 flex justify-between text-xs">
                          <span className="capitalize text-slate-700 dark:text-slate-300">
                            {f.feature}
                          </span>
                          <span className="font-mono text-slate-500 tabular-nums">
                            {f.count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <div className="h-full rounded-full bg-sky-500" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {dashboard.recentErrors.length > 0 && (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-5">
              <div className="mb-3 flex items-center gap-2 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-4 w-4" />
                <h3 className="font-display text-sm font-semibold">Recent API Errors</h3>
              </div>
              <div className="space-y-2 text-xs">
                {dashboard.recentErrors.map((e) => (
                  <div
                    key={e.id}
                    className="flex flex-col justify-between gap-1 border-b border-amber-500/15 pb-2 last:border-b-0 sm:flex-row"
                  >
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {e.source}: {e.message}
                    </span>
                    <span className="shrink-0 font-mono text-slate-500 tabular-nums">
                      {new Date(e.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* USERS */}
      {tab === 'users' && (
        <div className="space-y-4">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadAll(token, userSearch)}
                placeholder="Search users by name, email, or ID..."
                className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <button
              type="button"
              onClick={() => loadAll(token, userSearch)}
              className="rounded-xl bg-sky-600 px-4 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
            >
              Search
            </button>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/60">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">User</th>
                  <th className="px-4 py-3 font-medium">Role</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Today / Quota</th>
                  <th className="px-4 py-3 font-medium text-right">Total</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                      No registered users found yet. Users appear here once they sign in.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => (
                    <tr key={u.uid} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900 dark:text-slate-100">{u.displayName}</p>
                        <p className="text-[11px] text-slate-500">{u.email}</p>
                      </td>
                      <td className="px-4 py-3 capitalize text-slate-700 dark:text-slate-300">
                        {u.role}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-medium ${
                            u.status === 'active'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {u.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {u.requestsToday} / {u.dailyQuota}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {u.totalRequests}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            handleUserAction(u.uid, {
                              status: u.status === 'active' ? 'suspended' : 'active',
                            })
                          }
                          className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                            u.status === 'active'
                              ? 'border-red-500/30 text-red-600 hover:bg-red-500/10 dark:text-red-300'
                              : 'border-emerald-500/30 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-300'
                          }`}
                        >
                          {u.status === 'active' ? 'Suspend' : 'Reactivate'}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-500">
            Privacy guarantee: private user conversation contents are never exposed in the Admin Panel.
          </p>
        </div>
      )}

      {/* AI MODELS & FEATURES */}
      {tab === 'ai' && settingsDraft && (
        <div className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Primary Chat & Reasoning Model
              </label>
              <select
                value={settingsDraft.defaultModel}
                onChange={(e) => setSettingsDraft({ ...settingsDraft, defaultModel: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Fast default, free-tier ready)</option>
                <option value="gemini-helium">gemini-helium (Deep thinking, slower)</option>
                <option value="gemini-4-neon">gemini-4-neon (Advanced reasoning & coding, paid)</option>
                <option value="gemini-4-carbon">gemini-4-carbon (Deepest reasoning, paid)</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Image Generation Model
              </label>
              <select
                value={settingsDraft.imageModel}
                onChange={(e) => setSettingsDraft({ ...settingsDraft, imageModel: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="gemini-3.1-flash-lite-image">gemini-3.1-flash-lite-image</option>
                <option value="gemini-nano-banana-3">gemini-nano-banana-3 (High quality 1K-4K)</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Default Assistant Tone
              </label>
              <select
                value={settingsDraft.responseTone}
                onChange={(e) => setSettingsDraft({ ...settingsDraft, responseTone: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="jarvis">JARVIS Executive</option>
                <option value="friendly">Friendly</option>
                <option value="professional">Professional</option>
                <option value="concise">Concise</option>
                <option value="teacher">Teacher</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Default Daily Request Quota
              </label>
              <input
                type="number"
                min={10}
                max={10000}
                value={settingsDraft.maxRequestsPerDay}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    maxRequestsPerDay: Number(e.target.value) || 200,
                  })
                }
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2.5 text-sm font-mono tabular-nums dark:border-slate-700"
              />
            </div>
          </div>

          <div>
            <h4 className="mb-3 text-xs font-semibold text-slate-700 dark:text-slate-300">
              Feature Availability
            </h4>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {Object.entries(settingsDraft.enabledFeatures).map(([key, enabled]) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-medium capitalize dark:border-slate-800"
                >
                  <span>{key}</span>
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        enabledFeatures: {
                          ...settingsDraft.enabledFeatures,
                          [key]: e.target.checked,
                        },
                      })
                    }
                    className="h-4 w-4 accent-sky-500"
                  />
                </label>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() =>
              handleSaveSettings(
                {
                  defaultModel: settingsDraft.defaultModel,
                  imageModel: settingsDraft.imageModel,
                  responseTone: settingsDraft.responseTone,
                  maxRequestsPerDay: settingsDraft.maxRequestsPerDay,
                  enabledFeatures: settingsDraft.enabledFeatures,
                },
                'AI model and feature settings updated.'
              )
            }
            className="rounded-xl bg-sky-600 px-5 py-2.5 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
          >
            Save AI Configuration
          </button>
        </div>
      )}

      {/* APP CONTROLS */}
      {tab === 'app' && settingsDraft && (
        <div className="space-y-6">
          {/* BACKEND API URL CONFIGURATION */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
                  <Globe className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-display text-sm font-semibold uppercase tracking-wide text-slate-900 dark:text-white">
                    Backend API URL
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    All AI chat, voice, code, search, image, document, and app-builder requests route exclusively through this backend server.
                  </p>
                </div>
              </div>
              <span className="rounded-md bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                Source:{' '}
                {backendUrlSource === 'admin'
                  ? 'Admin Saved'
                  : backendUrlSource === 'env'
                  ? 'Build Env (VITE_API_BASE_URL)'
                  : 'Same Origin'}
              </span>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Custom Backend Base URL (leave blank to use build default or same origin)
                </label>
                <input
                  type="url"
                  value={backendUrlDraft}
                  onChange={(e) => setBackendUrlDraft(e.target.value)}
                  placeholder="https://your-mohit-backend.run.app"
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 font-mono text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveBackendUrl}
                  className="flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Save Backend URL</span>
                </button>
                <button
                  type="button"
                  onClick={handleTestBackendUrl}
                  disabled={testingBackend}
                  className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${testingBackend ? 'animate-spin' : ''}`} />
                  <span>{testingBackend ? 'Testing Connection...' : 'Test Connection'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleResetBackendUrl}
                  className="flex items-center gap-1.5 rounded-xl border border-slate-300 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
              </div>

              {backendUrlMsg && (
                <p
                  className={`rounded-xl px-3.5 py-2.5 text-xs ${
                    backendUrlMsg.ok
                      ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300'
                  }`}
                >
                  {backendUrlMsg.text}
                </p>
              )}

              {getAppOrigin() && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-300">
                  <span className="min-w-0 break-all">
                    External backends (e.g. Render) must include this app origin in{' '}
                    <code className="rounded bg-black/5 px-1 font-mono dark:bg-white/10">CORS_ORIGINS</code>:{' '}
                    <code className="rounded bg-black/5 px-1 font-mono dark:bg-white/10">{getAppOrigin()}</code>
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyOrigin}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    {copiedOrigin ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedOrigin ? 'Copied' : 'Copy Origin'}</span>
                  </button>
                </div>
              )}

              <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                Your Gemini API key stays securely on this backend server (<code className="rounded bg-black/5 px-1 font-mono dark:bg-white/10">GEMINI_API_KEY</code>) and is never exposed in user settings or the browser bundle. Only <code className="rounded bg-black/5 px-1 font-mono dark:bg-white/10">http://</code> or <code className="rounded bg-black/5 px-1 font-mono dark:bg-white/10">https://</code> URLs are accepted.
              </p>
            </div>
          </div>

          {/* APPLICATION ACCESS CONTROL */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                    settingsDraft.applicationEnabled === false
                      ? 'bg-red-500/15 text-red-500'
                      : settingsDraft.maintenanceMode
                      ? 'bg-amber-500/15 text-amber-500'
                      : 'bg-emerald-500/15 text-emerald-500'
                  }`}
                >
                  <Power className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-display text-sm font-semibold uppercase tracking-wide text-slate-900 dark:text-white">
                    Application Access Control
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    All switches save immediately on the backend and are recorded in the Admin Activity Audit.
                  </p>
                </div>
              </div>
              <span
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold uppercase ${
                  settingsDraft.applicationEnabled === false
                    ? 'bg-red-500/15 text-red-600 dark:text-red-300'
                    : settingsDraft.maintenanceMode
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {settingsDraft.applicationEnabled === false
                  ? 'Application Offline'
                  : settingsDraft.maintenanceMode
                  ? 'Maintenance Active'
                  : 'Application Online'}
              </span>
            </div>

            {settingsDraft.applicationEnabled === false && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  <strong>Application is currently OFF for normal users.</strong> All user AI endpoints and new sessions are blocked on the backend. Authorized admins retain full access to this panel so you can turn the app back ON at any time.
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {[
                {
                  key: 'applicationEnabled',
                  label: 'Application Status',
                  desc: 'Master ON/OFF switch. When OFF, users see the offline screen and backend AI routes are blocked.',
                  value: settingsDraft.applicationEnabled !== false,
                  accent: 'emerald' as const,
                  dangerWhenOff: true,
                  onToggle: (next: boolean) =>
                    handleSaveSettings(
                      { applicationEnabled: next },
                      next ? 'Application turned ON for all users.' : 'Application turned OFF. Admins retain access.'
                    ),
                },
                {
                  key: 'maintenanceMode',
                  label: 'Maintenance Mode',
                  desc: 'Temporarily pauses AI requests for non-admin users while keeping the interface visible.',
                  value: Boolean(settingsDraft.maintenanceMode),
                  accent: 'amber' as const,
                  dangerWhenOff: false,
                  onToggle: (next: boolean) =>
                    handleSaveSettings(
                      { maintenanceMode: next },
                      next ? 'Maintenance mode enabled.' : 'Maintenance mode disabled.'
                    ),
                },
                {
                  key: 'newUserRegistration',
                  label: 'New User Registration',
                  desc: 'Allow or block new accounts from registering on the backend.',
                  value: settingsDraft.newUserRegistration !== false,
                  accent: 'sky' as const,
                  dangerWhenOff: false,
                  onToggle: (next: boolean) =>
                    handleSaveSettings(
                      { newUserRegistration: next },
                      next ? 'New user registration enabled.' : 'New user registration paused.'
                    ),
                },
                {
                  key: 'appBuilder',
                  label: 'AI App Builder',
                  desc: 'Enable or disable Android & Web app generation and editing.',
                  value: settingsDraft.enabledFeatures.appBuilder !== false,
                  accent: 'sky' as const,
                  dangerWhenOff: false,
                  onToggle: (next: boolean) =>
                    handleSaveSettings(
                      { enabledFeatures: { appBuilder: next } },
                      `AI App Builder turned ${next ? 'ON' : 'OFF'}.`
                    ),
                },
                {
                  key: 'voice',
                  label: 'Voice Assistant',
                  desc: 'Enable or disable real-time JARVIS voice mode and TTS/transcription routes.',
                  value: settingsDraft.enabledFeatures.voice !== false,
                  accent: 'sky' as const,
                  dangerWhenOff: false,
                  onToggle: (next: boolean) =>
                    handleSaveSettings(
                      { enabledFeatures: { voice: next } },
                      `Voice Assistant turned ${next ? 'ON' : 'OFF'}.`
                    ),
                },
                {
                  key: 'chat',
                  label: 'AI Chat',
                  desc: 'Enable or disable standard conversational chat responses.',
                  value: settingsDraft.enabledFeatures.chat !== false,
                  accent: 'sky' as const,
                  dangerWhenOff: false,
                  onToggle: (next: boolean) =>
                    handleSaveSettings(
                      { enabledFeatures: { chat: next } },
                      `AI Chat turned ${next ? 'ON' : 'OFF'}.`
                    ),
                },
                {
                  key: 'code',
                  label: 'Coding Assistant',
                  desc: 'Enable or disable the Coding Studio generation and debugging routes.',
                  value: settingsDraft.enabledFeatures.code !== false,
                  accent: 'sky' as const,
                  dangerWhenOff: false,
                  onToggle: (next: boolean) =>
                    handleSaveSettings(
                      { enabledFeatures: { code: next } },
                      `Coding Assistant turned ${next ? 'ON' : 'OFF'}.`
                    ),
                },
              ].map((ctrl) => {
                const isOffDanger = ctrl.dangerWhenOff && !ctrl.value;
                return (
                  <div
                    key={ctrl.key}
                    className={`flex items-center justify-between gap-4 rounded-xl border px-4 py-3.5 transition ${
                      isOffDanger
                        ? 'border-red-500/40 bg-red-500/5'
                        : ctrl.key === 'maintenanceMode' && ctrl.value
                        ? 'border-amber-500/40 bg-amber-500/5'
                        : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-900/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {ctrl.label}
                      </p>
                      <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                        {ctrl.desc}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={ctrl.value}
                      aria-label={`Toggle ${ctrl.label}`}
                      onClick={() => ctrl.onToggle(!ctrl.value)}
                      className={`relative inline-flex h-7 w-13 shrink-0 items-center rounded-full border transition ${
                        ctrl.value
                          ? ctrl.accent === 'emerald'
                            ? 'border-emerald-500 bg-emerald-500'
                            : ctrl.accent === 'amber'
                            ? 'border-amber-500 bg-amber-500'
                            : 'border-sky-500 bg-sky-500'
                          : isOffDanger
                          ? 'border-red-500/60 bg-red-500/30'
                          : 'border-slate-300 bg-slate-300 dark:border-slate-700 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                          ctrl.value ? 'translate-x-7' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Announcement & Version */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/60">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Custom Announcement / Maintenance Message (shown to users &amp; on offline screen)
              </label>
              <input
                type="text"
                value={settingsDraft.systemAnnouncement}
                onChange={(e) =>
                  setSettingsDraft({ ...settingsDraft, systemAnnouncement: e.target.value })
                }
                placeholder="e.g. Scheduled upgrade in progress — back shortly."
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm dark:border-slate-700"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Application Version
                </label>
                <input
                  type="text"
                  value={settingsDraft.appVersion}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, appVersion: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm font-mono dark:border-slate-700"
                />
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-[11px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                <p className="font-semibold text-slate-800 dark:text-slate-200">Emergency Recovery</p>
                <p className="mt-0.5">
                  If you ever forget the admin password while the app is OFF, set{' '}
                  <code className="rounded bg-black/10 px-1 font-mono dark:bg-white/10">
                    ADMIN_PASSCODE
                  </code>{' '}
                  in Settings → Secrets to regain immediate Admin Panel access.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                handleSaveSettings(
                  {
                    systemAnnouncement: settingsDraft.systemAnnouncement,
                    appVersion: settingsDraft.appVersion,
                  },
                  'Announcement and version saved.'
                )
              }
              className="rounded-xl bg-sky-600 px-5 py-2.5 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
            >
              Save Announcement &amp; Version
            </button>
          </div>
        </div>
      )}

      {/* LOGS & AUDIT */}
      {tab === 'logs' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
            <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              System Logs ({systemLogs.length})
            </h3>
            <div className="max-h-96 space-y-2 overflow-y-auto font-mono text-[11px]">
              {systemLogs.length === 0 ? (
                <p className="py-8 text-center text-slate-500">No logs yet.</p>
              ) : (
                systemLogs.map((l) => (
                  <div
                    key={l.id}
                    className="border-b border-slate-100 pb-2 last:border-b-0 dark:border-slate-800"
                  >
                    <span
                      className={`font-semibold uppercase ${
                        l.level === 'error'
                          ? 'text-red-500'
                          : l.level === 'warn'
                          ? 'text-amber-500'
                          : 'text-sky-500'
                      }`}
                    >
                      {l.level}
                    </span>{' '}
                    <span className="text-slate-400">
                      {new Date(l.timestamp).toLocaleTimeString()} [{l.source}]
                    </span>
                    <p className="mt-0.5 text-slate-700 dark:text-slate-300">{l.message}</p>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
            <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Admin Activity Audit ({auditLogs.length})
            </h3>
            <div className="max-h-96 space-y-2 overflow-y-auto font-mono text-[11px]">
              {auditLogs.length === 0 ? (
                <p className="py-8 text-center text-slate-500">No admin actions recorded yet.</p>
              ) : (
                auditLogs.map((a) => (
                  <div
                    key={a.id}
                    className="border-b border-slate-100 pb-2 last:border-b-0 dark:border-slate-800"
                  >
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {a.action}
                    </span>{' '}
                    <span className="text-slate-400">
                      {new Date(a.timestamp).toLocaleTimeString()} · {a.ip}
                    </span>
                    <p className="mt-0.5 text-slate-600 dark:text-slate-400">{a.details}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECURITY */}
      {tab === 'security' && (
        <div className="max-w-lg rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/60">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Change Admin Password
          </h3>
          {envOverride ? (
            <p className="mt-2 text-xs text-amber-600 dark:text-amber-300">
              Your admin password is currently controlled by the server environment secret{' '}
              <span className="font-mono">ADMIN_PASSCODE</span>. Update it in Settings &gt; Secrets to change it.
            </p>
          ) : (
            <form onSubmit={handleChangePassword} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Current Password
                </label>
                <input
                  type="password"
                  required
                  value={curPass}
                  onChange={(e) => setCurPass(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm dark:border-slate-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  New Password (minimum 8 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm dark:border-slate-700"
                />
              </div>
              {passMsg && (
                <p
                  className={`rounded-lg px-3 py-2 text-xs ${
                    passMsg.ok
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                      : 'bg-red-500/10 text-red-600 dark:text-red-300'
                  }`}
                >
                  {passMsg.text}
                </p>
              )}
              <button
                type="submit"
                className="rounded-xl bg-sky-600 px-5 py-2.5 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
              >
                Update Password
              </button>
            </form>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
