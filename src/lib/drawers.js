// Drawer render functions and openDrawer/closeDrawer helpers.
// Faithful ports of the drawers from the original HTML file.
import {
  esc, pill, nf, inr, fmtD, dmF, dtF, icon, plural, rel, daysFrom, iso, TODAY, addDays, ov, ol,
  initials, avc, who, code128,
} from './utils.js';
import { computeGstRate } from './gst.js';
import {
  categories, CAT, COLORS, OCCASIONS, OCCASIONS_FULL, SIZES, products, PROD, stockOf, customers, CUST,
  orders, ORD, jobs, STITCH_STAGES, returns, POLICY, shipLog, COURIERS, coupons,
  reviews, journal, SCENES, PAGES_CMS, SETTINGS, M_FIELDS, featured, setFeatured,
  pieces, PIECE, PIECE_TONE, piecesOf, moves, varRef, ensureMovementsLoaded,
} from './data.js';
import {
  ORDER_TONE, PAY_TONE, RET_TONE, sw, swv, thumb, prodCell, variantOf, seg,
} from './renderers.js';

/* ---------- Drawer open / close ---------- */
let lastFocus = null;
export function openDrawer(html) {
  lastFocus = lastFocus || document.activeElement;
  const d = document.getElementById('drawer');
  d.innerHTML = html;
  document.getElementById('scrim').hidden = false;
  d.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => d.classList.add('open'));
  d.querySelector('.d-body')?.scrollTo(0, 0);
  setTimeout(() => d.querySelector('[data-act="closeDrawer"]')?.focus(), 30);
}
export function closeDrawer(silent) {
  const d = document.getElementById('drawer');
  if (!d.classList.contains('open')) return;
  d.classList.remove('open');
  d.setAttribute('aria-hidden', 'true');
  document.getElementById('scrim').hidden = true;
  if (!silent) lastFocus?.focus?.();
  lastFocus = null;
}

/* ---------- ORDER ---------- */
// CUS-03: tiny helper for drawers that die with a soft "not found" panel when
// their primary record or a joined reference is missing, instead of throwing.
function notFoundDrawer(what, id) {
  openDrawer(`<div class="d-head"><div class="grow"><h2 class="d-title" id="dTitle">${esc(what)} not found</h2><p class="small muted" style="margin:4px 0 0">ID ${esc(String(id))}</p></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div><div class="d-body"><p class="note n-warn" style="margin:0">This record no longer exists. The ID is probably a stale reference from another record that wasn't cleaned up.</p></div>`);
}

export function orderDrawer(id) {
  const o = ORD[id];
  if (!o) return notFoundDrawer('Order', id);
  const c = CUST[o.cid];
  if (!c) return notFoundDrawer('Customer for order ' + id, o.cid);

  // Payment ladder — MRP (sum of max(product.compareAt, line.price) × qty)
  // → Selling price (o.sub, what the admin charged per line) → implicit
  // MRP discount → coupon → shipping → Total. GST is baked into the per-
  // line prices, so the grand total is simply sub − coupon + shipping and
  // matches the Orders list + printed invoice totals for the same order.
  const paySub = Number(o.sub) || 0;
  const payDisc = Number(o.discount) || 0;
  const payShip = Number(o.shipping) || 0;
  const payMrp = (o.items || []).reduce((a, it) => {
    const p = PROD[it.pid];
    const compare = Number(p?.compareAt) || 0;
    const price = Number(it.price) || 0;
    const unit = compare > price ? compare : price;
    return a + unit * (Number(it.qty) || 1);
  }, 0);
  const payMrpDiscount = Math.max(0, payMrp - paySub);
  const payTotal = Math.max(0, paySub - payDisc + payShip);

  const actions = {
    'Payment pending': [
      ['cancelOrder', 'Cancel order', 'btn-bad'],
      // Walk-in / manual orders need an explicit "received the cash/UPI"
      // button — Razorpay confirmation never fires for them. Prepaid
      // orders can still fall back to the Razorpay check if the webhook
      // is late, which is why both buttons are shown.
      ['markPaymentReceived', 'Mark payment received', 'btn-pri'],
      // Only show the Razorpay check when the customer actually reached
      // the gateway (rzpOrderId is set by /payment/order). Without it
      // there's nothing to query and the button just surfaces a 409
      // every time.
      ...(o.payment?.rzpOrderId ? [['checkPayment', 'Check with Razorpay', 'btn-sec']] : []),
    ],
    'Label generated': [['printLabel', 'Print label', 'btn-sec'], ['markDelivered', 'Mark delivered', 'btn-pri']],
    'In transit': [['markDelivered', 'Mark delivered', 'btn-pri']],
    'Delivery failed': [['ndrRto', 'Return to origin', 'btn-bad'], ['ndrAddress', 'Update address', 'btn-pri']],
    Delivered: o.payment.method !== 'Cash on delivery' && o.payment.status === 'Paid' ? [['refundOrder', 'Refund', 'btn-sec']] : [],
  }[o.status] || [];
  // RTO-01: when a Returned-to-origin parcel physically arrives at the
  // warehouse, show a scan box so staff can confirm the exact piece came
  // back (and restock it). Fallback button bypasses validation for a
  // damaged barcode. Hides once rtoReceivedAt is set so we don't re-submit.
  const rtoScan = (o.status === 'Returned to origin' && !o.rtoReceivedAt)
    ? `<div style="display:flex;flex-direction:column;gap:6px;flex:1">
        <label class="small muted" for="rto-scan-${esc(o.id)}">Scan the piece barcode on the returned parcel.</label>
        <div style="display:flex;gap:8px;align-items:center">
          <input class="ctl" id="rto-scan-${esc(o.id)}" data-scan="rto" data-ref="${esc(o.id)}" placeholder="Scan or type piece code" style="flex:1;min-width:0" autocomplete="off" autofocus>
          <button type="button" class="btn btn-sec btn-sm" data-act="markRtoReceived" data-id="${esc(o.id)}">Mark received without scan</button>
        </div>
      </div>`
    : '';
  const events = shipLog.filter((s) => s.oid === o.id).slice().reverse();
  openDrawer(`<div class="d-head"><div class="grow"><h2 class="d-title" id="dTitle">Order ${o.id}</h2><div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">${pill(o.status, ORDER_TONE[o.status], true)}${pill(o.payment.status, PAY_TONE[o.payment.status])}<span class="small muted">${esc(dtF.format(new Date(o.placed)))}, from ${esc(o.source)}</span></div></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body">
      <div class="d-sec"><h3>Items</h3><ul class="list">${o.items.map((it) => {
        const p = PROD[it.pid];
        // Two-price block: strike-through MRP above the selling price whenever
        // the product carries a compareAt that beats the charged line price.
        // Falls back to a single-line selling price when no MRP exists, so
        // full-price lines render exactly like before.
        const unitPrice = Number(it.price) || 0;
        const compareAt = Number(p?.compareAt) || 0;
        const priceBlock = compareAt > unitPrice
          ? `<span style="text-align:right;display:inline-block"><span class="faint" style="display:block;text-decoration:line-through;font-weight:400;font-size:12px">${inrPrecise(compareAt)}</span><span class="strong">${inrPrecise(unitPrice)}</span></span>`
          : `<span class="strong">${inrPrecise(unitPrice)}</span>`;
        // CUS-03: if the product was deleted after the order was placed, render a stub
        // row with the id — never throw.
        if (!p) return `<li><div class="grow"><b class="muted">Product no longer in catalogue</b><span class="sub">ID ${esc(it.pid)}, SKU ${esc(it.vid)}</span></div>${priceBlock}</li>`;
        const v = variantOf(it);
        return `<li>${swv(v, p, '')}<div class="grow"><b>${esc(p.name)}</b><span class="sub">${esc(v?.colour || 'variant removed')}${v?.size ? `, size ${v.size}` : ''}, SKU ${esc(v?.sku || it.vid)}, HSN ${esc(p.hsn)}</span></div>${priceBlock}</li>`;
      }).join('')}</ul></div>
      <div class="grid g2">
        <div class="d-sec"><h3>Payment</h3><dl class="sum">${payMrp > paySub ? `<dt>MRP</dt><dd>${inrPrecise(payMrp)}</dd>` : ''}<dt>Selling price</dt><dd>${inrPrecise(paySub)}</dd>${payMrpDiscount > 0 ? `<dt>Discount</dt><dd>− ${inrPrecise(payMrpDiscount)}</dd>` : ''}${payDisc ? `<dt>Coupon ${esc(o.coupon)}</dt><dd>− ${inrPrecise(payDisc)}</dd>` : ''}<dt>Shipping</dt><dd>${payShip ? inrPrecise(payShip) : 'Free'}</dd><dt class="tot">Total <span class="small faint">(incl. GST)</span></dt><dd class="tot">${inrPrecise(payTotal)}</dd></dl>
          <p class="sub" style="margin-top:8px">${esc(o.payment.method)}${o.payment.rzp ? `, Razorpay ${esc(o.payment.rzp)}` : ''}. Status ${esc(o.payment.status.toLowerCase())}${o.payment.rzpOrderId || o.payment.rzp ? ', as reported by Razorpay' : ''}.${o.invoice ? ` Tax invoice ${esc(o.invoice)}${o.creditNote ? `; credit note ${esc(o.creditNote)} for the refund` : ''}.` : ''}</p></div>
        <div class="d-sec"><h3>Customer <button type="button" class="link small" data-open="customer:${c.id}">View in CRM</button></h3>${who(c.name, `${c.orderCount} orders, ${inr(c.ltv)} spent`)}
          <dl class="kv" style="margin-top:10px"><dt>Phone</dt><dd>${esc(c.phone)}</dd><dt>Ship to</dt><dd>${esc(c.city)}, ${esc(c.state)} ${esc(o.ship.pin)}</dd><dt>Segment</dt><dd>${seg(c.segment)}</dd></dl></div>
      </div>
      <div class="d-sec"><h3>Customer GSTIN <span class="small faint">Optional — for B2B invoices</span></h3>
        <p class="sub" style="margin:0 0 10px">${o.billingGstin
          ? 'Business invoice — GSTIN prints under "Billed to" on the tax invoice so the buyer can claim input credit.'
          : 'Add the shopper’s GSTIN here if they asked for a business invoice (walk-in / phone orders where it wasn’t captured at checkout).'}</p>
        <div class="form-grid">
          <div class="field span2"><label for="of-billingGstin">GSTIN</label><input class="ctl" id="of-billingGstin" value="${esc(o.billingGstin || '')}" placeholder="15-char format, e.g. 29ABCDE1234F1Z5" maxlength="15"><span class="hint">Leave blank for B2C invoice.</span></div>
          <div class="field span2"><label for="of-billingName">Business name</label><input class="ctl" id="of-billingName" value="${esc(o.billingName || '')}" placeholder="Registered business name"></div>
          <div class="field span2"><label for="of-billingAddress">Billing address</label><textarea class="ctl" id="of-billingAddress" placeholder="Registered business address">${esc(o.billingAddress || '')}</textarea></div>
        </div>
        <div style="margin-top:10px"><button type="button" class="btn btn-sec btn-sm" data-act="saveOrderGst" data-id="${o.id}">Save GST details</button></div>
      </div>
      ${(() => {
        const isStorefront = String(o.source || '') === 'Storefront';
        // For non-storefront orders (Manual entry, Phone, WhatsApp, Walk-in,
        // Instagram) the Shiprocket-specific fields are meaningless — the
        // staff handled fulfilment directly. Render a lean "Fulfillment"
        // panel that keeps only what's useful: the source note, any
        // directly-booked courier/AWB the staff recorded, and the
        // fulfilment timeline.
        if (!isStorefront) {
          return `<div class="d-sec"><h3>Fulfillment</h3>
            <p class="small muted" style="margin:0">Source "${esc(o.source || '—')}" — handed over at the counter, no courier. The handover is logged on the Shipping page.</p>
          </div>`;
        }
        // Storefront orders — full Shiprocket panel: weight/rate quote,
        // courier + AWB, push status + Retry/Push-now buttons, and the
        // event timeline.
        const pushed = Boolean(o.ship.shiprocketOrderId || o.ship.shiprocketShipmentId);
        const err = o.ship.pushError || '';
        const paidLike = ['Paid', 'COD collected'].includes(o.payment?.status);
        let status;
        if (err) status = pill('Push failed', 'bad');
        else if (pushed) status = pill('Pushed to Shiprocket', 'ok');
        else if (paidLike) status = pill('Not pushed yet', 'warn');
        else status = pill('Waiting for payment', 'info');
        // Manual push button is shown ONLY for payment paths where the
        // automatic push can be delayed or absent:
        //   - COD orders (push fires at creation; admin may need to retry
        //     if the first attempt failed, e.g. Shiprocket was down).
        //   - Orders marked paid outside Razorpay (admin "Confirm payment"
        //     after a bank transfer or similar — no /payment/verify runs).
        // Razorpay-verified Prepaid orders auto-push on verify and don't
        // show the button since successful pushes don't need re-triggering.
        const isCod = o.payment?.method === 'Cash on delivery';
        const paidWithoutRzp = paidLike && !o.payment?.rzp;
        const canRetry = isCod || paidWithoutRzp;
        return `<div class="d-sec"><h3>Shipping via Shiprocket</h3>
          <dl class="kv"><dt>Weight slab</dt><dd>${esc(o.ship.slab)} (${nf.format(o.ship.weight)} g packed)</dd><dt>Rate charged by Shiprocket</dt><dd>${inr(o.ship.rate)}</dd>${o.ship.awb ? `<dt>Courier</dt><dd>${esc(o.ship.courier)}, AWB ${o.ship.awb}</dd><dt>Estimated delivery</dt><dd>${fmtD(o.ship.etd)}, as reported by the courier</dd>` : `<dt>Pushed</dt><dd>${o.status === 'Payment pending' ? 'Not yet. Waiting for payment.' : '—'}</dd>`}</dl>
          <div style="margin-top:12px;padding-top:12px;border-top:1px dashed var(--line)">
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">${status}
              ${pushed ? `<span class="small muted">Shipment ${esc(o.ship.shiprocketShipmentId || '—')} · order ${esc(o.ship.shiprocketOrderId || '—')}</span>` : ''}
              ${o.ship.pushedAt ? `<span class="small muted">Last push ${esc(dtF.format(new Date(o.ship.pushedAt)))}</span>` : ''}
            </div>
            ${err ? `<p class="note n-bad" style="margin:8px 0 0">${esc(err)}</p>` : ''}
            ${canRetry ? `<div style="margin-top:10px"><button type="button" class="btn btn-sec btn-sm" data-act="shiprocketPush" data-id="${o.id}">${pushed ? 'Re-push to Shiprocket' : 'Push to Shiprocket now'}</button></div>` : ''}
          </div>
          ${events.length ? `<ol class="timeline" style="margin-top:12px">${events.map((e) => `<li class="${['NDR raised', 'RTO initiated'].includes(e.type) ? 'bad' : 'done'}">${esc(e.type)}${e.detail ? `: ${esc(e.detail)}` : ''}<span class="sub">${esc(dtF.format(new Date(e.at)))}</span></li>`).join('')}</ol>` : ''}
        </div>`;
      })()}
    </div>
    <div class="d-foot">${o.invoice
      ? `<button type="button" class="btn btn-ghost" data-act="invoice" data-id="${o.id}" style="margin-right:auto">${icon('dl')}Tax invoice</button>`
      : (['Paid', 'COD collected'].includes(o.payment.status)
          ? `<button type="button" class="btn btn-sec" data-act="generateInvoice" data-id="${o.id}" style="margin-right:auto">${icon('plus')}Generate tax invoice</button>`
          : `<button type="button" class="btn btn-ghost" data-act="invoice" data-id="${o.id}" style="margin-right:auto" disabled>${icon('dl')}Tax invoice</button>`)
    }${String(o.source || '') === 'Storefront'
        ? `<button type="button" class="btn btn-sec" data-act="changePaymentStatus" data-id="${o.id}">${icon('edit', 14)}Change payment status</button>`
        : ''
    }${rtoScan}${actions.map(([a, l, cls]) => `<button type="button" class="btn ${cls}" data-act="${a}" data-id="${o.id}">${esc(l)}</button>`).join('')}</div>`);
}

