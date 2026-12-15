import {
  INS, INS_LABEL, STATUS_LABEL, SKIP_REASONS, closeInsurer, emptyState, emptyInvoice, normalizeInvoice, euro, parseEuro, euroInput,
  refundSum, remaining, expected, rateOf, openItems, yearSummary, yearsOf, breSummary, applyNotice, removeNotice,
  noticeRefunds, noticeCandidates, invoiceStatus, matchesQuery, knownProviders, hasEstimate, taxYear, bhDeadline,
} from './model.js';
import { extractInvoice, extractNotice, matchNotice } from './parse.js';
import { parseImport, isDuplicate } from './importer.js';
import { buildReportHTML, buildCSV, GROUPS } from './report.js';
import {
  loadStateChecked, saveState, putFile, getFile, deleteFile, uid, requestPersistence, buildBackup, restoreBackup, clearAll, storageEstimate, b64ToBuf,
} from './store.js';
import { makeSnapshot, stamp, makeCode, parseCode, isScriptUrl, makeKey } from './sync.js';
import { createSync, errorText } from './drive.js';
import { de, deLong, todayISO, diffDays, parseDateInput, formatDateTyping } from './dates.js';

let state = emptyState();
let snap = makeSnapshot(state); // Stand beim letzten Speichern – zum Erkennen von Änderungen
let today = todayISO();
const view = document.getElementById('view');
const ui = { filter: 'all', query: '', taxYear: '' };

// ------------------------------------------------------------ Helfer

const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const chev = '<svg class="chev" viewBox="0 0 8 14" aria-hidden="true"><path d="m1 1 6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const ICON = {
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  cal: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M5 12v7.5h14V12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.4" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  mail: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="m4 7 8 6 8-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  doc: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3h7l4.5 4.5V21h-11.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M13.5 3v4.5H18M9 12h6M9 15.5h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.5 20h19z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v4.5M12 17.2v.3" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  print: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 8V3.5h10V8M7 17H4.5V9.5A1.5 1.5 0 0 1 6 8h12a1.5 1.5 0 0 1 1.5 1.5V17H17M7 14h10v6.5H7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
};

function persist() {
  if (loadProblem) return; // Daten konnten nicht gelesen werden – nichts überschreiben
  stamp(state, snap);
  snap = makeSnapshot(state);
  saveState(state).then((ok) => { if (!ok) toast('Speichern fehlgeschlagen – Speicher voll?'); });
  updateBadge();
  drive.schedule();
}

// ------------------------------------------------------------ Google Drive

const drive = createSync({
  getState: () => state,
  async setState(merged) {
    const goneBefore = new Set(Object.keys(state.deletedFiles || {}));
    state = merged;
    snap = makeSnapshot(state);
    await saveState(state);
    for (const id of Object.keys(state.deletedFiles || {})) if (!goneBefore.has(id)) deleteFile(id).catch(() => {});
    render();
    updateBadge();
  },
  getLocalFile: (id) => getFile(id),
  fileLabel,
  onStatus: updateSyncUI,
});

function fileLabel(id, type = '') {
  const ext = type === 'application/pdf' ? 'pdf' : type.startsWith('image/') ? 'jpg' : 'dat';
  const clean = (s) => s.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
  const inv = state.invoices.find((i) => i.fileIds.includes(id));
  if (inv) {
    const n = inv.fileIds.length > 1 ? ` (${inv.fileIds.indexOf(id) + 1})` : '';
    return { year: (inv.date || '').slice(0, 4) || 'ohne Jahr', name: clean(`${inv.date || 'ohne Datum'} ${inv.provider || 'Rechnung'} ${euro(inv.amount)}${n}`) + `.${ext}` };
  }
  const no = state.notices.find((x) => (x.fileIds || []).includes(id));
  if (no) {
    const n = no.fileIds.length > 1 ? ` (${no.fileIds.indexOf(id) + 1})` : '';
    return { year: (no.date || '').slice(0, 4) || 'ohne Jahr', name: clean(`${no.date || 'ohne Datum'} ${no.ins === 'bh' ? 'Beihilfe-Bescheid' : 'PKV-Abrechnung'}${no.number ? ` ${no.number}` : ''}${n}`) + `.${ext}` };
  }
  return { year: 'ohne Jahr', name: `${id}.${ext}` };
}

// Beleg lokal holen – fehlt er (anderes Gerät hat ihn erfasst), aus Google Drive laden
async function getFileAny(id) {
  const local = await getFile(id);
  if (local || !drive.conn) return local;
  const r = await drive.fetchFile(id);
  if (!r?.data) return null;
  const blob = new Blob([b64ToBuf(r.data)], { type: r.type || 'application/octet-stream' });
  await putFile(id, blob, r.name || '');
  return getFile(id);
}

