import React, { useState } from 'react';
import { Search, ExternalLink, Globe } from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';
import { sendSearchApi } from '../lib/api';
import type { SearchSource } from '../types';

const CATEGORIES = [
  { id: 'all', label: 'All Web' },
  { id: 'news', label: 'News' },
  { id: 'tech', label: 'Technology' },
  { id: 'entertainment', label: 'Movies & TV' },
  { id: 'education', label: 'Education' },
  { id: 'summarize_url', label: 'Summarize URL' },
];

export function SearchView({ userId }: { userId?: string }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string>('');
  const [sources, setSources] = useState<SearchSource[]>([]);
  const [liveSearchAvailable, setLiveSearchAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);

  const handleSearch = async (e?: React.FormEvent, overrideQuery?: string) => {
    if (e) e.preventDefault();
    const q = (overrideQuery ?? query).trim();
    if (!q || loading) return;
    setQuery(q);
    setLoading(true);
    setError(null);
    setLiveSearchAvailable(true);
    try {
      const res = await sendSearchApi({ userId, query: q, category });
      setResult(res.text);
      setSources(res.sources || []);
      setLiveSearchAvailable(res.liveSearchAvailable !== false);
      setRecent((prev) => [q, ...prev.filter((item) => item !== q)].slice(0, 6));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl overflow-y-auto px-4 py-6 md:px-6">
      <div className="mb-6">
        <h2 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
          Live Internet Search
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Real-time web search, news, technology research, entertainment info, and website summarization with verified clickable sources.
        </p>
      </div>

      {/* Category Filter Tabs */}
      <div className="mb-4 flex flex-wrap gap-1.5">
        {CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setCategory(cat.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              category === cat.id
                ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                : 'bg-slate-200/70 text-slate-700 hover:bg-slate-200 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      <form onSubmit={handleSearch} className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              category === 'summarize_url'
                ? 'Paste a website URL (https://...) to summarize...'
                : 'Search current news, movies, tech specs, or ask in Bengali/Hindi/Banglish...'
            }
            className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 text-sm text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
        <button
          type="submit"
          disabled={loading || !query.trim()}
          className="min-h-[46px] rounded-xl bg-sky-600 px-5 text-sm font-medium text-white transition hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950"
        >
          {loading ? 'Searching...' : 'Search'}
        </button>
      </form>

      {recent.length > 0 && !loading && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <span>Recent:</span>
          {recent.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => handleSearch(undefined, q)}
              className="truncate text-sky-600 hover:underline dark:text-sky-400"
            >
              {q}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="mt-5 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-600 dark:text-red-300">
          {error}
        </div>
      )}

      {loading && (
        <div className="mt-6 space-y-3 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="h-4 w-1/3 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
          <div className="h-4 w-full animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
          <div className="h-4 w-5/6 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
        </div>
      )}

      {!loading && result && (
        <div className="mt-6 space-y-4">
          {!liveSearchAvailable && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300">
              Live web search quota is unavailable on this API key — answered from general knowledge without live web citations.
            </div>
          )}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-8">
              <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Search Summary
              </h3>
              <MarkdownRenderer content={result} />
            </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-4">
            <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Verified Sources ({sources.length})
            </h3>
            {sources.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No external links returned for this query.
              </p>
            ) : (
              <div className="space-y-3">
                {sources.map((src, idx) => {
                  let host = src.url;
                  try {
                    host = new URL(src.url).hostname;
                  } catch {
                    // ignore
                  }
                  return (
                    <a
                      key={`${src.url}-${idx}`}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block border-b border-slate-100 pb-2.5 transition last:border-b-0 hover:opacity-80 dark:border-slate-800"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="line-clamp-2 text-xs font-medium text-sky-600 dark:text-sky-400">
                          {src.title || host}
                        </p>
                        <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {host}
                      </p>
                    </a>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        </div>
      )}

      {!loading && !result && !error && (
        <div className="mt-10 flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 py-14 text-center dark:border-slate-800">
          <Globe className="mb-3 h-10 w-10 text-slate-400 dark:text-slate-600" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Search the live web with citations
          </p>
          <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
            Try searching today&apos;s top technology stories, upcoming movie releases, or switch to Summarize URL to digest any article.
          </p>
        </div>
      )}
    </div>
  );
}
