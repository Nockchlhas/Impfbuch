// Import-Code (von Claude im Chat erstellt) bzw. Übernahme-Datei aus der alten Excel-Liste.
//
// {"arztrechnungen":"import",
//  "invoices":[{"provider":"Hausarzt","number":"555123/001534","date":"12.10.2026","amount":"30,00","note":""}],
//  "notices":[{"type":"bh","date":"20.10.2026","number":"…","items":[{"invoice":"555123/001534","refund":"15,00"}]}]}
// Fehlt eine Rechnung in der App, wird sie aus dem Bescheid-Eintrag angelegt, wenn invoiceDate + invoiceAmount
// (und optional provider) angegeben sind – "create":false schaltet das für einen Eintrag ab.
// "invoiceId" (interne ID aus der App) hat Vorrang vor Nummer/Datum/Betrag.
// Optional "corrections":[{"invoiceId":"…","date":"04.02.2021","amount":"836,30","delete":false,"note":"…"}] korrigiert vorhandene Rechnungen.
//
// Optional je Rechnung: paid, paidDate, bh/pkv {status, submitted, reason}, refunds [{ins, amount, date, notice, est}].

import { parseDateInput } from './dates.js';
import { INS, STATUS_LABEL, SKIP_REASONS, emptyInvoice, parseEuro } from './model.js';

function extractJSON(text) {
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1).replace(/[“”„]/g, '"')); } catch { return null; }
}

function toISO(v, today) {
  if (!v) return '';
  return parseDateInput(String(v).trim(), today) || null;
}

function toCents(v) {
  if (v === undefined || v === null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(Number((v * 100).toPrecision(12))) : null;
  return parseEuro(v);
}

const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function isDuplicate(a, b) {
  if (a.date !== b.date || a.amount !== b.amount) return false;
  return !a.number || !b.number || norm(a.number) === norm(b.number);
}

export function findInvoice(list, ref) {
  if (ref.id) { const hit = list.find((i) => i.id === ref.id); if (hit) return hit; }
  const num = norm(ref.invoice ?? ref.number);
  if (num) {
    const hits = list.filter((i) => norm(i.number) === num);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1 && ref.date) return hits.find((i) => i.date === ref.date) || hits[0];
    if (hits.length) return hits[0];
  }
  if (ref.amount && ref.date) return list.find((i) => i.amount === ref.amount && i.date === ref.date) || null;
  return null;
}