function syncText(st) {
  if (!drive.conn) return '';
  const time = (ms) => {
    if (!ms) return '';
    const d = new Date(ms);
    const sameDay = d.toDateString() === new Date().toDateString();
    return sameDay ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} Uhr` : d.toLocaleDateString('de-DE');
  };
  switch (st.state) {
    case 'busy': case 'idle': return 'Google Drive · wird abgeglichen …';
    case 'ok': return `Google Drive · gespeichert ${time(st.last)}`;
    case 'offline': return 'Google Drive · offline – wird nachgeholt';
    case 'error': return `Google Drive · ${st.error}`;
    default: return '';
  }
}

function updateSyncUI(st = drive.status) {
  document.querySelectorAll('[data-sync-status]').forEach((el) => {
    el.textContent = syncText(st);
    el.className = `sync-line tone-${st.state === 'ok' ? 'green' : st.state === 'error' ? 'red' : st.state === 'offline' ? 'orange' : 'blue'}`;
    el.hidden = !drive.conn;
  });
}

function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

function dateBadge(iso, tone = '') {
  if (!iso) return '<div class="date-badge"><div class="d">?</div></div>';
  const [y, m, d] = iso.split('-').map(Number);
  return `<div class="date-badge ${tone}"><div class="m">${MONTHS_SHORT[m - 1]}</div><div class="d">${d}</div><div class="y">${y}</div></div>`;
}

const pill = (tone, text) => `<span class="pill tone-${tone}">${h(text)}</span>`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function insPill(inv, ins) {
  const st = inv[ins];
  const l = INS_LABEL[ins];
  if (st.status === 'open') return pill('orange', `${l} offen`);
  if (st.status === 'submitted') {
    const r = refundSum(inv, ins);
    return pill('blue', r ? `${l} ${euro(r)} · wartet` : `${l} eingereicht`);
  }
  if (st.status === 'skip') return pill('gray', `${l} –`);
  const r = refundSum(inv, ins);
  return pill(hasEstimate(inv) && inv.refunds.some((x) => x.ins === ins && x.est) ? 'gray' : 'green', `${l} ${euro(r)}${inv.refunds.some((x) => x.ins === ins && x.est) ? ' ~' : ''}`);
}

// Rückfrage vor dem Weglegen: sagt klar, was mit dem Restbetrag passiert
function closeText(inv, ins) {
  const real = refundSum(inv, ins);
  const lost = Math.max(0, expected(inv, state.settings)[ins] - real);
  return `${INS_LABEL[ins]}: Wirklich bestätigen, dass dafür keine (weitere) Erstattung mehr möglich ist?\n\n`
    + (real ? `Bereits erstattet: ${euro(real)}. Die Rechnung gilt dann als erledigt.` : 'Die Rechnung wird ohne Erstattung abgelegt.')
    + `\nDer nicht erstattete Betrag (ca. ${euro(lost)}) zählt als selbst getragen und erscheint in der Steuerliste.`
    + (hasEstimate(inv) && inv.refunds.some((r) => r.ins === ins && r.est) ? '\nGeschätzte Beträge werden entfernt.' : '');
}

function closeRow(inv, ins) {
  return `<div class="row-actions"><button class="linkish" data-action="close-ins" data-id="${inv.id}" data-ins="${ins}">${INS_LABEL[ins]}: Erstattung nicht mehr möglich – weglegen</button></div>`;
}

function invoiceRow(inv, { pills = null, end = null } = {}) {
  const rest = remaining(inv);
  const st = invoiceStatus(inv);
  return `<button class="row" data-action="invoice" data-id="${inv.id}">
    ${dateBadge(inv.date, `tone-${st.tone}`)}
    <div class="main"><div class="title">${h(inv.provider || 'Ohne Namen')}</div>
      <div class="meta">${inv.number ? `Nr. ${h(inv.number)}` : 'ohne Nummer'}${inv.fileIds.length ? ' · 📎' : ''}</div>
      <div class="pills">${pills ?? INS.map((k) => insPill(inv, k)).join('')}</div></div>
    <div class="end">${end ?? `<b class="amt">${euro(inv.amount)}</b>${rest > 0 && rest < inv.amount ? `<div class="own">Eigen ${euro(rest)}</div>` : ''}`}</div>${chev}</button>`;
}

async function shareOrDownload(file, title) {
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return; } catch (e) { if (e?.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

function pickFile({ accept = 'image/*,application/pdf', multiple = false } = {}) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.multiple = multiple;
    inp.style.display = 'none';
    document.body.append(inp);
    inp.addEventListener('change', () => { resolve([...(inp.files || [])]); inp.remove(); });
    inp.addEventListener('cancel', () => { resolve([]); inp.remove(); });
    inp.click();
  });
}

// ------------------------------------------------------------ Router

const TABS = { start: renderStart, rechnungen: renderInvoices, bescheide: renderNotices, steuer: renderTax, mehr: renderMore };

function currentTab() {
  const t = location.hash.replace('#', '');
  return TABS[t] ? t : 'start';
}

let loadProblem = null;

function renderProblem() {
  const corrupt = loadProblem === 'corrupt';
  view.innerHTML = `<header class="head"><div><h1>Arztrechnungen</h1></div></header>
    <div class="card" style="margin-top:16px"><div class="empty"><div class="big">⚠️</div>
      <h3>${corrupt ? 'Gespeicherte Daten beschädigt' : 'Daten gerade nicht lesbar'}</h3>
      <p>${corrupt
        ? 'Die gespeicherten Daten lassen sich nicht öffnen. Eine Kopie der Rohdaten wurde auf diesem Gerät gesichert. Nichts wurde überschrieben. Du kannst neu beginnen und danach eine Datensicherung wiederherstellen (Mehr) oder dich mit Google Drive verbinden.'
        : 'Safari hat die Daten gerade nicht herausgegeben. Sie sind sehr wahrscheinlich noch da. Schließe die App ganz und öffne sie neu. Bis dahin wird nichts gespeichert.'}</p></div></div>
    <div class="btn-stack"><button class="btn block" id="p-reload">Neu laden</button>
      ${corrupt ? '<button class="btn danger block" id="p-fresh">Leer neu beginnen</button>' : ''}</div>`;
  view.querySelector('#p-reload').addEventListener('click', () => location.reload());
  view.querySelector('#p-fresh')?.addEventListener('click', () => {
    if (!confirm('Leer neu beginnen? Die beschädigten Daten bleiben als Kopie auf dem Gerät.')) return;
    loadProblem = null;
    persist();
    render();
    drive.run();
  });
}

function render() {
  if (loadProblem) return renderProblem();
  today = todayISO();
  const tab = currentTab();
  document.querySelectorAll('.tabbar a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  view.innerHTML = TABS[tab]();
  bindView();
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

function bindView() {
  view.querySelectorAll('[data-action]').forEach((el) => el.addEventListener('click', onAction));
  const q = view.querySelector('#search');
  if (q) {
    q.addEventListener('input', () => { ui.query = q.value; const l = view.querySelector('#inv-list'); if (l) { l.innerHTML = invoiceListHTML(); bindList(l); } });
  }
  view.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { ui.filter = b.dataset.filter; render(); }));
  view.querySelectorAll('[data-year]').forEach((b) => b.addEventListener('click', () => { ui.taxYear = b.dataset.year; render(); }));
  view.querySelectorAll('[data-bre]').forEach((inp) => inp.addEventListener('change', onBreInput));
  view.querySelectorAll('[data-setting]').forEach((inp) => inp.addEventListener('change', onSettingInput));
}

function bindList(root) {
  root.querySelectorAll('[data-action]').forEach((el) => el.addEventListener('click', onAction));
}

function onAction(e) {
  const el = e.currentTarget;
  const { action, id } = el.dataset;
  switch (action) {
    case 'add-invoice': return openInvoiceForm(null, { pick: true });
    case 'add-invoice-manual': return openInvoiceForm(null, { pick: false });
    case 'invoice': return openInvoiceForm(id);
    case 'add-notice': return openNoticeForm(null, { pick: true, ins: id || 'bh' });
    case 'notice': return openNoticeForm(id);
    case 'close-ins': {
      const inv = state.invoices.find((i) => i.id === id);
      const ins = el.dataset.ins;
      if (!inv || !INS.includes(ins) || !confirm(closeText(inv, ins))) return;
      closeInsurer(inv, ins);
      persist();
      render();
      toast('Weggelegt');
      return;
    }
    case 'goto': location.hash = id; return;
    case 'print': return printReport(id);
    case 'csv': return exportCSV(id);
    case 'backup': return exportBackup(true);
    case 'backup-light': return exportBackup(false);
    case 'restore': return restoreFromFile();
    case 'import': return openImport();
    case 'providers': return openProviders();
    case 'reset': return resetAll();
    case 'install-help': return openInstallHelp();
    case 'chat-help': return openChatHelp();
    case 'drive-setup': return openDriveSetup();
    case 'drive-sync': drive.run(); return;
    case 'drive-code': return openDriveCode();
    case 'drive-off': return disconnectDrive();
    default:
  }
}

// ------------------------------------------------------------ Übersicht

function renderStart() {
  const year = today.slice(0, 4);
  const y = yearSummary(state, year);
  const o = openItems(state, today);
  const head = `<header class="head"><div><h1>Arztrechnungen</h1><p class="sub">${deLong(today)}</p>
      <p data-sync-status class="sync-line" ${drive.conn ? '' : 'hidden'}>${h(syncText(drive.status))}</p></div></header>
    <div class="quick">
      <button class="quick-btn" data-action="add-invoice">${ICON.camera}<span>Rechnung<br>hinzufügen</span></button>
      <button class="quick-btn" data-action="add-notice" data-id="bh">${ICON.mail}<span>Bescheid<br>hinzufügen</span></button>
    </div>`;

  if (!state.invoices.length) {
    return `${head}<div class="card" style="margin-top:16px"><div class="empty"><div class="big">🧾</div><h3>Noch keine Rechnungen</h3>
      <p>Fotografiere eine Rechnung oder wähle ein PDF – die App liest Arzt, Datum, Betrag und Rechnungsnummer selbst aus.</p>
      <button class="btn secondary" data-action="import">Alte Excel-Liste übernehmen</button></div></div>`;
  }

  const summary = `<h2 class="section-title">${year} · nach Zahlungsdatum</h2>
    <button class="card summary" data-action="goto" data-id="steuer" style="width:100%;border:0;cursor:pointer;color:inherit">
      <div><b>${euro(y.amount)}</b><span>Rechnungen</span></div>
      <div class="tone-green"><b>${euro(y.bh + y.pkv)}</b><span>erstattet</span></div>
      <div class="tone-orange"><b>${euro(y.remaining)}</b><span>selbst getragen</span></div></button>`;

  // Einreichen: je Rechnung eine Zeile
  const byInv = new Map();
  for (const x of o.toSubmit) {
    if (!byInv.has(x.inv.id)) byInv.set(x.inv.id, { inv: x.inv, parts: [] });
    byInv.get(x.inv.id).parts.push(x);
  }
  const submitRows = [...byInv.values()].map(({ inv, parts }) => invoiceRow(inv, {
    pills: parts.map((p) => {
      if (p.ins !== 'bh' || p.daysLeft === null) return pill('orange', `${INS_LABEL[p.ins]} einreichen`);
      const tone = p.daysLeft < 0 ? 'red' : p.daysLeft < 60 ? 'red' : p.daysLeft < 120 ? 'orange' : 'gray';
      return pill(tone, p.daysLeft < 0 ? `Beihilfe-Frist abgelaufen (${de(p.deadline)})` : `Beihilfe bis ${de(p.deadline)}`);
    }).join('') + (parts.length < 2 ? INS.filter((k) => !parts.some((p) => p.ins === k)).map((k) => insPill(inv, k)).join('') : ''),
  }) + parts.map((p) => closeRow(inv, p.ins)).join(''));

  const waitRows = o.waiting.map((w) => invoiceRow(w.inv, {
    pills: pill(w.late ? 'orange' : 'blue', `${INS_LABEL[w.ins]} seit ${plural(w.days, 'Tag', 'Tagen')}`) + INS.filter((k) => k !== w.ins).map((k) => insPill(w.inv, k)).join(''),
  }) + closeRow(w.inv, w.ins));

  const payRows = o.toPay.map((p) => invoiceRow(p.inv, {
    pills: p.planned ? pill(p.planned <= today ? 'orange' : 'blue', `Überweisung ${p.planned <= today ? 'am' : 'geplant'} ${de(p.planned)}`) : pill('red', 'Noch nicht bezahlt'),
  }));

  const checkRows = o.toCheck.map((c) => invoiceRow(c.inv, { pills: pill('gray', 'Erstattung geschätzt – mit Bescheid vergleichen') }));

  const block = (title, rows, foot) => (rows.length
    ? `<h2 class="section-title">${title} · ${rows.length}</h2><div class="card list">${rows.join('')}</div>${foot ? `<p class="section-foot">${foot}</p>` : ''}` : '');

  const bre = breSummary(state, year);
  const breBanner = bre.held.length ? `<div class="card" style="margin-top:16px"><button class="banner row" data-action="goto" data-id="steuer" style="align-items:flex-start">
      <div class="ico ${bre.configured ? (bre.worth ? 'tone-green' : 'tone-red') : 'tone-blue'}">€</div>
      <div class="main"><div class="t">Beitragsrückerstattung ${year}</div>
      <p>${plural(bre.held.length, 'Rechnung', 'Rechnungen')} zurückgehalten (PKV-Anteil ${euro(bre.pkvShare)}). ${bre.configured
        ? (bre.worth ? `Lohnt sich noch: ${euro(bre.saldo, { sign: true })}.` : `Lohnt sich nicht mehr: ${euro(bre.saldo)} – lieber einreichen.`)
        : 'Beitrag unter „Steuer“ eintragen, dann rechne ich aus, ob es sich lohnt.'}</p></div>${chev}</button></div>` : '';

  const nothing = !submitRows.length && !waitRows.length && !payRows.length && !checkRows.length;
  return `${head}${summary}
    ${nothing ? '<div class="card" style="margin-top:16px"><div class="empty"><div class="big">✅</div><h3>Alles erledigt</h3><p>Keine offenen Rechnungen.</p></div></div>' : ''}
    ${block('Noch einreichen', submitRows, 'Die Beihilfe muss in der Regel innerhalb eines Jahres nach dem Rechnungsdatum beantragt werden (einstellbar unter „Mehr“).')}
    ${block('Wartet auf Erstattung', waitRows)}
    ${block('Noch bezahlen', payRows)}
    ${block('Erstattung prüfen', checkRows, 'Diese Beträge stammen aus der alten Excel-Liste und sind geschätzt (Beihilfe-Satz). Für die Steuer bitte mit den Bescheiden vergleichen – in der Rechnung die Erstattung antippen und anpassen.')}
    ${breBanner}`;
}

// ------------------------------------------------------------ Rechnungen

function filteredInvoices() {
  return state.invoices
    .filter((i) => matchesQuery(i, ui.query))
    .filter((i) => ui.filter === 'all' || (ui.filter === 'done' ? invoiceStatus(i).key === 'done' : invoiceStatus(i).key !== 'done'))
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

function invoiceListHTML() {
  const list = filteredInvoices();
  if (!list.length) return `<div class="card"><div class="empty"><div class="big">🔍</div><h3>Nichts gefunden</h3><p>${state.invoices.length ? 'Andere Suche oder anderer Filter?' : 'Noch keine Rechnungen erfasst.'}</p></div></div>`;
  const groups = new Map();
  for (const i of list) {
    const y = (i.date || '????').slice(0, 4);
    if (!groups.has(y)) groups.set(y, []);
    groups.get(y).push(i);
  }
  return [...groups.entries()].map(([y, arr]) => `<h2 class="section-title">${y} · ${plural(arr.length, 'Rechnung', 'Rechnungen')} · ${euro(arr.reduce((s, i) => s + i.amount, 0))}</h2>
    <div class="card list">${arr.map((i) => invoiceRow(i)).join('')}</div>`).join('');
}

function renderInvoices() {
  const seg = [['all', 'Alle'], ['open', 'Offen'], ['done', 'Erledigt']]
    .map(([k, l]) => `<button data-filter="${k}" aria-pressed="${ui.filter === k}">${l}</button>`).join('');
  return `<header class="head"><div><h1>Rechnungen</h1><p class="sub">${plural(state.invoices.length, 'Rechnung', 'Rechnungen')}</p></div>
      <button class="icon-btn" data-action="add-invoice" aria-label="Rechnung hinzufügen">${ICON.plus}</button></header>
    <div class="search"><input id="search" type="search" placeholder="Suchen: Arzt, Nummer, Betrag …" value="${h(ui.query)}" autocomplete="off"></div>
    <div class="seg" style="margin:4px 0 0">${seg}</div>
    <div id="inv-list">${invoiceListHTML()}</div>`;
}

// ------------------------------------------------------------ Bescheide

function renderNotices() {
  const list = state.notices.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const head = `<header class="head"><div><h1>Bescheide</h1><p class="sub">Beihilfe und PKV getrennt</p></div></header>
    <div class="quick">
      <button class="quick-btn" data-action="add-notice" data-id="bh">${ICON.doc}<span>Beihilfe-<br>Bescheid</span></button>
      <button class="quick-btn" data-action="add-notice" data-id="pkv">${ICON.doc}<span>PKV-<br>Abrechnung</span></button>
    </div>`;
  if (!list.length) {
    return `${head}<div class="card" style="margin-top:16px"><div class="empty"><div class="big">📬</div><h3>Noch keine Bescheide</h3>
      <p>Lade einen Bescheid hoch – die App sucht die passenden Rechnungen heraus und trägt die Erstattungen ein. Teilerstattungen kannst du je Rechnung anpassen.</p></div></div>`;
  }
  const groups = new Map();
  for (const n of list) {
    const y = (n.date || '????').slice(0, 4);
    if (!groups.has(y)) groups.set(y, []);
    groups.get(y).push(n);
  }
  return head + [...groups.entries()].map(([y, arr]) => `<h2 class="section-title">${y}</h2><div class="card list">${arr.map((n) => {
    const refs = noticeRefunds(state, n.id);
    const total = refs.reduce((s, r) => s + r.refund.amount, 0);
    return `<button class="row" data-action="notice" data-id="${n.id}">${dateBadge(n.date, n.ins === 'bh' ? 'tone-blue' : 'tone-green')}
      <div class="main"><div class="title">${n.ins === 'bh' ? 'Beihilfe-Bescheid' : 'PKV-Abrechnung'}</div>
      <div class="meta">${n.number ? h(n.number) : 'ohne Nummer'}${(n.fileIds || []).length ? ' · 📎' : ''}</div>
      <div class="pills">${pill(n.ins === 'bh' ? 'blue' : 'green', plural(refs.length, 'Rechnung', 'Rechnungen'))}</div></div>
      <div class="end"><b class="amt">${euro(total)}</b></div>${chev}</button>`;
  }).join('')}</div>`).join('');
}

// ------------------------------------------------------------ Steuer

function renderTax() {
  const years = yearsOf(state, today);
  if (!ui.taxYear || !years.includes(ui.taxYear)) ui.taxYear = years[0];
  const year = ui.taxYear;
  const y = yearSummary(state, year);
  const chips = years.map((yy) => `<button data-year="${yy}" aria-pressed="${yy === year}">${yy}</button>`).join('');
  const groupCard = (k) => {
    const g = GROUPS[k];
    const arr = y.groups[k];
    if (!arr.length) return '';
    return `<h2 class="section-title">${h(g.title)} · ${euro(y.groupSums[k])}</h2>
      <div class="card list">${arr.map((i) => invoiceRow(i, { end: `<b class="amt">${euro(remaining(i))}</b><div class="own">von ${euro(i.amount)}</div>` })).join('')}</div>
      <p class="section-foot">${h(g.text)}</p>`;
  };
  const bre = breSummary(state, year);
  const cfg = state.settings.bre[year] || {};
  const breCard = `<h2 class="section-title">Beitragsrückerstattung ${year}</h2>
    <div class="card list">
      <div class="field"><label for="bre-m">Monatsbeitrag PKV</label><input id="bre-m" data-bre="monthly" inputmode="decimal" placeholder="0,00" value="${cfg.monthly ? euroInput(cfg.monthly) : ''}"><span class="unit">€</span></div>
      <div class="field"><label for="bre-n">Rückerstattung</label><input id="bre-n" data-bre="months" inputmode="decimal" placeholder="z. B. 2,5" value="${cfg.months ? String(cfg.months).replace('.', ',') : ''}"><span class="unit">Monats&shy;beiträge</span></div>
      <div class="kv"><span>Mögliche Rückerstattung</span><span>${euro(bre.refund)}</span></div>
      <div class="kv"><span>Zurückgehalten (${bre.held.length})</span><span>${euro(bre.heldSum)}</span></div>
      <div class="kv"><span>davon PKV-Anteil (${100 - rateOf(state.settings)} %)</span><span>− ${euro(bre.pkvShare)}</span></div>
      <div class="kv total"><span>Saldo</span><span class="tone-${bre.configured ? (bre.worth ? 'green' : 'red') : 'gray'}" style="color:var(--tone)">${euro(bre.saldo, { sign: true })}</span></div>
      ${bre.configured ? `<div class="prose ${bre.worth ? '' : 'hint-box'}"><p>${bre.worth
        ? 'Die Rückerstattung ist höher als das, was die PKV für die zurückgehaltenen Rechnungen zahlen würde – zurückhalten lohnt sich.'
        : 'Die zurückgehaltenen Rechnungen bringen mehr als die Rückerstattung – lieber bei der PKV einreichen.'}</p></div>` : ''}
      ${bre.submitted.length && bre.held.length ? `<div class="hint-box">Achtung: In ${year} ${bre.submitted.length === 1 ? 'wurde 1 Rechnung' : `wurden ${bre.submitted.length} Rechnungen`} bei der PKV eingereicht. Bei vielen Tarifen gibt es die Rückerstattung nur, wenn im ganzen Jahr nichts eingereicht wurde – bitte im Tarif nachsehen.</div>` : ''}
    </div>
    <p class="section-foot">Rechnungen zurückhalten: in der Rechnung bei „PKV“ auf „Nicht einreichen“ → „Beitragsrückerstattung“.</p>`;

  return `<header class="head"><div><h1>Steuer</h1><p class="sub">Selbst getragene Krankheitskosten</p></div></header>
    <div class="year-chips">${chips}</div>
    <div class="card list" style="margin-top:12px">
      <div class="kv"><span>Rechnungen (${y.count})</span><span>${euro(y.amount)}</span></div>
      <div class="kv"><span>Erstattung Beihilfe</span><span>− ${euro(y.bh)}</span></div>
      <div class="kv"><span>Erstattung PKV</span><span>− ${euro(y.pkv)}</span></div>
      ${y.pending.length ? `<div class="kv"><span>Noch nicht abgeschlossen (${y.pending.length})</span><span>− ${euro(y.amount - y.bh - y.pkv - y.remaining)}</span></div>` : ''}
      <div class="kv total"><span>Selbst getragen</span><span>${euro(y.remaining)}</span></div>
      ${Object.keys(GROUPS).filter((k) => y.groups[k].length).map((k) => `<div class="kv sub"><span>davon ${h(GROUPS[k].title)}</span><span>${euro(y.groupSums[k])}</span></div>`).join('')}
    </div>
    ${y.pending.length ? `<div class="card" style="margin-top:12px"><div class="hint-box">${plural(y.pending.length, 'Rechnung ist', 'Rechnungen sind')} noch nicht abgeschlossen (Erstattung steht aus oder nicht bezahlt) und zählen erst danach mit. Liste ganz unten.</div></div>` : ''}
    ${y.estimated.length ? `<div class="card" style="margin-top:12px"><div class="hint-box">Bei ${plural(y.estimated.length, 'Rechnung', 'Rechnungen')} ist die Erstattung nur geschätzt (aus der Excel-Liste). Bitte mit den Bescheiden vergleichen.</div></div>` : ''}
    <div class="btn-stack">
      <button class="btn block" data-action="print" data-id="${year}">${ICON.print} Liste als PDF / drucken</button>
      <button class="btn secondary block" data-action="csv" data-id="${year}">${ICON.share} Als Tabelle teilen (CSV)</button>
    </div>
    <p class="section-foot">Zuordnung zum Jahr nach dem Zahlungsdatum (so rechnet das Finanzamt); ohne Zahlungsdatum zählt das Rechnungsdatum.</p>
    ${groupCard('normal')}${groupCard('bre')}${groupCard('nopresc')}
    ${y.pending.length ? `<h2 class="section-title">Noch nicht abgeschlossen · ${euro(y.pendingSum)}</h2>
      <div class="card list">${y.pending.map((i) => invoiceRow(i)).join('')}</div>
      <p class="section-foot">Zählen noch nicht zur Summe. Sobald Beihilfe und PKV erledigt sind (und die Rechnung bezahlt ist), rutschen sie nach oben.</p>` : ''}
    ${breCard}`;
}

function onBreInput(e) {
  const year = ui.taxYear;
  const cfg = { ...(state.settings.bre[year] || {}) };
  if (e.target.dataset.bre === 'monthly') {
    const v = parseEuro(e.target.value);
    if (v === null) return toast('Bitte einen Betrag wie 250,00 eingeben');
    cfg.monthly = v;
  } else {
    const v = Number(String(e.target.value).replace(',', '.'));
    if (!Number.isFinite(v) || v < 0) return toast('Bitte eine Zahl wie 2,5 eingeben');
    cfg.months = v;
  }
  state.settings.bre[year] = cfg;
  persist();
  render();
}

function printReport(year) {
  let area = document.getElementById('print-area');
  if (!area) { area = document.createElement('div'); area.id = 'print-area'; document.body.append(area); }
  area.innerHTML = buildReportHTML(state, year, { today });
  document.title = `Krankheitskosten ${year}`;
  const done = () => { document.title = 'Arztrechnungen'; };
  window.addEventListener('afterprint', done, { once: true });
  setTimeout(() => window.print(), 50);
}

function exportCSV(year) {
  const file = new File([buildCSV(state, year)], `Krankheitskosten-${year}.csv`, { type: 'text/csv' });
  shareOrDownload(file, `Krankheitskosten ${year}`);
}

// ------------------------------------------------------------ Mehr

function renderMore() {
  const s = state.settings;
  return `<header class="head"><div><h1>Mehr</h1><p class="sub">Einstellungen &amp; Daten</p></div></header>
    <h2 class="section-title">Erstattung</h2>
    <div class="card list">
      <div class="field"><label for="set-rate">Beihilfe-Satz</label><input id="set-rate" data-setting="bhRate" inputmode="numeric" value="${rateOf(s)}"><span class="unit">%</span></div>
      <div class="kv"><span>PKV-Anteil</span><span>${100 - rateOf(s)} %</span></div>
      <div class="field"><label for="set-dl">Beihilfe-Frist</label><input id="set-dl" data-setting="bhDeadlineMonths" inputmode="numeric" value="${h(s.bhDeadlineMonths)}"><span class="unit">Monate</span></div>
      <div class="field"><label for="set-wait">Erinnern nach</label><input id="set-wait" data-setting="waitDays" inputmode="numeric" value="${h(s.waitDays)}"><span class="unit">Tagen ohne Erstattung</span></div>
      <button class="row" data-action="providers"><div class="main"><div class="title">Ärzte &amp; Leistungserbringer</div><div class="meta">${s.providers.length} Einträge zur Auswahl</div></div>${chev}</button>
    </div>
    <p class="section-foot">Der Beihilfe-Satz steht in deinem Beihilfebescheid (z. B. 50 %, mit zwei Kindern 70 %). Damit schlägt die App erwartete Erstattungen vor.</p>

    <h2 class="section-title">Belege auslesen</h2>
    <div class="card list">
      <button class="row" data-action="chat-help"><div class="main"><div class="title">Schwierigen Beleg von Claude auslesen lassen</div><div class="meta">Foto im Chat schicken, Import-Code einfügen</div></div>${chev}</button>
      <button class="row" data-action="import"><div class="main"><div class="title">Import-Code oder Datei einfügen</div><div class="meta">Auch für die alte Excel-Liste</div></div>${chev}</button>
    </div>

    <h2 class="section-title">Google Drive</h2>
    ${drive.conn ? `<div class="card list">
      <div class="kv"><span>Status</span><span data-sync-status class="sync-line">${h(syncText(drive.status))}</span></div>
      <button class="row" data-action="drive-sync"><div class="main"><div class="title">Jetzt abgleichen</div></div>${chev}</button>
      ${drive.conn.folderUrl ? `<a class="row" href="${h(drive.conn.folderUrl)}" target="_blank" rel="noopener"><div class="main"><div class="title">Ordner in Google Drive öffnen</div><div class="meta">„Arztrechnungen“ mit allen Belegen</div></div>${chev}</a>` : ''}
      <button class="row" data-action="drive-code"><div class="main"><div class="title">Weiteres Gerät verbinden</div><div class="meta">Code für iPad, zweites iPhone …</div></div>${chev}</button>
      <button class="row" data-action="drive-off"><div class="main"><div class="title" style="color:var(--red)">Verbindung trennen</div></div></button>
    </div>
    <p class="section-foot">Jede Änderung wird automatisch in deinem Google Drive gespeichert. Auf jedem verbundenen Gerät erscheint beim Öffnen der neueste Stand.</p>`
    : `<div class="card list">
      <button class="row" data-action="drive-setup"><div class="main"><div class="title">Mit Google Drive verbinden</div><div class="meta">Automatisch speichern, auf mehreren Geräten nutzen</div></div>${chev}</button>
    </div>
    <p class="section-foot">Daten und Belege landen in deinem privaten Google Drive im Ordner „Arztrechnungen“. Einmalig ca. 5 Minuten Einrichtung.</p>`}

    <h2 class="section-title">Daten</h2>
    <div class="card list">
      <button class="row" data-action="backup"><div class="main"><div class="title">Datensicherung mit Belegen</div><div class="meta">Datei in „Dateien“ oder iCloud Drive sichern</div></div>${chev}</button>
      <button class="row" data-action="backup-light"><div class="main"><div class="title">Datensicherung ohne Belege</div><div class="meta">Kleine Datei, nur die Liste</div></div>${chev}</button>
      <button class="row" data-action="restore"><div class="main"><div class="title">Datensicherung wiederherstellen</div><div class="meta">Ersetzt alle aktuellen Daten</div></div>${chev}</button>
      <div class="kv"><span>Gespeichert</span><span id="storage-info">…</span></div>
    </div>
    <p class="section-foot">Alles bleibt auf diesem iPhone – keine Cloud, kein Konto. Mach deshalb ab und zu eine Datensicherung, z. B. nach dem Steuerjahr.</p>

    <h2 class="section-title">App</h2>
    <div class="card list">
      <button class="row" data-action="install-help"><div class="main"><div class="title">Als App auf den Home-Bildschirm</div></div>${chev}</button>
      <button class="row" data-action="reset"><div class="main"><div class="title" style="color:var(--red)">Alle Daten löschen</div></div></button>
    </div>
    <p class="small-print">Arztrechnungen · Texterkennung mit Tesseract und PDF.js direkt auf dem Gerät. Keine Steuerberatung: Die Steuer-Liste ist eine Hilfe zum Ausfüllen.</p>`;
}

function onSettingInput(e) {
  const k = e.target.dataset.setting;
  const v = Number(String(e.target.value).replace(',', '.'));
  const limits = { bhRate: [0, 100], bhDeadlineMonths: [1, 60], waitDays: [1, 365] };
  const [lo, hi] = limits[k];
  if (!Number.isFinite(v) || v < lo || v > hi) { toast(`Bitte eine Zahl zwischen ${lo} und ${hi}`); render(); return; }
  state.settings[k] = v;
  persist();
  render();
  toast('Gespeichert');
}

async function showStorageInfo() {
  const el = document.getElementById('storage-info');
  if (!el) return;
  const est = await storageEstimate();
  const files = state.invoices.reduce((s, i) => s + i.fileIds.length, 0) + state.notices.reduce((s, n) => s + (n.fileIds || []).length, 0);
  el.textContent = `${plural(state.invoices.length, 'Rechnung', 'Rechnungen')}, ${plural(files, 'Beleg', 'Belege')}${est?.usage ? ` · ${(est.usage / 1048576).toFixed(1)} MB` : ''}`;
}

function openProviders() {
  openSheet({
    title: 'Leistungserbringer',
    left: 'Abbrechen',
    right: 'Sichern',
    body: `<p class="section-foot" style="margin-top:16px">Eine Zeile pro Eintrag. Diese Namen werden beim Erfassen vorgeschlagen und bei der Texterkennung wiedererkannt.</p>
      <div class="card" style="margin-top:8px"><div class="field stack"><textarea id="prov" rows="14">${h(state.settings.providers.join('\n'))}</textarea></div></div>`,
    onRight(el, entry) {
      const list = [...new Set(el.querySelector('#prov').value.split('\n').map((s) => s.trim()).filter(Boolean))];
      if (!list.length) return toast('Mindestens ein Eintrag');
      state.settings.providers = list;
      persist();
      closeSheet(entry);
      render();
    },
  });
}

// ------------------------------------------------------------ Sheets

const sheetsRoot = document.getElementById('sheets');
const stack = [];

function openSheet({ title, left = 'Schließen', right = null, body, onRight, onMount, onClose }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  const el = document.createElement('section');
  el.className = 'sheet';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', title);
  el.innerHTML = `<div class="sheet-bar"><div class="l"><button data-sheet="close">${h(left)}</button></div><h2>${h(title)}</h2>
    <div class="r">${right ? `<button class="strong" data-sheet="right">${h(right)}</button>` : ''}</div></div><div class="sheet-body">${body}</div>`;
  sheetsRoot.append(backdrop, el);
  document.body.classList.add('locked');
  const entry = { el, backdrop, onClose };
  stack.push(entry);
  requestAnimationFrame(() => { backdrop.classList.add('open'); el.classList.add('open'); });
  backdrop.addEventListener('click', () => closeSheet(entry));
  el.querySelector('[data-sheet="close"]').addEventListener('click', () => closeSheet(entry));
  if (right) el.querySelector('[data-sheet="right"]').addEventListener('click', () => onRight?.(el, entry));
  let y0 = null;
  const bar = el.querySelector('.sheet-bar');
  bar.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
  bar.addEventListener('touchmove', (e) => { if (y0 !== null) { const dy = Math.max(0, e.touches[0].clientY - y0); el.style.transform = `translateY(${dy}px)`; } }, { passive: true });
  bar.addEventListener('touchend', (e) => {
    const dy = (e.changedTouches[0].clientY - (y0 ?? 0));
    el.style.transform = '';
    y0 = null;
    if (dy > 90) closeSheet(entry);
  });
  bindDateInputs(el);
  onMount?.(el, entry);
  return entry;
}

function closeSheet(entry = stack[stack.length - 1]) {
  if (!entry) return;
  const i = stack.indexOf(entry);
  if (i >= 0) stack.splice(i, 1);
  entry.el.classList.remove('open');
  entry.backdrop.classList.remove('open');
  setTimeout(() => { entry.el.remove(); entry.backdrop.remove(); }, 320);
  if (!stack.length) document.body.classList.remove('locked');
  entry.onClose?.();
}

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// ------------------------------------------------------------ Datumseingabe (wie im Impfbuch)

function dateInput(id, iso, max) {
  return `<span class="date-wrap"><input id="${id}" class="date-text" data-date value="${iso ? de(iso) : ''}" inputmode="decimal"
      placeholder="TT.MM.JJJJ" autocomplete="off" autocorrect="off" spellcheck="false" maxlength="10" enterkeyhint="done">
    <span class="date-cal" title="Kalender">${ICON.cal}<input type="date" tabindex="-1" aria-label="Im Kalender wählen" value="${h(iso || '')}" ${max ? `max="${max}"` : ''}></span></span>`;
}

function bindDateInputs(root) {
  root.querySelectorAll('input[data-date]').forEach((inp) => {
    if (inp.dataset.bound) return;
    inp.dataset.bound = '1';
    const nat = inp.parentElement.querySelector('input[type="date"]');
    inp.addEventListener('focus', () => { if (inp.value) inp.setSelectionRange(0, inp.value.length); });
    inp.addEventListener('mouseup', (e) => { if (inp.value && inp.selectionStart === inp.selectionEnd && inp.dataset.fresh !== '0') { e.preventDefault(); inp.setSelectionRange(0, inp.value.length); } inp.dataset.fresh = '0'; });
    inp.addEventListener('blur', () => { inp.dataset.fresh = '1'; });
    inp.addEventListener('input', (e) => {
      const deleting = (e.inputType || '').startsWith('delete');
      const v = formatDateTyping(inp.value, deleting);
      if (v !== inp.value) inp.value = v;
      inp.classList.remove('invalid');
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
    inp.addEventListener('blur', () => {
      if (!inp.value.trim()) return;
      const iso = parseDateInput(inp.value, today);
      if (iso) { inp.value = de(iso); if (nat) nat.value = iso; }
      inp.classList.toggle('invalid', !iso);
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
    nat?.addEventListener('change', () => { if (nat.value) { inp.value = de(nat.value); inp.classList.remove('invalid'); inp.dispatchEvent(new Event('change', { bubbles: true })); } });
  });
}

// '' = leer, null = ungültig, sonst ISO-Datum
function readDate(root, id) {
  const el = root.querySelector(`#${id}`);
  if (!el) return undefined;
  const raw = el.value.trim();
  if (!raw) return '';
  return parseDateInput(raw, today);
}

