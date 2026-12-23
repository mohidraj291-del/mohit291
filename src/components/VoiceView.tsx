import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Square,
  Volume2,
  VolumeX,
  Trash2,
  RotateCcw,
  PhoneOff,
  Radio,
  Sparkles,
} from 'lucide-react';
import { JarvisOrb, type OrbState } from './JarvisOrb';
import { MarkdownRenderer } from './MarkdownRenderer';
import { streamChatApi, streamTtsApi, sendTtsApi, sendTranscribeApi, formatApiError, resolveApiUrl, getEffectiveBackendApiUrl, type ApiError } from '../lib/api';
import { loadVoiceHistory, saveVoiceHistory, makeId } from '../lib/storage';
import type { UserPreferences, VoiceHistoryEntry } from '../types';

interface VoiceViewProps {
  userId?: string;
  prefs: UserPreferences;
  memories: string[];
  onUpdateWakeWord: (word: string) => void;
}

interface VoiceTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

const LANG_OPTIONS = [
  { code: 'auto', label: 'Auto (EN / BN / Banglish / HI)' },
  { code: 'en-US', label: 'English' },
  { code: 'bn-BD', label: 'বাংলা (Bengali)' },
  { code: 'hi-IN', label: 'हिन्दी (Hindi)' },
];

const SPEECH_START_HOLD_MS = 95;
const SILENCE_END_MS = 1150;
const MIN_UTTERANCE_MS = 320;
const MAX_UTTERANCE_MS = 18_000;
const BARGE_IN_HOLD_MS = 340;

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function pcm16ToFloat32(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const floats = new Float32Array(new ArrayBuffer(sampleCount * 4));
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    floats[i] = view.getInt16(i * 2, true) / 32768;
  }
  return floats;
}

function detectSpeechLangTag(text: string, fallback: string): string {
  if (/[\u0980-\u09FF]/.test(text)) return 'bn-BD';
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  return fallback === 'auto' ? 'en-US' : fallback;
}

function codeWrittenNote(langTag: string, langName?: string): string {
  const label = langName ? `${langName} ` : '';
  if (langTag.startsWith('bn')) {
    return `আমি ${label ? label + 'কোডটি ' : 'কোডটি '}স্ক্রিনে লিখে দিয়েছি।`;
  }
  if (langTag.startsWith('hi')) {
    return `मैंने ${label ? label + 'कोड ' : 'कोड '}स्क्रीन पर लिख दिया है।`;
  }
  return `I've written the ${label}code on screen for you.`;
}

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[#*_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getBestWebSpeechVoice(langTag: string): SpeechSynthesisVoice | null {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const lower = langTag.toLowerCase();
  const prefix = lower.split('-')[0];
  return (
    voices.find((v) => v.lang.toLowerCase() === lower) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
    voices.find((v) => /natural|google|samantha|aria|guy/i.test(v.name) && v.lang.startsWith('en')) ||
    null
  );
}

