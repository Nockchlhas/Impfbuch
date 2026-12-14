// Abgleich zwischen mehreren Geräten über Google Drive (reine Logik, ohne Browser-Funktionen).
//
// Jede Rechnung, jeder Bescheid und die Einstellungen tragen einen Zeitstempel „updatedAt“.
// Gelöschte Einträge werden als „Grabstein“ (deleted[id] = Zeitpunkt) gemerkt, damit das Löschen
// auch auf den anderen Geräten ankommt. Beim Zusammenführen gewinnt je Eintrag der neuere Stand.

const sig = (o) => {
  if (!o) return '';
  const { updatedAt, ...rest } = o;
  return JSON.stringify(rest);
};

export function referencedFileIds(state) {
  return [
    ...state.invoices.flatMap((i) => i.fileIds || []),
    ...state.notices.flatMap((n) => n.fileIds || []),
  ];
}

export function makeSnapshot(state) {
  return {
    inv: new Map(state.invoices.map((i) => [i.id, sig(i)])),
    not: new Map(state.notices.map((n) => [n.id, sig(n)])),
    set: sig(state.settings),
    files: new Set(referencedFileIds(state)),
  };
}

// Markiert alles, was sich seit dem letzten Schnappschuss geändert hat
export function stamp(state, snap, now = Date.now()) {
  if (!state.deleted) state.deleted = {};
  if (!state.deletedFiles) state.deletedFiles = {};
  const mark = (list, prev) => {
    const ids = new Set();
    for (const x of list) {
      ids.add(x.id);
      if (prev.get(x.id) !== sig(x)) x.updatedAt = now;
    }
    for (const id of prev.keys()) if (!ids.has(id)) state.deleted[id] = now;
  };
  mark(state.invoices, snap.inv);
  mark(state.notices, snap.not);
  if (snap.set !== sig(state.settings)) state.settings.updatedAt = now;
  const files = new Set(referencedFileIds(state));
  for (const id of snap.files) if (!files.has(id)) state.deletedFiles[id] = now;
  return state;
}

function maxMap(a = {}, b = {}) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) if (!(out[k] >= v)) out[k] = v;
  return out;
}

function mergeList(a = [], b = [], deleted) {
  const m = new Map();
  for (const x of a) m.set(x.id, x);
  for (const y of b) {
    const x = m.get(y.id);
    if (!x || (y.updatedAt || 0) > (x.updatedAt || 0)) m.set(y.id, y);
  }
  return [...m.values()]
    .filter((x) => !(deleted[x.id] >= (x.updatedAt || 0)))
    .sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
}

export function merge(local, remote) {
  if (!remote) return local;
  const deleted = maxMap(local.deleted, remote.deleted);
  const deletedFiles = maxMap(local.deletedFiles, remote.deletedFiles);
  const settings = (remote.settings?.updatedAt || 0) > (local.settings?.updatedAt || 0) ? remote.settings : local.settings;
  return {
    ...local,
    settings,
    invoices: mergeList(local.invoices, remote.invoices, deleted),
    notices: mergeList(local.notices, remote.notices, deleted),
    deleted,
    deletedFiles,
  };
}

// Stabile Textform zum Vergleichen (Reihenfolge von Listen und Schlüsseln egal)
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export function canon(state) {
  if (!state) return 'null';
  const byId = (l = []) => l.slice().sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  return stable({
    settings: state.settings,
    invoices: byId(state.invoices),
    notices: byId(state.notices),
    deleted: state.deleted || {},
    deletedFiles: state.deletedFiles || {},
  });
}

// ------------------------------------------------------------ Verbindung

const URL_RE = /^https:\/\/script\.google(usercontent)?\.com\/(a\/[^/]+\/)?macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/;

export function isScriptUrl(url) {
  return URL_RE.test(String(url || '').trim());
}

// Verbindungscode für weitere Geräte: "<Web-App-URL>#<Schlüssel>"
export function makeCode(conn) {
  return `${conn.url}#${conn.key}`;
}

export function parseCode(code) {
  const s = String(code || '').trim().replace(/\s+/g, '');
  const i = s.lastIndexOf('#');
  if (i < 0) return null;
  const url = s.slice(0, i), key = s.slice(i + 1);
  if (!isScriptUrl(url) || !/^[A-Za-z0-9_-]{20,}$/.test(key)) return null;
  return { url, key };
}

export function makeKey(bytes) {
  // bytes: Uint8Array mit Zufallszahlen (crypto.getRandomValues)
  let s = '';
  for (const b of bytes) s += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b & 63];
  return s;
}