// ------------------------------------------------------------ Belege (Dateien)

// Datei-Kacheln. files: [{ id, type, name, url? }]
function filesHTML(files, { add = true, label = 'Beleg hinzufügen' } = {}) {
  const tiles = files.map((f) => `<button class="file-tile" data-file="${f.id}" aria-label="Beleg ansehen">
      ${f.type.startsWith('image/') && f.url ? `<img src="${f.url}" alt="">` : `<span class="pdf">PDF</span>`}</button>`).join('');
  return `<div class="files">${tiles}${add ? `<button class="file-add" data-file-add>${ICON.camera}<span>${h(label)}</span></button>` : ''}</div>`;
}

async function loadFileMeta(ids) {
  const out = [];
  for (const id of ids) {
    const f = await getFileAny(id);
    if (f) out.push({ id, type: f.type, name: f.name, blob: f.blob, url: f.type.startsWith('image/') ? URL.createObjectURL(f.blob) : '' });
  }
  return out;
}

function openFileViewer(file, { onRemove } = {}) {
  const isPdf = file.type === 'application/pdf';
  const entry = openSheet({
    title: 'Beleg',
    left: 'Fertig',
    body: `<div class="viewer" id="viewer">${isPdf ? '<p class="section-foot">PDF wird geladen …</p>' : `<img src="${file.url || URL.createObjectURL(file.blob)}" alt="Beleg">`}</div>
      <div class="btn-stack">
        <button class="btn secondary block" id="fv-share">${ICON.share} Teilen (z. B. an Beihilfe-App)</button>
        ${onRemove ? '<button class="btn danger block" id="fv-remove">Beleg entfernen</button>' : ''}
      </div>`,
    onMount(el) {
      el.querySelector('#fv-share').addEventListener('click', () => {
        const ext = isPdf ? 'pdf' : 'jpg';
        shareOrDownload(new File([file.blob], file.name || `Beleg.${ext}`, { type: file.type }), 'Beleg');
      });
      el.querySelector('#fv-remove')?.addEventListener('click', () => {
        if (!confirm('Diesen Beleg entfernen?')) return;
        onRemove();
        closeSheet(entry);
      });
      if (isPdf) {
        import('./ocr.js').then(async ({ openPdf, renderPdfPage }) => {
          const pdf = await openPdf(file.blob);
          const box = el.querySelector('#viewer');
          box.innerHTML = '';
          for (let n = 1; n <= Math.min(pdf.numPages, 10); n++) {
            const c = await renderPdfPage(pdf, n, 1.6);
            box.append(c);
          }
        }).catch(() => { el.querySelector('#viewer').innerHTML = '<p class="section-foot">PDF konnte nicht angezeigt werden – über „Teilen“ öffnen.</p>'; });
      }
    },
  });
}

