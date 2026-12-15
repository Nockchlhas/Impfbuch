// Lokale Datenhaltung auf dem Gerät. Optional zusätzlich Abgleich mit Google Drive (siehe sync.js).

const KEY = 'impfbuch.v1';

export function emptyState() {
  return {
    version: 1,
    profile: { name: '', birthdate: '', sex: '', chronic: false, healthcare: false, fsmeArea: false },
    settings: { leadDays: 30, notify: false, lastNotified: '', icsExportedAt: '', icsHash: '', drive: emptyDrive() },
    vaccinations: [],
    overrides: {},
    trips: [],
    metaAt: 0, // Zeitpunkt der letzten Profil-/Einstellungsänderung (für den Abgleich)
    deleted: {}, // id → Löschzeitpunkt, damit Löschungen auf anderen Geräten ankommen
  };
}

// Verbindung zu Google Drive (bleibt auf dem Gerät, wird nicht hochgeladen)
export function emptyDrive() {
  return { url: '', key: '', rev: null, dirty: false, lastSync: '', lastError: '' };
}

// Solange ein Ladeproblem besteht, wird nichts gespeichert – sonst würde ein Neustart mit leeren Daten die echten Daten überschreiben.
let blocked = false;

// Lädt die Daten und meldet, ob etwas schiefging: problem = null | 'read' (Speicher nicht lesbar) | 'corrupt' (Inhalt beschädigt).
export function loadChecked() {
  let raw;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    blocked = true;
    return { state: emptyState(), problem: 'read' };
  }
  if (!raw) return { state: emptyState(), problem: null };
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('format');
    return { state: migrate(data), problem: null };
  } catch {
    // Original unangetastet lassen und zur Sicherheit eine Kopie ablegen
    try { localStorage.setItem(`${KEY}.corrupt-${Date.now()}`, raw); } catch { /* ignore */ }
    blocked = true;
    return { state: emptyState(), problem: 'corrupt' };
  }
}

export function load() {
  return loadChecked().state;
}

// Nach ausdrücklicher Entscheidung des Nutzers („Leer neu beginnen“)
export function unblockSaving() {
  blocked = false;
}

export function migrate(data) {
  const base = emptyState();
  return {
    ...base,
    ...data,
    profile: { ...base.profile, ...(data.profile || {}) },
    settings: { ...base.settings, ...(data.settings || {}), drive: { ...emptyDrive(), ...(data.settings?.drive || {}) } },
    vaccinations: Array.isArray(data.vaccinations) ? data.vaccinations : [],
    overrides: data.overrides && typeof data.overrides === 'object' ? data.overrides : {},
    trips: Array.isArray(data.trips) ? data.trips : [],
    metaAt: Number(data.metaAt) || 0,
    deleted: data.deleted && typeof data.deleted === 'object' ? data.deleted : {},
  };
}

export function save(state) {
  if (blocked) return false;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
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
