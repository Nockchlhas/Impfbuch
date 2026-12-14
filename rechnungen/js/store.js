// Lokale Datenhaltung im Browser-Speicher (IndexedDB) – bleibt auf dem iPhone, keine Cloud.
// Store "kv": der Datenstand als JSON. Store "files": Belege (Fotos/PDFs).

import { migrate, emptyState } from './model.js';

const DB = 'arztrechnungen';
const KEY = 'state';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function loadState() {
  try {
    const raw = await tx('kv', 'readonly', (s) => req2p(s.get(KEY)));
    return raw ? migrate(raw) : emptyState();
  } catch {
    return emptyState();
  }
}

export async function saveState(state) {
  try {
    await tx('kv', 'readwrite', (s) => { s.put(JSON.parse(JSON.stringify(state)), KEY); });
    return true;
  } catch {
    return false;
  }
}

// Belege werden als ArrayBuffer + Typ gespeichert (zuverlässiger als Blobs in Safari).
export async function putFile(id, blob, name = '') {
  const data = await blob.arrayBuffer();
  await tx('files', 'readwrite', (s) => { s.put({ type: blob.type || 'application/octet-stream', name, size: data.byteLength, data }, id); });
}

export async function getFile(id) {
  const rec = await tx('files', 'readonly', (s) => req2p(s.get(id)));
  if (!rec) return null;
  return { ...rec, blob: new Blob([rec.data], { type: rec.type }) };
}

export async function deleteFile(id) {
  await tx('files', 'readwrite', (s) => { s.delete(id); });
}

export async function allFileIds() {
  return tx('files', 'readonly', (s) => req2p(s.getAllKeys()));
}

export async function clearAll() {
  await tx('kv', 'readwrite', (s) => { s.clear(); });
  await tx('files', 'readwrite', (s) => { s.clear(); });
}

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch { /* ignore */ }
  return false;
}

export async function storageEstimate() {
  try { return await navigator.storage?.estimate?.(); } catch { return null; }
}

// ------------------------------------------------------------ Datensicherung

export function bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function b64ToBuf(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}

export async function buildBackup(state, withFiles = true, fetchFile = getFile) {
  const files = {};
  if (withFiles) {
    const ids = new Set([...state.invoices.flatMap((i) => i.fileIds), ...state.notices.flatMap((n) => n.fileIds || [])]);
    for (const id of ids) {
      const f = await fetchFile(id);
      if (f) files[id] = { type: f.type, name: f.name, data: bufToB64(f.data) };
    }
  }
  return JSON.stringify({ arztrechnungen: 'backup', exportedAt: new Date().toISOString(), state, files });
}

export async function restoreBackup(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  if (data?.arztrechnungen !== 'backup' || !data.state) throw new Error('format');
  await clearAll();
  for (const [id, f] of Object.entries(data.files || {})) {
    await tx('files', 'readwrite', (s) => { const buf = b64ToBuf(f.data); s.put({ type: f.type, name: f.name, size: buf.byteLength, data: buf }, id); });
  }
  const state = migrate(data.state);
  await saveState(state);
  return state;
}