// Liest einen Beleg aus. Liefert { blob, name, type, text, method } – blob ist ggf. verkleinert.
async function readDocument(file, onProgress) {
  const ocr = await import('./ocr.js');
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  if (isPdf) {
    const res = await ocr.extractText(file, { onProgress });
    return { blob: file, name: file.name || 'Beleg.pdf', type: 'application/pdf', ...res };
  }
  onProgress?.('Foto wird vorbereitet …');
  const { blob, canvas } = await ocr.prepareImage(file);
  const res = await ocr.extractText(blob, { onProgress, canvas });
  return { blob, name: (file.name || 'Beleg').replace(/\.\w+$/, '') + '.jpg', type: 'image/jpeg', ...res };
}

// ------------------------------------------------------------ Rechnung erfassen / bearbeiten

function openInvoiceForm(id, { pick = false, preset = null } = {}) {
  const existing = id ? state.invoices.find((i) => i.id === id) : null;
  if (id && !existing) return;
  const draft = existing ? normalizeInvoice(JSON.parse(JSON.stringify(existing))) : normalizeInvoice({ ...emptyInvoice(), id: uid(), ...(preset || {}) });
  const files = []; // { id, type, name, blob, url, isNew }
  const removed = [];
  const addRefund = { bh: false, pkv: false };
  let ocrState = null; // { busy, msg, tone, found, warn, kind }
  let saved = false;
  let entry;

  const providers = knownProviders(state);
  const freq = new Map();
  for (const i of state.invoices) freq.set(i.provider, (freq.get(i.provider) || 0) + 1);
  const topProviders = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p).filter(Boolean).slice(0, 6);

  const ocrBox = () => {
    if (!ocrState) return '';
    const { busy, msg, tone = 'blue', found, warn, kind } = ocrState;
    return `<div class="card ocr-box tone-${tone}" style="margin-top:12px"><div class="banner">
      <div class="ico">${busy ? '<span class="spinner"></span>' : tone === 'green' ? ICON.check : ICON.warn}</div>
      <div class="main"><div class="t">${h(msg)}</div>
      ${found ? `<p>${found.map(([l, ok]) => `${ok ? '✓' : '✗'} ${h(l)}`).join(' · ')}</p>` : ''}
      ${warn ? `<p>${h(warn)}</p>` : ''}
      ${kind ? `<div class="actions"><button class="btn small" data-switch-notice="${kind}">Als ${kind === 'bh' ? 'Beihilfe-Bescheid' : 'PKV-Abrechnung'} erfassen</button></div>` : ''}
      </div></div></div>`;
  };

  const insBlock = (ins) => {
    const st = draft[ins];
    const exp = expected(draft, state.settings)[ins];
    const got = refundSum(draft, ins);
    const seg = Object.entries(STATUS_LABEL).map(([k, l]) => `<button data-status="${ins}:${k}" aria-pressed="${st.status === k}">${k === 'skip' ? 'Nicht' : l}</button>`).join('');
    const reasons = Object.entries(SKIP_REASONS).filter(([k]) => ins === 'pkv' || k !== 'bre')
      .map(([k, l]) => `<option value="${k}" ${st.reason === k ? 'selected' : ''}>${l}</option>`).join('');
    const refunds = draft.refunds.filter((r) => r.ins === ins);
    const notice = (nid) => state.notices.find((n) => n.id === nid);
    return `<h2 class="section-title">${INS_LABEL[ins] === 'PKV' ? 'PKV (Krankenversicherung)' : 'Beihilfe'}</h2>
      <div class="card list">
        <div class="seg">${seg}</div>
        ${st.status === 'submitted' || st.status === 'done' ? `<div class="field"><label for="${ins}-sub">Eingereicht am</label>${dateInput(`${ins}-sub`, st.submitted, today)}</div>` : ''}
        ${st.status === 'skip' ? `<div class="field"><label for="${ins}-reason">Grund</label><select id="${ins}-reason">${reasons}</select></div>` : ''}
        ${refunds.map((r) => `<div class="refund-row">
            <div class="main"><b>${euro(r.amount)}</b> ${r.est ? pill('gray', 'geschätzt') : ''}
              <div class="meta">${r.date ? `am ${de(r.date)}` : 'ohne Datum'}${r.noticeId && notice(r.noticeId) ? ` · Bescheid ${h(notice(r.noticeId).number || de(notice(r.noticeId).date))}` : ''}</div></div>
            <button class="linkish" data-edit-refund="${r.id}">Ändern</button>
            <button class="x" data-del-refund="${r.id}" aria-label="Erstattung entfernen">×</button></div>`).join('')}
        ${st.status !== 'skip' ? (addRefund[ins] ? `<div class="refund-add">
            <div class="field"><label for="${ins}-ra">Erstattung</label><input id="${ins}-ra" inputmode="decimal" placeholder="0,00" value="${euroInput(addRefund[ins].amount)}"><span class="unit">€</span></div>
            <div class="field"><label for="${ins}-rd">Erhalten am</label>${dateInput(`${ins}-rd`, addRefund[ins].date || today, today)}</div>
            <div class="toggle-row"><div class="main">Abgeschlossen<div class="meta">Aus: es kommt noch eine weitere Teilerstattung</div></div>
              <label class="switch"><input type="checkbox" id="${ins}-rdone" ${addRefund[ins].done !== false ? 'checked' : ''}><span></span></label></div>
            <div class="btn-row"><button class="btn small secondary" data-refund-cancel="${ins}">Abbrechen</button><button class="btn small" data-refund-ok="${ins}">${addRefund[ins].id ? 'Übernehmen' : 'Hinzufügen'}</button></div>
          </div>` : `<button class="row add-row" data-refund-add="${ins}"><span class="plus">${ICON.plus}</span><div class="main">Erstattung eintragen</div></button>`) : ''}
        ${st.status === 'open' || st.status === 'submitted' ? `<button class="row add-row" data-close-ins="${ins}"><span class="plus">✓</span><div class="main">Erstattung nicht mehr möglich – weglegen</div></button>` : ''}
        ${st.status !== 'skip' && draft.amount ? `<div class="kv small"><span>Erwartet (${ins === 'bh' ? rateOf(state.settings) : 100 - rateOf(state.settings)} %)</span><span>${euro(exp)}${got && got < exp ? ` · fehlt ${euro(exp - got)}` : ''}</span></div>` : ''}
      </div>`;
  };

  const resultCard = () => {
    const bh = refundSum(draft, 'bh'), pkv = refundSum(draft, 'pkv');
    return `<div class="card list result">
      <div class="kv"><span>Rechnungsbetrag</span><span>${euro(draft.amount)}</span></div>
      <div class="kv"><span>Erstattung Beihilfe</span><span>− ${euro(bh)}</span></div>
      <div class="kv"><span>Erstattung PKV</span><span>− ${euro(pkv)}</span></div>
      <div class="kv total"><span>Selbst getragen</span><span>${euro(remaining(draft))}</span></div></div>`;
  };

  const bodyHTML = () => `
    ${ocrBox()}
    <h2 class="section-title">Beleg</h2>
    <div class="card">${filesHTML(files)}</div>
    <h2 class="section-title">Rechnung</h2>
    <div class="card list">
      <div class="field"><label for="f-prov">Arzt / Praxis</label><input id="f-prov" list="prov-list" value="${h(draft.provider)}" placeholder="z. B. Hausarzt" autocomplete="off"></div>
      ${topProviders.length ? `<div class="chips quick-chips">${topProviders.map((p) => `<button class="chip" data-prov="${h(p)}">${h(p)}</button>`).join('')}</div>` : ''}
      <div class="field"><label for="f-num">Rechnungs-Nr.</label><input id="f-num" value="${h(draft.number)}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></div>
      <div class="field"><label for="f-date">Rechnungsdatum</label>${dateInput('f-date', draft.date, today)}</div>
      <div class="field"><label for="f-amount">Betrag</label><input id="f-amount" inputmode="decimal" placeholder="0,00" value="${draft.amount ? euroInput(draft.amount) : ''}"><span class="unit">€</span></div>
    </div>
    <datalist id="prov-list">${providers.map((p) => `<option value="${h(p)}">`).join('')}</datalist>
    ${insBlock('bh')}
    ${insBlock('pkv')}
    <h2 class="section-title">Bezahlung</h2>
    <div class="card list">
      <div class="toggle-row"><div class="main">Bezahlt<div class="meta">Aus = steht unter „Noch bezahlen“</div></div><label class="switch"><input type="checkbox" id="f-paid" ${draft.paid ? 'checked' : ''}><span></span></label></div>
      <div class="field"><label for="f-paiddate">${draft.paid ? 'Bezahlt am' : 'Überweisung geplant'}</label>${dateInput('f-paiddate', draft.paidDate)}</div>
    </div>
    <p class="section-foot">Das Zahlungsdatum bestimmt das Steuerjahr. Leer = Rechnungsdatum.</p>
    <h2 class="section-title">Ergebnis</h2>
    ${resultCard()}
    <h2 class="section-title">Notiz</h2>
    <div class="card"><div class="field stack"><textarea id="f-note" rows="2" placeholder="z. B. Impfung 2/3, Kürzung wegen …">${h(draft.note)}</textarea></div></div>
    ${existing ? '<div class="btn-stack"><button class="btn danger block" id="f-delete">Rechnung löschen</button></div>' : ''}`;

  // Formularwerte in den Entwurf übernehmen
  function sync(el) {
    const q = (s) => el.querySelector(s);
    draft.provider = q('#f-prov').value.trim();
    draft.number = q('#f-num').value.trim();
    const d = readDate(el, 'f-date');
    if (d !== null && d !== undefined) draft.date = d;
    const a = parseEuro(q('#f-amount').value);
    if (a !== null) draft.amount = Math.max(0, a);
    draft.paid = q('#f-paid').checked;
    const pd = readDate(el, 'f-paiddate');
    if (pd !== null && pd !== undefined) draft.paidDate = pd;
    draft.note = q('#f-note').value.trim();
    for (const ins of INS) {
      const sd = readDate(el, `${ins}-sub`);
      if (sd !== null && sd !== undefined) draft[ins].submitted = sd;
      const r = q(`#${ins}-reason`);
      if (r) draft[ins].reason = r.value;
      if (addRefund[ins]) {
        const ra = parseEuro(q(`#${ins}-ra`)?.value);
        if (ra !== null) addRefund[ins].amount = ra;
        const rd = readDate(el, `${ins}-rd`);
        if (rd) addRefund[ins].date = rd;
        addRefund[ins].done = q(`#${ins}-rdone`)?.checked;
      }
    }
  }

  function rerender(el) {
    const body = el.querySelector('.sheet-body');
    const top = body.scrollTop;
    body.innerHTML = bodyHTML();
    body.scrollTop = top;
    bindForm(el);
  }

  function updateResult(el) {
    sync(el);
    const r = el.querySelector('.result');
    if (r) r.outerHTML = resultCard();
  }

  function bindForm(el) {
    bindDateInputs(el);
    const q = (s) => el.querySelector(s);
    q('#f-amount').addEventListener('change', () => { sync(el); rerender(el); });
    q('#f-amount').addEventListener('input', () => updateResult(el));
    q('#f-paid').addEventListener('change', () => {
      sync(el);
      if (draft.paid && !draft.paidDate) draft.paidDate = '';
      rerender(el);
    });
    el.querySelectorAll('[data-prov]').forEach((b) => b.addEventListener('click', () => { q('#f-prov').value = b.dataset.prov; }));
    el.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => {
      sync(el);
      const [ins, st] = b.dataset.status.split(':');
      draft[ins].status = st;
      if ((st === 'submitted' || st === 'done') && !draft[ins].submitted) draft[ins].submitted = today;
      if (st === 'skip' && !draft[ins].reason) draft[ins].reason = ins === 'pkv' ? 'bre' : 'nopresc';
      if (st === 'skip' && draft.refunds.some((r) => r.ins === ins)) toast('Hinweis: Es sind schon Erstattungen eingetragen.');
      rerender(el);
    }));
    el.querySelectorAll('[data-close-ins]').forEach((b) => b.addEventListener('click', () => {
      sync(el);
      const ins = b.dataset.closeIns;
      if (!confirm(closeText(draft, ins))) return;
      closeInsurer(draft, ins);
      rerender(el);
      toast('Weggelegt – unten auf „Sichern“ tippen');
    }));
    el.querySelectorAll('[data-refund-add]').forEach((b) => b.addEventListener('click', () => {
      sync(el);
      const ins = b.dataset.refundAdd;
      if (!draft.amount) { toast('Bitte zuerst den Rechnungsbetrag eintragen'); return; }
      const open = Math.max(0, expected(draft, state.settings)[ins] - refundSum(draft, ins));
      addRefund[ins] = { amount: open, date: today, done: true };
      rerender(el);
      el.querySelector(`#${ins}-ra`)?.focus();
    }));
    el.querySelectorAll('[data-edit-refund]').forEach((b) => b.addEventListener('click', () => {
      sync(el);
      const r = draft.refunds.find((x) => x.id === b.dataset.editRefund);
      if (!r) return;
      addRefund[r.ins] = { id: r.id, amount: r.amount, date: r.date, done: draft[r.ins].status === 'done' };
      rerender(el);
    }));
    el.querySelectorAll('[data-refund-cancel]').forEach((b) => b.addEventListener('click', () => { sync(el); addRefund[b.dataset.refundCancel] = false; rerender(el); }));
    el.querySelectorAll('[data-refund-ok]').forEach((b) => b.addEventListener('click', () => {
      sync(el);
      const ins = b.dataset.refundOk;
      const a = addRefund[ins];
      const raw = el.querySelector(`#${ins}-ra`).value;
      const amount = parseEuro(raw);
      if (amount === null || amount < 0) { toast('Bitte einen Betrag wie 12,82 eingeben'); return; }
      const date = readDate(el, `${ins}-rd`);
      if (date === null) { toast('Datum prüfen'); return; }
      if (a.id) {
        const r = draft.refunds.find((x) => x.id === a.id);
        Object.assign(r, { amount, date: date || '', est: false });
      } else {
        draft.refunds.push({ id: uid(), ins, amount, date: date || '', noticeId: '', est: false });
      }
      draft[ins].status = a.done ? 'done' : 'submitted';
      if (!draft[ins].submitted) draft[ins].submitted = date || today;
      addRefund[ins] = false;
      rerender(el);
    }));
    el.querySelectorAll('[data-del-refund]').forEach((b) => b.addEventListener('click', () => {
      sync(el);
      const r = draft.refunds.find((x) => x.id === b.dataset.delRefund);
      if (!r) return;
      if (r.noticeId && !confirm('Diese Erstattung gehört zu einem Bescheid. Trotzdem entfernen?')) return;
      draft.refunds = draft.refunds.filter((x) => x !== r);
      if (draft[r.ins].status === 'done' && !draft.refunds.some((x) => x.ins === r.ins)) draft[r.ins].status = 'submitted';
      rerender(el);
    }));
    q('[data-file-add]')?.addEventListener('click', async () => {
      sync(el);
      const picked = await pickFile();
      if (picked[0]) handleFile(el, picked[0]);
    });
    el.querySelectorAll('[data-file]').forEach((b) => b.addEventListener('click', () => {
      const f = files.find((x) => x.id === b.dataset.file);
      if (!f) return;
      openFileViewer(f, {
        onRemove: () => {
          sync(el);
          files.splice(files.indexOf(f), 1);
          if (!f.isNew) removed.push(f.id);
          rerender(el);
        },
      });
    }));
    el.querySelectorAll('[data-switch-notice]').forEach((b) => b.addEventListener('click', () => {
      const f = files.find((x) => x.isNew);
      const kind = b.dataset.switchNotice;
      closeSheet(entry);
      openNoticeForm(null, { ins: kind, file: f, text: ocrState?.text });
    }));
    q('#f-delete')?.addEventListener('click', () => {
      if (!confirm('Diese Rechnung mit allen Erstattungen und Belegen löschen?')) return;
      state.invoices = state.invoices.filter((i) => i.id !== draft.id);
      for (const fid of existing.fileIds) deleteFile(fid).catch(() => {});
      saved = true;
      persist();
      closeSheet(entry);
      render();
      toast('Rechnung gelöscht');
    });
  }

  async function handleFile(el, file) {
    const fid = uid();
    ocrState = { busy: true, msg: 'Beleg wird gelesen …' };
    rerender(el);
    const setMsg = (m) => {
      if (!ocrState?.busy) return;
      ocrState.msg = m;
      const t = el.querySelector('.ocr-box .t');
      if (t) t.textContent = m;
    };
    try {
      const doc = await readDocument(file, setMsg);
      const fileRec = { id: fid, type: doc.type, name: doc.name, blob: doc.blob, url: doc.type.startsWith('image/') ? URL.createObjectURL(doc.blob) : '', isNew: true };
      files.push(fileRec);
      sync(el);
      const r = extractInvoice(doc.text, { today, providers: knownProviders(state), invoices: state.invoices });
      if (!draft.provider && r.provider) draft.provider = r.provider;
      if (!draft.number && r.number) draft.number = r.number;
      if (!draft.date && r.date) draft.date = r.date;
      if (!draft.amount && r.amount) draft.amount = r.amount;
      const found = [['Arzt', !!r.provider], ['Datum', !!r.date], ['Betrag', !!r.amount], ['Nummer', !!r.number]];
      const n = found.filter(([, ok]) => ok).length;
      let warn = '';
      const dup = state.invoices.find((i) => i.id !== draft.id && draft.date && draft.amount && isDuplicate(i, draft));
      if (dup) warn = `Achtung: Diese Rechnung gibt es vermutlich schon (${dup.provider}, ${de(dup.date)}, ${euro(dup.amount)}).`;
      else if (r.textLength < 30) warn = 'Kaum Text erkannt. Tipp: Foto gerade und hell aufnehmen – oder den Beleg an Claude im Chat schicken (Mehr → Belege auslesen).';
      ocrState = {
        busy: false,
        tone: n >= 3 && !dup ? 'green' : 'orange',
        msg: n ? `${n} von 4 Angaben erkannt – bitte kurz prüfen` : 'Leider nichts erkannt – bitte von Hand eintragen',
        found,
        warn,
        kind: r.kind !== 'invoice' ? r.kind : '',
        text: doc.text,
      };
      if (r.kind !== 'invoice') ocrState.warn = `Das sieht nach ${r.kind === 'bh' ? 'einem Beihilfe-Bescheid' : 'einer PKV-Abrechnung'} aus, nicht nach einer Rechnung.`;
    } catch (err) {
      console.error(err);
      ocrState = { busy: false, tone: 'orange', msg: 'Texterkennung hat nicht geklappt', warn: 'Bitte die Angaben von Hand eintragen. Beim ersten Mal braucht die Texterkennung Internet zum Laden.' };
      if (!files.some((f) => f.id === fid)) {
        files.push({ id: fid, type: file.type || 'application/octet-stream', name: file.name, blob: file, url: (file.type || '').startsWith('image/') ? URL.createObjectURL(file) : '', isNew: true });
      }
    }
    rerender(el);
  }

  entry = openSheet({
    title: existing ? 'Rechnung' : 'Neue Rechnung',
    left: 'Abbrechen',
    right: 'Sichern',
    body: bodyHTML(),
    onMount(el) {
      bindForm(el);
      if (existing?.fileIds.length) {
        loadFileMeta(existing.fileIds).then((list) => { files.push(...list); sync(el); rerender(el); });
      }
      if (pick) {
        pickFile().then((picked) => { if (picked[0]) handleFile(el, picked[0]); });
      }
    },
    async onRight(el, ent) {
      sync(el);
      if (readDate(el, 'f-date') === null) return toast('Rechnungsdatum prüfen');
      if (!draft.date) return toast('Bitte das Rechnungsdatum eintragen');
      if (parseEuro(el.querySelector('#f-amount').value) === null) return toast('Betrag prüfen (z. B. 37,53)');
      if (!draft.amount) return toast('Bitte den Betrag eintragen');
      if (!draft.provider) return toast('Bitte Arzt / Praxis eintragen');
      if (INS.some((k) => addRefund[k])) return toast('Bitte die Erstattung erst hinzufügen oder abbrechen');
      try {
        for (const f of files.filter((x) => x.isNew)) await putFile(f.id, f.blob, f.name);
      } catch {
        return toast('Beleg konnte nicht gespeichert werden – Speicher voll?');
      }
      for (const fid of removed) deleteFile(fid).catch(() => {});
      draft.fileIds = files.map((f) => f.id);
      if (!draft.createdAt) draft.createdAt = today;
      const idx = state.invoices.findIndex((i) => i.id === draft.id);
      if (idx >= 0) state.invoices[idx] = draft; else state.invoices.push(draft);
      if (draft.provider && !state.settings.providers.includes(draft.provider)) state.settings.providers.push(draft.provider);
      saved = true;
      persist();
      closeSheet(ent);
      render();
      toast(existing ? 'Gespeichert' : 'Rechnung gespeichert');
    },
    onClose() {
      for (const f of files) if (f.url) URL.revokeObjectURL(f.url);
      void saved;
    },
  });
}

