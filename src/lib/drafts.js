// Local drafts: receipts that were read on this device but not yet confirmed.
// Nothing here is sent to Supabase. A draft becomes a register row only when the user confirms it.
//   - metadata (fields, OCR text, status) -> localStorage, one key per signed-in user
//   - original file (PDF/photo) -> IndexedDB, so "Read again" still works after a refresh
// Both survive a page refresh and closing the browser. Both are removed when the draft is confirmed or discarded.

const KEY_PREFIX = 'wawa.drafts.v1:';
const DB_NAME = 'wawa-drafts';
const STORE = 'files';

let ns = null;          // localStorage key for the current user
let cache = [];         // drafts for the current user, newest first
const listeners = new Set();

const emit = () => listeners.forEach((fn) => fn());

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// Call when the signed-in user is known (or null on sign-out).
export function openDrafts(userId) {
  ns = userId ? KEY_PREFIX + userId : null;
  cache = [];
  if (ns) {
    try {
      const parsed = JSON.parse(localStorage.getItem(ns) || '[]');
      cache = Array.isArray(parsed) ? parsed : [];
    } catch { cache = []; }
  }
  emit();
}

export const listDrafts = () => cache;
export const getDraft = (id) => cache.find((d) => d.id === id) || null;
export const isDraftId = (id) => typeof id === 'string' && id.startsWith('d_');

function commit(list) {
  if (!ns) throw new Error('DRAFTS_NOT_READY');
  try {
    localStorage.setItem(ns, JSON.stringify(list));
  } catch (e) {
    throw new Error('DRAFT_STORAGE_FULL');
  }
  cache = list;
  emit();
}

export function putDraft(d) {
  commit([d, ...cache.filter((x) => x.id !== d.id)]);
  return d;
}

export function updateDraft(id, patch) {
  const d = getDraft(id);
  if (!d) throw new Error('DRAFT_NOT_FOUND');
  const next = { ...d, ...patch, updated_at: new Date().toISOString() };
  commit(cache.map((x) => (x.id === id ? next : x)));
  return next;
}

// Remove a draft. The stored file is removed only when no other draft still uses it.
export async function removeDraft(id) {
  const d = getDraft(id);
  if (!d) return;
  commit(cache.filter((x) => x.id !== id));
  if (d.fileKey && !cache.some((x) => x.fileKey === d.fileKey)) await deleteFile(d.fileKey).catch(() => {});
}

// ---------- files (IndexedDB) ----------

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('NO_INDEXEDDB')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IDB_OPEN_FAILED'));
  });
}

async function withStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req?.result ?? null); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('IDB_TX_FAILED')); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error('IDB_TX_ABORTED')); };
  });
}

export const putFile = (key, blob) => withStore('readwrite', (s) => s.put(blob, key));
export const getFile = (key) => withStore('readonly', (s) => s.get(key));
export const deleteFile = (key) => withStore('readwrite', (s) => s.delete(key));
