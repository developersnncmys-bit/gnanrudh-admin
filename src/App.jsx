import { useEffect, useRef, useState, useCallback } from 'react';
import Sidebar from './components/Sidebar.jsx';
import TopBar from './components/TopBar.jsx';
import { PAGES } from './lib/pages.js';
import {
  openEntity, closeDrawer, productDrawer, articleDrawer, categoryDrawer,
  getDraftP, readProductForm,
} from './lib/drawers.js';
import { buildActions, openPalette, renderPalette, choosePalette, CHECK_ACTS, toast, ask, handleScan } from './lib/actions.js';
import { installGlobalScanner } from './lib/scanner.js';
import { LV } from './lib/renderers.js';
import { debounce, esc, iso, TODAY, validateRequiredIn } from './lib/utils.js';
import { SETTINGS, notifications, CAT, journal, PAGES_CMS, OCCASIONS_FULL, PRICE_RANGES, HERO_SLIDES, HOME_BANNERS, NAV, bootstrap, refresh, ensureSlicesForPage, isPageReady } from './lib/data.js';
import { api, auth, onAuthExpired } from './lib/api.js';
import { setCurrentUser, NAV_PERM, can } from './lib/permissions.js';
import LoginPage from './components/LoginPage.jsx';

// Parse the current URL into [page, entityRef]. Accepts both clean (/orders/GR123)
// and legacy hash (#/orders/GR123) forms so old bookmarks still work.
// Phase 4 URL aliases: kebab-case paths map to the admin's camelCase page keys.
const PAGE_ALIASES = { 'price-ranges': 'priceRanges', 'product-analytics': 'productAnalytics' };
function parseLocation() {
  const hash = String(window.location.hash || '').replace(/^#\/?/, '');
  const source = hash || String(window.location.pathname || '').replace(/^\/+/, '');
  const parts = source.split('/').filter(Boolean);
  if (parts[0] && PAGE_ALIASES[parts[0]]) parts[0] = PAGE_ALIASES[parts[0]];
  return parts;
}

function App() {
  const [route, setRoute] = useState(() => {
    const [h] = parseLocation();
    return h && PAGES[h] ? h : 'dashboard';
  });
  const [sideOpen, setSideOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(() => Boolean(auth.get()));
  const [bootState, setBootState] = useState({ status: 'loading', error: null });
  // Signed-in user profile (name, email, role). Fetched via /auth/me when
  // signedIn flips to true — powers the TopBar name + role chip and lets
  // downstream UI (team tab, future permission checks) read the current
  // identity without a second round-trip.
  const [me, setMe] = useState(null);
  const [, forceRender] = useState(0);
  const routeRef = useRef(route);
  routeRef.current = route;

  const contentRef = useRef(null);
  const popRef = useRef(null);

  const rerender = useCallback(() => forceRender((n) => n + 1), []);
  const renderPage = useCallback(() => forceRender((n) => n + 1), []);
  const renderNav = useCallback(() => forceRender((n) => n + 1), []);

  // Accepts "/orders", "orders", or "#/orders" — all are treated the same.
  const navigate = useCallback((to) => {
    const clean = String(to || '').replace(/^#?\/?/, '');
    const path = '/' + clean;
    try { if (window.location.pathname !== path) window.history.pushState(null, '', path); } catch { /* sandboxed */ }
    go(path);
  }, []);

  const go = useCallback((_to) => {
    const h = parseLocation();
    const next = h[0] && PAGES[h[0]] ? h[0] : 'dashboard';
    setRoute(next);
    setSideOpen(false);
    closeDrawer(true);
    try { window.scrollTo(0, 0); } catch { /* ignore */ }
    setTimeout(() => contentRef.current?.focus({ preventScroll: true }), 0);
    // ORD-02: support /orders/:id, /customers/:id, /products/:id deep links.
    // Map the route to the entity kind openEntity expects (`order:<id>` etc).
    const KIND_FROM_ROUTE = { orders: 'order', customers: 'customer', products: 'product', returns: 'return', journal: 'article' };
    if (h[1]) {
      const kind = KIND_FROM_ROUTE[next];
      const ref = kind ? `${kind}:${decodeURIComponent(h[1])}` : decodeURIComponent(h[1]);
      openEntity(ref);
    }
  }, []);

  // Fetch everything from the backend once the user is signed in
  useEffect(() => {
    if (!signedIn) { setBootState({ status: 'loading', error: null }); return; }
    let cancelled = false;
    bootstrap()
      .then(() => { if (!cancelled) setBootState({ status: 'ready', error: null }); })
      .catch((err) => { if (!cancelled) setBootState({ status: 'error', error: err.message }); });
    // PERF: race the current route's slices in parallel with bootstrap()
    // instead of waiting for bootstrap to resolve first. On a cold refresh
    // of a deep URL (e.g. /products/P1015) this shaves one round-trip off
    // the first-paint budget — bootstrap's small metadata fetches and the
    // page's heavy slice requests fire against the API simultaneously.
    // Each ensureXxx handles its own errors (toast + clear in-flight) so
    // we don't need a catch here beyond the rerender tick below.
    // Progressive rerenders: rerender as EACH slice lands so the admin
    // sees customer names, piece counts, etc. fill in progressively
    // rather than all popping in after the slowest fetch finishes.
    ensureSlicesForPage(routeRef.current, () => { if (!cancelled) rerender(); })
      .catch(() => { /* ensurers already toast on failure */ });
    return () => { cancelled = true; };
  }, [signedIn, rerender]);

  // Fetch the signed-in user's profile so the TopBar can show their actual
  // name + role. Runs in parallel with bootstrap — the TopBar paints a
  // placeholder ("Admin / …") until this resolves. On 401 the global
  // onAuthExpired handler already handles the sign-out; here we just clear
  // the stale profile if the fetch rejects for any other reason.
  // NOTE: /auth/me is deduped in api.js, so concurrent callers (this effect
  // + the 5-second probe + any route-change initiated call) share one
  // request.
  useEffect(() => {
    if (!signedIn) { setMe(null); setCurrentUser(null); return; }
    let cancelled = false;
    api.auth.me()
      .then((u) => {
        if (cancelled) return;
        setMe(u);
        // SEC-05: stash the role + permissions for the Sidebar filter and
        // every downstream `can(perm)` check. Set here (not inside setMe's
        // state updater) because the sidebar renders from a module-level
        // lookup — not React state.
        setCurrentUser(u);
      })
      .catch(() => { if (!cancelled) { setMe(null); setCurrentUser(null); } });
    return () => { cancelled = true; };
  }, [signedIn]);

  // Any protected API call returning 401 flips us back to the login screen
  useEffect(() => onAuthExpired(() => {
    setSignedIn(false);
    setMe(null);
    setCurrentUser(null);
  }), []);

  // SEC-06: cheap background auth probe so a session revoked from another
  // device (Settings → Admin login → Sign out) boots THIS tab within a
  // few seconds even if the user isn't clicking anything. /auth/me is tiny
  // (one lean findById on the User doc) so a 5-second cadence is fine at
  // admin scale. The api wrapper already fires onAuthExpired on a 401 — we
  // just need something regularly in flight. Pauses while the tab is hidden
  // to avoid burning traffic on inactive tabs, and re-checks immediately
  // when the user tabs back in.
  useEffect(() => {
    if (!signedIn) return undefined;
    const PROBE_MS = 5_000;
    let inFlight = false;
    const probe = () => {
      if (document.visibilityState !== 'visible') return;
      if (inFlight) return; // SEC-06: never overlap a probe with its predecessor.
      inFlight = true;
      api.auth.me()
        .catch(() => { /* onAuthExpired already handles 401s */ })
        .finally(() => { inFlight = false; });
    };
    const intervalId = setInterval(probe, PROBE_MS);
    const onVis = () => { if (document.visibilityState === 'visible') probe(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [signedIn]);

  // SEC-05: once we know the signed-in role, bounce off any page the role
  // can't see. A packer with no dashboard permission would otherwise land
  // on the default 'dashboard' route and see an empty/broken screen; this
  // lands them on the first sidebar entry they're allowed into (Orders).
  useEffect(() => {
    if (!me) return;
    const perm = NAV_PERM[route];
    if (perm && !can(perm)) {
      const firstAllowed = NAV
        .flatMap(([, items]) => items.map(([id]) => id))
        .find((id) => !NAV_PERM[id] || can(NAV_PERM[id]));
      if (firstAllowed) navigate(firstAllowed);
    }
  }, [me, route, navigate]);

  // Lazy-load the heavy slices the current page needs. bootstrap() now
  // only fetches small metadata (settings, categories, scenes, pages,
  // occasions, price ranges, hero slides, home banners, featured). The
  // large lists — orders, products, customers, pieces, returns,
  // shipping, reviews, coupons, journal — only arrive when the admin
  // actually navigates to a page that reads them. ensureSlicesForPage
  // is idempotent + dedupes concurrent callers (see data.js) so repeat
  // navigation is instant and multiple effects can't double-fetch.
  useEffect(() => {
    if (bootState.status !== 'ready') return;
    let cancelled = false;
    // Progressive rerenders: each slice triggers its own rerender so
    // secondary data (customer names, piece counts, review badges)
    // fills in as its fetch lands instead of after the slowest one.
    ensureSlicesForPage(route, () => { if (!cancelled) rerender(); })
      .catch(() => { /* ensurers already toast on failure */ });
    return () => { cancelled = true; };
  }, [route, bootState.status, rerender]);

  const signOut = useCallback(async () => {
    const confirmed = await ask({
      title: 'Sign out?',
      text: 'You’ll need to enter your email and password again to get back in.',
      ok: 'Sign out',
      danger: true,
    });
    if (!confirmed) return;
    auth.clear();
    setSignedIn(false);
    setBootState({ status: 'loading', error: null });
  }, []);

  // Build the actions object once we have the stable callbacks
  const actionsRef = useRef(null);
  useEffect(() => {
    actionsRef.current = buildActions({ rerender, renderPage, renderNav, navigate, routeRef });
  }, [rerender, renderPage, renderNav, navigate]);

  // Set document title
  useEffect(() => {
    const t = contentRef.current?.querySelector('.h1');
    document.title = `${t ? t.textContent : 'Admin'} · ${SETTINGS.store.name}`;
  });

  // Chrome injects document.title into the printed page header. On a 25mm
  // thermal label that header steals most of the vertical space and clips
  // the label's own brand name off the top. Blank the title for the print
  // cycle whenever a thermal label is on screen, then restore it. Covers
  // both the "Print" button in the doc dialog and a direct Ctrl+P.
  useEffect(() => {
    let saved = null;
    const onBefore = () => {
      if (!document.querySelector('#docDlg[open] .plabels.thermal')) return;
      saved = document.title;
      document.title = '';
    };
    const onAfter = () => {
      if (saved === null) return;
      document.title = saved;
      saved = null;
    };
    window.addEventListener('beforeprint', onBefore);
    window.addEventListener('afterprint', onAfter);
    return () => {
      window.removeEventListener('beforeprint', onBefore);
      window.removeEventListener('afterprint', onAfter);
    };
  }, []);

  // Back/forward navigation + legacy hash redirect (one-time)
  useEffect(() => {
    // If someone lands on a legacy #/orders URL, rewrite it to /orders once.
    if (window.location.hash && window.location.hash.startsWith('#/')) {
      const clean = '/' + window.location.hash.replace(/^#\/?/, '');
      try { window.history.replaceState(null, '', clean); } catch { /* ignore */ }
    }
    const onPop = () => go();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [go]);

  // Global click event delegation (matches the original)
  useEffect(() => {
    const onClick = (e) => {
      // Catch both clean (/orders) and legacy hash (#/orders) internal links.
      // Skip external links and modifier-clicks so Ctrl+Click opens a new tab.
      const link = e.target.closest('a[href]');
      if (link && !link.dataset.act && !e.ctrlKey && !e.metaKey && !e.shiftKey && link.target !== '_blank') {
        const href = link.getAttribute('href') || '';
        const isHash = href.startsWith('#/');
        const isInternal = href.startsWith('/') && !href.startsWith('//');
        if (isHash || isInternal) {
          e.preventDefault();
          if (popRef.current) popRef.current.hidden = true;
          return navigate(href);
        }
      }
      const lvEl = e.target.closest('[data-lv]');
      if (lvEl && !lvEl.matches('input[data-lv-q], select')) {
        const id = lvEl.dataset.lv; const s = LV[id];
        if (!s) return;
        if (lvEl.dataset.lvTab) { s.tab = lvEl.dataset.lvTab; s.sel.clear(); s.page = 0; return renderPage(); }
        if (lvEl.dataset.lvSort) { const k = lvEl.dataset.lvSort; s.sort = s.sort?.key !== k ? { key: k, dir: 'asc' } : s.sort.dir === 'asc' ? { key: k, dir: 'desc' } : null; s.page = 0; return renderPage(); }
        if (lvEl.dataset.lvPage) { const p = Number(lvEl.dataset.lvPage); if (Number.isFinite(p) && p >= 0) { s.page = p; } return renderPage(); }
        if (lvEl.hasAttribute('data-lv-clear')) { s.sel.clear(); return renderPage(); }
      }
      const act = e.target.closest('[data-act]');
      const A = actionsRef.current;
      if (act && A && A[act.dataset.act] && !(act.tagName === 'INPUT' && act.type === 'checkbox' && CHECK_ACTS.includes(act.dataset.act)) && act.tagName !== 'SELECT') {
        if (act.tagName === 'A') e.preventDefault();
        // Global required-field guard. Any save/publish action that lives
        // inside an open drawer must first satisfy every [required] input
        // in that drawer's body. The helper flags empties with
        // aria-invalid + pops the native tooltip on the first one.
        if (/^(save|publish)/.test(act.dataset.act)) {
          const drawerBody = act.closest('#drawer')?.querySelector('.d-body')
            || document.getElementById('drawer')?.querySelector('.d-body');
          if (drawerBody && !validateRequiredIn(drawerBody)) {
            e.preventDefault();
            return;
          }
        }
        return A[act.dataset.act](act, e);
      }
      const open = e.target.closest('[data-open]');
      if (open && !e.target.closest('input[type="checkbox"], [data-act]')) {
        // ORD-02: push a shareable URL that matches the drawer kind, then open it.
        const ref = open.dataset.open;
        const [kind, id] = ref.split(':');
        const ROUTE_FROM_KIND = { order: 'orders', customer: 'customers', product: 'products', return: 'returns', article: 'journal' };
        const path = ROUTE_FROM_KIND[kind] && id ? `/${ROUTE_FROM_KIND[kind]}/${encodeURIComponent(id)}` : null;
        if (path) { try { if (window.location.pathname !== path) window.history.pushState(null, '', path); } catch { /* ignore */ } }
        return openEntity(ref);
      }
    };
    document.addEventListener('click', onClick);
    // A11Y-01: list rows have tabindex=0 + role=link. Enter/Space opens them with the
    // same code path as a click so operators can drive the admin from the keyboard.
    const onKey = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('tr[data-open]');
      if (!row || e.target.closest('input, button, a, select, textarea, [data-act]')) return;
      e.preventDefault();
      const ref = row.dataset.open;
      const [kind, id] = ref.split(':');
      const ROUTE_FROM_KIND = { order: 'orders', customer: 'customers', product: 'products', return: 'returns', article: 'journal' };
      const path = ROUTE_FROM_KIND[kind] && id ? `/${ROUTE_FROM_KIND[kind]}/${encodeURIComponent(id)}` : null;
      if (path) { try { if (window.location.pathname !== path) window.history.pushState(null, '', path); } catch { /* ignore */ } }
      openEntity(ref);
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('click', onClick); document.removeEventListener('keydown', onKey); };
  }, [navigate, renderPage]);

  // Global change delegation
  useEffect(() => {
    const onChange = (e) => {
      const el = e.target;
      const A = actionsRef.current;
      if (el.dataset.lvF) { LV[el.dataset.lv].f[el.dataset.lvF] = el.value; LV[el.dataset.lv].page = 0; return renderPage(); }
      if (el.dataset.lvSel) { const s = LV[el.dataset.lv].sel; el.checked ? s.add(el.dataset.lvSel) : s.delete(el.dataset.lvSel); return renderPage(); }
      if (el.hasAttribute('data-lv-all')) { const id = el.dataset.lv; const rows = [...document.querySelectorAll(`[data-lv="${id}"][data-lv-sel]`)].map((x) => x.dataset.lvSel); rows.forEach((r) => (el.checked ? LV[id].sel.add(r) : LV[id].sel.delete(r))); return renderPage(); }
      if (CHECK_ACTS.includes(el.dataset.act) && A) A[el.dataset.act](el);
      // Native <select data-act="…"> dispatches its action on change so
      // dropdowns (e.g. the Labels batch size / copies pickers) can go
      // through the same action table as buttons without needing a
      // custom per-widget onChange handler.
      if (el.tagName === 'SELECT' && el.dataset.act && A && A[el.dataset.act]) {
        return A[el.dataset.act](el, e);
      }

      // Product form live-reactive inputs
      if (el.id === 'pf-cat') {
        readProductForm();
        const dp = getDraftP();
        dp.cat = el.value;
        const c = CAT[el.value];
        // Category IS the weave — product.weave mirrors the category name so
        // storefront filters that key off `weave` keep working without a
        // schema migration. See drawers.js hint under the Category field.
        dp.weave = c.name;
        if (!c.saree) { dp.blousePiece = false; dp.zari = null; }
        else if (!dp.zari) dp.zari = 'No zari';
        productDrawer('__redraw');
      }
      if (el.id === 'pf-files' && el.files?.length) {
        readProductForm();
        const dp = getDraftP();
        const files = [...el.files];
        toast(`Uploading ${files.length} image${files.length > 1 ? 's' : ''}…`);
        api.uploads.upload(files)
          .then(({ files: uploaded }) => {
            uploaded.forEach(({ url }) => { dp.imageUrls[dp.images] = url; dp.images += 1; });
            productDrawer('__redraw');
            toast(`Uploaded ${uploaded.length} image${uploaded.length > 1 ? 's' : ''}.`);
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      // Per-variant image uploads — the file input carries data-vimg-i to
      // route the uploaded URLs onto draftP.variants[i].imageUrls.
      if (el.dataset.vimgI !== undefined && el.files?.length) {
        readProductForm();
        const dp = getDraftP();
        const i = Number(el.dataset.vimgI);
        const variant = dp.variants[i];
        if (!variant) { el.value = ''; return; }
        if (!Array.isArray(variant.imageUrls)) variant.imageUrls = [];
        const files = [...el.files];
        const label = variant.colour || `variant ${i + 1}`;
        toast(`Uploading ${files.length} image${files.length > 1 ? 's' : ''} for ${label}…`);
        api.uploads.upload(files)
          .then(({ files: uploaded }) => {
            const urls = (uploaded || []).map((u) => u.url).filter(Boolean);
            variant.imageUrls.push(...urls);
            productDrawer('__redraw');
            toast(`Uploaded ${urls.length} image${urls.length > 1 ? 's' : ''} for ${label}.`);
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.id === 'pf-video' && el.files?.length) {
        readProductForm();
        const dp = getDraftP();
        const f = el.files[0];
        toast('Uploading video…');
        api.uploads.upload([f])
          .then(({ files: [uploaded] }) => {
            dp.video = true; dp.videoName = f.name; dp.videoUrl = uploaded.url;
            productDrawer('__redraw');
            toast('Video uploaded.');
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.id === 'aj-cover' && el.files?.length) {
        const file = el.files[0];
        const img = el.parentElement.querySelector('img') || el.parentElement.insertBefore(Object.assign(document.createElement('img'), { alt: '', style: 'width:64px;height:40px;object-fit:cover;border-radius:4px' }), el.parentElement.firstChild);
        toast('Uploading cover…');
        api.uploads.upload([file])
          .then(({ files: [uploaded] }) => {
            const url = uploaded.url;
            const j = journal.find((x) => x.id === el.dataset.article);
            if (j) j.cover = url; else articleDrawer.cover = url;
            img.src = url;
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.id === 'cat-image' && el.files?.length) {
        const file = el.files[0];
        const preview = document.getElementById('cat-img-preview');
        toast('Uploading category image…');
        api.uploads.upload([file])
          .then(({ files: [uploaded] }) => {
            const url = uploaded.url;
            const cid = el.dataset.cat;
            if (cid && cid !== 'new' && CAT[cid]) CAT[cid].image = url;
            // Stash for saveCategory (covers the brand-new case where CAT[id] doesn't exist yet).
            categoryDrawer.image = url;
            if (preview) preview.innerHTML = `<img src="${url}" alt="">`;
            toast('Category image updated.');
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.dataset.occImg && el.files?.length) {
        const name = el.dataset.occImg;
        const file = el.files[0];
        toast(`Uploading image for ${name}…`);
        api.uploads.upload([file])
          .then(({ files: [uploaded] }) => {
            const o = OCCASIONS_FULL.find((x) => x.name === name);
            if (o) o.image = uploaded.url;
            renderPage();
            toast('Image uploaded.');
            return api.occasions.setImage(name, uploaded.url);
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.dataset.prImg && el.files?.length) {
        const id = el.dataset.prImg;
        const file = el.files[0];
        const b = PRICE_RANGES.find((x) => x._id === id || x.id === id);
        const label = b?.label || 'price range';
        toast(`Uploading image for ${label}…`);
        api.uploads.upload([file])
          .then(({ files: [uploaded] }) => {
            if (b) b.image = uploaded.url;
            renderPage();
            toast('Image uploaded.');
            return api.priceRanges.update(id, { image: uploaded.url });
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.dataset.hsImg && el.files?.length) {
        const id = el.dataset.hsImg;
        const file = el.files[0];
        const s = HERO_SLIDES.find((x) => x._id === id || x.id === id);
        const label = s?.headline || 'hero slide';
        toast(`Uploading image for ${label}…`);
        api.uploads.upload([file])
          .then(({ files: [uploaded] }) => {
            if (s) s.image = uploaded.url;
            renderPage();
            toast('Image uploaded.');
            return api.heroSlides.update(id, { image: uploaded.url });
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.dataset.hbSlot && el.files?.length) {
        // Home-banner image input (Storefront page → Home banners card).
        // Optimistically flips the local HOME_BANNERS row's `image` so the
        // thumbnail updates instantly, then fires the backend PATCH so the
        // storefront reads the new URL on next fetch.
        const slot = el.dataset.hbSlot;
        const file = el.files[0];
        toast('Uploading image…');
        api.uploads.upload([file])
          .then(({ files: [uploaded] }) => {
            const url = uploaded?.url;
            if (!url) throw new Error('Upload returned no URL');
            const idx = HOME_BANNERS.findIndex((x) => x.slot === slot);
            if (idx >= 0) HOME_BANNERS[idx].image = url;
            else HOME_BANNERS.push({ slot, image: url, eyebrow: '', title: '', description: '' });
            renderPage();
            toast('Image uploaded.');
            return api.homeBanners.update(slot, { image: url });
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.id.startsWith('pg-banner-') && el.files?.length) {
        const i = Number(el.dataset.i);
        const files = Array.from(el.files);
        const page = PAGES_CMS[i];
        toast(files.length > 1 ? `Uploading ${files.length} banners for ${page.name}…` : `Uploading banner for ${page.name}…`);
        api.uploads.upload(files)
          .then(({ files: uploaded }) => {
            const urls = (uploaded || []).map((u) => u.url).filter(Boolean);
            page.banners = [...(Array.isArray(page.banners) ? page.banners : (page.banner ? [page.banner] : [])), ...urls];
            page.banner = page.banners[0] || '';
            page.updated = iso(TODAY);
            renderPage();
            toast(urls.length > 1 ? `${urls.length} banners added to ${page.name}.` : `${page.name} banner updated.`);
            api.pages.update(page.name, { name: page.name, desc: page.desc, body: page.body, banners: page.banners })
              .catch((err) => toast(`Save failed: ${err.message}`));
          })
          .catch((err) => toast(`Upload failed: ${err.message}`));
        el.value = '';
      }
      if (el.id === 'pm-pins' && el.files?.length) {
        const f = el.files[0];
        f.text().then((txt) => {
          const pins = new Set((txt.match(/\b\d{6}\b/g) || []));
          if (!pins.size) return toast(`No 6-digit pincodes found in ${f.name}. The list wasn’t changed.`);
          SETTINGS.pay.codPins = pins.size; SETTINGS.pay.codFile = f.name;
          renderPage(); toast(`COD list replaced with ${pins.size} pincodes from ${f.name}.`);
        });
      }
    };
    document.addEventListener('change', onChange);
    return () => document.removeEventListener('change', onChange);
  }, [renderPage]);

  // Live search input delegation
  useEffect(() => {
    const onSearch = debounce((el) => {
      const id = el.dataset.lv; if (!LV[id]) return;
      LV[id].q = el.value;
      LV[id].page = 0;
      const pos = el.selectionStart;
      renderPage();
      setTimeout(() => {
        const ne = document.getElementById(`lvq-${id}`);
        if (ne) { ne.focus(); try { ne.setSelectionRange(pos, pos); } catch { /* ignore */ } }
      }, 0);
    }, 250);
    const onInput = (e) => {
      if (e.target.hasAttribute('data-lv-q')) onSearch(e.target);
      if (e.target.id === 'aj-seot') document.getElementById('aj-seot-n').textContent = `${e.target.value.length} of about 60 characters`;
      if (e.target.id === 'aj-seod') document.getElementById('aj-seod-n').textContent = `${e.target.value.length} of about 155 characters`;
      // Clear the red required-field marker as soon as the user types a
      // non-empty value. Keeps the inline validation from lingering once
      // the user has started fixing the form.
      if (e.target.getAttribute('aria-invalid') === 'true' && String(e.target.value || '').trim()) {
        e.target.removeAttribute('aria-invalid');
        // Also clear any `.field-err` sibling we injected next to it, whether
        // it was added inline by the ask() dialog or by validateRequiredIn on
        // a drawer form. Checking the immediate sibling is enough — both
        // producers put the error right after the control.
        const slot = e.target.nextElementSibling;
        if (slot?.classList?.contains('field-err')) { slot.textContent = ''; slot.hidden = true; }
      }
    };
    document.addEventListener('input', onInput);
    return () => document.removeEventListener('input', onInput);
  }, [renderPage]);

  // Keyboard shortcuts (Ctrl/Cmd+K, Escape)
  useEffect(() => {
    if (!signedIn) return;
    const onKey = (e) => {
      const dlg = document.getElementById('dlg');
      const palette = document.getElementById('palette');
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
      if (e.key === 'Escape' && dlg && !dlg.open && palette && !palette.open) {
        closeDrawer();
        if (popRef.current) popRef.current.hidden = true;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [signedIn]);

  // Global keyboard-wedge scanner (USB/Bluetooth). Fast bursts ending in Enter
  // are treated as scans; dedicated `data-scan` inputs (packing bench, setup
  // test) consume the burst themselves.
  useEffect(() => {
    if (!signedIn) return;
    const unsubscribe = installGlobalScanner((raw, meta) => {
      handleScan(raw, { navigate, renderPage, renderNav, source: meta?.source, ref: meta?.ref });
    });
    return unsubscribe;
  }, [signedIn, navigate, renderPage, renderNav]);

  // Palette interaction + bell popover + scrim close.
  // Only runs once signed in, because the DOM elements below live inside
  // the main shell which is not rendered on the login page.
  useEffect(() => {
    if (!signedIn) return;
    const palInput = document.getElementById('palInput');
    const palRes = document.getElementById('palRes');
    const palette = document.getElementById('palette');
    if (!palInput || !palRes || !palette) return;

    const onPalInput = (e) => renderPalette(e.target.value);
    const onPalKey = (e) => {
      const items = [...palRes.querySelectorAll('.pal-item')];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        // Using module-level palSel in actions.js — but for simplicity, we use local
        const current = items.findIndex((b) => b.getAttribute('aria-selected') === 'true');
        const next = ((current < 0 ? 0 : current) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
        items.forEach((b, i) => b.setAttribute('aria-selected', String(i === next)));
        items[next]?.scrollIntoView({ block: 'nearest' });
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const sel = items.findIndex((b) => b.getAttribute('aria-selected') === 'true');
        choosePalette(sel < 0 ? 0 : sel, navigate);
      }
    };
    const onPalResClick = (e) => { const b = e.target.closest('[data-pal]'); if (b) choosePalette(Number(b.dataset.pal), navigate); };
    const onPaletteBgClick = (e) => { if (e.target === palette) palette.close(); };
    const onScrim = () => closeDrawer();
    const onDocMouseDown = (e) => { if (!e.target.closest('#pop, #bellBtn') && popRef.current) popRef.current.hidden = true; };

    palInput.addEventListener('input', onPalInput);
    palInput.addEventListener('keydown', onPalKey);
    palRes.addEventListener('click', onPalResClick);
    palette.addEventListener('click', onPaletteBgClick);
    const scrim = document.getElementById('scrim');
    scrim.addEventListener('click', onScrim);
    document.addEventListener('mousedown', onDocMouseDown);

    return () => {
      palInput.removeEventListener('input', onPalInput);
      palInput.removeEventListener('keydown', onPalKey);
      palRes.removeEventListener('click', onPalResClick);
      palette.removeEventListener('click', onPaletteBgClick);
      scrim.removeEventListener('click', onScrim);
      document.removeEventListener('mousedown', onDocMouseDown);
    };
  }, [navigate, signedIn]);

  const onBell = useCallback((e) => {
    const pop = popRef.current;
    if (!pop.hidden) { pop.hidden = true; return; }
    pop.innerHTML = `<div style="width:340px;padding:4px">${notifications.map(([t, href, m]) => `<a class="mi" href="/${href}" style="color:inherit;text-decoration:none;display:block"><b style="font-weight:600">${esc(t)}</b><span class="sub">${m < 60 ? `${m} minutes ago` : `${Math.round(m / 60)} hours ago`}</span></a>`).join('')}</div>`;
    pop.hidden = false;
    const r = e.currentTarget.getBoundingClientRect();
    pop.style.top = `${r.bottom + 8}px`;
    pop.style.left = `${Math.max(8, r.right - 352)}px`;
  }, []);

  // Render the page as soon as its PRIMARY slice (orders for dashboard,
  // orders+customers for the orders list, etc.) is loaded — regardless
  // of whether bootstrap has finished yet. Previously the content area
  // was gated on `bootState.status === 'ready'`, which meant the user
  // stared at a spinner while bootstrap's 9-endpoint parallel fetch ran
  // even though the page itself was ready to render. Bootstrap data
  // (SETTINGS, CAT, OCCASIONS, etc.) has safe defaults at module init
  // time, so any UI reading it before bootstrap lands sees the default
  // and auto-updates to the live value via the rerender setBootState
  // triggers when bootstrap completes.
  const slicesReady = bootState.status !== 'error' && isPageReady(route);
  const pageHtml = slicesReady && PAGES[route] ? PAGES[route]() : '';

  if (!signedIn) {
    return <LoginPage onSignedIn={() => setSignedIn(true)} />;
  }

  return (
    <>
      <div className="shell">
        <Sidebar route={route} open={sideOpen} />
        <div className="main">
          <TopBar me={me} onMenu={() => setSideOpen((v) => !v)} onSearch={openPalette} onBell={onBell} onSignOut={signOut} />
          {bootState.status === 'error' ? (
            <main className="content">
              <h1 className="h1">Could not reach the API</h1>
              <p className="note n-bad" style={{ marginTop: 12 }}>{bootState.error}</p>
              <p className="muted" style={{ marginTop: 10 }}>
                Make sure the backend is running at <code>{import.meta.env.VITE_API_URL || 'http://localhost:4000/api'}</code>,
                then refresh.
              </p>
            </main>
          ) : !slicesReady ? (
            <main className="content"><div className="page-loader"><div className="page-spinner" aria-hidden="true"></div><p className="page-loader-msg">Loading…</p></div></main>
          ) : (
            <main
              className="content"
              id="content"
              tabIndex={-1}
              ref={contentRef}
              dangerouslySetInnerHTML={{ __html: pageHtml }}
            />
          )}
        </div>
      </div>

      <div className="scrim" id="scrim" hidden />
      <aside className="drawer" id="drawer" role="dialog" aria-modal="true" aria-labelledby="dTitle" aria-hidden="true" />
      <div className="pop" id="pop" ref={popRef} hidden />

      <dialog id="dlg">
        <div className="dlg-body">
          <h2 id="dlgTitle" />
          <p className="lede" id="dlgText" />
          <div id="dlgFields" />
          <div id="dlgPreview" />
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn btn-sec" id="dlgCancel">Cancel</button>
          <button type="button" className="btn btn-pri" id="dlgOk" />
        </div>
      </dialog>

      <dialog id="palette" aria-label="Search">
        <div className="pal-in">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ color: 'var(--ink-3)' }}>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input id="palInput" placeholder="Order number, product, SKU, customer, phone or payment ID" aria-label="Search" autoComplete="off" />
        </div>
        <div className="pal-res" id="palRes" role="listbox" />
      </dialog>

      <dialog id="docDlg" aria-labelledby="docTitle">
        <div className="doc-dlg-head"><h2 id="docTitle" /></div>
        <div id="docBody" />
        <div className="dlg-foot">
          <button type="button" className="btn btn-sec" data-act="closeDoc">Close</button>
          <button type="button" className="btn btn-pri" data-act="printDoc">Print or save as PDF</button>
        </div>
      </dialog>

      <div className="toasts" id="toasts" aria-live="polite" />
    </>
  );
}

export default App;