// ------------------------------------------------------------ Bescheid erfassen / bearbeiten

function openNoticeForm(id, { pick = false, ins = 'bh', file = null, text = '' } = {}) {
  const existing = id ? state.notices.find((n) => n.id === id) : null;
  if (id && !existing) return;
  const notice = existing ? JSON.parse(JSON.stringify(existing)) : { id: uid(), ins, date: '', number: '', fileIds: [], note: '' };
  const files = [];
  const removed = [];
  let ocrText = text || '';
  let total = 0;
  let ocrState = null;
  let showAll = false;
  let showDone = false;
  let entry;
  // Zuordnung: invoiceId → { on, amount, done, found, via }
  let alloc = new Map();
  if (existing) {
    for (const { inv, refund } of noticeRefunds(state, existing.id)) {
      alloc.set(inv.id, { on: true, amount: refund.amount, done: inv[existing.ins].status === 'done', found: false, via: '' });
    }
  }

  function rematch() {
    const cands = noticeCandidates(state, notice.ins, notice.id, { includeDone: showDone });
    if (!ocrText) return;
    const m = matchNotice(ocrText, cands, (inv) => Math.max(0, expected(inv, state.settings)[notice.ins] - refundSum({ ...inv, refunds: inv.refunds.filter((r) => r.noticeId !== notice.id) }, notice.ins)));
    for (const x of m) {
      const cur = alloc.get(x.invoiceId);
      if (cur?.on && !x.found) continue;
      if (x.found) alloc.set(x.invoiceId, { on: true, amount: x.suggested, done: true, found: true, via: x.via });
    }
  }

  const ocrBox = () => {
    if (!ocrState) return '';
    const { busy, msg, tone = 'blue', warn } = ocrState;
    return `<div class="card ocr-box tone-${tone}" style="margin-top:12px"><div class="banner">
      <div class="ico">${busy ? '<span class="spinner"></span>' : tone === 'green' ? ICON.check : ICON.warn}</div>
      <div class="main"><div class="t">${h(msg)}</div>${warn ? `<p>${h(warn)}</p>` : ''}</div></div></div>`;
  };

  const candRow = (inv) => {
    const a = alloc.get(inv.id) || { on: false };
    const exp = Math.max(0, expected(inv, state.settings)[notice.ins]);
    return `<div class="cand ${a.on ? 'on' : ''}">
      <label class="toggle-row" style="align-items:flex-start">
        <span class="switch" style="margin-top:2px"><input type="checkbox" data-cand="${inv.id}" ${a.on ? 'checked' : ''}><span></span></span>
        <div class="main"><div style="font-weight:600">${h(inv.provider || 'Ohne Namen')} · ${euro(inv.amount)}</div>
          <div class="meta">${de(inv.date)}${inv.number ? ` · Nr. ${h(inv.number)}` : ''} · ${STATUS_LABEL[inv[notice.ins].status]}</div>
          ${a.found ? `<div style="margin-top:4px">${pill('green', a.via === 'Bescheid' ? 'im Bescheid gefunden' : 'im Bescheid erwähnt')}</div>` : ''}</div></label>
      ${a.on ? `<div class="cand-edit">
        <div class="field"><label for="ca-${inv.id}">Erstattung</label><input id="ca-${inv.id}" data-camount="${inv.id}" inputmode="decimal" value="${euroInput(a.amount)}"><span class="unit">€</span></div>
        <div class="kv small"><span>Erwartet (${notice.ins === 'bh' ? rateOf(state.settings) : 100 - rateOf(state.settings)} %)</span><span>${euro(exp)}${a.amount < exp ? ` · ${pill('orange', `Teilerstattung −${euro(exp - a.amount)}`)}` : ''}</span></div>
        <div class="toggle-row"><div class="main">Abgeschlossen<div class="meta">Aus: es kommt noch etwas nach</div></div>
          <label class="switch"><input type="checkbox" data-cdone="${inv.id}" ${a.done !== false ? 'checked' : ''}><span></span></label></div>
      </div>` : ''}</div>`;
  };

  const bodyHTML = () => {
    const cands = noticeCandidates(state, notice.ins, notice.id, { includeDone: showDone });
    const on = cands.filter((i) => alloc.get(i.id)?.on);
    const off = cands.filter((i) => !alloc.get(i.id)?.on);
    const limit = showAll ? off.length : Math.min(off.length, on.length ? 6 : 12);
    const sum = on.reduce((s, i) => s + (alloc.get(i.id).amount || 0), 0);
    return `${ocrBox()}
      <h2 class="section-title">Bescheid</h2>
      <div class="card">${filesHTML(files, { label: 'Bescheid hinzufügen' })}</div>
      <div class="card list" style="margin-top:12px">
        <div class="seg"><button data-ins="bh" aria-pressed="${notice.ins === 'bh'}">Beihilfe</button><button data-ins="pkv" aria-pressed="${notice.ins === 'pkv'}">PKV</button></div>
        <div class="field"><label for="n-date">Datum</label>${dateInput('n-date', notice.date, today)}</div>
        <div class="field"><label for="n-num">Nummer</label><input id="n-num" value="${h(notice.number)}" placeholder="Bescheid-/Abrechnungs-Nr." autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></div>
      </div>
      <h2 class="section-title">Erstattete Rechnungen · ${on.length}</h2>
      ${cands.length ? `<div class="card list">${on.map(candRow).join('')}${off.slice(0, limit).map(candRow).join('')}
        ${off.length > limit ? `<button class="row add-row" id="n-more"><div class="main">Weitere ${off.length - limit} Rechnungen anzeigen</div></button>` : ''}</div>`
        : `<div class="card"><div class="empty"><p>Keine offenen Rechnungen für ${notice.ins === 'bh' ? 'die Beihilfe' : 'die PKV'}. Erfasse zuerst die Rechnungen.</p></div></div>`}
      <label class="toggle-row" style="margin-top:8px"><div class="main">Auch erledigte Rechnungen zeigen<div class="meta">Für einen Nachbescheid, z. B. Nachzahlung nach Widerspruch</div></div>
        <span class="switch"><input type="checkbox" id="n-showdone" ${showDone ? 'checked' : ''}><span></span></span></label>
      <div class="card list" style="margin-top:12px">
        <div class="kv total"><span>Summe Erstattung</span><span>${euro(sum)}</span></div>
        ${total ? `<div class="kv"><span>Laut Bescheid erkannt</span><span>${euro(total)} ${total === sum ? `<span class="ok-mark">✓</span>` : pill('orange', `Differenz ${euro(total - sum)}`)}</span></div>` : ''}
      </div>
      <p class="section-foot">Teilerstattung: einfach den tatsächlich erstatteten Betrag eintragen. Die Differenz zählt als selbst getragen.</p>
      <h2 class="section-title">Notiz</h2>
      <div class="card"><div class="field stack"><textarea id="n-note" rows="2" placeholder="z. B. Kürzung wegen Höchstbetrag">${h(notice.note)}</textarea></div></div>
      ${existing ? '<div class="btn-stack"><button class="btn danger block" id="n-delete">Bescheid löschen</button></div>' : ''}`;
  };

  function sync(el) {
    const d = readDate(el, 'n-date');
    if (d !== null && d !== undefined) notice.date = d;
    notice.number = el.querySelector('#n-num').value.trim();
    notice.note = el.querySelector('#n-note').value.trim();
    el.querySelectorAll('[data-camount]').forEach((inp) => {
      const v = parseEuro(inp.value);
      const a = alloc.get(inp.dataset.camount);
      if (a && v !== null) a.amount = Math.max(0, v);
    });
    el.querySelectorAll('[data-cdone]').forEach((inp) => { const a = alloc.get(inp.dataset.cdone); if (a) a.done = inp.checked; });
  }

  function rerender(el) {
    const body = el.querySelector('.sheet-body');
    const top = body.scrollTop;
    body.innerHTML = bodyHTML();
    body.scrollTop = top;
    bindForm(el);
  }

  function bindForm(el) {
    bindDateInputs(el);
    el.querySelectorAll('[data-ins]').forEach((b) => b.addEventListener('click', () => {
      sync(el);
      if (notice.ins === b.dataset.ins) return;
      notice.ins = b.dataset.ins;
      alloc = new Map();
      rematch();
      rerender(el);
    }));
    el.querySelectorAll('[data-cand]').forEach((inp) => inp.addEventListener('change', () => {
      sync(el);
      const iid = inp.dataset.cand;
      const inv = state.invoices.find((i) => i.id === iid);
      const cur = alloc.get(iid);
      if (inp.checked) alloc.set(iid, { on: true, amount: cur?.amount ?? Math.max(0, expected(inv, state.settings)[notice.ins] - refundSum({ ...inv, refunds: inv.refunds.filter((r) => r.noticeId !== notice.id) }, notice.ins)), done: cur?.done ?? true, found: cur?.found, via: cur?.via });
      else if (cur) cur.on = false;
      rerender(el);
    }));
    el.querySelectorAll('[data-camount]').forEach((inp) => inp.addEventListener('change', () => { sync(el); rerender(el); }));
    el.querySelector('#n-more')?.addEventListener('click', () => { sync(el); showAll = true; rerender(el); });
    el.querySelector('#n-showdone')?.addEventListener('change', (e) => { sync(el); showDone = e.target.checked; if (showDone) showAll = true; rerender(el); });
    el.querySelector('[data-file-add]')?.addEventListener('click', async () => {
      sync(el);
      const picked = await pickFile();
      if (picked[0]) handleFile(el, picked[0]);
    });
    el.querySelectorAll('[data-file]').forEach((b) => b.addEventListener('click', () => {
      const f = files.find((x) => x.id === b.dataset.file);
      if (!f) return;
      openFileViewer(f, { onRemove: () => { sync(el); files.splice(files.indexOf(f), 1); if (!f.isNew) removed.push(f.id); rerender(el); } });
    }));
    el.querySelector('#n-delete')?.addEventListener('click', () => {
      if (!confirm('Bescheid löschen? Die zugeordneten Erstattungen werden aus den Rechnungen entfernt.')) return;
      removeNotice(state, existing.id);
      for (const fid of existing.fileIds || []) deleteFile(fid).catch(() => {});
      persist();
      closeSheet(entry);
      render();
      toast('Bescheid gelöscht');
    });
  }

  function applyText(el, txt, fileRecAdded) {
    ocrText = [ocrText, txt].filter(Boolean).join('\n');
    const meta = extractNotice(ocrText, { today });
    sync(el);
    if (!existing && meta.kind !== 'invoice' && meta.kind !== notice.ins && !alloc.size) notice.ins = meta.kind;
    if (!notice.date && meta.date) notice.date = meta.date;
    if (!notice.number && meta.number) notice.number = meta.number;
    if (meta.total) total = meta.total;
    rematch();
    const foundCount = [...alloc.values()].filter((a) => a.on && a.found).length;
    ocrState = {
      busy: false,
      tone: foundCount ? 'green' : 'orange',
      msg: foundCount ? `${plural(foundCount, 'Rechnung', 'Rechnungen')} im Bescheid gefunden – bitte Beträge prüfen` : 'Keine Rechnung sicher zugeordnet – bitte unten auswählen',
      warn: meta.kind === 'invoice' && txt.replace(/\s/g, '').length > 30 ? 'Das sieht eher nach einer Rechnung als nach einem Bescheid aus.' : (txt.replace(/\s/g, '').length < 30 ? 'Kaum Text erkannt. Tipp: Foto gerade und hell aufnehmen – oder den Bescheid an Claude im Chat schicken.' : ''),
    };
    void fileRecAdded;
    rerender(el);
  }

  async function handleFile(el, f) {
    const fid = uid();
    ocrState = { busy: true, msg: 'Bescheid wird gelesen …' };
    rerender(el);
    const setMsg = (m) => { if (ocrState?.busy) { ocrState.msg = m; const t = el.querySelector('.ocr-box .t'); if (t) t.textContent = m; } };
    try {
      const doc = await readDocument(f, setMsg);
      files.push({ id: fid, type: doc.type, name: doc.name, blob: doc.blob, url: doc.type.startsWith('image/') ? URL.createObjectURL(doc.blob) : '', isNew: true });
      applyText(el, doc.text, true);
    } catch (err) {
      console.error(err);
      files.push({ id: fid, type: f.type, name: f.name, blob: f, url: (f.type || '').startsWith('image/') ? URL.createObjectURL(f) : '', isNew: true });
      ocrState = { busy: false, tone: 'orange', msg: 'Texterkennung hat nicht geklappt', warn: 'Bitte die Rechnungen unten von Hand auswählen.' };
      rerender(el);
    }
  }

  entry = openSheet({
    title: existing ? (existing.ins === 'bh' ? 'Beihilfe-Bescheid' : 'PKV-Abrechnung') : 'Neuer Bescheid',
    left: 'Abbrechen',
    right: 'Sichern',
    body: bodyHTML(),
    onMount(el) {
      bindForm(el);
      if (existing?.fileIds?.length) loadFileMeta(existing.fileIds).then((list) => { files.push(...list); sync(el); rerender(el); });
      if (file) {
        files.push({ ...file, isNew: true });
        if (text) applyText(el, text, true);
        else rerender(el);
      } else if (pick) {
        pickFile().then((p) => { if (p[0]) handleFile(el, p[0]); });
      }
    },
    async onRight(el, ent) {
      sync(el);
      if (readDate(el, 'n-date') === null) return toast('Datum prüfen');
      if (!notice.date) return toast('Bitte das Datum des Bescheids eintragen');
      const allocations = [...alloc.entries()].filter(([, a]) => a.on).map(([invoiceId, a]) => ({ invoiceId, amount: a.amount || 0, done: a.done !== false }));
      if (!allocations.length && !confirm('Keine Rechnung zugeordnet. Trotzdem speichern?')) return;
      try {
        for (const f of files.filter((x) => x.isNew)) await putFile(f.id, f.blob, f.name);
      } catch {
        return toast('Datei konnte nicht gespeichert werden – Speicher voll?');
      }
      for (const fid of removed) deleteFile(fid).catch(() => {});
      notice.fileIds = files.map((f) => f.id);
      applyNotice(state, notice, allocations, uid);
      persist();
      closeSheet(ent);
      render();
      toast(`Bescheid gespeichert · ${plural(allocations.length, 'Rechnung', 'Rechnungen')}`);
    },
    onClose() { for (const f of files) if (f.url) URL.revokeObjectURL(f.url); },
  });
}

