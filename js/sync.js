// Abgleich mit Google Drive.
// Die App spricht mit einem kleinen Google-Apps-Skript, das der Nutzer in SEINEM
// Google-Konto einrichtet. Das Skript legt die Daten als Datei in seinem Drive ab.
// Hier stehen nur reine Funktionen (ohne Browser), damit sie testbar sind.

import { migrate } from './store.js';

const LISTS = ['vaccinations', 'trips'];
export const SCRIPT_VERSION = 1;

// ------------------------------------------------------------ Änderungen erkennen

const metaOf = (s) => ({ profile: s.profile, overrides: s.overrides, leadDays: s.settings.leadDays });
const strip = ({ u, ...rest }) => rest;

// Momentaufnahme, um später zu erkennen, was sich geändert hat
export function snapshot(state) {
  const items = new Map();
  for (const list of LISTS) for (const it of state[list]) items.set(`${list}:${it.id}`, { json: JSON.stringify(strip(it)), u: it.u });
  return { meta: JSON.stringify(metaOf(state)), items };
}

// Versieht Geändertes mit Zeitstempel, Gelöschtes mit einem Lösch-Vermerk.
// Gibt true zurück, wenn sich Daten geändert haben, die abgeglichen werden.
export function stamp(state, snap, now = Date.now()) {
  let changed = false;
  state.deleted ||= {};
  if (JSON.stringify(metaOf(state)) !== snap.meta) { state.metaAt = now; changed = true; }
  const seen = new Set();
  for (const list of LISTS) {
    for (const it of state[list]) {
      const k = `${list}:${it.id}`;
      seen.add(k);
      const prev = snap.items.get(k);
      if (!prev || prev.json !== JSON.stringify(strip(it))) { it.u = now; changed = true; }
      else if (it.u == null && prev.u != null) it.u = prev.u;
    }
  }
  for (const k of snap.items.keys()) {
    if (!seen.has(k)) { state.deleted[k.slice(k.indexOf(':') + 1)] = now; changed = true; }
  }
  return changed;
}

// Beim ersten Verbinden: alles Vorhandene als „aktuell“ markieren
export function touchAll(state, now = Date.now()) {
  if (!state.metaAt) state.metaAt = now;
  for (const list of LISTS) for (const it of state[list]) if (it.u == null) it.u = now;
}

export function hasData(state) {
  return !!(state.vaccinations.length || state.trips.length || state.profile.birthdate);
}

// ------------------------------------------------------------ Datenpaket

// Nur diese Daten wandern nach Google Drive (keine Geräte-Einstellungen, kein Schlüssel)
export function payloadOf(state) {
  return {
    v: 1,
    metaAt: state.metaAt || 0,
    profile: state.profile,
    overrides: state.overrides,
    leadDays: state.settings.leadDays,
    vaccinations: state.vaccinations,
    trips: state.trips,
    deleted: state.deleted || {},
  };
}

export function applyPayload(state, p) {
  return migrate({
    ...state,
    metaAt: p.metaAt || 0,
    profile: p.profile || {},
    overrides: p.overrides || {},
    vaccinations: p.vaccinations || [],
    trips: p.trips || [],
    deleted: p.deleted || {},
    settings: { ...state.settings, leadDays: p.leadDays ?? state.settings.leadDays },
  });
}

// Führt zwei Stände zusammen: Neueres gewinnt je Eintrag, Gelöschtes bleibt gelöscht.
export function mergePayloads(a, b) {
  const deleted = { ...(b.deleted || {}) };
  for (const [id, t] of Object.entries(a.deleted || {})) deleted[id] = Math.max(t, deleted[id] || 0);
  const list = (la = [], lb = []) => {
    const m = new Map();
    for (const it of lb) m.set(it.id, it);
    for (const it of la) {
      const o = m.get(it.id);
      if (!o || (it.u || 0) >= (o.u || 0)) m.set(it.id, it);
    }
    return [...m.values()].filter((it) => !(it.id in deleted));
  };
  const meta = (a.metaAt || 0) >= (b.metaAt || 0) ? a : b;
  return {
    v: 1,
    metaAt: meta.metaAt || 0,
    profile: meta.profile,
    overrides: meta.overrides,
    leadDays: meta.leadDays,
    vaccinations: list(a.vaccinations, b.vaccinations),
    trips: list(a.trips, b.trips),
    deleted,
  };
}

// ------------------------------------------------------------ Abgleich

export class SyncError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Ein Abgleich. `call(body)` schickt eine Anfrage an das Skript und liefert dessen Antwort.
// Rückgabe: payload = neuer Datenstand für das Gerät (oder null, wenn unverändert), rev = Version in Drive.
export async function runSync({ local, rev, dirty }, call) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await call({ action: 'get' });
    if (!remote?.ok) throw new SyncError(remote?.error || 'answer');
    const remoteChanged = remote.rev !== rev;
    let push = null, payload = null;
    if (!remote.data) push = local;
    else if (dirty && remoteChanged) push = payload = mergePayloads(local, remote.data);
    else if (dirty) push = local;
    else if (remoteChanged) payload = remote.data;
    if (!push) return { payload, rev: remote.rev, pushed: false };
    const res = await call({ action: 'put', base: remote.rev, data: push });
    if (res?.ok) return { payload, rev: res.rev, pushed: true };
    if (res?.error !== 'conflict') throw new SyncError(res?.error || 'answer');
    // Ein anderes Gerät war schneller – neu laden und zusammenführen
    dirty = true;
  }
  throw new SyncError('conflict');
}