/* ---------- NEW MANUAL ORDER ---------- */
// Admin-entered order — bypasses the storefront checkout. Lets staff record
// phone/WhatsApp/in-person sales with existing customers and catalogue items.
// COD and Bank transfer are deliberately excluded from the manual-order
// drawer — staff only record in-store / phone / WhatsApp / walk-in sales
// here, all of which collect payment at the counter (UPI / Card / Wallet
// / EMI / Cash). COD orders flow in through the storefront checkout
// instead; Bank transfer isn't an accepted settlement method for in-store
// sales.
const PAY_METHODS = ['UPI', 'Card', 'Netbanking', 'Wallet', 'EMI', 'Cash'];
const PAY_STATUSES = ['Paid', 'Pending'];
const ORDER_STATUSES = ['Payment pending', 'Label generated', 'In transit', 'Delivered'];
const ORDER_SOURCES = ['Manual entry', 'Phone', 'WhatsApp', 'Walk-in', 'Instagram'];

function blankOrderDraft() {
  const c = customers[0];
  return {
    cid: c?.id || '',
    items: [],
    coupon: '',
    discount: 0,
    // `discount` holds the raw number the admin typed; the unit depends on
    // discountMode. 'amount' → flat rupees (legacy default so existing
    // flows render unchanged); 'percent' → % of subtotal, derived into
    // rupees at render + save time.
    discountMode: 'amount',
    shipping: 0,
    pin: c ? (c.pinPrefix ? `${c.pinPrefix}00` : '') : '',
    source: 'Manual entry',
    // Manual / in-store orders are recorded at the counter with the piece
    // already handed over, so there's no fulfilment stage ahead — the
    // order lands as 'Delivered' from the start. The field is locked in
    // the drawer UI so staff can't accidentally flip it back.
    status: 'Delivered',
    payment: { method: 'UPI', status: 'Pending', rzp: '' },
    generateInvoice: false,
    // The drawer opens in search mode so a repeat customer gets attached
    // to their existing CRM record instead of spawning a duplicate. The
    // admin flips to "+ Add new customer" from the empty-state button
    // only when the search turns up nothing. A fresh database with zero
    // customers short-circuits straight into the new-customer form so
    // the first-ever sale isn't blocked on an empty search.
    useNewCustomer: !customers.length,
    newCustomer: { name: '', phone: '', city: '' },
    // Combobox query — survives drawer redraws (which fire when the
    // admin switches into "+ Add new customer" or picks a match) so the
    // typed text isn't lost.
    custSearch: '',
    // Optional B2B billing capture. When GSTIN is filled the tax invoice
    // flips to "Registered" and prints these three fields under "Billed to"
    // so the buyer can claim input tax credit. Leave blank for a B2C
    // invoice. Admin can also edit these later from the order drawer.
    billingGstin: '',
    billingName: '',
    billingAddress: '',
  };
}

export let draftO = null;
export const getDraftO = () => draftO;
export const resetDraftO = () => { draftO = null; };

// Point-of-sale till draft. Walk-in defaults — cash in hand, paid at the
// counter, no courier. Customer starts blank so staff types the shopper's
// name/phone after scanning. Reused across scans so the drawer builds up
// into a single multi-item order.
export function startPosDraft() {
  draftO = {
    cid: '',
    items: [],
    coupon: '',
    discount: 0,
    shipping: 0,
    pin: '',
    source: 'Walk-in',
    status: 'Delivered',
    payment: { method: 'Cash', status: 'Paid', rzp: '' },
    generateInvoice: false,
    useNewCustomer: true,
    newCustomer: { name: '', phone: '', city: '' },
    billingGstin: '',
    billingName: '',
    billingAddress: '',
  };
  return draftO;
}

// Append a scanned piece as a new line on the active till draft. Starts a
// fresh POS draft if none exists. Returns { ok, reason } so the caller can
// beep + toast appropriately. Attaches the piece code to the line so
// saveManualOrder can mark it Sold after the order lands.
export function appendPieceToPosDraft(piece) {
  if (!piece) return { ok: false, reason: 'No piece to add.' };
  const ref = varRef(piece.vid);
  if (!ref) return { ok: false, reason: 'Variant for this piece is missing.' };
  if (!draftO || draftO.source !== 'Walk-in') startPosDraft();
  if (draftO.items.some((it) => it.piece === (piece._id || piece.code || piece.id))) {
    return { ok: false, reason: 'This piece is already on the till.' };
  }
  const basePrice = Number(ref.v.price) || Number(ref.p.price) || 0;
  const extra = Number(ref.p.extraDiscount) || 0;
  const price = extra > 0 ? Math.round(basePrice * (1 - extra / 100)) : basePrice;
  draftO.items.push({
    pid: ref.p.id,
    vid: ref.v.id,
    qty: 1,
    price,
    stitch: null,
    piece: piece._id || piece.code || piece.id,
  });
  return { ok: true, p: ref.p, v: ref.v };
}

// Resolve the admin's raw discount input to a rupee amount. Percent mode
// clamps 0–100 and multiplies subtotal; amount mode is already in rupees.
// Cap at subtotal so a typo can't push the net-of-discount negative.
export function resolveDiscount(d, sub) {
  const raw = Math.max(0, Number(d.discount) || 0);
  const rupees = d.discountMode === 'percent'
    ? sub * Math.min(100, raw) / 100
    : raw;
  return Math.min(rupees, sub);
}

function orderTotals(d) {
  const DEFAULT_GST_RATE = 0.05;
  const sub = d.items.reduce((a, it) => a + (Number(it.price) || 0) * (Number(it.qty) || 1), 0);
  // MRP ladder: sum of each line's compare-at price (the printed MRP) ×
  // qty. Products without a compareAt — or with compareAt ≤ price — have
  // no implicit discount; the MRP collapses to the selling price so the
  // "Discount" row below reads as ₹0 and self-hides. When compareAt is
  // genuinely higher, mrpDiscount captures the MRP → selling delta
  // separately from the admin's manually-entered special discount.
  const mrp = d.items.reduce((a, it) => {
    const p = PROD[it.pid];
    const compare = Number(p?.compareAt) || 0;
    const price = Number(it.price) || 0;
    const unit = compare > price ? compare : price;
    return a + unit * (Number(it.qty) || 1);
  }, 0);
  const mrpDiscount = Math.max(0, mrp - sub);
  const discount = resolveDiscount(d, sub);
  const shipping = Math.max(0, Number(d.shipping) || 0);
  // Product prices are tax-inclusive (see Products form → "Price, ₹, incl.
  // GST"). The order total is simply sub − discount + shipping, no GST
  // added on top. `tax` is still computed as the GST component *embedded*
  // in each line so the backend record and GSTR-1/3B exports continue to
  // know how much tax was collected; the printed invoice no longer shows
  // it. Discount is apportioned pro-rata by line value. Products without
  // a stored rate fall back to the 5 % default.
  const discountRatio = sub > 0 ? discount / sub : 0;
  let itemsTax = 0;
  for (const it of d.items) {
    const p = PROD[it.pid];
    const rate = (typeof p?.gst === 'number' && Number.isFinite(p.gst))
      ? p.gst / 100
      : DEFAULT_GST_RATE;
    const netLineInclusive = (Number(it.price) || 0) * (Number(it.qty) || 1) * (1 - discountRatio);
    itemsTax += netLineInclusive - netLineInclusive / (1 + rate);
  }
  const shippingTax = shipping - shipping / (1 + DEFAULT_GST_RATE);
  const tax = Math.round((itemsTax + shippingTax) * 100) / 100;
  const total = Math.round((Math.max(0, sub - discount + shipping)) * 100) / 100;
  return { sub, mrp, mrpDiscount, discount, shipping, tax, total };
}

// `inr` rounds to whole rupees — a sub-rupee tax like ₹0.02 would print
// as ₹0 and look like a bug. Fall back to a 2-decimal rendering when the
// value has non-zero paise, same convention as the storefront.
// Always renders 2 decimals ("₹2,300.00" not "₹2,300") so money rows in
// the order drawer align vertically and whole-rupee totals read as
// exact amounts instead of silently rounded ones. Indian locale
// grouping (lakh / crore) is preserved via Intl.NumberFormat.
const inrPreciseF = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
function inrPrecise(v) {
  const n = Number(v) || 0;
  return inrPreciseF.format(n);
}

function orderWeight(d) {
  return d.items.reduce((a, it) => {
    const p = PROD[it.pid];
    const w = p && CAT[p.cat] ? CAT[p.cat].weight : 0;
    return a + w * (Number(it.qty) || 1);
  }, 0) + (d.items.length ? (SETTINGS.ship?.packaging || 120) : 0);
}

function recalcOrderTotals() {
  const d = draftO; if (!d) return;
  const { sub, mrp, mrpDiscount, discount, total } = orderTotals(d);
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const showRow = (id, show) => {
    const dt = document.querySelector(`dt[data-row="${id}"]`);
    const dd = document.getElementById(id);
    if (dt) dt.style.display = show ? '' : 'none';
    if (dd) dd.style.display = show ? '' : 'none';
  };
  set('no-mrp', inr(mrp));
  set('no-sub', inr(sub));
  set('no-mrpdisc', `− ${inr(mrpDiscount)}`);
  set('no-disc', `− ${inrPrecise(discount)}`);
  set('no-total', inrPrecise(total));
  // MRP and its implicit discount collapse when the two prices match —
  // keeps the ladder tight for products that don't carry a compare-at.
  showRow('no-mrp', mrp > sub);
  showRow('no-mrpdisc', mrpDiscount > 0);
  showRow('no-disc', discount > 0);
  // Live hint under the Discount input: in percent mode spell out the
  // derivation ("10% of ₹1,234 = ₹123") so staff spots a mis-typed
  // percentage before clicking Create order.
  const raw = Math.max(0, Number(d.discount) || 0);
  const hint = d.discountMode === 'percent'
    ? (sub > 0 ? `${raw}% of ${inr(sub)} = − ${inrPrecise(discount)}` : 'Enter items first; the percentage applies to the subtotal.')
    : 'Flat rupee discount on the selling price.';
  set('no-disc-hint', hint);
}

