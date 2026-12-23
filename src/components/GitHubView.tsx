import React, { useState, useEffect, useCallback } from 'react';
import {
  GitBranch,
  KeyRound,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  UploadCloud,
  Play,
  Download,
  ExternalLink,
  Terminal,
  History,
  Lock,
  Trash2,
  Package,
  ShieldCheck,
  Loader2,
  Unlink,
  Clock,
  Tag,
} from 'lucide-react';
import {
  adminStatusApi,
  adminBootstrapApi,
  adminLoginApi,
  githubGetConfigApi,
  githubSaveConfigApi,
  githubDisconnectApi,
  githubTestConnectionApi,
  githubPushSourceApi,
  githubTriggerBuildApi,
  githubListRunsApi,
  githubGetRunLogsApi,
  githubListReleasesApi,
  githubUploadApkApi,
  listAppProjectsApi,
} from '../lib/api';
import type {
  AppProject,
  GitHubBuildType,
  GitHubPublicConfig,
  GitHubPushResult,
  GitHubRelease,
  GitHubRunLogs,
  GitHubTestResult,
  GitHubWorkflowRun,
} from '../types';

type GitHubTab = 'pipeline' | 'runs' | 'releases' | 'history';

function safeExternalHttpsUrl(raw?: string | null): string | null {
  if (!raw) return null;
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

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function GitHubView({
  userId,
  adminToken,
  onAdminTokenChange,
}: {
  userId?: string;
  adminToken: string | null;
  onAdminTokenChange: (token: string | null) => void;
}) {
  // Admin unlock state (reuses server-verified Bearer token in React memory)
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [envOverride, setEnvOverride] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Dashboard state
  const [tab, setTab] = useState<GitHubTab>('pipeline');
  const [config, setConfig] = useState<GitHubPublicConfig | null>(null);
  const [runs, setRuns] = useState<GitHubWorkflowRun[]>([]);
  const [releases, setReleases] = useState<GitHubRelease[]>([]);
  const [projects, setProjects] = useState<AppProject[]>([]);

  // Form drafts
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [patInput, setPatInput] = useState('');
  const [versionName, setVersionName] = useState('1.0.0');
  const [buildType, setBuildType] = useState<GitHubBuildType>('debug');
  const [appUrl, setAppUrl] = useState('');
  const [publishRelease, setPublishRelease] = useState(true);
  const [pushSource, setPushSource] = useState<'mohit-system' | 'app-project'>('mohit-system');
  const [selectedProjectId, setSelectedProjectId] = useState('');

  // Status / busy states
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<GitHubTestResult | null>(null);
  const [pushResult, setPushResult] = useState<GitHubPushResult | null>(null);
  const [activeRunLogs, setActiveRunLogs] = useState<GitHubRunLogs | null>(null);
  const [loadingLogsId, setLoadingLogsId] = useState<number | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  // Verify admin session status
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const s = await adminStatusApi(adminToken);
        if (!active) return;
        setSetupRequired(s.setupRequired);
        setEnvOverride(s.envOverride);
        if (!s.authenticated && adminToken) {
          onAdminTokenChange(null);
        }
      } catch {
        // Ignore transient offline error
      } finally {
        if (active) setCheckingAuth(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [adminToken, onAdminTokenChange]);

  const loadConfig = useCallback(async (tok: string) => {
    const cfg = await githubGetConfigApi(tok);
    setConfig(cfg);
    setOwner(cfg.owner || '');
    setRepo(cfg.repo || '');
    setBranch(cfg.branch || 'main');
    setVersionName(cfg.defaultVersion || '1.0.0');
    setBuildType(cfg.defaultBuildType || 'debug');
    return cfg;
  }, []);

  const refreshLiveGitHubData = useCallback(async (tok: string) => {
    const [runsRes, relRes] = await Promise.allSettled([
      githubListRunsApi(tok),
      githubListReleasesApi(tok),
    ]);
    if (runsRes.status === 'fulfilled') setRuns(runsRes.value.runs);
    if (relRes.status === 'fulfilled') setReleases(relRes.value.releases);
  }, []);

  useEffect(() => {
    if (!adminToken) return;
    let active = true;
    (async () => {
      try {
        const cfg = await loadConfig(adminToken);
        if (!active) return;
        const projRes = await listAppProjectsApi(userId).catch(() => ({ projects: [] }));
        if (!active) return;
        setProjects(projRes.projects);
        if (projRes.projects.length > 0 && !selectedProjectId) {
          setSelectedProjectId(projRes.projects[0].id);
        }
        if (cfg.configured) {
          await refreshLiveGitHubData(adminToken);
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to load GitHub CI/CD settings.');
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminToken, userId]);

  // Auto-poll workflow runs while any run is queued or in_progress
  useEffect(() => {
    if (!adminToken || !config?.configured) return;
    const hasActiveRun = runs.some((r) => r.status === 'queued' || r.status === 'in_progress');
    if (!hasActiveRun) return;
    const timer = window.setInterval(() => {
      refreshLiveGitHubData(adminToken).catch(() => {});
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [adminToken, config?.configured, runs, refreshLiveGitHubData]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (setupRequired && password !== confirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = setupRequired
        ? await adminBootstrapApi(password)
        : await adminLoginApi(password);
      onAdminTokenChange(res.token);
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setError(null);
    setNotice(null);
    setBusyAction('save');
    try {
      const updated = await githubSaveConfigApi(adminToken, {
        owner: owner.trim(),
        repo: repo.trim(),
        branch: branch.trim() || 'main',
        ...(patInput.trim() ? { token: patInput.trim() } : {}),
        defaultVersion: versionName.trim() || '1.0.0',
        defaultBuildType: buildType,
      });
      setConfig(updated);
      setPatInput('');
      setTestResult(null);
      setNotice('GitHub configuration saved securely on the backend. Click "Test Connection" to verify access.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save GitHub settings.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearVaultToken = async () => {
    if (!adminToken || !config) return;
    setError(null);
    setNotice(null);
    setBusyAction('clear-token');
    try {
      const updated = await githubSaveConfigApi(adminToken, {
        owner: config.owner || owner.trim() || 'placeholder',
        repo: config.repo || repo.trim() || 'placeholder',
        branch: config.branch || branch.trim() || 'main',
        clearToken: true,
      });
      setConfig(updated);
      setTestResult(null);
      setNotice('Stored token removed from server vault.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove token.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    if (!adminToken) return;
    setError(null);
    setNotice(null);
    setBusyAction('disconnect');
    try {
      const updated = await githubDisconnectApi(adminToken);
      setConfig(updated);
      setOwner('');
      setRepo('');
      setBranch('main');
      setPatInput('');
      setRuns([]);
      setReleases([]);
      setTestResult(null);
      setPushResult(null);
      setConfirmDisconnect(false);
      setNotice('GitHub repository disconnected and stored credentials wiped.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestConnection = async () => {
    if (!adminToken) return;
    setError(null);
    setNotice(null);
    setBusyAction('test');
    try {
      const result = await githubTestConnectionApi(adminToken);
      setTestResult(result);
      await loadConfig(adminToken);
      await refreshLiveGitHubData(adminToken);
      setNotice(`Connected to ${result.repoFullName} as @${result.login}.`);
    } catch (err) {
      setTestResult(null);
      setError(err instanceof Error ? err.message : 'Connection test failed.');
      await loadConfig(adminToken).catch(() => {});
    } finally {
      setBusyAction(null);
    }
  };

  const handlePushSource = async () => {
    if (!adminToken) return;
    setError(null);
    setNotice(null);
    setPushResult(null);
    setBusyAction('push');
    try {
      const result = await githubPushSourceApi(adminToken, {
        source: pushSource,
        ...(pushSource === 'app-project' ? { projectId: selectedProjectId } : {}),
      });
      setPushResult(result);
      await loadConfig(adminToken);
      await refreshLiveGitHubData(adminToken);
      setNotice(
        `Pushed ${result.filesPushed} files + .github/workflows/build-android-apk.yml to ${result.branch} (${result.commitSha.slice(0, 7)}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Push failed.');
      await loadConfig(adminToken).catch(() => {});
    } finally {
      setBusyAction(null);
    }
  };

  const handleTriggerBuild = async () => {
    if (!adminToken) return;
    setError(null);
    setNotice(null);
    setBusyAction('build');
    try {
      const result = await githubTriggerBuildApi(adminToken, {
        buildType,
        versionName: versionName.trim() || '1.0.0',
        appUrl: appUrl.trim() || undefined,
        publishRelease,
      });
      await loadConfig(adminToken);
      await refreshLiveGitHubData(adminToken);
      setTab('runs');
      setNotice(
        `GitHub Actions ${result.buildType.toUpperCase()} APK build v${result.versionName} started on ${result.branch}. Progress refreshes automatically.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to trigger APK build.');
      await loadConfig(adminToken).catch(() => {});
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadApk = async () => {
    if (!adminToken) return;
    if (!selectedProjectId) {
      setError('Select an App Builder project first.');
      return;
    }
    setError(null);
    setNotice(null);
    setBusyAction('upload-apk');
    try {
      const result = await githubUploadApkApi(adminToken, {
        projectId: selectedProjectId,
        versionName: versionName.trim() || '1.0.0',
        buildType,
      });
      await loadConfig(adminToken);
      await refreshLiveGitHubData(adminToken);
      setTab('releases');
      setNotice(`Uploaded real APK ${result.assetName} to GitHub Release ${result.tagName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'APK upload failed.');
      await loadConfig(adminToken).catch(() => {});
    } finally {
      setBusyAction(null);
    }
  };

  const handleLoadRunLogs = async (runId: number) => {
    if (!adminToken) return;
    setLoadingLogsId(runId);
    setError(null);
    try {
      const logs = await githubGetRunLogsApi(adminToken, runId);
      setActiveRunLogs(logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load build logs.');
    } finally {
      setLoadingLogsId(null);
    }
  };

  const latestRelease = releases.find((r) => !r.draft) || null;
  const latestApkAsset = latestRelease?.assets.find((a) => a.isApk) || null;

  // Loading auth status
  if (checkingAuth) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-sky-500" />
      </div>
    );
  }

  // Protected unlock gate (shares Admin Panel session)
  if (!adminToken) {
    return (
      <div className="flex h-full items-center justify-center overflow-y-auto p-6">
        <form
          onSubmit={handleUnlock}
          className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-xl dark:border-slate-800 dark:bg-[#0B111E]"
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-500">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="mt-4 font-display text-xl font-semibold text-slate-900 dark:text-white">
            GitHub APK CI/CD
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            {setupRequired
              ? 'Create your admin password once to protect your encrypted GitHub Personal Access Token and CI/CD pipeline.'
              : envOverride
              ? 'Enter your ADMIN_PASSCODE to manage GitHub repository connections, Actions builds, and releases.'
              : 'Enter your admin password to manage GitHub repository connections, Actions builds, and releases.'}
          </p>

          <div className="mt-5 space-y-3">
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={setupRequired ? 'Create admin password (min 6 chars)' : 'Admin password'}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            {setupRequired && (
              <input
                type="password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm admin password"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            )}
            {authError && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
                {authError}
              </div>
            )}
            <button
              type="submit"
              disabled={authBusy}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950"
            >
              {authBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              <span>{setupRequired ? 'Create Password & Unlock' : 'Unlock GitHub CI/CD'}</span>
            </button>
          </div>
        </form>
      </div>
    );
  }

  const connectionTone = config?.connected
    ? 'emerald'
    : config?.lastTestOk === false
    ? 'red'
    : config?.configured
    ? 'amber'
    : 'slate';

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-50 dark:bg-[#090D16]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3.5 dark:border-slate-800/80 dark:bg-[#0B111E]">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/12 text-sky-500">
            <GitBranch className="h-4 w-4" />
          </div>
          <div>
            <h1 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              GitHub APK Build &amp; Release CI/CD
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Compile real Android APKs with GitHub Actions &amp; publish directly to GitHub Releases
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
              connectionTone === 'emerald'
                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                : connectionTone === 'red'
                ? 'bg-red-500/12 text-red-600 dark:text-red-400'
                : connectionTone === 'amber'
                ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                connectionTone === 'emerald'
                  ? 'bg-emerald-500'
                  : connectionTone === 'red'
                  ? 'bg-red-500'
                  : connectionTone === 'amber'
                  ? 'bg-amber-500'
                  : 'bg-slate-400'
              }`}
            />
            {config?.connected
              ? `Connected · ${config.owner}/${config.repo}`
              : config?.lastTestOk === false
              ? 'Connection Error'
              : config?.configured
              ? 'Saved · Test Pending'
              : 'Not Connected'}
          </span>

          {config?.configured && (
            <button
              type="button"
              onClick={() => refreshLiveGitHubData(adminToken)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Refresh</span>
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-slate-200 bg-white px-5 dark:border-slate-800/80 dark:bg-[#0B111E]">
        {(
          [
            { id: 'pipeline', label: 'Setup & Pipeline', icon: GitBranch },
            { id: 'runs', label: `Build Logs (${runs.length})`, icon: Terminal },
            { id: 'releases', label: `Releases (${releases.length})`, icon: Package },
            { id: 'history', label: `History (${config?.history.length || 0})`, icon: History },
          ] as Array<{ id: GitHubTab; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium transition ${
                active
                  ? 'border-sky-500 text-sky-600 dark:text-sky-400'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-5xl space-y-5">
          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-600 dark:text-red-300">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1 break-words">{error}</div>
              <button type="button" onClick={() => setError(null)} className="text-[11px] opacity-70 hover:opacity-100">
                Dismiss
              </button>
            </div>
          )}

          {notice && (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1 break-words">{notice}</div>
              <button type="button" onClick={() => setNotice(null)} className="text-[11px] opacity-70 hover:opacity-100">
                Dismiss
              </button>
            </div>
          )}

          {/* Latest Release Banner */}
          {latestRelease && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <Tag className="h-4 w-4 text-emerald-500" />
                  <span className="text-xs font-semibold text-slate-900 dark:text-white">
                    Latest Release: {latestRelease.name}
                  </span>
                  <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                    {latestRelease.tagName}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Published {formatDateTime(latestRelease.publishedAt || latestRelease.createdAt)}
                  {latestApkAsset ? ` · ${latestApkAsset.name} (${formatBytes(latestApkAsset.size)})` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {latestApkAsset && safeExternalHttpsUrl(latestApkAsset.browserDownloadUrl) && (
                  <a
                    href={safeExternalHttpsUrl(latestApkAsset.browserDownloadUrl)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download APK</span>
                  </a>
                )}
                {safeExternalHttpsUrl(latestRelease.htmlUrl) && (
                  <a
                    href={safeExternalHttpsUrl(latestRelease.htmlUrl)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Release</span>
                  </a>
                )}
              </div>
            </div>
          )}

          {/* TAB: PIPELINE */}
          {tab === 'pipeline' && (
            <div className="grid gap-5 lg:grid-cols-2">
              {/* 1. Connect GitHub */}
              <form
                onSubmit={handleSaveConfig}
                className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0B111E]"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-sky-500" />
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      1. Connect GitHub Repository
                    </h2>
                  </div>
                  {config?.owner && (
                    <button
                      type="button"
                      onClick={() => setConfirmDisconnect(true)}
                      className="inline-flex items-center gap-1 text-[11px] text-red-500 hover:text-red-400"
                    >
                      <Unlink className="h-3 w-3" />
                      <span>Disconnect</span>
                    </button>
                  )}
                </div>

                {confirmDisconnect && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-[11px] text-red-500">
                    <span>Remove saved repo and wipe stored token?</span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnect(false)}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-slate-600 dark:border-slate-600 dark:text-slate-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleDisconnect}
                        disabled={busyAction === 'disconnect'}
                        className="rounded-lg bg-red-600 px-2 py-1 font-medium text-white"
                      >
                        Confirm
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    <span>Repository Owner</span>
                    <input
                      type="text"
                      required
                      value={owner}
                      onChange={(e) => setOwner(e.target.value)}
                      placeholder="e.g. mohidmondal"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-normal text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>
                  <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    <span>Repository Name</span>
                    <input
                      type="text"
                      required
                      value={repo}
                      onChange={(e) => setRepo(e.target.value)}
                      placeholder="e.g. mohit-ai-system"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-normal text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  <span>Branch</span>
                  <input
                    type="text"
                    required
                    value={branch}
                    onChange={(e) => setBranch(e.target.value)}
                    placeholder="main"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-normal text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </label>

                <label className="block space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  <div className="flex items-center justify-between">
                    <span>GitHub Personal Access Token (Encrypted on Server)</span>
                    {config?.tokenSource !== 'none' && config?.tokenHint && (
                      <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        Saved ({config.tokenSource === 'env' ? 'Secret' : 'Vault'}: {config.tokenHint})
                      </span>
                    )}
                  </div>
                  <input
                    type="password"
                    value={patInput}
                    onChange={(e) => setPatInput(e.target.value)}
                    placeholder={
                      config?.tokenSource !== 'none'
                        ? 'Leave blank to keep existing token, or paste new token'
                        : 'github_pat_... or ghp_...'
                    }
                    autoComplete="off"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs font-normal text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  <p className="pt-0.5 text-[10px] font-normal leading-relaxed text-slate-500 dark:text-slate-400">
                    Minimum permissions: <strong>Contents (Read &amp; Write)</strong>,{' '}
                    <strong>Actions (Read &amp; Write)</strong>, and <strong>Workflows (Read &amp; Write)</strong>{' '}
                    (or classic <code className="font-mono">repo</code> + <code className="font-mono">workflow</code>).
                    Your token is encrypted with AES-256-GCM on the server and never sent back to the browser.
                  </p>
                </label>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={busyAction === 'save'}
                    className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950"
                  >
                    {busyAction === 'save' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    )}
                    <span>Connect GitHub</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={!config?.configured || busyAction === 'test'}
                    className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {busyAction === 'test' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>Test Connection</span>
                  </button>

                  {config?.tokenSource === 'vault' && (
                    <button
                      type="button"
                      onClick={handleClearVaultToken}
                      disabled={busyAction === 'clear-token'}
                      className="inline-flex min-h-[38px] items-center justify-center rounded-xl border border-slate-300 px-2.5 text-slate-500 hover:text-red-500 dark:border-slate-700"
                      title="Remove vault token"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {testResult && (
                  <div className="space-y-1.5 rounded-xl border border-emerald-500/25 bg-emerald-500/8 p-3 text-[11px]">
                    <div className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Verified @{testResult.login} → {testResult.repoFullName}</span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">
                      Visibility: {testResult.repoPrivate ? 'Private' : 'Public'} · Push:{' '}
                      {testResult.canPush ? 'Allowed' : 'Read-only'} · Workflow:{' '}
                      {testResult.workflowPresent ? 'Installed' : 'Not pushed yet'}
                    </div>
                    {testResult.warnings.length > 0 && (
                      <ul className="space-y-1 pt-1 text-amber-600 dark:text-amber-400">
                        {testResult.warnings.map((w, i) => (
                          <li key={i} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                            <span>{w}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {!testResult && config?.lastTestError && (
                  <div className="rounded-xl border border-red-500/25 bg-red-500/8 p-3 text-[11px] text-red-600 dark:text-red-300">
                    {config.lastTestError}
                  </div>
                )}
              </form>

              {/* 2. Push, Build & Upload */}
              <div className="space-y-4">
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0B111E]">
                  <div className="flex items-center gap-2">
                    <UploadCloud className="h-4 w-4 text-sky-500" />
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      2. Push Source Code &amp; Workflow
                    </h2>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPushSource('mohit-system')}
                      className={`rounded-xl border px-3 py-2 text-left text-xs font-medium transition ${
                        pushSource === 'mohit-system'
                          ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                          : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-400'
                      }`}
                    >
                      MOHIT AI SYSTEM
                      <span className="block text-[10px] font-normal opacity-80">Full app + Capacitor CI</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPushSource('app-project')}
                      className={`rounded-xl border px-3 py-2 text-left text-xs font-medium transition ${
                        pushSource === 'app-project'
                          ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                          : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-400'
                      }`}
                    >
                      App Builder Project
                      <span className="block text-[10px] font-normal opacity-80">
                        {projects.length} saved project{projects.length === 1 ? '' : 's'}
                      </span>
                    </button>
                  </div>

                  {pushSource === 'app-project' && (
                    <select
                      value={selectedProjectId}
                      onChange={(e) => setSelectedProjectId(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    >
                      {projects.length === 0 ? (
                        <option value="">No saved App Builder projects</option>
                      ) : (
                        projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.platform})
                          </option>
                        ))
                      )}
                    </select>
                  )}

                  <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    Commits source files and <code className="font-mono">.github/workflows/build-android-apk.yml</code>{' '}
                    atomically. Secrets, <code className="font-mono">.env</code> files, keystores, and{' '}
                    <code className="font-mono">.mohit-data/</code> are automatically excluded.
                  </p>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handlePushSource}
                      disabled={
                        !config?.configured ||
                        busyAction === 'push' ||
                        (pushSource === 'app-project' && !selectedProjectId)
                      }
                      className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
                    >
                      {busyAction === 'push' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <UploadCloud className="h-3.5 w-3.5" />
                      )}
                      <span>{busyAction === 'push' ? 'Pushing...' : 'Push Source Code'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleUploadApk}
                      disabled={!config?.configured || !selectedProjectId || busyAction === 'upload-apk'}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      title="Upload an existing real server-compiled APK to GitHub Releases"
                    >
                      {busyAction === 'upload-apk' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Package className="h-3.5 w-3.5" />
                      )}
                      <span>Upload APK</span>
                    </button>
                  </div>

                  {pushResult && (
                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/8 p-3 text-[11px] text-emerald-700 dark:text-emerald-300">
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          Pushed <strong>{pushResult.filesPushed}</strong> files ({pushResult.commitSha.slice(0, 7)})
                        </span>
                        {safeExternalHttpsUrl(pushResult.commitUrl) && (
                          <a
                            href={safeExternalHttpsUrl(pushResult.commitUrl)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 underline"
                          >
                            View Commit <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                      {pushResult.skippedFiles.length > 0 && (
                        <p className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
                          Safely skipped {pushResult.skippedFiles.length} secret/excluded file(s).
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* 3. Trigger APK Build */}
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0B111E]">
                  <div className="flex items-center gap-2">
                    <Play className="h-4 w-4 text-emerald-500" />
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      3. Build APK &amp; Publish Release
                    </h2>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      <span>Build Variant</span>
                      <select
                        value={buildType}
                        onChange={(e) => setBuildType(e.target.value as GitHubBuildType)}
                        className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-normal text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      >
                        <option value="debug">Debug APK (Recommended)</option>
                        <option value="release">Release APK</option>
                      </select>
                    </label>
                    <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      <span>Version Number</span>
                      <input
                        type="text"
                        value={versionName}
                        onChange={(e) => setVersionName(e.target.value)}
                        placeholder="1.0.0"
                        className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs font-normal text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    <span>Live Backend HTTPS URL (Optional, for Capacitor APK)</span>
                    <input
                      type="url"
                      value={appUrl}
                      onChange={(e) => setAppUrl(e.target.value)}
                      placeholder="https://your-app.run.app (leave blank for offline bundle)"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-normal text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>

                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={publishRelease}
                      onChange={(e) => setPublishRelease(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 accent-sky-500"
                    />
                    <span>Automatically upload verified APK to GitHub Releases</span>
                  </label>

                  <button
                    type="button"
                    onClick={handleTriggerBuild}
                    disabled={!config?.configured || busyAction === 'build'}
                    className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {busyAction === 'build' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    <span>
                      {busyAction === 'build'
                        ? 'Dispatching GitHub Actions...'
                        : `Build ${buildType.toUpperCase()} APK (v${versionName || '1.0.0'})`}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB: RUNS & BUILD LOGS */}
          {tab === 'runs' && (
            <div className="space-y-4">
              {runs.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-[#0B111E] dark:text-slate-400">
                  No GitHub Actions workflow runs found yet. Push source code and click <strong>Build APK</strong> to start a real cloud build.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {runs.map((r) => {
                    const isActive = r.status === 'queued' || r.status === 'in_progress';
                    const ok = r.conclusion === 'success';
                    const failed = r.conclusion === 'failure' || r.conclusion === 'cancelled';
                    return (
                      <div
                        key={r.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0B111E]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {isActive ? (
                              <Loader2 className="h-4 w-4 animate-spin text-amber-500" />
                            ) : ok ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                            ) : failed ? (
                              <XCircle className="h-4 w-4 text-red-500" />
                            ) : (
                              <Clock className="h-4 w-4 text-slate-400" />
                            )}
                            <span className="text-xs font-semibold text-slate-900 dark:text-white">
                              #{r.runNumber} · {r.displayTitle || r.name}
                            </span>
                            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {r.headBranch} · {r.headSha.slice(0, 7)}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                            Status: {r.conclusion || r.status} · Triggered via {r.event} ·{' '}
                            {formatDateTime(r.createdAt)}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleLoadRunLogs(r.id)}
                            disabled={loadingLogsId === r.id}
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            {loadingLogsId === r.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Terminal className="h-3.5 w-3.5" />
                            )}
                            <span>Build Logs</span>
                          </button>
                          {safeExternalHttpsUrl(r.htmlUrl) && (
                            <a
                              href={safeExternalHttpsUrl(r.htmlUrl)!}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {activeRunLogs && (
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0B111E]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Job Logs (Run #{activeRunLogs.runId})
                    </h3>
                    <button
                      type="button"
                      onClick={() => setActiveRunLogs(null)}
                      className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                    >
                      Close
                    </button>
                  </div>
                  {activeRunLogs.jobs.map((job) => (
                    <div key={job.id} className="space-y-2">
                      <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
                        {job.name} — {job.conclusion || job.status}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {job.steps.map((s) => (
                          <span
                            key={s.number}
                            className={`rounded-md px-2 py-0.5 text-[10px] ${
                              s.conclusion === 'success'
                                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                                : s.conclusion === 'failure'
                                ? 'bg-red-500/12 text-red-600 dark:text-red-400'
                                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                            }`}
                          >
                            {s.number}. {s.name}
                          </span>
                        ))}
                      </div>
                      {job.logText && (
                        <pre className="max-h-96 overflow-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-slate-200">
                          {job.logText}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB: RELEASES */}
          {tab === 'releases' && (
            <div className="space-y-3">
              {releases.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-[#0B111E] dark:text-slate-400">
                  No GitHub Releases published yet. Once your GitHub Actions APK build completes, the release and direct APK download link will appear here automatically.
                </div>
              ) : (
                releases.map((rel) => (
                  <div
                    key={rel.id}
                    className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0B111E]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                            {rel.name}
                          </h3>
                          <span className="rounded-md bg-sky-500/12 px-2 py-0.5 font-mono text-[10px] text-sky-600 dark:text-sky-400">
                            {rel.tagName}
                          </span>
                          {rel.prerelease && (
                            <span className="rounded-md bg-amber-500/12 px-2 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                              Debug / Pre-release
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                          {formatDateTime(rel.publishedAt || rel.createdAt)}
                        </p>
                      </div>
                      {safeExternalHttpsUrl(rel.htmlUrl) && (
                        <a
                          href={safeExternalHttpsUrl(rel.htmlUrl)!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <span>View on GitHub</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>

                    {rel.body && (
                      <pre className="whitespace-pre-wrap rounded-xl bg-slate-50 p-3 font-sans text-[11px] leading-relaxed text-slate-600 dark:bg-slate-900/70 dark:text-slate-300">
                        {rel.body}
                      </pre>
                    )}

                    {rel.assets.length > 0 && (
                      <div className="space-y-1.5">
                        {rel.assets.map((asset) => (
                          <div
                            key={asset.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-mono text-xs font-medium text-slate-900 dark:text-white">
                                {asset.name}
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                {formatBytes(asset.size)} · {asset.downloadCount} download
                                {asset.downloadCount === 1 ? '' : 's'}
                              </div>
                            </div>
                            {safeExternalHttpsUrl(asset.browserDownloadUrl) && (
                              <a
                                href={safeExternalHttpsUrl(asset.browserDownloadUrl)!}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-[11px] font-semibold text-white hover:bg-emerald-500"
                              >
                                <Download className="h-3.5 w-3.5" />
                                <span>{asset.isApk ? 'Download APK' : 'Download'}</span>
                              </a>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB: HISTORY */}
          {tab === 'history' && (
            <div className="space-y-2.5">
              {!config || config.history.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-[#0B111E] dark:text-slate-400">
                  No CI/CD history recorded yet.
                </div>
              ) : (
                config.history.map((h) => (
                  <div
                    key={h.id}
                    className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0B111E]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {h.status === 'success' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        ) : h.status === 'error' ? (
                          <XCircle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                        ) : (
                          <Clock className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                        )}
                        <span className="text-xs font-medium text-slate-900 dark:text-white">
                          {h.summary}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                          {h.action}
                        </span>
                      </div>
                      {h.details && (
                        <p className="mt-1 break-words text-[11px] text-slate-500 dark:text-slate-400">
                          {h.details}
                        </p>
                      )}
                      <p className="mt-1 text-[10px] text-slate-400">{formatDateTime(h.timestamp)}</p>
                    </div>
                    {safeExternalHttpsUrl(h.url) && (
                      <a
                        href={safeExternalHttpsUrl(h.url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-sky-600 hover:underline dark:text-sky-400"
                      >
                        Open <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
