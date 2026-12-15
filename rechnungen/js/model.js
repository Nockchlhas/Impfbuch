// Rechenkern der Arztrechnungen-App: Erstattungen, Eigenanteil, offene Posten, Steuer, Beitragsrückerstattung.
// Beträge werden intern in Cent (ganze Zahlen) gespeichert, Datumswerte als ISO-Text "JJJJ-MM-TT".

import { addMonths, diffDays } from './dates.js';

export const INS = ['bh', 'pkv'];
export const INS_LABEL = { bh: 'Beihilfe', pkv: 'PKV' };
export const INS_LONG = { bh: 'Beihilfe', pkv: 'Private Krankenversicherung' };

// Status je Kostenträger
export const STATUS_LABEL = { open: 'Offen', submitted: 'Eingereicht', done: 'Erledigt', skip: 'Nicht einreichen' };

// Gründe, eine Rechnung nicht einzureichen
export const SKIP_REASONS = {
  bre: 'Beitragsrückerstattung',
  nopresc: 'Keine ärztliche Verordnung',
  expired: 'Erstattung nicht mehr möglich',
  other: 'Sonstiges',
};

export const DEFAULT_PROVIDERS = [
  'Hausarzt', 'Zahnarzt', 'Kieferorthopäde', 'Augenarzt', 'Hautarzt', 'Orthopäde', 'Kardiologe', 'Lungenarzt',
  'Magenarzt', 'Labor', 'Kernspinzentrum', 'Rückenzentrum', 'Krankengymnastik', 'Massage', 'Sanitätshaus',
  'Medikamente', 'Krankenhaus', 'Sonstiges',
];

export function defaultSettings() {
  return {
    bhRate: 50, // Beihilfe-Bemessungssatz in Prozent; die PKV deckt den Rest
    bhDeadlineMonths: 12, // Antragsfrist Beihilfe ab Rechnungsdatum
    waitDays: 42, // ab wann eine Erstattung als „überfällig“ gilt
    providers: DEFAULT_PROVIDERS.slice(),
    bre: {}, // Beitragsrückerstattung je Jahr: { "2026": { monthly: 30000, months: 2.5 } } (Cent)
  };
}

export function emptyState() {
  return { version: 1, settings: defaultSettings(), invoices: [], notices: [], deleted: {}, deletedFiles: {} };
}

export function emptyInvoice() {
  return {
    id: '', provider: '', number: '', date: '', amount: 0, note: '',
    paid: false, paidDate: '',
    bh: { status: 'open', submitted: '', reason: '' },
    pkv: { status: 'open', submitted: '', reason: '' },
    refunds: [], // { id, ins, amount, date, noticeId, est }
    fileIds: [],
    createdAt: '',
  };
}

export function normalizeInvoice(inv) {
  const base = emptyInvoice();
  const out = { ...base, ...inv };
  for (const k of INS) {
    out[k] = { ...base[k], ...(inv?.[k] || {}) };
    if (!STATUS_LABEL[out[k].status]) out[k].status = 'open';
  }
  out.amount = Math.round(Number(out.amount) || 0);
  out.refunds = Array.isArray(inv?.refunds) ? inv.refunds.map((r) => ({ ...r, amount: Math.round(Number(r.amount) || 0) })) : [];
  out.fileIds = Array.isArray(inv?.fileIds) ? inv.fileIds : [];
  return out;
}

export function migrate(data) {
  const base = emptyState();
  const settings = { ...base.settings, ...(data?.settings || {}) };
  if (!Array.isArray(settings.providers) || !settings.providers.length) settings.providers = DEFAULT_PROVIDERS.slice();
  if (!settings.bre || typeof settings.bre !== 'object') settings.bre = {};
  return {
    ...base,
    ...data,
    settings,
    invoices: Array.isArray(data?.invoices) ? data.invoices.map(normalizeInvoice) : [],
    notices: Array.isArray(data?.notices) ? data.notices : [],
    deleted: data?.deleted && typeof data.deleted === 'object' ? data.deleted : {},
    deletedFiles: data?.deletedFiles && typeof data.deletedFiles === 'object' ? data.deletedFiles : {},
  };
}

