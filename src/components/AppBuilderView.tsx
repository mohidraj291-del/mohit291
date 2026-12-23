import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Smartphone,
  Code2,
  Eye,
  AlertTriangle,
  CheckCircle2,
  Download,
  Wand2,
  FolderCode,
  RefreshCw,
  Trash2,
  Copy,
  Check,
  History,
  Sparkles,
  Info,
  FileCode,
  Wrench,
  Send,
  Lock,
  Terminal,
  Play,
  RotateCw,
  XCircle,
  Loader2,
  Clock,
  FileText,
} from 'lucide-react';
import {
  fetchBuilderEnvApi,
  listAppProjectsApi,
  deleteAppProjectApi,
  validateAppProjectApi,
  buildAppStreamApi,
  rebuildAppProjectApi,
  editAppProjectApi,
  fixAppProjectApi,
  exportAppZipApi,
  downloadProjectZipApi,
  downloadProjectApkApi,
  downloadProjectLogApi,
  downloadStandaloneHtmlApi,
  triggerRemoteApkBuildApi,
} from '../lib/api';
import type {
  AppBuilderPlatform,
  AppBuilderEnvInfo,
  AppBuildStage,
  AppBuildLogEntry,
  AppBuildStatus,
  AppProject,
  AppProjectFile,
  AppValidationIssue,
} from '../types';

type WorkspaceTab = 'preview' | 'code' | 'console' | 'history';

const PLATFORMS: Array<{ id: AppBuilderPlatform; label: string; sub: string }> = [
  { id: 'android-kotlin', label: 'Android (Kotlin)', sub: 'Gradle · Jetpack Compose' },
  { id: 'android-java', label: 'Android (Java)', sub: 'Gradle · XML Layouts' },
  { id: 'web-html', label: 'Web App', sub: 'HTML · CSS · JS (esbuild)' },
];

const ACCENT_PRESETS = ['#0EA5E9', '#10B981', '#8B5CF6', '#F59E0B', '#EF4444', '#EC4899'];

const STARTER_PROMPTS = [
  {
    label: 'Dark Calculator',
    prompt: 'Create a calculator app with a premium dark theme, basic and percentage math, clear/backspace buttons, decimal support, and calculation history.',
    appName: 'Nova Calc',
    pkg: 'com.mohit.novacalc',
    platform: 'web-html' as AppBuilderPlatform,
  },
  {
    label: 'Android Calculator (Kotlin)',
    prompt: 'Create a calculator app with a premium dark theme, +, -, *, /, %, clear, backspace, and calculation history.',
    appName: 'CalcPro',
    pkg: 'com.mohit.calcpro',
    platform: 'android-kotlin' as AppBuilderPlatform,
  },
  {
    label: 'Notes & Tasks',
    prompt: 'Build a personal notes and daily checklist app with categories, search filter, pin notes, and dark mode.',
    appName: 'Pulse Notes',
    pkg: 'com.mohit.pulsenotes',
    platform: 'android-kotlin' as AppBuilderPlatform,
  },
  {
    label: 'Expense Tracker',
    prompt: 'Create an expense tracker app to add income and expenses, show total balance, category totals, and recent transactions.',
    appName: 'TrackFlow',
    pkg: 'com.mohit.trackflow',
    platform: 'android-java' as AppBuilderPlatform,
  },
];

const PIPELINE_STEPS: Array<{ id: AppBuildStage; label: string }> = [
  { id: 'generating', label: 'Generating Source Code' },
  { id: 'writing-files', label: 'Creating Project Files' },
  { id: 'dependencies', label: 'Installing Dependencies' },
  { id: 'compiling', label: 'Compiling Application' },
  { id: 'fixing', label: 'Fixing Errors' },
  { id: 'complete', label: 'Build Result' },
];

const STAGE_ORDER: Record<AppBuildStage, number> = {
  idle: -1,
  generating: 0,
  'writing-files': 1,
  dependencies: 2,
  compiling: 3,
  fixing: 4,
  complete: 5,
  failed: 5,
};

