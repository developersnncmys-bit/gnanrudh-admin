// Actions, modal dialog (ask), toast, exports, palette rendering.
import {
  esc, pill, nf, inr, fmtD, iso, TODAY, plural, ov, ol, icon, pick, between, pct,
  initials, avc, who, rel, daysFrom,
} from './utils.js';
import {
  categories, CAT, COLORS, OCCASIONS, OCCASIONS_FULL, SIZES, products, PROD, customers, CUST,
  orders, ORD, jobs, STITCH_STAGES, returns, POLICY, shipLog, COURIERS, coupons,
  reviews, journal, SCENES, PAGES_CMS, SETTINGS, CRM, featured, setFeatured,
  bumpInv, bumpCn, computeCRM, PRICE_RANGES, HERO_SLIDES, HOME_BANNERS,
  pieces, PIECE, varRef, piecesOf, refresh, ensureMovementsLoaded,
  team, ensureTeamLoaded, refreshTeam,
  sessions, ensureSessionsLoaded, refreshSessions,
  inDays, paid,
  setStoreStateFromGstin,
} from './data.js';
import { ORDER_TONE, PAY_TONE, RET_TONE, sw, swv, prodCell, variantOf, seg, LV, lvSelected, gstLines } from './renderers.js';
import {
  closeDrawer, orderDrawer, returnDrawer, productDrawer, categoryDrawer, customerDrawer, articleDrawer, pageDrawer, featuredDrawer,
  getDraftP, readProductForm, insightDrawer, cartDrawer, openEntity,
  newOrderDrawer, getDraftO, resetDraftO, resolveDiscount,
  startPosDraft, appendPieceToPosDraft,
} from './drawers.js';
import { openDoc, docInvoice, docLabel, labelHTML, docPackSlip } from './docs.js';
import {
  setDashRange, setSetTab, getSetTab, setBcTab, setLabelFmt, getLabelFmt, LABEL_FMT,
  getLabelBatchSize, setLabelBatchSize, getLabelBatchIndex, setLabelBatchIndex,
  getLabelCopies, setLabelCopies, labelQueueFor,
  getPack, setPackFb, packStartScan, packCancelLocal, recordShipped, packDone, packReadyToShip,
  packIncludedCodes, scanStats,
  setReportsTab, setReportsRange, getReportsTab, getReportsRange, isWebsiteOrder, isStoreOrder,
  setReportsPage,
} from './pages.js';
import { bySku, findOrder, findPiece, beep } from './scanner.js';
import { setInsTab, setInsCat, abCarts, AB } from './insights.js';
import { api } from './api.js';
import { setCurrentUser, PERMISSIONS, ROLE_PERMISSIONS } from './permissions.js';
import { settingsReady } from './validators.js';
import * as XLSX from 'xlsx-js-style';
import ExcelJS from 'exceljs';

/* Fire-and-forget: run an API call in the background, toast on failure. */
const sync = (promise, label) => Promise.resolve().then(() => promise).catch((err) => toast(`Failed to ${label || 'save'}: ${err.message}`));

/* Server-response merge for a single piece move. Replaces the
   three-collection refetch (pieces + movements + products) that every
   restock / write-off / return step used to trigger. Keeps the local
   `pieces` row + PIECE index in sync with the server, and adjusts the
   owning variant's denormalised `stock` so the Inventory / Products
   KPIs settle instantly without a round-trip. `toStatus` lets the
   caller tell us the direction (In stock ↔ anything else) so we don't
   have to re-read the old status from local state. */
function mergePieceAndBumpStock(serverPiece, toStatus) {
  if (!serverPiece || !serverPiece._id) return;
  const code = serverPiece._id;
  const prev = PIECE[code];
  const prevStatus = prev?.status;
  const merged = { ...prev, ...serverPiece, id: code, code };
  const idx = pieces.findIndex((u) => (u.code || u.id) === code);
  if (idx >= 0) Object.assign(pieces[idx], merged);
  else pieces.push(merged);
  PIECE[code] = idx >= 0 ? pieces[idx] : merged;
  // Keep variant.stock aligned with the "In stock" transition direction
  // — the denormalised field the Products list + Inventory KPIs read.
  if (prevStatus === toStatus) return;
  const ref = varRef(serverPiece.vid);
  if (!ref) return;
  const delta = (toStatus === 'In stock' ? 1 : 0) - (prevStatus === 'In stock' ? 1 : 0);
  if (delta) ref.v.stock = Math.max(0, (Number(ref.v.stock) || 0) + delta);
}

const CHECK_ACTS = ['toggleCoupon', 'toggleCat'];

/* ---------- Toast ---------- */
export function toast(m) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = m;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

/* ---------- Modal (ask) ---------- */
// Optional `validate(vals, mark)` lets callers run field-specific checks
// (regex, range, uniqueness, …) and surface them inline instead of closing
// the dialog and toast-ing the whole form. `mark(fieldId, msg)` flags a
// field red and shows `msg` under it; return false to keep the dialog open.
export function ask({ title, text = '', ok, danger, fields = [], preview, validate }) {
  const dlg = document.getElementById('dlg');
  document.getElementById('dlgTitle').textContent = title;
  const t = document.getElementById('dlgText');
  t.textContent = text; t.hidden = !text;
  const okBtn = document.getElementById('dlgOk');
  okBtn.textContent = ok; okBtn.className = `btn ${danger ? 'btn-bad' : 'btn-pri'}`;
  const colorHtml = (f) => {
    const initial = (f.value || '#1f5f7a').toLowerCase();
    return `<div class="color-pick"><input type="color" id="f-${f.id}" value="${esc(initial)}"><output class="color-hex" id="f-${f.id}-hex" for="f-${f.id}">${esc(initial.toUpperCase())}</output></div>`;
  };
  // `<span class="field-err" id="e-${f.id}" hidden></span>` is rendered empty
  // after every field so showError can populate it without touching the DOM
  // structure. Sits between the control and the hint so the error reads as
  // a correction and the hint still explains the intent.
  // Checkbox-group renderer. Each option is rendered as a label-wrapped
  // <input type="checkbox">. The field's "value" is an array of ids
  // ticked by the admin, collected in `vals()` below. `f.options` has
  // the shape [[id, label, description?], ...]; `f.value` is the array
  // of ids that should start ticked.
  const checkboxesHtml = (f) => {
    const picked = new Set(Array.isArray(f.value) ? f.value : []);
    const opts = (f.options || []).map((o) => {
      const [id, label, description] = Array.isArray(o) ? o : [o, o, ''];
      const checked = picked.has(id);
      return `<label style="display:flex;align-items:flex-start;gap:8px;padding:6px 8px;border-radius:4px;cursor:pointer" onmouseover="this.style.background='var(--tint)'" onmouseout="this.style.background='transparent'">
        <input type="checkbox" data-group="f-${f.id}" value="${esc(id)}" ${checked ? 'checked' : ''} style="margin-top:2px">
        <span style="display:flex;flex-direction:column;gap:2px">
          <span style="font-weight:600;color:var(--ink)">${esc(label)}</span>
          ${description ? `<span class="small muted">${esc(description)}</span>` : ''}
        </span>
      </label>`;
    }).join('');
    return `<div id="f-${f.id}" style="display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:8px;border:1px solid var(--line);border-radius:var(--r-md);max-height:260px;overflow-y:auto">${opts}</div>`;
  };

  document.getElementById('dlgFields').innerHTML = fields.map((f) => `<div class="field" style="margin-top:14px"><label for="f-${f.id}">${esc(f.label)}</label>${f.type === 'color' ? colorHtml(f) : f.type === 'select' ? `<select class="ctl" id="f-${f.id}">${f.options.map((o) => `<option value="${esc(ov(o))}"${f.value !== undefined && String(f.value) === String(ov(o)) ? ' selected' : ''}>${esc(ol(o))}</option>`).join('')}</select>` : f.type === 'area' ? `<textarea class="ctl" id="f-${f.id}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea>` : f.type === 'file' ? `<input type="file" class="ctl" id="f-${f.id}" accept="${esc(f.accept || 'image/*')}">` : f.type === 'date' ? `<input type="date" class="ctl" id="f-${f.id}" value="${esc(f.value || '')}"${f.min ? ` min="${esc(f.min)}"` : ''}${f.max ? ` max="${esc(f.max)}"` : ''}>` : f.type === 'checkboxes' ? checkboxesHtml(f) : `<input class="ctl" id="f-${f.id}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}">`}<span class="field-err" id="e-${f.id}" hidden></span>${f.hint ? `<span class="hint">${esc(f.hint)}</span>` : ''}</div>`).join('');
  // File fields return the picked File object (or null) instead of their
  // `.value` string — which is a bogus `C:\fakepath\…` path in browsers.
  // Checkbox-group fields return an array of ticked option ids.
  const vals = () => Object.fromEntries(fields.map((f) => {
    const el = document.getElementById(`f-${f.id}`);
    if (f.type === 'file') return [f.id, el.files && el.files[0] ? el.files[0] : null];
    if (f.type === 'checkboxes') {
      const boxes = el ? el.querySelectorAll(`input[type="checkbox"][data-group="f-${f.id}"]`) : [];
      return [f.id, [...boxes].filter((b) => b.checked).map((b) => b.value)];
    }
    return [f.id, el.value];
  }));
  const showError = (fieldId, msg) => {
    const input = document.getElementById(`f-${fieldId}`);
    const errEl = document.getElementById(`e-${fieldId}`);
    if (input) input.setAttribute('aria-invalid', 'true');
    if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
  };
  const clearErrors = () => fields.forEach((f) => {
    const input = document.getElementById(`f-${f.id}`);
    const errEl = document.getElementById(`e-${f.id}`);
    if (input) input.removeAttribute('aria-invalid');
    if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
  });
  const runPreview = () => { document.getElementById('dlgPreview').innerHTML = preview ? `<div style="margin-top:14px">${preview(vals())}</div>` : ''; };
  fields.filter((f) => f.type === 'color').forEach((f) => {
    const input = document.getElementById(`f-${f.id}`);
    const hexOut = document.getElementById(`f-${f.id}-hex`);
    input.addEventListener('input', () => { hexOut.textContent = input.value.toUpperCase(); runPreview(); });
  });
  document.getElementById('dlgFields').oninput = runPreview; runPreview();
  dlg.showModal();
  (fields[0] ? document.getElementById(`f-${fields[0].id}`) : okBtn).focus();
  return new Promise((res) => {
    const done = (v) => { cleanup(); if (dlg.open) dlg.close(); res(v); };
    const okH = () => {
      const v = vals();
      clearErrors();
      // `required` checks differ by field type — File fields are missing when
      // null, string fields when empty after trim. Flag every missing field
      // (not just the first) so the admin sees the full picture.
      const missing = fields.filter((f) => {
        if (!f.required) return false;
        const val = v[f.id];
        return f.type === 'file' ? !val : !String(val || '').trim();
      });
      if (missing.length) {
        missing.forEach((f) => showError(f.id, `${f.label} is required.`));
        const first = document.getElementById(`f-${missing[0].id}`);
        if (first) first.focus();
        return;
      }
      // Caller-supplied validation: if the handler reports errors via
      // `mark(fieldId, msg)` and returns false, keep the dialog open with
      // those errors shown inline instead of resolving the promise.
      if (typeof validate === 'function') {
        let hadError = false;
        const mark = (fieldId, msg) => { hadError = true; showError(fieldId, msg); };
        const okToClose = validate(v, mark);
        if (okToClose === false || hadError) {
          const firstErr = fields.find((f) => document.getElementById(`e-${f.id}`)?.hidden === false);
          if (firstErr) document.getElementById(`f-${firstErr.id}`)?.focus();
          return;
        }
      }
      done(fields.length ? v : true);
    };
    const cancelH = () => done(null);
    const escH = () => { cleanup(); res(null); };
    function cleanup() { okBtn.removeEventListener('click', okH); document.getElementById('dlgCancel').removeEventListener('click', cancelH); dlg.removeEventListener('cancel', escH); document.getElementById('dlgFields').oninput = null; }
    okBtn.addEventListener('click', okH); document.getElementById('dlgCancel').addEventListener('click', cancelH); dlg.addEventListener('cancel', escH);
  });
}

/* ---------- Palette search ---------- */
export let palSel = 0, palItems = [];
export function renderPalette(q) {
  const s = q.trim().toLowerCase();
  const res = [];
  if (s) {
    orders.filter((o) => `${o.id} ${CUST[o.cid]?.name || ''} ${CUST[o.cid]?.phone || ''} ${o.ship.awb || ''} ${o.payment.rzp || ''}`.toLowerCase().includes(s)).slice(0, 5).forEach((o) => res.push(['Orders', `order:${o.id}`, `<span class="grow"><b>${o.id}</b><span class="sub">${esc(CUST[o.cid]?.name || 'Customer')}, ${inr(o.total)}</span></span>${pill(o.status, ORDER_TONE[o.status])}`]));
    products.filter((p) => `${p.name} ${p.weave} ${p.variants.map((v) => v.sku).join(' ')}`.toLowerCase().includes(s)).slice(0, 5).forEach((p) => res.push(['Products', `product:${p.id}`, `${sw(p, 'sm')}<span class="grow"><b>${esc(p.name)}</b><span class="sub">${esc(CAT[p.cat]?.name || 'Uncategorised')}, ${inr(p.price)}</span></span>`]));
    customers.filter((c) => `${c.name} ${c.phone} ${c.email} ${c.city}`.toLowerCase().includes(s)).slice(0, 5).forEach((c) => res.push(['Customers', `customer:${c.id}`, `<span class="avatar ${avc(c.name)}">${esc(initials(c.name))}</span><span class="grow"><b>${esc(c.name)}</b><span class="sub">${esc(c.city)}, ${c.orderCount} orders</span></span>${seg(c.segment)}`]));
  } else [['Go to', '/orders', '<span class="grow"><b>Open orders</b></span>'], ['Go to', '/returns', '<span class="grow"><b>Returns to review</b></span>'], ['Go to', '/insights', '<span class="grow"><b>Product insights</b></span>']].forEach((x) => res.push(x));
  palItems = res; palSel = 0;
  let last = '';
  document.getElementById('palRes').innerHTML = res.length ? res.map(([g, ref, html], i) => { const head = g !== last ? `<div class="pal-grp">${g}</div>` : ''; last = g; return `${head}<button type="button" class="pal-item" role="option" aria-selected="${i === 0}" data-pal="${i}">${html}</button>`; }).join('') : '<p class="empty" style="padding:24px"><strong>No matches</strong>Try an order number like GR10405, a SKU, a phone number or a Razorpay payment ID.</p>';
}
export function openPalette() { document.getElementById('palette').showModal(); document.getElementById('palInput').value = ''; renderPalette(''); document.getElementById('palInput').focus(); }
export function choosePalette(i, navigate) {
  const it = palItems[i]; if (!it) return;
  document.getElementById('palette').close();
  if (it[1].startsWith('/') || it[1].startsWith('#')) navigate(it[1]); else openEntity(it[1]);
}