export function VoiceView({ userId, prefs, memories, onUpdateWakeWord }: VoiceViewProps) {
  const [orbState, setOrbState] = useState<OrbState>('idle');
  const [sessionActive, setSessionActive] = useState(false);
  const [muted, setMuted] = useState(false);
  const [bargeInEnabled, setBargeInEnabled] = useState(true);
  const [wakeWordEnabled, setWakeWordEnabled] = useState(false);
  const [voiceLang, setVoiceLang] = useState('auto');
  const [audioLevel, setAudioLevel] = useState(0);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [voiceEngineNote, setVoiceEngineNote] = useState<string | null>(null);
  const [sessionTurns, setSessionTurns] = useState<VoiceTurn[]>([]);
  const [history, setHistory] = useState<VoiceHistoryEntry[]>(() => loadVoiceHistory());
  const [rightTab, setRightTab] = useState<'transcript' | 'history'>('transcript');
  const [wakeInput, setWakeInput] = useState(prefs.wakeWord || 'Hey Mohit');

  // Mutable refs to eliminate stale closures inside audio/RAF/async callbacks
  const orbStateRef = useRef<OrbState>('idle');
  const sessionActiveRef = useRef(false);
  const mutedRef = useRef(false);
  const bargeInRef = useRef(true);
  const wakeWordEnabledRef = useRef(false);
  const voiceLangRef = useRef('auto');
  const sessionTurnsRef = useRef<VoiceTurn[]>([]);
  const prefsRef = useRef(prefs);
  const memoriesRef = useRef(memories);
  const userIdRef = useRef(userId);
  const mountedRef = useRef(true);

  orbStateRef.current = orbState;
  sessionActiveRef.current = sessionActive;
  mutedRef.current = muted;
  bargeInRef.current = bargeInEnabled;
  wakeWordEnabledRef.current = wakeWordEnabled;
  voiceLangRef.current = voiceLang;
  sessionTurnsRef.current = sessionTurns;
  prefsRef.current = prefs;
  memoriesRef.current = memories;
  userIdRef.current = userId;

  // Audio capture & playback refs
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef(0);
  const htmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const discardRecordingRef = useRef(false);
  const rafRef = useRef<number>(0);

  // Concurrency / cancellation guards
  const playbackGenRef = useRef(0);
  const streamAbortRef = useRef<AbortController | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const ttsQueueRef = useRef<Array<{ text: string; langTag: string }>>([]);
  const ttsWorkerRunningRef = useRef(false);
  const aiDoneRef = useRef(false);
  const ttsStreamDisabledRef = useRef(false); // flips true if /api/tts/stream returns 404 on stale server
  const neuralTtsCooldownUntilRef = useRef(0);

  // VAD state refs
  const noiseFloorRef = useRef(0.015);
  const speechStartedRef = useRef(false);
  const speechStartAtRef = useRef(0);
  const aboveThreshSinceRef = useRef(0);
  const lastVoiceAtRef = useRef(0);
  const bargeInSinceRef = useRef(0);
  const isRecordingTurnRef = useRef(false);

  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [sessionTurns]);

  const setSafeState = useCallback((next: OrbState) => {
    if (!mountedRef.current) return;
    orbStateRef.current = next;
    setOrbState(next);
  }, []);

  const ensureOutputContext = useCallback(() => {
    if (!outputCtxRef.current || outputCtxRef.current.state === 'closed') {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx({ sampleRate: 24000 });
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.connect(ctx.destination);
      outputCtxRef.current = ctx;
      outputAnalyserRef.current = analyser;
      nextStartTimeRef.current = 0;
    }
    if (outputCtxRef.current.state === 'suspended') {
      outputCtxRef.current.resume().catch(() => {});
    }
    return outputCtxRef.current;
  }, []);

  const stopAllAudio = useCallback(() => {
    playbackGenRef.current += 1;
    ttsQueueRef.current = [];
    ttsWorkerRunningRef.current = false;
    aiDoneRef.current = false;

    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }

    for (const src of activeSourcesRef.current) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already-stopped source
      }
    }
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;

    if (htmlAudioRef.current) {
      htmlAudioRef.current.pause();
      htmlAudioRef.current.src = '';
      htmlAudioRef.current = null;
    }

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const abortTurnNetwork = useCallback(() => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort();
      streamAbortRef.current = null;
    }
    if (transcribeAbortRef.current) {
      transcribeAbortRef.current.abort();
      transcribeAbortRef.current = null;
    }
  }, []);

  const cancelRecorder = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      discardRecordingRef.current = true;
      try {
        rec.stop();
      } catch {
        // Ignore
      }
    }
    mediaRecorderRef.current = null;
    isRecordingTurnRef.current = false;
    speechStartedRef.current = false;
    aboveThreshSinceRef.current = 0;
    bargeInSinceRef.current = 0;
  }, []);

  const closeMic = useCallback(() => {
    cancelRecorder();
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
      inputAnalyserRef.current = null;
    }
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    if (mountedRef.current) setAudioLevel(0);
  }, [cancelRecorder]);

  // Ref holder so audio completion and barge-in can cleanly re-enter listening without circular deps
  const beginListeningTurnRef = useRef<() => void>(() => {});
  const processUserUtteranceRef = useRef<(text: string) => void>(() => {});

  const maybeFinishSpeaking = useCallback(
    (gen: number) => {
      if (gen !== playbackGenRef.current) return;
      if (
        aiDoneRef.current &&
        !ttsWorkerRunningRef.current &&
        ttsQueueRef.current.length === 0 &&
        activeSourcesRef.current.size === 0 &&
        !htmlAudioRef.current
      ) {
        if (sessionActiveRef.current) {
          beginListeningTurnRef.current();
        } else {
          setSafeState('idle');
        }
      }
    },
    [setSafeState]
  );

  const schedulePcmChunk = useCallback(
    (base64Pcm: string, sampleRate: number, gen: number) => {
      if (gen !== playbackGenRef.current || mutedRef.current) return;
      const ctx = ensureOutputContext();
      const analyser = outputAnalyserRef.current;
      const bytes = decodeBase64ToBytes(base64Pcm);
      if (bytes.byteLength < 2) return;
      const floats = pcm16ToFloat32(bytes);
      const buffer = ctx.createBuffer(1, floats.length, sampleRate);
      buffer.copyToChannel(floats, 0);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(analyser || ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.035, nextStartTimeRef.current);
      nextStartTimeRef.current = startAt + buffer.duration;
      activeSourcesRef.current.add(source);

      if (orbStateRef.current !== 'speaking') {
        setSafeState('speaking');
        setStatusNote('MOHIT is speaking — speak anytime to interrupt');
      }

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        source.disconnect();
        if (gen !== playbackGenRef.current) return;
        maybeFinishSpeaking(gen);
      };

      try {
        source.start(startAt);
      } catch {
        activeSourcesRef.current.delete(source);
      }
    },
    [ensureOutputContext, maybeFinishSpeaking, setSafeState]
  );

  const speakWithBrowserFallback = useCallback(
    (text: string, langTag: string, gen: number): Promise<void> => {
      return new Promise((resolve) => {
        if (gen !== playbackGenRef.current || mutedRef.current || !('speechSynthesis' in window)) {
          resolve();
          return;
        }
        setSafeState('speaking');
        setStatusNote('MOHIT is speaking — speak or tap Interrupt anytime');
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(safetyTimer);
          resolve();
        };
        // Safety timer prevents stuck SPEAKING state if a browser drops onend after cancel()
        const estMs = Math.min(35_000, Math.max(4_000, text.length * 105));
        const safetyTimer = setTimeout(finish, estMs);

        const utter = new SpeechSynthesisUtterance(text);
        const voice = getBestWebSpeechVoice(langTag);
        if (voice) utter.voice = voice;
        utter.lang = voice?.lang || langTag;
        utter.rate = 1.02;
        utter.onend = finish;
        utter.onerror = finish;
        try {
          window.speechSynthesis.speak(utter);
        } catch {
          finish();
        }
      });
    },
    [setSafeState]
  );

  const drainTtsQueue = useCallback(
    async (gen: number) => {
      if (ttsWorkerRunningRef.current || gen !== playbackGenRef.current) return;
      ttsWorkerRunningRef.current = true;

      try {
        while (ttsQueueRef.current.length > 0 && gen === playbackGenRef.current) {
          const item = ttsQueueRef.current.shift()!;
          if (mutedRef.current) continue;

          const cleaned = cleanTextForSpeech(item.text).slice(0, 1000);
          if (!cleaned) continue;

          let played = false;
          const neuralAllowed =
            prefsRef.current.useNeuralTts && Date.now() >= neuralTtsCooldownUntilRef.current;

          if (neuralAllowed) {
            const abort = new AbortController();
            ttsAbortRef.current = abort;

            // Tier 1: Streaming 24kHz PCM TTS (~530-675ms first audio!)
            if (!ttsStreamDisabledRef.current) {
              try {
                await streamTtsApi(
                  { userId: userIdRef.current, text: cleaned, voice: 'Charon' },
                  (pcmB64, rate) => schedulePcmChunk(pcmB64, rate, gen),
                  abort.signal
                );
                played = true;
                if (mountedRef.current) setVoiceEngineNote(null);
              } catch (err) {
                if (abort.signal.aborted || gen !== playbackGenRef.current) break;
                const typed = err as { status?: number; code?: string };
                if (typed.status === 404) {
                  ttsStreamDisabledRef.current = true;
                } else if (typed.code === 'TTS_QUOTA_EXCEEDED' || typed.status === 429) {
                  neuralTtsCooldownUntilRef.current = Date.now() + 10 * 60 * 1000;
                  if (mountedRef.current) {
                    setVoiceEngineNote(
                      'Using device voice (neural TTS daily quota reached on Free Tier).'
                    );
                  }
                }
              }
            }

            // Tier 2: Unary WAV TTS fallback (skip if quota already exhausted)
            if (
              !played &&
              gen === playbackGenRef.current &&
              !abort.signal.aborted &&
              Date.now() >= neuralTtsCooldownUntilRef.current
            ) {
              try {
                const wav = await sendTtsApi(
                  { userId: userIdRef.current, text: cleaned, voice: 'Charon' },
                  abort.signal
                );
                if (gen === playbackGenRef.current && !mutedRef.current) {
                  await new Promise<void>((resolve) => {
                    const audio = new Audio(`data:${wav.mimeType};base64,${wav.audioBase64}`);
                    htmlAudioRef.current = audio;
                    setSafeState('speaking');
                    setStatusNote('MOHIT is speaking — speak anytime to interrupt');
                    audio.onended = () => {
                      htmlAudioRef.current = null;
                      resolve();
                    };
                    audio.onerror = () => {
                      htmlAudioRef.current = null;
                      resolve();
                    };
                    audio.play().catch(() => {
                      htmlAudioRef.current = null;
                      resolve();
                    });
                  });
                  played = true;
                }
              } catch (err) {
                const typed = err as { status?: number; code?: string };
                if (typed.code === 'TTS_QUOTA_EXCEEDED' || typed.status === 429) {
                  neuralTtsCooldownUntilRef.current = Date.now() + 10 * 60 * 1000;
                  if (mountedRef.current) {
                    setVoiceEngineNote(
                      'Using device voice (neural TTS daily quota reached on Free Tier).'
                    );
                  }
                }
              }
            }

            ttsAbortRef.current = null;
          }

          // Tier 3: Instant Browser SpeechSynthesis fallback
          if (!played && gen === playbackGenRef.current && !mutedRef.current) {
            await speakWithBrowserFallback(cleaned, item.langTag, gen);
          }
        }
      } finally {
        if (gen === playbackGenRef.current) {
          ttsWorkerRunningRef.current = false;
          maybeFinishSpeaking(gen);
        }
      }
    },
    [maybeFinishSpeaking, schedulePcmChunk, setSafeState, speakWithBrowserFallback]
  );

  const enqueueSpeech = useCallback(
    (text: string, langTag: string, gen: number) => {
      if (gen !== playbackGenRef.current || mutedRef.current) return;
      const trimmed = cleanTextForSpeech(text);
      if (!trimmed) return;
      ttsQueueRef.current.push({ text: trimmed, langTag });
      drainTtsQueue(gen);
    },
    [drainTtsQueue]
  );

  const startUtteranceRecording = useCallback(() => {
    const stream = micStreamRef.current;
    if (!stream || !sessionActiveRef.current || isRecordingTurnRef.current) return;

    const mimeType =
      typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
        ? 'audio/ogg;codecs=opus'
        : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

    try {
      const rec = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recordedChunksRef.current = [];
      discardRecordingRef.current = false;
      isRecordingTurnRef.current = true;
      speechStartedRef.current = false;
      aboveThreshSinceRef.current = 0;
      speechStartAtRef.current = 0;
      lastVoiceAtRef.current = 0;

      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };

      rec.onstop = async () => {
        isRecordingTurnRef.current = false;
        mediaRecorderRef.current = null;
        if (discardRecordingRef.current || !mountedRef.current || !sessionActiveRef.current) {
          return;
        }

        const blob = new Blob(recordedChunksRef.current, {
          type: rec.mimeType || 'audio/webm',
        });

        if (blob.size < 1400) {
          // Too short / empty noise — keep listening
          beginListeningTurnRef.current();
          return;
        }

        setSafeState('thinking');
        setStatusNote('Understanding your voice...');

        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const s = String(reader.result || '');
              const idx = s.indexOf(',');
              resolve(idx >= 0 ? s.slice(idx + 1) : s);
            };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });

          const abort = new AbortController();
          transcribeAbortRef.current = abort;
          const tx = await sendTranscribeApi(
            {
              userId: userIdRef.current,
              audioBase64: base64,
              mimeType: (blob.type || 'audio/webm').split(';')[0],
            },
            abort.signal
          );
          transcribeAbortRef.current = null;

          if (!mountedRef.current || !sessionActiveRef.current) return;
          const text = tx.text.trim();
          if (!text || text === '""' || text.length < 2) {
            setStatusNote('Listening... (no clear speech detected)');
            beginListeningTurnRef.current();
            return;
          }

          if (wakeWordEnabledRef.current) {
            const ww = (prefsRef.current.wakeWord || 'Hey Mohit').trim();
            const wwRegex = new RegExp(escapeRegex(ww), 'i');
            if (!wwRegex.test(text)) {
              setLiveTranscript('');
              setStatusNote(`Listening for "${ww}"...`);
              beginListeningTurnRef.current();
              return;
            }
            const stripped = text.replace(wwRegex, '').replace(/^[,.\s]+/, '').trim() || 'Hello Mohit';
            processUserUtteranceRef.current(stripped);
            return;
          }

          processUserUtteranceRef.current(text);
        } catch (err) {
          transcribeAbortRef.current = null;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (!mountedRef.current || !sessionActiveRef.current) return;
          setError(err instanceof Error ? err.message : 'Could not transcribe speech.');
          setSafeState('idle');
          setSessionActive(false);
          sessionActiveRef.current = false;
          closeMic();
        }
      };

      mediaRecorderRef.current = rec;
      rec.start(250);
    } catch {
      setError('Audio recording is not supported in this browser. Try Chrome or Edge.');
      setSessionActive(false);
      sessionActiveRef.current = false;
      setSafeState('idle');
      closeMic();
    }
  }, [closeMic, setSafeState]);

  const stopRecordingAndSend = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      discardRecordingRef.current = false;
      try {
        rec.stop();
      } catch {
        // Ignore
      }
    }
  }, []);

  const beginListeningTurn = useCallback(() => {
    if (!mountedRef.current || !sessionActiveRef.current) return;
    setError(null);
    setSafeState('listening');
    setStatusNote(
      wakeWordEnabledRef.current
        ? `Listening for "${prefsRef.current.wakeWord || 'Hey Mohit'}"...`
        : 'Listening... speak naturally'
    );
    bargeInSinceRef.current = 0;
    startUtteranceRecording();
  }, [setSafeState, startUtteranceRecording]);

  beginListeningTurnRef.current = beginListeningTurn;

  const interruptAndListen = useCallback(() => {
    stopAllAudio();
    abortTurnNetwork();
    cancelRecorder();
    setLiveTranscript('');
    if (sessionActiveRef.current) {
      beginListeningTurnRef.current();
    } else {
      setSafeState('idle');
      setStatusNote('');
    }
  }, [abortTurnNetwork, cancelRecorder, setSafeState, stopAllAudio]);

  const processUserUtterance = useCallback(
    async (transcript: string) => {
      stopAllAudio();
      abortTurnNetwork();
      const gen = playbackGenRef.current;
      aiDoneRef.current = false;

      const userTurn: VoiceTurn = {
        id: makeId('vu'),
        role: 'user',
        content: transcript,
        createdAt: Date.now(),
      };
      const assistantId = makeId('va');
      const priorHistory = sessionTurnsRef.current
        .slice(-12)
        .map((t) => ({ role: t.role, content: t.content }));

      setLiveTranscript(transcript);
      setSafeState('thinking');
      setStatusNote('MOHIT is thinking...');
      setError(null);

      setSessionTurns((prev) => [
        ...prev,
        userTurn,
        { id: assistantId, role: 'assistant', content: '', createdAt: Date.now() },
      ]);

      const abort = new AbortController();
      streamAbortRef.current = abort;

      // Incremental sentence splitter that skips ```fenced code blocks``` so MOHIT never reads raw code aloud
      let fullText = '';
      let scanIndex = 0;
      let speechPending = '';
      let inCodeFence = false;
      let codeLang = '';
      let detectedLang = detectSpeechLangTag(transcript, voiceLangRef.current);

      const processNewChars = (finalFlush: boolean) => {
        if (gen !== playbackGenRef.current) return;

        while (scanIndex < fullText.length) {
          if (!inCodeFence) {
            const fenceIdx = fullText.indexOf('```', scanIndex);
            if (fenceIdx === -1) {
              const tail = fullText.slice(scanIndex);
              if (tail.endsWith('`') && !finalFlush) {
                // Wait in case a triple-backtick fence is splitting across chunks
                break;
              }
              speechPending += tail;
              scanIndex = fullText.length;
            } else {
              speechPending += fullText.slice(scanIndex, fenceIdx);
              scanIndex = fenceIdx + 3;
              inCodeFence = true;
              const nlIdx = fullText.indexOf('\n', scanIndex);
              if (nlIdx !== -1) {
                codeLang = fullText.slice(scanIndex, nlIdx).trim();
                scanIndex = nlIdx + 1;
              } else {
                codeLang = '';
              }
            }
          } else {
            const closeIdx = fullText.indexOf('```', scanIndex);
            if (closeIdx === -1) {
              if (finalFlush) {
                inCodeFence = false;
                scanIndex = fullText.length;
              } else {
                break;
              }
            } else {
              // Code fence finished — emit a brief spoken confirmation instead of reading raw syntax
              const note = codeWrittenNote(detectedLang, codeLang);
              if (speechPending.trim()) {
                enqueueSpeech(speechPending.trim(), detectedLang, gen);
                speechPending = '';
              }
              enqueueSpeech(note, detectedLang, gen);
              scanIndex = closeIdx + 3;
              inCodeFence = false;
              codeLang = '';
            }
          }
        }

        // Update detected language as soon as real script arrives
        if (/[\u0980-\u09FF]/.test(fullText)) detectedLang = 'bn-BD';
        else if (/[\u0900-\u097F]/.test(fullText)) detectedLang = 'hi-IN';

        // Batch short sentences together so short answers use 1 TTS call instead of burning quota
        const boundaryRegex = /([.!?।\n]+)(\s+|$)/;
        const minBatchChars = Date.now() >= neuralTtsCooldownUntilRef.current ? 110 : 32;
        while (true) {
          const match = boundaryRegex.exec(speechPending);
          if (!match) break;
          const endIdx = match.index + match[1].length;
          const candidate = speechPending.slice(0, endIdx).trim();
          const rest = speechPending.slice(match.index + match[0].length);
          if (candidate.length >= minBatchChars || finalFlush) {
            if (candidate) enqueueSpeech(candidate, detectedLang, gen);
            speechPending = rest;
          } else {
            break;
          }
        }

        if (finalFlush && speechPending.trim()) {
          enqueueSpeech(speechPending.trim(), detectedLang, gen);
          speechPending = '';
        }
      };

      try {
        const res = await streamChatApi(
          {
            userId: userIdRef.current,
            message: transcript,
            history: priorHistory,
            tone: prefsRef.current.assistantTone,
            language:
              voiceLangRef.current === 'bn-BD'
                ? 'bn'
                : voiceLangRef.current === 'hi-IN'
                ? 'hi'
                : voiceLangRef.current === 'en-US'
                ? 'en'
                : prefsRef.current.preferredLanguage,
            customInstructions: prefsRef.current.customInstructions,
            memories: memoriesRef.current,
            isVoice: true,
          },
          {
            onDelta: (chunk) => {
              if (gen !== playbackGenRef.current) return;
              fullText += chunk;
              setSessionTurns((prev) =>
                prev.map((t) => (t.id === assistantId ? { ...t, content: fullText } : t))
              );
              processNewChars(false);
            },
          },
          abort.signal
        );

        streamAbortRef.current = null;
        if (gen !== playbackGenRef.current) return;

        fullText = res.text;
        setSessionTurns((prev) =>
          prev.map((t) => (t.id === assistantId ? { ...t, content: fullText } : t))
        );
        processNewChars(true);

        // Save to persistent voice history (functional updater prevents stale overwrites)
        const entry: VoiceHistoryEntry = {
          id: makeId('v'),
          userText: transcript,
          assistantText: fullText,
          language: detectedLang,
          createdAt: Date.now(),
        };
        setHistory((prev) => {
          const next = [entry, ...prev].slice(0, 50);
          saveVoiceHistory(next);
          return next;
        });

        aiDoneRef.current = true;
        if (mutedRef.current) {
          if (sessionActiveRef.current) beginListeningTurnRef.current();
          else setSafeState('idle');
        } else {
          maybeFinishSpeaking(gen);
        }
      } catch (err) {
        streamAbortRef.current = null;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (gen !== playbackGenRef.current) return;
        aiDoneRef.current = true;
        const apiErr = (err && typeof err === 'object' ? err : {}) as Partial<ApiError>;
        const status = apiErr.status;
        const code = apiErr.code;
        const msg = formatApiError(err, 'Voice response failed.');
        console.error('[MOHIT Voice Error]', {
          status,
          code,
          model: apiErr.model,
          endpoint: apiErr.endpoint || resolveApiUrl('/api/chat/stream'),
          apiBaseUrl: apiErr.apiBaseUrl || getEffectiveBackendApiUrl() || window.location.origin,
          message: err instanceof Error ? err.message : String(err),
          err,
        });
        const isFatalConfigOrAuth =
          status === 401 ||
          status === 403 ||
          status === 404 ||
          status === 429 ||
          code === 'MISSING_API_KEY' ||
          code === 'INVALID_MODEL' ||
          code === 'MODEL_NOT_FOUND' ||
          code === 'APP_DISABLED' ||
          code === 'MAINTENANCE_MODE' ||
          code === 'FEATURE_DISABLED' ||
          code === 'NETWORK_OR_CORS' ||
          /cors|api key is not configured|offline/i.test(msg);

        setError(msg);
        setSessionTurns((prev) => prev.filter((t) => t.id !== assistantId || t.content));
        if (sessionActiveRef.current && !isFatalConfigOrAuth) {
          setStatusNote('Hit an error — listening again...');
          setTimeout(() => beginListeningTurnRef.current(), 1600);
        } else {
          setStatusNote(isFatalConfigOrAuth ? 'Voice paused — check message above.' : '');
          setSafeState('idle');
        }
      }
    },
    [abortTurnNetwork, enqueueSpeech, maybeFinishSpeaking, setSafeState, stopAllAudio]
  );

  processUserUtteranceRef.current = processUserUtterance;

  const startMonitorLoop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);

    const inputFreq = new Uint8Array(64);
    const inputTime = new Uint8Array(128);
    const outputFreq = new Uint8Array(64);

    const tick = () => {
      if (!mountedRef.current || !sessionActiveRef.current) {
        rafRef.current = 0;
        return;
      }

      const now = performance.now();
      const currentOrb = orbStateRef.current;

      // Measure mic RMS energy for VAD & barge-in
      const analyser = inputAnalyserRef.current;
      let rms = 0;
      if (analyser) {
        analyser.getByteTimeDomainData(inputTime);
        let sumSq = 0;
        for (let i = 0; i < inputTime.length; i++) {
          const v = (inputTime[i] - 128) / 128;
          sumSq += v * v;
        }
        rms = Math.sqrt(sumSq / inputTime.length);
      }

      if (currentOrb === 'speaking') {
        // Drive Orb with MOHIT's actual speaker waveform
        const outAnalyser = outputAnalyserRef.current;
        if (outAnalyser) {
          outAnalyser.getByteFrequencyData(outputFreq);
          let sum = 0;
          for (let i = 0; i < outputFreq.length; i++) sum += outputFreq[i];
          setAudioLevel(Math.min(1, sum / outputFreq.length / 80));
        }

        // Barge-in detection: require clearly louder sustained speech above echo-cancelled floor
        if (bargeInRef.current && rms > Math.max(0.082, noiseFloorRef.current * 4.8)) {
          if (!bargeInSinceRef.current) bargeInSinceRef.current = now;
          else if (now - bargeInSinceRef.current >= BARGE_IN_HOLD_MS) {
            bargeInSinceRef.current = 0;
            interruptAndListen();
          }
        } else {
          bargeInSinceRef.current = 0;
        }
      } else if (currentOrb === 'listening') {
        if (analyser) {
          analyser.getByteFrequencyData(inputFreq);
          let sum = 0;
          for (let i = 0; i < inputFreq.length; i++) sum += inputFreq[i];
          setAudioLevel(Math.min(1, sum / inputFreq.length / 85));
        }

        const startThreshold = Math.max(0.032, noiseFloorRef.current * 2.8);
        const keepThreshold = Math.max(0.022, noiseFloorRef.current * 2.0);

        if (!speechStartedRef.current) {
          // Slowly adapt background noise floor during quiet moments
          if (rms < startThreshold) {
            noiseFloorRef.current = noiseFloorRef.current * 0.94 + rms * 0.06;
            aboveThreshSinceRef.current = 0;
          } else {
            if (!aboveThreshSinceRef.current) aboveThreshSinceRef.current = now;
            else if (now - aboveThreshSinceRef.current >= SPEECH_START_HOLD_MS) {
              speechStartedRef.current = true;
              speechStartAtRef.current = now;
              lastVoiceAtRef.current = now;
              setStatusNote('Hearing you...');
            }
          }
        } else {
          if (rms >= keepThreshold) {
            lastVoiceAtRef.current = now;
          }
          const spokeFor = now - speechStartAtRef.current;
          const silentFor = now - lastVoiceAtRef.current;

          if (spokeFor >= MAX_UTTERANCE_MS || (spokeFor >= MIN_UTTERANCE_MS && silentFor >= SILENCE_END_MS)) {
            speechStartedRef.current = false;
            aboveThreshSinceRef.current = 0;
            stopRecordingAndSend();
          }
        }
      } else {
        setAudioLevel(0);
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [interruptAndListen, stopRecordingAndSend]);

  const startConversation = useCallback(async () => {
    setError(null);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError('You appear to be offline. Connect to the internet to start live voice conversation.');
      return;
    }
    const isLocalHost =
      typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    if (typeof window !== 'undefined' && !window.isSecureContext && !isLocalHost) {
      setError('Microphone access requires HTTPS (or localhost). Open MOHIT AI SYSTEM over HTTPS to enable Jarvis Voice.');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Real-time voice requires microphone capture support in a modern browser or updated Android WebView (Chrome, Edge, Safari).');
      return;
    }

    // Unlock output AudioContext and SpeechSynthesis inside user click gesture
    ensureOutputContext();
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.getVoices();
        const prime = new SpeechSynthesisUtterance('');
        prime.volume = 0;
        window.speechSynthesis.speak(prime);
      } catch {
        // Ignore browser / WebView restriction
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      micStreamRef.current = stream;

      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const inputCtx = new Ctx();
      const source = inputCtx.createMediaStreamSource(stream);
      const analyser = inputCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      inputCtxRef.current = inputCtx;
      inputAnalyserRef.current = analyser;
      noiseFloorRef.current = 0.015;

      setSessionActive(true);
      sessionActiveRef.current = true;
      setRightTab('transcript');
      startMonitorLoop();
      beginListeningTurn();
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      const msg = err instanceof Error ? err.message : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || /denied|permission/i.test(msg)) {
        setError('Microphone permission denied. Allow microphone access in your browser or Android app settings (App Info > Permissions > Microphone) and try again.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError' || /not found|device/i.test(msg)) {
        setError('No microphone detected on this device.');
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        setError('Microphone is busy or used by another app. Close other recording apps and try again.');
      } else if (errName === 'SecurityError') {
        setError('Microphone blocked by browser security policy. Ensure this site is served over HTTPS.');
      } else {
        setError('Could not access the microphone. Check HTTPS, browser, and Android app permissions, then try again.');
      }
      setSafeState('idle');
    }
  }, [beginListeningTurn, ensureOutputContext, setSafeState, startMonitorLoop]);

  const endConversation = useCallback(() => {
    setSessionActive(false);
    sessionActiveRef.current = false;
    stopAllAudio();
    abortTurnNetwork();
    closeMic();
    setSafeState('idle');
    setStatusNote('');
    setLiveTranscript('');
  }, [abortTurnNetwork, closeMic, setSafeState, stopAllAudio]);

  const restartConversation = useCallback(async () => {
    endConversation();
    setSessionTurns([]);
    sessionTurnsRef.current = [];
    setError(null);
    setTimeout(() => {
      if (mountedRef.current) startConversation();
    }, 140);
  }, [endConversation, startConversation]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      if (next && orbStateRef.current === 'speaking') {
        stopAllAudio();
        if (sessionActiveRef.current) {
          beginListeningTurnRef.current();
        } else {
          setSafeState('idle');
        }
      }
      return next;
    });
  }, [setSafeState, stopAllAudio]);

  useEffect(() => {
    mountedRef.current = true;
    const warmVoices = () => {
      if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
    };
    warmVoices();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', warmVoices);
    }
    return () => {
      mountedRef.current = false;
      sessionActiveRef.current = false;
      if ('speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener?.('voiceschanged', warmVoices);
      }
      stopAllAudio();
      abortTurnNetwork();
      closeMic();
      if (outputCtxRef.current) {
        outputCtxRef.current.close().catch(() => {});
        outputCtxRef.current = null;
      }
    };
  }, [abortTurnNetwork, closeMic, stopAllAudio]);

  const clearHistory = () => {
    setHistory([]);
    saveVoiceHistory([]);
  };

  const stateBadge =
    orbState === 'listening'
      ? 'LIVE LISTENING'
      : orbState === 'thinking'
      ? 'THINKING'
      : orbState === 'speaking'
      ? 'SPEAKING'
      : sessionActive
      ? 'ACTIVE'
      : 'READY';

  const latestReply = [...sessionTurns].reverse().find((t) => t.role === 'assistant')?.content || '';

  return (
    <div className="mx-auto grid h-full max-w-7xl grid-cols-1 gap-6 overflow-y-auto px-4 py-6 lg:grid-cols-12 md:px-6">
      {/* Main Voice Orb Stage */}
      <div className="relative flex min-h-[540px] flex-col items-center justify-center overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 p-6 text-center text-white dark:border-slate-800 lg:col-span-6 md:p-8">
        <img
          src="/mohit-backdrop.jpg"
          alt=""
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30"
        />
        <div className="relative z-10 flex w-full flex-col items-center">
          {/* Status Indicator */}
          <div className="flex flex-col items-center gap-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold tracking-[0.16em] text-sky-300">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  orbState === 'listening'
                    ? 'animate-pulse bg-sky-400'
                    : orbState === 'thinking'
                    ? 'animate-pulse bg-amber-400'
                    : orbState === 'speaking'
                    ? 'animate-pulse bg-emerald-400'
                    : 'bg-slate-500'
                }`}
              />
              <span
                className={
                  orbState === 'thinking'
                    ? 'text-amber-300'
                    : orbState === 'speaking'
                    ? 'text-emerald-300'
                    : orbState === 'listening'
                    ? 'text-sky-300'
                    : 'text-slate-300'
                }
              >
                {stateBadge}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              {statusNote ||
                (sessionActive
                  ? 'Two-way conversation active'
                  : 'Bengali, Banglish, English & Hindi auto-detection')}
            </p>
          </div>

          {/* Large Central Animated MOHIT Orb */}
          <button
            type="button"
            onClick={() => {
              if (!sessionActive) startConversation();
              else if (orbState === 'listening') stopRecordingAndSend();
              else if (orbState === 'speaking' || orbState === 'thinking') interruptAndListen();
              else beginListeningTurn();
            }}
            className="my-3 rounded-full transition-transform hover:scale-[1.02] focus:outline-none active:scale-[0.98]"
            aria-label={
              !sessionActive
                ? 'Start voice conversation'
                : orbState === 'listening'
                ? 'Send what you said'
                : orbState === 'speaking'
                ? 'Interrupt MOHIT'
                : 'Listen now'
            }
          >
            <JarvisOrb state={orbState} audioLevel={audioLevel} size={292} />
          </button>

          {/* Subtle real-time mic / speaker level bar */}
          <div className="mb-3 h-1 w-44 overflow-hidden rounded-full bg-slate-800/80" aria-hidden="true">
            <div
              className={`h-full rounded-full transition-[width] duration-75 ${
                orbState === 'speaking'
                  ? 'bg-emerald-400'
                  : orbState === 'thinking'
                  ? 'w-full animate-pulse bg-amber-400/70'
                  : 'bg-sky-400'
              }`}
              style={
                orbState === 'thinking'
                  ? undefined
                  : { width: `${Math.max(sessionActive ? 4 : 0, Math.round(audioLevel * 100))}%` }
              }
            />
          </div>

          {/* Live Caption Area */}
          <div className="min-h-[64px] max-w-lg px-2">
            {liveTranscript ? (
              <p className="text-sm font-medium text-sky-100">“{liveTranscript}”</p>
            ) : !sessionActive ? (
              <p className="text-xs leading-relaxed text-slate-400">
                Tap Start Voice Conversation to speak hands-free with MOHIT.
                Interrupt anytime just by talking.
              </p>
            ) : null}
            {latestReply && orbState !== 'listening' && (
              <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-slate-300">
                {cleanTextForSpeech(latestReply)}
              </p>
            )}
          </div>

          {voiceEngineNote && (
            <div className="mt-3 max-w-md rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 py-1.5 text-[11px] text-amber-200">
              {voiceEngineNote}
            </div>
          )}

          {error && (
            <div className="mt-3 max-w-md rounded-lg border border-red-400/40 bg-red-500/15 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          {/* Primary Voice Controls */}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {!sessionActive ? (
              <button
                type="button"
                onClick={startConversation}
                className="flex min-h-[48px] items-center gap-2.5 rounded-xl bg-sky-500 px-6 text-sm font-semibold text-slate-950 transition hover:bg-sky-400"
              >
                <Mic className="h-5 w-5" />
                <span>Start Voice Conversation</span>
              </button>
            ) : (
              <>
                {orbState === 'listening' && (
                  <button
                    type="button"
                    onClick={stopRecordingAndSend}
                    className="flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-500 px-4 text-sm font-medium text-slate-950 transition hover:bg-sky-400"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>Send Now</span>
                  </button>
                )}

                {(orbState === 'speaking' || orbState === 'thinking') && (
                  <button
                    type="button"
                    onClick={interruptAndListen}
                    className="flex min-h-[44px] items-center gap-2 rounded-xl border border-amber-400/50 bg-amber-500/20 px-4 text-sm font-medium text-amber-200 transition hover:bg-amber-500/30"
                  >
                    <Square className="h-4 w-4 fill-current" />
                    <span>Interrupt</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={restartConversation}
                  className="flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/80 px-3.5 text-sm font-medium text-slate-200 transition hover:bg-slate-800"
                  title="Restart conversation with fresh context"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Restart</span>
                </button>

                <button
                  type="button"
                  onClick={endConversation}
                  className="flex min-h-[44px] items-center gap-2 rounded-xl bg-red-500 px-4 text-sm font-medium text-white transition hover:bg-red-600"
                >
                  <PhoneOff className="h-4 w-4" />
                  <span>End Conversation</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={toggleMute}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/80 px-3.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
              title={muted ? 'Unmute MOHIT voice' : 'Mute MOHIT voice'}
              aria-label={muted ? 'Unmute voice output' : 'Mute voice output'}
            >
              {muted ? (
                <>
                  <VolumeX className="h-4 w-4 text-red-400" />
                  <span>Muted</span>
                </>
              ) : (
                <>
                  <Volume2 className="h-4 w-4" />
                  <span>Mute</span>
                </>
              )}
            </button>
          </div>

          {/* Mode Controls */}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5 text-xs text-slate-300">
            <select
              value={voiceLang}
              onChange={(e) => setVoiceLang(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 focus:outline-none"
              aria-label="Voice language mode"
            >
              {LANG_OPTIONS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setBargeInEnabled((v) => !v)}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 transition ${
                bargeInEnabled
                  ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              <span>Barge-in: {bargeInEnabled ? 'On' : 'Off'}</span>
            </button>

            <button
              type="button"
              onClick={() => setWakeWordEnabled((w) => !w)}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 transition ${
                wakeWordEnabled
                  ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {wakeWordEnabled ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
              <span>Wake Word: {wakeWordEnabled ? 'On' : 'Off'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Right Column: Live Transcript / History + Wake Word */}
      <div className="flex flex-col gap-5 lg:col-span-6">
        <div className="flex min-h-[380px] flex-1 flex-col rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRightTab('transcript')}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  rightTab === 'transcript'
                    ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                }`}
              >
                Live Transcript ({sessionTurns.length})
              </button>
              <button
                type="button"
                onClick={() => setRightTab('history')}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  rightTab === 'history'
                    ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                }`}
              >
                Saved History ({history.length})
              </button>
            </div>

            {rightTab === 'history' && history.length > 0 && (
              <button
                type="button"
                onClick={clearHistory}
                className="flex items-center gap-1 text-xs text-slate-500 hover:text-red-500"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear</span>
              </button>
            )}
          </div>

          {rightTab === 'transcript' ? (
            <div className="mt-4 max-h-[420px] flex-1 space-y-4 overflow-y-auto pr-1">
              {sessionTurns.length === 0 ? (
                <div className="py-12 text-center">
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                    Real-time voice transcript
                  </p>
                  <p className="mx-auto mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                    Try saying “Hello MOHIT”, “What can you do?”, “বাংলায় কথা বলো।”, or “Write a Java program.”
                    Code blocks appear here with Copy and Export buttons while MOHIT speaks the explanation.
                  </p>
                </div>
              ) : (
                sessionTurns.map((turn) => (
                  <div
                    key={turn.id}
                    className={`flex flex-col ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    <span className="mb-1 text-[11px] font-medium text-slate-400">
                      {turn.role === 'user' ? 'You' : 'MOHIT'} ·{' '}
                      {new Date(turn.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    {turn.role === 'user' ? (
                      <div className="max-w-[88%] rounded-2xl rounded-tr-sm bg-sky-600 px-3.5 py-2.5 text-sm text-white dark:bg-sky-500 dark:text-slate-950">
                        {turn.content}
                      </div>
                    ) : (
                      <div className="w-full rounded-2xl rounded-tl-sm border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-100">
                        {turn.content ? (
                          <MarkdownRenderer content={turn.content} />
                        ) : (
                          <span className="text-xs text-slate-400">MOHIT is thinking...</span>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
              <div ref={transcriptEndRef} />
            </div>
          ) : (
            <div className="mt-4 max-h-[420px] flex-1 space-y-3 overflow-y-auto pr-1">
              {history.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                  Your saved voice conversations will appear here after you speak to MOHIT.
                </p>
              ) : (
                history.map((item) => (
                  <div
                    key={item.id}
                    className="border-b border-slate-100 pb-3 last:border-b-0 dark:border-slate-800"
                  >
                    <p className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      You: {item.userText}
                    </p>
                    <p className="mt-1 line-clamp-4 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                      MOHIT: {item.assistantText}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-400 tabular-nums">
                      {new Date(item.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </p>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Custom Wake Word
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Trigger phrase MOHIT listens for when Wake Word mode is turned on.
          </p>
          <div className="mt-3 flex gap-2">
            <input
              type="text"
              value={wakeInput}
              onChange={(e) => setWakeInput(e.target.value)}
              placeholder="Hey Mohit"
              className="flex-1 rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={() => onUpdateWakeWord(wakeInput.trim() || 'Hey Mohit')}
              className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950"
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
