import React, { useRef, useState } from 'react';
import {
  FileText,
  Calculator,
  Languages,
  Mail,
  BookOpen,
  CheckSquare,
  Upload,
  Plus,
  Trash2,
  Check,
  Sparkles,
} from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';
import { evaluateExpression } from '../lib/calculator';
import { sendDocumentApi, sendToolsApi } from '../lib/api';
import type { TaskItem, TaskPriority } from '../types';

interface ToolsViewProps {
  userId?: string;
  tasks: TaskItem[];
  onAddTask: (task: { title: string; notes?: string; priority: TaskPriority; dueDate?: string }) => void;
  onToggleTask: (id: string, completed: boolean) => void;
  onDeleteTask: (id: string) => void;
}

type ToolTab = 'pdf' | 'calc' | 'translate' | 'email' | 'study' | 'tasks';

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const CALC_KEYS = [
  ['sin(', 'cos(', 'tan(', 'sqrt('],
  ['(', ')', '^', '÷'],
  ['7', '8', '9', '×'],
  ['4', '5', '6', '−'],
  ['1', '2', '3', '+'],
  ['0', '.', 'pi', '='],
];

export function ToolsView({ userId, tasks, onAddTask, onToggleTask, onDeleteTask }: ToolsViewProps) {
  const [tab, setTab] = useState<ToolTab>('pdf');

  // PDF / Doc state
  const [docFile, setDocFile] = useState<{ name: string; mimeType: string; base64: string } | null>(null);
  const [docAction, setDocAction] = useState<'summarize' | 'keypoints' | 'qa' | 'quiz' | 'actions'>('summarize');
  const [docQuestion, setDocQuestion] = useState('');
  const [docOutput, setDocOutput] = useState('');
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Calculator state
  const [calcExpr, setCalcExpr] = useState('');
  const [calcResult, setCalcResult] = useState('');
  const [calcErr, setCalcErr] = useState('');
  const [calcHistory, setCalcHistory] = useState<Array<{ expr: string; res: string }>>([]);

  // Shared AI tool state (translate, email, study, tasks plan)
  const [toolInput, setToolInput] = useState('');
  const [targetLang, setTargetLang] = useState('Bengali (বাংলা)');
  const [tone, setTone] = useState('Professional');
  const [toolOutput, setToolOutput] = useState('');
  const [toolLoading, setToolLoading] = useState(false);
  const [toolError, setToolError] = useState<string | null>(null);

  // Task Planner state
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<TaskPriority>('medium');
  const [newTaskDue, setNewTaskDue] = useState('');

  const handleDocFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setDocError('File size must be 10 MB or less.');
      return;
    }
    const base64 = await fileToBase64(file);
    setDocFile({ name: file.name, mimeType: file.type || 'text/plain', base64 });
    setDocError(null);
    e.target.value = '';
  };

  const runDocAnalysis = async () => {
    if (!docFile) return;
    setDocLoading(true);
    setDocError(null);
    try {
      const res = await sendDocumentApi({
        userId,
        fileName: docFile.name,
        mimeType: docFile.mimeType,
        base64: docFile.base64,
        action: docAction,
        question: docAction === 'qa' ? docQuestion : undefined,
      });
      setDocOutput(res.text);
    } catch (err) {
      setDocError(err instanceof Error ? err.message : 'Document analysis failed.');
    } finally {
      setDocLoading(false);
    }
  };

  const pressCalc = (key: string) => {
    setCalcErr('');
    if (key === '=') {
      try {
        const res = evaluateExpression(calcExpr);
        setCalcResult(res);
        setCalcHistory((prev) => [{ expr: calcExpr, res }, ...prev].slice(0, 8));
      } catch (err) {
        setCalcErr(err instanceof Error ? err.message : 'Invalid expression');
      }
      return;
    }
    setCalcExpr((prev) => prev + key);
  };

  const runAiTool = async (mode: 'translate' | 'email' | 'document' | 'study' | 'tasks') => {
    if (!toolInput.trim()) return;
    setToolLoading(true);
    setToolError(null);
    try {
      const res = await sendToolsApi({
        userId,
        tool: mode,
        input: toolInput.trim(),
        targetLanguage: targetLang,
        tone,
      });
      setToolOutput(res.text);
    } catch (err) {
      setToolError(err instanceof Error ? err.message : 'Tool request failed.');
    } finally {
      setToolLoading(false);
    }
  };

  const handleCreateTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    onAddTask({
      title: newTaskTitle.trim(),
      priority: newTaskPriority,
      dueDate: newTaskDue || undefined,
    });
    setNewTaskTitle('');
    setNewTaskDue('');
  };

  const TABS: Array<{ id: ToolTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'pdf', label: 'PDF & Docs', icon: FileText },
    { id: 'calc', label: 'Calculator', icon: Calculator },
    { id: 'translate', label: 'Translator', icon: Languages },
    { id: 'email', label: 'Email & Drafts', icon: Mail },
    { id: 'study', label: 'Study Helper', icon: BookOpen },
    { id: 'tasks', label: 'Tasks', icon: CheckSquare },
  ];

  return (
    <div className="mx-auto max-w-6xl overflow-y-auto px-4 py-6 md:px-6">
      <div className="mb-5">
        <h2 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
          AI Tools Suite
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          PDF reader & summarizer, scientific calculator, translator, email & document drafter, study tutor, and task planner.
        </p>
      </div>

      {/* Tool Tabs */}
      <div className="mb-6 flex flex-wrap gap-1.5">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setToolOutput('');
                setToolError(null);
              }}
              className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition whitespace-nowrap ${
                tab === t.id
                  ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* PDF & Documents */}
      {tab === 'pdf' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-5">
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf,.txt,.md,.csv,.json"
              className="hidden"
              onChange={handleDocFile}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex w-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 py-8 text-center transition hover:border-sky-500 dark:border-slate-700"
            >
              <Upload className="mb-2 h-6 w-6 text-slate-400" />
              <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                {docFile ? docFile.name : 'Upload PDF, TXT, MD, CSV, or JSON'}
              </span>
              <span className="mt-1 text-[11px] text-slate-500">Maximum 10 MB</span>
            </button>

            <div className="grid grid-cols-2 gap-1.5">
              {[
                { id: 'summarize', label: 'Summarize' },
                { id: 'keypoints', label: 'Key Points' },
                { id: 'qa', label: 'Ask Question' },
                { id: 'quiz', label: 'Practice Quiz' },
                { id: 'actions', label: 'Action Items' },
              ].map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setDocAction(a.id as typeof docAction)}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                    docAction === a.id
                      ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  {a.label}
                </button>
              ))}
            </div>

            {docAction === 'qa' && (
              <input
                type="text"
                value={docQuestion}
                onChange={(e) => setDocQuestion(e.target.value)}
                placeholder="Ask a specific question about this document..."
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
              />
            )}

            <button
              type="button"
              onClick={runDocAnalysis}
              disabled={!docFile || docLoading}
              className="flex min-h-[44px] w-full items-center justify-center rounded-xl bg-sky-600 text-sm font-medium text-white transition hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950"
            >
              {docLoading ? 'Analyzing Document...' : 'Analyze Document'}
            </button>

            {docError && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300">
                {docError}
              </p>
            )}
          </div>

          <div className="min-h-[300px] rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-7">
            <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Document Output
            </h3>
            {docLoading ? (
              <div className="space-y-3 py-6">
                <div className="h-4 w-2/3 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-full animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-5/6 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
              </div>
            ) : docOutput ? (
              <MarkdownRenderer content={docOutput} />
            ) : (
              <p className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                Upload a PDF or text file to generate summaries, key takeaways, quizzes, or Q&A answers.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Scientific Calculator */}
      {tab === 'calc' && (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 md:col-span-7">
            <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-right dark:border-slate-800 dark:bg-slate-950">
              <input
                type="text"
                value={calcExpr}
                onChange={(e) => {
                  setCalcExpr(e.target.value);
                  setCalcErr('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') pressCalc('=');
                }}
                placeholder="Type e.g. sin(30) + sqrt(144)"
                className="w-full bg-transparent text-right font-mono text-lg text-slate-900 focus:outline-none dark:text-slate-100"
              />
              <div className="mt-2 min-h-[32px] font-mono text-2xl font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                {calcErr ? <span className="text-sm text-red-500">{calcErr}</span> : calcResult || '0'}
              </div>
            </div>

            <div className="mb-2 grid grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => {
                  setCalcExpr('');
                  setCalcResult('');
                  setCalcErr('');
                }}
                className="col-span-2 rounded-xl bg-red-500/10 py-2.5 text-xs font-medium text-red-600 hover:bg-red-500/20 dark:text-red-300"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => setCalcExpr((p) => p.slice(0, -1))}
                className="rounded-xl bg-slate-100 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
              >
                Backspace
              </button>
              <button
                type="button"
                onClick={() => pressCalc('log(')}
                className="rounded-xl bg-slate-100 py-2.5 font-mono text-xs text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
              >
                log(
              </button>
            </div>

            <div className="grid grid-cols-4 gap-2">
              {CALC_KEYS.flat().map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => pressCalc(k)}
                  className={`min-h-[46px] rounded-xl font-mono text-sm font-medium transition ${
                    k === '='
                      ? 'bg-sky-600 text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950'
                      : 'border border-slate-200 bg-white text-slate-900 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 md:col-span-5">
            <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Calculation History
            </h3>
            {calcHistory.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                Supports trigonometry (degrees), sqrt, log, ln, exponents, pi, and parentheses.
              </p>
            ) : (
              <div className="space-y-2">
                {calcHistory.map((h, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      setCalcExpr(h.expr);
                      setCalcResult(h.res);
                    }}
                    className="flex w-full items-center justify-between rounded-lg border-b border-slate-100 px-2 py-2 text-left font-mono text-xs hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                  >
                    <span className="truncate text-slate-500 dark:text-slate-400">{h.expr}</span>
                    <span className="ml-3 font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                      = {h.res}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Translator / Email & Document / Study Helper */}
      {(tab === 'translate' || tab === 'email' || tab === 'study') && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-5">
            {tab === 'translate' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Target Language
                </label>
                <select
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option>Bengali (বাংলা)</option>
                  <option>English</option>
                  <option>Hindi (हिन्दी)</option>
                  <option>Banglish</option>
                  <option>Arabic</option>
                  <option>Spanish</option>
                  <option>French</option>
                  <option>Japanese</option>
                </select>
              </div>
            )}

            {tab === 'email' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Tone
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {['Professional', 'Friendly', 'Formal', 'Persuasive', 'Short'].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTone(t)}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                        tone === t
                          ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                {tab === 'translate'
                  ? 'Text to translate'
                  : tab === 'email'
                  ? 'Describe the email or document you need'
                  : 'Enter a topic, homework question, or math problem'}
              </label>
              <textarea
                rows={6}
                value={toolInput}
                onChange={(e) => setToolInput(e.target.value)}
                placeholder={
                  tab === 'translate'
                    ? 'Paste text in any language...'
                    : tab === 'email'
                    ? 'e.g., Write a leave request email for 3 days next week...'
                    : 'e.g., Solve x² - 5x + 6 = 0 step by step and explain factoring...'
                }
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => runAiTool(tab)}
                disabled={toolLoading || !toolInput.trim()}
                className="flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-sky-600 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950"
              >
                {toolLoading
                  ? 'Working...'
                  : tab === 'translate'
                  ? 'Translate'
                  : tab === 'email'
                  ? 'Draft Email'
                  : 'Explain & Solve'}
              </button>
              {tab === 'email' && (
                <button
                  type="button"
                  onClick={() => runAiTool('document')}
                  disabled={toolLoading || !toolInput.trim()}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Full Doc
                </button>
              )}
            </div>

            {toolError && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300">
                {toolError}
              </p>
            )}
          </div>

          <div className="min-h-[300px] rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-7">
            <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Result
            </h3>
            {toolLoading ? (
              <div className="space-y-3 py-6">
                <div className="h-4 w-2/3 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-full animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-5/6 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
              </div>
            ) : toolOutput ? (
              <MarkdownRenderer content={toolOutput} />
            ) : (
              <p className="py-14 text-center text-xs text-slate-500 dark:text-slate-400">
                Enter your prompt on the left and run the tool.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Task Planner */}
      {tab === 'tasks' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <form
              onSubmit={handleCreateTask}
              className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900/60 sm:flex-row"
            >
              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Add a new task..."
                className="flex-1 rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
              />
              <select
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(e.target.value as TaskPriority)}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
              <input
                type="date"
                value={newTaskDue}
                onChange={(e) => setNewTaskDue(e.target.value)}
                className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-xs dark:border-slate-700"
              />
              <button
                type="submit"
                className="flex items-center justify-center gap-1 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
              >
                <Plus className="h-4 w-4" />
                <span>Add</span>
              </button>
            </form>

            <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900/60">
              {tasks.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                  No tasks yet. Add your first task above or generate a study/project plan on the right.
                </p>
              ) : (
                tasks.map((task) => (
                  <div key={task.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                    <button
                      type="button"
                      onClick={() => onToggleTask(task.id, !task.completed)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                          task.completed
                            ? 'border-sky-500 bg-sky-500 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {task.completed && <Check className="h-3.5 w-3.5" />}
                      </span>
                      <div className="min-w-0">
                        <p
                          className={`truncate text-sm font-medium ${
                            task.completed
                              ? 'text-slate-400 line-through'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {task.title}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {task.priority.charAt(0).toUpperCase() + task.priority.slice(1)} priority
                          {task.dueDate ? ` · Due ${task.dueDate}` : ''}
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteTask(task.id)}
                      className="rounded-lg p-2 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                      aria-label="Delete task"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-5">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-sky-500" />
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                AI Action Plan Generator
              </h3>
            </div>
            <textarea
              rows={3}
              value={toolInput}
              onChange={(e) => setToolInput(e.target.value)}
              placeholder="Describe a goal (e.g., Launch my Android app in 30 days)..."
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-slate-700"
            />
            <button
              type="button"
              onClick={() => runAiTool('tasks')}
              disabled={toolLoading || !toolInput.trim()}
              className="w-full rounded-xl bg-slate-900 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-950"
            >
              {toolLoading ? 'Planning...' : 'Generate Plan'}
            </button>
            {toolError && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300">
                {toolError}
              </p>
            )}
            {toolOutput && (
              <div className="max-h-72 overflow-y-auto border-t border-slate-200 pt-3 dark:border-slate-800">
                <MarkdownRenderer content={toolOutput} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
