import React, { useRef, useState } from 'react';
import { Eye, Upload, Trash2, X } from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';
import { sendVisionApi } from '../lib/api';
import type { ImageRecord } from '../types';

interface StudioViewProps {
  userId?: string;
  history: ImageRecord[];
  onAddRecord: (record: Omit<ImageRecord, 'id' | 'ownerId' | 'createdAt'>) => void;
  onDeleteRecord: (id: string) => void;
}

function readImageFile(file: File): Promise<{ base64: string; mimeType: string; preview: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const preview = String(reader.result || '');
      const idx = preview.indexOf(',');
      resolve({
        base64: idx >= 0 ? preview.slice(idx + 1) : preview,
        mimeType: file.type || 'image/jpeg',
        preview,
      });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function StudioView({ userId, history, onAddRecord, onDeleteRecord }: StudioViewProps) {
  const [prompt, setPrompt] = useState('');
  const [uploaded, setUploaded] = useState<{
    base64: string;
    mimeType: string;
    preview: string;
    name: string;
  } | null>(null);
  const [resultImage, setResultImage] = useState<string | null>(null);
  const [visionAnswer, setVisionAnswer] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileRef = useRef<HTMLInputElement | null>(null);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select a valid image file (PNG, JPG, WebP).');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Please keep uploaded images under 10 MB.');
      return;
    }
    const parsed = await readImageFile(file);
    setUploaded({ ...parsed, name: file.name });
    setError(null);
    e.target.value = '';
  };

  const handleAnalyze = async () => {
    if (loading) return;
    setError(null);
    if (!uploaded) {
      setError('Please upload a photograph or image to analyze.');
      return;
    }
    setLoading(true);
    try {
      const q =
        prompt.trim() ||
        'Describe this image in detail and note any text, objects, or key elements.';
      const res = await sendVisionApi({
        userId,
        prompt: q,
        imageBase64: uploaded.base64,
        mimeType: uploaded.mimeType,
      });
      setVisionAnswer(res.text);
      setResultImage(uploaded.preview);
      onAddRecord({ prompt: q, mode: 'vision', summary: res.text.slice(0, 1000) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Vision analysis failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl overflow-y-auto px-4 py-6 md:px-6">
      <div className="mb-5">
        <h2 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
          Vision Studio
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Upload any photograph or screenshot to extract text, describe scenes, or ask questions.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Controls */}
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-5">
          <div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleFile}
            />
            {uploaded ? (
              <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
                <img
                  src={uploaded.preview}
                  alt="Uploaded preview"
                  className="max-h-56 w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => setUploaded(null)}
                  className="absolute right-2 top-2 rounded-full bg-slate-950/75 p-1.5 text-white hover:bg-slate-950"
                  aria-label="Remove uploaded image"
                >
                  <X className="h-4 w-4" />
                </button>
                <p className="truncate bg-slate-100 px-3 py-1.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {uploaded.name}
                </p>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex w-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 py-10 text-center transition hover:border-sky-500 dark:border-slate-700"
              >
                <Upload className="mb-2 h-6 w-6 text-slate-400" />
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Tap to upload an image
                </span>
                <span className="mt-1 text-[11px] text-slate-500">
                  PNG, JPG, or WebP up to 10 MB
                </span>
              </button>
            )}
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Ask anything about this image
            </label>
            <textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g., Extract all text from this image and explain the diagram..."
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:text-slate-100"
            />
          </div>

          <button
            type="button"
            onClick={handleAnalyze}
            disabled={loading}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-medium text-white transition hover:bg-sky-500 disabled:opacity-40 dark:bg-sky-500 dark:text-slate-950"
          >
            <Eye className="h-4 w-4" />
            <span>{loading ? 'Analyzing...' : 'Analyze Image'}</span>
          </button>

          {error && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
        </div>

        {/* Result Viewport */}
        <div className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60 lg:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Analysis Output
            </h3>
          </div>

          <div className="mt-4 flex flex-1 flex-col items-center justify-center">
            {loading ? (
              <div className="flex flex-col items-center gap-3 py-14 text-sm text-slate-500 dark:text-slate-400">
                <div className="h-10 w-10 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" />
                <span>Analyzing image...</span>
              </div>
            ) : visionAnswer ? (
              <div className="w-full space-y-4">
                {resultImage && (
                  <img
                    src={resultImage}
                    alt="Analyzed source"
                    className="max-h-56 w-auto rounded-xl border border-slate-200 object-contain dark:border-slate-800"
                  />
                )}
                <MarkdownRenderer content={visionAnswer} />
              </div>
            ) : (
              <div className="flex flex-col items-center py-14 text-center text-slate-500 dark:text-slate-400">
                <Eye className="mb-3 h-10 w-10 text-slate-300 dark:text-slate-700" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Your analysis will appear here
                </p>
                <p className="mt-1 max-w-sm text-xs">
                  Upload a photo, chart, document screenshot, or diagram and MOHIT will inspect it
                  and answer your questions.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* History */}
      <div className="mt-8">
        <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
          Vision History ({history.length})
        </h3>
        {history.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-800">
            No vision analyses yet. Prompts and summaries are saved here automatically.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {history.map((item) => (
              <div
                key={item.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900/60"
              >
                <div>
                  {item.dataUrl && (
                    <img
                      src={item.dataUrl}
                      alt={item.prompt}
                      className="mb-2.5 h-32 w-full rounded-lg object-cover"
                    />
                  )}
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {item.mode.toUpperCase()}
                  </p>
                  <p className="mt-1 line-clamp-2 text-xs font-medium text-slate-900 dark:text-slate-100">
                    {item.prompt}
                  </p>
                  {item.summary && (
                    <p className="mt-1 line-clamp-2 text-xs text-slate-500 dark:text-slate-400">
                      {item.summary}
                    </p>
                  )}
                </div>
                <div className="mt-3 flex items-center justify-between text-[11px] text-slate-400">
                  <span className="tabular-nums">
                    {new Date(item.createdAt).toLocaleDateString()}
                  </span>
                  <button
                    type="button"
                    onClick={() => onDeleteRecord(item.id)}
                    className="text-slate-400 hover:text-red-500"
                    aria-label="Delete history item"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