export function parseImport(text, state, { today, makeId }) {
  const data = extractJSON(text);
  if (!data || data.arztrechnungen !== 'import') {
    return { error: 'Kein gültiger Import-Code gefunden. Bitte den ganzen Code-Block kopieren.' };
  }
  const issuesFor = [];

  // Bescheide (nur Kopf): vorhandene mit gleicher Nummer werden wiederverwendet
  const noticeByKey = new Map();
  const newNotices = [];
  const noticeRef = (ins, number, date) => {
    const key = `${ins}|${norm(number) || date}`;
    if (noticeByKey.has(key)) return noticeByKey.get(key);
    let n = state.notices.find((x) => x.ins === ins && ((number && norm(x.number) === norm(number)) || (!number && x.date === date)));
    if (!n) {
      n = { id: makeId(), ins, date: date || '', number: number || '', fileIds: [], note: '' };
      newNotices.push(n);
    }
    noticeByKey.set(key, n);
    return n;
  };

  const invoices = (Array.isArray(data.invoices) ? data.invoices : []).map((raw, key) => {
    const issues = [];
    const inv = emptyInvoice();
    inv.id = makeId();
    inv.provider = String(raw.provider || raw.doctor || '').trim();
    inv.number = String(raw.number ?? '').trim();
    inv.note = String(raw.note || '').trim();
    const date = toISO(raw.date, today);
    if (!date) issues.push(date === null ? 'Datum unklar' : 'Datum fehlt');
    inv.date = date || '';
    const amount = toCents(raw.amount);
    if (!amount || amount < 0) issues.push('Betrag fehlt');
    inv.amount = amount > 0 ? amount : 0;
    if (raw.paid !== undefined) inv.paid = !!raw.paid;
    inv.paidDate = toISO(raw.paidDate, today) || '';
    if (inv.paidDate && raw.paid === undefined) inv.paid = true;
    for (const k of INS) {
      const st = raw[k];
      if (!st) continue;
      if (STATUS_LABEL[st.status]) inv[k].status = st.status;
      inv[k].submitted = toISO(st.submitted, today) || '';
      if (SKIP_REASONS[st.reason]) inv[k].reason = st.reason;
    }
    inv.refunds = (Array.isArray(raw.refunds) ? raw.refunds : []).filter((r) => INS.includes(r.ins)).map((r) => {
      const d = toISO(r.date, today) || '';
      const n = r.notice ? noticeRef(r.ins, String(r.notice), d) : null;
      if (n && !n.date && d) n.date = d;
      return { id: makeId(), ins: r.ins, amount: Math.max(0, toCents(r.amount) || 0), date: d, noticeId: n ? n.id : '', est: !!r.est };
    });
    if (Array.isArray(raw.flags)) inv.flags = raw.flags.map(String);
    inv.createdAt = today;
    const duplicate = !!(inv.date && inv.amount && state.invoices.some((x) => isDuplicate(x, inv)));
    return { key, inv, issues, ok: !issues.length, duplicate };
  });

  // Bescheide mit Zuordnung (aus dem Chat)
  const all = [...state.invoices, ...invoices.map((i) => i.inv)];
  const created = [];
  const notices = (Array.isArray(data.notices) ? data.notices : []).map((raw, key) => {
    const ins = raw.type === 'pkv' || raw.ins === 'pkv' ? 'pkv' : 'bh';
    const date = toISO(raw.date, today) || '';
    const notice = noticeRef(ins, String(raw.number || '').trim(), date);
    if (!notice.date) notice.date = date;
    const allocations = [], missing = [];
    for (const it of Array.isArray(raw.items) ? raw.items : []) {
      const ref = { id: it.invoiceId ? String(it.invoiceId) : '', invoice: it.invoice ?? it.number, date: toISO(it.invoiceDate ?? it.date, today) || '', amount: toCents(it.invoiceAmount ?? it.amount) };
      const inv = findInvoice(all, ref);
      const refund = toCents(it.refund);
      if (refund === null) { missing.push(it.invoice || it.number || it.invoiceDate || '?'); continue; }
      if (!inv) {
        // Rechnung fehlt in der App: aus den Angaben des Bescheids anlegen (Datum + Betrag nötig)
        if (!ref.date || !ref.amount || it.create === false) { missing.push(it.invoice || it.number || it.invoiceDate || '?'); continue; }
        const made = emptyInvoice();
        made.id = makeId();
        made.provider = String(it.provider || '').trim();
        made.number = String(it.invoice ?? it.number ?? '').trim();
        made.date = ref.date;
        made.amount = ref.amount;
        made.note = String(it.note || 'Aus Bescheid angelegt').trim();
        made.createdAt = today;
        const entry = { key: invoices.length + created.length, inv: made, issues: [], ok: true, duplicate: false, fromNotice: true };
        created.push(entry);
        all.push(made);
        allocations.push({ invoiceId: made.id, amount: refund, done: it.done !== false });
        continue;
      }
      allocations.push({ invoiceId: inv.id, amount: refund, done: it.done !== false });
    }
    return { key, notice, allocations, missing };
  });

  // Korrekturen an vorhandenen Rechnungen (z. B. Tippfehler aus der alten Liste): [{invoiceId, date?, amount?, delete?, note?}]
  const corrections = (Array.isArray(data.corrections) ? data.corrections : []).map((raw) => {
    const inv = state.invoices.find((i) => i.id === String(raw.invoiceId || ''));
    if (!inv) return null;
    const amount = raw.amount !== undefined ? toCents(raw.amount) : null;
    return { invoiceId: inv.id, inv, date: raw.date ? toISO(raw.date, today) || '' : '', amount: amount > 0 ? amount : null, delete: !!raw.delete, note: String(raw.note || '').trim() };
  }).filter(Boolean);

  let settings = null;
  if (data.settings && typeof data.settings === 'object') {
    settings = {};
    if (Number.isFinite(Number(data.settings.bhRate))) settings.bhRate = Number(data.settings.bhRate);
    if (Array.isArray(data.settings.providers)) settings.providers = data.settings.providers.map(String);
    if (data.settings.bre && typeof data.settings.bre === 'object') {
      settings.bre = {};
      for (const [y, v] of Object.entries(data.settings.bre)) settings.bre[y] = { monthly: toCents(v.monthly) || 0, months: Number(String(v.months).replace(',', '.')) || 0 };
    }
  }

  invoices.push(...created);
  if (!invoices.length && !notices.length && !corrections.length) return { error: 'Der Code enthält keine Rechnungen oder Bescheide.' };
  return { invoices, notices, newNotices, corrections, settings, issues: issuesFor };
}