export function newOrderDrawer(mode) {
  if (mode !== '__redraw' || !draftO) draftO = blankOrderDraft();
  const d = draftO;
  const t = orderTotals(d);
  const weight = orderWeight(d);

  // Combobox search over the customer directory. Matches on name OR phone
  // (digits-only normalisation so "+91 98765 43210" matches "9876543210").
  // Cap at 6 results so the drawer stays scannable; the admin palette
  // (Ctrl+K) is the full-fat search for anything deeper. This builder is
  // called both at drawer-render time AND from the input's `oninput`
  // handler — the oninput path updates only the results panel innerHTML,
  // not the whole drawer, so the <input> element stays alive and typing
  // doesn't drop characters.
  const buildCustResultsHtml = (rawQuery) => {
    const q = String(rawQuery || '').trim();
    const qL = q.toLowerCase();
    const qD = q.replace(/\D/g, '');
    const list = q.length === 0
      ? []
      : customers
          .filter((c) => {
            const name = String(c.name || '').toLowerCase();
            const phone = String(c.phone || '').replace(/\D/g, '');
            if (name.includes(qL)) return true;
            if (qD.length >= 3 && phone.includes(qD)) return true;
            return false;
          })
          .slice(0, 6);
    const looksLikePhone = qD.length >= 7;
    if (q.length === 0) {
      return '<p class="small muted" style="margin:0">Start typing a name or phone number to find a customer. If they&apos;re not in the system yet, you can add them.</p>';
    }
    if (list.length) {
      return `<ul class="list" style="margin:0;padding:0;list-style:none;border:1px solid var(--line);border-radius:var(--r-md);overflow:hidden">${list.map((c) => `<li><button type="button" class="link" data-act="orderCustPick" data-cid="${esc(c.id)}" style="display:flex;width:100%;padding:10px 12px;border:0;background:transparent;text-align:left;cursor:pointer;gap:10px;align-items:center" onmouseover="this.style.background='var(--tint,#f5f3ee)'" onmouseout="this.style.background='transparent'"><span style="flex:1"><strong>${esc(c.name)}</strong><span class="sub">${esc([c.phone, c.city].filter(Boolean).join(' · ') || 'No contact on file')}</span></span><span class="small muted">Select</span></button></li>`).join('')}</ul>`;
    }
    return `<div style="padding:12px;border:1px dashed var(--line);border-radius:var(--r-md);display:flex;align-items:center;justify-content:space-between;gap:10px"><span class="small"><strong>No customer matches "${esc(q)}"</strong><span class="sub">Add them as a new customer to continue.</span></span><button type="button" class="btn btn-pri btn-sm" data-act="orderCustAddNew" data-query="${esc(q)}" data-isphone="${looksLikePhone ? '1' : '0'}">${icon('plus')}Add as new customer</button></div>`;
  };
  const query = String(d.custSearch || '').trim();
  const picked = !d.useNewCustomer && d.cid ? CUST[d.cid] : null;

  // Options for the per-row Product select. Honors the row-local filters
  // `cat` (category id) and `q` (text search against name / weave / sku)
  // so a till with a 500-product catalogue doesn't dump everything into
  // one dropdown. Both filters are optional — empty means "no filter".
  // The currently-picked product (if any) is always included so typing in
  // the search box can't visually drop the line's existing selection.
  const prodOpts = (pid, cat = '', q = '') => {
    const needle = String(q || '').trim().toLowerCase();
    const matching = products
      .filter((p) => p.status !== 'Hidden')
      .filter((p) => !cat || p.cat === cat)
      .filter((p) => {
        if (!needle) return true;
        if (p.name?.toLowerCase().includes(needle)) return true;
        if (p.weave?.toLowerCase().includes(needle)) return true;
        return (p.variants || []).some((v) => v.sku?.toLowerCase().includes(needle));
      });
    if (pid && PROD[pid] && !matching.some((p) => p.id === pid)) matching.unshift(PROD[pid]);
    return matching
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => `<option value="${esc(p.id)}"${p.id === pid ? ' selected' : ''}>${esc(p.name)} — ${esc(CAT[p.cat]?.name || '')}</option>`)
      .join('');
  };

  // Category options for the per-row filter. Sorted by name; empty value
  // means "all categories". Only categories flagged visible — same list the
  // storefront nav uses.
  const catFilterOpts = (sel) => categories
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => `<option value="${esc(c.id)}"${c.id === sel ? ' selected' : ''}>${esc(c.name)}</option>`)
    .join('');

  const variantOpts = (pid, vid) => {
    const p = PROD[pid]; if (!p) return '';
    return p.variants.map((v) => `<option value="${esc(v.id)}"${v.id === vid ? ' selected' : ''}>${esc(v.colour)}${v.size ? `, size ${v.size}` : ''}${v.sku ? ` (${esc(v.sku)})` : ''} — ${nf.format(v.stock || 0)} in stock</option>`).join('');
  };

  const itemRow = (it, i) => {
    const p = PROD[it.pid];
    const lineTotal = (Number(it.price) || 0) * (Number(it.qty) || 1);
    const filterCat = it._cat || '';
    const filterQ = it._q || '';
    // Lines added by the POS scanner carry a `piece` code tying them to a
    // specific physical saree. The product + variant are already pinned to
    // that barcode — showing editable Category / Search / Product dropdowns
    // here would let staff accidentally re-point the line to a different
    // product while still shipping the scanned piece. Render a fixed label
    // instead. Qty and Unit price stay editable so staff can discount.
    const v = p?.variants?.find((x) => x.id === it.vid);
    const scannedCell = p ? `<div style="min-width:220px">
        <div class="strong">${esc(p.name)}</div>
        <div class="small muted" style="margin-top:2px">${esc(v?.colour || 'variant removed')}${v?.sku ? ` · ${esc(v.sku)}` : ''} · piece ${esc(it.piece)}</div>
      </div>` : `<div class="small muted">Piece ${esc(it.piece)} — product missing from catalogue</div>`;
    const pickerCell = `<div style="min-width:260px">
        <div style="display:flex;gap:4px;margin-bottom:4px">
          <select class="ctl" data-no-cat data-i="${i}" style="flex:1;min-width:0" aria-label="Filter by category">
            <option value="">All categories</option>
            ${catFilterOpts(filterCat)}
          </select>
          <input class="ctl" data-no-q data-i="${i}" placeholder="Search" value="${esc(filterQ)}" style="flex:1;min-width:0" aria-label="Search products">
        </div>
        <select class="ctl" data-no-pid data-i="${i}">${!it.pid ? '<option value="">— Choose product —</option>' : ''}${prodOpts(it.pid, filterCat, filterQ)}</select>
      </div>`;
    const variantCell = it.piece
      ? `<span class="small">${esc(v?.colour || '—')}${v?.size ? `, size ${v.size}` : ''}</span>`
      : `<select class="ctl" data-no-vid data-i="${i}"${p ? '' : ' disabled'}>${variantOpts(it.pid, it.vid)}</select>`;
    return `<tr>
      <td>${it.piece ? scannedCell : pickerCell}</td>
      <td>${variantCell}</td>
      <td><input class="ctl" type="number" min="1" step="1" style="width:72px" value="${esc(it.qty)}" data-no-qty data-i="${i}"></td>
      <td><input class="ctl" type="number" min="0" step="1" style="width:120px" value="${esc(it.price)}" data-no-price data-i="${i}"></td>
      <td class="r"><span class="strong">${inr(lineTotal)}</span></td>
      <td class="r" style="padding-right:0"><button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="removeOrderLine" data-i="${i}" aria-label="Remove line ${i + 1}">${icon('x', 14)}</button></td>
    </tr>`;
  };

  const sel = (id, opts, v, extra = '') => `<select class="ctl" id="${id}"${extra}>${opts.map((o) => `<option value="${esc(ov(o))}"${String(ov(o)) === String(v) ? ' selected' : ''}>${esc(ol(o))}</option>`).join('')}</select>`;

  openDrawer(`<div class="d-head"><div class="grow"><h2 class="d-title" id="dTitle">New order</h2><p class="small muted" style="margin:4px 0 0">Manually record an order from phone, WhatsApp or walk-in. Pick an existing customer or add a new one on the fly.</p></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body">
      <div class="d-sec"><h3>Customer and delivery</h3>
        ${d.useNewCustomer
          ? `<div class="form-grid" style="margin-bottom:12px">
               <div class="field span2" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;background:var(--tint,#f5f3ee);border-radius:var(--r-md)">
                 <span class="small"><strong>Adding a new customer.</strong> Fill in the details below.</span>
                 <button type="button" class="btn btn-ghost btn-sm" data-act="orderCustSearchAgain">Search existing customers instead</button>
               </div>
               <div class="field"><label for="no-newname">Customer name</label><input class="ctl" id="no-newname" value="${esc(d.newCustomer?.name || '')}" placeholder="Full name" required></div>
               <div class="field"><label for="no-newphone">Phone</label><input class="ctl" id="no-newphone" inputmode="tel" value="${esc(d.newCustomer?.phone || '')}" placeholder="10-digit mobile" required></div>
               <div class="field span2"><label for="no-newcity">City (optional)</label><input class="ctl" id="no-newcity" value="${esc(d.newCustomer?.city || '')}" placeholder="For example: Bengaluru"></div>
             </div>`
          : picked
            ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;margin-bottom:12px;border:1px solid var(--line);border-radius:var(--r-md);background:var(--tint,#faf7f2);text-align:left">
                 <div style="min-width:0;flex:1;text-align:left">
                   <div style="font-weight:600;color:var(--ink)">${esc(picked.name)}</div>
                   <div class="small muted" style="margin-top:2px">${esc([picked.phone, picked.city].filter(Boolean).join(' · ') || 'No contact on file')}</div>
                 </div>
                 <button type="button" class="btn btn-sec btn-sm" data-act="orderCustClear" style="flex-shrink:0">Change</button>
               </div>`
            : `<div class="form-grid" style="margin-bottom:12px">
                 <div class="field span2">
                   <label for="no-custsearch">Find customer</label>
                   <input class="ctl" id="no-custsearch" value="${esc(d.custSearch || '')}" placeholder="Search by name or phone number" autocomplete="off">
                   <div id="no-custresults" style="margin-top:8px">${buildCustResultsHtml(query)}</div>
                 </div>
               </div>`}
        <div class="form-grid">
          <div class="field"><label for="no-pin">Delivery pincode</label><input class="ctl" id="no-pin" inputmode="numeric" maxlength="6" value="${esc(d.pin)}" placeholder="6 digits"><span class="hint" id="no-pin-hint" style="min-height:1em">Mirrors the storefront format: 6 digits, first digit 1–9.</span></div>
          <div class="field"><label for="no-src">Source</label>${sel('no-src', ORDER_SOURCES, d.source)}</div>
        </div>
      </div>
      <div class="d-sec"><h3>Items <button type="button" class="btn btn-sec btn-sm" data-act="addOrderLine"${products.length ? '' : ' disabled'}>${icon('plus')}Add item</button></h3>
        ${d.items.length ? `<div class="scroll" style="border:1px solid var(--line);border-radius:var(--r-md)"><table class="t"><thead><tr><th><span style="padding-left:0">Product</span></th><th><span>Variant</span></th><th><span>Qty</span></th><th><span>Unit price, ₹</span></th><th class="r"><span>Line total</span></th><th></th></tr></thead><tbody>${d.items.map(itemRow).join('')}</tbody></table></div>` : '<p class="small muted" style="margin:0">No items yet. Click “Add item” to start.</p>'}
      </div>
      <div class="d-sec"><h3>Payment</h3><div class="form-grid">
        <div class="field"><label for="no-method">Method</label>${sel('no-method', PAY_METHODS, d.payment.method)}</div>
        <div class="field"><label for="no-paystatus">Status</label>${sel('no-paystatus', PAY_STATUSES, d.payment.status)}</div>
        <div class="field span2"><label for="no-rzp">Razorpay payment ID (optional)</label><input class="ctl" id="no-rzp" value="${esc(d.payment.rzp)}" placeholder="pay_XXXXXXXXXXXX"></div>
        <div class="field"><label for="no-status">Order status</label><input class="ctl" id="no-status" value="Delivered" disabled readonly aria-readonly="true" title="Manual / in-store orders are always Delivered — the piece is handed over at the counter."><span class="hint">Locked for manual / in-store orders — the piece is handed over at the counter.</span></div>
        <div class="field"><label for="no-coupon">Coupon code (optional)</label><input class="ctl" id="no-coupon" value="${esc(d.coupon)}"></div>
        <div class="field span2"><label for="no-discount">Discount</label>
          <div style="display:flex;gap:8px;align-items:center">
            <select class="ctl" id="no-discountmode" style="width:140px;flex:none" aria-label="Discount unit">
              <option value="amount"${d.discountMode === 'percent' ? '' : ' selected'}>Flat (₹)</option>
              <option value="percent"${d.discountMode === 'percent' ? ' selected' : ''}>Percent (%)</option>
            </select>
            <input class="ctl" id="no-discount" type="number" min="0" step="1"${d.discountMode === 'percent' ? ' max="100"' : ''} value="${esc(d.discount)}" style="flex:1;min-width:0">
          </div>
          <span class="hint" id="no-disc-hint"></span>
        </div>
      </div></div>
      <div class="d-sec"><h3>Customer GSTIN <span class="small faint">Optional — for B2B invoices</span></h3>
        <p class="small muted" style="margin:0 0 10px">Fill this in if the shopper asked for a business invoice so they can claim input tax credit. Leave blank for a regular B2C invoice.</p>
        <div class="form-grid">
          <div class="field span2"><label for="no-bgstin">GSTIN</label><input class="ctl" id="no-bgstin" value="${esc(d.billingGstin || '')}" placeholder="15-char format, e.g. 29ABCDE1234F1Z5" maxlength="15"><span class="hint">Leave blank for B2C invoice.</span></div>
          <div class="field span2"><label for="no-bname">Business name</label><input class="ctl" id="no-bname" value="${esc(d.billingName || '')}" placeholder="Registered business name"></div>
          <div class="field span2"><label for="no-baddr">Billing address</label><textarea class="ctl" id="no-baddr" rows="2" placeholder="Registered business address">${esc(d.billingAddress || '')}</textarea></div>
        </div>
      </div>
      <div class="d-sec"><h3>Summary</h3><dl class="sum">
        <dt data-row="no-mrp"${t.mrp > t.sub ? '' : ' style="display:none"'}>MRP</dt><dd id="no-mrp"${t.mrp > t.sub ? '' : ' style="display:none"'}>${inr(t.mrp)}</dd>
        <dt>Selling price</dt><dd id="no-sub">${inr(t.sub)}</dd>
        <dt data-row="no-mrpdisc"${t.mrpDiscount > 0 ? '' : ' style="display:none"'}>Discount</dt><dd id="no-mrpdisc"${t.mrpDiscount > 0 ? '' : ' style="display:none"'}>− ${inr(t.mrpDiscount)}</dd>
        <dt data-row="no-disc"${t.discount > 0 ? '' : ' style="display:none"'}>Special discount</dt><dd id="no-disc"${t.discount > 0 ? '' : ' style="display:none"'}>− ${inr(t.discount)}</dd>
        <dt class="tot">Total <span class="small faint">(incl. GST)</span></dt><dd class="tot" id="no-total">${inrPrecise(t.total)}</dd>
        <dt>Estimated packed weight</dt><dd>${nf.format(weight)} g</dd>
      </dl></div>
      <p class="note n-bad" id="no-error" role="alert" hidden></p>
    </div>
    <div class="d-foot"><button type="button" class="btn btn-sec" data-act="closeDrawer">Cancel</button><button type="button" class="btn btn-pri" data-act="saveManualOrder">${icon('plus')}Create order</button></div>`);

  const root = document.getElementById('drawer');

  // Live customer search. We DO NOT re-render the whole drawer on input
  // (that destroys the <input> element and drops characters). Instead we
  // update only the results panel innerHTML so the input stays alive and
  // focus / caret / IME composition keep working.
  const searchEl = document.getElementById('no-custsearch');
  if (searchEl) {
    searchEl.oninput = () => {
      d.custSearch = searchEl.value;
      const panel = document.getElementById('no-custresults');
      if (panel) panel.innerHTML = buildCustResultsHtml(d.custSearch);
    };
  }

  // Bind the inline new-customer inputs when visible.
  const bindNew = (id, path) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.oninput = () => {
      d.newCustomer = d.newCustomer || {};
      d.newCustomer[path] = el.value;
    };
  };
  bindNew('no-newname', 'name');
  bindNew('no-newphone', 'phone');
  bindNew('no-newcity', 'city');

  const bindText = (id, path) => {
    const el = document.getElementById(id); if (!el) return;
    el.oninput = () => {
      if (path === 'discount' || path === 'shipping') { d[path] = Number(el.value) || 0; recalcOrderTotals(); }
      else if (path.startsWith('payment.')) { d.payment[path.slice(8)] = el.value; }
      else d[path] = el.value;
    };
    el.onchange = el.oninput;
  };
  // Delivery pincode. Mirrors the storefront checkout's AddressModal
  // behaviour: strip non-digits, format-check with /^[1-9]\d{5}$/ (6 digits,
  // first can't be 0 — matches the Indian numbering plan), and when the
  // field reaches a valid shape, debounce a 400 ms India Post lookup so
  // the staff see "Resolved: City, State" (or "Not recognised") under the
  // input without leaving the drawer. Keeps the same /pincode/<code> API
  // the storefront uses; network failures degrade quietly to a muted hint
  // so an outage never blocks a legitimate counter sale.
  (() => {
    const el = document.getElementById('no-pin');
    const hint = document.getElementById('no-pin-hint');
    if (!el || !hint) return;
    const setHint = (text, tone = '') => {
      hint.textContent = text;
      hint.className = `hint${tone ? ` ${tone}` : ''}`;
    };
    let lookupTimer = null;
    let lookupSeq = 0;
    const runLookup = (code) => {
      const my = ++lookupSeq;
      setHint('Looking up pincode…');
      fetch(`https://api.postalpincode.in/pincode/${code}`)
        .then((r) => r.json())
        .then((json) => {
          if (my !== lookupSeq) return; // a newer edit superseded us
          const entry = Array.isArray(json) ? json[0] : null;
          const po = entry?.PostOffice?.[0];
          const city = String(po?.District || '').trim();
          const state = String(po?.State || '').trim();
          if (entry?.Status === 'Success' && city && state) {
            setHint(`Resolved: ${city}, ${state}`, 't-ok');
            // Stash for downstream consumers (invoice billing address
            // fallback, etc.) without overwriting anything the admin
            // may have already typed.
            d.pinCity = city;
            d.pinState = state;
          } else {
            setHint('Pincode not recognised — double-check the digits.', 't-warn');
            d.pinCity = '';
            d.pinState = '';
          }
        })
        .catch(() => {
          if (my !== lookupSeq) return;
          // Soft failure — the lookup is a convenience, don't block save.
          setHint('Could not reach the pincode service. Format looks valid.', 'muted');
        });
    };
    el.oninput = () => {
      const raw = el.value.replace(/\D/g, '').slice(0, 6);
      if (raw !== el.value) el.value = raw;
      d.pin = raw;
      if (lookupTimer) { clearTimeout(lookupTimer); lookupTimer = null; }
      if (!raw) {
        setHint('Mirrors the storefront format: 6 digits, first digit 1–9.');
        return;
      }
      if (raw.length < 6) {
        setHint(`${raw.length} of 6 digits.`);
        return;
      }
      if (!/^[1-9]\d{5}$/.test(raw)) {
        setHint('Pincode must be 6 digits and can\'t start with 0.', 't-bad');
        return;
      }
      lookupTimer = setTimeout(() => runLookup(raw), 400);
    };
    el.onchange = el.oninput;
  })();
  // Source is a plain label on manual orders now — every source (Walk-in /
  // Phone / WhatsApp / Instagram / Manual entry) lands as Delivered since
  // the piece is handed over at the counter. The previous Walk-in → Label
  // generated auto-flip is gone with the status lock above.
  const srcEl = document.getElementById('no-src');
  if (srcEl) srcEl.onchange = () => { d.source = srcEl.value; };
  // Order status field is disabled / readonly in the markup above; no
  // bindText — the draft's `status` stays at the Delivered default from
  // blankOrderDraft() regardless of what the browser forwards.
  bindText('no-coupon', 'coupon');
  bindText('no-discount', 'discount');
  // Discount-mode toggle. Switching modes keeps the typed value as-is (so
  // a quick accidental flip doesn't erase what the admin just entered),
  // but updates the input's max attribute + recalculates the summary so
  // "₹100" vs "100%" is reflected immediately.
  const modeEl = document.getElementById('no-discountmode');
  if (modeEl) modeEl.onchange = () => {
    d.discountMode = modeEl.value === 'percent' ? 'percent' : 'amount';
    const discEl = document.getElementById('no-discount');
    if (discEl) {
      if (d.discountMode === 'percent') discEl.setAttribute('max', '100');
      else discEl.removeAttribute('max');
    }
    recalcOrderTotals();
  };
  bindText('no-method', 'payment.method');
  bindText('no-rzp', 'payment.rzp');
  bindText('no-bgstin', 'billingGstin');
  bindText('no-bname', 'billingName');
  bindText('no-baddr', 'billingAddress');

  const payStatus = document.getElementById('no-paystatus');
  if (payStatus) payStatus.onchange = () => {
    d.payment.status = payStatus.value;
  };

  // Live-bind the per-line inputs. Product change triggers a redraw (variant list changes).
  root.querySelectorAll('[data-no-pid]').forEach((el) => {
    el.onchange = () => {
      const i = Number(el.dataset.i);
      const p = PROD[el.value];
      d.items[i].pid = el.value;
      d.items[i].vid = p?.variants[0]?.id || '';
      const _extra = Number(p?.extraDiscount) || 0;
      d.items[i].price = _extra > 0 ? Math.round((p?.price ?? 0) * (1 - _extra / 100)) : (p?.price ?? d.items[i].price ?? 0);
      newOrderDrawer('__redraw');
    };
  });

  // Per-row Category filter — refresh the Product select options in place
  // (don't redraw the whole drawer, that would reset the search focus and
  // close any open comboboxes). Clears the row's product selection if the
  // currently-picked product doesn't belong to the new category, so the
  // dropdown shows "— Choose product —" instead of a ghost selection.
  const refreshProdSelect = (i) => {
    const row = d.items[i];
    const sel = root.querySelector(`select[data-no-pid][data-i="${i}"]`);
    if (!sel) return;
    sel.innerHTML = `${!row.pid ? '<option value="">— Choose product —</option>' : ''}${prodOpts(row.pid, row._cat || '', row._q || '')}`;
  };
  root.querySelectorAll('[data-no-cat]').forEach((el) => {
    el.onchange = () => {
      const i = Number(el.dataset.i);
      d.items[i]._cat = el.value;
      // If the currently-picked product no longer matches the category, drop it.
      const cur = PROD[d.items[i].pid];
      if (cur && d.items[i]._cat && cur.cat !== d.items[i]._cat) {
        d.items[i].pid = '';
        d.items[i].vid = '';
      }
      refreshProdSelect(i);
      // Variant select depends on pid — if we cleared pid above, the whole
      // row needs a redraw so the variant select disables.
      if (!d.items[i].pid) newOrderDrawer('__redraw');
    };
  });
  root.querySelectorAll('[data-no-q]').forEach((el) => {
    el.oninput = () => {
      const i = Number(el.dataset.i);
      d.items[i]._q = el.value;
      refreshProdSelect(i);
    };
  });
  root.querySelectorAll('[data-no-vid]').forEach((el) => {
    el.onchange = () => { d.items[Number(el.dataset.i)].vid = el.value; };
  });
  root.querySelectorAll('[data-no-qty]').forEach((el) => {
    el.oninput = () => { d.items[Number(el.dataset.i)].qty = Math.max(1, parseInt(el.value, 10) || 1); recalcOrderTotals(); };
  });
  root.querySelectorAll('[data-no-price]').forEach((el) => {
    el.oninput = () => { d.items[Number(el.dataset.i)].price = Math.max(0, Number(el.value) || 0); recalcOrderTotals(); };
  });
  // Populate the Discount hint on first paint — recalcOrderTotals also
  // writes to #no-disc-hint, so calling it here is the cheapest way to
  // show "Flat rupee discount applied before GST." (or the percent-mode
  // derivation) without duplicating that string in the HTML template.
  recalcOrderTotals();
}
newOrderDrawer.recalc = recalcOrderTotals;