// ------------------------------------------------------------ Import

function openImport() {
  const body = `<div class="detail-hero"><div style="font-size:44px">📥</div><h3>Importieren</h3>
      <div class="short" style="margin-top:6px">Import-Code von Claude einfügen oder die Datei mit deiner alten Excel-Liste wählen.</div></div>
    <h2 class="section-title">Import-Code</h2>
    <div class="card"><div class="field stack"><textarea id="imp-text" rows="6" placeholder='{"arztrechnungen":"import", …}' autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" style="font: 13px/1.4 ui-monospace, Menlo, monospace"></textarea></div></div>
    <div class="btn-stack">
      <button class="btn secondary block" id="imp-paste">Aus Zwischenablage einfügen</button>
      <button class="btn secondary block" id="imp-file">Datei wählen …</button>
    </div>
    <p class="section-foot">Vor dem Übernehmen siehst du alles noch einmal. Schon vorhandene Rechnungen werden erkannt und nicht doppelt angelegt.</p>`;
  openSheet({
    title: 'Importieren',
    left: 'Abbrechen',
    right: 'Prüfen',
    body,
    onMount(el) {
      const ta = el.querySelector('#imp-text');
      el.querySelector('#imp-paste').addEventListener('click', async () => {
        try { ta.value = await navigator.clipboard.readText(); toast('Eingefügt – jetzt „Prüfen“ tippen'); } catch { ta.focus(); toast('Bitte lange ins Feld tippen und „Einsetzen“ wählen'); }
      });
      el.querySelector('#imp-file').addEventListener('click', async () => {
        const [f] = await pickFile({ accept: 'application/json,.json,.txt,text/plain' });
        if (!f) return;
        const txt = await f.text();
        try {
          const data = JSON.parse(txt);
          if (data?.arztrechnungen === 'backup') { toast('Das ist eine Datensicherung – bitte „Datensicherung wiederherstellen“ nutzen'); return; }
        } catch { /* kein reines JSON – trotzdem versuchen */ }
        ta.value = txt;
        toast('Datei geladen – jetzt „Prüfen“ tippen');
      });
    },
    onRight(el, entry) {
      const res = parseImport(el.querySelector('#imp-text').value, state, { today, makeId: uid });
      if (res.error) return toast(res.error, 3500);
      openImportPreview(res, () => closeSheet(entry));
    },
  });
}

