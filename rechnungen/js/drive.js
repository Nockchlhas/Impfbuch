// Verbindung zu deinem Google-Skript (siehe drive/skript.txt) und automatischer Abgleich.
// Die Verbindung (Adresse + geheimer Schlüssel) liegt nur auf diesem Gerät, nicht in der Datensicherung.

import { merge, canon, referencedFileIds } from './sync.js';
import { migrate } from './model.js';
import { bufToB64 } from './store.js';

const LS = 'arztrechnungen.drive';

export function loadConn() {
  try { return JSON.parse(localStorage.getItem(LS)) || null; } catch { return null; }
}

function saveConn(c) {
  try {
    if (c) localStorage.setItem(LS, JSON.stringify(c));
    else localStorage.removeItem(LS);
  } catch { /* ignore */ }
}

export class DriveError extends Error {
  constructor(code, data) { super(code); this.code = code; this.data = data; }
}

export async function call(conn, op, data = {}, { timeout = 60000 } = {}) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), timeout) : null;
  let res;
  try {
    res = await fetch(conn.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ k: conn.key, op, ...data }),
      redirect: 'follow',
      cache: 'no-store',
      signal: ctl?.signal,
    });
  } catch {
    throw new DriveError('network');
  } finally {
    if (t) clearTimeout(t);
  }
  const txt = await res.text();
  let j;
  try { j = JSON.parse(txt); } catch { throw new DriveError(/<html/i.test(txt) ? 'login' : `http-${res.status}`); }
  if (!j.ok) throw new DriveError(j.error || 'fehler', j);
  return j;
}

export function errorText(e) {
  const code = e?.code || e?.message || '';
  if (code === 'network') return 'Keine Verbindung zu Google';
  if (code === 'login') return 'Google verlangt eine Anmeldung – beim Bereitstellen „Zugriff: Jeder“ wählen';
  if (code === 'auth') return 'Schlüssel passt nicht – das Skript ist mit einem anderen Gerät gekoppelt';
  if (code === 'not-initialized') return 'Das Skript ist noch nicht eingerichtet – auf dem ersten Gerät „Verbinden“ wählen';
  if (code === 'unknown-op') return 'Das Skript ist veraltet – bitte neu einfügen und eine neue Version bereitstellen';
  if (/^http-/.test(code)) return `Google antwortet nicht richtig (${code})`;
  return `Fehler: ${code}`;
}

// hooks: getState(), setState(merged), getLocalFile(id) → {type, data:ArrayBuffer} | null, fileLabel(id) → {name, year}, onStatus(status)
export function createSync(hooks) {
  let conn = loadConn();
  let busy = false, again = false, timer = null, retry = null;
  const status = { state: conn ? 'idle' : 'off', last: conn?.lastSync || 0, error: '' };
  const emit = (patch) => { Object.assign(status, patch); hooks.onStatus?.(status); };

  async function run() {
    if (!conn) return;
    if (busy) { again = true; return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { emit({ state: 'offline' }); return; }
    busy = true;
    clearTimeout(retry);
    emit({ state: 'busy' });
    try {
      for (let attempt = 0; ; attempt++) {
        const r = await call(conn, 'get');
        const remote = r.state ? migrate(r.state) : null;
        const local = hooks.getState();
        const merged = merge(local, remote);
        if (canon(merged) !== canon(local)) await hooks.setState(merged);
        const cur = hooks.getState();

        // Belege: fehlende hochladen, gelöschte in den Papierkorb
        const remoteFiles = new Set((await call(conn, 'files')).ids || []);
        for (const id of new Set(referencedFileIds(cur))) {
          if (remoteFiles.has(id)) continue;
          const f = await hooks.getLocalFile(id);
          if (!f) continue;
          const lab = hooks.fileLabel(id, f.type);
          await call(conn, 'putFile', { id, name: lab.name, year: lab.year, type: f.type, data: bufToB64(f.data) }, { timeout: 180000 });
        }
        for (const id of Object.keys(cur.deletedFiles || {})) {
          if (remoteFiles.has(id)) await call(conn, 'delFile', { id });
        }

        if (!remote || canon(remote) !== canon(cur)) {
          try {
            await call(conn, 'put', { state: cur, baseRev: r.rev });
          } catch (e) {
            if (e.code === 'conflict' && attempt < 4) continue; // anderes Gerät war schneller → neu zusammenführen
            throw e;
          }
        }
        break;
      }
      conn.lastSync = Date.now();
      saveConn(conn);
      emit({ state: 'ok', last: conn.lastSync, error: '' });
    } catch (e) {
      emit({ state: e.code === 'network' ? 'offline' : 'error', error: errorText(e) });
      retry = setTimeout(run, 60000);
    } finally {
      busy = false;
      if (again) { again = false; setTimeout(run, 300); }
    }
  }

  return {
    status,
    get conn() { return conn; },
    schedule(ms = 1500) {
      if (!conn) return;
      clearTimeout(timer);
      timer = setTimeout(run, ms);
    },
    run,
    // Erstes Gerät: op 'init' (Skript merkt sich den Schlüssel). Weiteres Gerät: op 'ping'.
    async connect(c, { first = false } = {}) {
      const r = await call(c, first ? 'init' : 'ping');
      conn = { url: c.url, key: c.key, folderUrl: r.folderUrl || '', lastSync: 0 };
      saveConn(conn);
      emit({ state: 'idle', error: '' });
      await run();
      return r;
    },
    disconnect() {
      conn = null;
      saveConn(null);
      clearTimeout(timer);
      clearTimeout(retry);
      emit({ state: 'off', last: 0, error: '' });
    },
    async fetchFile(id) {
      if (!conn) return null;
      try {
        return await call(conn, 'getFile', { id }, { timeout: 120000 });
      } catch {
        return null;
      }
    },
  };
}