/* ---------- RETURN ---------- */
export function returnDrawer(id) {
  const r = returns.find((x) => x.id === id);
  if (!r) return notFoundDrawer('Return', id);
  // CUS-03: deleted product / customer / order shouldn't crash the drawer.
  // Fall back to stubs with the id so the operator can still act on status/refund.
  const p = PROD[r.pid] || { name: `Product ${r.pid} (removed)`, hsn: '', variants: [] };
  const c = CUST[r.cid] || { name: `Customer ${r.cid} (removed)`, phone: '', city: '' };
  const o = ORD[r.oid] || { payment: { method: 'Unknown', status: 'Unknown' }, invoice: '', deliveredAt: null };
  const foot = {
    Requested: `<button type="button" class="btn btn-bad" data-act="rejectReturn" data-id="${r.id}" style="margin-right:auto">Reject</button><button type="button" class="btn btn-pri" data-act="approveReturn" data-id="${r.id}">Approve and raise reverse pickup</button>`,
    Received: `<button type="button" class="btn btn-bad" data-act="rejectReturn" data-id="${r.id}" style="margin-right:auto">Reject after inspection</button><button type="button" class="btn btn-pri" data-act="refundReturn" data-id="${r.id}">Refund ${inr(r.amount)}</button>`,
    'Pickup scheduled': `<button type="button" class="btn btn-pri" data-act="markPicked" data-id="${r.id}">Mark picked up</button>`,
    // RET-04: scan the physical piece as it comes back. Autofocused so a
    // keyboard-wedge scanner fires straight into the box. Fallback button
    // below handles the damaged-barcode case — bypasses validation and
    // lets the server pick the first matching piece as before.
    'Picked up': `<div style="display:flex;flex-direction:column;gap:6px;flex:1">
        <label class="small muted" for="ret-scan-${esc(r.id)}">Scan the piece barcode on the returned parcel.</label>
        <div style="display:flex;gap:8px;align-items:center">
          <input class="ctl" id="ret-scan-${esc(r.id)}" data-scan="return" data-ref="${esc(r.id)}" placeholder="Scan or type piece code" style="flex:1;min-width:0" autocomplete="off" autofocus>
          <button type="button" class="btn btn-sec btn-sm" data-act="markReceived" data-id="${esc(r.id)}">Mark received without scan</button>
        </div>
      </div>`,
  }[r.status] || '<span class="small muted">No action needed.</span>';
  openDrawer(`<div class="d-head">${sw(p, 'lg')}<div class="grow"><h2 class="d-title" id="dTitle">Return ${r.id}</h2><div style="display:flex;gap:8px;align-items:center;margin-top:6px">${pill(r.status, RET_TONE[r.status], true)}<span class="small muted">Order ${esc(r.oid)}</span></div></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body"><div class="d-sec"><dl class="kv"><dt>Product</dt><dd>${esc(p.name)}</dd><dt>Customer</dt><dd>${esc(c.name)}</dd><dt>Reason</dt><dd>${esc(r.reason)}</dd><dt>Requested</dt><dd>${fmtD(r.requested)}</dd>${(() => {
        // RET-02: show delivery date, days-since-delivery and an eligibility badge.
        if (!r.deliveredAt && !o?.deliveredAt) return '';
        const deliveredAt = r.deliveredAt || o.deliveredAt;
        const window = r.windowDays || POLICY.window || 7;
        const days = Math.floor((Date.now() - new Date(deliveredAt).getTime()) / 864e5);
        const eligible = days <= window;
        const tone = eligible ? 'ok' : 'bad';
        return `<dt>Delivered</dt><dd>${fmtD(deliveredAt)} <span class="small muted">· ${days} days ago</span></dd><dt>Eligibility</dt><dd>${pill(eligible ? `Within ${window}-day window` : `Outside ${window}-day window`, tone)}</dd>`;
      })()}<dt>Value</dt><dd>${inr(r.amount)}</dd><dt>Paid by</dt><dd>${esc(o.payment.method)}</dd><dt>Reverse shipping</dt><dd>${POLICY.reversePaidBy === 'Store' ? 'Paid by the store' : `${inr(POLICY.reverseFee)} deducted from the refund`}</dd></dl></div>
      ${Array.isArray(r.photos) && r.photos.length ? `<div class="d-sec"><h3>Customer photos</h3><div class="photo-grid">${r.photos.map((u) => `<a class="photo on img" href="${esc(u)}" target="_blank" rel="noopener" style="background-image:url('${esc(u)}')" aria-label="Open photo"></a>`).join('')}</div></div>` : ''}
      ${r.excluded ? '<p class="note n-warn">Not eligible under your returns policy, because the blouse was stitched or the piece was finished to order. The customer was shown this when she tried to request it.</p>' : ''}
      ${o.payment.method === 'Cash on delivery' ? '<p class="note n-info">This was a COD order. Razorpay cannot refund to cash, so the refund needs her bank or UPI details, which she gives when requesting the return.</p>' : ''}
      <div class="d-sec"><h3>Refund</h3><p class="small muted" style="margin:0">Processed through Razorpay to the original payment method. A GST credit note against invoice ${esc(o.invoice)} is generated with the refund.</p></div></div>
    <div class="d-foot">${foot}</div>`);
}