function openImportPreview(res, onDone) {
  const items = res.invoices.slice().sort((a, b) => (b.inv.date || '').localeCompare(a.inv.date || ''));
  const okCount = items.filter((i) => i.ok && !i.duplicate).length;
  const row = (i) => `<label class="toggle-row" style="align-items:flex-start">
      <span class="switch" style="margin-top:4px"><input type="checkbox" data-key="${i.key}" ${i.ok && !i.duplicate ? 'checked' : ''} ${i.ok ? '' : 'disabled'}><span></span></span>
      <div class="main"><div style="font-weight:600">${i.inv.date ? de(i.inv.date) : '??.??.????'} · ${h(i.inv.provider || 'Ohne Namen')} · ${euro(i.inv.amount)}</div>
        <div class="meta">${i.inv.number ? `Nr. ${h(i.inv.number)}` : ''}${i.inv.note ? ` · ${h(i.inv.note)}` : ''}</div>
        <div class="pills">${i.duplicate ? pill('gray', 'schon vorhanden') : ''}${i.fromNotice ? pill('blue', 'aus Bescheid angelegt') : ''}${i.issues.map((x) => pill('red', x)).join('')}${i.inv.refunds.some((r) => r.est) ? pill('gray', 'Erstattung geschätzt') : ''}</div></div></label>`;
  const noticeInfo = res.notices.map((n) => `<div class="prose"><p><b>${n.notice.ins === 'bh' ? 'Beihilfe-Bescheid' : 'PKV-Abrechnung'}</b> ${n.notice.date ? `vom ${de(n.notice.date)}` : ''}${n.notice.number ? ` (${h(n.notice.number)})` : ''}:
      ${plural(n.allocations.length, 'Erstattung', 'Erstattungen')} über ${euro(n.allocations.reduce((s, a) => s + a.amount, 0))}${n.missing.length ? ` · <span style="color:var(--red)">nicht gefunden: ${h(n.missing.join(', '))}</span>` : ''}</p></div>`).join('');
  openSheet({
    title: 'Vorschau',
    left: 'Zurück',
    right: 'Übernehmen',
    body: `<div class="detail-hero"><h3>${items.length ? plural(items.length, 'Rechnung', 'Rechnungen') : ''}${items.length && res.notices.length ? ' · ' : ''}${res.notices.length ? plural(res.notices.length, 'Bescheid', 'Bescheide') : ''}</h3>
      <div class="short">${okCount} neu · ${items.filter((i) => i.duplicate).length} schon vorhanden · ${items.filter((i) => !i.ok).length} unvollständig</div></div>
      ${res.settings ? '<p class="section-foot" style="margin-top:12px">Enthält auch Einstellungen (z. B. Beitragsrückerstattung) – die werden übernommen.</p>' : ''}
      ${noticeInfo ? `<h2 class="section-title">Bescheide</h2><div class="card list">${noticeInfo}</div>` : ''}
      ${res.corrections?.length ? `<h2 class="section-title">Korrekturen</h2><div class="card list">${res.corrections.map((c) => `<div class="prose"><p><b>${h(c.inv.provider || 'Rechnung')}</b> ${de(c.inv.date)} · ${euro(c.inv.amount)}<br>${c.delete ? 'wird gelöscht' : [c.date ? `Datum → ${de(c.date)}` : '', c.amount ? `Betrag → ${euro(c.amount)}` : ''].filter(Boolean).join(' · ')}${c.note ? `<br><span class="meta">${h(c.note)}</span>` : ''}</p></div>`).join('')}</div>` : ''}
      ${items.length ? `<h2 class="section-title">Rechnungen</h2>
        ${items.length > 3 ? '<div class="btn-row" style="margin:0 0 8px"><button class="btn small secondary" id="sel-all">Alle neuen auswählen</button><button class="btn small secondary" id="sel-none">Keine</button></div>' : ''}
        <div class="card list">${items.map(row).join('')}</div>` : ''}`,
    onMount(el) {
      el.querySelector('#sel-all')?.addEventListener('click', () => el.querySelectorAll('input[data-key]:not(:disabled)').forEach((i) => { i.checked = !items.find((x) => String(x.key) === i.dataset.key).duplicate; }));
      el.querySelector('#sel-none')?.addEventListener('click', () => el.querySelectorAll('input[data-key]').forEach((i) => { i.checked = false; }));
    },
    onRight(el, entry) {
      const keys = new Set([...el.querySelectorAll('input[data-key]:checked')].map((i) => Number(i.dataset.key)));
      const chosen = items.filter((i) => keys.has(i.key) && i.ok);
      if (!chosen.length && !res.notices.length && !res.settings && !res.corrections?.length) return toast('Nichts ausgewählt');
      for (const c of res.corrections || []) {
        const target = state.invoices.find((i) => i.id === c.invoiceId);
        if (!target) continue;
        if (c.delete) { state.invoices = state.invoices.filter((i) => i !== target); continue; }
        if (c.date) target.date = c.date;
        if (c.amount) target.amount = c.amount;
        if (c.note) target.note = [target.note, c.note].filter(Boolean).join(' · ');
      }
      for (const i of chosen) {
        state.invoices.push(i.inv);
        if (i.inv.provider && !state.settings.providers.includes(i.inv.provider)) state.settings.providers.push(i.inv.provider);
      }
      // Bescheid-Köpfe, auf die übernommene Erstattungen verweisen
      const used = new Set(chosen.flatMap((i) => i.inv.refunds.map((r) => r.noticeId)).filter(Boolean));
      for (const n of res.newNotices) if (used.has(n.id) && !state.notices.some((x) => x.id === n.id)) state.notices.push(n);
      // Bescheide mit Zuordnung (aus dem Chat)
      for (const n of res.notices) {
        // Geschätzte Erstattungen dieses Bescheids werden nicht zu echten – sie bleiben Schätzung, bis ein Bescheid sie ersetzt.
        const prev = noticeRefunds(state, n.notice.id).filter(({ refund }) => !refund.est).map(({ inv, refund }) => ({ invoiceId: inv.id, amount: refund.amount, done: inv[n.notice.ins].status === 'done' }));
        const merged = [...prev.filter((p) => !n.allocations.some((a) => a.invoiceId === p.invoiceId)), ...n.allocations];
        const known = new Set(state.invoices.map((i) => i.id));
        applyNotice(state, n.notice, merged.filter((a) => known.has(a.invoiceId)), uid, { keepEstimates: true });
      }
      if (res.settings) {
        const s = res.settings;
        if (s.bhRate !== undefined) state.settings.bhRate = s.bhRate;
        if (s.providers) state.settings.providers = [...new Set([...state.settings.providers, ...s.providers])];
        if (s.bre) state.settings.bre = { ...state.settings.bre, ...s.bre };
      }
      persist();
      closeSheet(entry);
      onDone?.();
      render();
      toast(`${plural(chosen.length, 'Rechnung', 'Rechnungen')}${res.notices.length ? ` und ${plural(res.notices.length, 'Bescheid', 'Bescheide')}` : ''} übernommen`, 3000);
    },
  });
}

function openChatHelp() {
  openSheet({
    title: 'Mit Claude auslesen',
    left: 'Fertig',
    body: `<div class="detail-hero"><div style="font-size:44px">💬</div><h3>Schwierige Belege</h3>
      <div class="short" style="margin-top:6px">Wenn die Texterkennung auf dem iPhone nicht weiterkommt (schiefes Foto, Handschrift, viele Rechnungen auf einem Bescheid):</div></div>
      <div class="card list" style="margin-top:16px">
        <div class="prose"><p><b>1.</b> Schick das Foto oder PDF an Claude, z. B. mit: <i>„Lies diese Arztrechnung aus und erstelle einen Import-Code für die Arztrechnungen-App.“</i> Das klappt auch mit mehreren Rechnungen oder einem Bescheid.</p></div>
        <div class="prose"><p><b>2.</b> Kopiere den Code aus der Antwort.</p></div>
        <div class="prose"><p><b>3.</b> Hier unter <b>Mehr → Import-Code einfügen</b> einsetzen und prüfen.</p></div>
      </div>
      <div class="btn-stack"><button class="btn block" id="go-import">Import-Code einfügen</button></div>
      <p class="section-foot">Den Beleg selbst kannst du danach in der Rechnung unter „Beleg hinzufügen“ ablegen.</p>`,
    onMount(el) { el.querySelector('#go-import').addEventListener('click', () => openImport()); },
  });
}

// ------------------------------------------------------------ Google Drive einrichten

async function scriptText() {
  const res = await fetch(new URL('../drive/skript.txt', import.meta.url), { cache: 'no-store' });
  if (!res.ok) throw new Error('skript');
  return res.text();
}

async function copyText(text, okMsg = 'Kopiert') {
  try { await navigator.clipboard.writeText(text); toast(okMsg); return true; } catch { return false; }
}