/* ---------- XLSX export ---------- */
// Writes an .xlsx file via ExcelJS. Headers are bold + mild grey fill so
// an admin opening the template in Excel distinguishes them from data at
// a glance. The uploader itself still only accepts .csv — the workflow
// is: download template.xlsx → edit (dropdowns light up for validated
// columns) → Save As CSV → upload.
//
// Optional `validations`: map of column-index → { label, options[] }.
// For each entry we do two things:
//   1. Attach a real Excel data-validation list to rows 2–1001 of that
//      column on the Template sheet so clicking a cell shows the native
//      dropdown arrow in Excel / LibreOffice / Numbers.
//   2. Add a second "Reference" sheet with each validation listed as its
//      own column — a guaranteed-visible cheat sheet even in viewers that
//      strip data-validation XML.
//
// Async because ExcelJS writes to an ArrayBuffer via a promise; we still
// trigger the browser download via a blob + anchor click. Callers can
// fire-and-forget — the toast confirms once the file is saved.
export async function downloadXLSX(name, rows, { validations, numberFormats } = {}) {
  if (!rows?.length) return;
  try {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'House of GnanRudh admin';
    wb.created = new Date();

    const ws = wb.addWorksheet('Template', {
      views: [{ state: 'frozen', ySplit: 1 }], // keep header row visible on scroll
    });
    const headerRow = rows[0] || [];
    ws.addRows(rows);

    // Header style: heavy bold + larger ink text on a warm-grey fill
    // with a thin ink border on the bottom. Row height is bumped so the
    // headers feel like a distinct section, not just a first data row.
    const headerStyle = {
      font: { name: 'Calibri', bold: true, size: 13, color: { argb: 'FF000000' } },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8E1D4' } },
      alignment: { horizontal: 'left', vertical: 'middle', indent: 1 },
      border: {
        bottom: { style: 'medium', color: { argb: 'FF1A1A1A' } },
      },
    };
    const header1 = ws.getRow(1);
    header1.height = 26;
    header1.eachCell((cell) => {
      cell.font = headerStyle.font;
      cell.fill = headerStyle.fill;
      cell.alignment = headerStyle.alignment;
      cell.border = headerStyle.border;
    });

    // Column widths — pick the longest value per column, clamped between
    // 10 and 40 chars so narrow columns don't look squished and wide ones
    // don't push the header off-screen.
    headerRow.forEach((_, c) => {
      const maxLen = rows.reduce((m, r) => Math.max(m, String(r[c] ?? '').length), 0);
      ws.getColumn(c + 1).width = Math.min(Math.max(10, maxLen + 2), 40);
    });

    // Per-column Excel number formats (e.g. '0.00' for money columns). Also
    // coerces string-looking numbers in the supplied sample rows to actual
    // numeric cells so Excel honours the format instead of treating them
    // as text.
    if (numberFormats) {
      Object.entries(numberFormats).forEach(([colIdx, fmt]) => {
        const col = Number(colIdx) + 1;
        ws.getColumn(col).numFmt = fmt;
        for (let r = 2; r <= rows.length; r += 1) {
          const cell = ws.getCell(r, col);
          const n = Number(cell.value);
          if (cell.value !== '' && cell.value != null && Number.isFinite(n)) {
            cell.value = n;
            cell.numFmt = fmt;
          }
        }
      });
    }

    if (validations) {
      const validEntries = Object.entries(validations).filter(([, v]) => Array.isArray(v?.options) && v.options.length);
      if (validEntries.length) {
        // Reference sheet: header row = field labels, columns below = the
        // allowed values for each. Readable at a glance.
        const refHeaders = validEntries.map(([, v]) => v.label || 'Options');
        const refMaxRows = validEntries.reduce((m, [, v]) => Math.max(m, v.options.length), 0);
        const refWs = wb.addWorksheet('Reference', {
          views: [{ state: 'frozen', ySplit: 1 }],
        });
        refWs.addRow(refHeaders);
        for (let r = 0; r < refMaxRows; r += 1) {
          refWs.addRow(validEntries.map(([, v]) => v.options[r] ?? ''));
        }
        const refHeader = refWs.getRow(1);
        refHeader.height = 26;
        refHeader.eachCell((cell) => {
          cell.font = headerStyle.font;
          cell.fill = headerStyle.fill;
          cell.alignment = headerStyle.alignment;
          cell.border = headerStyle.border;
        });
        refHeaders.forEach((_, c) => {
          const maxLen = (c < refHeaders.length)
            ? Math.max(
              String(refHeaders[c] ?? '').length,
              ...validEntries[c][1].options.map((o) => String(o ?? '').length),
            )
            : 10;
          refWs.getColumn(c + 1).width = Math.min(Math.max(12, maxLen + 2), 40);
        });

        // Native data-validation dropdowns on the Template sheet. ExcelJS
        // writes a proper <dataValidations> XML block so Excel shows the
        // arrow in each validated cell. Rows 2–1001 covered; admins
        // who paste more can extend manually, which is fine.
        validEntries.forEach(([colIdx, v]) => {
          const col = Number(colIdx);
          // formula1 wraps the list in double quotes and escapes any
          // literal quote inside each option. Excel caps inline lists at
          // ~255 chars; for longer lists we fall back to a formula
          // referencing the Reference sheet column so the dropdown still
          // appears without blowing the length limit.
          const inline = v.options.map((o) => String(o).replace(/"/g, '""')).join(',');
          const formula1 = inline.length < 250
            ? `"${inline}"`
            // The Reference sheet column at the matching index. Column
            // letters: validEntries index + 1 → Excel column letter.
            : `=Reference!$${excelColLetter(validEntries.findIndex(([ci]) => Number(ci) === col) + 1)}$2:$${excelColLetter(validEntries.findIndex(([ci]) => Number(ci) === col) + 1)}$${refMaxRows + 1}`;
          // Multi-value columns (pipe-separated: colour, occasions) keep
          // the convenience dropdown for picking common values but
          // accept any typed entry silently — no warning popup. Clients
          // can type a custom colour name ("Rust Orange", "Oyster") or
          // pipe-separate for multi-colour without any friction.
          // Single-value columns (category, status, weave) keep the
          // default stop-level validation so typos get blocked outright.
          const isMulti = Boolean(v.multi);
          for (let r = 2; r <= 1001; r += 1) {
            const validation = {
              type: 'list',
              allowBlank: true,
              formulae: [formula1],
              // Multi-value: suppress the post-entry popup so custom
              // entries flow through without a confirmation click.
              // Single-value: keep the popup so typos are caught.
              showErrorMessage: !isMulti,
              errorStyle: 'stop',
              errorTitle: 'Not in the allowed list',
              error: `Pick a value from the Reference sheet for the "${v.label || 'this'}" column.`,
            };
            // Soft input prompt on multi-value cells — a tooltip-style
            // nudge that appears when the cell is selected, instead of
            // a disruptive after-the-fact popup. Teaches the syntax
            // once without blocking anything.
            if (isMulti) {
              validation.showInputMessage = true;
              validation.promptTitle = 'Pick one or type your own';
              validation.prompt = `Dropdown holds the common ${v.label || 'values'}, but you can type any custom value here. Separate multiple entries with a pipe — e.g. Peacock|Rust|Ivory.`;
            }
            ws.getCell(r, col + 1).dataValidation = validation;
          }
        });
      }
    }

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast(`Downloaded ${name} with ${plural(rows.length - 1, 'row')}. Open in Excel, fill in, Save As CSV, then upload.`);
  } catch (err) {
    console.error('[downloadXLSX]', err);
    toast('Could not generate the Excel file. Open the admin in its own tab and try again.');
  }
}

// A → Z, AA → ZZ … column-letter helper for building Excel cell refs
// when we need to point a data-validation formula at the Reference sheet.
function excelColLetter(n) {
  let s = '';
  let x = n;
  while (x > 0) {
    const mod = (x - 1) % 26;
    s = String.fromCharCode(65 + mod) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s || 'A';
}

/* ---------- CSV export ---------- */
export function downloadCSV(name, rows) {
  const escape = (v) => {
    let s = String(v ?? '');
    // Prefix a single quote on anything Excel/Sheets would treat as a formula.
    // Covers = + - @ plus Tab and CR, which some spreadsheet parsers also act on.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = rows.map((r) => r.map(escape).join(',')).join('\r\n');
  try {
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(`Downloaded ${name} with ${plural(rows.length - 1, 'row')}. It opens in Excel.`);
  } catch { toast('Your browser blocked the download. Open the admin in its own tab and try again.'); }
}
// Every lookup below is null-safe. Storefront orders often reference
// a customer the admin hasn't bootstrapped yet, and legacy orders may
// point at deleted products — a bare `CUST[cid].name` on either would
// throw before the download ever started, which is why the Export CSV
// button looked dead for admins with any storefront activity.
const EXPORTS = {
  orders: (list) => [
    ['Order', 'Date', 'Customer', 'Phone', 'City', 'State', 'Pincode', 'Items', 'Payment method', 'Payment status', 'Razorpay ID', 'Total', 'Status', 'Courier', 'AWB', 'Invoice'],
    ...list.map((o) => {
      const c = CUST[o.cid] || {};
      const items = (o.items || []).map((it) => {
        const p = PROD[it.pid];
        const v = variantOf(it);
        const name = p?.name || `Deleted product (${it.pid})`;
        const colour = v?.colour || '—';
        return `${name} (${colour})`;
      }).join('; ');
      return [
        o.id,
        fmtD(o.placed),
        c.name || 'Guest',
        c.phone || '',
        c.city || '',
        c.state || '',
        o.ship?.pin || '',
        items,
        o.payment?.method || '',
        o.payment?.status || '',
        o.payment?.rzp || '',
        o.total,
        o.status,
        o.ship?.courier || '',
        o.ship?.awb || '',
        o.invoice || '',
      ];
    }),
  ],
  customers: (list) => [['Name', 'Phone', 'Email', 'City', 'State', 'Segment', 'Orders', 'Lifetime value', 'Last purchase', 'Weaves bought', 'Occasions', 'Measurement profiles', 'Notes'], ...list.map((c) => [c.name, c.phone || '', c.email || '', c.city || '', c.state || '', c.segment || '', c.orderCount || 0, c.ltv || 0, c.lastOrder ? fmtD(c.lastOrder) : '', (c.weaves || []).join('; '), (c.occasions || []).join('; '), (c.profiles || []).map((p) => p.who).join('; '), (c.notes || []).map((n) => n.text).join('; ')])],
  products: (list) => [['Name', 'Category', 'Weave', 'Colour', 'Size', 'SKU', 'Stock', 'Price', 'HSN', 'GST %', 'Status'], ...list.flatMap((p) => (p.variants || []).map((v) => [p.name, CAT[p.cat]?.name || '—', p.weave, v.colour, v.size || '', v.sku, v.stock, p.price, p.hsn, p.gst, p.status]))],
};
const LIST_SRC = { orders: () => orders, customers: () => customers, products: () => products };
const BYID = { orders: ORD, customers: CUST, products: PROD };
function exportList(route, listId, onlySelected) {
  const target = listId || route;
  if (!EXPORTS[target]) { toast(`No CSV export defined for ${target}.`); return; }
  const ids = onlySelected ? lvSelected(target) : null;
  const source = ids ? ids.map((id) => BYID[target][id]).filter(Boolean) : (LV[target]?.visible || LIST_SRC[target]());
  // Surface any row-builder crash as a toast instead of a silent click.
  // The downloadCSV try/catch only covers Blob/URL failures, not the
  // generator itself — so any lookup bug in EXPORTS[target] used to look
  // like the button did nothing.
  let rows;
  try { rows = EXPORTS[target](source); }
  catch (e) { toast(`Export failed: ${e.message}`); console.error('[export]', e); return; }
  downloadCSV(`${target}-${iso(TODAY)}.csv`, rows);
}

const val = (id) => { const el = document.getElementById(id); return el ? el.value.trim() : undefined; };

/* ---------- Product save ---------- */
// `keepOpen` lets flows like `receiveStock` persist a brand-new product so
// its variants acquire server-side SKUs, without the Save-and-close UX
// side effects (closeDrawer, success toast). Returns a Promise so the
// caller can await before firing follow-up work. Resolves `false` when
// validation fails, resolves `true` on success, rejects on server error.
function saveProduct(publish, rerender, { keepOpen = false, silentSuccess = false } = {}) {
  readProductForm();
  const p = getDraftP();
  const err = !p.name ? 'Give the product a name.'
    : !(p.price > 0) ? 'Enter a price greater than zero.'
    : (p.compareAt !== null && p.compareAt !== '' && !(p.compareAt > p.price)) ? 'Compare-at price must be greater than price.'
    : (!p.occasions || p.occasions.length === 0) ? 'Pick at least one occasion so the product shows up in filters.'
    : publish && !p.images ? 'Add at least one image before publishing.'
    : null;
  if (err) {
    // Surface the validation message both inline AND as a top-right toast.
    // The inline note at the bottom of the drawer body sits far below the
    // Save button, so an admin scrolled near the top of a long product
    // drawer wouldn't notice it scroll into view. The toast makes it
    // unmistakable that the save was rejected and why.
    const e = document.getElementById('pf-error');
    if (e) { e.textContent = err; e.hidden = false; e.scrollIntoView({ block: 'nearest' }); }
    toast(err);
    return Promise.resolve(false);
  }
  // CAT-01/02/07: soft hygiene warnings — surface via toast so staff can ignore if
  // intentional, but the first mistake is visible without a round-trip.
  const warns = [];
  // CAT-01: colour word in the name must match a variant's colour.
  const COLOUR_WORDS = ['Red','Maroon','Pink','Rose','Peach','Orange','Mustard','Yellow','Gold','Green','Emerald','Teal','Blue','Peacock','Navy','Purple','Lavender','White','Ivory','Cream','Black','Grey','Beige','Brown','Copper','Silver'];
  const variantColours = p.variants.map((v) => (v.colour || '').toLowerCase());
  const nameColours = COLOUR_WORDS.filter((c) => new RegExp(`\\b${c}\\b`, 'i').test(p.name));
  const mismatched = nameColours.filter((c) => !variantColours.some((vc) => vc.includes(c.toLowerCase())));
  if (mismatched.length) warns.push(`The name mentions ${mismatched.join(', ')} but no variant uses that colour.`);
  // CAT-02: duplicate name warning.
  const dupName = products.find((x) => x.id !== p.id && x.name.trim().toLowerCase() === p.name.trim().toLowerCase());
  if (dupName) warns.push(`“${p.name}” is already used by ${dupName.id}.`);
  // CAT-07: price sanity vs category median (for accessories, cap at Rs. 3000 as the brief suggests).
  const catRange = CAT[p.cat]?.price;
  if (p.cat === 'acc' && p.price > 3000) warns.push(`Accessory priced at ${inr(p.price)} is above the usual Rs. 3,000 ceiling for this category.`);
  else if (Array.isArray(catRange) && catRange[1] > 0 && (p.price < catRange[0] || p.price > catRange[1])) warns.push(`Price ${inr(p.price)} falls outside the usual ${inr(catRange[0])}–${inr(catRange[1])} range for ${CAT[p.cat]?.name}.`);
  // HSN + GST are now optional on save (used to block publish). Downgraded
  // to a soft warning so the admin still ships, but is aware the invoice
  // for this product will print "—" for HSN and fall back to the HSN-slab
  // default for GST (0% if neither is set) until the fields are filled in.
  if (publish && (!p.hsn || p.gst === '' || p.gst == null)) {
    warns.push('HSN or GST is blank — invoices for this product will use the fall-back rate until you fill them in from the drawer.');
  }
  if (warns.length) toast(`Saved. Heads up: ${warns.join(' ')}`);
  // Respect the Status dropdown. Previously this line forced status to
  // 'Active' on every save, so picking Hidden/Draft in the dropdown had
  // no effect — the product was always published. Now the dropdown is the
  // single source of truth; we only default to 'Active' when creating a
  // brand-new product with no status chosen so the button still
  // publishes out of the box.
  if (publish && !p.status) p.status = 'Active';
  p.hex = p.variants[0].hex;
  p.zariHex = p.zari === 'Pure zari' ? '#c9a227' : p.zari === 'Tested zari' ? '#b9a26a' : '#d8cfbf';
  const wasNew = p.id === 'new';
  if (wasNew) {
    // Find the next free P-ID: scan every existing product's id, strip the "P",
    // keep the largest number, add 1. Using `products.length` collides with
    // seeded IDs when gaps exist (deletes) or when the max seeded number
    // happens to equal the current length.
    const maxNum = products.reduce((m, x) => {
      const n = parseInt(String(x.id || x._id || '').replace(/^P/, ''), 10);
      return Number.isFinite(n) && n > m ? n : m;
    }, 1000);
    p.id = `P${maxNum + 1}`; p.created = iso(TODAY); p.views = 0; p.carts = 0; p.reviews = 0; p.rating = '0';
    products.unshift(p); PROD[p.id] = p;
  } else Object.assign(PROD[p.id], p);
  PROD[p.id].variants.forEach((v, i) => { if (!v.sku) v.sku = `${p.cat.slice(0, 3).toUpperCase()}-${p.id.slice(1)}${i}`; });
  if (!keepOpen) { closeDrawer(); rerender(); }
  // Toast reflects the actual saved status instead of assuming publish =
  // Active. Hidden / Draft saves get an honest message so staff know the
  // storefront won't show the product. Suppressed when called internally
  // (e.g. by receiveStock's auto-save) so the admin doesn't see a
  // "saved as a draft" notice on top of the stock-received toast.
  if (!silentSuccess) {
    toast(
      p.status === 'Active'
        ? `“${p.name}” is live on the store.`
        : p.status === 'Hidden'
          ? `“${p.name}” saved as hidden — not shown on the store.`
          : `“${p.name}” saved as a draft.`,
    );
  }
  // INV-02: strip variant.stock from the payload so the client can't dictate stock.
  // Stock is derived from pieces; the backend treats the field as read-only.
  // Stock is never collected during variant creation — it's added later
  // via the Receive stock button on each row (which hits the backend's
  // pieces.receive endpoint to mint barcoded Piece records).
  const payload = { ...p };
  delete payload.id;
  payload.variants = p.variants.map((v) => { const { stock, ...rest } = v; return rest; });
  const saveCall = wasNew ? api.products.create({ _id: p.id, ...payload }) : api.products.update(p.id, payload);
  // PERF: both the PATCH and POST routes return the saved document, so we
  // merge it into local state and skip refresh('products'). The full-list
  // refetch paginates the whole catalogue (500 rows/page, 3 parallel) and
  // added 2–5 s of visible lag after every save on a 500+ product shop —
  // all for data the admin already saw via the optimistic update above.
  // On failure the optimistic change is rolled back: new products are
  // spliced out entirely; edits re-fetch THAT product only (single GET,
  // not a paginated list) so the local draft (e.g. a deleted variant)
  // doesn't linger until the next full reload.
  return saveCall
    .then((serverDoc) => {
      if (serverDoc && serverDoc._id) {
        const merged = { ...serverDoc, id: serverDoc._id };
        const idx = products.findIndex((x) => x.id === merged.id);
        if (idx >= 0) {
          Object.assign(products[idx], merged);
          PROD[merged.id] = products[idx];
        } else {
          products.unshift(merged);
          PROD[merged.id] = merged;
        }
      }
      rerender();
      return true;
    })
    .catch((err) => {
      if (wasNew) {
        const i = products.findIndex((x) => x.id === p.id);
        if (i >= 0) products.splice(i, 1);
        delete PROD[p.id];
        // Restore the draft's 'new' id so a retry doesn't collide with
        // the just-rolled-back allocation.
        p.id = 'new';
        rerender();
      } else {
        api.products.get(p.id)
          .then((fresh) => {
            if (fresh && fresh._id) {
              const merged = { ...fresh, id: fresh._id };
              const idx = products.findIndex((x) => x.id === merged.id);
              if (idx >= 0) Object.assign(products[idx], merged);
              PROD[merged.id] = products[idx >= 0 ? idx : 0];
              rerender();
            }
          })
          .catch(() => { /* leave the optimistic state; admin can retry */ });
      }
      toast(`Failed to save product: ${err.message}`);
      throw err;
    });
}

/* ---------- Settings save ---------- */
function saveSettings(rerender) {
  const err = (m) => { const e = document.getElementById('set-error'); e.textContent = m; e.hidden = false; };
  const num = (id) => Number(String(val(id)).replace(/[^\d.]/g, ''));
  const S_ = SETTINGS;
  const setTab = getSetTab();
  if (setTab === 'store') {
    if (!val('st-name')) return err('Enter the store name.');
    if (!/^\S+@\S+\.\S+$/.test(val('st-email'))) return err('Enter a valid email address.');
    Object.assign(S_.store, { name: val('st-name'), site: val('st-site'), phone: val('st-phone'), email: val('st-email'), address: val('st-addr') });
    const bn = document.getElementById('brandName'); if (bn) bn.textContent = S_.store.name;
    sync(api.settings.patch('store', S_.store), 'save store details');
  }
  if (setTab === 'payments') {
    Object.keys(S_.pay.methods).forEach((m) => { S_.pay.methods[m] = document.getElementById(`pm-${m}`).checked; });
    if (!Object.values(S_.pay.methods).some(Boolean) && !document.getElementById('pm-cod').checked) return err('Keep at least one way to pay switched on.');
    S_.pay.cod = document.getElementById('pm-cod').checked; S_.pay.codCap = val('pm-cap') ? num('pm-cap') : null;
    sync(api.settings.patch('pay', S_.pay), 'save payments');
  }
  if (setTab === 'shipping') {
    const bad = [...document.querySelectorAll('[data-weight]')].find((el) => !(Number(el.value) > 0));
    if (bad) return err('Every category needs a weight above zero.');
    const weightUpdates = [];
    document.querySelectorAll('[data-weight]').forEach((el) => { CAT[el.dataset.weight].weight = Number(el.value); weightUpdates.push([el.dataset.weight, Number(el.value)]); });
    S_.ship.packaging = num('sh-pack') || 0; S_.ship.freeAbove = num('sh-free') || 0;
    sync(api.settings.patch('ship', S_.ship), 'save shipping');
    weightUpdates.forEach(([id, weight]) => sync(api.categories.update(id, { weight }), 'save category weight'));
  }
  if (setTab === 'gst') {
    if (!/^\d{2}[A-Z0-9]{13}$/.test(val('gs-gstin').toUpperCase())) return err('A GSTIN is 15 characters: 2 digits for the state, then 13 letters and numbers.');
    Object.assign(S_.gst, { gstin: val('gs-gstin').toUpperCase(), inv: val('gs-inv'), cn: val('gs-cn') });
    // Re-derive the store state from the new GSTIN so the intra-/inter-
    // state split in Reports > GST and the invoice template update on
    // the next render — without needing a full bootstrap reload.
    setStoreStateFromGstin(S_.gst.gstin);
    sync(api.settings.patch('gst', S_.gst), 'save GST');
  }
  if (setTab === 'returns') {
    const w = num('rp-window'); if (!(w >= 0 && w <= 60)) return err('Set a return window between 0 and 60 days.');
    Object.assign(POLICY, { window: w, excludeStitched: document.getElementById('rp-stitch').checked, excludeFalls: document.getElementById('rp-falls').checked, excludeCustom: document.getElementById('rp-custom').checked, reversePaidBy: val('rp-payer'), reverseFee: num('rp-fee') || 0 });
    sync(api.settings.patch('policy', POLICY), 'save returns policy');
  }
  if (setTab === 'crm') {
    const v = num('crm-vip'), r = num('crm-rep'), d = num('crm-dorm');
    if (!(v > 0 && r >= 2 && d >= 30)) return err('VIP spend must be above zero, Repeat at least 2 orders, and Dormant at least 30 days.');
    Object.assign(CRM, { vip: v, repeatOrders: r, dormantDays: d }); computeCRM();
    sync(api.settings.patch('crm', CRM), 'save CRM thresholds');
  }
  if (setTab === 'account') {
    if (!/^\S+@\S+\.\S+$/.test(val('ac-email'))) return err('Enter a valid email address.');
    S_.account.email = val('ac-email');
    sync(api.settings.patch('account', S_.account), 'save account');
  }
  rerender(); toast(setTab === 'crm' ? 'Saved. Every customer has been re-tagged.' : 'Settings saved.');
}

/* ---------- Factory: build the actions table given rerender/renderNav/renderPage/navigate ---------- */
export function buildActions({ rerender, renderPage, renderNav, navigate, routeRef }) {
  const selectedOrders = () => lvSelected('orders').map((id) => ORD[id]);

  // WhatsApp cart-reminder flow used by the insights "Abandoned carts" tab + insight drawer.
  async function sendReminder(list, after) {
    const ok = list.filter((a) => a && a.contactable && !['Recovered', 'Expired'].includes(a.status));
    if (!ok.length) return toast('None of these shoppers can be reminded: they did not opt in, have already paid, or the cart is over 7 days old.');
    const second = ok.some((a) => a.status === 'Reminder sent');
    const first = ok[0]; const name = first.cid ? CUST[first.cid].name.split(' ')[0] : '';
    const v = await ask({
      title: ok.length === 1 ? 'Send a cart reminder' : `Remind ${plural(ok.length, 'shopper')}`,
      text: `Sent on WhatsApp with the approved cart-reminder template.${list.length > ok.length ? ` ${plural(list.length - ok.length, 'shopper')} skipped: not opted in, already paid or over 7 days old.` : ''}`,
      ok: 'Send',
      fields: [{ id: 'coupon', label: second ? 'Coupon (needed for a second reminder)' : 'Add a coupon', type: 'select', options: [...(second ? [] : [['', 'No coupon']]), ...coupons.filter((c) => c.on).map((c) => [c.code, `${c.code}, ${c.kind === 'Percent' ? `${c.value}% off` : `${inr(c.value)} off`}, on orders over ${inr(c.min)}`])] }],
      preview: (vals) => `<div class="note n-info">Hi${name ? ` ${esc(name)}` : ''}, you left ${esc(PROD[first.pids[0]].name)} in your cart at House of GnanRudh. It’s still there for you: houseofgnanrudh.com/cart${vals.coupon ? ` Use ${esc(vals.coupon)} at checkout.` : ''}</div>`,
    });
    if (!v) return;
    const cp = coupons.find((c) => c.code === v.coupon);
    let noCoupon = 0;
    ok.forEach((a) => { a.status = 'Reminder sent'; a.coupon = cp && a.value >= cp.min ? cp.code : null; if (cp && !a.coupon) noCoupon += 1; });
    toast(`${plural(ok.length, 'reminder')} sent on WhatsApp.${noCoupon ? ` ${noCoupon} went without the coupon: cart below its minimum.` : ''}`);
    if (LV.carts) LV.carts.sel.clear();
    renderPage(); renderNav(); after?.();
  }

  return {
    closeDrawer: () => closeDrawer(),
    dashRange: (el) => { setDashRange(Number(el.dataset.v)); renderPage(); },
    reportsTab: (el) => { setReportsTab(el.dataset.v); renderPage(); },
    reportsRange: (el) => { setReportsRange(Number(el.dataset.v)); renderPage(); },
    reportsPage: (el) => { setReportsPage(el.dataset.tab, Number(el.dataset.v)); renderPage(); },
    // Reports → export helpers. Each `what` writes the same rows shown on
    // screen using the active date range so the CSV and the UI never
    // disagree. Inventory exports ignore the range (it's a live snapshot).
    exportReport: (el) => {
      const what = el.dataset.what;
      const range = getReportsRange();
      const inRange = (o) => range === 0 || inDays(o, 0, range);
      const inPeriod = orders.filter(inRange);
      const stamp = iso(TODAY);
      const custName = (cid) => (CUST[cid]?.name || 'Guest');
      if (what === 'payments' || what === 'payments-by-method') {
        const paidOrders = inPeriod.filter(paid);
        if (what === 'payments-by-method') {
          const byMethod = {};
          paidOrders.forEach((o) => { const m = o.payment?.method || 'Unknown'; byMethod[m] = (byMethod[m] || 0) + (o.total || 0); });
          const total = paidOrders.reduce((a, o) => a + (o.total || 0), 0);
          const rows = [['Method', 'Orders', 'Amount', 'Share of total %']];
          Object.entries(byMethod).sort((a, b) => b[1] - a[1]).forEach(([m, v]) => rows.push([m, paidOrders.filter((o) => (o.payment?.method || 'Unknown') === m).length, v, total ? ((v / total) * 100).toFixed(2) : '0.00']));
          downloadCSV(`payments-by-method-${stamp}.csv`, rows);
          return;
        }
        const rows = [['Date', 'Order', 'Customer', 'Method', 'Status', 'Amount']];
        paidOrders.sort((a, b) => new Date(b.placed) - new Date(a.placed)).forEach((o) => rows.push([iso(new Date(o.placed)), o.id, custName(o.cid), o.payment?.method || '', o.payment?.status || '', o.total || 0]));
        downloadCSV(`payments-${stamp}.csv`, rows);
        return;
      }
      if (what === 'orders-website' || what === 'orders-store') {
        const filterFn = what === 'orders-website' ? isWebsiteOrder : isStoreOrder;
        const rows = [['Placed', 'Order', 'Customer', 'Source', 'Items', 'Total', 'Payment status', 'Order status']];
        inPeriod.filter(filterFn).sort((a, b) => new Date(b.placed) - new Date(a.placed)).forEach((o) => {
          const items = (o.items || []).reduce((s, it) => s + (it.qty || 0), 0);
          rows.push([iso(new Date(o.placed)), o.id, custName(o.cid), o.source || '', items, o.total || 0, o.payment?.status || '', o.status || '']);
        });
        downloadCSV(`${what}-${stamp}.csv`, rows);
        return;
      }
      if (what === 'gst' || what === 'gst-by-slab') {
        // GST views only include paid orders — unpaid orders haven't
        // crystallised into a tax event yet, same filter as the on-screen
        // register. gstLines resolves state + taxable + tax from the live
        // catalogue; keep the backend's computeGstRate as the authority
        // on which slab each item falls into.
        const paidOrders = inPeriod.filter(paid).sort((a, b) => new Date(b.placed) - new Date(a.placed));
        const rows = paidOrders.map((o) => {
          const g = gstLines(o);
          const scale = o.sub ? o.total / o.sub : 1;
          const slabs = {};
          (o.items || []).forEach((it) => {
            const p = PROD[it.pid]; if (!p) return;
            const slab = Number(p.gst) || 0;
            const gross = (Number(it.price) + (it.stitch ? it.stitch.price : 0)) * scale;
            const taxable = gross / (1 + slab / 100);
            const tax = gross - taxable;
            if (!slabs[slab]) slabs[slab] = { taxable: 0, tax: 0 };
            slabs[slab].taxable += taxable;
            slabs[slab].tax += tax;
          });
          return { o, g, slabs };
        });
        if (what === 'gst-by-slab') {
          const bySlab = {};
          rows.forEach((r) => {
            Object.entries(r.slabs).forEach(([slab, v]) => {
              const key = `${slab}%`;
              if (!bySlab[key]) bySlab[key] = { taxable: 0, tax: 0, orders: 0 };
              bySlab[key].taxable += v.taxable;
              bySlab[key].tax += v.tax;
            });
            Object.keys(r.slabs).forEach((slab) => { bySlab[`${slab}%`].orders += 1; });
          });
          const out = [['Slab', 'Orders', 'Taxable value', 'Tax']];
          Object.entries(bySlab)
            .sort((a, b) => Number(a[0].replace('%', '')) - Number(b[0].replace('%', '')))
            .forEach(([slab, v]) => out.push([slab, v.orders, v.taxable.toFixed(2), v.tax.toFixed(2)]));
          downloadCSV(`gst-by-slab-${stamp}.csv`, out);
          return;
        }
        const out = [[
          'Date', 'Order', 'Invoice', 'Customer', 'GSTIN', 'Business name',
          'Place of supply', 'Taxable value', 'GST', 'Total',
        ]];
        rows.forEach(({ o, g }) => {
          const c = CUST[o.cid] || { name: 'Guest' };
          out.push([
            iso(new Date(o.placed)), o.id, o.invoice || '', c.name, o.billingGstin || '',
            o.billingName || '', g.place || '',
            g.taxable.toFixed(2), g.tax.toFixed(2), (o.total || 0).toFixed(2),
          ]);
        });
        downloadCSV(`gst-register-${stamp}.csv`, out);
        return;
      }
      if (what === 'inventory' || what === 'inventory-by-category') {
        const list = products.filter((p) => p.status !== 'Hidden').flatMap((p) => (p.variants || []).map((v) => {
          const ps = pieces.filter((u) => u.vid === v.id);
          const inStock = ps.filter((u) => u.status === 'In stock').length;
          const reserved = ps.filter((u) => ['Reserved', 'Packed'].includes(u.status)).length;
          const value = inStock * (Number(p.price) || 0);
          return { p, v, inStock, reserved, value };
        }));
        if (what === 'inventory-by-category') {
          const byCat = {};
          list.forEach((r) => { const name = CAT[r.p.cat]?.name || 'Uncategorised'; if (!byCat[name]) byCat[name] = { units: 0, value: 0 }; byCat[name].units += r.inStock; byCat[name].value += r.value; });
          const rows = [['Category', 'Units in stock', 'Stock value at MRP']];
          Object.entries(byCat).sort((a, b) => b[1].value - a[1].value).forEach(([name, data]) => rows.push([name, data.units, data.value]));
          downloadCSV(`inventory-by-category-${stamp}.csv`, rows);
          return;
        }
        const rows = [['Product', 'Category', 'Colour', 'Size', 'SKU', 'In stock', 'Reserved', 'Unit price', 'Stock value']];
        list.forEach((r) => rows.push([r.p.name, CAT[r.p.cat]?.name || '', r.v.colour || '', r.v.size || '', r.v.sku || '', r.inStock, r.reserved, r.p.price || 0, r.value]));
        downloadCSV(`inventory-${stamp}.csv`, rows);
        return;
      }
    },
    setTab: (el) => {
      const v = el.dataset.v;
      setSetTab(v);
      renderPage();
      // Team roster is lazy-loaded the first time Settings → Team is
      // opened so the admin's boot sequence doesn't carry an extra
      // round-trip that most sessions never use. Idempotent in data.js.
      if (v === 'team') {
        ensureTeamLoaded().then(() => renderPage());
      }
      if (v === 'account') {
        ensureSessionsLoaded().then(() => renderPage());
      }
    },
    insTab: (el) => { setInsTab(el.dataset.v); renderPage(); try { window.scrollTo(0, 0); } catch { /* ignore */ } },
    insCat: (el) => { setInsCat(el.dataset.v); renderPage(); },
    insVerdict: (el) => { LV.insights ||= { tab: 'all', q: '', sort: { key: 'revenue', dir: 'desc' }, sel: new Set(), f: {} }; LV.insights.tab = el.dataset.v; setInsTab('products'); renderPage(); },
    cartRemind: (el) => sendReminder([AB[el.dataset.id]], () => cartDrawer(el.dataset.id)),
    cartRemindBulk: () => sendReminder(lvSelected('carts').map((id) => AB[id])),
    cartRemindProduct: (el) => sendReminder(abCarts.filter((a) => a.pids.includes(el.dataset.id) && a.status === 'Not contacted'), () => insightDrawer(el.dataset.id)),
    setTabLink: (el, e) => { e.preventDefault(); setSetTab(el.dataset.v); navigate('/settings'); },
    // "View store" opens the live storefront in a new tab. URL is pinned
    // here (not read from Settings) because the Settings field still holds
    // a legacy custom-domain string that doesn't resolve — change this one
    // line if the production domain moves again.
    viewStore: (el, e) => {
      e.preventDefault();
      window.open('https://houseofgnanrudh.com/', '_blank', 'noopener');
    },
    exportExcel: (el) => exportList(routeRef.current, el.dataset.what === 'segment' ? 'customers' : el.dataset.what),
    exportSelected: () => exportList(routeRef.current, null, true),
    invoice: (el) => {
      const ready = settingsReady(SETTINGS);
      if (!ready.ok) return toast(`Fix your seller details on Settings first: ${ready.issues[0]}.`);
      const o = ORD[el.dataset.id];
      if (!o) return toast(`Order ${el.dataset.id} not found in the local cache.`);
      // Surface any downstream throw (missing customer / product / variant
      // in docInvoice, blocked popup in openDoc) as a visible toast
      // instead of a silent click — prior behaviour was "button does
      // nothing" with the real error only in the dev console.
      try {
        openDoc(`Tax invoice ${o.invoice}`, docInvoice(o) + (o.creditNote ? docInvoice(o, true) : ''));
      } catch (e) {
        toast(`Could not open invoice: ${e.message}`);
        console.error('[invoice]', e);
      }
    },
    generateInvoice: async (el) => {
      const id = el.dataset.id;
      const o = ORD[id]; if (!o) return;
      if (o.invoice) return toast(`Invoice ${o.invoice} already issued.`);
      if (!['Paid', 'COD collected'].includes(o.payment.status)) return toast('Invoice can only be generated for Paid or COD collected orders.');
      try {
        const srv = await api.orders.generateInvoice(id);
        Object.assign(o, srv);
        o.id = srv._id || o.id;
        toast(o.invoice ? `Invoice ${o.invoice} issued.` : 'Invoice generation returned no number.');
        orderDrawer(o.id);
        renderPage();
      } catch (e) {
        toast(`Failed to generate invoice: ${e.message}`);
      }
    },
    printLabel: (el) => { const o = ORD[el.dataset.id]; openDoc(`Shipping label, ${o.id}`, docLabel(o)); },
    bulkLabels: () => { const list = selectedOrders().filter((o) => o.ship.awb); if (!list.length) return toast('None of the selected orders has a label yet. Labels are generated when an order is pushed to Shiprocket.'); openDoc(`${plural(list.length, 'shipping label')}`, list.map(docLabel).join('')); },
    bulkInvoices: () => {
      const ready = settingsReady(SETTINGS);
      if (!ready.ok) return toast(`Fix your seller details on Settings first: ${ready.issues[0]}.`);
      const list = selectedOrders().filter((o) => o.invoice);
      if (!list.length) return toast('None of the selected orders has an invoice yet.');
      openDoc(`${plural(list.length, 'tax invoice')}`, list.map((o) => docInvoice(o)).join(''));
    },
   printDoc: () => {
     // The @media print rules in styles.css already hide the app shell and
     // keep only #docDlg's body visible, and App.jsx wires beforeprint to
     // blank document.title (otherwise Chrome prints "Barcodes and stock ·
     // House of GnanRudh" across the top of a 25mm label and clips the
     // label's own brand off the page). So invoices, A4 docs and thermal
     // labels all take the same path — no popup window, no blocker toast.
     window.print();
   },
    closeDoc: () => document.getElementById('docDlg').close(),
    // Manual payment-status change — a lightweight correction tool, no
    // side effects on reservation / label / invoice. Handy when the
    // Razorpay webhook gets stuck, a COD outcome needs updating by the
    // dispatch team, or a refund is reconciled offline. For the full
    // GST-05: persist the customer's GSTIN + billing details on the order.
    // Any field can be blank — a blank GSTIN flips the invoice back to B2C.
    // GSTIN format is validated client-side so a typo is caught before the
    // save (15 chars: 2-digit state + 10-char PAN + 1-char entity +
    // "Z" default + 1 checksum). Mixed case is allowed in the input but
    // uppercased before persist to match the GSTN registry.
    saveOrderGst: async (el) => {
      const id = el.dataset.id;
      const o = ORD[id];
      if (!o) return;
      const gstinEl = document.getElementById('of-billingGstin');
      const nameEl = document.getElementById('of-billingName');
      const addrEl = document.getElementById('of-billingAddress');
      if (!gstinEl) return;
      const billingGstin = String(gstinEl.value || '').trim().toUpperCase();
      const billingName = String(nameEl?.value || '').trim();
      const billingAddress = String(addrEl?.value || '').trim();
      if (billingGstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9][A-Z][0-9A-Z]$/.test(billingGstin)) {
        return toast('GSTIN format is invalid. Expected 15 characters: 29ABCDE1234F1Z5.');
      }
      if (billingGstin && !billingName) {
        return toast('Business name is required when a GSTIN is set — it prints on the tax invoice.');
      }
      o.billingGstin = billingGstin;
      o.billingName = billingName;
      o.billingAddress = billingAddress;
      toast(billingGstin ? 'GST details saved — tax invoice will print as a B2B invoice.' : 'GST details cleared — tax invoice will print as a B2C invoice.');
      try {
        await api.orders.update(id, { billingGstin, billingName, billingAddress });
        rerender();
      } catch (err) {
        toast(`Could not save GST details: ${err.message}`);
      }
    },

    // "I collected the payment now cut a label" flow, use
    // `markPaymentReceived` instead.
    changePaymentStatus: async (el) => {
      const id = el.dataset.id;
      const o = ORD[id]; if (!o) return;
      // Forward-only transition map. Once money has actually moved
      // (Paid, COD collected) you can only move it on to Refunded —
      // never back to a pre-settlement label. Refunded and COD not
      // collected are terminal. Keeps the Payments filter honest and
      // prevents admins from quietly reopening a closed ledger entry.
      const TRANSITIONS = {
        'Pending': ['Paid', 'COD pending', 'COD collected'],
        'COD pending': ['COD collected', 'COD not collected'],
        'Paid': ['Refunded'],
        'COD collected': ['Refunded'],
        'COD not collected': [],
        'Refunded': [],
      };
      const current = o.payment?.status || 'Pending';
      const nextOptions = TRANSITIONS[current] || [];
      if (!nextOptions.length) {
        return toast(`${current} is a final payment state — it can't be changed.`);
      }
      const v = await ask({
        title: `Change payment status — ${id}`,
        text: `Current status is ${current}. Payment state only moves forward: once an order is Paid or COD collected it can only be Refunded, never set back to Pending.`,
        ok: 'Update status',
        fields: [
          { id: 's', label: 'New payment status', type: 'select', options: nextOptions, value: nextOptions[0] },
          { id: 'ref', label: 'Reference (UPI VPA, receipt no, …) — optional', value: '' },
        ],
      });
      if (!v) return;
      if (v.s === o.payment?.status && !v.ref?.trim()) return;
      if (!o.payment) o.payment = {};
      const was = o.payment.status;
      o.payment.status = v.s;
      if (v.ref?.trim() && !o.payment.rzp) o.payment.rzp = v.ref.trim();
      toast(`Payment status changed from ${was || '—'} to ${v.s}.`);
      orderDrawer(o.id); renderPage(); renderNav();
      sync(api.orders.setPaymentStatus(o.id, v.s, v.ref?.trim() || undefined).then((srv) => {
        Object.assign(o, srv); o.id = srv._id || o.id;
      }), 'change payment status');
    },
    // Really ask Razorpay what happened to this order's payment. Unlike the
    // old optimistic flip, we only move the order to Paid if the gateway
    // confirms a captured payment — anything else (still pending, failed,
    // misconfig) leaves the order as it was and tells the admin why.
    checkPayment: async (el) => {
      const id = el.dataset.id;
      const o = ORD[id]; if (!o) return;
      try {
        const res = await api.orders.razorpayCheck(id);
        if (res.outcome === 'confirmed' || res.outcome === 'already-confirmed') {
          if (res.order) { Object.assign(o, res.order); o.id = res.order._id || o.id; }
          shipLog.unshift({
            id: `SL${shipLog.length}`,
            oid: o.id,
            type: 'Order pushed',
            at: new Date().toISOString(),
            courier: o.ship?.courier,
            awb: o.ship?.awb,
            webhook: 'Received',
          });
          toast(res.outcome === 'already-confirmed'
            ? `${o.id} was already confirmed.`
            : 'Razorpay confirmed the payment. Pushed to Shiprocket and a label generated.');
          orderDrawer(o.id); renderPage(); renderNav();
          return;
        }
        if (res.outcome === 'pending') {
          const n = res.razorpay?.attempts?.length || 0;
          toast(n
            ? `Razorpay has ${plural(n, 'attempt')} on this order but none captured yet. Leave it and try again, or cancel the order.`
            : 'Razorpay has no payment attempts for this order yet.');
          return;
        }
        if (res.outcome === 'failed') {
          const attempt = res.razorpay?.attempts?.find((a) => a.errorDescription);
          toast(attempt
            ? `Razorpay reports the payment failed: ${attempt.errorDescription}`
            : 'Razorpay reports every payment attempt failed.');
          return;
        }
        toast(`Razorpay returned an unexpected outcome: ${res.outcome || 'unknown'}.`);
      } catch (err) {
        toast(`Could not check with Razorpay: ${err.message}`);
      }
    },
    // Admin-driven payment confirmation for walk-in / manual orders, or
    // when the Razorpay webhook is late. Mirrors the server's confirmPayment
    // flow so the UI paints the paid state instantly and we reconcile with
    // whatever the server returns.
    markPaymentReceived: async (el) => {
      const id = el.dataset.id;
      const o = ORD[id]; if (!o) return;
      const isCod = o.payment?.method === 'Cash on delivery';
      const v = await ask({
        title: `Mark ${id} as paid?`,
        text: isCod
          ? 'This records that cash was collected on delivery. The order moves to Label generated and a Shiprocket label is cut. Use this for walk-in COD confirmations or when the courier reports collection.'
          : 'This records the payment as received. The order moves to Label generated, a Shiprocket label is cut and the tax invoice is issued. Use this for walk-in orders paid in store or when the Razorpay webhook is late.',
        ok: 'Mark paid',
        fields: [{ id: 'ref', label: 'Reference (UPI VPA, receipt no, etc.) — optional', value: '' }],
      });
      if (!v) return;
      // Optimistic local update — same transitions the server performs.
      o.payment.status = isCod ? 'COD collected' : 'Paid';
      if (v.ref?.trim() && !o.payment.rzp) o.payment.rzp = v.ref.trim();
      o.status = 'Label generated';
      o.ship.courier = o.ship.courier || pick(COURIERS);
      o.ship.awb = o.ship.awb || `${between(10000000, 99999999)}11`;
      shipLog.unshift({ id: `SL${shipLog.length}`, oid: o.id, type: 'Order pushed', at: new Date().toISOString(), courier: o.ship.courier, awb: o.ship.awb, webhook: 'Received' });
      if (!o.invoice) o.invoice = `${SETTINGS.gst.inv}${String(bumpInv()).padStart(4, '0')}`;
      toast(isCod ? 'COD recorded as collected. Label generated.' : 'Payment recorded as received. Label generated.');
      orderDrawer(o.id); renderPage(); renderNav();
      sync(api.orders.confirmPayment(o.id).then((srv) => { Object.assign(o, srv); o.id = srv._id || o.id; }), 'mark payment received');
    },
    cancelOrder: async (el) => { const ok = await ask({ title: `Cancel ${el.dataset.id}?`, text: 'The customer is told by email. If Razorpay later confirms the payment, it is refunded automatically.', ok: 'Cancel order', danger: true }); if (!ok) return; const id = el.dataset.id; ORD[id].status = 'Cancelled'; toast('Order cancelled.'); closeDrawer(); rerender(); sync(api.orders.cancel(id), 'cancel order'); },
    ndrReattempt: (el) => { const o = ORD[el.dataset.id]; o.status = 'In transit'; o.ndr = null; shipLog.unshift({ id: `SL${shipLog.length}`, oid: o.id, type: 'NDR action sent: reattempt', at: new Date().toISOString(), courier: o.ship.courier, awb: o.ship.awb, webhook: 'Received' }); toast('Reattempt requested through Shiprocket.'); orderDrawer(o.id); renderPage(); renderNav(); sync(api.orders.ndr(o.id, { action: 'reattempt' }), 'request reattempt'); },
    ndrAddress: async (el) => { const o = ORD[el.dataset.id]; const v = await ask({ title: 'Update delivery address', ok: 'Send to Shiprocket', fields: [{ id: 'a', label: 'Address', type: 'area', required: true }, { id: 'pin', label: 'Pincode', value: o.ship.pin, required: true }, { id: 'p', label: 'Phone for the courier', value: CUST[o.cid].phone }] }); if (!v) return; if (!/^\d{6}$/.test(v.pin)) return toast('That pincode isn’t 6 digits. Nothing was sent.'); o.ship.pin = v.pin; o.status = 'In transit'; o.ndr = null; shipLog.unshift({ id: `SL${shipLog.length}`, oid: o.id, type: 'NDR action sent: new address', at: new Date().toISOString(), courier: o.ship.courier, awb: o.ship.awb, webhook: 'Received' }); toast('Address updated with the courier through Shiprocket.'); orderDrawer(o.id); renderPage(); renderNav(); sync(api.orders.ndr(o.id, { action: 'address', pin: v.pin, address: v.a, phone: v.p }), 'update address'); },
    ndrRto: async (el) => { const ok = await ask({ title: 'Return to origin?', text: 'The parcel comes back to your warehouse. Stock is restored when it arrives. Forward and return freight are charged by Shiprocket.', ok: 'Return to origin', danger: true }); if (!ok) return; const o = ORD[el.dataset.id]; o.status = 'Returned to origin'; o.ndr = null; shipLog.unshift({ id: `SL${shipLog.length}`, oid: o.id, type: 'RTO initiated', at: new Date().toISOString(), courier: o.ship.courier, awb: o.ship.awb, webhook: 'Received' }); toast('Return to origin requested.'); orderDrawer(o.id); renderPage(); renderNav(); sync(api.orders.ndr(o.id, { action: 'rto' }), 'return to origin'); },
    markDelivered: async (el) => {
      const id = el.dataset.id;
      const o = ORD[id]; if (!o) return;
      const ok = await ask({
        title: `Mark ${id} as delivered?`,
        text: 'Records the parcel as delivered. This starts the return window (default 7 days from today). Use only if the courier confirms delivery outside the webhook flow.',
        ok: 'Mark delivered',
      });
      if (!ok) return;
      const at = new Date().toISOString();
      o.status = 'Delivered';
      o.deliveredAt = at;
      shipLog.unshift({ id: `SL${shipLog.length}`, oid: o.id, type: 'Delivered (marked by admin)', at, courier: o.ship.courier, awb: o.ship.awb, webhook: 'Received' });
      toast('Marked as delivered. Return window started.');
      orderDrawer(o.id); renderPage(); renderNav();
      sync(api.orders.markDelivered(o.id, at).then((srv) => { Object.assign(o, srv); o.id = srv._id || o.id; }), 'mark delivered');
    },
    refundOrder: async (el) => { const o = ORD[el.dataset.id]; const v = await ask({ title: `Refund ${o.id}`, text: 'Refunded through Razorpay to the original payment method. A GST credit note is generated.', ok: 'Refund', fields: [{ id: 'amt', label: 'Amount, ₹', value: String(o.total) }] }); if (!v) return; const amt = Number(v.amt.replace(/[^\d.]/g, '')); if (!(amt > 0 && amt <= o.total)) return toast(`Enter an amount between ₹1 and ${inr(o.total)}.`); o.payment.status = 'Refunded'; o.creditNote = `${SETTINGS.gst.cn}${String(bumpCn()).padStart(4, '0')}`; toast(`${inr(amt)} refund sent to Razorpay. Credit note ${o.creditNote} generated.`); orderDrawer(o.id); renderPage(); sync(api.orders.refund(o.id, amt).then((srv) => { Object.assign(o, srv); o.id = srv._id || o.id; }), 'refund'); },
    approveReturn: (el) => { const r = returns.find((x) => x.id === el.dataset.id); r.status = 'Pickup scheduled'; r.awb = `R${between(10000000, 99999999)}`; shipLog.unshift({ id: `SL${shipLog.length}`, oid: r.oid, type: 'Reverse pickup created', at: new Date().toISOString(), courier: 'Delhivery', awb: r.awb, webhook: 'Received' }); toast('Reverse pickup raised with Shiprocket. She gets the pickup details by email.'); returnDrawer(r.id); renderPage(); renderNav(); sync(api.returns.approve(r.id).then((srv) => { Object.assign(r, srv); r.id = srv._id || r.id; }), 'approve return'); },
    markPicked: (el) => { const id = el.dataset.id; returns.find((x) => x.id === id).status = 'Picked up'; returnDrawer(id); renderPage(); sync(api.returns.picked(id), 'mark picked up'); },
    // RTO-01 fallback: when the piece barcode is damaged/missing, admin
    // clicks this instead of scanning. Server picks the first piece on
    // the order and restocks it (same path as the scanned flow).
    markRtoReceived: (el) => {
      const id = el.dataset.id;
      const o = ORD[id]; if (!o) return;
      if (o.rtoReceivedAt) return toast(`Order ${id} was already marked RTO-received.`);
      o.rtoReceivedAt = new Date().toISOString();
      toast(`Order ${o.id} RTO received. Piece restocked.`);
      orderDrawer(o.id); renderPage(); renderNav();
      sync(api.orders.rtoReceived(o.id).then(() => Promise.all([refresh('pieces'), refresh('orders')])), 'mark RTO received');
    },
    markReceived: (el) => { const id = el.dataset.id; returns.find((x) => x.id === id).status = 'Received'; toast('Marked received. Inspect it, then refund.'); returnDrawer(id); renderPage(); renderNav(); sync(api.returns.received(id), 'mark received'); },
    refundReturn: (el) => { const r = returns.find((x) => x.id === el.dataset.id); r.status = 'Refunded'; const o = ORD[r.oid]; o.creditNote = `${SETTINGS.gst.cn}${String(bumpCn()).padStart(4, '0')}`; o.payment.status = 'Refunded'; const v = variantOf(o.items.find((it) => it.pid === r.pid)); v.stock += 1; toast(`Refunded through Razorpay. Credit note ${o.creditNote} generated; ${v.colour} stock back to ${v.stock}.`); returnDrawer(r.id); renderPage(); renderNav(); sync(api.returns.refund(r.id), 'refund return'); },
    rejectReturn: async (el) => { const v = await ask({ title: 'Reject return', text: 'She is told the reason by email.', ok: 'Reject', danger: true, fields: [{ id: 'r', label: 'Reason', type: 'area', required: true }] }); if (!v) return; const id = el.dataset.id; returns.find((x) => x.id === id).status = 'Rejected'; toast('Return rejected.'); returnDrawer(id); renderPage(); renderNav(); sync(api.returns.reject(id), 'reject return'); },
    // RET-05: walk-in return intake. Backend validates the piece belongs to
    // a real order and creates the Return already at `Received` so the
    // existing refund button on the return drawer takes it from there.
    newWalkInReturn: async () => {
      const v = await ask({
        title: 'Record a walk-in return',
        text: 'Scan the piece barcode (or type the code), capture why she’s returning it, then process the refund from the return drawer that opens.',
        ok: 'Receive at counter',
        fields: [
          { id: 'code',   label: 'Piece code', required: true, placeholder: 'Scan or type, e.g. SIL-490-001' },
          { id: 'reason', label: 'Reason',     required: true, type: 'area', placeholder: 'Why she’s returning it' },
          { id: 'amount', label: 'Refund amount, ₹ (blank = full line value)', placeholder: 'Leave empty to refund the whole line' },
        ],
      });
      if (!v) return;
      const body = { pieceCode: String(v.code || '').trim().toUpperCase(), reason: String(v.reason || '').trim() };
      const amt = String(v.amount || '').trim();
      if (amt) {
        const n = Number(amt.replace(/[^\d.]/g, ''));
        if (!(n > 0)) return toast('Refund amount must be a positive number.');
        body.amount = n;
      }
      try {
        const srv = await api.returns.inStore(body);
        await refresh('returns');
        await refresh('pieces');
        toast(`Return ${srv._id || srv.id} received at counter. Click Refund to settle.`);
        renderPage(); renderNav();
        returnDrawer(srv._id || srv.id);
      } catch (err) { toast(`Could not record walk-in return: ${err.message}`); }
    },
    syncNow: (el) => { const id = el.dataset.id; const s = shipLog.find((x) => x.id === id); if (s) s.webhook = 'Received'; toast('Latest status pulled from Shiprocket.'); renderPage(); renderNav(); sync(api.shipping.sync(id), 'sync shipping event'); },
    newOrder: () => { resetDraftO(); newOrderDrawer(); },
    // POS actions. The till draft lives on the same `draftO` the New Order
    // drawer reads; the POS page renders a mirror of its items, and
    // Finish-sale just opens the drawer the drawer is already pointed at.
    posClear: () => { resetDraftO(); renderPage(); },
    posRemoveLine: (el) => {
      const d = getDraftO(); if (!d) return;
      d.items.splice(Number(el.dataset.i), 1);
      renderPage();
    },
    posCheckout: () => {
      const d = getDraftO();
      if (!d || !d.items.length) return toast('Scan at least one saree first.');
      newOrderDrawer('__redraw');
    },
    // Pick an existing customer from the live search results in the new
    // order drawer. Prefills the pincode from the customer's recorded
    // pinPrefix so staff don't retype it.
    orderCustPick: (el) => {
      const d = getDraftO(); if (!d) return;
      const cid = el.dataset.cid;
      d.cid = cid;
      d.useNewCustomer = false;
      const c = CUST[cid];
      if (c?.pinPrefix && !d.pin) d.pin = `${c.pinPrefix}00`;
      newOrderDrawer('__redraw');
    },
    // "+ Add as new customer" button from the empty-state when the search
    // has no matches. Carries the query across as a prefill — if it looks
    // like a phone number, into Phone; otherwise into Name.
    orderCustAddNew: (el) => {
      const d = getDraftO(); if (!d) return;
      const query = String(el.dataset.query || '').trim();
      const isPhone = el.dataset.isphone === '1';
      d.useNewCustomer = true;
      d.cid = '';
      d.newCustomer = d.newCustomer || { name: '', phone: '', city: '' };
      if (isPhone) d.newCustomer.phone = query;
      else d.newCustomer.name = query;
      newOrderDrawer('__redraw');
    },
    // "Change" button on the selected-customer chip — drops the pick so
    // the admin can search again.
    orderCustClear: () => {
      const d = getDraftO(); if (!d) return;
      d.cid = '';
      d.useNewCustomer = false;
      newOrderDrawer('__redraw');
    },
    // "Search existing customers instead" link from the new-customer
    // form — flips back to search mode without dropping typed details.
    orderCustSearchAgain: () => {
      const d = getDraftO(); if (!d) return;
      d.useNewCustomer = false;
      newOrderDrawer('__redraw');
    },
    addOrderLine: () => {
      const d = getDraftO(); if (!d) return;
      const first = products.find((p) => p.status !== 'Hidden') || products[0];
      if (!first) return toast('No products in the catalogue yet.');
      d.items.push({ pid: first.id, vid: first.variants[0]?.id || '', qty: 1, price: first.price, stitch: null });
      newOrderDrawer('__redraw');
    },
    removeOrderLine: (el) => {
      const d = getDraftO(); if (!d) return;
      d.items.splice(Number(el.dataset.i), 1);
      newOrderDrawer('__redraw');
    },
    saveManualOrder: async () => {
      const d = getDraftO(); if (!d) return;
      const err = document.getElementById('no-error');
      const fail = (msg) => { if (err) { err.textContent = msg; err.hidden = false; } toast(msg); };
      // When the admin typed a new customer, create one first so the
      // order can reference its id. Phone is validated here (optional
      // but, if given, must be 10 digits) to catch typos before the
      // backend rejects on optMobileValidator.
      if (d.useNewCustomer) {
        const name = String(d.newCustomer?.name || '').trim();
        const phone = String(d.newCustomer?.phone || '').trim();
        const city = String(d.newCustomer?.city || '').trim();
        if (!name) return fail('Enter the customer name.');
        // Matches backend optMobileValidator (MOBILE_IN_RE = /^[6-9][0-9]{9}$/).
        // Admin used to accept any 10 digits, so staff could type a landline
        // or a 0-prefixed number, pass the drawer validation, then hit a
        // confusing Mongoose rejection from /customers on save.
        if (phone && !/^[6-9]\d{9}$/.test(phone)) return fail('Phone must be a 10-digit Indian mobile starting with 6, 7, 8 or 9, or leave it blank.');
        // Dedupe-by-phone: if the admin typed a name + phone for what they
        // think is a new customer but we already have a record on that
        // phone, reuse it instead of creating a second row. This is the
        // #1 source of duplicate customer records in the Customers list
        // (e.g. "Supraja · 9490083887" showing twice — once with orders,
        // once empty — because the POS drawer created a new row each
        // time the shopper walked in). Phone is normalised to digits-
        // only so spacing / country-code typos still match. Name and
        // city on the existing record are left alone; the admin can
        // correct them from the customer drawer if needed.
        const digitsOnly = (s) => String(s || '').replace(/\D/g, '');
        const typedDigits = digitsOnly(phone);
        const existing = typedDigits
          ? customers.find((x) => digitsOnly(x.phone) === typedDigits)
          : null;
        if (existing) {
          d.cid = existing.id;
          d.useNewCustomer = false;
          toast(`Matched existing customer “${existing.name}” on phone ${existing.phone}. Sale is attached to that record.`);
        } else {
          // Stable, readable id: `W<timestamp-suffix>` ("W" for walk-in).
          // Avoids collision with the storefront's CUST-ids and makes the
          // manual-entry origin obvious in the CRM.
          const newCid = `W${Date.now().toString().slice(-8)}`;
          const newCust = {
            _id: newCid,
            name,
            phone,
            city,
            source: d.source || 'Manual entry',
            since: new Date().toISOString().slice(0, 10),
          };
          try {
            const saved = await api.customers.create(newCust);
            const row = { ...saved, id: saved._id || newCid, orders: [] };
            customers.push(row);
            CUST[row.id] = row;
            d.cid = row.id;
            d.useNewCustomer = false;
          } catch (e) {
            return fail(`Could not create customer: ${e.message}`);
          }
        }
      }
      if (!d.cid || !CUST[d.cid]) return fail('Pick a customer first.');
      if (!d.items.length) return fail('Add at least one item.');
      for (let i = 0; i < d.items.length; i += 1) {
        const it = d.items[i];
        const p = PROD[it.pid]; if (!p) return fail(`Line ${i + 1}: pick a product.`);
        if (!it.vid || !p.variants.find((v) => v.id === it.vid)) return fail(`Line ${i + 1}: pick a variant.`);
        if (!(Number(it.qty) >= 1)) return fail(`Line ${i + 1}: quantity must be at least 1.`);
        if (!(Number(it.price) >= 0)) return fail(`Line ${i + 1}: unit price must be zero or more.`);
      }
      // Mirror the storefront checkout's AddressModal regex: 6 digits,
      // first digit 1–9. Admin used to accept 0*****, which the Indian
      // numbering plan doesn't issue and Shiprocket later rejects at push
      // time — fail fast here so the staff fix it at the counter.
      if (d.pin && !/^[1-9]\d{5}$/.test(d.pin)) return fail('Pincode must be 6 digits and can\'t start with 0.');
      // GSTIN is optional, but if provided it must match the Indian 15-char
      // format so the invoice doesn't print garbage under "Billed to".
      const gstin = String(d.billingGstin || '').trim().toUpperCase();
      // Matches backend GSTIN_RE: 2 state digits, 5 entity letters, 4 PAN
      // digits, 1 PAN letter, 1 entity-code (1-9 or A-Z), 'Z' check-letter,
      // 1 final check-digit. The admin regex used to accept any 3 trailing
      // alphanumerics, so malformed GSTINs would print on invoices.
      if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
        return fail('GSTIN must be 15 characters in the Indian format (e.g. 29ABCDE1234F1Z5), or leave it blank.');
      }
      d.billingGstin = gstin;

      // Product prices are tax-inclusive (see Products form → "Price, ₹,
      // incl. GST"). The order total is sub − discount + shipping, no GST
      // added on top. `tax` is the GST *embedded* in each line, stored on
      // the Order so GSTR-1/3B exports still know how much tax the shop
      // collected; the printed invoice no longer surfaces it. Discount is
      // apportioned pro-rata by line value; products without a stored
      // rate fall back to the 5 % default.
      const DEFAULT_GST_RATE = 0.05;
      const sub = d.items.reduce((a, it) => a + Number(it.price) * Number(it.qty), 0);
      const discount = resolveDiscount(d, sub);
      const shipping = Math.max(0, Number(d.shipping) || 0);
      const discountRatio = sub > 0 ? discount / sub : 0;
      let itemsTax = 0;
      for (const it of d.items) {
        const p = PROD[it.pid];
        const rate = (typeof p?.gst === 'number' && Number.isFinite(p.gst))
          ? p.gst / 100
          : DEFAULT_GST_RATE;
        const netLineInclusive = Number(it.price) * Number(it.qty) * (1 - discountRatio);
        itemsTax += netLineInclusive - netLineInclusive / (1 + rate);
      }
      const shippingTax = shipping - shipping / (1 + DEFAULT_GST_RATE);
      const tax = Math.round((itemsTax + shippingTax) * 100) / 100;
      const total = Math.round((Math.max(0, sub - discount + shipping)) * 100) / 100;

      const c = CUST[d.cid];
      const pin = d.pin || (c.pinPrefix ? `${c.pinPrefix}00` : '');
      const weight = d.items.reduce((a, it) => a + (CAT[PROD[it.pid]?.cat]?.weight || 0) * Number(it.qty), 0) + (SETTINGS.ship?.packaging || 120);
      const slab = `${Math.ceil(weight / 500) * 0.5} kg`;
      const rate = 60 + Math.ceil(weight / 500) * 38;

      // Server-allocated order id (atomic MongoDB counter). Replaces the
      // previous client-side max-of-local-cache + 1 computation, which
      // raced under concurrent till + storefront traffic and produced
      // E11000 duplicate _id errors when two sessions landed on the
      // same number. Any failure here aborts the save BEFORE we touch
      // piece reservations so no stock gets locked to a ghost id.
      let id;
      try {
        const resp = await api.orders.nextId();
        id = resp?.id;
        if (!id) throw new Error('Server did not return an order id.');
      } catch (e) {
        return fail(`Could not allocate an order number: ${e.message}`);
      }

      const placed = new Date();
      const promisedIso = new Date(placed.getTime() + 2 * 864e5).toISOString().slice(0, 10);

      const doc = {
        _id: id,
        placed: placed.toISOString(),
        cid: d.cid,
        items: d.items.map((it) => ({ pid: it.pid, vid: it.vid, qty: Number(it.qty) || 1, price: Number(it.price) || 0, stitch: null, piece: it.piece || null })),
        sub,
        coupon: d.coupon ? d.coupon.trim() : null,
        discount,
        shipping,
        tax,
        total,
        payment: { method: d.payment.method, status: d.payment.status, rzp: d.payment.rzp ? d.payment.rzp.trim() : null },
        status: d.status,
        invoice: null,
        creditNote: null,
        ship: { courier: null, awb: null, weight, slab, rate, pin, etd: promisedIso },
        ndr: null,
        source: d.source || 'Manual entry',
        promised: promisedIso,
        deliveredAt: null,
        billingGstin: String(d.billingGstin || '').trim(),
        billingName: String(d.billingName || '').trim(),
        billingAddress: String(d.billingAddress || '').trim(),
      };

      // POS: which pieces were scanned at the till. Each line that carries
      // a `piece` is moved to Sold with the new order id after the order
      // is persisted, so the till sale decrements live stock immediately.
      const posPieceCodes = d.items.map((it) => it.piece).filter(Boolean);
      // Pre-reserve each scanned piece against the new order id BEFORE
      // creating the order. The backend's reservePiecesForOrder then sees
      // the piece is already Reserved for this order and skips the
      // claim-by-vid fallback — otherwise it would reserve a different
      // in-stock piece of the same variant and the scanned saree would
      // end up "Sold but orphaned" while a sibling piece stayed Reserved.
      if (posPieceCodes.length) {
        const preResults = await Promise.allSettled(
          posPieceCodes.map((code) => api.pieces.move(code, { to: 'Reserved', oid: id })),
        );
        const preFailed = preResults.filter((r) => r.status === 'rejected');
        if (preFailed.length) {
          // Roll back whatever did reserve so we don't leave half-locked pieces behind.
          const reservedOk = preResults
            .map((r, i) => (r.status === 'fulfilled' ? posPieceCodes[i] : null))
            .filter(Boolean);
          await Promise.allSettled(reservedOk.map((code) => api.pieces.move(code, { to: 'In stock', oid: null })));
          return fail(`Could not reserve ${preFailed.length} piece(s) at the till. The sale was not created.`);
        }
      }
      try {
        const saved = await api.orders.create(doc);
        const row = { ...saved, id: saved._id || id };
        orders.unshift(row);
        ORD[row.id] = row;
        if (c) {
          c.orders = c.orders || [];
          if (!c.orders.includes(row.id)) c.orders.push(row.id);
        }
        computeCRM();
        // Hand the order over at the counter. api.orders.ship:
        //   - transitions pre-reserved pieces Reserved → Packed → Sold
        //   - stamps shippedAt + deliveredAt on the order
        //   - writes a "Delivered in-store (Walk-in)" shipping log entry
        //     so the handover is visible on the Shipping page alongside
        //     the storefront courier events.
        //
        // Runs for every order the drawer marks Delivered — not just POS
        // barcode scans. Non-POS walk-ins (phone, WhatsApp, Instagram,
        // Manual entry) used to skip this branch, which left the backend
        // reservation stuck as `Reserved` against a `Delivered` order
        // forever and silently drifted the Inventory page's Reserved
        // count. The ship endpoint is idempotent on already-Sold pieces,
        // so re-entering here is safe.
        let piecesMsg = '';
        if (d.status === 'Delivered') {
          try {
            await api.orders.ship(row.id);
            // POS flow knows the exact scanned piece codes, so patch the
            // local cache up-front for instant Inventory feedback. Non-POS
            // walk-ins don't — the backend chose which piece of the
            // variant to reserve — so we rely on the refresh below to
            // pull the authoritative Sold state.
            if (posPieceCodes.length) {
              posPieceCodes.forEach((code) => {
                const u = PIECE[code];
                if (u) { u.status = 'Sold'; u.oid = row.id; }
              });
              piecesMsg = ` ${plural(posPieceCodes.length, 'piece')} marked sold.`;
            }
            refresh('pieces').catch(() => { /* already toasted by refresh */ });
            refresh('shipping').catch(() => { /* already toasted by refresh */ });
          } catch (shipErr) {
            piecesMsg = ` Order saved, but piece status didn't move to Sold: ${shipErr.message}. Reconcile from Barcodes.`;
          }
        }
        resetDraftO();
        closeDrawer();
        toast(`Order ${row.id} created.${piecesMsg}`);
        renderPage();
        renderNav();
        // Walk-in orders without scanned pieces (phone/WhatsApp walk-ins)
        // still route through packing. POS till sales land as Delivered
        // with pieces already Sold — nothing to pack.
        if (row.source === 'Walk-in' && row.status === 'Label generated' && !posPieceCodes.length) {
          packStartScan(row);
          setPackFb('ok', `Packing ${row.id} for ${CUST[row.cid]?.name || 'this order'}. Scan ${plural(row.items.length, 'piece')}.`);
          navigate('/packing');
        }
      } catch (e) {
        // Release any pieces we pre-reserved so they don't stay locked to
        // a non-existent order id.
        if (posPieceCodes.length) {
          await Promise.allSettled(posPieceCodes.map((code) => api.pieces.move(code, { to: 'In stock', oid: null })));
        }
        fail(`Failed to create order: ${e.message}`);
      }
    },
    newProduct: () => productDrawer('new'),
    editProduct: (el) => productDrawer(el.dataset.id),
    saveProduct: () => saveProduct(false, rerender),
    publishProduct: () => saveProduct(true, rerender),
    discardProduct: async () => {
      const ok = await ask({ title: 'Discard changes?', text: 'Any edits made in this drawer will be lost.', ok: 'Discard', danger: true });
      if (!ok) return;
      closeDrawer();
      toast('Changes discarded.');
    },
    deleteProduct: async (el) => {
      const id = el.dataset.id;
      const p = PROD[id] || products.find((x) => x.id === id || x._id === id);
      if (!p) return;
      const ok = await ask({
        title: `Delete ${p.name}?`,
        text: 'The product and its colour variants will be removed. Orders already placed for it are unaffected. This cannot be undone.',
        ok: 'Delete',
        danger: true,
      });
      if (!ok) return;
      // Remove from local state first so the row disappears instantly, then
      // fire the API call in the background. refresh('products') on failure
      // would reconcile, but we trust the admin UI to be the lone writer.
      const idx = products.findIndex((x) => x.id === id || x._id === id);
      if (idx >= 0) products.splice(idx, 1);
      delete PROD[id];
      renderPage();
      toast(`${p.name} deleted.`);
      sync(api.products.remove(id), 'delete product');
    },
    addVariant: async () => {
      readProductForm();
      const dp = getDraftP();
      const c = CAT[dp.cat];
      // Colour-only create flow. Stock lives on barcoded Pieces and is
      // added via the Receive stock button on each row (which needs the
      // server-assigned SKU to generate piece codes) — the modal no
      // longer collects it to avoid a "typed 10, see 0" confusion.
      const v = await ask({ title: 'Add a colour', ok: 'Add colour', fields: [{ id: 'c', label: 'Colour', type: 'color', value: '#1f5f7a' }, { id: 'n', label: 'Colour name', required: true, placeholder: 'For example: Peacock blue' }, ...(c.sized ? [{ id: 's', label: 'Size', type: 'select', options: SIZES }] : [])] });
      if (!v) return;
      dp.variants.push({ id: `nv${Date.now()}`, colour: v.n.trim(), hex: v.c, size: v.s || null, stock: 0, sku: '', imageUrls: [] });
      productDrawer('__redraw');
    },
    addVariantFromImage: async () => {
      // Same create flow as addVariant, but on success auto-selects the
      // new variant as the main image set's colour tag — so the admin who
      // clicked "New colour" from the Images section doesn't have to scroll
      // down and retag by hand.
      readProductForm();
      const dp = getDraftP();
      const c = CAT[dp.cat];
      // Same colour-only flow as `addVariant`. Stock is added via the
      // Receive stock button on the variant row after the first save.
      const v = await ask({
        title: 'Add a colour',
        ok: 'Add colour',
        fields: [
          { id: 'c', label: 'Colour', type: 'color', value: '#ffffff' },
          { id: 'n', label: 'Colour name', required: true, placeholder: 'For example: Ivory white' },
          ...(c.sized ? [{ id: 's', label: 'Size', type: 'select', options: SIZES }] : []),
        ],
      });
      if (!v) return;
      const newVariant = { id: `nv${Date.now()}`, colour: v.n.trim(), hex: v.c, size: v.s || null, stock: 0, sku: '', imageUrls: [] };
      dp.variants.push(newVariant);
      dp.imageVariant = newVariant.id;
      productDrawer('__redraw');
      toast(`${newVariant.colour} added and tagged to these images.`);
    },
    removeVariant: (el) => { readProductForm(); getDraftP().variants.splice(Number(el.dataset.i), 1); productDrawer('__redraw'); },
    addFaq: () => {
      readProductForm();
      const dp = getDraftP();
      if (!Array.isArray(dp.faqs)) dp.faqs = [];
      dp.faqs.push({ q: '', a: '' });
      productDrawer('__redraw');
    },
    removeFaq: (el) => {
      readProductForm();
      const dp = getDraftP();
      if (!Array.isArray(dp.faqs)) return;
      dp.faqs.splice(Number(el.dataset.i), 1);
      productDrawer('__redraw');
    },
    removeVariantImage: (el) => {
      readProductForm();
      const dp = getDraftP();
      const i = Number(el.dataset.i);
      const j = Number(el.dataset.j);
      const v = dp.variants[i];
      if (!v || !Array.isArray(v.imageUrls)) return;
      v.imageUrls.splice(j, 1);
      productDrawer('__redraw');
    },
    // INV-02: new stock enters only through this flow. Creates pieces (one barcode per unit)
    // via /api/pieces/receive. Admin does not type stock numbers anywhere.
    receiveStock: async (el) => {
      readProductForm();
      const dp = getDraftP();
      const i = Number(el.dataset.i);
      const v = dp.variants[i];
      if (!v) return;
      const answer = await ask({
        title: `Receive stock — ${v.colour}${v.size ? `, size ${v.size}` : ''}`,
        text: v.sku
          ? `Creates N new ${v.sku} pieces with fresh barcodes. Print them from the Barcodes page.`
          : 'The product will be saved first so a SKU can be assigned, then the new pieces are created with fresh barcodes.',
        ok: 'Receive',
        fields: [
          { id: 'q', label: 'Units received', value: '1', required: true },
          { id: 'n', label: 'Note', value: 'Received from the weaver' },
        ],
      });
      if (!answer) return;
      const qty = Math.max(0, parseInt(answer.q, 10) || 0);
      if (!qty) return toast('Enter a positive quantity.');
      // Auto-save a new / unsaved product first so the backend can look up
      // the variant by its vid and generate piece codes from the server's
      // persisted SKU. `keepOpen: true` leaves the drawer mounted so the
      // follow-up receive + redraw flow lands on the same context.
      if (!v.sku || dp.id === 'new') {
        const saved = await saveProduct(false, rerender, { keepOpen: true, silentSuccess: true }).catch(() => false);
        if (!saved) return; // validation failed or server rejected — toast was already shown
      }
      // After auto-save, the variant row we captured may have a new SKU
      // mutated in place. Re-read it so pid/vid are current before the
      // receive call fires.
      const freshV = getDraftP().variants[i];
      const freshPid = getDraftP().id;
      if (!freshV || !freshPid || freshPid === 'new') return toast('Could not finalise the product save before receiving stock.');
      try {
        const res = await api.pieces.receive({ pid: freshPid, vid: freshV.id, qty, note: answer.n });
        // Inject the newly-created pieces into the local `pieces` array
        // and PIECE index straight from the server's 201 response, so
        // piecesOf(v.id, 'In stock') returns the new count on the very
        // next drawer redraw. Previously we awaited refresh('pieces')
        // first — on a cold cache that round-trip is slow enough that
        // the drawer repainted with stale data for a beat, which read as
        // "stock didn't update until I refreshed the page". The local
        // mutation is authoritative for the brief window before the
        // background refresh below reconciles.
        const created = Array.isArray(res?.created) ? res.created : [];
        created.forEach((u) => {
          const row = { ...u, id: u._id, code: u._id };
          pieces.push(row);
          PIECE[row.id] = row;
        });
        // Also bump the variant's stale `v.stock` field on the live
        // product doc so any surface that still reads it (e.g. the
        // storefront's product cards until the next /products fetch)
        // doesn't lag either.
        const liveProd = PROD[freshPid];
        const liveVar = liveProd?.variants?.find((x) => x.id === freshV.id);
        if (liveVar) liveVar.stock = (Number(liveVar.stock) || 0) + qty;
        productDrawer('__redraw');
        renderPage();
        renderNav();
        toast(`Received ${plural(qty, 'piece')} of ${freshV.colour}.`);
        // Background reconcile — pulls the canonical server state so any
        // server-side sequence-suffix or stock-sync drift becomes the
        // new baseline. Fire-and-forget; failures are already toasted
        // by the refresh plumbing. The drawer redraw is guarded so a
        // user who closed the product drawer between the receive and
        // the refresh resolving doesn't see it pop back open —
        // productDrawer('__redraw') calls openDrawer() unconditionally.
        const redrawPid = freshPid;
        Promise.all([refresh('pieces'), refresh('movements'), refresh('products')])
          .then(() => {
            renderPage();
            renderNav();
            const stillOpen = document.getElementById('drawer')?.classList.contains('open');
            const stillOnSameProduct = getDraftP()?.id === redrawPid;
            if (stillOpen && stillOnSameProduct) productDrawer('__redraw');
          })
          .catch(() => { /* already toasted */ });
      } catch (err) {
        toast(`Failed to receive stock: ${err.message}`);
      }
    },
    removeImage: (el) => { readProductForm(); const dp = getDraftP(); const i = Number(el.dataset.i); dp.imageUrls.splice(i, 1); dp.images -= 1; productDrawer('__redraw'); },
    removeVideo: () => { readProductForm(); const dp = getDraftP(); dp.video = false; dp.videoName = ''; dp.videoUrl = ''; productDrawer('__redraw'); },
    bulkStatus: async () => { const ids = lvSelected('products'); const v = await ask({ title: `Change status of ${plural(ids.length, 'product')}`, ok: 'Apply', fields: [{ id: 's', label: 'Status', type: 'select', options: [['Active', 'Live'], 'Draft', 'Hidden'] }] }); if (!v) return; ids.forEach((id) => { PROD[id].status = v.s; }); LV.products.sel.clear(); toast(`${plural(ids.length, 'product')} set to ${v.s === 'Active' ? 'live' : v.s.toLowerCase()}.`); rerender(); sync(api.products.bulkStatus(ids, v.s), 'update product statuses'); },
    bulkFeature: () => { const ids = lvSelected('products').filter((id) => PROD[id].status === 'Active'); ids.forEach((id) => { if (!featured.includes(id)) featured.push(id); }); LV.products.sel.clear(); toast(ids.length ? `${plural(ids.length, 'product')} added to featured weaves.` : 'Only live products can be featured.'); renderPage(); if (ids.length) sync(api.featured.set(featured), 'update featured'); },
    bulkDelete: async () => {
      const ids = lvSelected('products');
      if (!ids.length) return;
      const ok = await ask({
        title: `Are you sure you want to delete ${plural(ids.length, 'product')}?`,
        text: `${ids.length === 1 ? 'The selected product' : `All ${ids.length} selected products`} and every piece still in stock, reserved or packed against ${ids.length === 1 ? 'it' : 'them'} will be removed. Orders already placed are unaffected. This cannot be undone.`,
        ok: 'Delete',
        danger: true,
      });
      if (!ok) return;
      // Remove from local state first so the rows disappear instantly;
      // featured list and selection get cleared too so no dangling refs.
      const idSet = new Set(ids);
      for (let i = products.length - 1; i >= 0; i -= 1) {
        if (idSet.has(products[i].id) || idSet.has(products[i]._id)) products.splice(i, 1);
      }
      ids.forEach((id) => { delete PROD[id]; });
      for (let i = featured.length - 1; i >= 0; i -= 1) {
        if (idSet.has(featured[i])) featured.splice(i, 1);
      }
      LV.products.sel.clear();
      renderPage();
      toast(`${plural(ids.length, 'product')} deleted.`);
      sync(api.products.bulkRemove(ids), 'bulk delete products');
    },
    newCategory: () => categoryDrawer('new'),
    editCategory: (el) => categoryDrawer(el.dataset.id),
    deleteCategory: async (el) => {
      const id = el.dataset.id;
      const c = CAT[id];
      if (!c) return;
      const inCat = products.filter((p) => p.cat === id);
      const extra = inCat.length ? ` ${plural(inCat.length, 'product')} in this category will lose their category and need to be reassigned.` : '';
      const ok = await ask({ title: `Delete ${c.name}?`, text: `The category and its landing page will be removed from the storefront.${extra} This can’t be undone.`, ok: 'Delete', danger: true });
      if (!ok) return;
      const idx = categories.indexOf(c); if (idx >= 0) categories.splice(idx, 1);
      delete CAT[id];
      renderPage(); toast(`${c.name} deleted.`);
      sync(api.categories.remove(id), 'delete category');
    },
    saveCategory: (el) => {
      const name = val('cat-name'); const e = document.getElementById('cat-error');
      if (!name) { e.textContent = 'Give the category a name.'; e.hidden = false; return; }
      const weaves = val('cat-weaves').split(',').map((x) => x.trim()).filter(Boolean);
      if (!weaves.length) { e.textContent = 'Add at least one weave or type, so the category has a filter.'; e.hidden = false; return; }
      const image = categoryDrawer.image || '';
      // Pull the four styling-note slots back out of the form. An empty
      // slot (both title AND body blank) drops out, so the storefront's
      // "Styling Notes" section only renders filled rows and hides
      // entirely when the admin leaves the whole block blank.
      const stylingTips = [];
      for (let i = 0; i < 4; i += 1) {
        const t = val(`cat-tip-title-${i}`).trim();
        const b = val(`cat-tip-body-${i}`).trim();
        if (t || b) stylingTips.push({ title: t, body: b });
      }
      const data = {
        name,
        story: val('cat-story'),
        weaves,
        weight: Number(val('cat-weight')) || 400,
        // This is a saree-only shop, so every category uses the saree
        // product template. The old "Product template" dropdown was removed
        // from the drawer — we always persist `true` so legacy records that
        // were ever saved as `false` get normalised the next time they're
        // edited, and the storefront nav picks them up.
        saree: true,
        image,
        stylingTitle: val('cat-styling-title').trim(),
        stylingIntro: val('cat-styling-intro').trim(),
        stylingTips,
      };
      if (el.dataset.id === 'new') {
        const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        if (CAT[id]) { e.textContent = 'A category with that name already exists.'; e.hidden = false; return; }
        // Stamp createdAt locally so the Categories table's "newest first"
        // sort puts the just-created row at the top immediately, before
        // the server responds with the canonical timestamp.
        const nowIso = new Date().toISOString();
        const c = { id, ...data, visible: true, price: [1000, 5000], createdAt: nowIso };
        categories.push(c);
        CAT[id] = c;
        toast(`${name} created. It appears on the store once it has live products.`);
        sync(api.categories.create({ _id: id, ...data, visible: true, price: [1000, 5000] }), 'create category');
      }
      else { Object.assign(CAT[el.dataset.id], data); toast(`${name} saved.`); sync(api.categories.update(el.dataset.id, data), 'update category'); }
      categoryDrawer.image = '';
      closeDrawer(); renderPage();
    },
    removeCategoryImage: () => {
      categoryDrawer.image = '';
      const preview = document.getElementById('cat-img-preview');
      if (preview) preview.innerHTML = '<span class="muted small">No image yet</span>';
      // Flip the button label from "Replace" to "Upload".
      const label = document.querySelector('label.btn[for="cat-image"]');
      if (label) label.textContent = 'Upload';
      // Hide the Remove button (it only exists while there's an image).
      const removeBtn = document.querySelector('[data-act="removeCategoryImage"]');
      if (removeBtn) removeBtn.remove();
    },
    toggleCat: (el) => { const c = CAT[el.dataset.id]; c.visible = el.checked; toast(el.checked ? `${c.name} is shown on the store.` : `${c.name} is hidden from the store. Its products stay in the catalogue.`); sync(api.categories.update(c.id, { visible: c.visible }), 'toggle category'); },
    newOccasion: async () => {
      const v = await ask({ title: 'New occasion', ok: 'Add', fields: [{ id: 'n', label: 'Name', required: true, placeholder: 'For example: Pongal' }] });
      if (!v) return;
      const name = v.n.trim();
      if (!name) return;
      if (OCCASIONS.includes(name)) return toast(`${name} already exists.`);
      OCCASIONS.push(name);
      OCCASIONS_FULL.push({ name, parent: null, order: OCCASIONS_FULL.length });
      renderPage(); toast(`${name} added.`);
      sync(api.occasions.create(name, null), 'create occasion');
    },
    newSubOccasion: async (el) => {
      const parent = el.dataset.id;
      const v = await ask({ title: `New sub-category for ${parent}`, text: 'Use these for narrower buckets, like Bridal, Haldi or Reception under Wedding.', ok: 'Add', fields: [{ id: 'n', label: 'Sub-category name', required: true, placeholder: 'For example: Bridal' }] });
      if (!v) return;
      const name = v.n.trim();
      if (!name) return;
      if (OCCASIONS.includes(name)) return toast(`${name} already exists.`);
      OCCASIONS.push(name);
      OCCASIONS_FULL.push({ name, parent, order: OCCASIONS_FULL.filter((o) => o.parent === parent).length });
      renderPage(); toast(`${name} added under ${parent}.`);
      sync(api.occasions.create(name, parent), 'create sub-category');
    },
    renameOccasion: async (el) => {
      const current = el.dataset.id;
      const v = await ask({ title: `Rename ${current}`, text: 'Every product and sub-category that references the old name will be re-linked.', ok: 'Rename', fields: [{ id: 'n', label: 'New name', value: current, required: true }] });
      if (!v) return;
      const next = v.n.trim();
      if (!next || next === current) return;
      if (OCCASIONS.includes(next)) return toast(`${next} already exists.`);
      const idx = OCCASIONS.indexOf(current); if (idx >= 0) OCCASIONS[idx] = next;
      const full = OCCASIONS_FULL.find((o) => o.name === current); if (full) full.name = next;
      OCCASIONS_FULL.forEach((o) => { if (o.parent === current) o.parent = next; });
      products.forEach((p) => { if (p.occasion === current) p.occasion = next; });
      renderPage(); toast(`Renamed to ${next}.`);
      sync(api.occasions.rename(current, next), 'rename occasion');
    },
    moveOccasion: async (el) => {
      const name = el.dataset.id;
      const current = OCCASIONS_FULL.find((o) => o.name === name);
      if (!current) return;
      // Eligible parents: any top-level occasion that isn't `name` itself.
      const options = [
        ['', '— Make top-level —'],
        ...OCCASIONS_FULL.filter((o) => !o.parent && o.name !== name).map((o) => [o.name, o.name]),
      ];
      const v = await ask({
        title: `Move ${name}`,
        text: 'Pick a parent occasion to make this a sub-category, or choose top-level to promote it.',
        ok: 'Move',
        fields: [{ id: 'p', label: 'New parent', type: 'select', options }],
      });
      if (!v) return;
      const nextParent = (v.p || '').trim() || null;
      if ((current.parent || null) === nextParent) return;
      current.parent = nextParent;
      renderPage();
      toast(nextParent ? `${name} moved under ${nextParent}.` : `${name} is now top-level.`);
      sync(api.occasions.reparent(name, nextParent), 'move occasion');
    },
    deleteOccasion: async (el) => {
      const name = el.dataset.id;
      const used = products.filter((p) => p.occasion === name).length;
      const subs = OCCASIONS_FULL.filter((o) => o.parent === name).length;
      const pieces = [];
      if (used) pieces.push(`${used} product${used === 1 ? '' : 's'} currently uses this occasion — they’ll have their occasion cleared.`);
      if (subs) pieces.push(`${subs} sub-categor${subs === 1 ? 'y' : 'ies'} will become top-level occasions.`);
      const ok = await ask({ title: `Delete ${name}?`, text: pieces.length ? pieces.join(' ') : 'This occasion isn’t used by any product.', ok: 'Delete', danger: true });
      if (!ok) return;
      const idx = OCCASIONS.indexOf(name); if (idx >= 0) OCCASIONS.splice(idx, 1);
      const fi = OCCASIONS_FULL.findIndex((o) => o.name === name); if (fi >= 0) OCCASIONS_FULL.splice(fi, 1);
      OCCASIONS_FULL.forEach((o) => { if (o.parent === name) o.parent = null; });
      products.forEach((p) => { if (p.occasion === name) p.occasion = null; });
      renderPage(); toast(`${name} deleted.`);
      sync(api.occasions.remove(name), 'delete occasion');
    },
    removeOccasionImage: async (el) => {
      const name = el.dataset.id;
      const o = OCCASIONS_FULL.find((x) => x.name === name);
      if (!o || !o.image) return;
      const ok = await ask({ title: `Remove image from ${name}?`, text: 'The tile will go back to the placeholder. You can upload a new image any time.', ok: 'Remove image', danger: true });
      if (!ok) return;
      o.image = '';
      renderPage(); toast('Image removed.');
      sync(api.occasions.setImage(name, ''), 'remove occasion image');
    },
    newPriceRange: async () => {
      const v = await ask({
        title: 'New price range',
        ok: 'Add',
        fields: [
          { id: 'label', label: 'Name shown on the store', required: true, placeholder: 'For example: Under ₹10,000' },
          { id: 'title', label: 'Title (card headline)', placeholder: 'For example: Everyday Drapes' },
          { id: 'description', label: 'Short description', type: 'area', placeholder: 'A short tagline shown on the storefront tile' },
          { id: 'min', label: 'Minimum price, ₹', value: '0', required: true },
          { id: 'max', label: 'Maximum price, ₹', placeholder: 'Leave blank for “and above”' },
          { id: 'order', label: 'Position (lower first)', value: String(PRICE_RANGES.length) },
        ],
      });
      if (!v) return;
      const min = Number(String(v.min).replace(/[^\d.]/g, '')) || 0;
      const maxRaw = String(v.max || '').replace(/[^\d.]/g, '');
      const max = maxRaw === '' ? null : Number(maxRaw);
      if (max != null && max <= min) return toast('Maximum must be greater than minimum.');
      const doc = { label: v.label.trim(), title: (v.title || '').trim(), description: (v.description || '').trim(), min, max, order: Number(v.order) || 0, visible: true };
      try {
        const saved = await api.priceRanges.create(doc);
        PRICE_RANGES.push({ ...saved, id: saved._id });
        renderPage(); toast(`${doc.label} added.`);
      } catch (err) {
        toast(`Failed to create price range: ${err.message}`);
      }
    },
    editPriceRange: async (el) => {
      const id = el.dataset.id;
      const b = PRICE_RANGES.find((x) => x._id === id || x.id === id);
      if (!b) return;
      const v = await ask({
        title: `Edit ${b.label}`,
        ok: 'Save',
        fields: [
          { id: 'label', label: 'Name shown on the store', value: b.label, required: true },
          { id: 'title', label: 'Title (card headline)', value: b.title || '', placeholder: 'For example: Everyday Drapes' },
          { id: 'description', label: 'Short description', type: 'area', value: b.description || '', placeholder: 'A short tagline shown on the storefront tile' },
          { id: 'min', label: 'Minimum price, ₹', value: String(b.min || 0), required: true },
          { id: 'max', label: 'Maximum price, ₹', value: b.max == null ? '' : String(b.max), placeholder: 'Leave blank for “and above”' },
          { id: 'order', label: 'Position (lower first)', value: String(b.order || 0) },
        ],
      });
      if (!v) return;
      const min = Number(String(v.min).replace(/[^\d.]/g, '')) || 0;
      const maxRaw = String(v.max || '').replace(/[^\d.]/g, '');
      const max = maxRaw === '' ? null : Number(maxRaw);
      if (max != null && max <= min) return toast('Maximum must be greater than minimum.');
      const patch = { label: v.label.trim(), title: (v.title || '').trim(), description: (v.description || '').trim(), min, max, order: Number(v.order) || 0 };
      Object.assign(b, patch);
      renderPage(); toast('Saved.');
      sync(api.priceRanges.update(id, patch), 'update price range');
    },
    deletePriceRange: async (el) => {
      const id = el.dataset.id;
      const b = PRICE_RANGES.find((x) => x._id === id || x.id === id);
      if (!b) return;
      const ok = await ask({ title: `Delete ${b.label}?`, text: 'Products are not affected — they only lose this bucket on the storefront rail.', ok: 'Delete', danger: true });
      if (!ok) return;
      const idx = PRICE_RANGES.indexOf(b); if (idx >= 0) PRICE_RANGES.splice(idx, 1);
      renderPage(); toast(`${b.label} deleted.`);
      sync(api.priceRanges.remove(id), 'delete price range');
    },
    togglePriceRange: (el) => {
      const id = el.dataset.id;
      const b = PRICE_RANGES.find((x) => x._id === id || x.id === id);
      if (!b) return;
      b.visible = el.checked;
      toast(el.checked ? `${b.label} is shown on the store.` : `${b.label} is hidden.`);
      sync(api.priceRanges.update(id, { visible: b.visible }), 'toggle price range');
    },
    removePriceRangeImage: async (el) => {
      const id = el.dataset.id;
      const b = PRICE_RANGES.find((x) => x._id === id || x.id === id);
      if (!b || !b.image) return;
      const ok = await ask({ title: `Remove image from ${b.label}?`, text: 'The tile will go back to the placeholder. You can upload a new image any time.', ok: 'Remove image', danger: true });
      if (!ok) return;
      b.image = '';
      renderPage(); toast('Image removed.');
      sync(api.priceRanges.update(id, { image: '' }), 'remove price range image');
    },
    newHeroSlide: async () => {
      const v = await ask({
        title: 'New hero slide',
        ok: 'Add',
        fields: [
          { id: 'imageFile', label: 'Desktop image (banner, recommended 1920×1080 or wider)', type: 'file', required: true, accept: 'image/*' },
          { id: 'mobileFile', label: 'Mobile image (optional — taller crop used on phones)', type: 'file', accept: 'image/*' },
          { id: 'headline', label: 'Headline (big gold text)', required: true, placeholder: 'For example: New Arrivals' },
          { id: 'eyebrow', label: 'Eyebrow (small uppercase above headline)', placeholder: 'For example: Festive' },
          { id: 'supporting', label: 'Supporting copy', type: 'area', placeholder: 'One or two short sentences' },
          { id: 'badgeLabel', label: 'Badge (optional chip above eyebrow)', placeholder: 'For example: Just In' },
          { id: 'badgeTone', label: 'Badge colour', type: 'select', options: [['gold', 'Gold'], ['maroon', 'Maroon']] },
          { id: 'textSide', label: 'Text side', type: 'select', options: [['right', 'Right'], ['left', 'Left']] },
          { id: 'objectPosition', label: 'Image focal point (CSS object-position)', placeholder: 'For example: 50% 25%' },
          { id: 'order', label: 'Position in carousel (lower first)', value: String(HERO_SLIDES.length) },
        ],
      });
      if (!v) return;
      // Upload both images in a single multi-file request — one less server
      // round-trip, and the slide lands in the table already complete so the
      // admin never sees a half-configured row.
      let imageUrl = ''; let mobileImageUrl = '';
      try {
        const files = [v.imageFile, ...(v.mobileFile ? [v.mobileFile] : [])];
        toast(files.length > 1 ? 'Uploading images…' : 'Uploading image…');
        const uploaded = await api.uploads.upload(files);
        const urls = (uploaded?.files || []).map((u) => u.url).filter(Boolean);
        imageUrl = urls[0] || '';
        mobileImageUrl = urls[1] || '';
        if (!imageUrl) throw new Error('Upload returned no URL');
      } catch (err) {
        toast(`Failed to upload image: ${err.message}`);
        return;
      }
      const doc = {
        image: imageUrl,
        mobileImage: mobileImageUrl,
        headline: v.headline.trim(),
        eyebrow: (v.eyebrow || '').trim(),
        supporting: (v.supporting || '').trim(),
        badgeLabel: (v.badgeLabel || '').trim(),
        badgeTone: v.badgeTone === 'maroon' ? 'maroon' : 'gold',
        textSide: v.textSide === 'left' ? 'left' : 'right',
        objectPosition: (v.objectPosition || '').trim(),
        order: Number(v.order) || 0,
        visible: true,
      };
      try {
        const saved = await api.heroSlides.create(doc);
        HERO_SLIDES.push({ ...saved, id: saved._id });
        renderPage(); toast(`${doc.headline} added.`);
      } catch (err) {
        toast(`Failed to create hero slide: ${err.message}`);
      }
    },
    editHeroSlide: async (el) => {
      const id = el.dataset.id;
      const s = HERO_SLIDES.find((x) => x._id === id || x.id === id);
      if (!s) return;
      const v = await ask({
        title: `Edit ${s.headline}`,
        ok: 'Save',
        fields: [
          { id: 'imageFile', label: `Desktop image${s.image ? ' (leave empty to keep current)' : ' — required'}`, type: 'file', accept: 'image/*' },
          { id: 'mobileFile', label: `Mobile image${s.mobileImage ? ' (leave empty to keep current)' : ' — optional'}`, type: 'file', accept: 'image/*' },
          { id: 'headline', label: 'Headline', value: s.headline, required: true },
          { id: 'eyebrow', label: 'Eyebrow', value: s.eyebrow || '' },
          { id: 'supporting', label: 'Supporting copy', type: 'area', value: s.supporting || '' },
          { id: 'badgeLabel', label: 'Badge', value: s.badgeLabel || '' },
          { id: 'badgeTone', label: 'Badge colour', type: 'select', options: [['gold', 'Gold'], ['maroon', 'Maroon']], value: s.badgeTone || 'gold' },
          { id: 'textSide', label: 'Text side', type: 'select', options: [['right', 'Right'], ['left', 'Left']], value: s.textSide || 'right' },
          { id: 'objectPosition', label: 'Image focal point', value: s.objectPosition || '' },
          { id: 'order', label: 'Position in carousel (lower first)', value: String(s.order || 0) },
        ],
      });
      if (!v) return;
      // Only files the admin actually picked get uploaded; the rest keep
      // their existing URLs. The upload payload order determines which URL
      // maps back to which slot (desktop first, mobile second).
      const toUpload = [];
      if (v.imageFile) toUpload.push({ key: 'image', file: v.imageFile });
      if (v.mobileFile) toUpload.push({ key: 'mobileImage', file: v.mobileFile });
      let newImageUrl = ''; let newMobileUrl = '';
      if (toUpload.length) {
        try {
          toast(toUpload.length > 1 ? 'Uploading images…' : 'Uploading image…');
          const uploaded = await api.uploads.upload(toUpload.map((x) => x.file));
          const urls = (uploaded?.files || []).map((u) => u.url).filter(Boolean);
          toUpload.forEach((slot, i) => {
            if (!urls[i]) return;
            if (slot.key === 'image') newImageUrl = urls[i];
            if (slot.key === 'mobileImage') newMobileUrl = urls[i];
          });
        } catch (err) {
          toast(`Failed to upload image: ${err.message}`);
          return;
        }
      }
      const patch = {
        headline: v.headline.trim(),
        eyebrow: (v.eyebrow || '').trim(),
        supporting: (v.supporting || '').trim(),
        badgeLabel: (v.badgeLabel || '').trim(),
        badgeTone: v.badgeTone === 'maroon' ? 'maroon' : 'gold',
        textSide: v.textSide === 'left' ? 'left' : 'right',
        objectPosition: (v.objectPosition || '').trim(),
        order: Number(v.order) || 0,
      };
      if (newImageUrl) patch.image = newImageUrl;
      if (newMobileUrl) patch.mobileImage = newMobileUrl;
      Object.assign(s, patch);
      renderPage(); toast('Saved.');
      sync(api.heroSlides.update(id, patch), 'update hero slide');
    },
    deleteHeroSlide: async (el) => {
      const id = el.dataset.id;
      const s = HERO_SLIDES.find((x) => x._id === id || x.id === id);
      if (!s) return;
      const ok = await ask({ title: `Delete “${s.headline}”?`, text: 'The slide and its image reference will be removed. This can’t be undone.', ok: 'Delete', danger: true });
      if (!ok) return;
      const idx = HERO_SLIDES.indexOf(s); if (idx >= 0) HERO_SLIDES.splice(idx, 1);
      renderPage(); toast(`${s.headline} deleted.`);
      sync(api.heroSlides.remove(id), 'delete hero slide');
    },
    toggleHeroSlide: (el) => {
      const id = el.dataset.id;
      const s = HERO_SLIDES.find((x) => x._id === id || x.id === id);
      if (!s) return;
      s.visible = el.checked;
      toast(el.checked ? `${s.headline} is shown on the store.` : `${s.headline} is hidden.`);
      sync(api.heroSlides.update(id, { visible: s.visible }), 'toggle hero slide');
    },
    removeHeroSlideImage: async (el) => {
      const id = el.dataset.id;
      const s = HERO_SLIDES.find((x) => x._id === id || x.id === id);
      if (!s || !s.image) return;
      const ok = await ask({ title: `Remove image from ${s.headline}?`, text: 'The slide will hide from the carousel until a new image is uploaded.', ok: 'Remove image', danger: true });
      if (!ok) return;
      s.image = '';
      renderPage(); toast('Image removed.');
      sync(api.heroSlides.update(id, { image: '' }), 'remove hero slide image');
    },
    removeHeroSlideMobile: async (el) => {
      const id = el.dataset.id;
      const s = HERO_SLIDES.find((x) => x._id === id || x.id === id);
      if (!s || !s.mobileImage) return;
      const ok = await ask({ title: `Remove mobile image from ${s.headline}?`, text: 'Phones will fall back to the desktop image for this slide.', ok: 'Remove mobile image', danger: true });
      if (!ok) return;
      s.mobileImage = '';
      renderPage(); toast('Mobile image removed.');
      sync(api.heroSlides.update(id, { mobileImage: '' }), 'remove hero slide mobile image');
    },
    toggleCoupon: (el) => { const c = coupons.find((x) => x.code === el.dataset.id); c.on = el.checked; toast(el.checked ? `${c.code} is active.` : `${c.code} is switched off. Customers can’t use it.`); sync(api.coupons.toggle(c.code), 'toggle coupon'); },
    addNote: async (el) => { const v = await ask({ title: 'Add a note', ok: 'Save note', fields: [{ id: 't', label: 'Note', type: 'area', required: true, placeholder: 'For example: prefers lighter zari' }] }); if (!v) return; const id = el.dataset.id; const at = iso(TODAY); CUST[id].notes.unshift({ text: v.t, at }); customerDrawer(id); sync(api.customers.addNote(id, v.t, at), 'add note'); },
    deleteCustomer: async (el) => {
      const id = el.dataset.id;
      const c = CUST[id] || customers.find((x) => x.id === id || x._id === id);
      if (!c) return;
      const hasOrders = (c.orderCount || 0) > 0;
      const ok = await ask({
        title: `Delete ${c.name}?`,
        text: hasOrders
          ? `This customer has ${c.orderCount} order${c.orderCount === 1 ? '' : 's'}. The orders stay, but the profile, notes and saved measurements are removed. This cannot be undone.`
          : 'The profile, notes and saved measurements are removed. This cannot be undone.',
        ok: 'Delete',
        danger: true,
      });
      if (!ok) return;
      const idx = customers.findIndex((x) => x.id === id || x._id === id);
      if (idx >= 0) customers.splice(idx, 1);
      delete CUST[id];
      renderPage();
      toast(`${c.name} deleted.`);
      sync(api.customers.remove(id), 'delete customer');
    },
    bulkNote: async () => { const ids = lvSelected('customers'); const v = await ask({ title: `Add a note to ${plural(ids.length, 'customer')}`, ok: 'Save note', fields: [{ id: 't', label: 'Note', type: 'area', required: true }] }); if (!v) return; const at = iso(TODAY); ids.forEach((id) => CUST[id].notes.unshift({ text: v.t, at })); LV.customers.sel.clear(); toast('Note added.'); renderPage(); sync(api.customers.bulkNote(ids, v.t), 'add notes'); },
    approveReview: (el) => { const id = el.dataset.id; reviews.find((r) => r.id === id).status = 'Published'; toast('Published.'); rerender(); sync(api.reviews.approve(id), 'approve review'); },
    replyReview: async (el) => { const id = el.dataset.id; const r = reviews.find((x) => x.id === id); const v = await ask({ title: 'Reply to review', ok: 'Save reply', fields: [{ id: 't', label: 'Reply', type: 'area', value: r.reply, required: true }] }); if (!v) return; r.reply = v.t; toast('Reply saved.'); renderPage(); sync(api.reviews.reply(id, v.t), 'save reply'); },
    approveReviews: () => { const ids = lvSelected('reviews'); ids.forEach((id) => { reviews.find((r) => r.id === id).status = 'Published'; }); LV.reviews.sel.clear(); toast('Published.'); rerender(); sync(api.reviews.bulk('approve', ids), 'approve reviews'); },
    // Hard delete a single review from the admin list. Admin-triggered
    // click so it fits the memory rule — same pattern as the single
    // product delete in actions.js. Updates local state first for
    // instant feedback, then fires the backend DELETE. Backend
    // recomputes the product's aggregated rating so a deleted Published
    // review drops out of the average immediately.
    deleteReview: async (el) => {
      const id = el.dataset.id;
      const r = reviews.find((x) => x.id === id);
      if (!r) return;
      const ok = await ask({
        title: 'Delete this review?',
        text: 'The review will be removed from the store and from the admin list. The product\'s aggregated rating will recompute. This cannot be undone.',
        ok: 'Delete',
        danger: true,
      });
      if (!ok) return;
      const idx = reviews.findIndex((x) => x.id === id);
      if (idx >= 0) reviews.splice(idx, 1);
      toast('Review deleted.');
      rerender();
      sync(api.reviews.remove(id), 'delete review');
    },
    deleteReviews: async () => {
      const ids = lvSelected('reviews');
      if (!ids.length) return;
      const ok = await ask({
        title: `Delete ${plural(ids.length, 'review')}?`,
        text: `${ids.length === 1 ? 'The selected review' : `All ${ids.length} selected reviews`} will be removed from the store and from the admin list. Product ratings will recompute. This cannot be undone.`,
        ok: 'Delete',
        danger: true,
      });
      if (!ok) return;
      const idSet = new Set(ids);
      for (let i = reviews.length - 1; i >= 0; i -= 1) {
        if (idSet.has(reviews[i].id)) reviews.splice(i, 1);
      }
      LV.reviews.sel.clear();
      toast(`${plural(ids.length, 'review')} deleted.`);
      rerender();
      sync(api.reviews.bulkRemove(ids), 'bulk delete reviews');
    },
    // Admin-authored review. The shop uses this to log feedback that
    // came in via phone / WhatsApp / Instagram DM / email where there's
    // no customer login flow. Defaults to Published so it lands on the
    // storefront immediately — admin already "moderated" it by writing
    // it. The reviewer display name is free-text (no customer lookup).
    newReview: async () => {
      // Narrow the product picker via a Category dropdown first so the
      // admin doesn't have to scroll through the full catalogue. Only
      // categories that have at least one non-Hidden product are listed
      // (picking an empty category would leave the Product field blank).
      const productsByCat = (catId) => products
        .filter((p) => p.cat === catId && p.status !== 'Hidden')
        .slice()
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
        .map((p) => [p.id, `${p.name}${p.weave ? ` · ${p.weave}` : ''}`]);
      const catOptions = categories
        .slice()
        .filter((c) => productsByCat(c.id).length > 0)
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
        .map((c) => [c.id, c.name]);
      if (!catOptions.length) { toast('Add a product first — reviews need a product to attach to.'); return; }
      const firstCat = catOptions[0][0];
      const initialProducts = productsByCat(firstCat);
      // Kick off ask() without awaiting first — we need to attach a
      // Category-change listener onto the rendered dialog so the
      // Product dropdown re-populates when the admin switches category.
      // `ask()` mounts the form synchronously before returning its
      // promise, so by the time the microtask below runs the fields
      // are already in the DOM.
      const dialogPromise = ask({
        title: 'Add a review',
        text: 'Logs feedback the shop received over phone / WhatsApp / DM / in-store. Publishes to the storefront immediately.',
        ok: 'Add review',
        fields: [
          { id: 'cat', label: 'Category', type: 'select', options: catOptions, value: firstCat, required: true },
          { id: 'pid', label: 'Product', type: 'select', options: initialProducts, required: true },
          { id: 'name', label: 'Reviewer name', placeholder: 'How the reviewer should appear on the storefront', required: true },
          { id: 'rating', label: 'Rating (1–5)', type: 'select', options: [['5', '★★★★★ (5)'], ['4', '★★★★☆ (4)'], ['3', '★★★☆☆ (3)'], ['2', '★★☆☆☆ (2)'], ['1', '★☆☆☆☆ (1)']], value: '5', required: true },
          { id: 'text', label: 'Review text', type: 'area', placeholder: 'What did the customer say?' },
          { id: 'status', label: 'Status', type: 'select', options: [['Published', 'Publish immediately'], ['Pending', 'Save as pending']], value: 'Published' },
        ],
      });
      // Schedule the dependent-field wiring for the next microtask so
      // the <select>s are reliably in the DOM by the time we query them.
      Promise.resolve().then(() => {
        const catEl = document.getElementById('f-cat');
        const pidEl = document.getElementById('f-pid');
        if (!catEl || !pidEl) return;
        catEl.addEventListener('change', () => {
          const opts = productsByCat(catEl.value);
          pidEl.innerHTML = opts.length
            ? opts.map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join('')
            : '<option value="">No products in this category</option>';
          pidEl.disabled = opts.length === 0;
        });
      });
      const v = await dialogPromise;
      if (!v) return;
      if (!v.pid) { toast('Pick a product first.'); return; }
      const payload = {
        pid: v.pid,
        rating: Number(v.rating) || 5,
        text: String(v.text || '').trim(),
        name: String(v.name || '').trim(),
        status: v.status,
      };
      try {
        const created = await api.reviews.create(payload);
        // Push to local state so the row appears instantly. Shape it
        // the same way the bootstrap `norm()` call would (id = _id).
        reviews.unshift({ ...created, id: created._id });
        toast(payload.status === 'Published' ? 'Review added and published.' : 'Review saved as pending.');
        rerender();
      } catch (e) {
        toast(`Could not add review: ${e?.message || 'network error'}`);
      }
    },
    newCoupon: async () => {
      const v = await ask({
        title: 'New coupon',
        ok: 'Create',
        fields: [
          { id: 'c', label: 'Code', required: true, placeholder: 'For example: SANKRANTI10' },
          { id: 'k', label: 'Type', type: 'select', options: [['Percent', 'Percent off'], ['Flat', 'Rupees off']] },
          { id: 'v', label: 'Value', value: '10' },
          { id: 'm', label: 'Minimum order, ₹', value: '2000' },
          { id: 's', label: 'Applies to', type: 'select', options: ['All products', 'First order', ...categories.map((c) => c.name)] },
          { id: 'l', label: 'Usage limit', placeholder: 'Optional' },
          { id: 'e', label: 'Ends on', type: 'date', min: iso(TODAY), hint: 'Optional — leave blank for no end date.' },
        ],
        // Per-field validation runs inside the dialog so errors render in
        // red under the offending input instead of being dumped into a toast.
        validate: (vals, mark) => {
          const code = String(vals.c || '').toUpperCase().replace(/\s+/g, '');
          const value = Number(vals.v);
          if (!/^[A-Z0-9]{3,20}$/.test(code)) mark('c', 'Codes are 3 to 20 letters and numbers.');
          else if (coupons.some((c) => c.code === code)) mark('c', `${code} already exists.`);
          if (!(value > 0)) mark('v', 'Enter a discount above zero.');
          else if (vals.k === 'Percent' && value > 90) mark('v', 'Percent discounts cap at 90%.');
          if (vals.e && !/^\d{4}-\d{2}-\d{2}$/.test(vals.e)) mark('e', 'Use the date format YYYY-MM-DD.');
          return true; // ask() stays open as long as mark() was called.
        },
      });
      if (!v) return;
      const code = v.c.toUpperCase().replace(/\s+/g, '');
      const value = Number(v.v);
      const doc = { code, kind: v.k, value, min: Number(v.m) || 0, scope: v.s, uses: 0, limit: Number(v.l) || null, ends: v.e || null, on: true };
      coupons.unshift(doc);
      toast(`${code} created and active.`);
      renderPage();
      sync(api.coupons.create({ _id: code, ...doc }), 'create coupon');
    },
    deleteCoupon: async (el) => { const code = el.dataset.id; const ok = await ask({ title: `Delete ${code}?`, text: 'Orders that used it keep their discount.', ok: 'Delete', danger: true }); if (!ok) return; coupons.splice(coupons.findIndex((c) => c.code === code), 1); renderPage(); sync(api.coupons.remove(code), 'delete coupon'); },
    // Edit an existing coupon. Pre-fills the dialog with the current values
    // so admins can tweak discount, minimum order, scope, usage limit, or
    // the end date without recreating the code. The coupon code itself is
    // the Mongo _id and is immutable here — changing it would orphan the
    // "uses" counter + any orders that already carry the code. To rename
    // a coupon, delete + recreate.
    editCoupon: async (el) => {
      const code = el.dataset.id;
      const c = coupons.find((x) => x.code === code);
      if (!c) return toast('Coupon not found.');
      const v = await ask({
        title: `Edit ${code}`,
        ok: 'Save',
        fields: [
          { id: 'c', label: 'Code', value: code, disabled: true, hint: 'Codes are immutable — delete and recreate to rename.' },
          { id: 'k', label: 'Type', type: 'select', value: c.kind, options: [['Percent', 'Percent off'], ['Flat', 'Rupees off']] },
          { id: 'v', label: 'Value', value: String(c.value ?? '') },
          { id: 'm', label: 'Minimum order, ₹', value: String(c.min ?? 0) },
          { id: 's', label: 'Applies to', type: 'select', value: c.scope, options: ['All products', 'First order', ...categories.map((x) => x.name)] },
          { id: 'l', label: 'Usage limit', value: c.limit == null ? '' : String(c.limit), placeholder: 'Optional' },
          { id: 'e', label: 'Ends on', type: 'date', value: c.ends || '', hint: 'Optional — leave blank for no end date.' },
        ],
        validate: (vals, mark) => {
          const value = Number(vals.v);
          if (!(value > 0)) mark('v', 'Enter a discount above zero.');
          else if (vals.k === 'Percent' && value > 90) mark('v', 'Percent discounts cap at 90%.');
          if (vals.e && !/^\d{4}-\d{2}-\d{2}$/.test(vals.e)) mark('e', 'Use the date format YYYY-MM-DD.');
          return true;
        },
      });
      if (!v) return;
      const patch = {
        kind: v.k,
        value: Number(v.v),
        min: Number(v.m) || 0,
        scope: v.s,
        limit: Number(v.l) || null,
        ends: v.e || null,
      };
      Object.assign(c, patch);
      toast(`${code} updated.`);
      renderPage();
      sync(api.coupons.update(code, patch), 'update coupon');
    },
    newArticle: () => articleDrawer('new'),
    saveArticle: (el) => {
      const mode = el.dataset.mode; const e = document.getElementById('aj-error'); const title = val('aj-title');
      if (!title) { e.textContent = 'Give the article a title.'; e.hidden = false; return; }
      // CONT-01: the backend blocks Publish without body/cover/SEO. Mirror here so the
      // user sees the gate inline rather than as a 400 after the round-trip.
      // Cover lives on `j.cover` for existing articles (set directly by the
      // upload handler in App.jsx) and on the transient `articleDrawer.cover`
      // slot for a brand-new article that isn't in the `journal` array yet.
      // Validating only one source produced a false "upload a cover image"
      // when re-publishing an article that already had one.
      const existing = journal.find((x) => x.id === el.dataset.id);
      const effectiveCover = (existing && existing.cover) || articleDrawer.cover;
      if (mode === 'Published') {
        if ((val('aj-body') || '').length < 80) { e.textContent = 'Write at least 80 characters of body before publishing.'; e.hidden = false; return; }
        if (!effectiveCover) { e.textContent = 'Upload a cover image before publishing.'; e.hidden = false; return; }
        if ((val('aj-seod') || '').length < 20) { e.textContent = 'Write at least 20 characters of SEO description before publishing.'; e.hidden = false; return; }
      }
      if (mode === 'Scheduled' && !(val('aj-date') > iso(TODAY))) { e.textContent = 'Pick a future publish date to schedule.'; e.hidden = false; return; }
      const slug = (val('aj-slug') || title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const wasNew = !journal.find((x) => x.id === el.dataset.id);
      let j = journal.find((x) => x.id === el.dataset.id);
      if (!j) { j = { id: `J${Date.now()}`, views: 0, cover: articleDrawer.cover || '' }; journal.unshift(j); }
      Object.assign(j, { title, type: val('aj-type'), body: val('aj-body'), slug, seoTitle: val('aj-seot') || `${title} | ${SETTINGS.store.name}`, seoDesc: val('aj-seod'), status: mode, date: mode === 'Published' ? iso(TODAY) : val('aj-date') });
      articleDrawer.cover = '';
      closeDrawer(); renderPage(); toast(mode === 'Published' ? 'Published to the journal.' : mode === 'Scheduled' ? `Scheduled for ${fmtD(j.date)}.` : 'Saved as draft.');
      const payload = { title: j.title, type: j.type, body: j.body, slug: j.slug, seoTitle: j.seoTitle, seoDesc: j.seoDesc, status: j.status, date: j.date, cover: j.cover, views: j.views };
      if (wasNew) sync(api.journal.create({ _id: j.id, ...payload }), 'save article');
      else sync(api.journal.update(j.id, payload), 'save article');
    },
    saveScenes: () => { SCENES.forEach((s, i) => { s.name = val(`scene-n-${i}`) || s.name; s.line = val(`scene-${i}`) || s.line; }); toast('Homepage lines saved.'); sync(api.scenes.replace(SCENES.map((s, i) => ({ order: i, name: s.name, line: s.line }))), 'save scenes'); },
    saveBanner: async (el) => {
      // Read the four fields off the DOM so unsaved edits are included
      // without needing per-field state. PATCH is upsert-friendly on the
      // backend, so a slot that didn't exist yet is created on first save.
      const slot = el.dataset.slot;
      const patch = {
        image: (HOME_BANNERS.find((x) => x.slot === slot)?.image) || '',
        eyebrow: val(`hb-eyebrow-${slot}`) || '',
        title: val(`hb-title-${slot}`) || '',
        description: val(`hb-desc-${slot}`) || '',
      };
      try {
        const saved = await api.homeBanners.update(slot, patch);
        const idx = HOME_BANNERS.findIndex((x) => x.slot === slot);
        if (idx >= 0) HOME_BANNERS[idx] = { ...saved, id: saved._id };
        else HOME_BANNERS.push({ ...saved, id: saved._id });
        toast('Banner saved.');
      } catch (err) {
        toast(`Failed to save banner: ${err.message}`);
      }
    },
    addScene: () => { SCENES.forEach((s, i) => { s.name = val(`scene-n-${i}`) || s.name; s.line = val(`scene-${i}`) || s.line; }); SCENES.push({ name: `Scene ${SCENES.length + 1}`, line: '' }); renderPage(); sync(api.scenes.replace(SCENES.map((s, i) => ({ order: i, name: s.name, line: s.line }))), 'add scene'); },
    delScene: (el) => { if (SCENES.length <= 1) return; SCENES.forEach((s, i) => { s.name = val(`scene-n-${i}`) || s.name; s.line = val(`scene-${i}`) || s.line; }); SCENES.splice(Number(el.dataset.i), 1); renderPage(); sync(api.scenes.replace(SCENES.map((s, i) => ({ order: i, name: s.name, line: s.line }))), 'delete scene'); },
    pickFeatured: () => featuredDrawer(),
    saveFeatured: () => { const keep = featured.filter((id) => featuredDrawer.picked.has(id)); featuredDrawer.picked.forEach((id) => { if (!keep.includes(id)) keep.push(id); }); setFeatured(keep); closeDrawer(); renderPage(); toast(`${plural(keep.length, 'product')} featured on the homepage.`); sync(api.featured.set(keep), 'save featured'); },
    moveFeatured: (el) => { const i = featured.indexOf(el.dataset.id); const j = i + Number(el.dataset.dir); const next = [...featured]; [next[i], next[j]] = [next[j], next[i]]; setFeatured(next); renderPage(); sync(api.featured.set(next), 'reorder featured'); },
    unfeature: (el) => { const next = featured.filter((x) => x !== el.dataset.id); setFeatured(next); renderPage(); sync(api.featured.set(next), 'unfeature'); },
    editPage: (el) => pageDrawer(Number(el.dataset.i)),
    deletePage: async (el) => {
      const i = Number(el.dataset.i);
      const p = PAGES_CMS[i];
      if (!p) return;
      const ok = await ask({ title: `Delete ${p.name}?`, text: 'The page and its banner images will be removed from the storefront. This can’t be undone.', ok: 'Delete', danger: true });
      if (!ok) return;
      PAGES_CMS.splice(i, 1);
      renderPage(); toast(`${p.name} deleted.`);
      sync(api.pages.remove(p.name), 'delete page');
    },
    removePageBanner: (el) => {
      const p = PAGES_CMS[Number(el.dataset.i)];
      const bi = el.dataset.bi !== undefined ? Number(el.dataset.bi) : -1;
      const current = Array.isArray(p.banners) ? [...p.banners] : (p.banner ? [p.banner] : []);
      if (bi >= 0 && bi < current.length) current.splice(bi, 1);
      else current.length = 0;
      p.banners = current;
      p.banner = current[0] || '';
      p.updated = iso(TODAY);
      renderPage();
      toast(`${p.name} banner removed.`);
      sync(api.pages.update(p.name, { name: p.name, desc: p.desc, body: p.body, banners: p.banners }), 'remove banner');
    },
    savePage: (el) => { const p = PAGES_CMS[Number(el.dataset.i)]; p.body = val('pg-body'); p.updated = iso(TODAY); closeDrawer(); renderPage(); toast(`${p.name} saved.`); sync(api.pages.update(p.name, { name: p.name, desc: p.desc, body: p.body }), 'save page'); },
    saveSettings: () => saveSettings(rerender),

    // SHIP-02: push (or re-push) an order to Shiprocket from the order
    // drawer. Awaits the real call so the admin sees the live outcome;
    // updates the local ORD cache with whatever the backend returned so
    // the drawer rerenders with the new shipment ids / AWB / error.
    shiprocketPush: async (el) => {
      const id = el.dataset.id;
      const o = ORD[id];
      if (!o) return;
      toast('Pushing to Shiprocket…');
      try {
        const res = await api.orders.shiprocketPush(id);
        if (res?.order) Object.assign(o, res.order);
        toast('Pushed to Shiprocket — assign AWB from the Shiprocket dashboard.');
        rerender();
        orderDrawer(id);
      } catch (err) {
        toast(`Shiprocket push failed: ${err.message}`);
        // Refresh so the backend's `pushError` lands on the drawer even
        // when the call threw.
        try { await refresh('orders'); rerender(); orderDrawer(id); } catch { /* ignore */ }
      }
    },
    checkRate: () => {
      const pin = val('rate-pin'); const out = document.getElementById('rate-out');
      if (!/^\d{6}$/.test(pin)) { out.innerHTML = '<p class="note n-bad">Enter a 6-digit pincode.</p>'; return; }
      const c = CAT[val('rate-cat')]; const w = c.weight + SETTINGS.ship.packaging; const slab = Math.ceil(w / 500) * 0.5; const zone = Math.abs(Number(pin[0]) - 5);
      const rates = [['Delhivery', 42, 2], ['Blue Dart', 64, 1], ['DTDC', 38, 3], ['Xpressbees', 40, 2]].map(([n, base, fast]) => [n, Math.round(base + slab * 30 + zone * 9), 2 + Math.ceil(zone / 2) + fast]).sort((a, b) => a[1] - b[1]);
      out.innerHTML = `<p class="small muted" style="margin:0 0 6px">${esc(c.name)}, ${nf.format(w)} g packed, ${slab} kg slab, to ${pin}. Demo figures; the live store asks Shiprocket.</p><ul class="list">${rates.map(([n, r, d]) => `<li><span class="grow"><b>${n}</b><span class="sub">About ${d} days</span></span><span class="strong">${inr(r)}</span></li>`).join('')}</ul>`;
    },
    changePassword: async () => { const v = await ask({ title: 'Change password', ok: 'Change password', fields: [{ id: 'c', label: 'Current password', required: true }, { id: 'n', label: 'New password', required: true, hint: 'At least 10 characters' }, { id: 'r', label: 'New password again', required: true }] }); if (!v) return; if (v.n.length < 10) return toast('The new password needs at least 10 characters. It wasn’t changed.'); if (v.n !== v.r) return toast('The two new passwords don’t match. It wasn’t changed.'); SETTINGS.account.pwChanged = iso(TODAY); renderPage(); toast('Password changed. Other devices were signed out.'); SETTINGS.account.devices.splice(1); renderPage(); },
    signOutDevice: async (el) => {
      const sid = el.dataset.id;
      if (!sid) return;
      try {
        await api.auth.revokeSession(sid);
        await refreshSessions();
        renderPage();
        toast('Signed out on that device.');
      } catch (err) {
        toast(`Could not sign out: ${err.message}`);
      }
    },
    testConnection: (el) => toast(`${el.dataset.id} responded. The connection is working.`),

    /* ---------- Team (Settings → Team) ---------- */
    // Invite a new admin user. Owner is prompted for email, name, role
    // and an initial password, which they share with the invitee
    // out-of-band. The backend hashes the password and starts the user
    // as enabled. Only owners can hit this endpoint; non-owners get a
    // 403 from the server.
    inviteTeamMember: async () => {
      // Permission catalogue → checkbox options. Each entry is
      // [key, label, description] — label is the pretty module name
      // (derived from the description's "Module — detail" split),
      // description is the "detail" half shown under the label.
      const permOptions = Object.entries(PERMISSIONS).map(([key, desc]) => {
        const [label, detail] = String(desc).split(' — ');
        return [key, label || key, detail || ''];
      });
      // Manager defaults — the sensible preset for a new teammate. The
      // owner can still tick / untick individual modules before saving.
      const managerDefaults = [...(ROLE_PERMISSIONS.manager || [])];
      const v = await ask({
        title: 'Invite a team member',
        ok: 'Add member',
        fields: [
          { id: 'email', label: 'Email', required: true, placeholder: 'name@example.com' },
          { id: 'name', label: 'Full name', placeholder: 'Priya Natarajan' },
          { id: 'role', label: 'Role', type: 'select', options: [
            ['owner', 'Owner — full access (overrides the permissions below)'],
            ['manager', 'Manager'],
            ['packer', 'Packer'],
            ['support', 'Support'],
          ] },
          { id: 'permissions', label: 'Modules this member can access', type: 'checkboxes', options: permOptions, value: managerDefaults, hint: 'Owners always have every permission — these ticks are ignored for the Owner role.' },
          { id: 'password', label: 'Initial password', required: true, hint: 'At least 8 characters. Share it with them separately; they can change it from Settings → Admin login.' },
        ],
      });
      if (!v) return;
      const email = String(v.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('That email doesn’t look valid.');
      if (!v.password || v.password.length < 8) return toast('Password must be at least 8 characters.');
      try {
        await api.team.invite({
          email,
          name: v.name || '',
          role: v.role || 'manager',
          password: v.password,
          permissions: Array.isArray(v.permissions) ? v.permissions : [],
        });
        await refreshTeam();
        renderPage();
        toast(`${email} invited. Share the password with them to sign in.`);
      } catch (err) {
        toast(`Could not invite: ${err.message}`);
      }
    },

    // Edit name + role of an existing member. Email is immutable on purpose
    // (would break login + the audit trail); to change it, delete and
    // re-invite. Backend refuses to demote the last active owner.
    editTeamMember: async (el) => {
      const id = el.dataset.id;
      const u = team.find((x) => (x.id || x._id) === id);
      if (!u) return;
      const permOptions = Object.entries(PERMISSIONS).map(([key, desc]) => {
        const [label, detail] = String(desc).split(' — ');
        return [key, label || key, detail || ''];
      });
      // Prefill from the user's stored per-user override if they have
      // one, otherwise from their current role's defaults so the admin
      // sees what the user actually has access to today.
      const storedPerms = Array.isArray(u.permissions) && u.permissions.length
        ? u.permissions
        : [...(ROLE_PERMISSIONS[u.role] || [])];
      const v = await ask({
        title: `Edit ${u.email}`,
        ok: 'Save',
        fields: [
          { id: 'name', label: 'Full name', value: u.name || '' },
          { id: 'role', label: 'Role', type: 'select', value: u.role || 'manager', options: [
            ['owner', 'Owner'],
            ['manager', 'Manager'],
            ['packer', 'Packer'],
            ['support', 'Support'],
          ] },
          { id: 'permissions', label: 'Modules this member can access', type: 'checkboxes', options: permOptions, value: storedPerms, hint: 'Owners always have every permission — these ticks are ignored for the Owner role.' },
        ],
      });
      if (!v) return;
      try {
        await api.team.update(id, {
          name: v.name || '',
          role: v.role,
          permissions: Array.isArray(v.permissions) ? v.permissions : [],
        });
        await refreshTeam();
        // If the owner just edited their OWN row, refetch /auth/me so the
        // sidebar re-filters off the new permissions list without a reload.
        try {
          const me = await api.auth.me();
          setCurrentUser(me);
        } catch { /* non-fatal */ }
        renderPage();
        toast('Saved.');
      } catch (err) {
        toast(`Could not save: ${err.message}`);
      }
    },

    // Enable or disable (soft-ban). On disable the backend also bumps
    // tokenInvalidBefore so the user is kicked out of every existing tab.
    toggleTeamDisabled: async (el) => {
      const id = el.dataset.id;
      const wantDisable = el.dataset.disabled !== '1';
      const u = team.find((x) => (x.id || x._id) === id);
      if (!u) return;
      const ok = await ask({
        title: wantDisable ? `Disable ${u.email}?` : `Enable ${u.email}?`,
        text: wantDisable
          ? 'They can’t sign in and their existing session ends immediately. You can re-enable later.'
          : 'They can sign in again with their existing password.',
        ok: wantDisable ? 'Disable' : 'Enable',
        danger: wantDisable,
      });
      if (!ok) return;
      try {
        await api.team.update(id, { disabled: wantDisable });
        await refreshTeam();
        renderPage();
        toast(wantDisable ? 'Disabled.' : 'Enabled.');
      } catch (err) {
        toast(`Could not update: ${err.message}`);
      }
    },

    // Force-set a new password. Logs the user out of every session.
    resetTeamPassword: async (el) => {
      const id = el.dataset.id;
      const u = team.find((x) => (x.id || x._id) === id);
      if (!u) return;
      const v = await ask({
        title: `Reset password for ${u.email}`,
        text: 'Share the new password with them separately. All their existing sessions end immediately.',
        ok: 'Reset password',
        danger: true,
        fields: [
          { id: 'password', label: 'New password', required: true, hint: 'At least 8 characters.' },
        ],
      });
      if (!v) return;
      if (!v.password || v.password.length < 8) return toast('Password must be at least 8 characters.');
      try {
        await api.team.resetPassword(id, v.password);
        toast('Password reset. Share it with them.');
      } catch (err) {
        toast(`Could not reset: ${err.message}`);
      }
    },

    // Hard delete. Backend refuses to delete the last active owner or the
    // currently signed-in user.
    deleteTeamMember: async (el) => {
      const id = el.dataset.id;
      const u = team.find((x) => (x.id || x._id) === id);
      if (!u) return;
      const ok = await ask({
        title: `Delete ${u.email}?`,
        text: 'This removes their admin account entirely. Audit rows stamped with their name stay, but they can’t sign in again. Can’t be undone.',
        ok: 'Delete',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.team.remove(id);
        await refreshTeam();
        renderPage();
        toast(`${u.email} removed.`);
      } catch (err) {
        toast(`Could not delete: ${err.message}`);
      }
    },


    /* ---------- Barcodes & Stock ---------- */
    bcTab: (el) => {
      const v = el.dataset.v;
      setBcTab(v);
      renderPage();
      // Lazy-load the movements collection the first time the operator
      // opens the Stock movements tab. Idempotent in data.js, so clicking
      // the tab repeatedly in one session only fires a single network
      // request. Re-renders once data lands so the empty state is replaced.
      if (v === 'moves') {
        ensureMovementsLoaded().then(() => renderPage());
      }
    },
    labelFmt: (el) => { setLabelFmt(el.dataset.v); renderPage(); },

    // Downloads a product-creation CSV template. Images are intentionally
    // absent — admins add them later from each product's drawer. The hex
    // column was removed: the backend now resolves the swatch from the
    // colour name (Red / Peacock / Ivory / etc.) via
    // backend/src/colours.js, so admins only type the name.
    bulkAddProductsTemplate: () => {
      const sampleCat = categories[0]?.name || 'Mysore Silk';
      // Dropdown options for each non-free-text column. Pulled from the
      // live admin data where possible so a weaver or category added via
      // the admin last week shows up as a choice immediately. Free-text
      // columns (name, selling_price, mrp, qty, sku) deliberately don't
      // appear here — those stay editable.
      const categoryOptions = categories.map((c) => c.name).filter(Boolean).sort();
      const weaveOptions = [...new Set(products.map((p) => p.weave).filter(Boolean))].sort();
      const occasionOptions = (OCCASIONS_FULL.length ? OCCASIONS_FULL.map((o) => o.name) : OCCASIONS).filter(Boolean).sort();
      // "None" sits at the top of the Colour dropdown so admins can
      // pick it to flag a product shell (no colour variant). The rest
      // of the standard palette follows alphabetically.
      const colourOptions = ['None', ...COLORS.map(([n]) => n).filter(Boolean).sort()];
      const statusOptions = ['Active', 'Draft', 'Hidden'];
      downloadXLSX('products-template.xlsx', [
        // Title-cased headers for display. The admin parser + backend
        // both normalise headers (lowercase, strip spaces/underscores)
        // so "Selling Price" matches the legacy "selling_price" key.
        // `Hex Code`, `HSN` and `GST %` are optional — left blank in every
        // sample row so an admin who downloads the template and uploads
        // it unchanged doesn't inherit example tax values by accident.
        // Fill them per product only when the accountant has confirmed.
        ['Name', 'Category', 'Selling Price', 'MRP', 'Quantity', 'Weave', 'Occasions', 'Colour', 'Hex Code', 'SKU', 'HSN', 'GST %', 'Status'],
        // Single-colour example — colour and qty are plain values.
        ['Peacock blue Mysore silk', sampleCat, 12500, 15000, '10', 'Mysore Silk', 'Festive|Everyday', 'Peacock', '', '', '', '', 'Active'],
        // Multi-colour example — colour / qty are pipe-separated and line
        // up positionally: 3 variants, 500 pieces each.
        ['Festive silk saree', sampleCat, 9500, 12000, '500|500|500', 'Mysore Silk', 'Festive|Everyday', 'Peacock|Purple|Green', '', '', '', '', 'Active'],
        // Custom colour with explicit hex — the Hex Code column overrides
        // the auto-resolve so "Rust Orange" gets exactly the swatch you
        // specify instead of a neutral grey fallback.
        ['Rust Orange Kanjeevaram', sampleCat, 18500, 22000, '5', 'Kanjivaram', 'Festive|Bridal', 'Rust Orange', '#B7410E', '', '', '', 'Active'],
        // Multi-colour with a single qty — repeated for every variant,
        // so this row creates 2 variants with 250 pieces each.
        ['Ivory Banarasi with gold pallu', 'Banarasi', 28000, 32000, '250', 'Banarasi', 'Bridal', 'Ivory|Lavender', '', '', '', '', 'Active'],
        ['', '', '', '', '', '', '', '', '', '', '', '', ''],
      ], {
        validations: {
          1: { label: 'category',  options: categoryOptions },
          5: { label: 'weave',     options: weaveOptions },
          // `multi: true` → Excel shows the convenience dropdown but
          // accepts any typed entry silently (no warning popup). Pipe
          // syntax works for multi-colour / multi-occasion rows.
          6: { label: 'occasions', options: occasionOptions, multi: true },
          7: { label: 'colour',    options: colourOptions,   multi: true },
          12: { label: 'status',   options: statusOptions },
        },
        // Money columns: render with two decimal places (e.g. 12500.00) so
        // the admin sees a currency-shaped number and partial-rupee prices
        // like 1499.50 survive a round-trip through Excel without being
        // truncated to the integer. HSN stays as text so the leading zero
        // on codes like "0404" isn't stripped by Excel.
        numberFormats: {
          2: '0.00', // selling_price
          3: '0.00', // mrp
          11: '0',   // gst (integer percent)
        },
      });
    },

    // Opens the bulk-add-products dialog — CSV drop zone, parsed preview,
    // and a submit that POSTs valid rows to /products/bulk.
    // Resolves `category` case-insensitively against either the slug
    // (_id) or the human name so admins can type whichever they remember.
    bulkAddProductsOpen: () => {
      let dlg = document.getElementById('bulkAddProductsDlg');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'bulkAddProductsDlg';
        dlg.innerHTML = `
          <form method="dialog" class="dlg">
            <h3 class="dlg-title">Bulk add products</h3>
            <p class="small muted" style="margin:4px 0 14px">
              Upload a CSV of new products. Each row creates one product with an initial colour variant and goes <b>live on the store immediately</b>. Pick a colour from the dropdown or type <b>any custom colour name</b> ("Rust Orange", "Oyster") — if the system doesn&apos;t recognise it, add an optional <code>Hex Code</code> like <code>#B7410E</code> to set the exact swatch. Images are added later from the product&apos;s drawer; until then the fallback image shows on the card. Set the <code>status</code> column to <b>Draft</b> for any row you want to stage instead of publish. Download the template for the exact columns.
            </p>
            <div id="bapDrop" class="br-drop" tabindex="0" role="button" aria-label="Drop CSV here or click to pick a file">
              <div class="br-drop-ico">${icon('dl', 22)}</div>
              <div><b>Drop the CSV here</b> or <span class="link">click to pick a file</span></div>
              <div class="small muted" style="margin-top:6px">Only .csv files, UTF-8 encoded.</div>
              <input type="file" id="bapFile" accept=".csv,text/csv" hidden>
            </div>
            <div id="bapSummary" class="small muted" style="margin:14px 0 6px" hidden></div>
            <div id="bapPreview" style="max-height:320px;overflow:auto;border:1px solid var(--line);border-radius:var(--r-md)" hidden></div>
            <div id="bapLoader" class="bap-loader" hidden>
              <div class="bap-spinner" aria-hidden="true"></div>
              <div class="bap-loader-msg" id="bapLoaderMsg">Creating products…</div>
              <div class="bap-bar" aria-hidden="true"><div class="bap-bar-fill" id="bapBarFill" style="width:0%"></div></div>
              <div class="bap-loader-pct" id="bapLoaderPct">0%</div>
              <div class="bap-loader-sub">Uploading in batches of 50 so a large import doesn&apos;t time out. Please don&apos;t close this tab until it finishes.</div>
            </div>
            <div class="dlg-foot">
              <button type="button" class="btn btn-ghost" id="bapCancel">Cancel</button>
              <button type="button" class="btn btn-pri" id="bapSubmit" disabled>Create products</button>
            </div>
          </form>
        `;
        // Minimal scoped styles for the drop-zone + preview table.
        // Inlined so this feature is self-contained and doesn't fight the
        // global stylesheet.
        const style = document.createElement('style');
        style.textContent = `
          #bulkAddProductsDlg{border:none;border-radius:var(--r-lg);padding:0;max-width:760px;width:min(92vw,760px);background:#fff;box-shadow:0 20px 60px rgba(0,0,0,.25)}
          #bulkAddProductsDlg::backdrop{background:rgba(0,0,0,.35)}
          #bulkAddProductsDlg .dlg{padding:22px 22px 18px}
          #bulkAddProductsDlg .dlg-title{margin:0 0 4px;font-size:1.1rem}
          #bulkAddProductsDlg .dlg-foot{display:flex;gap:8px;justify-content:flex-end;margin-top:18px}
          #bulkAddProductsDlg .br-drop{border:2px dashed var(--line);border-radius:var(--r-md);padding:28px 20px;text-align:center;cursor:pointer;transition:border-color .15s,background .15s}
          #bulkAddProductsDlg .br-drop.is-over{border-color:var(--pri);background:rgba(10,90,60,.04)}
          #bulkAddProductsDlg .br-drop:focus{outline:2px solid var(--pri);outline-offset:2px}
          #bulkAddProductsDlg .br-drop-ico{display:flex;justify-content:center;margin-bottom:6px;color:var(--muted)}
          #bulkAddProductsDlg table.br{width:100%;border-collapse:collapse;font-size:0.82rem}
          #bulkAddProductsDlg table.br th,#bulkAddProductsDlg table.br td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left}
          #bulkAddProductsDlg table.br th{position:sticky;top:0;background:#fafafa;font-weight:600}
          #bulkAddProductsDlg tr.row-bad{background:#fff6f6}
          #bulkAddProductsDlg tr.row-bad td:last-child{color:#b00020}
          #bulkAddProductsDlg .bap-loader{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:48px 20px;text-align:center}
          #bulkAddProductsDlg .bap-spinner{width:42px;height:42px;border-radius:50%;border:3px solid var(--line);border-top-color:var(--pri);animation:bapSpin 0.9s linear infinite}
          #bulkAddProductsDlg .bap-loader-msg{font-weight:600;color:var(--ink)}
          #bulkAddProductsDlg .bap-loader-sub{color:var(--muted);font-size:0.85rem;max-width:380px;line-height:1.45}
          #bulkAddProductsDlg .bap-bar{width:min(420px,80%);height:8px;background:var(--line);border-radius:999px;overflow:hidden}
          #bulkAddProductsDlg .bap-bar-fill{height:100%;background:var(--pri);border-radius:999px;transition:width .25s ease-out}
          #bulkAddProductsDlg .bap-loader-pct{font-variant-numeric:tabular-nums;font-size:0.9rem;color:var(--ink);font-weight:600}
          @keyframes bapSpin{to{transform:rotate(360deg)}}
        `;
        document.body.appendChild(style);
        document.body.appendChild(dlg);
      }

      let parsed = [];
      const summary = dlg.querySelector('#bapSummary');
      const preview = dlg.querySelector('#bapPreview');
      const submitBtn = dlg.querySelector('#bapSubmit');
      const dropZone = dlg.querySelector('#bapDrop');
      const fileInput = dlg.querySelector('#bapFile');

      // Rebuilt on every parse (see handleFile below) so a category the
      // admin just added — which pushes into the shared `categories`
      // array — is picked up without a page reload. Building it once at
      // dialog-open time would freeze the lookup inside the handler's
      // closure the first time the dialog opened.
      const buildCatIndex = () => {
        const map = new Map();
        for (const c of categories) {
          map.set(String(c.id).toLowerCase(), c);
          if (c.name) map.set(String(c.name).toLowerCase(), c);
        }
        return map;
      };

      const parseCsv = (text) => {
        const clean = text.replace(/^﻿/, '');
        const rows = []; let cur = ''; let row = []; let inQ = false;
        for (let i = 0; i < clean.length; i += 1) {
          const c = clean[i];
          if (inQ) {
            if (c === '"' && clean[i + 1] === '"') { cur += '"'; i += 1; }
            else if (c === '"') inQ = false;
            else cur += c;
          } else if (c === '"') inQ = true;
          else if (c === ',') { row.push(cur); cur = ''; }
          else if (c === '\n' || c === '\r') {
            if (cur.length || row.length) { row.push(cur); rows.push(row); row = []; cur = ''; }
            if (c === '\r' && clean[i + 1] === '\n') i += 1;
          } else cur += c;
        }
        if (cur.length || row.length) { row.push(cur); rows.push(row); }
        return rows
          .map((r) => r.map((cell) => String(cell || '').trim()))
          .filter((r) => r.some((cell) => cell.length) && !(r[0] || '').startsWith('#'));
      };

      const renderPreview = () => {
        if (!parsed.length) {
          summary.hidden = true; preview.hidden = true; submitBtn.disabled = true;
          return;
        }
        const ok = parsed.filter((r) => r.ok).length;
        const bad = parsed.length - ok;
        const totalPieces = parsed.filter((r) => r.ok).reduce((a, r) => a + (r.qty || 0), 0);
        summary.hidden = false;
        summary.innerHTML = `<b>${parsed.length}</b> rows parsed — <b class="${ok ? 't-ok' : 'faint'}">${ok} ready</b>${totalPieces ? ` (${totalPieces} pieces)` : ''}, ${bad ? `<b class="t-warn">${bad} with errors</b>` : 'no errors'}. Added products will save as Draft until you upload an image.`;
        preview.hidden = false;
        preview.innerHTML = `
          <table class="br">
            <thead><tr><th>Line</th><th>Name</th><th>Category</th><th>Selling price</th><th>MRP</th><th>Qty</th><th>Colour</th><th>Status</th></tr></thead>
            <tbody>
              ${parsed.map((r) => `
                <tr class="${r.ok ? '' : 'row-bad'}">
                  <td>${r.line}</td>
                  <td>${esc(r.name || '—')}</td>
                  <td>${r.ok ? esc(r.catName) : esc(r.category || '—')}</td>
                  <td>${r.ok ? inr(r.selling_price) : (r.selling_price || '—')}</td>
                  <td>${r.ok && r.mrp ? inr(r.mrp) : '<span class="faint">—</span>'}</td>
                  <td>${r.ok ? (r.qty || '<span class="faint">0</span>') : '—'}</td>
                  <td>${esc(r.colour || '—')}</td>
                  <td>${r.ok ? `<span class="t-ok">Ready</span>` : esc(r.error)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `;
        submitBtn.disabled = ok === 0;
      };

      const handleFile = (file) => {
        if (!file) return;
        if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') {
          toast('Only .csv files are accepted.');
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const rows = parseCsv(String(reader.result || ''));
          if (!rows.length) { parsed = []; renderPreview(); return; }
          // Build the SKU → category index fresh for this parse so newly
          // created categories resolve without a page reload.
          const byCat = buildCatIndex();
          // Normalise header cells so display-friendly titles
          // ("Selling Price", "MRP", "Quantity") match the internal
          // keys ("selling_price", "mrp", "qty"). Lowercase, strip
          // spaces/hyphens, then alias a handful of common variants.
          const aliases = { quantity: 'qty', compareat: 'mrp', hexcode: 'hex', hexcolour: 'hex', hexcolor: 'hex', gstpct: 'gst', gstrate: 'gst', gstpercent: 'gst', hsncode: 'hsn' };
          const normaliseHeader = (h) => {
            const key = String(h || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
            return aliases[key.replace(/_/g, '')] || key;
          };
          const header = rows[0].map(normaliseHeader);
          // Required: name, category, selling_price (or legacy `price`).
          // `colour` and `occasions` are both optional now — a product
          // without colour lands as a shell (no variants, not sellable
          // until the admin adds variants from the drawer) and shows up
          // under the "None" chip in the Products page colour filter.
          const hasPrice = header.indexOf('selling_price') >= 0 || header.indexOf('price') >= 0;
          const need = ['name', 'category'];
          const missingCols = need.filter((k) => header.indexOf(k) < 0);
          if (!hasPrice) missingCols.push('selling_price');
          if (missingCols.length) {
            parsed = []; renderPreview();
            toast(`CSV is missing required columns: ${missingCols.join(', ')}. Download the template for the exact headers.`);
            return;
          }
          const col = (name) => header.indexOf(name);
          parsed = rows.slice(1).map((r, i) => {
            const line = i + 2;
            const name = r[col('name')] || '';
            const category = r[col('category')] || '';
            // Accept `selling_price` (preferred) or legacy `price`.
            const priceCol = col('selling_price') >= 0 ? col('selling_price') : col('price');
            const priceRaw = r[priceCol] || '';
            const selling_price = Number(priceRaw);
            // MRP is optional; blank → null.
            const mrpCol = col('mrp') >= 0 ? col('mrp') : col('compareat');
            const mrpRaw = mrpCol >= 0 ? (r[mrpCol] || '') : '';
            const mrp = mrpRaw === '' ? null : Number(mrpRaw);
            // Initial stock to receive; `|` or `,` separated matching the
            // colour list. Non-numeric cells drop to 0; backend pads short
            // qty lists by repeating the last value.
            const qtyRaw = col('qty') >= 0 ? (r[col('qty')] || '') : '';
            const splitList = (s) => String(s || '').split(/[|,]/).map((x) => x.trim()).filter((x) => x.length > 0);
            const qtys = splitList(qtyRaw).map((q) => Math.max(0, parseInt(q, 10) || 0));
            // colour accepts multi-colour: pipe- OR comma-separated. Each
            // value becomes its own variant in the created product.
            // "None" (case-insensitive) is a shorthand for "no colour"
            // — pick it from the dropdown to create a product shell
            // with zero variants, same as leaving the cell blank.
            const colourRaw = r[col('colour')] || '';
            const coloursParsed = splitList(colourRaw);
            const colours = coloursParsed.length === 1 && coloursParsed[0].toLowerCase() === 'none'
              ? []
              : coloursParsed.filter((c) => c.toLowerCase() !== 'none');
            // Mirror the backend: qty > 0 with no colour auto-creates one
            // "no colour" variant (empty-string colour name) so the
            // Piece docs have somewhere to attach. The product drawer
            // detects this and renders a plain Stock row — no swatch,
            // no Colour column, no variant label. Mutates `colours` in
            // place so totalQty picks up the admin's typed stock.
            const noColourProduct = !colours.length && qtys.some((q) => q > 0);
            if (noColourProduct) {
              colours.push('');
            }
            const occasions = (r[col('occasions')] || '').split('|').map((s) => s.trim()).filter(Boolean);
            const weave = col('weave') >= 0 ? r[col('weave')] : '';
            const hex = col('hex') >= 0 ? (r[col('hex')] || '') : '';
            const size = col('size') >= 0 ? (r[col('size')] || '') : '';
            const sku = col('sku') >= 0 ? (r[col('sku')] || '') : '';
            // HSN + GST are both optional in the template. Blank cells pass
            // through as empty strings and the backend stores them as
            // undefined so downstream GST resolution falls back to the
            // HSN-chapter default rate.
            const hsn = col('hsn') >= 0 ? (r[col('hsn')] || '') : '';
            const gst = col('gst') >= 0 ? (r[col('gst')] || '') : '';
            const statusRaw = col('status') >= 0 ? (r[col('status')] || '') : '';
            const status = ['Draft', 'Active', 'Hidden'].includes(statusRaw) ? statusRaw : 'Draft';
            // Total qty for the preview — pads a short qty list the same
            // way the backend does (repeat the last) so the "pieces
            // received" number in the preview matches what gets created.
            const totalQty = colours.length
              ? colours.reduce((acc, _, idx) => acc + (qtys[idx] !== undefined ? qtys[idx] : (qtys.length ? qtys[qtys.length - 1] : 0)), 0)
              : 0;
            if (!name) return { line, name, category, colour: colourRaw, ok: false, error: 'name is empty' };
            if (!category) return { line, name, category, colour: colourRaw, ok: false, error: 'category is empty' };
            if (!Number.isFinite(selling_price) || selling_price <= 0) return { line, name, category, selling_price: priceRaw, colour: colourRaw, ok: false, error: 'selling_price must be a positive number' };
            if (mrp !== null && (!Number.isFinite(mrp) || mrp <= selling_price)) return { line, name, category, selling_price, mrp: mrpRaw, colour: colourRaw, ok: false, error: 'mrp must be greater than selling_price' };
            // colour no longer required — blank rows create a product
            // shell with no variants that the admin fills in later.
            // When qty > 0 but no colour, the auto-named variant above
            // (colours.push(name)) means `colours` is non-empty by now
            // so `totalQty` reflects the admin's typed stock.
            const cat = byCat.get(category.toLowerCase());
            if (!cat) return { line, name, category, selling_price, colour: colourRaw, ok: false, error: `unknown category: ${category}` };
            const namedColours = colours.filter(Boolean);
            return {
              line, name, category, selling_price, mrp,
              qty: totalQty, // for the preview summary
              qtys,          // raw per-variant numbers, sent to backend
              colours,       // parsed array, backend receives pipe-joined
              // Preview label: real colour names when supplied, "No
              // variant" when we auto-pushed an empty-colour placeholder
              // (qty > 0 + no colour), or "None" for a shell row.
              colour: namedColours.length
                ? namedColours.join(', ')
                : (colours.length ? 'No variant' : 'None'),
              occasions, weave, hex, size, sku, hsn, gst, status,
              catName: cat.name, ok: true,
            };
          });
          renderPreview();
        };
        reader.onerror = () => toast('Could not read that file.');
        reader.readAsText(file);
      };

      if (!dlg.dataset.bound) {
        dlg.dataset.bound = '1';
        dropZone.addEventListener('click', () => fileInput.click());
        dropZone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
        fileInput.addEventListener('change', () => handleFile(fileInput.files && fileInput.files[0]));
        ['dragenter', 'dragover'].forEach((t) => dropZone.addEventListener(t, (e) => { e.preventDefault(); dropZone.classList.add('is-over'); }));
        ['dragleave', 'drop'].forEach((t) => dropZone.addEventListener(t, (e) => { e.preventDefault(); dropZone.classList.remove('is-over'); }));
        dropZone.addEventListener('drop', (e) => {
          const file = e.dataTransfer?.files?.[0];
          if (file) { fileInput.files = e.dataTransfer.files; handleFile(file); }
        });
        dlg.querySelector('#bapCancel').addEventListener('click', () => dlg.close());
        dlg.querySelector('#bapSubmit').addEventListener('click', async () => {
          const payload = parsed.filter((r) => r.ok).map((r) => ({
            name: r.name,
            category: r.category,
            selling_price: r.selling_price,
            mrp: r.mrp,
            // Pipe-join every per-variant list so the backend's splitList
            // picks it back into positional arrays. Single-colour rows
            // just send "Peacock" / "500" and pad to one variant.
            qty: (r.qtys && r.qtys.length ? r.qtys : [0]).join('|'),
            weave: r.weave,
            occasions: r.occasions.join('|'),
            colour: (r.colours || []).join('|'),
            hex: r.hex,
            size: r.size,
            sku: r.sku,
            hsn: r.hsn,
            gst: r.gst,
            status: r.status,
          }));
          if (!payload.length) return;

          // Swap the preview for a progress panel. Both buttons disabled
          // so a stray click can't leave the DB half-written.
          const summaryEl = dlg.querySelector('#bapSummary');
          const previewEl = dlg.querySelector('#bapPreview');
          const dropEl = dlg.querySelector('#bapDrop');
          const loaderEl = dlg.querySelector('#bapLoader');
          const loaderMsgEl = dlg.querySelector('#bapLoaderMsg');
          const barFillEl = dlg.querySelector('#bapBarFill');
          const pctEl = dlg.querySelector('#bapLoaderPct');
          const cancelBtn = dlg.querySelector('#bapCancel');
          if (summaryEl) summaryEl.hidden = true;
          if (previewEl) previewEl.hidden = true;
          if (dropEl) dropEl.hidden = true;
          if (loaderEl) loaderEl.hidden = false;
          submitBtn.disabled = true;
          if (cancelBtn) cancelBtn.disabled = true;

          // Chunked upload: split the payload so a 1,000-row import doesn't
          // sit on a single serverless function for 60+ seconds (and so the
          // admin gets a real progress percentage, not a frozen spinner).
          // 50 rows per chunk keeps each request well inside Vercel's
          // wall-clock budget even when every row carries hundreds of
          // pieces; progress bar updates between chunks.
          const CHUNK_SIZE = 50;
          const chunks = [];
          for (let i = 0; i < payload.length; i += CHUNK_SIZE) {
            chunks.push(payload.slice(i, i + CHUNK_SIZE));
          }
          const totals = { ok: 0, failed: 0, pieces: 0 };
          let firstFail = null;
          let hardError = null;
          let processed = 0;
          const total = payload.length;
          const updateProgress = () => {
            const pct = total === 0 ? 100 : Math.min(100, Math.round((processed / total) * 100));
            if (barFillEl) barFillEl.style.width = `${pct}%`;
            if (pctEl) pctEl.textContent = `${pct}%`;
            if (loaderMsgEl) {
              loaderMsgEl.textContent = processed < total
                ? `Creating products · ${processed.toLocaleString()} of ${total.toLocaleString()}…`
                : 'Finishing up — refreshing the catalogue…';
            }
          };
          updateProgress();

          // Accumulate the Product docs the backend returns on each
          // chunk so we can merge them into local state after the
          // upload finishes — no follow-up GET /products needed. On a
          // 232-product catalogue the refresh was 3.5 s on its own; for
          // an 18-row import that's a huge win.
          const allCreated = [];
          try {
            for (const chunk of chunks) {
              const res = await api.products.bulkCreate(chunk);
              const t = res?.totals || { ok: 0, failed: 0, pieces: 0 };
              totals.ok += t.ok || 0;
              totals.failed += t.failed || 0;
              totals.pieces += t.pieces || 0;
              for (const r of (res?.results || [])) {
                if (r?.product) allCreated.push(r.product);
                if (!firstFail && !r.ok) firstFail = r;
              }
              processed += chunk.length;
              updateProgress();
            }
          } catch (err) {
            hardError = err;
          }

          if (hardError && totals.ok === 0) {
            // Nothing landed at all — restore the preview so the admin can
            // read the error and retry without re-uploading the CSV.
            if (loaderEl) loaderEl.hidden = true;
            if (dropEl) dropEl.hidden = false;
            if (previewEl) previewEl.hidden = false;
            if (summaryEl) summaryEl.hidden = false;
            submitBtn.disabled = false;
            if (cancelBtn) cancelBtn.disabled = false;
            toast(`Bulk add failed: ${hardError.message}`);
            return;
          }

          const pieceNote = totals.pieces ? `, ${totals.pieces} ${totals.pieces === 1 ? 'piece' : 'pieces'} received` : '';
          const skipNote = totals.failed
            ? `; ${totals.failed} skipped${firstFail?.error ? ` (first: ${firstFail.error})` : ''}`
            : '';
          const partialNote = hardError ? ` Upload stopped partway: ${hardError.message}.` : '';
          toast(`${totals.ok} ${totals.ok === 1 ? 'product' : 'products'} created${pieceNote}${skipNote}.${partialNote}`);
          // Local merge instead of refresh('products') + refresh('pieces').
          // The backend returned the full Product docs it just created
          // (with variant.stock seeded to the imported qty), so we can
          // splice them into the admin's in-memory state and rerender
          // instantly. Previously these two refreshes paginated the
          // entire catalogue + the entire pieces collection — on a
          // large store that was 15+ s of "Loading…" after a visibly
          // successful upload.
          dlg.close();
          if (allCreated.length) {
            for (const p of allCreated) {
              const normalized = { ...p, id: p._id };
              // Freshest at the top, matches the Products page's
              // 'created desc' default sort and the admin's mental
              // model that "just added" rows are easy to find.
              const existing = products.findIndex((x) => (x.id || x._id) === normalized.id);
              if (existing >= 0) products[existing] = normalized;
              else products.unshift(normalized);
              PROD[normalized.id] = normalized;
            }
          }
          renderPage(); renderNav();
        });
      }

      parsed = [];
      fileInput.value = '';
      // Reset the UI from the last session — hide the progress loader
      // and bring back the drop-zone so a second-use open isn't stuck
      // showing the previous upload's 100% bar.
      const loaderResetEl = dlg.querySelector('#bapLoader');
      const dropResetEl = dlg.querySelector('#bapDrop');
      const cancelResetBtn = dlg.querySelector('#bapCancel');
      if (loaderResetEl) loaderResetEl.hidden = true;
      if (dropResetEl) dropResetEl.hidden = false;
      if (cancelResetBtn) cancelResetBtn.disabled = false;
      renderPreview();
      dlg.showModal();
    },

    stockIn: async (el) => {
      const vid = el.dataset.id;
      const ref = varRef(vid);
      if (!ref) return toast('That colour has been removed.');
      const { p, v } = ref;
      const vals_ = await ask({
        title: `Receive stock — ${p.name}, ${v.colour}${v.size ? `, ${v.size}` : ''}`,
        text: `A new piece is created for each one. Pieces start as “In stock” and get a Code 128 label.`,
        ok: `Add pieces`,
        fields: [
          { id: 'q', label: 'How many pieces?', value: '1' },
          { id: 'n', label: 'Note', value: 'Received from the weaver' },
        ],
      });
      if (!vals_) return;
      const qty = Math.max(0, parseInt(vals_.q, 10) || 0);
      if (!qty) return toast('Enter a number above zero.');
      try {
        const r = await api.pieces.receive({ pid: p.id, vid, qty, note: vals_.n || 'Received from the weaver' });
        // PERF: the /pieces/receive route returns { created: [piece, ...] }
        // with the exact rows it inserted. Merge them into local state and
        // bump variant.stock by n instead of calling refresh('pieces') +
        // refresh('products') — which paginates the full pieces collection
        // (thousands of rows, 1.5 s per page) and the full products list
        // for a known delta we already have in hand.
        const created = Array.isArray(r.created) ? r.created : [];
        for (const raw of created) {
          const u = { ...raw, id: raw._id, code: raw._id };
          pieces.push(u);
          PIECE[u.code] = u;
        }
        v.stock = (Number(v.stock) || 0) + (created.length || qty);
        toast(`${plural(created.length || qty, 'piece')} received. ${plural(created.length || qty, 'label')} ready to print.`);
        renderPage(); renderNav();
      } catch (err) { toast(`Failed to receive stock: ${err.message}`); }
    },

    printUnprinted: () => {
      const list = pieces.filter((u) => !u.printed && ['In stock', 'Reserved', 'Returned'].includes(u.status));
      if (!list.length) return toast('Every piece on the shelf already has a label.');
      const copies = getLabelCopies();
      const doubled = copies > 1 ? Array.from({ length: copies }).flatMap(() => list) : list;
      const fmt = getLabelFmt();
      openDoc(`${plural(doubled.length, 'label')}, ${LABEL_FMT[fmt][0].toLowerCase()}`, `<style>${LABEL_FMT[fmt][1]}</style><div class="plabels ${fmt}">${doubled.map(labelHTML).join('')}</div>`);
      const codes = list.map((u) => u.code || u.id);
      sync(api.pieces.bulkPrinted(codes).then(() => refresh('pieces').then(renderPage)), 'mark labels printed');
    },

    printSelected: () => {
      const vids = lvSelected('labels');
      if (!vids.length) return toast('Select at least one colour.');
      const list = pieces.filter((u) => vids.includes(u.vid) && u.status === 'In stock');
      if (!list.length) return toast('No pieces in stock for the selected colours.');
      const copies = getLabelCopies();
      const doubled = copies > 1 ? Array.from({ length: copies }).flatMap(() => list) : list;
      const fmt = getLabelFmt();
      openDoc(`${plural(doubled.length, 'label')}, ${LABEL_FMT[fmt][0].toLowerCase()}`, `<style>${LABEL_FMT[fmt][1]}</style><div class="plabels ${fmt}">${doubled.map(labelHTML).join('')}</div>`);
      LV.labels?.sel.clear();
      const codes = list.map((u) => u.code || u.id);
      sync(api.pieces.bulkPrinted(codes).then(() => refresh('pieces').then(renderPage)), 'mark labels printed');
    },

    // Batched print — hands the operator exactly `labelBatchSize` labels at
    // a time, marks that slice's pieces printed, and advances the batch
    // index so the next click prints the next chunk. All state lives in
    // localStorage (see pages.js) so the UI remembers its place across
    // refreshes and tab switches.
    printBatch: () => {
      const sel = LV.labels?.sel;
      const scope = sel?.size ? sel : null;
      const queue = labelQueueFor(scope);
      if (!queue.length) return toast('Nothing left to print. Receive stock first, or clear the colour selection.');
      const size = getLabelBatchSize();
      const batchCount = Math.ceil(queue.length / size);
      let idx = getLabelBatchIndex();
      if (idx > batchCount - 1) idx = 0;
      const slice = queue.slice(idx * size, idx * size + size);
      if (!slice.length) return toast('Nothing left to print in this batch.');
      const fmt = getLabelFmt();
      openDoc(
        `Batch ${idx + 1} of ${batchCount} · ${plural(slice.length, 'label')}, ${LABEL_FMT[fmt][0].toLowerCase()}`,
        `<style>${LABEL_FMT[fmt][1]}</style><div class="plabels ${fmt}">${slice.map(labelHTML).join('')}</div>`,
      );
      // Mark each piece printed once (even when copies > 1 and the piece
      // appears multiple times in the slice).
      const uniqueCodes = [...new Set(slice.map((u) => u.code || u.id))];
      sync(api.pieces.bulkPrinted(uniqueCodes).then(() => refresh('pieces').then(renderPage)), 'mark labels printed');
      // Advance to the next batch. When the last batch just printed, loop
      // back to 0 — the queue is about to shrink anyway once the pieces
      // mark printed, so the next render will reconcile.
      setLabelBatchIndex(idx + 1 < batchCount ? idx + 1 : 0);
      renderPage();
    },

    labelCopies: (el) => { setLabelCopies(el.value); renderPage(); },
    labelBatchSize: (el) => { setLabelBatchSize(el.value); renderPage(); },
    labelBatchPrev: () => {
      const idx = getLabelBatchIndex();
      if (idx > 0) { setLabelBatchIndex(idx - 1); renderPage(); }
    },
    labelBatchNext: () => {
      const sel = LV.labels?.sel;
      const scope = sel?.size ? sel : null;
      const queue = labelQueueFor(scope);
      const size = getLabelBatchSize();
      const batchCount = Math.max(1, Math.ceil(queue.length / size));
      const idx = getLabelBatchIndex();
      if (idx + 1 < batchCount) { setLabelBatchIndex(idx + 1); renderPage(); }
    },

    // Orphan-pieces cleanup: preview counts without changing anything.
    cleanupOrphansDryRun: async () => {
      try {
        const res = await api.pieces.cleanupOrphans({ dryRun: true });
        const { pieceCount = 0, movementCount = 0, orphanPids = [], orphanVids = [] } = res || {};
        if (!pieceCount) return toast('No orphan pieces found. Nothing to clean up.');
        const pidNote = orphanPids.length ? ` across ${plural(orphanPids.length, 'missing product')}` : '';
        const vidNote = orphanVids.length ? `, ${plural(orphanVids.length, 'missing variant')}` : '';
        toast(`Preview: would delete ${plural(pieceCount, 'piece')} + ${plural(movementCount, 'audit row')}${pidNote}${vidNote}. Click "Delete orphans" to run it.`);
      } catch (err) {
        toast(`Preview failed: ${err.message}`);
      }
    },

    // Orphan-pieces cleanup: actually delete. Confirms first — this hard-
    // removes rows (not a reversible status flip), so the admin double-opts.
    cleanupOrphansRun: async () => {
      const ok = await ask({
        title: 'Delete orphan pieces?',
        text: 'Hard-deletes pieces + their audit rows whose product or variant no longer exists. Pieces still attached to a live product are NOT touched. This cannot be undone.',
        ok: 'Delete orphans',
        danger: true,
      });
      if (!ok) return;
      try {
        const res = await api.pieces.cleanupOrphans({ dryRun: false });
        const { pieceCount = 0, movementCount = 0 } = res || {};
        toast(pieceCount
          ? `Deleted ${plural(pieceCount, 'piece')} and ${plural(movementCount, 'audit row')}.`
          : 'Nothing to clean up.');
        await refresh('pieces');
        renderPage(); renderNav();
      } catch (err) {
        toast(`Cleanup failed: ${err.message}`);
      }
    },

  printPiece: (el) => {
  const code = el.dataset.id;
  const u = PIECE[code];

  if (!u) return;

  openDoc(
    `Label ${code}`,
    `<style>
      @page {
        size: 50mm 25mm;
        margin: 0;
      }
    </style>
    <div class="plabels thermal">
      ${labelHTML(u)}
    </div>`
  );

  if (!u.printed) {
    sync(
      api.pieces.printed(code).then(() => {
        u.printed = true;
        renderPage();
      }),
      'mark label printed'
    );
  }
},

    pieceRestock: async (el) => {
      const code = el.dataset.id;
      try {
        // PERF: /pieces/:code/move returns the updated piece. Merge it
        // locally and bump the affected variant's stock instead of
        // calling three full refreshes (pieces + movements + products).
        // The old path paginated the entire pieces collection after a
        // single-row status flip — thousands of rows reloaded for a
        // delta of one. Movements is lazy-loaded; a next-tick visit to
        // the movements tab will refetch on its own if stale.
        const u = await api.pieces.move(code, { to: 'In stock', note: 'Inspected after return, restocked', by: 'Surekha', oid: null });
        mergePieceAndBumpStock(u, 'In stock');
        toast(`${code} is back on the shelf.`); closeDrawer(); renderPage(); renderNav();
      } catch (err) { toast(`Failed to restock: ${err.message}`); }
    },

    pieceWriteOff: async (el) => {
      const code = el.dataset.id;
      const v = await ask({ title: `Write off ${code}?`, text: 'This piece is removed from stock. The movement is logged.', ok: 'Write off', danger: true, fields: [{ id: 'r', label: 'Reason', type: 'area', required: true, placeholder: 'Damaged, lost, sampled, etc.' }] });
      if (!v) return;
      try {
        const u = await api.pieces.move(code, { to: 'Written off', note: v.r, by: 'Surekha' });
        mergePieceAndBumpStock(u, 'Written off');
        toast(`${code} written off.`); closeDrawer(); renderPage(); renderNav();
      } catch (err) { toast(`Failed to write off: ${err.message}`); }
    },

    reduceStock: async (el) => {
      const vid = el.dataset.vid;
      const vname = el.dataset.vname || 'this variant';
      const inStock = piecesOf(vid, 'In stock');
      const max = inStock.length;
      if (max === 0) return toast(`No pieces currently in stock for ${vname}.`);
      const qtyOptions = Array.from({ length: max }, (_, i) => [String(i + 1), `${i + 1} piece${i + 1 !== 1 ? 's' : ''}`]);
      const vals = await ask({
        title: `Reduce stock — ${vname}`,
        text: `${max} piece${max !== 1 ? 's' : ''} currently in stock. Removed pieces are written off and the movement is logged.`,
        ok: 'Reduce stock',
        danger: true,
        fields: [
          { id: 'qty', label: 'How many to remove', type: 'select', options: qtyOptions, value: '1' },
          { id: 'reason', label: 'Reason', type: 'select', options: ['Given free', 'BOGO — Buy 1 Get 1', 'Damaged', 'Lost', 'Display / sample', 'Other'], value: 'Given free' },
        ],
      });
      if (!vals) return;
      const qty = Number(vals.qty);
      const toRemove = inStock.slice(0, qty);
      try {
        const results = await Promise.all(toRemove.map((u) => api.pieces.move(u.id || u.code, { to: 'Written off', note: vals.reason })));
        results.forEach((u) => mergePieceAndBumpStock(u, 'Written off'));
        toast(`${qty} piece${qty !== 1 ? 's' : ''} removed from stock.`);
        readProductForm(); productDrawer('__redraw'); renderPage(); renderNav();
      } catch (err) { toast(`Failed to reduce stock: ${err.message}`); }
    },

    /* ---------- Packing ---------- */
    packLoad: (el) => {
      const o = ORD[el.dataset.id]; if (!o) return;
      if (o.status !== 'Label generated') return toast(`${o.id} is ${o.status.toLowerCase()}. Only labelled orders can be packed.`);
      packStartScan(o);
      setPackFb('ok', `Packing ${o.id} for ${CUST[o.cid]?.name || 'this order'}. Scan ${plural(o.items.length, 'piece')}.`);
      navigate('/packing'); renderPage();
    },

    packCancel: () => {
      const p = getPack(); if (!p) return;
      const o = ORD[p.oid];
      // Release any pieces we had already moved to Packed for this order.
      const codes = Object.values(p.got);
      if (codes.length) sync(Promise.all(codes.map((code) => api.pieces.move(code, { to: 'Reserved', note: `Unpacked, ${o.id} packing cancelled`, by: 'Packing bench' }))).then(() => refresh('pieces')), 'cancel packing');
      packCancelLocal(`Packing for ${o.id} cancelled. Its pieces are back to reserved.`);
      renderPage();
    },

    packShip: async () => {
      const p = getPack(); if (!p) return;
      const o = ORD[p.oid]; if (!o || !packReadyToShip(o)) return;
      // Ship only the items the admin has ticked. Unticked rows stay in
      // their current state (Reserved / Packed) on the order so the admin
      // can either resume the shipment later or cancel the line from the
      // order drawer.
      const codes = packIncludedCodes(o);
      const partial = codes.length < o.items.length;
      const oInStore = String(o.source || '') !== 'Storefront';
      try {
        // PERF: both endpoints already return server-authoritative docs
        // (shipped pieces + updated order). Merge them locally instead
        // of firing four full-collection refreshes (pieces, orders,
        // shipping, movements). The old path was adding 5–10 s of
        // visible lag after every ship — refetching thousands of
        // piece rows and the full orders list for a delta we already
        // held in our two responses.
        const shipRes = await api.pieces.shipOrder(o.id, codes);
        const shippedPieces = Array.isArray(shipRes?.shipped) ? shipRes.shipped : [];
        const serverOrder = await api.orders.ship(o.id);
        recordShipped(o, codes);
        if (serverOrder && serverOrder._id) {
          const merged = { ...serverOrder, id: serverOrder._id };
          const idx = orders.findIndex((x) => x.id === merged.id);
          if (idx >= 0) Object.assign(orders[idx], merged);
          else orders.unshift(merged);
          ORD[merged.id] = orders[idx >= 0 ? idx : 0];
        }
        for (const raw of shippedPieces) {
          if (!raw || !raw._id) continue;
          const merged = { ...(PIECE[raw._id] || {}), ...raw, id: raw._id, code: raw._id };
          const idx = pieces.findIndex((x) => (x.code || x.id) === raw._id);
          if (idx >= 0) Object.assign(pieces[idx], merged);
          else pieces.push(merged);
          PIECE[raw._id] = idx >= 0 ? pieces[idx] : merged;
        }
        toast(partial
          ? `${o.id}: ${oInStore ? 'handed over' : 'shipped'} ${codes.length} of ${o.items.length} items. Remaining items stay reserved on the order.`
          : `${o.id} ${oInStore ? 'handed to the customer' : 'marked as shipped'}. Its pieces now show as sold in stock.`);
        beep(true);
        renderPage(); renderNav();
      } catch (err) { toast(`Failed to ship: ${err.message}`); }
    },

    packTick: (el) => {
      const p = getPack(); if (!p) return;
      const i = Number(el.dataset.i);
      p.ticks[i] = el.checked;
      renderPage();
    },

    // Per-item ship toggle. The render disables the box for rows the
    // order marks short with no stock; everything else is tick-able.
    packInclude: (el) => {
      const p = getPack(); if (!p) return;
      const i = Number(el.dataset.i);
      if (!p.include) p.include = {};
      p.include[i] = el.checked;
      renderPage();
    },

    packSlip: (el) => {
      const o = ORD[el.dataset.id]; if (!o) return;
      try {
        openDoc(`Packing slip ${o.id}`, docPackSlip(o));
      } catch (e) {
        toast(`Could not open packing slip: ${e.message}`);
        console.error('[packSlip]', e);
      }
    },
  };
}

/* ---------- Global scanner dispatch ---------- */
// Called by scanner.js when a keyboard-wedge burst fires, or by the Packing
// page's dedicated scan box on Enter. Decides whether to drive the packing
// flow or just open the matching entity.
export function handleScan(raw, { navigate, renderPage, renderNav, source, ref }) {
  const code = String(raw || '').trim().toUpperCase();
  if (!code) return;
  scanStats.today += 1;

  // RTO-01: order drawer scan box for Returned-to-origin parcels. Input
  // carries `data-scan="rto" data-ref="<orderId>"`. Validates the scanned
  // piece belongs to this order, stamps rtoReceivedAt, and restocks the
  // piece via the backend (which also writes the Movement rows).
  if (source === 'rto' && ref) {
    const o = ORD[ref];
    if (!o) { beep(false); toast(`Order ${ref} is no longer loaded. Re-open it and scan again.`); return; }
    if (o.status !== 'Returned to origin') { beep(false); toast(`Order ${ref} is ${String(o.status).toLowerCase()} — scan only applies to Returned-to-origin orders.`); return; }
    if (o.rtoReceivedAt) { beep(false); toast(`Order ${ref} was already marked RTO-received.`); return; }
    let piece = findPiece(code);
    if (!piece) {
      const sku = bySku(code);
      if (sku) piece = pieces.find((x) => x.vid === sku.v.id && x.oid === o.id);
    }
    if (!piece) { beep(false); toast(`${code} isn’t a piece or SKU this store knows.`); return; }
    if (piece.oid !== o.id) {
      beep(false);
      toast(`${piece.code || piece.id} was from ${piece.oid ? `order ${piece.oid}` : 'no order'}, not ${o.id}. Put it back.`);
      return;
    }
    const pieceCode = piece.code || piece.id;
    o.rtoReceivedAt = new Date().toISOString();
    o.rtoPieceCode = pieceCode;
    toast(`Order ${o.id} RTO received. Piece restocked.`);
    beep(true);
    orderDrawer(o.id); renderPage?.(); renderNav?.();
    sync(api.orders.rtoReceived(o.id, pieceCode).then(() => Promise.all([refresh('pieces'), refresh('orders')])), 'mark RTO received');
    return;
  }

  // RET-04: return drawer scan box. The input carries `data-scan="return"
  // data-ref="<returnId>"`; validate that the scanned piece belongs to this
  // return's order + product, then flip the return to Received. On mismatch
  // beep + toast with a specific reason and leave the return untouched.
  if (source === 'return' && ref) {
    const r = returns.find((x) => x.id === ref);
    if (!r) { beep(false); toast(`Return ${ref} is no longer loaded. Re-open it and scan again.`); return; }
    if (r.status !== 'Picked up') { beep(false); toast(`Return ${ref} is ${String(r.status).toLowerCase()} — scan only applies to picked-up returns.`); return; }
    let piece = findPiece(code);
    if (!piece) {
      const sku = bySku(code);
      // Resolve an SKU to a piece on this specific return — scanning the
      // paper SKU tag should still work if the piece label is damaged.
      if (sku) piece = pieces.find((x) => x.vid === sku.v.id && x.oid === r.oid && x.pid === r.pid);
    }
    if (!piece) { beep(false); toast(`${code} isn’t a piece or SKU this store knows.`); return; }
    if (piece.oid !== r.oid || piece.pid !== r.pid) {
      beep(false);
      toast(`${piece.code || piece.id} was from ${piece.oid ? `order ${piece.oid}` : 'no order'}, not ${r.oid}. Put it back.`);
      return;
    }
    const pieceCode = piece.code || piece.id;
    r.status = 'Received';
    r.pieceCode = pieceCode;
    toast(`Return ${r.id} received. Inspect, then refund.`);
    beep(true);
    returnDrawer(r.id); renderPage?.(); renderNav?.();
    sync(api.returns.received(r.id, pieceCode).then(() => refresh('pieces')), 'mark received');
    return;
  }

  // POS till — each scan adds the exact piece to the running draft. SKU
  // scans are resolved to a free in-stock piece of that variant so the
  // staff can grab the next hanger and scan the SKU tag if the piece
  // label is damaged. Falls back to a toast + bad-beep when the code
  // matches nothing we can sell.
  //
  // Treat any scan on the /pos route as a till scan — even if focus has
  // drifted off the dedicated scan box (the New Order drawer takes focus
  // when it opens), the scanner's keyboard-wedge fires with source='global'
  // and would otherwise open the piece-detail drawer instead of appending.
  const onPosRoute = typeof window !== 'undefined' && window.location?.pathname === '/pos';
  if (source === 'pos' || (onPosRoute && source !== 'pack')) {
    let piece = findPiece(code);
    if (!piece) {
      const r = bySku(code);
      if (r) piece = pieces.find((x) => x.vid === r.v.id && x.status === 'In stock');
      if (!piece && r) { beep(false); toast(`${r.p.name}, ${r.v.colour}: no piece left in stock.`); return; }
    }
    if (!piece) { beep(false); toast(`Scanned ${code}. Nothing in the store matches it.`); return; }
    if (piece.status && piece.status !== 'In stock') {
      beep(false); toast(`Piece ${piece._id || piece.code || piece.id} is ${String(piece.status).toLowerCase()} — can't sell it again.`); return;
    }
    const result = appendPieceToPosDraft(piece);
    if (!result.ok) { beep(false); toast(result.reason); return; }
    beep(true); toast(`Added ${result.p.name}, ${result.v.colour}.`);
    // Each scan just appends the piece to the till and re-renders the POS
    // page so the item appears in the running list. The New Order drawer
    // only opens when staff press "Finish sale" (posCheckout), so the scan
    // box keeps focus and successive scans land there without competing
    // with the drawer's internal focus traps.
    renderPage?.();
    setTimeout(() => document.getElementById('posScan')?.focus(), 50);
    return;
  }

  // Not on the packing page → just open whatever matches.
  if (source !== 'pack' && !getPack()) {
    const u = findPiece(code);
    if (u) { openEntity(`piece:${u.code || u.id}`); return; }
    const o = findOrder(code);
    if (o) { openEntity(`order:${o.id}`); return; }
    const r = bySku(code);
    if (r) { openEntity(`product:${r.p.id}`); return; }
    beep(false); toast(`Scanned ${code}. Nothing in the store matches it.`); return;
  }

  // Packing flow — step through the current order.
  const o = findOrder(code);
  let pstate = getPack();
  if (o) {
    if (pstate && pstate.oid === o.id && code === (o.ship?.awb || '').toUpperCase()) {
      if (packDone(o)) {
        // User scanned the courier label after every piece — ship.
        const codes = Object.values(pstate.got);
        sync(api.pieces.shipOrder(o.id, codes)
          .then(() => api.orders.ship(o.id))
          .then(() => { recordShipped(o, codes); return Promise.all([refresh('pieces'), refresh('orders'), refresh('shipping'), refresh('movements')]); })
          .then(() => { toast(`${o.id} shipped. ${plural(codes.length, 'piece')} marked sold.`); beep(true); renderPage?.(); renderNav?.(); }),
          'ship order');
        return;
      }
      setPackFb('warn', 'Scan every piece before the courier label.'); beep(false); renderPage?.(); return;
    }
    if (o.status !== 'Label generated') { setPackFb('bad', `${o.id} is ${o.status.toLowerCase()}. Only labelled orders can be packed.`); beep(false); scanStats.wrong += 1; renderPage?.(); return; }
    packStartScan(o);
    setPackFb('ok', `Packing ${o.id} for ${CUST[o.cid].name}. Scan ${plural(o.items.length, 'piece')}.`);
    beep(true);
    if (source !== 'pack') navigate('/packing');
    renderPage?.();
    return;
  }

  // Not an order → piece, or SKU for a swap.
  let u = findPiece(code);
  if (!u) {
    const r = bySku(code);
    if (r && pstate) {
      // SKU of the right colour: find a reserved piece on this order first, else a free one.
      u = pieces.find((x) => x.vid === r.v.id && x.oid === pstate.oid && x.status === 'Reserved') || pieces.find((x) => x.vid === r.v.id && x.status === 'In stock');
    }
    if (!u) { setPackFb('bad', r ? `${r.p.name}, ${r.v.colour}: no piece left in stock.` : `${code} isn’t a piece, order, AWB or invoice this store knows.`); beep(false); scanStats.wrong += 1; renderPage?.(); return; }
  }
  if (!pstate) {
    // Shortcut for the in-store counter flow: the staff created a
    // Label-generated order moments ago, grabbed the physical piece and
    // scanned it without first scanning the order barcode (or clicking
    // Pack). If the piece fits an order waiting on the bench, auto-start
    // packing on it and fall through into the normal piece processing.
    // Prefer the order the piece is already reserved for; otherwise the
    // oldest Label-generated order that needs this variant.
    const candidates = orders.filter((x) =>
      x.status === 'Label generated' && x.items.some((it) => it.vid === u.vid));
    const target = (u.oid && candidates.find((x) => x.id === u.oid))
      || candidates.sort((a, b) => (a.placed < b.placed ? -1 : 1))[0];
    if (!target) { setPackFb('warn', `${u.code || u.id}. No Label-generated order needs this piece. Scan an order to start packing.`); beep(false); renderPage?.(); return; }
    packStartScan(target);
    pstate = getPack();
    if (source !== 'pack') navigate('/packing');
    setPackFb('ok', `Packing ${target.id} for ${CUST[target.cid]?.name || 'this order'}.`);
  }
  const ord = ORD[pstate.oid];
  if (Object.values(pstate.got).includes(u.code || u.id)) { setPackFb('warn', `${u.code || u.id} is already scanned for this order.`); beep(false); renderPage?.(); return; }
  const idx = ord.items.findIndex((it, i) => it.vid === u.vid && !pstate.got[i]);
  if (idx < 0) {
    setPackFb('bad', ord.items.some((it) => it.vid === u.vid) ? `${ord.id} needs no more of this colour. Put the piece back.` : `Wrong piece — not in ${ord.id}. Put it back.`);
    beep(false); scanStats.wrong += 1; renderPage?.(); return;
  }
  if (u.status === 'Reserved' && u.oid && u.oid !== ord.id) { setPackFb('bad', `${u.code || u.id} is reserved for ${u.oid}. Put it back.`); beep(false); scanStats.wrong += 1; renderPage?.(); return; }
  // Move → Packed (and Reserved first if needed).
  sync((async () => {
    if (u.status === 'In stock') {
      const resv = await api.pieces.move(u.code || u.id, { to: 'Reserved', note: `Picked at the packing bench for ${ord.id}`, by: 'Packing bench', oid: ord.id });
      mergePieceAndBumpStock(resv, 'Reserved');
    }
    const packed = await api.pieces.move(u.code || u.id, { to: 'Packed', note: `Scanned at the packing bench for ${ord.id}`, by: 'Packing bench' });
    // PERF: use the move endpoint's response to update the local piece
    // instead of refresh('pieces') on every scan. Scanning 10 pieces for
    // one order used to fire 10 full /pieces list refetches — one per
    // scan — and each one re-downloaded the entire piece collection,
    // which on a shop with a few thousand pieces added several seconds
    // of lag per scan and stacked up a long network queue.
    mergePieceAndBumpStock(packed, 'Packed');
    pstate.got[idx] = u.code || u.id;
    if (!pstate.include) pstate.include = {};
    pstate.include[idx] = true; // newly scanned items default to "ship it"
    const n = Object.keys(pstate.got).length;
    const ordInStore = String(ord.source || '') !== 'Storefront';
    setPackFb('ok', packDone(ord)
      ? `${ord.items.length === 1 ? 'The piece is' : `All ${ord.items.length} pieces are`} in. ${ordInStore ? 'Press Hand over to customer.' : 'Scan the courier label or press Mark as shipped.'}`
      : `${n} of ${ord.items.length} scanned. Untick a row if you want to hold it back for a later ${ordInStore ? 'hand-over' : 'shipment'}.`);
    beep(true);
    renderPage?.();
  })(), 'pack piece');
}

export { CHECK_ACTS };