/* ---------- PRODUCT ---------- */
export let draftP = null;
export const setDraftP = (v) => { draftP = v; };
export const getDraftP = () => draftP;
const BLANK_PRODUCT = () => {
  // Seed with the first available category so weave === category.name from
  // the start — the pf-cat change handler keeps them in sync thereafter.
  const firstCat = categories[0] || { id: 'silk', name: 'Silk Sarees' };
  // Start with no colour variants — the admin clicks "Add colour" to pick
  // the actual colourways for this product. Pre-seeding Maroon was leaving
  // an unwanted default on every new product.
  return { id: 'new', cat: firstCat.id, weave: firstCat.name, name: '', price: '', compareAt: '', variants: [], hex: '#6d1b2c', zariHex: '#c9a227', zari: 'Pure zari', occasion: 'Wedding', length: '6.3 m', blousePiece: true, blouseLength: '0.8 m', styleNo: '', colourLabel: '', images: 0, imageUrls: [], badges: [], designNo: '', packContains: '1 Saree, 1 Unstitched Blouse Fabric', manufacturedBy: 'House Of GnanRudh Pvt Ltd, Nellore', speciality: '', styleTip: '', fitTip: '', shippingNote: '', faqs: [], video: false, videoName: '', videoUrl: '', hsn: '', gst: '', status: 'Draft', reviews: 0, rating: '0', views: 0, carts: 0 };
};
const val = (id) => { const el = document.getElementById(id); return el ? el.value.trim() : undefined; };
export function readProductForm() {
  const p = draftP; if (!p || !document.getElementById('pf-name')) return;
  const set = (k, id, fn = (x) => x) => { const v = val(id); if (v !== undefined) p[k] = fn(v); };
  // `weave` is no longer a form input — it's kept in sync with the chosen
  // category's name by the pf-cat change handler (see App.jsx) so Category
  // IS the Weave. Reads of pf-weave are deliberately omitted.
  set('name', 'pf-name'); set('price', 'pf-price', (v) => (v === '' ? '' : Number(v.replace(/[^\d.]/g, '')))); set('compareAt', 'pf-compare', (v) => (v === '' ? null : Number(v.replace(/[^\d.]/g, '')))); set('extraDiscount', 'pf-extra-discount', (v) => Number(v) || 0);
  set('status', 'pf-status'); set('zari', 'pf-zari'); set('blousePiece', 'pf-blouse', (v) => v === 'yes');
  // CAT-04: collect checked occasions. p.occasion (legacy string) mirrors occasions[0].
  const occs = [...document.querySelectorAll('[name="pf-occ"]:checked')].map((el) => el.value);
  if (occs.length) { p.occasions = occs; p.occasion = occs[0]; }
  else { p.occasions = []; p.occasion = ''; }
  set('length', 'pf-length'); set('blouseLength', 'pf-blouseLength'); set('hsn', 'pf-hsn'); set('gst', 'pf-gst', (v) => (v === '' ? '' : Number(v)));
  // PDP detail fields.
  set('styleNo', 'pf-styleNo'); set('designNo', 'pf-designNo');
  set('packContains', 'pf-packContains'); set('manufacturedBy', 'pf-manufacturedBy');
  // PDP tab copy fields — speciality / style tip / fit tip / shipping note.
  set('speciality', 'pf-speciality'); set('styleTip', 'pf-styleTip'); set('fitTip', 'pf-fitTip'); set('shippingNote', 'pf-shippingNote');
  // FAQ pairs — read by index from the repeater row inputs.
  const faqQEls = document.querySelectorAll('[data-faq-q]');
  if (faqQEls.length) {
    const faqs = [];
    faqQEls.forEach((qEl) => {
      const i = Number(qEl.dataset.faqQ);
      const aEl = document.querySelector(`[data-faq-a="${i}"]`);
      const q = String(qEl.value || '').trim();
      const a = String(aEl?.value || '').trim();
      // Keep a row only if at least the question is written; empty-empty
      // rows are a stale draft the admin left behind.
      if (q || a) faqs[i] = { q, a };
    });
    p.faqs = faqs.filter(Boolean);
  }
  // Single colour tag for the whole main image set.
  set('imageVariant', 'pf-image-variant');
  // Admin-picked storefront badges. Order follows the checkbox order in
  // the drawer so re-saves don't shuffle the array for no reason.
  const badgeEls = document.querySelectorAll('[name="pf-badge"]:checked');
  p.badges = Array.from(badgeEls).map((el) => el.value);
  // INV-02: stock is derived from pieces now, never typed in the form. No data-vstock read.
}
export function productDrawer(id) {
  let scroll = 0;
  if (id === '__redraw') { scroll = document.getElementById('drawer').querySelector('.d-body')?.scrollTop || 0; } else {
    const src = id === 'new' ? BLANK_PRODUCT() : PROD[id];
    draftP = JSON.parse(JSON.stringify(src)); draftP.imageUrls = (src.imageUrls || []).slice();
    // Single colour tag for the whole main image set. '' = shared.
    draftP.imageVariant = src.imageVariant || '';
  }
  const p = draftP; const c = CAT[p.cat] || categories[0];
  const opt = (arr, v) => arr.map((o) => `<option value="${esc(ov(o))}"${String(ov(o)) === String(v) ? ' selected' : ''}>${esc(ol(o))}</option>`).join('');
  const f = (label, id_, ctl, hint = '', span = false) => `<div class="field${span ? ' span2' : ''}"><label for="${id_}">${label}</label>${ctl}${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
  const inp = (id_, v, ph = '', required = false) => `<input class="ctl" id="${id_}" value="${esc(v ?? '')}" placeholder="${esc(ph)}"${required ? ' required' : ''}>`;
  const sel = (id_, arr, v) => `<select class="ctl" id="${id_}">${opt(arr, v)}</select>`;
  const tiles = Array.from({ length: p.images }, (_, i) => p.imageUrls[i] ? `<div class="photo on img" style="background-image:url('${p.imageUrls[i]}')"><button type="button" class="photo-x" data-act="removeImage" data-i="${i}" aria-label="Remove image ${i + 1}">${icon('x', 12)}</button></div>` : `<div class="photo on" style="--b:${p.hex};--z:${p.zariHex}">Image ${i + 1}<button type="button" class="photo-x" data-act="removeImage" data-i="${i}" aria-label="Remove image ${i + 1}">${icon('x', 12)}</button></div>`).join('');
  // Single colour tag for the main image set — admin picks which colour
  // these photos represent, or leaves it as "Shared" to show on every
  // colour. One choice covers every image in the set so every photo is
  // understood to be of the same colour.
  const mainImageVariantOpts = [['', 'Shared (all colours)'], ...p.variants.map((v) => [v.id, v.colour || 'Untitled colour'])];
  openDrawer(`<div class="d-head">${p.id === 'new' ? '' : thumb(p, 'lg')}<div class="grow"><h2 class="d-title" id="dTitle">${esc(p.name || 'New product')}</h2><div style="display:flex;gap:8px;align-items:center;margin-top:6px">${pill(p.status === 'Active' ? 'Live' : p.status, p.status === 'Active' ? 'ok' : 'warn', true)}${p.id === 'new' ? '' : `<span class="small muted">${esc(c.name)}</span>`}</div></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body">
      <div class="d-sec"><h3>Images <span class="small faint">${plural(p.images, 'image')}</span></h3>
        <div class="photo-grid">${tiles}<label class="photo add" for="pf-files">${icon('plus', 18)}<span>Add images</span></label></div>
        <input type="file" id="pf-files" accept="image/*" multiple hidden>
        <p class="sub">Shown with deep zoom at the resolution you upload.</p>
        <div class="setrow" style="margin-top:10px;align-items:center">
          <span><b>These images are of</b><span class="small muted">All photos in the set above are understood to be of this colour.</span></span>
          <span style="display:flex;gap:8px;align-items:center">
            <select class="ctl" id="pf-image-variant" style="max-width:220px">${mainImageVariantOpts.map(([val, lbl]) => `<option value="${esc(val)}"${String(p.imageVariant || '') === String(val) ? ' selected' : ''}>${esc(lbl)}</option>`).join('')}</select>
            <button type="button" class="btn btn-sec btn-sm" data-act="addVariantFromImage" title="Add a new colour and tag these images with it">${icon('plus', 14)}New colour</button>
          </span>
        </div>
        <div class="setrow" style="margin-top:10px">
          <span><b>Drape video</b><span class="small muted">${p.video ? esc(p.videoName || 'Uploaded') : 'Optional — shown as the last thumbnail on the PDP gallery.'}</span></span>
          <span style="display:flex;gap:8px">
            ${p.video ? '<button type="button" class="btn btn-ghost btn-sm" data-act="removeVideo">Remove</button>' : ''}
            <label class="btn btn-sec btn-sm" for="pf-video">${p.video ? 'Replace' : 'Add video'}</label>
          </span>
          <input type="file" id="pf-video" accept="video/*" hidden>
        </div>
        ${p.video && p.videoUrl ? `<div style="margin-top:10px"><video src="${esc(p.videoUrl)}" controls preload="metadata" playsinline style="display:block;width:100%;max-width:320px;max-height:240px;background:#000;border:1px solid var(--line);border-radius:6px"></video></div>` : ''}
      </div>
      <div class="d-sec"><h3>Basics</h3><div class="form-grid">
        ${f('Name', 'pf-name', inp('pf-name', p.name, 'Colour, weave and the defining motif', true), '', true)}
        ${f('Category', 'pf-cat', sel('pf-cat', categories.map((x) => [x.id, x.name]), p.cat), 'Category is also the weave — product.weave is saved as the category name.')}
        ${f('Status', 'pf-status', sel('pf-status', [['Active', 'Live'], 'Draft', 'Hidden'], p.status))}
        ${f('Price, ₹, incl. GST', 'pf-price', inp('pf-price', p.price, '', true))}${f('Compare-at price, ₹', 'pf-compare', inp('pf-compare', p.compareAt || '', 'Optional'))}
        ${f('Extra discount, %', 'pf-extra-discount', `<input class="ctl" id="pf-extra-discount" type="number" min="0" max="100" step="1" value="${esc(String(p.extraDiscount || ''))}" placeholder="0">`, 'Applied on top of the selling price when added to POS or admin orders.')}
        ${(() => {
          // CAT-04: at least one occasion must be picked. Multi-select checkbox group.
          // Top-level occasions are rendered as cards with their sub-categories
          // nested inside, so the hierarchy is visible at a glance.
          const picked = new Set((p.occasions && p.occasions.length ? p.occasions : (p.occasion ? [p.occasion] : [])));
          const tops = OCCASIONS_FULL.filter((o) => !o.parent).slice().sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name));
          const subsOf = (name) => OCCASIONS_FULL.filter((o) => o.parent === name).slice().sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name));
          // Occasions on the product that no longer map to any known top-level or
          // sub-occasion — render them under an "Other" bucket so nothing silently drops.
          const known = new Set(OCCASIONS_FULL.map((o) => o.name));
          const orphans = [...picked].filter((n) => !known.has(n));

          // The whole picker uses :has(input:checked) so the active state updates
          // live as the user toggles checkboxes — no JS rebind needed.
          const styles = `
            <style>
              #pf-occ { --occ-radius: 12px; }
              #pf-occ .occ-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }
              #pf-occ .occ-card { position: relative; padding: 10px; border: 1px solid var(--line); border-radius: var(--occ-radius); background: var(--surface); display: flex; flex-direction: column; gap: 8px; transition: border-color 160ms, background 160ms, box-shadow 160ms, transform 160ms; }
              #pf-occ .occ-card:hover { border-color: var(--line-2); box-shadow: 0 2px 6px rgba(0,0,0,.04); }
              #pf-occ .occ-card:has(.occ-parent input:checked) { border-color: var(--pri); background: linear-gradient(180deg, var(--pri-tint) 0%, var(--surface) 70%); box-shadow: 0 2px 8px rgba(5,56,13,.08); }
              #pf-occ .occ-card:has(.occ-parent input:checked)::before { content: ''; position: absolute; top: 10px; left: 0; width: 3px; height: calc(100% - 20px); background: var(--pri); border-radius: 0 3px 3px 0; }

              /* Hide the native checkbox but keep it accessible — the whole pill is the hit area. */
              #pf-occ .occ-pill input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
              #pf-occ .occ-pill { position: relative; display: inline-flex; align-items: center; gap: 8px; padding: 7px 14px 7px 11px; border-radius: 999px; background: var(--surface); border: 1px solid var(--line-2); color: var(--ink-2); cursor: pointer; user-select: none; font-size: var(--fs-sm); font-weight: 600; transition: background 140ms, border-color 140ms, color 140ms, transform 80ms; }
              #pf-occ .occ-pill::before { content: ''; width: 14px; height: 14px; border: 1.5px solid var(--line-2); border-radius: 50%; background: var(--surface); flex-shrink: 0; transition: background 140ms, border-color 140ms; }
              #pf-occ .occ-pill:hover { border-color: var(--ink-3); color: var(--ink); }
              #pf-occ .occ-pill:has(input:checked) { background: var(--pri); border-color: var(--pri); color: var(--on-pri); }
              #pf-occ .occ-pill:has(input:checked)::before { background: var(--on-pri); border-color: var(--on-pri); box-shadow: inset 0 0 0 3.5px var(--pri); }
              #pf-occ .occ-pill:active { transform: scale(.97); }
              #pf-occ .occ-pill input:focus-visible + span { outline: 2px solid var(--pri); outline-offset: 4px; border-radius: 4px; }

              #pf-occ .occ-parent { align-self: flex-start; padding: 8px 15px 8px 12px; font-size: var(--fs-md); font-weight: 700; }
              #pf-occ .occ-parent::before { width: 15px; height: 15px; border-width: 2px; }

              #pf-occ .occ-subs { display: flex; flex-wrap: wrap; gap: 5px; padding-left: 4px; }
              #pf-occ .occ-sub { padding: 4px 10px 4px 8px; font-size: var(--fs-xs); font-weight: 500; }
              #pf-occ .occ-sub::before { width: 11px; height: 11px; border-width: 1.5px; }
              #pf-occ .occ-sub:has(input:checked)::before { box-shadow: inset 0 0 0 2.5px var(--pri); }

              #pf-occ .occ-empty { font-size: var(--fs-xs); color: var(--ink-3); padding-left: 4px; font-style: italic; }
              #pf-occ .occ-legacy { grid-column: 1 / -1; border-style: dashed; }
              #pf-occ .occ-legacy-label { font-size: var(--fs-xs); font-weight: 700; color: var(--ink-3); text-transform: uppercase; letter-spacing: .04em; }
            </style>`;

          const pill = (name, cls) => `<label class="occ-pill ${cls}"><input type="checkbox" name="pf-occ" value="${esc(name)}"${picked.has(name) ? ' checked' : ''}><span>${esc(name)}</span></label>`;

          let body;
          if (!tops.length) {
            // OCCASIONS_FULL hasn't been populated yet (older backend / fresh install) —
            // fall back to a flat chip strip so the field is still usable.
            body = `<div class="occ-card"><div style="display:flex;flex-wrap:wrap;gap:6px">${OCCASIONS.map((o) => pill(o, 'occ-parent')).join('')}</div></div>`;
          } else {
            const cards = tops.map((t) => {
              const subs = subsOf(t.name);
              const subsHtml = subs.length
                ? `<div class="occ-subs">${subs.map((s) => pill(s.name, 'occ-sub')).join('')}</div>`
                : `<div class="occ-empty">No sub-categories</div>`;
              return `<div class="occ-card">${pill(t.name, 'occ-parent')}${subsHtml}</div>`;
            }).join('');
            const orphansHtml = orphans.length
              ? `<div class="occ-card occ-legacy"><span class="occ-legacy-label">Legacy occasions</span><div style="display:flex;flex-wrap:wrap;gap:6px">${orphans.map((n) => pill(n, 'occ-sub')).join('')}</div></div>`
              : '';
            body = `<div class="occ-grid">${cards}${orphansHtml}</div>`;
          }
          return f('Occasions', 'pf-occ', `<div id="pf-occ">${styles}${body}</div>`, 'Pick the top-level occasion plus any matching sub-category. Multiple allowed.', true);
        })()}
        ${(() => {
          // Storefront badges — admin-controlled ribbons/chips shown on
          // cards and the PDP. Multi-select checkbox chips; each badge is
          // its own kind so the admin can mix (e.g. Bestseller + On Sale).
          const BADGE_OPTIONS = [
            ['bestseller', 'Bestseller'],
            ['onsale', 'On Sale'],
            ['newin', 'New In'],
            ['featured', 'Featured'],
            ['ready', 'Ready To Ship'],
            ['fast', 'Selling Fast'],
          ];
          const pickedBadges = new Set(Array.isArray(p.badges) ? p.badges : []);
          // Self-contained chip styling — reuses CSS vars from the admin
          // theme so it reads consistent with the rest of the drawer. The
          // :has(input:checked) rule gives the active state without any
          // JS re-bind.
          const badgeStyles = `
            <style>
              #pf-badges { --chip-radius: 999px; }
              #pf-badges .badge-chip { position: relative; display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px 6px 10px; border-radius: var(--chip-radius); background: var(--surface); border: 1px solid var(--line-2); color: var(--ink-2); cursor: pointer; user-select: none; font-size: var(--fs-sm); font-weight: 600; transition: background 140ms, border-color 140ms, color 140ms; }
              #pf-badges .badge-chip input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
              #pf-badges .badge-chip::before { content: ''; width: 13px; height: 13px; border: 1.5px solid var(--line-2); border-radius: 50%; background: var(--surface); flex-shrink: 0; transition: background 140ms, border-color 140ms; }
              #pf-badges .badge-chip:hover { border-color: var(--ink-3); color: var(--ink); }
              #pf-badges .badge-chip:has(input:checked) { background: var(--pri); border-color: var(--pri); color: var(--on-pri); }
              #pf-badges .badge-chip:has(input:checked)::before { background: var(--on-pri); border-color: var(--on-pri); box-shadow: inset 0 0 0 3px var(--pri); }
            </style>`;
          const chips = BADGE_OPTIONS.map(([val, lbl]) => `<label class="badge-chip"><input type="checkbox" name="pf-badge" value="${esc(val)}"${pickedBadges.has(val) ? ' checked' : ''}><span>${esc(lbl)}</span></label>`).join('');
          return f('Badges', 'pf-badges', `<div id="pf-badges" style="display:flex;flex-wrap:wrap;gap:6px">${badgeStyles}${chips}</div>`, 'Ribbons shown on product cards and the PDP. Multiple allowed.', true);
        })()}
        </div></div>
      ${(() => {
        // "No-variant" product: a single variant with an empty colour name.
        // Created by the bulk-import path when the CSV row had qty but no
        // colour. We render a plain Stock section — no swatch, no Colour
        // column, no "Add colour" button — so the admin sees the product
        // as having stock without any variant row. They can still add real
        // colour variants from the regular drawer (hidden here; appears
        // once the first real colour is picked via the small link below).
        const onlyBlankVariant = p.variants.length === 1 && !p.variants[0].colour;
        if (onlyBlankVariant) {
          const v = p.variants[0];
          const liveStock = piecesOf(v.id, 'In stock').length;
          return `<div class="d-sec"><h3>Stock</h3>
            <p class="small muted" style="margin:-2px 0 10px">This product has no colour variants — stock is held against the product itself. Click <b>Add colour</b> to split it into colour variants instead.</p>
            <div class="setrow"><span><b>In stock</b><span>${esc(v.sku || 'Assigned on save')}</span></span><span class="strong" style="margin-right:12px">${nf.format(liveStock)}</span><button type="button" class="btn btn-sec btn-sm" data-act="receiveStock" data-i="0">Receive stock</button>${liveStock > 0 ? `<button type="button" class="btn btn-sec btn-sm" data-act="reduceStock" data-vid="${v.id}" data-vname="this product">Reduce stock</button>` : ''}</div>
            <div style="margin-top:10px"><button type="button" class="btn btn-ghost btn-sm" data-act="addVariant">${icon('plus', 14)}Add colour variant</button></div>
          </div>`;
        }
        return `<div class="d-sec"><h3>Colour variants and stock <button type="button" class="btn btn-sec btn-sm" data-act="addVariant">${icon('plus')}Add colour</button></h3>
        <p class="small muted" style="margin:-2px 0 10px">Stock is read-only here. Every piece is barcoded; add stock through <b>Receive stock</b> on each row. Images below each variant are shown on the storefront when that colour is picked.</p>
        <table class="t"><thead><tr><th><span style="padding-left:0">Colour</span></th>${c.sized ? '<th><span>Size</span></th>' : ''}<th><span>SKU</span></th><th class="r"><span>In stock</span></th><th></th></tr></thead><tbody>
        ${p.variants.map((v, i) => {
          // Source of truth = barcoded pieces (matches Inventory page). The
          // stale v.stock field on the product doc is ignored — it never
          // gets rewritten when pieces are received/shipped, which was why
          // this drawer always showed 0.
          const liveStock = piecesOf(v.id, 'In stock').length;
          const stockCell = `<span class="strong">${nf.format(liveStock)}</span>`;
          const colSpan = 4 + (c.sized ? 1 : 0);
          const vImages = Array.isArray(v.imageUrls) ? v.imageUrls : [];
          // Per-variant image strip: thumbnails + "Add images" trigger. Lives
          // in a sub-row that spans the whole variant table so the thumbs
          // don't get squeezed into the Colour column. File input id includes
          // the variant index so the change handler in App.jsx can route
          // uploads to the right variant.
          const imagesRow = `<tr><td colspan="${colSpan}" style="padding-left:0;background:var(--tint)">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="small muted" style="margin-right:4px">Images for ${esc(v.colour)}:</span>
              ${vImages.map((url, j) => `<span style="position:relative;display:inline-block"><img src="${esc(url)}" alt="" style="width:64px;height:64px;object-fit:cover;border-radius:4px;border:1px solid var(--line);display:block"><button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="removeVariantImage" data-i="${i}" data-j="${j}" aria-label="Remove image ${j + 1}" style="position:absolute;top:-6px;right:-6px;background:var(--bg);border:1px solid var(--line);border-radius:999px;width:18px;height:18px;line-height:14px;padding:0">×</button></span>`).join('')}
              <label class="btn btn-sec btn-sm" for="pf-vimg-${i}">${icon('plus', 14)}${vImages.length ? 'Add more' : 'Add images'}</label>
              <input type="file" id="pf-vimg-${i}" accept="image/*" multiple hidden data-vimg-i="${i}">
            </div>
          </td></tr>`;
          return `<tr><td style="padding-left:0"><span class="who">${swv(v, p)}<span>${esc(v.colour)}</span></span></td>${c.sized ? `<td>${esc(v.size || '—')}</td>` : ''}<td class="muted">${esc(v.sku || 'Assigned on save')}</td><td class="r">${stockCell}</td><td class="r" style="padding-right:0"><button type="button" class="btn btn-sec btn-sm" data-act="receiveStock" data-i="${i}" title="${v.sku ? 'Receive stock for ' + esc(v.colour) : 'Saves the product first, then opens the receive dialog'}">Receive stock</button>${liveStock > 0 ? `<button type="button" class="btn btn-sec btn-sm" data-act="reduceStock" data-vid="${v.id}" data-vname="${esc(v.colour)}">Reduce</button>` : ''}${p.variants.length > 1 ? `<button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="removeVariant" data-i="${i}" aria-label="Remove ${esc(v.colour)}">${icon('x', 14)}</button>` : ''}</td></tr>${imagesRow}`;
        }).join('')}</tbody></table></div>`;
      })()}
      ${c.saree ? `<div class="d-sec"><h3>Craft &amp; material</h3><div class="form-grid">
        ${f('Zari', 'pf-zari', sel('pf-zari', ['Pure zari', 'Tested zari', 'No zari'], p.zari || 'No zari'))}
        ${f('Blouse piece', 'pf-blouse', sel('pf-blouse', [['yes', 'Included, offer stitching'], ['no', 'Not included']], p.blousePiece ? 'yes' : 'no'), 'Stitching is offered at checkout only when included')}
        ${f('Saree length', 'pf-length', inp('pf-length', p.length))}
        ${f('Blouse length', 'pf-blouseLength', inp('pf-blouseLength', p.blouseLength, 'For example: 0.8 m'), 'Shown on the PDP next to the attached blouse note.')}</div></div>` : ''}
      <div class="d-sec"><h3>Product details (shown on the PDP)</h3><div class="form-grid">
        ${f('Style number', 'pf-styleNo', inp('pf-styleNo', p.styleNo, 'For example: SR-1001'), 'Shown under "Style No" on the Identity card. Leave blank to use the product id.')}
        ${f('Design number', 'pf-designNo', inp('pf-designNo', p.designNo, 'For example: KP1046900'), 'Shown under "Design No" on the Identity card.')}
        ${f('Pack contains', 'pf-packContains', inp('pf-packContains', p.packContains, 'For example: 1 Saree, 1 Unstitched Blouse Fabric'), 'Shown under "Pack Contains" on the Pack & Provenance card.')}
        ${f('Manufactured by', 'pf-manufacturedBy', inp('pf-manufacturedBy', p.manufacturedBy, 'For example: House Of GnanRudh Pvt Ltd, Nellore'), 'Shown under "Manufactured" on the Pack & Provenance card.')}</div></div>
      <div class="d-sec"><h3>PDP tab copy</h3><div class="form-grid">
        ${f('Product Speciality', 'pf-speciality', `<textarea class="ctl" id="pf-speciality" placeholder="Short italic paragraph. Rendered on the Product Speciality tab.">${esc(p.speciality || '')}</textarea>`, 'Empty = the Product Speciality tab shows a placeholder, not the colour / care note.', true)}
        ${f('Style tip', 'pf-styleTip', `<textarea class="ctl" id="pf-styleTip" placeholder="How to style this saree — jewellery, blouse, occasion cues.">${esc(p.styleTip || '')}</textarea>`, 'Left column of the Style & Fit Tips tab.')}
        ${f('Fit tip', 'pf-fitTip', `<textarea class="ctl" id="pf-fitTip" placeholder="How to drape and fit this saree — pleats, pallu, petticoat.">${esc(p.fitTip || '')}</textarea>`, 'Right column of the Style & Fit Tips tab.')}
        ${f('Shipping & returns note', 'pf-shippingNote', `<textarea class="ctl" id="pf-shippingNote" placeholder="One or two paragraphs. Returns policy link renders below automatically.">${esc(p.shippingNote || '')}</textarea>`, 'Rendered on the Shipping & Returns tab. Leave blank to show a placeholder on the PDP.', true)}</div></div>
      <div class="d-sec"><h3>FAQs <button type="button" class="btn btn-sec btn-sm" data-act="addFaq">${icon('plus')}Add FAQ</button></h3>
        <p class="small muted" style="margin:-2px 0 10px">Rendered on the storefront PDP's FAQs tab in the order below. Leave blank to show the shipped default FAQs.</p>
        ${(Array.isArray(p.faqs) ? p.faqs : []).map((faq, i) => `<div class="setrow" style="align-items:flex-start;gap:8px;margin-bottom:12px">
          <div class="field" style="flex:1 1 auto">
            <label for="pf-faq-q-${i}">Question ${i + 1}</label>
            <input class="ctl" id="pf-faq-q-${i}" data-faq-q="${i}" value="${esc(faq.q || '')}" placeholder="For example: Will I receive a quality product?">
            <label for="pf-faq-a-${i}" style="margin-top:8px">Answer</label>
            <textarea class="ctl" id="pf-faq-a-${i}" data-faq-a="${i}" placeholder="Short, direct answer. One or two sentences.">${esc(faq.a || '')}</textarea>
          </div>
          <button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="removeFaq" data-i="${i}" aria-label="Remove FAQ ${i + 1}" style="margin-top:28px">${icon('x', 14)}</button>
        </div>`).join('') || '<p class="small muted">No FAQs added yet. Click <b>Add FAQ</b> to write your first one, or leave empty to use the shipped defaults.</p>'}
      </div>
      ${(() => {
        const rec = computeGstRate(p.hsn, p.price);
        const hasOverride = p.gst !== '' && p.gst != null;
        const overrideNum = Number(p.gst);
        const hint = rec != null
          ? (hasOverride && overrideNum !== rec
              ? `Recommended ${rec}% from HSN ${esc(p.hsn)} and price. Your override ${overrideNum}% will be used — confirm this is intentional.`
              : `Recommended ${rec}% from HSN ${esc(p.hsn)} and price (stitched apparel above Rs. 2,500 is 18% since 22 Sep 2025). Leave blank to use the recommendation.`)
          : 'Confirm the rate with your accountant.';
        // CAT-03: HSN suggestions based on fabric. Shown as a hint under the HSN field.
        const fab = (p.fabric || '').toLowerCase();
        const sug = fab.includes('silk') ? '5007 (silk fabrics)'
          : fab.includes('cotton') ? '5208 or 5212 (cotton woven fabrics)'
          : fab.includes('polyester') || fab.includes('synthetic') ? '5407 (synthetic woven fabrics)'
          : p.cat === 'lehenga' ? '6204 (women’s suits/ensembles/dresses)'
          : p.cat === 'acc' ? '7117 (imitation jewellery)'
          : null;
        const hsnHint = sug ? `Suggested: ${sug}` : 'Enter the 4- or 8-digit HSN.';
        // HSN + GST rate are both numeric. Overriding the generic `inp()`
        // with explicit inputs that: (a) hint a numeric keyboard on mobile
        // via inputmode, and (b) strip any non-digit the user types or
        // pastes via a live oninput handler. GST allows a single decimal
        // point (some HSN classes are 2.5% / 7.5% etc.); HSN is digits only.
        const hsnInput = `<input class="ctl" id="pf-hsn" value="${esc(p.hsn ?? '')}" inputmode="numeric" maxlength="8" oninput="this.value=this.value.replace(/\\D/g,'')">`;
        const gstInput = `<input class="ctl" id="pf-gst" value="${esc(p.gst ?? '')}" inputmode="decimal" oninput="this.value=this.value.replace(/[^\\d.]/g,'').replace(/(\\..*?)\\./g,'$1')">`;
        return `<div class="d-sec"><h3>GST</h3><div class="form-grid">${f('HSN code', 'pf-hsn', hsnInput, hsnHint)}${f('GST rate, %', 'pf-gst', gstInput, hint)}</div></div>`;
      })()}
      <p class="note n-bad" id="pf-error" role="alert" hidden></p>
    </div>
    <div class="d-foot"><button type="button" class="btn btn-sec" data-act="discardProduct">Discard</button><button type="button" class="btn btn-pri" data-act="publishProduct">Save and update store</button></div>`);
  if (scroll) document.getElementById('drawer').querySelector('.d-body').scrollTop = scroll;
}

/* ---------- CATEGORY ---------- */
export function categoryDrawer(id) {
  // New categories default to `saree: true` so they show up in the
  // storefront's "Shop by Weave" nav + mega-menu without the admin having
  // to remember to flip the Product template dropdown. Switch to Standard
  // only when creating a non-saree aisle (Accessories, Jewellery, etc.).
  const c = id === 'new' ? { id: 'new', name: '', story: '', weaves: [], weight: 400, visible: true, saree: true, image: '', stylingTitle: '', stylingIntro: '', stylingTips: [] } : CAT[id];
  // Normalise to exactly four tip slots so the admin form always renders
  // the same four columns (matches CategoryStylingGuide on the storefront).
  const tips = Array.from({ length: 4 }, (_, i) => (c.stylingTips && c.stylingTips[i]) || { title: '', body: '' });
  // Local draft for image URL so saveCategory can read it back (new categories have no CAT[id] yet).
  categoryDrawer.image = c.image || '';
  openDrawer(`<div class="d-head"><div class="grow"><h2 class="d-title" id="dTitle">${esc(c.name || 'New category')}</h2><p class="small muted" style="margin:4px 0 0">${id === 'new' ? 'Inherits the standard filters and product template' : `${products.filter((p) => p.cat === c.id).length} products`}</p></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body">
      <p class="note n-bad" id="cat-error" role="alert" hidden style="margin:0 0 14px"></p>
      <div class="form-grid">
      <div class="field span2"><label for="cat-name">Name</label><input class="ctl" id="cat-name" value="${esc(c.name)}" placeholder="For example: Kidswear" required></div>
      <div class="field span2"><label>Category image</label>
        <div class="cat-img-row">
          <div class="cat-img-preview" id="cat-img-preview">${c.image ? `<img src="${esc(c.image)}" alt="">` : `<span class="muted small">No image yet</span>`}</div>
          <div style="display:flex;gap:8px;align-items:center">
            <label class="btn btn-sec btn-sm" for="cat-image">${c.image ? 'Replace' : 'Upload'}</label>
            <input type="file" id="cat-image" accept="image/*" hidden data-cat="${esc(id)}">
            ${c.image ? `<button type="button" class="btn btn-ghost btn-sm" data-act="removeCategoryImage">Remove</button>` : ''}
          </div>
        </div>
        <span class="hint">Shown at the top of the category landing page and on the home grid.</span>
      </div>
      <div class="field span2"><label for="cat-story">Landing page story</label><textarea class="ctl" id="cat-story" placeholder="A line or two about what this aisle is for">${esc(c.story)}</textarea><span class="hint">Shown at the top of the category page</span></div>
      <div class="field span2"><label for="cat-weaves">Weaves and types</label><input class="ctl" id="cat-weaves" value="${esc(c.weaves.join(', '))}" placeholder="Comma separated"><span class="hint">These become the weave filter on the category page</span></div>
      <div class="field span2"><label for="cat-weight">Default shipping weight, grams</label><input class="ctl" id="cat-weight" value="${c.weight}" inputmode="numeric"></div>
    </div>
    <div class="d-sec" style="margin-top:22px"><h3>Styling notes</h3><p class="small muted" style="margin:0 0 10px">Shown as the "Wearing your …" editorial block on the category landing page. Leave empty to hide the whole section.</p>
      <div class="form-grid">
        <div class="field span2"><label for="cat-styling-title">Section title</label><input class="ctl" id="cat-styling-title" value="${esc(c.stylingTitle || '')}" placeholder="For example: Wearing your Mysore Silk"></div>
        <div class="field span2"><label for="cat-styling-intro">Section intro</label><textarea class="ctl" id="cat-styling-intro" placeholder="One or two sentences setting up the four notes below">${esc(c.stylingIntro || '')}</textarea></div>
        ${tips.map((t, i) => `
          <div class="field"><label for="cat-tip-title-${i}">Note ${String(i + 1).padStart(2, '0')} title</label><input class="ctl" id="cat-tip-title-${i}" value="${esc(t.title)}" placeholder="For example: Blouse pairing"></div>
          <div class="field"><label for="cat-tip-body-${i}">Note ${String(i + 1).padStart(2, '0')} body</label><textarea class="ctl" id="cat-tip-body-${i}" placeholder="One short paragraph">${esc(t.body)}</textarea></div>
        `).join('')}
      </div>
    </div></div>
    <div class="d-foot"><button type="button" class="btn btn-pri" data-act="saveCategory" data-id="${c.id}">Save category</button></div>`);
}
categoryDrawer.image = '';

/* ---------- CUSTOMER ---------- */
export function customerDrawer(id) {
  const c = CUST[id];
  if (!c) return notFoundDrawer('Customer', id);
  // CUS-03: filter out orders that were purged. Keeps the drawer from crashing
  // on any downstream access like ORD[x].items or .placed.
  // Derive from the live `orders` collection by cid (same source of
  // truth computeCRM uses), then pool any sibling records that share
  // this customer's phone — POS flow can create duplicate customer
  // rows on the same phone, and the drawer used to read the legacy
  // `c.orders` array which the backend never populates for in-store
  // sales, so every POS buyer saw "No orders yet" in the History
  // section even though the top-of-drawer KPIs showed the right spend.
  const digitsOnly = (s) => String(s || '').replace(/\D/g, '');
  const myPhone = digitsOnly(c.phone);
  const siblingIds = myPhone
    ? new Set(customers.filter((x) => digitsOnly(x.phone) === myPhone).map((x) => x.id))
    : new Set([id]);
  const os = orders
    .filter((o) => o && o.cid && siblingIds.has(o.cid))
    .sort((a, b) => (a.placed < b.placed ? 1 : -1));
  const cr = returns.filter((r) => siblingIds.has(r.cid));
  openDrawer(`<div class="d-head"><span class="avatar ${avc(c.name)}" style="width:48px;height:48px;font-size:15px">${esc(initials(c.name))}</span><div class="grow"><h2 class="d-title" id="dTitle">${esc(c.name)}</h2><div style="display:flex;gap:8px;align-items:center;margin-top:6px">${seg(c.segment)}<span class="small muted">Customer since ${esc(fmtD(c.since))}, came from ${esc(c.source)}</span></div></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body">
      <div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr));margin-bottom:20px"><div class="kpi"><div class="kpi-label">Total spend</div><div class="kpi-val" style="font-size:1.25rem">${inr(c.ltv)}</div></div><div class="kpi"><div class="kpi-label">Orders</div><div class="kpi-val" style="font-size:1.25rem">${c.orderCount}</div></div><div class="kpi"><div class="kpi-label">Last purchase</div><div class="kpi-val" style="font-size:1.25rem">${c.lastOrder ? esc(dmF.format(new Date(c.lastOrder))) : '—'}</div></div></div>
      <div class="d-sec"><h3>Contact</h3><dl class="kv"><dt>Phone</dt><dd>${esc(c.phone)}</dd><dt>Email</dt><dd>${esc(c.email)}</dd><dt>Addresses</dt><dd>${c.addresses} saved, ${esc(c.city)}, ${esc(c.state)}</dd></dl></div>
      <div class="d-sec"><h3>Weave and occasion tags</h3><div class="tags">${c.weaves.map((w) => `<span class="tag pri">${esc(w)}</span>`).join('')}${c.occasions.map((o) => `<span class="tag zari">${esc(o)}</span>`).join('')}${!c.weaves.length ? '<span class="small muted">Added automatically from her orders.</span>' : ''}</div></div>
      ${'' /* <div class="d-sec"><h3>Blouse measurement profiles</h3>${c.profiles.length ? `<div class="scroll" style="border:1px solid var(--line);border-radius:var(--r-md)"><table class="t"><thead><tr><th><span>Inches</span></th>${c.profiles.map((p) => `<th class="r"><span>${esc(p.who)}</span></th>`).join('')}</tr></thead><tbody>${M_FIELDS.map(([k, l]) => `<tr><td>${l}</td>${c.profiles.map((p) => `<td class="r">${p[k]}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p class="sub">Saved by her in her account. Used for one-tap stitching at checkout.</p>` : '<p class="small muted" style="margin:0">She hasn’t saved any measurements yet.</p>'}</div> */}
      <div class="d-sec"><h3>Notes <button type="button" class="link small" data-act="addNote" data-id="${c.id}">Add note</button></h3>${c.notes.length ? `<ul class="list">${c.notes.map((n) => `<li><span class="grow">${esc(n.text)}<span class="sub">${esc(fmtD(n.at))}</span></span></li>`).join('')}</ul>` : '<p class="small muted" style="margin:0">No notes yet. For example: “prefers lighter zari”.</p>'}</div>
      <div class="d-sec"><h3>Payments</h3><dl class="kv"><dt>Paid online</dt><dd>${c.payments.paid}</dd><dt>Cash on delivery</dt><dd>${c.payments.cod}</dd><dt>Refunded</dt><dd>${c.payments.refunded}</dd><dt>Pending</dt><dd>${c.payments.pending}</dd></dl></div>
      <div class="d-sec"><h3>History</h3>${os.length ? `<ul class="list">${os.map((o) => `<li><span class="grow"><button type="button" class="link" data-open="order:${o.id}">${o.id}</button><span class="sub">${esc(fmtD(o.placed))}, ${esc(o.items.map((it) => PROD[it.pid]?.weave || PROD[it.pid]?.name || 'Product removed').join(', '))}</span></span>${pill(o.status, ORDER_TONE[o.status])}<span class="strong">${inr(o.total)}</span></li>`).join('')}${cr.map((r) => `<li><span class="grow">Return ${esc(r.id)}<span class="sub">${esc(r.reason)}</span></span>${pill(r.status, RET_TONE[r.status])}</li>`).join('')}</ul>` : '<p class="small muted" style="margin:0">No orders yet.</p>'}</div>
      ${(() => {
        // CUS-03: wishlists in prod data hold IDs of products that were later deleted.
        // Silently skip missing products so the drawer never crashes on one bad ref.
        const live = (c.wishlist || []).map((pid) => ({ pid, p: PROD[pid] })).filter(({ p }) => p);
        const removed = (c.wishlist || []).length - live.length;
        if (!live.length && !removed) return '';
        const removedNote = removed ? `<p class="small muted">${plural(removed, 'saved item')} no longer in the catalogue.</p>` : '';
        return `<div class="d-sec"><h3>Saved items</h3>${removedNote}<ul class="list">${live.map(({ p }) => `<li>${sw(p, 'sm')}<span class="grow">${esc(p.name)}<span class="sub">${inr(p.price)}${stockOf(p) ? '' : ', sold out'}</span></span></li>`).join('')}</ul></div>`;
      })()}
    </div>`);
}

/* ---------- ARTICLE ---------- */
export function articleDrawer(id) {
  // Categories mirror the storefront's BLOG_CATEGORIES in frontend/lib/blog.ts
  // — change both together so the storefront's "Browse by category" filter
  // keeps matching what the admin writes.
  const JOURNAL_TYPES = ['The House Edit', 'Bridal Diary', 'Weave Stories', 'Draping Guide', 'Care & Keeping'];
  const j = journal.find((x) => x.id === id) || { id: 'new', title: '', type: JOURNAL_TYPES[0], status: 'Draft', slug: '', seoTitle: '', seoDesc: '', body: '', cover: '', date: iso(addDays(TODAY, 7)) };
  openDrawer(`<div class="d-head"><div class="grow"><h2 class="d-title" id="dTitle">${esc(j.title || 'New article')}</h2><div style="margin-top:6px">${pill(j.status, j.status === 'Published' ? 'ok' : j.status === 'Scheduled' ? 'info' : 'warn', true)}</div></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body"><div class="form-grid">
      <div class="field span2"><label for="aj-title">Title</label><input class="ctl" id="aj-title" value="${esc(j.title)}" required></div>
      <div class="field"><label for="aj-type">Type</label><select class="ctl" id="aj-type">${JOURNAL_TYPES.map((t) => `<option${t === j.type ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
      <div class="field"><span class="lbl">Cover image</span><span style="display:flex;gap:10px;align-items:center">${j.cover ? `<img src="${j.cover}" alt="" style="width:64px;height:40px;object-fit:cover;border-radius:4px">` : ''}<label class="btn btn-sec btn-sm" for="aj-cover">${j.cover ? 'Replace' : 'Upload'}</label><input type="file" id="aj-cover" accept="image/*" hidden data-article="${j.id}"></span></div>
      <div class="field span2"><label for="aj-body">Article</label><textarea class="ctl" id="aj-body" style="min-height:220px" placeholder="Write the article.">${esc(j.body || '')}</textarea></div>
    </div>
    <div class="d-sec" style="margin-top:22px"><h3>Search engines</h3><div class="form-grid">
      <div class="field span2"><label for="aj-slug">Page address</label><input class="ctl" id="aj-slug" value="${esc(j.slug)}" placeholder="Filled from the title"><span class="hint">houseofgnanrudh.com/journal/…</span></div>
      <div class="field span2"><label for="aj-seot">Search title</label><input class="ctl" id="aj-seot" value="${esc(j.seoTitle)}"><span class="hint" id="aj-seot-n">${j.seoTitle.length} of about 60 characters</span></div>
      <div class="field span2"><label for="aj-seod">Search description</label><textarea class="ctl" id="aj-seod" placeholder="One or two sentences shown under the title in Google">${esc(j.seoDesc)}</textarea><span class="hint" id="aj-seod-n">${j.seoDesc.length} of about 155 characters</span></div>
      <div class="field"><label for="aj-date">Publish date, for scheduling</label><input class="ctl" type="date" id="aj-date" value="${esc(j.date)}"></div></div></div>
      <p class="note n-bad" id="aj-error" role="alert" hidden></p></div>
    <div class="d-foot"><button type="button" class="btn btn-sec" data-act="saveArticle" data-id="${j.id}" data-mode="Draft">Save draft</button><button type="button" class="btn btn-sec" data-act="saveArticle" data-id="${j.id}" data-mode="Scheduled">Schedule</button><button type="button" class="btn btn-pri" data-act="saveArticle" data-id="${j.id}" data-mode="Published">Publish</button></div>`);
}
articleDrawer.cover = '';

