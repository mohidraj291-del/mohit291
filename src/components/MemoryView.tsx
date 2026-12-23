import React, { useState } from 'react';
import { Brain, Plus, Trash2, Edit2, Check, X } from 'lucide-react';
import type { MemoryCategory, MemoryItem } from '../types';

interface MemoryViewProps {
  memories: MemoryItem[];
  onAdd: (category: MemoryCategory, content: string) => void;
  onUpdate: (id: string, updates: Partial<Pick<MemoryItem, 'category' | 'content' | 'enabled'>>) => void;
  onDelete: (id: string) => void;
}

const CATEGORIES: MemoryCategory[] = ['preference', 'fact', 'goal', 'project', 'language'];

export function MemoryView({ memories, onAdd, onUpdate, onDelete }: MemoryViewProps) {
  const [filter, setFilter] = useState<'all' | MemoryCategory>('all');
  const [category, setCategory] = useState<MemoryCategory>('preference');
  const [content, setContent] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    onAdd(category, content.trim());
    setContent('');
  };

  const filtered = filter === 'all' ? memories : memories.filter((m) => m.category === filter);
  const activeCount = memories.filter((m) => m.enabled).length;

  return (
    <div className="mx-auto max-w-5xl overflow-y-auto px-4 py-6 md:px-6">
      <div className="mb-6 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
        <div>
          <h2 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
            Long-Term Memory
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Approved memories help MOHIT personalize answers across conversations. Toggle, edit, or delete anytime.
          </p>
        </div>
        <p className="text-xs font-medium text-slate-500 tabular-nums dark:text-slate-400">
          {activeCount} active · {memories.length} total
        </p>
      </div>

      {/* Add Memory Form */}
      <form
        onSubmit={handleSubmit}
        className="mb-6 space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60"
      >
        <div className="flex flex-col gap-3 sm:flex-row">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as MemoryCategory)}
            className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c.charAt(0).toUpperCase() + c.slice(1)}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="e.g., Always explain coding topics with Kotlin examples and concise Bengali notes."
            className="flex-1 rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:text-slate-100"
          />
          <button
            type="submit"
            disabled={!content.trim()}
            className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950"
          >
            <Plus className="h-4 w-4" />
            <span>Save Memory</span>
          </button>
        </div>
      </form>

      {/* Filter Tabs */}
      <div className="mb-4 flex flex-wrap gap-1.5">
        {(['all', ...CATEGORIES] as const).map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setFilter(cat)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              filter === cat
                ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                : 'bg-slate-200/70 text-slate-700 hover:bg-slate-200 dark:bg-slate-800/80 dark:text-slate-300'
            }`}
          >
            {cat.charAt(0).toUpperCase() + cat.slice(1)}
          </button>
        ))}
      </div>

      {/* List */}
      <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900/60">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center py-14 text-center text-slate-500 dark:text-slate-400">
            <Brain className="mb-3 h-10 w-10 text-slate-300 dark:text-slate-700" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No saved memories yet
            </p>
            <p className="mt-1 max-w-sm text-xs">
              Add personal facts, language preferences, or ongoing projects above — or click “Remember” under any MOHIT reply.
            </p>
          </div>
        ) : (
          filtered.map((mem) => (
            <div key={mem.id} className="flex items-start justify-between gap-4 p-4">
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {mem.category.charAt(0).toUpperCase() + mem.category.slice(1)} ·{' '}
                  {mem.enabled ? 'Active in context' : 'Paused'} ·{' '}
                  {new Date(mem.updatedAt).toLocaleDateString()}
                </p>
                {editingId === mem.id ? (
                  <div className="mt-2 flex gap-2">
                    <input
                      type="text"
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      className="flex-1 rounded-lg border border-sky-500 bg-transparent px-3 py-1.5 text-sm focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (editText.trim()) onUpdate(mem.id, { content: editText.trim() });
                        setEditingId(null);
                      }}
                      className="rounded-lg bg-sky-600 p-2 text-white"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-lg bg-slate-200 p-2 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <p
                    className={`mt-1 text-sm leading-relaxed ${
                      mem.enabled
                        ? 'text-slate-900 dark:text-slate-100'
                        : 'text-slate-400 line-through'
                    }`}
                  >
                    {mem.content}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onUpdate(mem.id, { enabled: !mem.enabled })}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                    mem.enabled
                      ? 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                      : 'border-slate-300 text-slate-500 dark:border-slate-700'
                  }`}
                >
                  {mem.enabled ? 'On' : 'Off'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(mem.id);
                    setEditText(mem.content);
                  }}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                  aria-label="Edit memory"
                >
                  <Edit2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(mem.id)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                  aria-label="Delete memory"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