function openDriveSetup() {
  let mode = 'first';
  const scriptUrl = new URL('../drive/skript.txt', import.meta.url).href;
  const firstBody = () => `
    <div class="card list">
      <div class="prose"><p><b>1. Skript kopieren.</b> Am einfachsten richtest du es am <b>Computer</b> ein (geht aber auch hier in Safari).</p>
        <div class="btn-row" style="justify-content:flex-start;padding:10px 0 0"><button class="btn small" id="ds-copy">Skript kopieren</button><button class="btn small secondary" id="ds-share">${ICON.share} Teilen …</button></div>
        <p class="meta-note">Am Computer öffnen: <span class="mono">${h(scriptUrl.replace(/^https?:\/\//, ''))}</span></p></div>
      <div class="prose"><p><b>2.</b> <a href="https://script.google.com/create" target="_blank" rel="noopener">script.google.com/create</a> öffnen (mit deinem Google-Konto). Im Editor alles löschen, das Skript einfügen, oben links den Namen „Arztrechnungen-Speicher“ eintragen und speichern (Disketten-Symbol).</p></div>
      <div class="prose"><p><b>3.</b> Oben rechts <b>„Bereitstellen“ → „Neue Bereitstellung“</b>. Beim Zahnrad <b>„Web-App“</b> wählen. Einstellen: <b>„Ausführen als: Ich“</b> und <b>„Zugriff: Jeder“</b> → <b>„Bereitstellen“</b>.</p></div>
      <div class="prose"><p><b>4.</b> Google fragt nach der Erlaubnis: <b>„Zugriff autorisieren“</b> → dein Konto wählen → bei „Google hat diese App nicht überprüft“ auf <b>„Erweitert“</b> → <b>„Zu Arztrechnungen-Speicher (unsicher) wechseln“</b> → <b>„Zulassen“</b>. Das ist in Ordnung: Es ist dein eigenes Skript, und es darf nur in deinem Drive speichern.</p></div>
      <div class="prose"><p><b>5.</b> Die <b>„Web-App-URL“</b> kopieren (beginnt mit <span class="mono">https://script.google.com/macros/s/</span>) und unten einfügen. Vom Computer z. B. per Mail an dich selbst oder über Notizen aufs iPhone holen.</p></div>
    </div>
    <h2 class="section-title">Web-App-URL</h2>
    <div class="card"><div class="field stack"><textarea id="ds-url" rows="3" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" class="mono"></textarea></div></div>
    <div class="btn-stack"><button class="btn secondary block" id="ds-paste">Aus Zwischenablage einfügen</button><button class="btn block" id="ds-go">Verbinden</button></div>
    <p class="section-foot">„Zugriff: Jeder“ heißt nur, dass die Adresse ohne Google-Anmeldung erreichbar ist. Ohne den geheimen Schlüssel dieser App kommt niemand an deine Daten – das Skript merkt sich den Schlüssel beim ersten Verbinden.</p>`;
  const otherBody = () => `
    <div class="card list">
      <div class="prose"><p><b>1.</b> Auf dem Gerät, das schon verbunden ist: <b>Mehr → Google Drive → „Weiteres Gerät verbinden“</b> → Code kopieren.</p></div>
      <div class="prose"><p><b>2.</b> Den Code auf dieses Gerät holen (z. B. über Notizen oder AirDrop) und hier einfügen.</p></div>
    </div>
    <h2 class="section-title">Verbindungscode</h2>
    <div class="card"><div class="field stack"><textarea id="ds-code" rows="4" placeholder="https://script.google.com/macros/s/…/exec#…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" class="mono"></textarea></div></div>
    <div class="btn-stack"><button class="btn secondary block" id="ds-paste">Aus Zwischenablage einfügen</button><button class="btn block" id="ds-go">Verbinden</button></div>
    <p class="section-foot">Was schon auf diesem Gerät erfasst ist, bleibt erhalten und wird mit Google Drive zusammengeführt.</p>`;
  const body = () => `<div class="detail-hero"><div style="font-size:44px">☁️</div><h3>Mit Google Drive verbinden</h3>
      <div class="short" style="margin-top:6px">Deine Rechnungen und Belege werden automatisch in deinem privaten Google Drive gespeichert – im Ordner „Arztrechnungen“.</div></div>
    <div class="seg" style="margin:16px 0 4px"><button data-mode="first" aria-pressed="${mode === 'first'}">Erstes Gerät</button><button data-mode="other" aria-pressed="${mode === 'other'}">Weiteres Gerät</button></div>
    <div id="ds-status"></div>
    ${mode === 'first' ? firstBody() : otherBody()}`;

  openSheet({
    title: 'Google Drive',
    left: 'Abbrechen',
    body: body(),
    onMount(el, entry) {
      const bind = () => {
        el.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
          mode = b.dataset.mode;
          el.querySelector('.sheet-body').innerHTML = body();
          bind();
        }));
        el.querySelector('#ds-copy')?.addEventListener('click', async () => {
          try {
            const txt = await scriptText();
            if (!(await copyText(txt, 'Skript kopiert'))) {
              shareOrDownload(new File([txt], 'Arztrechnungen-Speicher.txt', { type: 'text/plain' }), 'Skript');
            }
          } catch { toast('Skript konnte nicht geladen werden – Internet?'); }
        });
        el.querySelector('#ds-share')?.addEventListener('click', async () => {
          try {
            const txt = await scriptText();
            shareOrDownload(new File([txt], 'Arztrechnungen-Speicher.txt', { type: 'text/plain' }), 'Skript für Google Drive');
          } catch { toast('Skript konnte nicht geladen werden – Internet?'); }
        });
        const field = el.querySelector('#ds-url') || el.querySelector('#ds-code');
        el.querySelector('#ds-paste').addEventListener('click', async () => {
          try { field.value = (await navigator.clipboard.readText()).trim(); } catch { field.focus(); toast('Bitte lange ins Feld tippen und „Einsetzen“ wählen'); }
        });
        el.querySelector('#ds-go').addEventListener('click', async () => {
          const raw = field.value.trim();
          let conn;
          if (mode === 'first') {
            if (!isScriptUrl(raw)) return toast('Das ist keine Web-App-URL (https://script.google.com/macros/s/…/exec)', 3500);
            conn = { url: raw, key: makeKey(crypto.getRandomValues(new Uint8Array(32))) };
          } else {
            conn = parseCode(raw);
            if (!conn) return toast('Code unvollständig – bitte den ganzen Code kopieren', 3500);
          }
          const btn = el.querySelector('#ds-go');
          btn.disabled = true;
          btn.textContent = 'Verbinde …';
          const st = el.querySelector('#ds-status');
          try {
            await drive.connect(conn, { first: mode === 'first' });
            closeSheet(entry);
            render();
            toast(drive.status.state === 'ok' ? 'Verbunden – alles in Google Drive gespeichert' : 'Verbunden', 3500);
          } catch (e) {
            btn.disabled = false;
            btn.textContent = 'Verbinden';
            let msg = errorText(e);
            if (mode === 'first' && e.code === 'auth') msg = 'Dieses Skript ist schon mit einem anderen Gerät gekoppelt. Wähle oben „Weiteres Gerät“ und nutze den Code von dort.';
            st.innerHTML = `<div class="card" style="margin-top:12px"><div class="hint-box">${h(msg)}</div></div>`;
          }
        });
      };
      bind();
    },
  });
}

function openDriveCode() {
  if (!drive.conn) return;
  const code = makeCode(drive.conn);
  openSheet({
    title: 'Weiteres Gerät',
    left: 'Fertig',
    body: `<div class="detail-hero"><div style="font-size:44px">🔑</div><h3>Verbindungscode</h3>
        <div class="short" style="margin-top:6px">Auf dem anderen Gerät die Arztrechnungen-App öffnen → <b>Mehr → Mit Google Drive verbinden → „Weiteres Gerät“</b> und diesen Code einfügen.</div></div>
      <div class="card" style="margin-top:16px"><div class="prose mono" style="word-break:break-all;font-size:13px">${h(code)}</div></div>
      <div class="btn-stack"><button class="btn block" id="dc-copy">Code kopieren</button><button class="btn secondary block" id="dc-share">${ICON.share} Teilen …</button></div>
      <p class="section-foot">Der Code ist geheim wie ein Passwort: Wer ihn hat, kann deine Rechnungen lesen. Nur an dich selbst schicken (z. B. AirDrop oder Notizen) und danach löschen.</p>`,
    onMount(el) {
      el.querySelector('#dc-copy').addEventListener('click', () => copyText(code, 'Code kopiert'));
      el.querySelector('#dc-share').addEventListener('click', async () => {
        try { await navigator.share({ text: code }); } catch { /* abgebrochen */ }
      });
    },
  });
}

function disconnectDrive() {
  if (!confirm('Verbindung zu Google Drive auf diesem Gerät trennen? Deine Daten bleiben auf diesem Gerät und in Google Drive erhalten, werden aber nicht mehr abgeglichen.')) return;
  drive.disconnect();
  render();
  toast('Verbindung getrennt');
}

// ------------------------------------------------------------ Datensicherung

async function exportBackup(withFiles) {
  toast('Datensicherung wird erstellt …');
  try {
    const json = await buildBackup(state, withFiles, getFileAny);
    const file = new File([json], `arztrechnungen-${withFiles ? 'sicherung' : 'liste'}-${today}.json`, { type: 'application/json' });
    await shareOrDownload(file, 'Arztrechnungen – Datensicherung');
  } catch (e) {
    console.error(e);
    toast('Datensicherung fehlgeschlagen');
  }
}

async function restoreFromFile() {
  const [f] = await pickFile({ accept: 'application/json,.json' });
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data?.arztrechnungen !== 'backup') {
      if (data?.arztrechnungen === 'import') { toast('Das ist eine Import-Datei – bitte „Import-Code oder Datei einfügen“ nutzen', 3500); return; }
      throw new Error('format');
    }
    const n = data.state?.invoices?.length || 0;
    const nFiles = Object.keys(data.files || {}).length;
    const fotos = nFiles ? ` Die Belegfotos (${nFiles}) werden durch die aus der Sicherung ersetzt.` : ' Die Sicherung enthält keine Belegfotos – die Fotos auf diesem Gerät bleiben erhalten.';
    if (!confirm(`Datensicherung mit ${n} Rechnungen wiederherstellen? Alle aktuellen Rechnungen und Bescheide werden ersetzt${drive.conn ? ' – auch in Google Drive und auf deinen anderen Geräten' : ''}.${fotos}`)) return;
    state = await restoreBackup(data);
    persist();
    render();
    updateBadge();
    toast('Datensicherung wiederhergestellt');
  } catch {
    toast('Datei konnte nicht gelesen werden');
  }
}

async function resetAll() {
  if (!confirm(`Wirklich alle Rechnungen, Bescheide, Belege und Einstellungen löschen${drive.conn ? ' – auch in Google Drive und auf deinen anderen Geräten' : ''}? Das kann nicht rückgängig gemacht werden.`)) return;
  await clearAll();
  const tomb = { deleted: state.deleted, deletedFiles: state.deletedFiles };
  state = emptyState();
  Object.assign(state, tomb);
  persist();
  render();
  updateBadge();
  toast('Alle Daten gelöscht');
}

// ------------------------------------------------------------ Installation & Zähler

function openInstallHelp() {
  openSheet({
    title: 'Als App installieren',
    left: 'Fertig',
    body: `<div class="detail-hero"><div style="font-size:44px">📲</div><h3>Zum Home-Bildschirm</h3></div>
      <div class="card list" style="margin-top:16px">
        <div class="prose"><p><b>1.</b> Öffne diese Seite in <b>Safari</b>.</p></div>
        <div class="prose"><p><b>2.</b> Tippe unten auf <b>Teilen</b> <span style="display:inline-block;width:18px;vertical-align:-3px;color:var(--accent)">${ICON.share}</span>.</p></div>
        <div class="prose"><p><b>3.</b> Wähle <b>„Zum Home-Bildschirm“</b> und tippe auf <b>Hinzufügen</b>.</p></div>
        <div class="prose"><p><b>4.</b> Starte die Arztrechnungen ab jetzt über das neue Symbol. Achtung: Die installierte App hat ihren eigenen Speicher – Daten, die du vorher in Safari erfasst hast, dort per Datensicherung übertragen.</p></div>
      </div>`,
  });
}

function updateBadge() {
  try {
    const o = openItems(state, today);
    const n = new Set([...o.toSubmit.map((x) => x.inv.id), ...o.toPay.map((x) => x.inv.id), ...o.waiting.filter((w) => w.late).map((w) => w.inv.id)]).size;
    if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
  } catch { /* ignore */ }
}

// ------------------------------------------------------------ Start

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

(async () => {
  const loaded = await loadStateChecked();
  state = loaded.state;
  loadProblem = loaded.problem;
  snap = makeSnapshot(state);
  render();
  if (loadProblem) return; // nichts speichern, nichts mit Google Drive abgleichen
  updateBadge();
  requestPersistence();
  drive.run();
  const obs = new MutationObserver(() => showStorageInfo());
  obs.observe(view, { childList: true });
  showStorageInfo();
})();

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || loadProblem) return;
  if (todayISO() !== today) { render(); updateBadge(); }
  drive.schedule(300);
});
window.addEventListener('online', () => { if (!loadProblem) drive.schedule(300); });

// Für Tests im Browser
window.__arzt = { get state() { return state; }, get sync() { return drive.status; }, taxYear, bhDeadline };