// ------------------------------------------------------------ Geld

export function euro(cents, { sign = false } = {}) {
  const v = (Number(cents) || 0) / 100;
  const s = v.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign && v > 0 ? '+' : ''}${s} €`;
}

// "1.234,56" / "1234,56" / "1234.56" / "12" / "12,5" → Cent; null bei ungültiger Eingabe, '' → 0
// Ein Komma mit mehr als 2 Nachkommastellen ("12,345") ist kein gültiger Betrag (wahrscheinlich Tippfehler) → null.
export function parseEuro(str) {
  let s = String(str ?? '').replace(/[€\s]|EUR/gi, '').trim();
  if (!s) return 0;
  const neg = s.startsWith('-');
  if (neg) s = s.slice(1);
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  const decPos = Math.max(lastComma, lastDot);
  const after = decPos >= 0 ? s.length - decPos - 1 : 0;
  let intPart = s, dec = '';
  if (decPos >= 0) {
    if (after >= 1 && after <= 2) { intPart = s.slice(0, decPos); dec = s.slice(decPos + 1); }
    else if (after === 0) intPart = s.slice(0, -1);
    else if (decPos === lastDot && after === 3 && /^\d{1,3}(\.\d{3})+$/.test(s) && !s.includes(',')) { /* Tausenderpunkt: "1.234" */ }
    else return null;
  }
  intPart = intPart.replace(/[.,]/g, '');
  if (!/^\d+$/.test(intPart || '0') || !/^\d{0,2}$/.test(dec)) return null;
  const cents = Number(intPart || 0) * 100 + Number(dec.padEnd(2, '0') || 0);
  return neg ? -cents : cents;
}

export function euroInput(cents) {
  if (!cents && cents !== 0) return '';
  return ((Number(cents) || 0) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
}

// ------------------------------------------------------------ Einzelne Rechnung

export function refundSum(inv, ins) {
  return inv.refunds.filter((r) => !ins || r.ins === ins).reduce((s, r) => s + r.amount, 0);
}

export function remaining(inv) {
  return inv.amount - refundSum(inv);
}

export function rateOf(settings) {
  const r = Number(settings?.bhRate);
  return Number.isFinite(r) && r >= 0 && r <= 100 ? r : 50;
}

// Erwartete Erstattung je Kostenträger (Beihilfe-Satz, Rest PKV)
export function expected(inv, settings) {
  const bh = Math.round((inv.amount * rateOf(settings)) / 100);
  return { bh, pkv: inv.amount - bh };
}

export function isFinished(inv) {
  return INS.every((k) => inv[k].status === 'done' || inv[k].status === 'skip');
}

// Abgeschlossen = bezahlt und bei Beihilfe und PKV erledigt (oder bewusst nicht eingereicht)
export function isSettled(inv) {
  return inv.paid && isFinished(inv);
}

export function hasEstimate(inv) {
  return inv.refunds.some((r) => r.est);
}

// Steuerjahr: Jahr der Zahlung (Abflussprinzip); ohne Zahldatum das Rechnungsdatum
export function taxDate(inv) {
  return inv.paidDate || inv.date || '';
}

export function taxYear(inv) {
  return taxDate(inv).slice(0, 4);
}

export function skipReason(inv) {
  for (const k of INS) if (inv[k].status === 'skip' && inv[k].reason === 'nopresc') return 'nopresc';
  if (inv.pkv.status === 'skip' && inv.pkv.reason === 'bre') return 'bre';
  return '';
}

// „Weglegen“: Für diesen Kostenträger ist keine (weitere) Erstattung mehr zu erwarten.
// Geschätzte Beträge fallen weg. Gibt es echte Erstattungen, gilt die Rechnung als erledigt;
// sonst wird sie als „nicht mehr erstattbar“ abgelegt. Der Rest bleibt „selbst getragen“.
export function closeInsurer(inv, ins) {
  const st = inv[ins];
  inv.refunds = inv.refunds.filter((r) => !(r.ins === ins && r.est));
  if (inv.refunds.some((r) => r.ins === ins)) {
    st.status = 'done';
    st.reason = '';
  } else {
    st.status = 'skip';
    st.reason = 'expired';
  }
  return st.status;
}

export function bhDeadline(inv, settings) {
  if (!inv.date) return '';
  return addMonths(inv.date, Number(settings?.bhDeadlineMonths) || 12);
}

// ------------------------------------------------------------ Offene Posten

export function openItems(state, today) {
  const s = state.settings;
  const toSubmit = [], waiting = [], toPay = [], toCheck = [];
  const year = today.slice(0, 4);
  for (const inv of state.invoices) {
    for (const ins of INS) {
      const st = inv[ins];
      if (st.status === 'open') {
        const deadline = ins === 'bh' ? bhDeadline(inv, s) : '';
        toSubmit.push({ inv, ins, deadline, daysLeft: deadline ? diffDays(today, deadline) : null });
      } else if (st.status === 'submitted') {
        const since = st.submitted || inv.date;
        const days = since ? diffDays(since, today) : 0;
        waiting.push({ inv, ins, since, days, late: days > (Number(s.waitDays) || 42) });
      }
    }
    if (!inv.paid) toPay.push({ inv, planned: inv.paidDate || '' });
    if (hasEstimate(inv) && taxYear(inv) >= String(Number(year) - 1)) toCheck.push({ inv });
  }
  toSubmit.sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999') || a.inv.date.localeCompare(b.inv.date));
  waiting.sort((a, b) => b.days - a.days);
  toPay.sort((a, b) => a.inv.date.localeCompare(b.inv.date));
  toCheck.sort((a, b) => b.inv.date.localeCompare(a.inv.date));
  return { toSubmit, waiting, toPay, toCheck };
}

// ------------------------------------------------------------ Jahressummen & Steuer

export function yearsOf(state, today) {
  const ys = new Set(state.invoices.map((i) => taxYear(i)).filter(Boolean));
  if (today) ys.add(today.slice(0, 4));
  return [...ys].sort().reverse();
}

export function yearSummary(state, year) {
  const items = state.invoices.filter((i) => taxYear(i) === String(year));
  const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
  const groups = { normal: [], bre: [], nopresc: [] };
  const pending = items.filter((i) => !isSettled(i));
  for (const inv of items) {
    if (remaining(inv) <= 0 || !isSettled(inv)) continue;
    groups[skipReason(inv) || 'normal'].push(inv);
  }
  pending.sort((a, b) => taxDate(a).localeCompare(taxDate(b)));
  for (const g of Object.values(groups)) g.sort((a, b) => taxDate(a).localeCompare(taxDate(b)));
  return {
    year: String(year),
    items,
    count: items.length,
    amount: sum(items, (i) => i.amount),
    bh: sum(items, (i) => refundSum(i, 'bh')),
    pkv: sum(items, (i) => refundSum(i, 'pkv')),
    remaining: sum(items.filter(isSettled), (i) => Math.max(0, remaining(i))),
    pending,
    pendingSum: sum(pending, (i) => Math.max(0, remaining(i))),
    groups,
    groupSums: Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, sum(g, remaining)])),
    unfinished: pending,
    estimated: items.filter(hasEstimate),
  };
}

// ------------------------------------------------------------ Beitragsrückerstattung

export function breSummary(state, year) {
  const cfg = state.settings.bre?.[String(year)] || {};
  const monthly = Math.round(Number(cfg.monthly) || 0);
  const months = Number(cfg.months) || 0;
  const refund = Math.round(monthly * months);
  const inYear = state.invoices.filter((i) => (i.date || '').startsWith(String(year)));
  const held = inYear.filter((i) => i.pkv.status === 'skip' && i.pkv.reason === 'bre');
  const heldSum = held.reduce((s, i) => s + i.amount, 0);
  const pkvShare = held.reduce((s, i) => s + expected(i, state.settings).pkv, 0);
  const submitted = inYear.filter((i) => i.pkv.status === 'submitted' || (i.pkv.status === 'done' && refundSum(i, 'pkv') > 0));
  return {
    year: String(year), monthly, months, refund, held, heldSum, pkvShare,
    saldo: refund - pkvShare,
    worth: refund - pkvShare > 0,
    submitted,
    configured: monthly > 0 && months > 0,
  };
}

// ------------------------------------------------------------ Bescheide

// Ordnet einem Bescheid Erstattungen zu. allocations: [{ invoiceId, amount, done }]
// Vorhandene Erstattungen dieses Bescheids werden ersetzt.
// Mit keepEstimates (Import) bleiben geschätzte Erstattungen dieses Bescheids stehen, bis eine echte an ihre Stelle tritt.
export function applyNotice(state, notice, allocations, makeId, { keepEstimates = false } = {}) {
  const ins = notice.ins;
  const touched = new Set();
  for (const inv of state.invoices) {
    const before = inv.refunds.length;
    inv.refunds = inv.refunds.filter((r) => r.noticeId !== notice.id || (keepEstimates && r.est));
    if (inv.refunds.length !== before) touched.add(inv.id);
  }
  for (const a of allocations) {
    const inv = state.invoices.find((i) => i.id === a.invoiceId);
    if (!inv) continue;
    touched.delete(inv.id);
    // Eine echte Erstattung ersetzt die Schätzung (z. B. aus der Excel-Liste) desselben Kostenträgers.
    inv.refunds = inv.refunds.filter((r) => !(r.est && r.ins === ins));
    inv.refunds.push({ id: makeId(), ins, amount: Math.round(a.amount) || 0, date: notice.date || '', noticeId: notice.id, est: false });
    const st = inv[ins];
    if (!st.submitted) st.submitted = notice.date || '';
    st.status = a.done ? 'done' : 'submitted';
    if (st.status === 'done') st.reason = '';
  }
  // Rechnungen, die nicht mehr zu diesem Bescheid gehören, wieder als „eingereicht“ führen
  for (const id of touched) {
    const inv = state.invoices.find((i) => i.id === id);
    if (inv && inv[ins].status === 'done' && !inv.refunds.some((r) => r.ins === ins)) inv[ins].status = 'submitted';
  }
  const idx = state.notices.findIndex((n) => n.id === notice.id);
  if (idx >= 0) state.notices[idx] = notice;
  else state.notices.push(notice);
  return notice;
}

export function removeNotice(state, noticeId) {
  const notice = state.notices.find((n) => n.id === noticeId);
  if (!notice) return;
  applyNotice(state, notice, [], () => '');
  state.notices = state.notices.filter((n) => n.id !== noticeId);
}

export function noticeRefunds(state, noticeId) {
  const out = [];
  for (const inv of state.invoices) for (const r of inv.refunds) if (r.noticeId === noticeId) out.push({ inv, refund: r });
  return out.sort((a, b) => a.inv.date.localeCompare(b.inv.date));
}

// Kandidaten für einen neuen Bescheid: eingereichte/offene Rechnungen des Kostenträgers
// Mit includeDone auch bereits erledigte Rechnungen (für Nachbescheide, z. B. Nachzahlung nach Widerspruch).
export function noticeCandidates(state, ins, noticeId, { includeDone = false } = {}) {
  return state.invoices
    .filter((i) => i.refunds.some((r) => r.noticeId === noticeId && noticeId) || i[ins].status === 'submitted' || i[ins].status === 'open' || (includeDone && i[ins].status === 'done'))
    .sort((a, b) => b.date.localeCompare(a.date));
}

// ------------------------------------------------------------ Liste & Suche

export function invoiceStatus(inv) {
  if (!inv.paid) return { key: 'unpaid', label: 'Nicht bezahlt', tone: 'red' };
  if (INS.some((k) => inv[k].status === 'open')) return { key: 'open', label: 'Einreichen', tone: 'orange' };
  if (INS.some((k) => inv[k].status === 'submitted')) return { key: 'waiting', label: 'Wartet', tone: 'blue' };
  return { key: 'done', label: 'Erledigt', tone: 'green' };
}

export function matchesQuery(inv, q) {
  if (!q) return true;
  const hay = [inv.provider, inv.number, inv.note, (inv.amount / 100).toFixed(2).replace('.', ','), inv.date.split('-').reverse().join('.')]
    .join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export function knownProviders(state) {
  const set = new Set(state.settings.providers);
  for (const i of state.invoices) if (i.provider) set.add(i.provider);
  return [...set];
}
