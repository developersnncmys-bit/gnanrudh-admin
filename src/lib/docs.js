// Printable document templates (tax invoice, credit note, shipping label, job card, piece labels).
import { esc, inr, fmtD, iso, TODAY, code128 } from './utils.js';
import { CUST, PROD, STORE_STATE, SETTINGS, varRef } from './data.js';
import { variantOf } from './renderers.js';
import { computeGstRate } from './gst.js';

export const S_ADDR = () => `<b>${esc(SETTINGS.store.name)}</b><br>${esc(SETTINGS.store.address).replace(/\n/g, '<br>')}<br>GSTIN ${esc(SETTINGS.gst.gstin)}`;

// Legacy shipping-label barcode wrapper, now backed by Code 128.
export function barcode(text) { return code128(text, 54); }

/* Piece label (both thermal and A4 use the same markup; CSS switches layout). */
export function labelHTML(u) {
  const ref = varRef(u.vid);
  if (!ref) return '';

  const { p } = ref;
  const S = SETTINGS.store;
  const code = u.code || u.id;
  // Two-price label when the product has a strike-through MRP: the
  // backend's compareAtValidator enforces compareAt > price, so when
  // compareAt is set it is always the Maximum Retail Price and `price`
  // is what we actually charge at the till. When compareAt is blank the
  // product has no discount — fall back to a single-line MRP showing
  // the selling price so legacy labels keep rendering unchanged.
  const mrp = Number(p.compareAt) || 0;
  const sell = Number(p.price) || 0;
  const hasStrike = mrp > sell;
  const priceBlock = hasStrike
    ? `<div class="mini-mrp mini-pricepair">
         <div class="mini-strike">MRP ${inr(mrp)}</div>
         <div class="mini-sell">${inr(sell)}</div>
       </div>`
    : `<div class="mini-mrp">MRP ${inr(sell)}</div>`;

  return `
    <div class="plabel mini-label">
      <div class="mini-brand">
        ${esc(S.name || 'House of GnanRudh')}
      </div>

      <div class="mini-row">
        <div class="mini-name">${esc(p.name || '')}</div>
        ${priceBlock}
      </div>

      <div class="mini-bc">${code128(code, 22)}</div>

      <div class="mini-code">${esc(code)}</div>
    </div>
  `;
}