export function errorText(e) {
  switch (e?.code) {
    case 'key': return 'Der Schlüssel passt nicht zum Skript.';
    case 'conflict': return 'Gleichzeitige Änderung auf einem anderen Gerät – bitte erneut versuchen.';
    case 'answer': return 'Unerwartete Antwort von Google. Ist bei der Bereitstellung „Zugriff: Jeder“ eingestellt?';
    case 'offline': return 'Keine Internetverbindung.';
    case 'network': return 'Google-Skript nicht erreichbar. Stimmt die Adresse und ist „Zugriff: Jeder“ eingestellt?';
    case 'old': return 'Das Skript ist veraltet – bitte neu einrichten.';
    default: return 'Abgleich fehlgeschlagen.';
  }
}

// ------------------------------------------------------------ Verbindung

export function validUrl(url) {
  return /^https:\/\/script\.google\.com\/(a\/macros\/[^/]+|macros)\/s\/[\w-]{20,}\/exec\/?$/.test(String(url).trim());
}

// Gut lesbarer Zufallsschlüssel, z. B. K7Q2M-9XTRV-4HPNC-WD3FA (100 Bit)
export function makeKey(rand = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = rand(20);
  let s = '';
  for (let i = 0; i < 20; i++) s += abc[bytes[i] % 32] + (i % 5 === 4 && i < 19 ? '-' : '');
  return s;
}

export function httpTransport(url, key, fetchFn = fetch) {
  return async (body) => {
    let res;
    try {
      // text/plain vermeidet eine CORS-Vorabanfrage, die Google nicht beantwortet
      res = await fetchFn(url, { method: 'POST', body: JSON.stringify({ ...body, key, client: SCRIPT_VERSION }), redirect: 'follow' });
    } catch {
      throw new SyncError(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'network');
    }
    if (!res.ok) throw new SyncError('network');
    try { return JSON.parse(await res.text()); } catch { throw new SyncError('answer'); }
  };
}

// ------------------------------------------------------------ Das Skript für Google

export function appsScript(key) {
  return `// Impfbuch – Speicher in deinem Google Drive (Version ${SCRIPT_VERSION})
// Dieses Skript läuft nur in DEINEM Google-Konto. Es speichert die Daten der
// Impfbuch-App im Ordner "Impfbuch" in deinem Google Drive und legt jeden Tag
// ein Backup im Unterordner "Backups" an (die letzten 30 Tage).
// Ohne den geheimen Schlüssel unten bekommt niemand Zugriff.

const SCHLUESSEL = '${key}';
const ORDNER = 'Impfbuch';
const DATEI = 'Impfbuch-Daten.json';
const BACKUPS_BEHALTEN = 30;

function doPost(e) {
  let anfrage;
  try { anfrage = JSON.parse(e.postData.contents); } catch (err) { return antwort({ ok: false, error: 'format' }); }
  if (!anfrage || anfrage.key !== SCHLUESSEL) return antwort({ ok: false, error: 'key' });
  const sperre = LockService.getScriptLock();
  sperre.waitLock(20000);
  try {
    const ordner = ordnerHolen(DriveApp.getRootFolder(), ORDNER);
    const datei = dateiFinden(ordner, DATEI);
    const gespeichert = datei ? JSON.parse(datei.getBlob().getDataAsString('UTF-8')) : null;
    const rev = gespeichert ? gespeichert.rev : null;
    if (anfrage.action === 'get') {
      return antwort({ ok: true, version: ${SCRIPT_VERSION}, rev: rev, data: gespeichert ? gespeichert.data : null });
    }
    if (anfrage.action === 'put') {
      if ((anfrage.base || null) !== rev) return antwort({ ok: false, error: 'conflict', rev: rev });
      const neu = { app: 'impfbuch', rev: Utilities.getUuid(), gespeichert: new Date().toISOString(), data: anfrage.data };
      const inhalt = JSON.stringify(neu);
      if (datei) datei.setContent(inhalt);
      else ordner.createFile(DATEI, inhalt, 'application/json');
      backupAnlegen(ordner, inhalt);
      return antwort({ ok: true, rev: neu.rev });
    }
    return antwort({ ok: false, error: 'action' });
  } finally {
    sperre.releaseLock();
  }
}

function doGet() {
  return ContentService.createTextOutput('Der Impfbuch-Speicher ist bereit. Die Adresse dieser Seite in der App einfügen.');
}

function antwort(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function ordnerHolen(eltern, name) {
  const it = eltern.getFoldersByName(name);
  return it.hasNext() ? it.next() : eltern.createFolder(name);
}

function dateiFinden(ordner, name) {
  const it = ordner.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

function backupAnlegen(ordner, inhalt) {
  const backups = ordnerHolen(ordner, 'Backups');
  const tag = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const name = 'Impfbuch-Backup-' + tag + '.json';
  const heute = dateiFinden(backups, name);
  if (heute) heute.setContent(inhalt);
  else backups.createFile(name, inhalt, 'application/json');
  const alle = [];
  const it = backups.getFiles();
  while (it.hasNext()) alle.push(it.next());
  alle.sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });
  alle.slice(BACKUPS_BEHALTEN).forEach(function (f) { f.setTrashed(true); });
}
`;
}