/* ---------- PAGE (CMS) ---------- */
export function pageDrawer(i) {
  const p = PAGES_CMS[i];
  const bodyLen = (p.body || '').trim().length;
  const stub = bodyLen < 800;
  const stubWarn = stub ? `<p class="note n-warn" style="margin-top:0">This page is currently ${bodyLen} characters. Aim for at least 800 characters so it reads as a real policy to customers and search engines.</p>` : '';
  const isReturns = /return/i.test(p.name);
  const tokenHelp = isReturns
    ? '<p class="small muted" style="margin:4px 0 0">You can use <code>{{returnWindow}}</code>, <code>{{returnConditions}}</code> and <code>{{reverseShippingRule}}</code> — they render using the latest Settings so you never have to edit this page when the policy changes.</p>'
    : '<p class="small muted" style="margin:4px 0 0">Markdown is supported: <b># Heading</b>, <b>**bold**</b>, <b>- list</b>, <b>[link](url)</b>. The storefront renders it as HTML.</p>';
  openDrawer(`<div class="d-head"><div class="grow"><h2 class="d-title" id="dTitle">${esc(p.name)}</h2><p class="small muted" style="margin:4px 0 0">Last updated ${esc(fmtD(p.updated))}</p></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body">${stubWarn}<div class="field"><label for="pg-body">Page text</label><textarea class="ctl" id="pg-body" style="min-height:420px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px">${esc(p.body)}</textarea><span class="hint">${esc(p.desc)}</span>${tokenHelp}</div></div>
    <div class="d-foot"><button type="button" class="btn btn-pri" data-act="savePage" data-i="${i}">Save page</button></div>`);
}