/* Amount-in-words for INR (Indian numbering: lakh, crore). */
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ''}`);
const three = (n) => { const h = Math.floor(n / 100); const r = n % 100; return `${h ? `${ONES[h]} Hundred${r ? ' ' : ''}` : ''}${r ? two(r) : ''}`; };
function amountInWords(amount) {
  const rupees = Math.floor(amount);
  const paise = Math.round((amount - rupees) * 100);
  if (rupees === 0 && paise === 0) return 'Indian Rupees Zero Only';
  const cr = Math.floor(rupees / 1e7);
  const lk = Math.floor((rupees % 1e7) / 1e5);
  const th = Math.floor((rupees % 1e5) / 1e3);
  const hu = rupees % 1e3;
  const parts = [];
  if (cr) parts.push(`${two(cr)} Crore`);
  if (lk) parts.push(`${two(lk)} Lakh`);
  if (th) parts.push(`${two(th)} Thousand`);
  if (hu) parts.push(three(hu));
  let out = `Indian Rupees ${parts.join(' ').trim() || 'Zero'}`;
  if (paise) out += ` and ${two(paise)} Paise`;
  return `${out} Only`;
}

/* GSTIN → first 2 digits are the state code. */
const stateCode = (gstin) => (gstin && gstin.length >= 2 ? gstin.slice(0, 2) : '');

// Sub-rupee-precise money formatter for the invoice. `inr` from utils
// rounds via Math.round, so a ₹1 × 2 % line with ₹0.02 tax prints as
// "₹0" on every tax/taxable/total cell and the invoice looks like GST
// wasn't applied at all. When the amount carries paise we render it
// with 2 dp; whole-rupee amounts keep the clean INR comma formatting.
function inrInv(v) {
  const n = Number(v) || 0;
  const hasPaise = Math.abs(n - Math.round(n)) > 0.005;
  return hasPaise ? `₹${n.toFixed(2)}` : inr(Math.round(n));
}

export function docInvoice(o, credit = false) {
  // Null-safe lookups. Storefront orders often reference a customer the
  // admin's local CUST cache hasn't picked up yet (bootstrap ran before
  // the signup); old orders can also point at deleted products or
  // removed variants. A bare `c.state` or `p.hsn` on either threw and
  // the invoice action, having no try/catch, failed silently — which is
  // what made the Tax invoice button look dead.
  const c = CUST[o.cid] || { name: 'Guest', state: '', city: '', phone: '', email: '' };
  // In-store sales (Manual entry, Phone, WhatsApp, Walk-in, Instagram) are
  // transacted at our counter in STORE_STATE, so they are always
  // intra-state regardless of where the customer later travels to.
  const inStore = String(o.source || '') !== 'Storefront';
  const intra = inStore || c.state === STORE_STATE;
  const placeOfSupply = inStore ? STORE_STATE : (c.state || STORE_STATE);
  const scale = o.sub ? o.total / o.sub : 1;
  const no = credit ? o.creditNote : o.invoice;
  const title = credit ? 'Credit note' : 'Tax invoice';
  const issuedOn = credit ? iso(TODAY) : o.placed;
  const paid = o.payment && o.payment.status === 'Paid';
  const S = SETTINGS;

  const items = (o.items || []).map((it) => {
    const p = PROD[it.pid] || { name: 'Product removed', hsn: '', gst: 0, weave: '' };
    const v = variantOf(it) || { colour: 'variant removed', sku: it.vid || '', size: null };
    const gross = it.price * it.qty * scale;
    // TAX-02: compute rate from HSN + per-unit price. Fall back to the product's
    // stored gst when HSN isn't recognised; the admin product form warns if the
    // stored override disagrees with the computed value.
    const computed = computeGstRate(p.hsn, it.price * scale);
    const rate = computed != null ? computed : (p.gst || 0);
    const taxable = gross / (1 + rate / 100);
    const tax = gross - taxable;
    return { p, v, qty: it.qty, unit: it.price * scale, taxable, tax, rate, gross };
  });

  const totTaxable = items.reduce((a, x) => a + x.taxable, 0);
  const totTax = items.reduce((a, x) => a + x.tax, 0);
  const shippingAmt = o.shipping || 0;
  // Keep paise precision on the roundOff detector. The previous version
  // rounded each component to whole rupees before subtracting, which
  // destroyed sub-rupee GST (₹1 × 2 % = ₹0.02) and made the three
  // tax/taxable/shipping lines look like they didn't add up to the grand
  // total even though they did. Round-off row only appears when the
  // remainder exceeds half a paisa, i.e. an actual inconsistency.
  const roundOff = Math.round((o.total - totTaxable - totTax - shippingAmt) * 100) / 100;
  const showRoundOff = Math.abs(roundOff) >= 0.01;

  const headerCells = [
    '<th scope="col">#</th>',
    '<th scope="col" class="l">Item</th>',
    '<th scope="col">HSN</th>',
    '<th scope="col">Qty</th>',
    '<th scope="col">Unit price<span class="inv-sub">incl. GST</span></th>',
    '<th scope="col">Taxable value</th>',
    intra
      ? '<th scope="col">CGST + SGST</th>'
      : '<th scope="col">IGST</th>',
    '<th scope="col">Amount</th>',
  ].join('');

  const rows = items.map((x, i) => `
    <tr>
      <td>${i + 1}</td>
      <td class="l">
        <div class="inv-item-name">${esc(x.p.name)}</div>
        <div class="inv-item-sub">
          <span class="inv-chip">${esc(x.v.colour)}</span>
          ${x.v.size ? `<span class="inv-chip">${esc(x.v.size)}</span>` : ''}
          <span class="inv-chip">${esc(x.p.weave)}</span>
        </div>
      </td>
      <td>${esc(x.p.hsn || '—')}</td>
      <td>${x.qty}</td>
      <td>${inrInv(x.unit)}</td>
      <td>${inrInv(x.taxable)}</td>
      <td>${inrInv(x.tax)}<span class="inv-sub">${x.rate}%</span></td>
      <td class="inv-amt">${inrInv(x.gross)}</td>
    </tr>`).join('');

  const careForWeave = items[0] && /silk|patola|kanjivaram|chanderi|paithani/i.test(items[0].p.weave)
    ? 'Dry clean only. Store folded in a muslin cloth, away from direct sunlight.'
    : 'Gentle hand wash in cold water. Dry in shade. Iron on low heat.';

  return `
  <div class="inv-sheet" aria-label="${esc(title)} ${esc(no || '')}">
    <header class="inv-mast">
      <img class="inv-logo" src="/images/gnanrudh-light-logo.jpeg" alt="${esc(S.store.name)} logo" width="128" height="128">

      <div>
        <div class="inv-brand-name">${esc(S.store.name)}</div>
        <div class="inv-brand-tag">Sarees &amp; clothing</div>
        <div class="inv-brand-line">Timeless elegance for every occasion</div>
        <div class="inv-seller">
          ${esc(S.store.address || `Bengaluru, ${STORE_STATE}`).replace(/\n/g, '<br>')}
          ${S.store.phone ? `<br><span>Phone</span> <strong>${esc(S.store.phone)}</strong>` : ''}
          ${S.store.email ? `<br><span>Email</span> <strong>${esc(S.store.email)}</strong>` : ''}
          <br><span>GSTIN</span> <strong>${esc(S.gst.gstin || '—')}</strong>
          <span>&nbsp;State code</span> <strong>${esc(stateCode(S.gst.gstin))}</strong>
        </div>
      </div>
      <div class="inv-doc">
        <h2>${esc(title)}</h2>
        <div class="inv-no">${esc(no || '—')}</div>
        <div class="inv-copy">${credit ? `Against invoice ${esc(o.invoice || '')}` : 'Original for recipient'}</div>
        ${paid && !credit ? '<span class="inv-pill">Paid</span>' : ''}
        ${credit ? '<span class="inv-pill inv-pill-note">Refunded</span>' : ''}
      </div>
    </header>

    <div class="inv-zari" aria-hidden="true"></div>

    <div class="inv-body">
      <section class="inv-meta">
        <div><span class="inv-label">${credit ? 'Credit note date' : 'Invoice date'}</span><strong>${esc(fmtD(issuedOn))}</strong></div>
        <div><span class="inv-label">Order number</span><strong>${esc(o.id)}</strong></div>
        <div><span class="inv-label">Order date</span><strong>${esc(fmtD(o.placed))}</strong></div>
        <div><span class="inv-label">Place of supply</span><strong>${esc(placeOfSupply)}</strong></div>
      </section>

      ${(() => {
        // GST-06: compose the shipping address from the richest source
        // available. Orders placed after the ShipSchema expansion carry
        // the full snapshot on `o.ship` itself; older storefront orders
        // only have `o.ship.pin` → look up the matching entry from the
        // customer's address book by pincode; if that still turns up
        // nothing, fall back to the legacy top-level customer fields.
        const addrFromBook = (Array.isArray(c.addressBook) ? c.addressBook : [])
          .find((a) => String(a.pin || '') === String(o.ship?.pin || '')) || null;
        const src = {
          name:    o.ship?.name    || addrFromBook?.name    || o.billingName || c.name || '',
          phone:   o.ship?.phone   || addrFromBook?.phone   || c.phone       || '',
          line1:   o.ship?.line1   || addrFromBook?.line1   || '',
          line2:   o.ship?.line2   || addrFromBook?.line2   || '',
          city:    o.ship?.city    || addrFromBook?.city    || c.city        || '',
          state:   o.ship?.state   || addrFromBook?.state   || c.state       || '',
          country: o.ship?.country || addrFromBook?.country || 'India',
          pin:     o.ship?.pin     || addrFromBook?.pin     || '',
        };
        // Render the address block as the lines the customer actually
        // typed, blank lines dropped so a missing line2 doesn't leave a
        // gap. Final line is "City, State PIN" with each segment only
        // joined when non-empty so partial data doesn't render as ", ,".
        const cityStatePin = [[src.city, src.state].filter(Boolean).join(', '), src.pin].filter(Boolean).join(' ');
        const addrLines = [src.line1, src.line2, cityStatePin].filter((l) => String(l || '').trim());
        const addrHtml = addrLines.length
          ? addrLines.map((l) => `<p>${esc(l)}</p>`).join('')
          : '<p class="faint">Address on file is empty — update the customer record.</p>';
        return `<section class="inv-parties">
        <div class="inv-card">
          <h3>Billed to</h3>
          <p class="inv-name">${esc(o.billingName || src.name || c.name)}</p>
          ${o.billingAddress
            ? `<p>${esc(o.billingAddress).replace(/\n/g, '<br>')}</p>`
            : addrHtml}
          ${src.phone ? `<p>${esc(src.phone)}</p>` : ''}
          ${o.billingGstin
            ? `<p style="margin-top:6px"><span class="inv-label">GSTIN</span> <strong>${esc(o.billingGstin)}</strong></p>`
            : ''}
        </div>
        <div class="inv-card">
          <h3>${inStore ? 'Collected at' : 'Shipped to'}</h3>
          ${inStore
            ? `<p class="inv-name">${esc(S.store.name)}</p><p>${esc(S.store.address || `Bengaluru, ${STORE_STATE}`).replace(/\n/g, '<br>')}</p>`
            : `<p class="inv-name">${esc(src.name || c.name)}</p>${addrHtml}${src.phone ? `<p>${esc(src.phone)}</p>` : ''}`}
        </div>`;
      })()}
        <div class="inv-card inv-supply">
          <h3>Supply details</h3>
          <dl>
            <dt>Supply type</dt><dd>${intra ? 'Intra-state (CGST + SGST)' : 'Inter-state (IGST)'}</dd>
            <dt>Reverse charge</dt><dd>No</dd>
            <dt>Customer type</dt><dd>${o.billingGstin ? 'Registered (B2B)' : (inStore ? 'Walk-in (B2C)' : 'Unregistered')}</dd>
          </dl>
        </div>
      </section>

      <div class="inv-table-wrap">
        <table class="inv-t">
          <thead><tr>${headerCells}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>

      <section class="inv-summary">
        <div>
          <div class="inv-words">
            <span class="inv-label">Amount in words</span>
            <p>${esc(amountInWords(o.total))}</p>
          </div>
          <dl class="inv-pay">
            <dt>Payment mode</dt><dd>${esc(o.payment?.method || '—')}</dd>
            ${o.payment?.rzp ? `<dt>Transaction ID</dt><dd>${esc(o.payment.rzp)}</dd>` : ''}
            <dt>${credit ? 'Refunded on' : 'Paid on'}</dt><dd>${esc(fmtD(issuedOn))}</dd>
          </dl>
        </div>
        <div class="inv-totals">
          <div class="inv-row"><span>Taxable value</span><span>${inrInv(totTaxable)}</span></div>
          <div class="inv-row"><span>${intra ? 'CGST + SGST' : 'IGST'}</span><span>${inrInv(totTax)}</span></div>
          <div class="inv-row"><span>Shipping</span><span>${inrInv(shippingAmt)}</span></div>
          ${o.discount ? `<div class="inv-row"><span>Discount${o.coupon ? ` · ${esc(o.coupon)}` : ''}</span><span>− ${inrInv(o.discount)}</span></div>` : ''}
          ${showRoundOff ? `<div class="inv-row"><span>Round off</span><span>${roundOff > 0 ? '+' : '−'} ${inrInv(Math.abs(roundOff))}</span></div>` : ''}
          <div class="inv-grand">
            <span class="inv-t-label">${credit ? 'Credit total' : 'Total amount'}<small>Inclusive of all taxes</small></span>
            <strong>${inrInv(o.total)}</strong>
          </div>
        </div>
      </section>
    </div>

    <section class="inv-thanks">
      <div class="inv-orn" aria-hidden="true">◆ ◆ ◆</div>
      <h3>Thank you, ${esc(c.name.split(' ')[0])}</h3>
      <p>Thank you for choosing ${esc(S.store.name)}. Each piece was checked by hand before it left us, and we hope it becomes part of many celebrations to come.</p>
      <p class="inv-sign">With warmth, ${esc(S.store.name)}</p>
    </section>

    <footer>
      <div class="inv-foot">
        <div>
          <h4>Care for your saree</h4>
          <ul>
            <li>${esc(careForWeave)}</li>
            <li>Refold every few months to protect the weave along the creases.</li>
            <li>For help with this order, quote order number ${esc(o.id)}.</li>
          </ul>
        </div>
        <div class="inv-signatory">
          <div class="inv-for">For ${esc(S.store.name)}</div>
          <div class="inv-line"></div>
          <strong>Authorised signatory</strong>
        </div>
      </div>
      <div class="inv-contact">
        <span>Email <strong>${esc(S.store.email || 'care@houseofgnanrudh.com')}</strong></span>
        <span>Phone <strong>${esc(S.store.phone || '+91 00000 00000')}</strong></span>
        <span>Web <strong>${esc(S.store.site || 'houseofgnanrudh.com')}</strong></span>
      </div>
    </footer>

    <div class="inv-zari" aria-hidden="true"></div>
  </div>`;
}

/* Packing slip — printed at the packing bench. Includes a Code 128 of the order id
   so the packer can scan it instead of typing. */
export function docPackSlip(o) {
  const c = CUST[o.cid];
  const rows = o.items.map((it) => {
    const p = PROD[it.pid] || { name: 'Product removed' };
    const v = variantOf(it) || { colour: 'variant removed', sku: it.vid || '', size: null };
    return `<tr>
      <td>☐</td>
      <td>${esc(p.name)}${it.stitch ? `<br><span class="doc-lbl" style="display:inline">With stitched blouse for ${esc(it.stitch.profile)}</span>` : ''}</td>
      <td>${esc(v.colour)}${v.size ? `, ${v.size}` : ''}</td>
      <td>${it.piece ? esc(it.piece) : `Any ${esc(v.sku)}`}</td>
    </tr>`;
  }).join('');
  return `<div class="doc">
    <div class="doc-head"><div>${S_ADDR()}</div><div style="text-align:right"><div class="doc-title">Packing slip</div>Order ${esc(o.id)}<br>${esc(fmtD(o.placed))}</div></div>
    <div style="max-width:320px;margin:0 0 14px">${code128(o.id, 54)}<div class="pl-code">${esc(o.id)}</div></div>
    <div class="doc-grid">
      <div><span class="doc-lbl">Ship to</span><b>${esc(c.name)}</b><br>${esc(c.city)}, ${esc(c.state)} ${esc(o.ship.pin)}<br>${esc(c.phone)}</div>
      <div><span class="doc-lbl">Courier</span>${esc(o.ship.courier || '')}<br>AWB ${esc(o.ship.awb || '')}</div>
    </div>
    <table class="doc-t"><thead><tr><th style="width:28px"></th><th>Item</th><th>Colour</th><th>Piece to pick</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="doc-foot">Scan the barcode above at the packing bench, then scan each piece.</p>
  </div>`;
}

export function docLabel(o) {
  const c = CUST[o.cid]; const cod = o.payment.method === 'Cash on delivery';
  return `<div class="doc label"><div class="doc-head"><div><span class="doc-lbl">Courier</span><b style="font-size:18px">${esc(o.ship.courier)}</b></div><div style="text-align:right">${cod ? `<b style="font-size:18px">COD ${inr(o.total)}</b>` : '<b style="font-size:18px">PREPAID</b>'}<br>${esc(o.ship.slab)}</div></div>
    <div style="margin:10px 0">${barcode(o.ship.awb)}<div style="text-align:center;letter-spacing:2px">AWB ${o.ship.awb}</div></div>
    <div class="doc-grid"><div><span class="doc-lbl">Deliver to</span><b>${esc(c.name)}</b><br>${esc(c.city)}, ${esc(c.state)}<br><b>${esc(o.ship.pin)}</b><br>${esc(c.phone)}</div><div><span class="doc-lbl">Return to</span>${S_ADDR()}</div></div>
    <div class="doc-grid" style="margin-top:10px"><div><span class="doc-lbl">Order</span>${o.id}</div><div><span class="doc-lbl">Contents</span>${esc(o.items.map((it) => PROD[it.pid].weave).join(', '))}</div></div></div>`;
}

export function openDoc(title, html) {
  document.getElementById('docTitle').textContent = title;
  document.getElementById('docBody').innerHTML = html;
  document.getElementById('docDlg').showModal();
}
