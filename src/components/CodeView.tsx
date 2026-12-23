import { useRef, useState } from 'react';
import { Play, Square, Copy, Check, Download, Code2 } from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';
import { streamCodeApi } from '../lib/api';

const LANGUAGES = [
  'Kotlin',
  'Java',
  'Python',
  'JavaScript',
  'HTML',
  'CSS',
  'HTML/CSS',
  'C++',
  'C',
  'PHP',
  'Bash/Termux',
];

const TASKS = [
  { id: 'generate', label: 'Generate Code' },
  { id: 'debug', label: 'Debug Errors' },
  { id: 'fix', label: 'Fix Code' },
  { id: 'explain', label: 'Explain Line by Line' },
  { id: 'android', label: 'Android App' },
  { id: 'termux', label: 'Termux Tool' },
];

const FILE_EXT: Record<string, string> = {
  Java: 'java',
  Python: 'py',
  C: 'c',
  'C++': 'cpp',
  JavaScript: 'js',
  HTML: 'html',
  CSS: 'css',
  'HTML/CSS': 'html',
  Kotlin: 'kt',
  PHP: 'php',
  'Bash/Termux': 'sh',
};

export function CodeView({ userId }: { userId?: string }) {
  const [language, setLanguage] = useState('Kotlin');
  const [task, setTask] = useState('generate');
  const [prompt, setPrompt] = useState('');
  const [existingCode, setExistingCode] = useState('');
  const [output, setOutput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const bufRef = useRef('');
  const rafRef = useRef<number | null>(null);

  const needsExisting = task === 'debug' || task === 'fix' || task === 'explain';

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setLoading(false);
  };

  const handleRun = async () => {
    if ((!prompt.trim() && !existingCode.trim()) || loading) return;
    setLoading(true);
    setError(null);
    setOutput('');
    bufRef.current = '';
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await streamCodeApi(
        {
          userId,
          language,
          task,
          prompt: prompt.trim() || `${task} this ${language} code`,
          existingCode: existingCode.trim() || undefined,
        },
        (chunk) => {
          bufRef.current += chunk;
          if (rafRef.current === null) {
            rafRef.current = requestAnimationFrame(() => {
              rafRef.current = null;
              setOutput(bufRef.current);
            });
          }
        },
        controller.signal
      );
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setOutput(res.text);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : 'Coding request failed.');
      }
    } finally {
      abortRef.current = null;
      setLoading(false);
    }
  };

  const handleCopyAll = async () => {
    if (!output) return;
    await navigator.clipboard.writeText(output);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleExport = () => {
    if (!output) return;
    // Extract first fenced block if present
    const match = output.match(/```[\w+-]*\n([\s\S]*?)```/);
    const content = match ? match[1] : output;
    const ext = FILE_EXT[language] || 'txt';
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mohit-${task}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto grid h-full max-w-7xl grid-cols-1 gap-5 overflow-y-auto px-4 py-5 lg:grid-cols-12 md:px-6">
      {/* Left: Controls & Input */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-5">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            AI Coding Studio
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Build Android apps, Termux tools, scripts, and debug code across 11 language options.
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
            Language
          </label>
          <div className="flex flex-wrap gap-1.5">
            {LANGUAGES.map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => setLanguage(lang)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  language === lang
                    ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {lang}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
            Task Mode
          </label>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {TASKS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTask(t.id)}
                className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                  task === t.id
                    ? 'border-sky-500 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
            What do you want to build or solve?
          </label>
          <textarea
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={
              task === 'android'
                ? 'e.g., Create a Jetpack Compose voice recorder screen with permissions...'
                : task === 'termux'
                ? 'e.g., Write a Termux bash script to monitor battery and storage...'
                : 'Describe your feature, algorithm, or error...'
            }
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:text-slate-100"
          />
        </div>

        {(needsExisting || existingCode) && (
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Existing Source Code
            </label>
            <textarea
              rows={6}
              value={existingCode}
              onChange={(e) => setExistingCode(e.target.value)}
              placeholder="Paste your code here to debug, fix, or explain line by line..."
              className="w-full rounded-xl border border-slate-300 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none dark:border-slate-700"
            />
          </div>
        )}

        {loading ? (
          <button
            type="button"
            onClick={handleStop}
            className="mt-auto flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 text-sm font-medium text-slate-950 transition hover:bg-amber-400"
          >
            <Square className="h-4 w-4 fill-current" />
            <span>Stop Generating</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleRun}
            disabled={!prompt.trim() && !existingCode.trim()}
            className="mt-auto flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-medium text-white transition hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
          >
            <Play className="h-4 w-4" />
            <span>Run Coding Assistant</span>
          </button>
        )}

        {error && (
          <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300">
            {error}
          </p>
        )}
      </div>

      {/* Right: Code Output */}
      <div className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-7">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
          <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-slate-100">
            <Code2 className="h-4 w-4 text-sky-500" />
            <span>Output · {language}</span>
          </div>
          {output && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyAll}
                className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Copied' : 'Copy All'}</span>
              </button>
              <button
                type="button"
                onClick={handleExport}
                className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export .{FILE_EXT[language] || 'txt'}</span>
              </button>
            </div>
          )}
        </div>

        <div className="mt-4 flex-1 overflow-y-auto">
          {loading && !output ? (
            <div className="space-y-3 py-8">
              <div className="h-4 w-2/3 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-32 w-full animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
              <div className="h-4 w-1/2 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
            </div>
          ) : output ? (
            <>
              <MarkdownRenderer content={output} />
              {loading && (
                <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-sky-500 align-middle" />
              )}
            </>
          ) : (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center text-slate-500 dark:text-slate-400">
              <Code2 className="mb-3 h-10 w-10 text-slate-300 dark:text-slate-700" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Ready to write, debug, or explain code
              </p>
              <p className="mt-1 max-w-sm text-xs">
                Select a language and task mode on the left. Export generated source files directly in one tap.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