/* ---------- FEATURED PICKER ---------- */
export function featuredDrawer() {
  const picked = new Set(featured);
  const list = (q, cat) => products.filter((p) => p.status === 'Active' && (!cat || p.cat === cat) && (!q || p.name.toLowerCase().includes(q.toLowerCase()))).slice(0, 60);
  const rows = (q = '', cat = '') => list(q, cat).map((p) => `<li><input type="checkbox" data-feat="${p.id}" ${picked.has(p.id) ? 'checked' : ''} aria-label="Feature ${esc(p.name)}">${sw(p, 'sm')}<span class="grow">${esc(p.name)}<span class="sub">${esc(CAT[p.cat]?.name || 'Uncategorised')}, ${inr(p.price)}</span></span></li>`).join('') || '<li class="muted">No products match.</li>';
  openDrawer(`<div class="d-head"><div class="grow"><h2 class="d-title" id="dTitle">Featured weaves</h2><p class="small muted" style="margin:4px 0 0" id="feat-count">${picked.size} selected</p></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body"><div style="display:flex;gap:8px;margin-bottom:12px"><div class="search" style="flex:1">${icon('search')}<input class="ctl" id="feat-q" placeholder="Search live products" aria-label="Search live products"></div><select class="ctl" id="feat-cat" style="width:200px" aria-label="Category"><option value="">All categories</option>${categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
      <ul class="list" id="feat-list">${rows()}</ul></div>
    <div class="d-foot"><button type="button" class="btn btn-pri" data-act="saveFeatured">Save featured</button></div>`);
  const refresh = () => { document.getElementById('feat-list').innerHTML = rows(document.getElementById('feat-q').value, document.getElementById('feat-cat').value); };
  document.getElementById('feat-q').oninput = refresh; document.getElementById('feat-cat').onchange = refresh;
  document.getElementById('feat-list').onchange = (e) => { const id = e.target.dataset.feat; if (!id) return; e.target.checked ? picked.add(id) : picked.delete(id); document.getElementById('feat-count').textContent = `${picked.size} selected`; };
  featuredDrawer.picked = picked;
}

