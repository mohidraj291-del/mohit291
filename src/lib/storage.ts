import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  Conversation,
  ChatMessage,
  MemoryItem,
  TaskItem,
  ImageRecord,
  UserPreferences,
  VoiceHistoryEntry,
} from '../types';

const LS_PREFIX = 'mohit_ai_v1_';

export const DEFAULT_PREFS: UserPreferences = {
  displayName: 'User',
  theme: 'dark',
  preferredLanguage: 'auto',
  assistantTone: 'jarvis',
  customInstructions: '',
  wakeWord: 'Hey Mohit',
  autoSpeak: false,
  useNeuralTts: true,
};

function safeReadLS<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteLS<T>(key: string, value: T) {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
  } catch {
    // Ignore storage quota issues
  }
}

function tsToMs(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return new Date(value).getTime() || Date.now();
  return Date.now();
}

export function makeId(prefix = 'id'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

// Local preferences (fast startup before auth resolves)
export function loadLocalPrefs(): UserPreferences {
  return { ...DEFAULT_PREFS, ...safeReadLS<Partial<UserPreferences>>('prefs', {}) };
}

export function saveLocalPrefs(prefs: UserPreferences) {
  safeWriteLS('prefs', prefs);
}

// Voice history (kept locally for fast access)
export function loadVoiceHistory(): VoiceHistoryEntry[] {
  return safeReadLS<VoiceHistoryEntry[]>('voice_history', []);
}

export function saveVoiceHistory(entries: VoiceHistoryEntry[]) {
  safeWriteLS('voice_history', entries.slice(0, 50));
}

// Sync user profile to Firestore
export async function syncUserProfileToCloud(
  uid: string,
  email: string,
  displayName: string,
  photoURL: string | undefined,
  prefs: UserPreferences
): Promise<UserPreferences> {
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        displayName: displayName.slice(0, 100) || 'User',
        email: email.slice(0, 160),
        ...(photoURL ? { photoURL: photoURL.slice(0, 512) } : {}),
        role: 'user',
        status: 'active',
        theme: prefs.theme,
        preferredLanguage: prefs.preferredLanguage,
        assistantTone: prefs.assistantTone,
        customInstructions: prefs.customInstructions.slice(0, 2000),
        wakeWord: prefs.wakeWord.slice(0, 60),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { ...prefs, displayName };
    }
    const data = snap.data();
    return {
      ...prefs,
      displayName: (data.displayName as string) || displayName,
      theme: (data.theme as 'dark' | 'light') || prefs.theme,
      preferredLanguage: (data.preferredLanguage as UserPreferences['preferredLanguage']) || prefs.preferredLanguage,
      assistantTone: (data.assistantTone as UserPreferences['assistantTone']) || prefs.assistantTone,
      customInstructions: (data.customInstructions as string) ?? prefs.customInstructions,
      wakeWord: (data.wakeWord as string) || prefs.wakeWord,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateCloudPrefs(uid: string, prefs: UserPreferences) {
  saveLocalPrefs(prefs);
  if (!uid) return;
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      displayName: prefs.displayName.slice(0, 100) || 'User',
      theme: prefs.theme,
      preferredLanguage: prefs.preferredLanguage,
      assistantTone: prefs.assistantTone,
      customInstructions: prefs.customInstructions.slice(0, 2000),
      wakeWord: prefs.wakeWord.slice(0, 60),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// Conversations
export async function loadConversations(uid: string | null): Promise<Conversation[]> {
  if (!uid) return safeReadLS<Conversation[]>('conversations', []);
  try {
    const q = query(
      collection(db, 'conversations'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(60)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: data.ownerId as string,
        title: (data.title as string) || 'New Conversation',
        mode: (data.mode as Conversation['mode']) || 'chat',
        messageCount: Number(data.messageCount || 0),
        lastMessagePreview: (data.lastMessagePreview as string) || '',
        pinned: Boolean(data.pinned),
        createdAt: tsToMs(data.createdAt),
        updatedAt: tsToMs(data.updatedAt),
      };
    });
  } catch {
    // Fallback without composite index if still building
    try {
      const q = query(
        collection(db, 'conversations'),
        where('ownerId', '==', uid),
        limit(60)
      );
      const snap = await getDocs(q);
      return snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: data.ownerId as string,
            title: (data.title as string) || 'New Conversation',
            mode: (data.mode as Conversation['mode']) || 'chat',
            messageCount: Number(data.messageCount || 0),
            lastMessagePreview: (data.lastMessagePreview as string) || '',
            pinned: Boolean(data.pinned),
            createdAt: tsToMs(data.createdAt),
            updatedAt: tsToMs(data.updatedAt),
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'conversations');
    }
  }
}

export async function createConversation(
  uid: string | null,
  title: string,
  mode: Conversation['mode'] = 'chat'
): Promise<Conversation> {
  const id = makeId('conv');
  const now = Date.now();
  const conv: Conversation = {
    id,
    ownerId: uid || 'local',
    title: title.slice(0, 140) || 'New Conversation',
    mode,
    messageCount: 0,
    lastMessagePreview: '',
    pinned: false,
    createdAt: now,
    updatedAt: now,
  };
  if (!uid) {
    const all = [conv, ...safeReadLS<Conversation[]>('conversations', [])].slice(0, 60);
    safeWriteLS('conversations', all);
    return conv;
  }
  try {
    await setDoc(doc(db, 'conversations', id), {
      ownerId: uid,
      title: conv.title,
      mode: conv.mode,
      messageCount: 0,
      lastMessagePreview: '',
      pinned: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return conv;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `conversations/${id}`);
  }
}

export async function updateConversationMeta(
  uid: string | null,
  convId: string,
  updates: Partial<Pick<Conversation, 'title' | 'mode' | 'messageCount' | 'lastMessagePreview' | 'pinned'>>
) {
  if (!uid) {
    const all = safeReadLS<Conversation[]>('conversations', []).map((c) =>
      c.id === convId ? { ...c, ...updates, updatedAt: Date.now() } : c
    );
    safeWriteLS('conversations', all);
    return;
  }
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.title !== undefined) payload.title = updates.title.slice(0, 140);
    if (updates.mode !== undefined) payload.mode = updates.mode;
    if (updates.messageCount !== undefined) payload.messageCount = updates.messageCount;
    if (updates.lastMessagePreview !== undefined) {
      payload.lastMessagePreview = updates.lastMessagePreview.slice(0, 240);
    }
    if (updates.pinned !== undefined) payload.pinned = updates.pinned;
    await updateDoc(doc(db, 'conversations', convId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${convId}`);
  }
}

export async function removeConversation(uid: string | null, convId: string) {
  if (!uid) {
    const all = safeReadLS<Conversation[]>('conversations', []).filter((c) => c.id !== convId);
    safeWriteLS('conversations', all);
    localStorage.removeItem(`${LS_PREFIX}msgs_${convId}`);
    return;
  }
  try {
    const msgsSnap = await getDocs(
      query(collection(db, 'conversations', convId, 'messages'), where('ownerId', '==', uid), limit(100))
    );
    await Promise.all(msgsSnap.docs.map((m) => deleteDoc(m.ref)));
    await deleteDoc(doc(db, 'conversations', convId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `conversations/${convId}`);
  }
}

export async function loadMessages(uid: string | null, convId: string): Promise<ChatMessage[]> {
  if (!uid) return safeReadLS<ChatMessage[]>(`msgs_${convId}`, []);
  try {
    const q = query(
      collection(db, 'conversations', convId, 'messages'),
      where('ownerId', '==', uid),
      limit(150)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          role: data.role as 'user' | 'assistant',
          content: (data.content as string) || '',
          sources: Array.isArray(data.sources) ? data.sources : undefined,
          codeLanguage: data.codeLanguage as string | undefined,
          attachmentName: data.attachmentName as string | undefined,
          attachmentType: data.attachmentType as string | undefined,
          createdAt: tsToMs(data.createdAt),
        };
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `conversations/${convId}/messages`);
  }
}

export async function addMessage(
  uid: string | null,
  convId: string,
  msg: Omit<ChatMessage, 'id' | 'createdAt'>
): Promise<ChatMessage> {
  const id = makeId('msg');
  const full: ChatMessage = { ...msg, id, createdAt: Date.now() };
  if (!uid) {
    const prev = safeReadLS<ChatMessage[]>(`msgs_${convId}`, []);
    safeWriteLS(`msgs_${convId}`, [...prev, full].slice(-120));
    return full;
  }
  try {
    const payload: Record<string, unknown> = {
      ownerId: uid,
      role: msg.role,
      content: msg.content.slice(0, 31900),
      createdAt: serverTimestamp(),
    };
    if (msg.codeLanguage) payload.codeLanguage = msg.codeLanguage.slice(0, 40);
    if (msg.attachmentName) payload.attachmentName = msg.attachmentName.slice(0, 160);
    if (msg.attachmentType) payload.attachmentType = msg.attachmentType.slice(0, 80);
    if (msg.sources && msg.sources.length > 0) payload.sources = msg.sources.slice(0, 10);
    await setDoc(doc(db, 'conversations', convId, 'messages', id), payload);
    return full;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `conversations/${convId}/messages/${id}`);
  }
}

// Memories
export async function loadMemories(uid: string | null): Promise<MemoryItem[]> {
  if (!uid) return safeReadLS<MemoryItem[]>('memories', []);
  try {
    const q = query(collection(db, 'memories'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: data.ownerId as string,
          category: (data.category as MemoryItem['category']) || 'fact',
          content: (data.content as string) || '',
          enabled: Boolean(data.enabled),
          createdAt: tsToMs(data.createdAt),
          updatedAt: tsToMs(data.updatedAt),
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'memories');
  }
}

export async function saveMemory(
  uid: string | null,
  category: MemoryItem['category'],
  content: string
): Promise<MemoryItem> {
  const id = makeId('mem');
  const now = Date.now();
  const item: MemoryItem = {
    id,
    ownerId: uid || 'local',
    category,
    content: content.trim().slice(0, 1000),
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  if (!uid) {
    const all = [item, ...safeReadLS<MemoryItem[]>('memories', [])].slice(0, 100);
    safeWriteLS('memories', all);
    return item;
  }
  try {
    await setDoc(doc(db, 'memories', id), {
      ownerId: uid,
      category: item.category,
      content: item.content,
      enabled: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return item;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `memories/${id}`);
  }
}

export async function updateMemory(
  uid: string | null,
  id: string,
  updates: Partial<Pick<MemoryItem, 'category' | 'content' | 'enabled'>>
) {
  if (!uid) {
    const all = safeReadLS<MemoryItem[]>('memories', []).map((m) =>
      m.id === id ? { ...m, ...updates, updatedAt: Date.now() } : m
    );
    safeWriteLS('memories', all);
    return;
  }
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.category !== undefined) payload.category = updates.category;
    if (updates.content !== undefined) payload.content = updates.content.trim().slice(0, 1000);
    if (updates.enabled !== undefined) payload.enabled = updates.enabled;
    await updateDoc(doc(db, 'memories', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `memories/${id}`);
  }
}

export async function deleteMemory(uid: string | null, id: string) {
  if (!uid) {
    safeWriteLS(
      'memories',
      safeReadLS<MemoryItem[]>('memories', []).filter((m) => m.id !== id)
    );
    return;
  }
  try {
    await deleteDoc(doc(db, 'memories', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `memories/${id}`);
  }
}

// Tasks
export async function loadTasks(uid: string | null): Promise<TaskItem[]> {
  if (!uid) return safeReadLS<TaskItem[]>('tasks', []);
  try {
    const q = query(collection(db, 'tasks'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: data.ownerId as string,
          title: (data.title as string) || '',
          notes: data.notes as string | undefined,
          priority: (data.priority as TaskItem['priority']) || 'medium',
          dueDate: data.dueDate as string | undefined,
          completed: Boolean(data.completed),
          createdAt: tsToMs(data.createdAt),
          updatedAt: tsToMs(data.updatedAt),
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'tasks');
  }
}

export async function addTask(
  uid: string | null,
  task: Pick<TaskItem, 'title' | 'notes' | 'priority' | 'dueDate'>
): Promise<TaskItem> {
  const id = makeId('task');
  const now = Date.now();
  const full: TaskItem = {
    id,
    ownerId: uid || 'local',
    title: task.title.trim().slice(0, 160),
    notes: task.notes?.trim().slice(0, 1000) || '',
    priority: task.priority,
    dueDate: task.dueDate || '',
    completed: false,
    createdAt: now,
    updatedAt: now,
  };
  if (!uid) {
    safeWriteLS('tasks', [full, ...safeReadLS<TaskItem[]>('tasks', [])].slice(0, 100));
    return full;
  }
  try {
    await setDoc(doc(db, 'tasks', id), {
      ownerId: uid,
      title: full.title,
      notes: full.notes,
      priority: full.priority,
      dueDate: full.dueDate,
      completed: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return full;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tasks/${id}`);
  }
}

export async function updateTask(
  uid: string | null,
  id: string,
  updates: Partial<Pick<TaskItem, 'title' | 'notes' | 'priority' | 'dueDate' | 'completed'>>
) {
  if (!uid) {
    safeWriteLS(
      'tasks',
      safeReadLS<TaskItem[]>('tasks', []).map((t) =>
        t.id === id ? { ...t, ...updates, updatedAt: Date.now() } : t
      )
    );
    return;
  }
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.title !== undefined) payload.title = updates.title.slice(0, 160);
    if (updates.notes !== undefined) payload.notes = updates.notes.slice(0, 1000);
    if (updates.priority !== undefined) payload.priority = updates.priority;
    if (updates.dueDate !== undefined) payload.dueDate = updates.dueDate.slice(0, 40);
    if (updates.completed !== undefined) payload.completed = updates.completed;
    await updateDoc(doc(db, 'tasks', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tasks/${id}`);
  }
}

export async function removeTask(uid: string | null, id: string) {
  if (!uid) {
    safeWriteLS(
      'tasks',
      safeReadLS<TaskItem[]>('tasks', []).filter((t) => t.id !== id)
    );
    return;
  }
  try {
    await deleteDoc(doc(db, 'tasks', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `tasks/${id}`);
  }
}

// Image Studio metadata history (never saves huge base64 blobs to Firestore)
export async function loadImageHistory(uid: string | null): Promise<ImageRecord[]> {
  if (!uid) return safeReadLS<ImageRecord[]>('image_history', []);
  try {
    const q = query(collection(db, 'generated_images'), where('ownerId', '==', uid), limit(40));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: data.ownerId as string,
          prompt: (data.prompt as string) || '',
          style: data.style as string | undefined,
          aspectRatio: data.aspectRatio as string | undefined,
          mode: (data.mode as ImageRecord['mode']) || 'generate',
          summary: data.summary as string | undefined,
          createdAt: tsToMs(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'generated_images');
  }
}

export async function saveImageRecord(
  uid: string | null,
  record: Omit<ImageRecord, 'id' | 'ownerId' | 'createdAt'>
): Promise<ImageRecord> {
  const id = makeId('img');
  const full: ImageRecord = {
    id,
    ownerId: uid || 'local',
    prompt: record.prompt.slice(0, 1000),
    style: record.style?.slice(0, 60),
    aspectRatio: record.aspectRatio?.slice(0, 20),
    mode: record.mode,
    summary: record.summary?.slice(0, 4000),
    dataUrl: record.dataUrl,
    createdAt: Date.now(),
  };
  if (!uid) {
    // Store metadata + compact local cache (skip raw dataUrl if huge)
    const storable: ImageRecord = { ...full, dataUrl: undefined };
    safeWriteLS('image_history', [storable, ...safeReadLS<ImageRecord[]>('image_history', [])].slice(0, 40));
    return full;
  }
  try {
    const payload: Record<string, unknown> = {
      ownerId: uid,
      prompt: full.prompt,
      mode: full.mode,
      createdAt: serverTimestamp(),
    };
    if (full.style) payload.style = full.style;
    if (full.aspectRatio) payload.aspectRatio = full.aspectRatio;
    if (full.summary) payload.summary = full.summary;
    await setDoc(doc(db, 'generated_images', id), payload);
    return full;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `generated_images/${id}`);
  }
}

export async function deleteImageRecord(uid: string | null, id: string) {
  if (!uid) {
    safeWriteLS(
      'image_history',
      safeReadLS<ImageRecord[]>('image_history', []).filter((i) => i.id !== id)
    );
    return;
  }
  try {
    await deleteDoc(doc(db, 'generated_images', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `generated_images/${id}`);
  }
}
