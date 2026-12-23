export type AppView =
  | 'chat'
  | 'voice'
  | 'code'
  | 'builder'
  | 'github'
  | 'search'
  | 'studio'
  | 'tools'
  | 'memory'
  | 'settings'
  | 'admin';

export type AssistantLanguage = 'auto' | 'en' | 'bn' | 'hi' | 'banglish';
export type AssistantTone = 'jarvis' | 'friendly' | 'professional' | 'concise' | 'teacher';
export type ConversationMode = 'chat' | 'code' | 'search' | 'voice' | 'study' | 'document';
export type MemoryCategory = 'preference' | 'fact' | 'goal' | 'project' | 'language';
export type TaskPriority = 'low' | 'medium' | 'high';

export interface SearchSource {
  url: string;
  title?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: SearchSource[];
  codeLanguage?: string;
  attachmentName?: string;
  attachmentType?: string;
  createdAt: number;
}

export interface Conversation {
  id: string;
  ownerId: string;
  title: string;
  mode: ConversationMode;
  messageCount: number;
  lastMessagePreview: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryItem {
  id: string;
  ownerId: string;
  category: MemoryCategory;
  content: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ImageRecord {
  id: string;
  ownerId: string;
  prompt: string;
  style?: string;
  aspectRatio?: string;
  mode: 'generate' | 'edit' | 'vision';
  summary?: string;
  dataUrl?: string; // kept locally in memory/IndexedDB, never persisted to Firestore
  createdAt: number;
}

export interface TaskItem {
  id: string;
  ownerId: string;
  title: string;
  notes?: string;
  priority: TaskPriority;
  dueDate?: string;
  completed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface UserPreferences {
  displayName: string;
  theme: 'dark' | 'light';
  preferredLanguage: AssistantLanguage;
  assistantTone: AssistantTone;
  customInstructions: string;
  wakeWord: string;
  autoSpeak: boolean;
  useNeuralTts: boolean;
}

export interface PublicAppConfig {
  appVersion: string;
  systemAnnouncement: string;
  applicationEnabled: boolean;
  maintenanceMode: boolean;
  newUserRegistration: boolean;
  defaultModel: string;
  backendApiUrl?: string;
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
}

export type AppBuilderPlatform = 'android-kotlin' | 'android-java' | 'web-html';

export type AppBuildStage =
  | 'idle'
  | 'generating'
  | 'writing-files'
  | 'dependencies'
  | 'compiling'
  | 'fixing'
  | 'complete'
  | 'failed';

export type AppBuildStatus = 'ready' | 'source-ready' | 'fixed' | 'errors' | 'failed';

export interface AppBuildLogEntry {
  timestamp: string;
  stage: AppBuildStage;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface AppProjectFile {
  path: string;
  content: string;
  language: string;
}

export interface AppValidationIssue {
  file: string;
  line?: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface AppProject {
  id: string;
  ownerId: string;
  name: string;
  packageName: string;
  description: string;
  platform: AppBuilderPlatform;
  prompt: string;
  primaryColor: string;
  iconSvg: string;
  previewHtml: string;
  previewType?: 'executable-web' | 'visual-android-sim';
  files: AppProjectFile[];
  dependencies: string[];
  validationIssues: AppValidationIssue[];
  buildStatus: AppBuildStatus;
  buildLogs?: AppBuildLogEntry[];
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

export interface AppBuilderEnvInfo {
  apkCompilerAvailable: boolean;
  hasJdk: boolean;
  hasGradle: boolean;
  hasAndroidSdk: boolean;
  hasEsbuild: boolean;
  zipExportAvailable: boolean;
  validatorAvailable: boolean;
  isolatedWorkspaceReady: boolean;
  remoteBuildServerConfigured: boolean;
  buildMode: 'full-android' | 'web-only-no-android-sdk';
  detectedPaths?: {
    java?: string;
    gradle?: string;
    androidSdk?: string;
  };
  message: string;
}

export interface VoiceHistoryEntry {
  id: string;
  userText: string;
  assistantText: string;
  language: string;
  createdAt: number;
}

export interface AdminUserRecord {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  role: 'user' | 'admin';
  status: 'active' | 'suspended';
  requestsToday: number;
  totalRequests: number;
  dailyQuota: number;
  createdAt: string;
  lastActiveAt: string;
}

export interface AdminDashboardData {
  kpis: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    totalConversations: number;
    totalRequests: number;
    requestsToday: number;
    errorsToday: number;
    estimatedCostUsd: number;
    uptimeSeconds: number;
    appStatus: 'operational' | 'maintenance' | 'offline' | 'degraded';
  };
  dailySeries: Array<{
    date: string;
    requests: number;
    errors: number;
    tokensEstimate: number;
    uniqueUsers: number;
  }>;
  monthlySeries: Array<{
    month: string;
    requests: number;
    errors: number;
    tokensEstimate: number;
  }>;
  featureUsage: Array<{
    feature: string;
    count: number;
  }>;
  settings: PublicAppConfig & {
    imageModel: string;
    responseTone: string;
    maxRequestsPerDay: number;
  };
  recentErrors: Array<{
    id: string;
    timestamp: string;
    source: string;
    message: string;
  }>;
}

export interface AdminLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  source: string;
  message: string;
}

export interface AdminAuditEntry {
  id: string;
  timestamp: string;
  action: string;
  details: string;
  ip: string;
}

// ---------------- GitHub APK CI/CD Integration ----------------
export type GitHubBuildType = 'debug' | 'release';

export interface GitHubHistoryEntry {
  id: string;
  timestamp: string;
  action: 'test' | 'push' | 'build' | 'upload-apk' | 'config';
  status: 'success' | 'error' | 'queued';
  summary: string;
  details?: string;
  url?: string;
  version?: string;
  buildType?: GitHubBuildType;
  commitSha?: string;
}

export interface GitHubPublicConfig {
  configured: boolean;
  connected: boolean;
  owner: string;
  repo: string;
  branch: string;
  tokenSource: 'env' | 'vault' | 'none';
  tokenHint: string | null;
  defaultVersion: string;
  defaultBuildType: GitHubBuildType;
  repoUrl: string | null;
  repoPrivate: boolean | null;
  githubLogin: string | null;
  workflowPresent: boolean;
  canPush: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
  history: GitHubHistoryEntry[];
}

export interface GitHubTestResult {
  ok: boolean;
  login: string;
  scopes: string[];
  repoFullName: string;
  repoUrl: string;
  repoPrivate: boolean;
  defaultBranch: string;
  branchExists: boolean;
  canPush: boolean;
  workflowPresent: boolean;
  workflowFile: string;
  warnings: string[];
}

export interface GitHubPushResult {
  ok: boolean;
  commitSha: string;
  commitUrl: string;
  branch: string;
  repoUrl: string;
  filesPushed: number;
  skippedFiles: Array<{ path: string; reason: string }>;
  workflowIncluded: boolean;
  initializedEmptyRepo: boolean;
}

export interface GitHubWorkflowRun {
  id: number;
  name: string;
  runNumber: number;
  event: string;
  status: string;
  conclusion: string | null;
  headBranch: string;
  headSha: string;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
  displayTitle: string;
}

export interface GitHubJobStep {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
}

export interface GitHubRunLogs {
  runId: number;
  jobs: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    htmlUrl: string;
    steps: GitHubJobStep[];
    logText: string;
  }>;
}

export interface GitHubReleaseAsset {
  id: number;
  name: string;
  size: number;
  downloadCount: number;
  contentType: string;
  browserDownloadUrl: string;
  isApk: boolean;
}

export interface GitHubRelease {
  id: number;
  tagName: string;
  name: string;
  body: string;
  prerelease: boolean;
  draft: boolean;
  createdAt: string;
  publishedAt: string | null;
  htmlUrl: string;
  assets: GitHubReleaseAsset[];
}