/* ---------- INSIGHT ---------- */
import { hbars } from './renderers.js';
import {
  INS, AB, VERDICT, STAGES, STAGE_TONE, REC_TONE, abCarts, insList, secs, pc, ago, sumBy,
} from './insights.js';
export function insightDrawer(id) {
  const p = PROD[id]; const x = INS[id];
  const head = (t, sub) => `<div class="d-head">${p ? sw(p, 'lg') : ''}<div class="grow"><h2 class="d-title" id="dTitle">${esc(t)}</h2>${sub}</div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>`;
  if (!p) return;
  if (!x) return openDrawer(`${head(p.name, '')}<div class="d-body"><p class="empty"><strong>No data yet</strong>Insights start once the product is live and has visitors.</p></div>`);
  const [tone, advice] = VERDICT[x.verdict];
  const same = insList.filter((y) => PROD[y.id]?.cat === p.cat); const catTime = same.length ? sumBy(same, 'avgTime') / same.length : x.avgTime;
  const myCarts = abCarts.filter((a) => a.pids.includes(id)); const reach = myCarts.filter((a) => a.contactable && a.status === 'Not contacted');
  const funnelRows = (steps) => steps.map(([s, n], i) => `<div class="hbar"><span>${esc(s)}${i ? `<span class="sub">${(steps[i - 1][1] ? (n / steps[i - 1][1] * 100).toFixed(0) : 0)}% of the step before</span>` : ''}</span><div class="bar"><span style="width:${steps[0][1] ? (n / steps[0][1] * 100) : 0}%"></span></div><span class="strong">${nf.format(n)}</span></div>`).join('');
  openDrawer(`${head(p.name, `<div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">${pill(x.verdict, tone)}<span class="small muted">${esc(CAT[p.cat]?.name || 'Uncategorised')}, ${inr(p.price)}, last 30 days</span></div>`)}
    <div class="d-body">
      <div class="note n-info">${esc(advice)}</div>
      <div class="d-sec" style="margin-top:18px"><h3>From view to payment</h3>${funnelRows([['Viewed', x.views], ['Added to cart', x.carts], ['Started checkout', x.checkouts], ['Paid', x.units]])}
        <p class="sub">${nf.format(x.removed)} removed it from the cart. ${nf.format(x.wish)} saved it to a wishlist. ${pc(x.returnRate, 0)} of buyers returned it.</p></div>
      <div class="grid g2 d-grid">
        <div class="d-sec"><h3>Price acceptance</h3><dl class="sum"><dt>Against the aisle’s middle price</dt><dd class="strong ${x.priceIdx > 1.25 ? 't-bad' : ''}">${x.priceIdx >= 1 ? '+' : ''}${Math.round((x.priceIdx - 1) * 100)}%</dd><dt>Left soon after the price</dt><dd>${pc(x.priceBounce, 0)}</dd><dt>Sales that used a coupon</dt><dd>${pc(x.couponShare, 0)}</dd><dt>Strike price shown</dt><dd>${p.compareAt ? inr(p.compareAt) : 'No'}</dd></dl></div>
        <div class="d-sec"><h3>On the page</h3><dl class="sum"><dt>Time on page</dt><dd class="strong">${secs(x.avgTime)}</dd><dt>Aisle average</dt><dd>${secs(catTime)}</dd><dt>Read weave and zari</dt><dd>${pc(x.details, 0)}</dd><dt>Reached reviews</dt><dd>${pc(x.reviewsReached, 0)}</dd><dt>Swiped photos</dt><dd>${pc(x.swipes, 0)}</dd><dt>Zoomed</dt><dd>${pc(x.zoom, 0)}</dd><dt>Played the video</dt><dd>${p.video ? pc(x.videoPlays, 0) : '<span class="t-warn">No video</span>'}</dd></dl></div>
      </div>
      <div class="d-sec"><h3>By colour</h3><ul class="list">${x.colours.map(({ v, share }) => `<li>${swv(v, p, '')}<span class="grow">${esc(v.colour)}${v.size ? `, size ${v.size}` : ''}<span class="sub">${nf.format(Math.round(x.views * share))} views, ${nf.format(Math.round(x.carts * share))} carts</span></span>${v.stock ? `<span class="small muted">${v.stock} in stock</span>` : pill('Sold out', 'bad')}</li>`).join('')}</ul></div>
      <div class="d-sec"><h3>Where viewers came from</h3>${hbars(x.sources, { fmt: (v) => `${v}%`, tone: 'zari' })}</div>
      <div class="d-sec"><h3>Carts you can act on</h3><p class="small muted" style="margin:0">${plural(myCarts.length, 'cart')} with contact details hold this product; ${reach.length} not yet reminded.</p></div>
    </div>
    <div class="d-foot"><button type="button" class="btn btn-ghost" data-open="product:${p.id}" style="margin-right:auto">Edit product</button>${reach.length ? `<button type="button" class="btn btn-pri" data-act="cartRemindProduct" data-id="${p.id}">Remind ${plural(reach.length, 'shopper')}</button>` : ''}</div>`);
}

/* ---------- CART ---------- */
export function cartDrawer(id) {
  const a = AB[id]; if (!a) return;
  const c = a.cid ? CUST[a.cid] : null; const si = STAGES.indexOf(a.stage);
  const steps = [['Viewed the product', 0.5], ['Added to cart', 0.35], ...(si >= 1 ? [['Entered the delivery address', 0.2]] : []), ...(si >= 2 ? [['Reached payment options', 0.1]] : []), ...(si === 3 ? [[`Payment failed: ${a.reason}`, 0.05]] : []), ['Left the site', 0]];
  openDrawer(`<div class="d-head"><div class="grow"><h2 class="d-title" id="dTitle">Cart ${a.id}</h2><div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">${pill(a.stage, STAGE_TONE[a.stage])}${pill(a.status, REC_TONE[a.status], true)}<span class="small muted">Left ${ago(a.hrs)}, on ${esc(a.device.toLowerCase())}</span></div></div><button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body">
      <div class="d-sec"><h3>Shopper ${c ? `<button type="button" class="link small" data-open="customer:${c.id}">View in CRM</button>` : ''}</h3>${c ? who(c.name, `${c.city}, ${c.orderCount} orders`) : `<b>Guest</b><span class="sub">${esc(a.phone || 'No contact details')}</span>`}
        <p class="sub" style="margin-top:8px">${a.optIn ? 'Agreed to WhatsApp messages.' : 'Did not agree to messages. Do not contact.'}</p></div>
      <div class="d-sec"><h3>In the cart <span class="strong">${inr(a.value)}</span></h3><ul class="list">${a.pids.map((pid) => `<li class="click" data-open="insight:${pid}" style="cursor:pointer">${sw(PROD[pid], 'sm')}<span class="grow">${esc(PROD[pid].name)}<span class="sub">${inr(PROD[pid].price)}</span></span></li>`).join('')}</ul></div>
      <div class="d-sec"><h3>What happened</h3><ol class="timeline">${steps.map(([s, back], i) => `<li class="${i === steps.length - 1 || s.startsWith('Payment failed') ? 'bad' : 'done'}">${esc(s)}<span class="sub">${esc(dtF.format(new Date(Date.now() - (a.hrs + back) * 3600e3)))}</span></li>`).join('')}</ol>
        <p class="sub">Likely reason: ${esc(a.reason)}.</p></div>
    </div>
    <div class="d-foot">${a.contactable && !['Recovered', 'Expired'].includes(a.status) ? `<button type="button" class="btn btn-pri" data-act="cartRemind" data-id="${a.id}">${a.status === 'Reminder sent' ? 'Send a second reminder' : 'Send WhatsApp reminder'}</button>` : ''}</div>`);
}

/* ---------- PIECE ---------- */
export function pieceDrawer(code) {
  const needle = String(code || '').toUpperCase();
  const u = PIECE[needle] || PIECE[code] || pieces.find((x) => (x.code || x.id) === needle);
  if (!u) return;
  const p = PROD[u.pid];
  const r = varRef(u.vid);
  const v = r?.v;
  // Movements are deferred from boot (see data.js bootstrap). Kick off the
  // lazy load so the piece history fills in moments after the drawer opens
  // if the operator hasn't visited Stock movements yet. Re-render once
  // data lands. Idempotent — repeat opens don't duplicate the request.
  if (!moves.length) {
    ensureMovementsLoaded().then(() => pieceDrawer(code));
  }
  const hist = moves.filter((m) => m.code === (u.code || u.id));
  const cat = p && CAT[p.cat];
  const params = [
    ['Product', p?.name],
    ['Category', cat?.name],
    ['Weave', p?.weave],
    ['Fabric', p?.fabric],
    ['Zari', p?.zari],
    ['Border', p?.border],
    ['Colour', v?.colour],
    ['Size', v?.size],
    ['Length', p?.length],
    ['Width', p?.width],
    ['Blouse piece', cat?.saree ? (p?.blousePiece ? 'Included' : 'Not included') : null],
    ['Occasion', p?.occasion],
    ['SKU', v?.sku],
    ['HSN', p?.hsn],
    // MRP = the admin's Compare-at price (the printed maximum retail price,
    // what the law requires on the label). `price` is the actual selling
    // price we charge at the till. When there's no compareAt the product
    // has no discount — show the selling price as the MRP so the row isn't
    // blank. Same rule as the thermal piece-label.
    ['MRP', (p?.compareAt && Number(p.compareAt) > Number(p.price || 0)) ? inr(p.compareAt) : (p?.price != null ? inr(p.price) : null)],
    ['Selling price', (p?.compareAt && Number(p.compareAt) > Number(p.price || 0) && p.price != null) ? inr(p.price) : null],
    ['Extra discount', (() => { const ex = Number(p?.extraDiscount) || 0; if (!ex || p?.price == null) return null; return `${ex}% off → ${inr(Math.round(Number(p.price) * (1 - ex / 100)))}`; })()],
    ['Received', fmtD(u.received)],
  ].filter(([, x]) => x && x !== '—');

  openDrawer(`<div class="d-head">${v ? swv(v, p, 'lg') : sw(p, 'lg')}<div class="grow"><h2 class="d-title" id="dTitle">${esc(u.code || u.id)}</h2>
      <div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">${pill(u.status === 'Shipped' ? 'Sold, shipped' : u.status, PIECE_TONE[u.status], true)}${u.oid ? `<button type="button" class="link small" data-open="order:${esc(u.oid)}">Order ${esc(u.oid)}</button>` : ''}${u.printed ? '' : pill('Label not printed', 'warn')}</div></div>
      <button type="button" class="btn btn-ghost btn-icon" data-act="closeDrawer" aria-label="Close">${icon('x', 18)}</button></div>
    <div class="d-body">
      <div class="bc-big">
  <div style="width:100%;max-width:300px;margin:0 auto;">
    ${code128(u.code || u.id, 45)}
    <div class="pl-code" style="text-align:center;">
      ${esc(u.code || u.id)}
    </div>
  </div>
</div>
      <div class="d-sec" style="margin-top:18px"><h3>What the label says</h3><dl class="kv">${params.map(([k, x]) => `<dt>${esc(k)}</dt><dd>${esc(x)}</dd>`).join('')}</dl></div>
      <div class="d-sec"><h3>History</h3>${hist.length ? `<ol class="timeline">${hist.slice().reverse().map((m) => `<li class="${m.to === 'Written off' ? 'bad' : 'done'}">${esc(m.to === 'Shipped' ? 'Sold and shipped' : m.to)}: ${esc(m.note || '')}<span class="sub">${esc(dtF.format(new Date(m.at)))}, ${esc(m.by)}</span></li>`).join('')}</ol>` : `<p class="small muted" style="margin:0">In stock since ${esc(fmtD(u.received))}.</p>`}</div>
    </div>
    <div class="d-foot"><button type="button" class="btn btn-ghost" data-act="printPiece" data-id="${esc(u.code || u.id)}" style="margin-right:auto">${icon('barcode')}Print label</button>${u.status === 'Returned' ? `<button type="button" class="btn btn-pri" data-act="pieceRestock" data-id="${esc(u.code || u.id)}">Inspected, back to stock</button>` : ''}${['In stock', 'Returned'].includes(u.status) ? `<button type="button" class="btn btn-bad" data-act="pieceWriteOff" data-id="${esc(u.code || u.id)}">Write off</button>` : ''}</div>`);
}

/* ---------- Entity router ---------- */
export function openEntity(ref) {
  const [kind, id] = ref.split(':');
  ({ order: orderDrawer, product: productDrawer, customer: customerDrawer, return: returnDrawer, article: articleDrawer, insight: insightDrawer, cart: cartDrawer, piece: pieceDrawer })[kind]?.(id);
}