function svgToDataUrl(svg?: string): string {
  if (!svg || !svg.trim().startsWith('<svg')) return '';
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function defaultIconForName(name: string, accent: string): string {
  const initial = (name.trim()[0] || 'A').toUpperCase().replace(/[^A-Z0-9]/, 'A');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#0F172A"/><rect x="10" y="10" width="108" height="108" rx="22" fill="${accent}" fill-opacity="0.2"/><text x="64" y="80" text-anchor="middle" font-family="system-ui,sans-serif" font-size="56" font-weight="700" fill="${accent}">${initial}</text></svg>`;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function statusMeta(status: AppBuildStatus, apkAvailable?: boolean): {
  label: string;
  classes: string;
} {
  if (status === 'ready') {
    return {
      label: apkAvailable ? 'Build Successful (APK Ready)' : 'Build Successful',
      classes: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    };
  }
  if (status === 'fixed') {
    return {
      label: 'Auto-Fixed & Validated',
      classes: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
    };
  }
  if (status === 'source-ready') {
    return {
      label: 'Source Ready · No Android SDK',
      classes: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    };
  }
  return {
    label: status === 'failed' ? 'Build Failed' : 'Errors Detected',
    classes: 'bg-red-500/15 text-red-700 dark:text-red-300',
  };
}

function formatDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function bundleClientWebPreview(files: AppProjectFile[], fallbackHtml: string): string {
  const htmlFile =
    files.find((f) => f.path.toLowerCase() === 'index.html') ||
    files.find((f) => f.path.toLowerCase().endsWith('.html'));
  if (!htmlFile) return fallbackHtml;
  let html = htmlFile.content;
  html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi, (full, href: string) => {
    if (/^(https?:|data:|\/\/)/i.test(href)) return full;
    const norm = href.replace(/^\.\//, '').toLowerCase();
    const css = files.find((f) => f.path.toLowerCase() === norm || f.path.toLowerCase().endsWith(`/${norm}`));
    return css ? `<style>\n${css.content}\n</style>` : full;
  });
  html = html.replace(/<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi, (full, src: string) => {
    if (/^(https?:|data:|\/\/)/i.test(src)) return full;
    const norm = src.replace(/^\.\//, '').toLowerCase();
    const js = files.find((f) => f.path.toLowerCase() === norm || f.path.toLowerCase().endsWith(`/${norm}`));
    return js ? `<script>\n${js.content.replace(/<\/script/gi, '<\\/script')}\n</script>` : full;
  });
  return html;
}

export function AppBuilderView({
  userId,
  featureDisabled,
  onOpenGitHub,
}: {
  userId?: string;
  featureDisabled?: boolean;
  onOpenGitHub?: () => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [platform, setPlatform] = useState<AppBuilderPlatform>('web-html');
  const [appName, setAppName] = useState('');
  const [packageName, setPackageName] = useState('');
  const [accentColor, setAccentColor] = useState('#0EA5E9');

  const [envInfo, setEnvInfo] = useState<AppBuilderEnvInfo | null>(null);
  const [projects, setProjects] = useState<AppProject[]>([]);
  const [currentProject, setCurrentProject] = useState<AppProject | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('preview');

  // Build pipeline state
  const [building, setBuilding] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [buildStage, setBuildStage] = useState<AppBuildStage>('idle');
  const [buildStageMsg, setBuildStageMsg] = useState('');
  const [buildPercent, setBuildPercent] = useState(0);
  const [liveLogs, setLiveLogs] = useState<AppBuildLogEntry[]>([]);
  const [fixingUsed, setFixingUsed] = useState(false);

  // Actions
  const [validating, setValidating] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [downloadingApk, setDownloadingApk] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editInstruction, setEditInstruction] = useState('');
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [apkInfoOpen, setApkInfoOpen] = useState(false);

  // Preview controls
  const [previewKey, setPreviewKey] = useState(0);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewDoc, setPreviewDoc] = useState('');
  const [previewError, setPreviewError] = useState<string | null>(null);

  const consoleEndRef = useRef<HTMLDivElement | null>(null);

  const loadEnvAndProjects = useCallback(async () => {
    try {
      const [env, list] = await Promise.all([
        fetchBuilderEnvApi().catch(() => null),
        listAppProjectsApi(userId).catch(() => ({ projects: [] })),
      ]);
      if (env) setEnvInfo(env);
      setProjects(list.projects || []);
    } catch {
      // Ignore transient initial error
    }
  }, [userId]);

  useEffect(() => {
    loadEnvAndProjects();
  }, [loadEnvAndProjects]);

  useEffect(() => {
    if (workspaceTab === 'console') {
      consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [liveLogs.length, workspaceTab]);

  const activeFile: AppProjectFile | null = useMemo(() => {
    if (!currentProject || currentProject.files.length === 0) return null;
    return (
      currentProject.files.find((f) => f.path === selectedFilePath) ||
      currentProject.files[0]
    );
  }, [currentProject, selectedFilePath]);

  const errorCount = useMemo(
    () => (currentProject?.validationIssues || []).filter((i) => i.severity === 'error').length,
    [currentProject]
  );
  const warningCount = useMemo(
    () => (currentProject?.validationIssues || []).filter((i) => i.severity === 'warning').length,
    [currentProject]
  );

  const displayedLogs = useMemo(
    () => (building ? liveLogs : currentProject?.buildLogs || liveLogs),
    [building, liveLogs, currentProject]
  );

  const syncPreviewFromProject = useCallback((project: AppProject) => {
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const doc =
        project.platform === 'web-html'
          ? bundleClientWebPreview(project.files, project.previewHtml)
          : project.previewHtml;
      if (!doc || !doc.trim()) {
        setPreviewError('No interactive preview HTML available for this project.');
        setPreviewLoading(false);
        setPreviewDoc('');
        return;
      }
      setPreviewDoc(doc);
      setPreviewKey((k) => k + 1);
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : 'Preview failed to render.');
      setPreviewLoading(false);
    }
  }, []);

  const handleSelectProject = (project: AppProject) => {
    setCurrentProject(project);
    setSelectedFilePath(project.files[0]?.path || '');
    setPlatform(project.platform);
    setAppName(project.name);
    setPackageName(project.packageName);
    setAccentColor(project.primaryColor || '#0EA5E9');
    setLiveLogs(project.buildLogs || []);
    setBuildStage(
      project.buildStatus === 'errors' || project.buildStatus === 'failed' ? 'failed' : 'complete'
    );
    setBuildPercent(100);
    setBuildStageMsg(project.toolchainSummary || '');
    setError(null);
    setNotice(null);
    syncPreviewFromProject(project);
    setWorkspaceTab('preview');
  };

  const handleBuild = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError('Describe the app you want to build first.');
      return;
    }
    setError(null);
    setNotice(null);
    setBuilding(true);
    setFixingUsed(false);
    setBuildStage('generating');
    setBuildStageMsg('Starting real build pipeline...');
    setBuildPercent(5);
    setLiveLogs([]);
    setWorkspaceTab('console');

    try {
      const res = await buildAppStreamApi(
        {
          userId,
          prompt: trimmed,
          platform,
          appName: appName.trim() || undefined,
          packageName: packageName.trim() || undefined,
          primaryColor: accentColor,
        },
        {
          onStage: (stage, message, percent) => {
            setBuildStage(stage);
            setBuildStageMsg(message);
            setBuildPercent(percent);
            if (stage === 'fixing') setFixingUsed(true);
          },
          onLog: (entry) => {
            setLiveLogs((prev) => [...prev, entry]);
          },
        }
      );

      if (res.env) setEnvInfo(res.env);
      setCurrentProject(res.project);
      setSelectedFilePath(res.project.files[0]?.path || '');
      setProjects((prev) => [res.project, ...prev.filter((p) => p.id !== res.project.id)]);
      if (res.project.buildLogs?.length) setLiveLogs(res.project.buildLogs);
      syncPreviewFromProject(res.project);

      const errs = res.project.validationIssues.filter((i) => i.severity === 'error').length;
      if (errs > 0) {
        setBuildStage('failed');
        setNotice(`Build finished with ${errs} unresolved error${errs === 1 ? '' : 's'}. Review Build Console.`);
        setWorkspaceTab('console');
      } else if (res.project.platform !== 'web-html' && !res.project.apkAvailable) {
        setBuildStage('complete');
        setNotice(
          `Android source "${res.project.name}" passed validation. APK compilation requires Android SDK/JDK/Gradle (unavailable here) — download the Source ZIP to compile locally.`
        );
        setWorkspaceTab('preview');
      } else {
        setBuildStage('complete');
        setNotice(`Build Successful! "${res.project.name}" compiled cleanly and is ready in Live Preview.`);
        setWorkspaceTab('preview');
      }
      setBuildPercent(100);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'App generation failed.';
      setBuildStage('failed');
      setBuildStageMsg(msg);
      setBuildPercent(100);
      setError(msg);
      setLiveLogs((prev) => [
        ...prev,
        {
          timestamp: new Date().toISOString(),
          stage: 'failed',
          level: 'error',
          message: msg,
        },
      ]);
    } finally {
      setBuilding(false);
    }
  };

  const handleRebuildProject = async (target?: AppProject) => {
    const proj = target || currentProject;
    if (!proj) return;
    setRebuilding(true);
    setError(null);
    setNotice(null);
    setBuildStage('compiling');
    setBuildStageMsg(`Rebuilding "${proj.name}" in isolated workspace...`);
    setBuildPercent(50);

    try {
      const res = await rebuildAppProjectApi(proj.id, {
        userId,
        files: target ? undefined : proj.files,
      });
      if (res.env) setEnvInfo(res.env);
      setCurrentProject(res.project);
      setProjects((prev) => [res.project, ...prev.filter((p) => p.id !== res.project.id)]);
      setLiveLogs(res.project.buildLogs || []);
      setSelectedFilePath((prev) =>
        res.project.files.some((f) => f.path === prev) ? prev : res.project.files[0]?.path || ''
      );
      syncPreviewFromProject(res.project);
      const errs = res.project.validationIssues.filter((i) => i.severity === 'error').length;
      setBuildStage(errs > 0 ? 'failed' : 'complete');
      setBuildPercent(100);
      setNotice(
        errs > 0
          ? `Rebuild found ${errs} error${errs === 1 ? '' : 's'}. Check Build Console.`
          : res.project.platform !== 'web-html' && !res.project.apkAvailable
          ? `Rebuild complete: source validated (APK compiler unavailable on this host).`
          : `Rebuild Successful for "${res.project.name}".`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Rebuild failed.';
      setError(msg);
      setBuildStage('failed');
    } finally {
      setRebuilding(false);
    }
  };

  const handleFileContentChange = (newContent: string) => {
    if (!currentProject || !activeFile) return;
    const nextFiles = currentProject.files.map((f) =>
      f.path === activeFile.path ? { ...f, content: newContent } : f
    );
    const updated: AppProject = {
      ...currentProject,
      files: nextFiles,
      updatedAt: new Date().toISOString(),
    };
    setCurrentProject(updated);
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  };

  const handleRevalidate = async () => {
    if (!currentProject) return;
    setValidating(true);
    setError(null);
    try {
      const res = await validateAppProjectApi(currentProject.platform, currentProject.files);
      const updated: AppProject = {
        ...currentProject,
        validationIssues: res.issues,
        buildStatus:
          res.errorCount > 0
            ? 'errors'
            : currentProject.platform !== 'web-html' && !currentProject.apkAvailable
            ? 'source-ready'
            : 'ready',
        updatedAt: new Date().toISOString(),
      };
      setCurrentProject(updated);
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      setNotice(
        res.errorCount > 0
          ? `Found ${res.errorCount} error${res.errorCount === 1 ? '' : 's'} and ${res.warningCount} warning${res.warningCount === 1 ? '' : 's'}.`
          : `All static checks passed (${res.warningCount} warning${res.warningCount === 1 ? '' : 's'}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation failed.');
    } finally {
      setValidating(false);
    }
  };

  const handleAutoFix = async () => {
    if (!currentProject) return;
    setFixing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fixAppProjectApi({
        userId,
        projectId: currentProject.id,
        platform: currentProject.platform,
        name: currentProject.name,
        packageName: currentProject.packageName,
        description: currentProject.description,
        primaryColor: currentProject.primaryColor,
        previewHtml: currentProject.previewHtml,
        dependencies: currentProject.dependencies,
        files: currentProject.files,
        issues: currentProject.validationIssues,
      });
      setCurrentProject(res.project);
      setProjects((prev) => prev.map((p) => (p.id === res.project.id ? res.project : p)));
      if (res.project.buildLogs?.length) setLiveLogs(res.project.buildLogs);
      syncPreviewFromProject(res.project);
      const remaining = res.project.validationIssues.filter((i) => i.severity === 'error').length;
      setNotice(
        remaining === 0
          ? 'AI repaired all detected errors and re-validated the project.'
          : `Auto-fix completed. ${remaining} error${remaining === 1 ? '' : 's'} still need review.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto-fix failed.');
    } finally {
      setFixing(false);
    }
  };

  const handleEditProject = async () => {
    if (!currentProject || !editInstruction.trim()) return;
    setEditing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await editAppProjectApi({
        userId,
        projectId: currentProject.id,
        instruction: editInstruction.trim(),
        project: {
          name: currentProject.name,
          packageName: currentProject.packageName,
          description: currentProject.description,
          platform: currentProject.platform,
          primaryColor: currentProject.primaryColor,
          previewHtml: currentProject.previewHtml,
          dependencies: currentProject.dependencies,
          files: currentProject.files,
        },
      });
      setCurrentProject(res.project);
      setProjects((prev) => [res.project, ...prev.filter((p) => p.id !== res.project.id)]);
      if (res.project.buildLogs?.length) setLiveLogs(res.project.buildLogs);
      if (!res.project.files.some((f) => f.path === selectedFilePath)) {
        setSelectedFilePath(res.project.files[0]?.path || '');
      }
      syncPreviewFromProject(res.project);
      setEditInstruction('');
      setNotice('Project updated, re-validated, and preview refreshed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update project.');
    } finally {
      setEditing(false);
    }
  };

  const handleDownloadZip = async (proj?: AppProject) => {
    const target = proj || currentProject;
    if (!target) return;
    setExporting(true);
    setError(null);
    try {
      const result = proj
        ? await downloadProjectZipApi(target.id, target.name, userId)
        : await exportAppZipApi({
            userId,
            name: target.name,
            packageName: target.packageName,
            platform: target.platform,
            description: target.description,
            primaryColor: target.primaryColor,
            iconSvg: target.iconSvg,
            dependencies: target.dependencies,
            files: target.files,
          });
      triggerBlobDownload(result.blob, result.filename);
      setNotice(`Downloaded ${result.filename} (${target.files.length} source files + README + icon).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ZIP download failed.');
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadApk = async (proj?: AppProject) => {
    const target = proj || currentProject;
    if (!target) return;
    if (!target.apkAvailable) {
      setApkInfoOpen(true);
      return;
    }
    setDownloadingApk(true);
    setError(null);
    try {
      const { blob, filename } = await downloadProjectApkApi(target.id, target.name, userId);
      triggerBlobDownload(blob, filename);
      setNotice(`Downloaded ${filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'APK download unavailable.');
    } finally {
      setDownloadingApk(false);
    }
  };

  const handleDownloadLog = async () => {
    if (!currentProject) return;
    try {
      const { blob, filename } = await downloadProjectLogApi(currentProject.id, currentProject.name, userId);
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download build log.');
    }
  };

  const handleDownloadStandalone = async (proj?: AppProject) => {
    const target = proj || currentProject;
    if (!target) return;
    try {
      const { blob, filename } = await downloadStandaloneHtmlApi(target.id, target.name, userId);
      triggerBlobDownload(blob, filename);
      setNotice(`Downloaded standalone app "${filename}" — tap to open offline on phone or browser.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Standalone app download failed.');
    }
  };

  const handleBuildApkRemote = async (proj?: AppProject) => {
    const target = proj || currentProject;
    if (!target) return;
    if (!envInfo?.apkCompilerAvailable && !envInfo?.remoteBuildServerConfigured) {
      setApkInfoOpen(true);
      return;
    }
    setDownloadingApk(true);
    setError(null);
    setNotice('Compiling real APK on build server...');
    try {
      const res = await triggerRemoteApkBuildApi(target.id, userId);
      setCurrentProject(res.project);
      setProjects((prev) => [res.project, ...prev.filter((p) => p.id !== res.project.id)]);
      if (res.project.buildLogs?.length) setLiveLogs(res.project.buildLogs);
      if (res.apkAvailable) {
        setNotice('Real APK compiled! Click Download APK to save it.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remote APK compilation failed.');
    } finally {
      setDownloadingApk(false);
    }
  };

  const handleDeleteProject = async (id: string) => {
    try {
      await deleteAppProjectApi(id, userId);
      setProjects((prev) => prev.filter((p) => p.id !== id));
      setConfirmDeleteId(null);
      if (currentProject?.id === id) {
        setCurrentProject(null);
        setSelectedFilePath('');
        setPreviewDoc('');
        setLiveLogs([]);
        setBuildStage('idle');
      }
      setNotice('Project deleted from backend history.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete project.');
    }
  };

  const handleCopyFile = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedPath(activeFile.path);
      setTimeout(() => setCopiedPath(null), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const previewIconUrl = useMemo(
    () =>
      svgToDataUrl(
        currentProject?.iconSvg || defaultIconForName(appName || 'Mohit', accentColor)
      ),
    [currentProject?.iconSvg, appName, accentColor]
  );

  if (featureDisabled) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-md rounded-2xl border border-amber-500/30 bg-amber-500/5 p-6 text-center">
          <Lock className="mx-auto h-8 w-8 text-amber-500" />
          <h2 className="mt-3 font-display text-lg font-semibold text-slate-900 dark:text-white">
            AI App Builder is Currently Paused
          </h2>
          <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
            An administrator has temporarily turned off the AI App Builder feature. Please check back later.
          </p>
        </div>
      </div>
    );
  }

  const currentOrder = STAGE_ORDER[buildStage];
  const activeStatusMeta = currentProject
    ? statusMeta(currentProject.buildStatus, currentProject.apkAvailable)
    : null;

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-slate-50 dark:bg-[#090D16] lg:flex-row lg:overflow-hidden">
      {/* Left Column: Create New App + Build Progress */}
      <div className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-[#0B111E] lg:w-[370px] lg:overflow-y-auto lg:border-b-0 lg:border-r lg:p-5">
        <div className="mb-4 flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
            <Smartphone className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Create New App
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Android (Kotlin / Java) &amp; Web App Builder
            </p>
          </div>
        </div>

        {/* Prompt Input */}
        <label className="mb-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
          App description
        </label>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={4}
          placeholder="Example: Create a calculator app with a premium dark theme and calculation history."
          className="w-full resize-none rounded-xl border border-slate-300 bg-slate-50 p-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-100"
        />

        {platform === 'web-html' && /\b(android|apk|kotlin|java)\b/i.test(prompt) && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-700 dark:text-sky-300">
            <span>Android app detected in prompt.</span>
            <button
              type="button"
              onClick={() => setPlatform('android-kotlin')}
              className="shrink-0 rounded bg-sky-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-sky-500"
            >
              Use Android (Kotlin)
            </button>
          </div>
        )}

        {/* Quick Starters */}
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {STARTER_PROMPTS.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => {
                setPrompt(s.prompt);
                setAppName(s.appName);
                setPackageName(s.pkg);
                setPlatform(s.platform);
              }}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 transition hover:border-sky-500/40 hover:text-sky-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-sky-300"
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* Platform Selector */}
        <div className="mt-4">
          <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
            Target Platform
          </label>
          <div className="grid grid-cols-1 gap-1.5">
            {PLATFORMS.map((p) => {
              const active = platform === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPlatform(p.id)}
                  className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left transition ${
                    active
                      ? 'border-sky-500 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-300 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="text-xs font-semibold">{p.label}</span>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">{p.sub}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Customization */}
        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-3">
            {previewIconUrl && (
              <img
                src={previewIconUrl}
                alt="App Icon Preview"
                className="h-12 w-12 shrink-0 rounded-2xl border border-slate-200 object-cover dark:border-slate-700"
              />
            )}
            <div className="min-w-0 flex-1">
              <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                App Name (optional)
              </label>
              <input
                type="text"
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                placeholder="e.g. Nova Calc"
                className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-1.5 text-xs focus:border-sky-500 focus:outline-none dark:border-slate-700"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Package Name (optional)
            </label>
            <input
              type="text"
              value={packageName}
              onChange={(e) => setPackageName(e.target.value)}
              placeholder="e.g. com.mohit.novacalc"
              className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-1.5 font-mono text-xs focus:border-sky-500 focus:outline-none dark:border-slate-700"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Accent Color
            </label>
            <div className="flex items-center gap-2">
              {ACCENT_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setAccentColor(hex)}
                  aria-label={`Select accent color ${hex}`}
                  className={`h-7 w-7 rounded-full border-2 transition ${
                    accentColor === hex ? 'scale-110 border-white ring-2 ring-sky-500' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Build App CTA */}
        <button
          type="button"
          onClick={handleBuild}
          disabled={building}
          className="mt-5 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
        >
          {building ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Building Pipeline Running...</span>
            </>
          ) : (
            <>
              <Sparkles className="h-4 w-4" />
              <span>Build App</span>
            </>
          )}
        </button>

        {/* Live Build Progress Section */}
        {buildStage !== 'idle' && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-800 dark:text-slate-200">Build Progress</span>
              <span className="font-mono text-slate-500">{buildPercent}%</span>
            </div>
            <div className="mb-2.5 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className={`h-full transition-all duration-300 ${
                  buildStage === 'failed' ? 'bg-red-500' : buildStage === 'complete' ? 'bg-emerald-500' : 'bg-sky-500'
                }`}
                style={{ width: `${buildPercent}%` }}
              />
            </div>
            <div className="space-y-1.5">
              {PIPELINE_STEPS.filter((s) => s.id !== 'fixing' || fixingUsed || buildStage === 'fixing').map((step) => {
                const idx = STAGE_ORDER[step.id];
                const isDone = buildStage === 'complete' || (currentOrder > idx && buildStage !== 'failed');
                const isCurrent = building && buildStage === step.id;
                const isFail = buildStage === 'failed' && step.id === 'complete';
                return (
                  <div key={step.id} className="flex items-center gap-2 text-[11px]">
                    {isFail ? (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                    ) : isDone ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    ) : isCurrent ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-500" />
                    ) : (
                      <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-slate-400/50" />
                    )}
                    <span
                      className={
                        isFail
                          ? 'font-semibold text-red-600 dark:text-red-400'
                          : isDone || isCurrent
                          ? 'font-medium text-slate-900 dark:text-slate-100'
                          : 'text-slate-500'
                      }
                    >
                      {isFail ? 'Build Failed' : step.id === 'complete' && isDone ? 'Build Complete' : step.label}
                    </span>
                  </div>
                );
              })}
            </div>
            {buildStageMsg && (
              <p className="mt-2 border-t border-slate-200 pt-1.5 text-[10px] leading-snug text-slate-500 dark:border-slate-800 dark:text-slate-400">
                {buildStageMsg}
              </p>
            )}
          </div>
        )}

        {/* Honest Build Server Toolchain Info */}
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
          <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
            <Info className="h-3.5 w-3.5 text-sky-500" />
            <span>Build Server Status</span>
          </div>
          <div className="grid grid-cols-2 gap-1 text-[10px]">
            <span className={envInfo?.hasEsbuild ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'}>
              esbuild: {envInfo?.hasEsbuild ? 'Ready' : 'Checking'}
            </span>
            <span className={envInfo?.isolatedWorkspaceReady ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'}>
              Workspace: {envInfo?.isolatedWorkspaceReady ? 'Isolated' : 'Checking'}
            </span>
            <span className={envInfo?.hasJdk ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
              JDK 17+: {envInfo?.hasJdk ? 'Installed' : 'Missing'}
            </span>
            <span className={envInfo?.hasAndroidSdk && envInfo?.hasGradle ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
              Gradle/SDK: {envInfo?.hasAndroidSdk && envInfo?.hasGradle ? 'Installed' : 'Missing'}
            </span>
          </div>
          <p className="mt-1.5 text-[10px]">
            {envInfo?.apkCompilerAvailable
              ? 'Native APK compilation is available.'
              : envInfo?.remoteBuildServerConfigured
              ? 'Remote APK build server connected. One-click APK compilation ready.'
              : 'Android ZIP exports include .github/workflows/build-apk.yml for free cloud APK builds. Web Apps download as a standalone .html file.'}
          </p>
        </div>

        {/* Always-Visible Build History Quick List */}
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/50">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-800 dark:text-slate-200">
              <History className="h-3.5 w-3.5 text-sky-500" />
              <span>History ({projects.length})</span>
            </div>
            {projects.length > 0 && (
              <button
                type="button"
                onClick={() => setWorkspaceTab('history')}
                className="text-[10px] font-medium text-sky-600 hover:underline dark:text-sky-400"
              >
                View All
              </button>
            )}
          </div>
          {projects.length === 0 ? (
            <p className="text-[10px] text-slate-500">Your built apps will appear here automatically.</p>
          ) : (
            <div className="space-y-1.5">
              {projects.slice(0, 4).map((p) => (
                <div
                  key={p.id}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] transition ${
                    currentProject?.id === p.id
                      ? 'border-sky-500/40 bg-sky-500/10'
                      : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/70'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectProject(p)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate font-semibold text-slate-900 dark:text-white">{p.name}</p>
                    <p className="truncate text-[10px] text-slate-500">
                      {p.platform} · {formatDate(p.createdAt)}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      p.apkAvailable
                        ? handleDownloadApk(p)
                        : p.platform === 'web-html'
                        ? handleDownloadStandalone(p)
                        : handleDownloadZip(p)
                    }
                    className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-800 hover:bg-sky-500 hover:text-white dark:bg-slate-800 dark:text-slate-200"
                  >
                    {p.apkAvailable ? 'APK' : p.platform === 'web-html' ? 'App' : 'ZIP'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right Column: Dashboard Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Action Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3 dark:border-slate-800/80 dark:bg-[#0B111E]">
          <div className="flex min-w-0 items-center gap-2.5">
            {currentProject ? (
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate font-display text-sm font-semibold text-slate-900 dark:text-white">
                    {currentProject.name}
                  </h2>
                  {activeStatusMeta && (
                    <span className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-semibold ${activeStatusMeta.classes}`}>
                      {activeStatusMeta.label}
                    </span>
                  )}
                </div>
                <p className="truncate font-mono text-[10px] text-slate-500">
                  {currentProject.packageName} · {currentProject.files.length} files · {currentProject.platform}
                  {currentProject.buildDurationMs ? ` · ${(currentProject.buildDurationMs / 1000).toFixed(1)}s` : ''}
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Enter an app description and click <strong>Build App</strong>, or open a saved project in <strong>History</strong>.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {currentProject && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    syncPreviewFromProject(currentProject);
                    setWorkspaceTab('preview');
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Preview</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRebuildProject()}
                  disabled={rebuilding || building}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <RotateCw className={`h-3.5 w-3.5 ${rebuilding ? 'animate-spin' : ''}`} />
                  <span>{rebuilding ? 'Rebuilding...' : 'Rebuild'}</span>
                </button>
                {currentProject.platform === 'web-html' && (
                  <button
                    type="button"
                    onClick={() => handleDownloadStandalone()}
                    className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download App (.html)</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleDownloadZip()}
                  disabled={exporting}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{exporting ? 'Exporting...' : 'Source (.zip)'}</span>
                </button>
                {currentProject.platform !== 'web-html' && (
                  <button
                    type="button"
                    onClick={() =>
                      currentProject.apkAvailable
                        ? handleDownloadApk()
                        : handleBuildApkRemote()
                    }
                    disabled={downloadingApk}
                    title={
                      currentProject.apkAvailable
                        ? 'Download compiled debug APK'
                        : 'Get real APK via Cloud GitHub Actions or connected build server'
                    }
                    className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                      currentProject.apkAvailable || envInfo?.remoteBuildServerConfigured
                        ? 'border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-500'
                        : 'border-amber-500/40 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:text-amber-200'
                    }`}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    <span>
                      {downloadingApk
                        ? 'Building...'
                        : currentProject.apkAvailable
                        ? 'Download APK'
                        : envInfo?.remoteBuildServerConfigured
                        ? 'Compile APK'
                        : 'Get Real APK'}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Workspace Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800/80 dark:bg-[#0B111E]">
          {[
            { id: 'preview', label: 'Live Preview', icon: Eye },
            { id: 'code', label: 'Code Editor', icon: Code2 },
            {
              id: 'console',
              label: `Build Console${errorCount + warningCount > 0 ? ` (${errorCount + warningCount})` : ''}`,
              icon: Terminal,
            },
            { id: 'history', label: `Project History (${projects.length})`, icon: History },
          ].map((t) => {
            const Icon = t.icon;
            const active = workspaceTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setWorkspaceTab(t.id as WorkspaceTab)}
                className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/60'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Alerts */}
        {(error || notice || apkInfoOpen) && (
          <div className="space-y-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 dark:border-slate-800 dark:bg-[#090D16]">
            {error && (
              <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="flex-1">{error}</span>
              </div>
            )}
            {notice && (
              <div className="flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-700 dark:text-sky-300">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="flex-1">{notice}</span>
              </div>
            )}
            {apkInfoOpen && !currentProject?.apkAvailable && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-100">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <strong className="font-semibold">How to Get a Real Installable APK (No Fake APK)</strong>
                  <button
                    type="button"
                    onClick={() => setApkInfoOpen(false)}
                    className="shrink-0 text-[11px] font-semibold underline"
                  >
                    Dismiss
                  </button>
                </div>
                <p className="mb-2 text-[11px] opacity-90">
                  This cloud container cannot install JDK 17, Gradle, or the Android SDK (no root access). Your Android ZIP export now includes a ready-to-run cloud build workflow:
                </p>
                <ol className="list-decimal space-y-1 pl-4 text-[11px]">
                  <li>Click <strong>Source (.zip)</strong> above and extract the files.</li>
                  <li><strong>Free Cloud APK (no Android Studio):</strong> Open <strong>GitHub CI/CD</strong> to push directly to GitHub and build a real APK with automatic Release upload.</li>
                  <li><strong>Or Direct Build Server:</strong> Set <code className="rounded bg-black/15 px-1 font-mono">ANDROID_BUILD_SERVER_URL</code> in Settings → Secrets for one-click APK compilation right here.</li>
                  <li><strong>Or Local Build:</strong> Open in Android Studio and run <code className="rounded bg-black/15 px-1 font-mono">./gradlew assembleDebug</code>.</li>
                </ol>
                {onOpenGitHub && (
                  <button
                    type="button"
                    onClick={onOpenGitHub}
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-500"
                  >
                    Open GitHub CI/CD →
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Tab Content */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {workspaceTab === 'history' ? (
            <div className="mx-auto max-w-5xl p-4 md:p-6">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Project Build History
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Stored securely on the backend database with build logs, status, and downloadable source archives.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadEnvAndProjects}
                  className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Refresh</span>
                </button>
              </div>

              {projects.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center dark:border-slate-800">
                  <FolderCode className="mx-auto h-8 w-8 text-slate-400" />
                  <p className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-300">
                    No generated projects yet
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Create your first Android or Web app from the left panel.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {projects.map((proj) => {
                    const iconUrl = svgToDataUrl(
                      proj.iconSvg || defaultIconForName(proj.name, proj.primaryColor || '#0EA5E9')
                    );
                    const meta = statusMeta(proj.buildStatus, proj.apkAvailable);
                    const confirming = confirmDeleteId === proj.id;
                    return (
                      <div
                        key={proj.id}
                        className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900/60"
                      >
                        <div className="flex items-start gap-3">
                          {iconUrl && (
                            <img src={iconUrl} alt="" className="h-11 w-11 rounded-xl object-cover" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                                {proj.name}
                              </p>
                              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${meta.classes}`}>
                                {proj.buildStatus === 'errors' || proj.buildStatus === 'failed'
                                  ? 'Failed'
                                  : proj.buildStatus === 'source-ready'
                                  ? 'Source OK'
                                  : 'Success'}
                              </span>
                            </div>
                            <p className="truncate font-mono text-[10px] text-slate-500">
                              {proj.packageName} · {proj.platform}
                            </p>
                            <p className="mt-1 flex items-center gap-1 text-[10px] text-slate-500">
                              <Clock className="h-3 w-3" />
                              <span>{formatDate(proj.createdAt)}</span>
                              {proj.buildDurationMs ? ` · ${(proj.buildDurationMs / 1000).toFixed(1)}s` : ''}
                            </p>
                          </div>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleSelectProject(proj)}
                              className="rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
                            >
                              Open / Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRebuildProject(proj)}
                              disabled={rebuilding}
                              className="rounded-lg border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              Rebuild
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownloadZip(proj)}
                              className="rounded-lg border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              ZIP
                            </button>
                            {proj.apkAvailable && (
                              <button
                                type="button"
                                onClick={() => handleDownloadApk(proj)}
                                className="rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
                              >
                                APK
                              </button>
                            )}
                          </div>

                          {confirming ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteProject(proj.id)}
                                className="rounded-lg bg-red-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-red-500"
                              >
                                Confirm Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded-lg border border-slate-300 px-2 py-1 text-[11px] text-slate-600 dark:border-slate-700 dark:text-slate-300"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(proj.id)}
                              className="rounded-lg border border-red-500/30 p-1.5 text-red-500 hover:bg-red-500/10"
                              aria-label={`Delete ${proj.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : workspaceTab === 'console' ? (
            <div className="mx-auto max-w-5xl space-y-4 p-4 md:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Build Console &amp; Validation Output
                  </h3>
                  <p className="text-xs text-slate-500">
                    {errorCount} error{errorCount === 1 ? '' : 's'} · {warningCount} warning
                    {warningCount === 1 ? '' : 's'}
                    {currentProject?.buildAttempts ? ` · ${currentProject.buildAttempts} build attempt(s)` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {currentProject && (
                    <>
                      <button
                        type="button"
                        onClick={handleDownloadLog}
                        className="flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>Download Log</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleRevalidate}
                        disabled={validating}
                        className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${validating ? 'animate-spin' : ''}`} />
                        <span>Run Checks</span>
                      </button>
                      {currentProject.validationIssues.length > 0 && (
                        <button
                          type="button"
                          onClick={handleAutoFix}
                          disabled={fixing}
                          className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950"
                        >
                          <Wand2 className={`h-3.5 w-3.5 ${fixing ? 'animate-spin' : ''}`} />
                          <span>{fixing ? 'Fixing...' : 'Auto-Fix Errors'}</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Real Timestamped Build Log Stream */}
              <div className="max-h-72 overflow-y-auto rounded-2xl border border-slate-800 bg-[#0B101B] p-4 font-mono text-[11px] leading-relaxed text-slate-200">
                {displayedLogs.length === 0 ? (
                  <p className="text-slate-500">Build console output will appear here when you run Build App.</p>
                ) : (
                  displayedLogs.map((l, i) => (
                    <div key={`${l.timestamp}-${i}`} className="flex gap-2 border-b border-slate-800/40 py-1 last:border-b-0">
                      <span className="shrink-0 text-slate-500">
                        {new Date(l.timestamp).toLocaleTimeString([], { hour12: false })}
                      </span>
                      <span
                        className={`shrink-0 font-semibold uppercase ${
                          l.level === 'error'
                            ? 'text-red-400'
                            : l.level === 'warn'
                            ? 'text-amber-400'
                            : l.level === 'success'
                            ? 'text-emerald-400'
                            : 'text-sky-400'
                        }`}
                      >
                        [{l.stage}]
                      </span>
                      <span className="break-words text-slate-200">{l.message}</span>
                    </div>
                  ))
                )}
                <div ref={consoleEndRef} />
              </div>

              {/* Validation Issues */}
              {currentProject && currentProject.validationIssues.length > 0 ? (
                <div className="space-y-2">
                  {currentProject.validationIssues.map((issue: AppValidationIssue, idx: number) => (
                    <div
                      key={`${issue.file}-${idx}`}
                      className={`rounded-xl border p-3.5 text-xs ${
                        issue.severity === 'error'
                          ? 'border-red-500/30 bg-red-500/5'
                          : 'border-amber-500/30 bg-amber-500/5'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`font-semibold uppercase ${
                            issue.severity === 'error'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {issue.severity}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFilePath(issue.file);
                            setWorkspaceTab('code');
                          }}
                          className="truncate font-mono text-[11px] text-sky-600 hover:underline dark:text-sky-400"
                        >
                          {issue.file}
                          {issue.line ? `:${issue.line}` : ''}
                        </button>
                      </div>
                      <p className="mt-1 text-slate-700 dark:text-slate-200">{issue.message}</p>
                    </div>
                  ))}
                </div>
              ) : currentProject ? (
                <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-5 text-center">
                  <CheckCircle2 className="mx-auto h-6 w-6 text-emerald-500" />
                  <p className="mt-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                    No syntax, Gradle, JSON, XML, or structure errors detected.
                  </p>
                </div>
              ) : null}

              {/* Android Local APK Build Instructions */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                <div className="mb-1.5 flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <Wrench className="h-4 w-4 text-sky-500" />
                  <span>Building a Real Installable Android APK</span>
                </div>
                <ol className="list-decimal space-y-1 pl-4 text-slate-600 dark:text-slate-400">
                  <li>Download the project <strong>Source (.zip)</strong> and extract it.</li>
                  <li>Open the folder in Android Studio (includes Gradle files, Manifest, icon, README, and build log).</li>
                  <li>Allow Gradle to sync dependencies, then run <code className="rounded bg-slate-200 px-1 font-mono dark:bg-slate-800">./gradlew assembleDebug</code>.</li>
                  <li>Install the generated APK from <code className="rounded bg-slate-200 px-1 font-mono dark:bg-slate-800">app/build/outputs/apk/debug/app-debug.apk</code>.</li>
                </ol>
              </div>
            </div>
          ) : !currentProject ? (
            <div className="flex h-full min-h-[360px] flex-col items-center justify-center p-6 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-sky-500/10 text-sky-500">
                <FolderCode className="h-8 w-8" />
              </div>
              <h3 className="mt-4 font-display text-lg font-semibold text-slate-900 dark:text-white">
                Build &amp; Preview Real Apps
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                Select a starter like <strong>Dark Calculator</strong> or describe your own app. MOHIT runs a real multi-step build pipeline with isolated project folders, <code className="font-mono">esbuild</code> compilation, XML/Gradle validation, automatic error repair, interactive live preview, and real downloadable ZIP archives.
              </p>
            </div>
          ) : workspaceTab === 'preview' ? (
            <div className="flex h-full min-h-[540px] flex-col items-center justify-center gap-3 p-4">
              {/* Honest Preview Type Header */}
              <div className="flex w-full max-w-[390px] items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] dark:border-slate-800 dark:bg-[#0B111E]">
                <span
                  className={`font-semibold ${
                    currentProject.platform === 'web-html'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {currentProject.platform === 'web-html'
                    ? 'Executable Browser Preview'
                    : 'Visual Interactive Preview (Simulated)'}
                </span>
                <button
                  type="button"
                  onClick={() => syncPreviewFromProject(currentProject)}
                  className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Refresh</span>
                </button>
              </div>

              <div className="relative flex w-full max-w-[375px] flex-col overflow-hidden rounded-[2rem] border-4 border-slate-800 bg-slate-950 shadow-2xl dark:border-slate-700">
                <div className="flex h-7 items-center justify-between bg-slate-900 px-4 text-[10px] text-slate-400">
                  <span>{currentProject.name}</span>
                  <div className="h-1.5 w-14 rounded-full bg-slate-700" />
                  <span>{currentProject.platform === 'web-html' ? 'WEB' : 'SIM'}</span>
                </div>
                {previewLoading && (
                  <div className="absolute inset-x-0 bottom-0 top-7 z-10 flex items-center justify-center bg-slate-950/70 text-xs text-slate-200">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
                    <span>Loading preview...</span>
                  </div>
                )}
                {previewError ? (
                  <div className="flex h-[520px] flex-col items-center justify-center bg-slate-950 p-6 text-center text-xs text-red-400">
                    <AlertTriangle className="mb-2 h-6 w-6" />
                    <p>{previewError}</p>
                  </div>
                ) : (
                  <iframe
                    key={previewKey}
                    title={`${currentProject.name} Interactive Preview`}
                    sandbox="allow-scripts"
                    srcDoc={previewDoc || currentProject.previewHtml}
                    onLoad={() => setPreviewLoading(false)}
                    className="h-[520px] w-full bg-white"
                  />
                )}
              </div>

              <p className="max-w-md text-center text-[11px] text-slate-500">
                {currentProject.platform === 'web-html'
                  ? 'Running the actual compiled HTML/CSS/JS app inside a sandboxed browser frame. Click Refresh after editing code.'
                  : 'Interactive HTML simulation of your Android UI & logic. A native Android emulator is not available in this cloud host — download the Source ZIP to run on Android Studio.'}
              </p>
            </div>
          ) : (
            /* Code Editor */
            <div className="flex h-full min-h-[460px] flex-col md:flex-row">
              <div className="w-full shrink-0 overflow-y-auto border-b border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-[#0B111E] md:w-64 md:border-b-0 md:border-r">
                <p className="mb-2 px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Project Files ({currentProject.files.length})
                </p>
                <div className="space-y-0.5">
                  {currentProject.files.map((file) => {
                    const active = activeFile?.path === file.path;
                    const fileErrors = currentProject.validationIssues.filter(
                      (i) => i.file === file.path && i.severity === 'error'
                    ).length;
                    return (
                      <button
                        key={file.path}
                        type="button"
                        onClick={() => setSelectedFilePath(file.path)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                          active
                            ? 'bg-sky-500/15 font-medium text-sky-700 dark:text-sky-300'
                            : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <FileCode className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate font-mono text-[11px]">{file.path}</span>
                        </span>
                        {fileErrors > 0 && (
                          <span className="shrink-0 rounded bg-red-500/20 px-1 text-[10px] font-bold text-red-500">
                            {fileErrors}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex min-w-0 flex-1 flex-col bg-[#0D1321] text-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
                  <span className="truncate font-mono text-xs text-slate-300">
                    {activeFile?.path || 'No file selected'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleRebuildProject()}
                      disabled={rebuilding}
                      className="flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      <RotateCw className={`h-3 w-3 ${rebuilding ? 'animate-spin' : ''}`} />
                      <span>Save &amp; Rebuild</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyFile}
                      className="flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                    >
                      {copiedPath === activeFile?.path ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <textarea
                  value={activeFile?.content || ''}
                  onChange={(e) => handleFileContentChange(e.target.value)}
                  spellCheck={false}
                  className="min-h-[380px] w-full flex-1 resize-none bg-[#0D1321] p-4 font-mono text-xs leading-relaxed text-slate-100 focus:outline-none"
                />
              </div>
            </div>
          )}
        </div>

        {/* Iterative AI Edit Bar */}
        {currentProject && (
          <div className="border-t border-slate-200 bg-white px-4 py-3 dark:border-slate-800/80 dark:bg-[#0B111E]">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={editInstruction}
                onChange={(e) => setEditInstruction(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && !editing && handleEditProject()}
                placeholder="Ask AI to edit this app (e.g. 'Add a scientific mode button and clear history action')..."
                className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={handleEditProject}
                disabled={editing || !editInstruction.trim()}
                className="flex shrink-0 items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950"
              >
                {editing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>{editing ? 'Updating...' : 'Apply Edit'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
