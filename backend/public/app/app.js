/* WiFi Pro — application de gestion pour le gérant et les vendeurs (grossistes, détaillants).
   Même serveur que le site : aucune clé ni mot de passe n'est stocké dans l'application, seulement un jeton
   de session révocable. Verrouillage par code PIN, déconnexion automatique quand la session expire. */
'use strict';
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const F = (n) => (Number(n) || 0).toLocaleString('fr-FR') + ' F';
  const N = (n) => (Number(n) || 0).toLocaleString('fr-FR');
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} },
  };
  const dt = (d) => d ? new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
  const ago = (d) => { if (!d) return 'jamais'; const s = Math.round((Date.now() - new Date(d)) / 1000);
    return s < 60 ? 'à l\'instant' : s < 3600 ? `il y a ${Math.round(s / 60)} min` : s < 86400 ? `il y a ${Math.round(s / 3600)} h` : `il y a ${Math.round(s / 86400)} j`; };
  const dur = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return d ? `${d} j ${h} h` : h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`; };
  const bytes = (b) => { b = Number(b) || 0; return b >= 1073741824 ? (b / 1073741824).toFixed(2).replace('.', ',') + ' Go' : b >= 1048576 ? Math.round(b / 1048576) + ' Mo' : Math.round(b / 1024) + ' ko'; };

  // ---------- icônes (traits simples, 24x24)
  const P = {
    home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
    live: 'M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12v.01M2 12a10 10 0 0 1 20 0',
    ticket: 'M3 8a2 2 0 0 0 0 4v4a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-4a2 2 0 0 1 0-4V5a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1zM14 4v13',
    chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    more: 'M4 6h16M4 12h16M4 18h16',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
    users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M22 21a7 7 0 0 0-5-6.7',
    store: 'M3 9l1.5-5h15L21 9M3 9v11h18V9M3 9h18M9 20v-6h6v6',
    box: 'M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8',
    shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
    lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
    router: 'M3 14h18v6H3zM7 17h.01M11 17h.01M8 14l-2-6M16 14l2-6M12 14V4',
    bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
    power: 'M12 3v9M6.5 7a8 8 0 1 0 11 0',
    plug: 'M7 3v5M17 3v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v3',
    save: 'M5 3h11l3 3v15H5zM8 3v6h8V3M8 21v-7h8v7',
    refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
    plus: 'M12 5v14M5 12h14',
    cash: 'M3 6h18v12H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 9v.01M18 15v.01',
    chev: 'M9 6l6 6-6 6',
    globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
    out: 'M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3',
    eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    wallet: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l12-4v4M17 14h.01',
    tag: 'M3 12V3h9l9 9-9 9zM7.5 7.5h.01',
    phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2',
    wifi: 'M2 9a15 15 0 0 1 20 0M5 13a10 10 0 0 1 14 0M8.5 16.5a5 5 0 0 1 7 0M12 20h.01',
    ban: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM5.6 5.6l12.8 12.8',
    gauge: 'M4 18a9 9 0 1 1 16 0M12 14l4-5M12 14h.01',
    chat: 'M21 12a8 8 0 0 1-11.5 7.2L4 21l1.8-5.5A8 8 0 1 1 21 12zM8 12h.01M12 12h.01M16 12h.01',
    bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
    belloff: 'M6 16V11a6 6 0 0 1 9-5.2M18 11v5l2 2H4M10 21h4M3 3l18 18',
    mobile: 'M7 2h10v20H7zM11 18h2',
    tablet: 'M5 3h14v18H5zM11 17h2',
    laptop: 'M4 5h16v11H4zM2 19h20',
    tv: 'M3 5h18v12H3zM8 21h8',
    help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17h.01',
    gift: 'M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8S10 3 7.5 4.5 9 8 12 8zM12 8s2-5 4.5-3.5S15 8 12 8z',
    key: 'M8 15a4 4 0 1 1 0-8 4 4 0 0 1 0 8zM11 11h10M18 11v3M21 11v2',
    ticket: 'M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4zM14 7v10',
    unlock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 7.5-2',
    clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
    close: 'M6 6l12 12M18 6 6 18',
  };
  const I = (n, w = 2) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[n]}"/></svg>`;

  // ---------- état
  const S = {
    role: store.get('wp_role'), token: store.get('wp_role') === 'admin' ? store.get('wp_admin') : store.get('wp_rs'),
    zone: store.get('wp_zone'), zones: [], view: null, sub: null, me: null, timer: null,
  };
  const root = $('#root');
  // Mise à jour automatique : version chargée (dans l'adresse du script) comparée à celle du serveur au retour dans l'app
  const LOADED_V = ((document.currentScript && document.currentScript.src) || '').split('v=')[1] || '';
  async function checkUpdate() {
    if (!LOADED_V) return;
    try { const r = await fetch('/api/app-version', { cache: 'no-store' }); const d = await r.json();
      if (d.v && d.v !== LOADED_V) { const busy = () => { const l = document.getElementById('sheet-layer'); return !!(l && l.innerHTML.trim()); };
        if (!busy()) location.reload(); else { const t = setInterval(() => { if (!busy()) { clearInterval(t); location.reload(); } }, 5000); } } } catch (e) {}
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
  setInterval(checkUpdate, 10 * 60_000);

  // ---------- réseau
  async function api(path, opts = {}) {
    const base = S.role === 'admin' ? '/api/admin' : '/api/reseller';
    const url = path.startsWith('/api/') ? path : base + path;
    let r;
    try {
      r = await fetch(url, { method: opts.method || (opts.body ? 'POST' : 'GET'), cache: 'no-store',
        headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined });
    } catch (e) { throw new Error('Pas de connexion internet. Vérifie le réseau puis réessaie.'); }
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && !url.endsWith('/login')) { logout('Ta session a expiré : reconnecte-toi.'); throw new Error('401'); }
    if (!r.ok) { const er = new Error(d.error || 'Erreur ' + r.status); er.data = d; throw er; }
    return d;
  }
  const zq = () => 'zone=' + encodeURIComponent(S.zone || '');

  // ---------- retours visuels
  let toastT;
  // ---------- « Un client attend son ticket » : bips + bandeau tant qu'un paiement attend la validation
  // (gérant, et revendeurs / caissiers à qui il a confié les paiements). Nouveau paiement : bip tout de suite ; ensuite toutes les 30 s.
  const WAIT = { seen: new Set(), last: 0, ctx: null, mute: 0 };
  function audio() { try { WAIT.ctx = WAIT.ctx || new (window.AudioContext || window.webkitAudioContext)(); if (WAIT.ctx.state === 'suspended') WAIT.ctx.resume(); } catch (e) {} return WAIT.ctx; }
  document.addEventListener('pointerdown', audio, { once: true, capture: true });   // le son est autorisé après un premier toucher
  function beep() {
    const c = audio();
    if (c) [0, 0.28, 0.56].forEach((t) => {
      const o = c.createOscillator(), g = c.createGain(), at = c.currentTime + t;
      o.type = 'square'; o.frequency.value = t === 0.28 ? 1560 : 1250;
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.3, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
      o.connect(g); g.connect(c.destination); o.start(at); o.stop(at + 0.22);
    });
    try { navigator.vibrate && navigator.vibrate([220, 120, 220]); } catch (e) {}
  }
  function waitBar(list) {
    let b = document.getElementById('waitBar');
    if (!list.length) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('div'); b.id = 'waitBar';
      b.setAttribute('role', 'alert');
      document.body.appendChild(b);
      b.onclick = (e) => {
        if (e.target.closest('[data-mute]')) { WAIT.mute = Date.now() + 10 * 60_000; toast('Bips coupés 10 minutes'); return; }
        b.remove(); go('more', 'wave');
      };
    }
    const p = list[0], n = list.length;
    b.innerHTML = `<span class="wb-ic">${I('bell')}</span><span class="wb-tx">${n > 1 ? n + ' clients attendent leur ticket' : 'Un client attend son ticket'}<br><small class="wb-sub">${esc(p.label)} · ${F(p.amount)} · +${esc(p.phone)} — touche pour valider</small></span>` +
      `<button type="button" data-mute class="wb-mute" aria-label="Couper les bips 10 minutes">${I('belloff')}</button>`;
  }
  async function pollWait() {
    if (!S.token || document.hidden) return;
    const adm = S.role === 'admin';
    if (adm && !S.zone) return;
    if (!adm) { if (!S.me) return; if (!S.me.perms?.payments) return waitBar([]); }
    let d; try { d = await api('/wave' + (adm ? '?' + zq() : '')); } catch (e) { return; }
    const list = (d.list || []).filter((p) => p.status === 'pending');
    waitBar(S.sub === 'wave' || S.view === 'wave' ? [] : list);
    const fresh = list.some((p) => !WAIT.seen.has(p.id));
    list.forEach((p) => WAIT.seen.add(p.id));
    if (list.length && Date.now() > WAIT.mute && (fresh || Date.now() - WAIT.last > 30_000)) { WAIT.last = Date.now(); beep(); }
  }
  setInterval(pollWait, 10_000);
  setTimeout(pollWait, 3000);
  function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'on' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => { t.className = ''; }, 2600); }
  const oops = (e) => { if (e && e.message !== '401') toast(e.message || 'Erreur', true); };
  function sheet(html, mount) {
    const layer = $('#sheet-layer');
    layer.innerHTML = `<div class="back"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
    const close = () => { layer.innerHTML = ''; };
    $('.back', layer).onclick = close;
    if (mount) mount($('.sheet', layer), close);
    return close;
  }
  // Portail captif de la zone, tel que le client le voit (aperçu : les boutons ne connectent personne)
  async function showPortal() {
    let url;
    try { url = (await api(`/zones/${encodeURIComponent(S.zone || '')}/portal/link`, { body: {} })).url; } catch (e) { return oops(e); }
    sheet(`<h2>Portail captif</h2><div class="sub">Ce que voit le client en se connectant au Wi-Fi « ${esc(zoneObj().name || '')} ». Aperçu : les boutons ne connectent personne.</div>
      <iframe title="Portail captif" style="width:100%;height:68vh;border:1px solid var(--line);border-radius:18px;background:#fff"></iframe>
      <button class="btn ghost mt-10" data-x>Fermer</button>`, (el, close) => { $('iframe', el).src = url; $('[data-x]', el).onclick = close; });
  }
  // QR code à faire scanner par le client : le site s'ouvre sur son téléphone. Celui d'un vendeur (ou du gérant) porte son
  // code personnel : l'achat du client, et son compte Mon Wi-Fi s'il en ouvre un, sont enregistrés chez lui (commission
  // ajoutée à son solde après le paiement). Celui de l'administrateur n'en porte pas : la vente reste à la zone.
  async function showQr() {
    const adm = S.role === 'admin';
    const me = adm ? null : (S.me?.ref_code ? S.me : await loadMe());
    const zid = adm ? S.zone : me?.zone_id, code = adm ? '' : me?.ref_code || '';
    const url = 'https://smartconnection.app/?zone=' + encodeURIComponent(zid || '') + (code ? '&v=' + code : '');
    let svg = '';
    try { const c = qrcode(0, 'M'); c.addData(url); c.make(); svg = c.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch (e) { svg = '<p class="note">QR indisponible : relance l\'application.</p>'; }
    sheet(`<h2 class="tc">${adm ? 'QR code de la zone' : 'Mon QR code'}</h2>
      <div style="background:#fff;padding:10px;border-radius:12px;width:min(300px,78vw);margin:6px auto 8px">${svg}</div>
      ${code ? `<p class="tc" style="margin:0 0 6px">Mon code vendeur : <b style="font-family:var(--pds-font-mono,monospace);font-size:20px;letter-spacing:.18em">${esc(code)}</b></p>` : ''}
      <div class="sub">${adm ? 'Le client scanne avec l\'appareil photo de son téléphone : le site s\'ouvre, il achète et paie avec son propre compte (Wave, Orange, MTN, Moov). Sans code vendeur : la vente reste à la zone.'
        : 'Fais scanner ce code par le client avec l\'appareil photo de son téléphone : le site s\'ouvre, il achète et paie avec son propre compte (Wave, Orange, MTN, Moov). L\'achat est enregistré chez toi, et son compte Mon Wi-Fi s\'il en ouvre un : ta commission est ajoutée à ton solde dès que son paiement est confirmé, pour cet achat et ses achats suivants.'}</div>
      <div class="stack"><button class="btn ghost" data-x>Fermer</button></div>`, (el, close) => { $('[data-x]', el).onclick = close; });
  }
  function confirmSheet(title, text, okLabel, danger) {
    return new Promise((res) => {
      sheet(`<h2>${esc(title)}</h2><div class="sub">${esc(text)}</div><div class="stack">
        <button class="btn ${danger ? 'danger' : ''}" data-ok>${esc(okLabel || 'Confirmer')}</button><button class="btn ghost" data-no>Annuler</button></div>`,
        (el, close) => { $('[data-ok]', el).onclick = () => { close(); res(true); }; $('[data-no]', el).onclick = () => { close(); res(false); }; });
    });
  }
  function promptSheet(title, label, opts = {}) {
    return new Promise((res) => {
      sheet(`<h2>${esc(title)}</h2>${opts.sub ? `<div class="sub">${esc(opts.sub)}</div>` : ''}<label class="f">${esc(label)}</label>
        <input class="in" data-v type="${opts.type || 'text'}" inputmode="${opts.inputmode || 'text'}" value="${esc(opts.value || '')}" placeholder="${esc(opts.placeholder || '')}">
        <div class="stack"><button class="btn" data-ok>${esc(opts.ok || 'Valider')}</button><button class="btn ghost" data-no>Annuler</button></div>`,
        (el, close) => { const i = $('[data-v]', el); setTimeout(() => i.focus(), 150);
          $('[data-ok]', el).onclick = () => { close(); res(i.value); }; $('[data-no]', el).onclick = () => { close(); res(null); }; });
    });
  }
  const loading = () => '<div class="skel"></div><div class="skel"></div><div class="skel" style="height:140px"></div>';
  const emptyBox = (icon, text) => `<div class="empty">${I(icon, 1.6)}${esc(text)}</div>`;
  const copy = (t) => (navigator.clipboard ? navigator.clipboard.writeText(t).then(() => toast('Copié ✓')) : toast('Copie impossible sur cet appareil', true));

  // ====================================================================== CONNEXION
  function showLogin(msg) {
    clearInterval(S.timer);
    root.innerHTML = `<div class="auth">
      <div class="brandline"><div class="logo-big">${I('wifi', 2.4)}</div><h1>WiFi <b>Pro</b></h1><p>Gestion des zones Wi-Fi, des ventes et des revendeurs</p></div>
      <form class="card" id="lf" autocomplete="on">
        <label class="f" for="lu">Identifiant</label>
        <input class="in" id="lu" autocapitalize="none" autocorrect="off" autocomplete="username" placeholder="Ton identifiant" required>
        <label class="f" for="lp">Mot de passe</label>
        <div class="pw-wrap"><input class="in" id="lp" type="password" autocomplete="current-password" required><button type="button" id="eye" aria-label="Afficher le mot de passe">${I('eye')}</button></div>
        <button class="btn mt-18" id="lb">Se connecter</button>
        <div id="lerr">${msg ? `<div class="err">${esc(msg)}</div>` : ''}</div>
      </form>
      <div class="secure-note">${I('shield')} Connexion chiffrée · session révocable à distance</div></div>`;
    $('#eye').onclick = () => { const p = $('#lp'); p.type = p.type === 'password' ? 'text' : 'password'; };
    $('#lf').onsubmit = async (e) => {
      e.preventDefault(); $('#lb').disabled = true; $('#lerr').innerHTML = '';
      try {
        const r = await api('/api/auth/login', { body: { login: $('#lu').value, password: $('#lp').value, device: (navigator.userAgent.match(/\(([^)]+)\)/) || [])[1] || 'Appareil' } });
        S.role = r.role; S.token = r.token; store.set('wp_role', r.role);
        store.set(r.role === 'admin' ? 'wp_admin' : 'wp_rs', r.token);
        $('#lp').value = '';
        start();
        return;
      } catch (x) { $('#lerr').innerHTML = `<div class="err">${esc(x.message)}</div>`; }
      if ($('#lb')) $('#lb').disabled = false;
    };
  }
  async function logout(msg, remote) {
    if (ALERTS()) { ALERTS().disable().catch(() => {}); }   // plus d'alertes de vente après la déconnexion
    if (remote) { try { await api(S.role === 'admin' ? '/logout' : '/logout', { body: {} }); } catch (e) {} }
    store.set('wp_admin', null); store.set('wp_rs', null); store.set('wp_role', null); store.set('rtok', null);
    S.role = null; S.token = null; S.me = null; showLogin(msg);
  }

  // ====================================================================== VERROUILLAGE PIN
  const PIN_KEY = 'wp_pin';
  async function hashPin(pin, salt) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Code de verrouillage obligatoire : WiFi Pro se verrouille quand on y revient après le délai choisi (1 min par défaut),
  // et après 5 minutes sans toucher l'écran, application ouverte. Un téléphone perdu ou prêté ne donne accès à rien.
  const LOCK_D = 'wp_lockd', LOCK_IDLE = 5 * 60_000;
  const lockDelay = () => { const raw = store.get(LOCK_D); if (raw === null || raw === undefined || raw === '') return 60_000; const d = Number(raw); return Number.isFinite(d) && d >= 0 && d <= 5 * 60_000 ? d : 60_000; };
  let hiddenAt = 0, locked = false, lastTouch = Date.now();
  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((ev) => document.addEventListener(ev, () => { lastTouch = Date.now(); }, { passive: true, capture: true }));
  setInterval(() => { if (!document.hidden && !locked && S.token && store.get(PIN_KEY) && Date.now() - lastTouch > LOCK_IDLE) lockScreen(); }, 15_000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (store.get(PIN_KEY) && S.token && hiddenAt && Date.now() - hiddenAt >= Math.max(3_000, lockDelay())) lockScreen();
    else if (S.token && hiddenAt && Date.now() - hiddenAt > 10_000 && S.view === 'home' && !S.sub && !$('#sheet-layer').innerHTML) render(true);
  });
  function pinPad(title, sub, onDone) {
    const el = document.createElement('div'); el.className = 'lock';
    let v = '';
    el.innerHTML = `<div class="logo-big">${I('lock', 2.2)}</div><h2>${esc(title)}</h2><p>${esc(sub)}</p><div class="pins">${'<i></i>'.repeat(4)}</div>
      <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-n="${n}">${n}</button>`).join('')}<button class="t" data-x>Effacer</button><button data-n="0">0</button><button class="t" data-q></button></div>`;
    const draw = () => $$('.pins i', el).forEach((d, i) => d.classList.toggle('f', i < v.length));
    el.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.x !== undefined) v = v.slice(0, -1);
      else if (b.dataset.n !== undefined && v.length < 4) v += b.dataset.n;
      else if (b.dataset.q !== undefined && b.textContent) { el.remove(); onDone(null); return; }
      draw();
      if (v.length === 4) { const ok = await onDone(v); if (ok === false) { const p = $('.pins', el); p.classList.add('shake'); setTimeout(() => p.classList.remove('shake'), 400); v = ''; draw(); } else el.remove(); }
    });
    document.body.appendChild(el);
    return el;
  }
  function lockScreen() {
    if (locked) return; locked = true;
    let tries = 0;
    const el = pinPad('WiFi Pro verrouillé', 'Entre ton code PIN', async (pin) => {
      const [salt, h] = String(store.get(PIN_KEY)).split(':');
      if (await hashPin(pin, salt) === h) { locked = false; lastTouch = Date.now(); setTimeout(wsResume, 300); return true; }
      if (++tries >= 5) { locked = false; store.set(PIN_KEY, null); el.remove(); logout('Trop d\'essais de code PIN : reconnecte-toi avec ton mot de passe.', true); return true; }
      return false;
    });
    const q = $('[data-q]', el); q.textContent = 'Déconnexion';
    // Déconnexion en 2 touches : la 1re demande confirmation (évite une déconnexion par mégarde), la 2e (dans les 5 s) déconnecte
    let armed = null;
    q.onclick = (e) => {
      e.stopPropagation();
      if (!armed) {
        q.textContent = 'Sûr ? Retoucher'; q.style.color = '#ff6b5a';
        armed = setTimeout(() => { armed = null; q.textContent = 'Déconnexion'; q.style.color = ''; }, 5000);
        return;
      }
      clearTimeout(armed); locked = false; el.remove(); store.set(PIN_KEY, null); logout('', true);
    };
  }
  function setPin(forced) {
    const first = pinPad(forced ? 'Choisis ton code de verrouillage' : 'Nouveau code PIN', forced ? '4 chiffres, demandés à chaque retour dans WiFi Pro. Ne le donne à personne.' : 'Choisis 4 chiffres', async (p1) => {
      if (p1 === null) return true;
      if (/^(\d)\1{3}$|^(0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210)$/.test(p1)) { toast('Code trop facile à deviner : choisis-en un autre', true); return false; }
      setTimeout(() => pinPad('Confirme le code', 'Retape les 4 chiffres', async (p2) => {
        if (p2 === null) return true;
        if (p2 !== p1) { toast('Les deux codes ne correspondent pas : recommence', true); if (forced) setTimeout(() => setPin(true), 50); return true; }
        const salt = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
        store.set(PIN_KEY, salt + ':' + await hashPin(p1, salt)); lastTouch = Date.now(); toast('Code de verrouillage enregistré ✓'); render(); setTimeout(wsResume, 600); return true;
      }), 50);
      return true;
    });
    if (!forced) { const q = $('[data-q]', first); q.textContent = 'Annuler'; }
  }

  // ====================================================================== COQUILLE
  const NAV = {
    admin: [['home', 'Accueil', 'home'], ['sell', 'Vendre', 'cash'], ['live', 'En direct', 'live'], ['codes', 'Codes', 'ticket'], ['sales', 'Ventes', 'chart'], ['more', 'Plus', 'more']],
    reseller: [['sell', 'Vendre', 'cash'], ['rcodes', 'Mes codes', 'ticket'], ['rstats', 'Stats', 'chart'], ['raccounts', 'Comptes', 'users'], ['rmsg', 'Messages', 'chat'], ['more', 'Plus', 'more']],
  };
  function shell() {
    const nav = NAV[S.role].filter(([k]) => S.role === 'admin' || allowedR(k));
    root.innerHTML = `<div class="app"><header class="topbar"><div class="row1">
        <div class="title"><small id="tb-sub"></small><b id="tb-title">WiFi Pro</b></div>
        <button class="iconbtn" id="tb-ref" aria-label="Actualiser">${I('refresh')}</button></div>
        <select class="zonepick" id="zp" hidden aria-label="Zone Wi-Fi"></select></header>
      <main id="view"></main>
      <nav class="nav" style="grid-template-columns:repeat(${nav.length},1fr)">${nav.map(([k, l, ic]) => `<button data-v="${k}"><span class="ico">${I(ic)}</span>${l}</button>`).join('')}</nav></div>`;
    $('.nav').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) go(b.dataset.v); };
    $('#tb-ref').onclick = () => render(true);
    $('#view').addEventListener('click', (e) => {
      const bar = e.target.closest('.bars > div[title]');
      if (bar) { toast(bar.title); return; }
      const info = e.target.closest('.item[data-info]');
      if (info) {
        const lines = info.innerText.split('\n').map((x) => x.trim()).filter(Boolean);
        sheet(`<h2>${esc(lines[0] || '')}</h2>${lines.slice(1).map((l) => `<div class="sub my-4">${esc(l)}</div>`).join('')}
          ${info.dataset.cmd ? '<div class="stack"><button class="btn danger" data-cx>Annuler cette commande</button></div>' : ''}`, (el, close) => {
          if (info.dataset.cmd) $('[data-cx]', el).onclick = async () => {
            try { await api(`/commands/${info.dataset.cmd}?${zq()}`, { method: 'DELETE' }); close(); toast('Commande annulée ✓'); render(); } catch (x) { oops(x); }
          };
        });
        return;
      }
      const g = e.target.closest('[data-go]'); if (!g || e.target.closest('button:not([data-go])')) return;
      const d = g.dataset;
      if (d.days) { salesDays = +d.days; rDays = +d.days; }
      if (d.go === 'codes') { codeFilter = d.filter || 'all'; codePricing = d.pricing || ''; codeQ = d.q || ''; }
      go(d.go, d.sub || null);
    });
    $('#zp').onchange = () => { S.zone = $('#zp').value; store.set('wp_zone', S.zone); render(); };
  }
  function allowedR(k) {
    const p = S.me?.perms || {};
    return !!{ sell: p.sell, rcodes: p.codes, rstats: p.stats, raccounts: p.recharge || p.create_accounts, rmsg: true, more: true }[k];
  }
  function go(v, sub) { S.view = v; S.sub = sub || null; store.set('wp_view', v); render(); window.scrollTo(0, 0); }
  function setTitle(title, sub) { $('#tb-title').textContent = title; $('#tb-sub').textContent = sub || ''; }
  async function render(spin) {
    if (!S.token) return showLogin();
    $$('.nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.view));
    const v = $('#view'); if (!v) return;
    const ref = $('#tb-ref'); if (spin) ref.classList.add('spin');
    const fn = VIEWS[S.sub || S.view] || VIEWS[S.role === 'admin' ? 'home' : 'sell'];
    if (!v.innerHTML || !spin) v.innerHTML = loading();
    try { await fn(v); } catch (e) { if (e.message !== '401') v.innerHTML = `<div class="card">${emptyBox('ban', e.message)}<button class="btn ghost" id="retry">Réessayer</button></div>`, $('#retry') && ($('#retry').onclick = () => render()); }
    ref.classList.remove('spin');
  }
  const back = (label = 'Retour') => `<button class="btn ghost sm mb-12" data-back>‹ ${esc(label)}</button>`;
  // « ‹ Retour » à l'écran : même effet que le bouton retour du téléphone
  function bindBack(v) { const b = $('[data-back]', v); if (b) b.onclick = () => { if (!(window.__wpBack && window.__wpBack())) go('more'); }; }

  async function loadZones() {
    S.zones = await api('/zones');
    if (!S.zones.some((z) => z.id === S.zone)) S.zone = S.zones[0]?.id || null;
    store.set('wp_zone', S.zone);
    const zp = $('#zp');
    zp.hidden = S.zones.length < 1;
    zp.innerHTML = S.zones.map((z) => `<option value="${esc(z.id)}" ${z.id === S.zone ? 'selected' : ''}>${esc(z.name)}${z.locality ? ' · ' + esc(z.locality) : ''}</option>`).join('');
  }
  const zoneObj = () => S.zones.find((z) => z.id === S.zone) || {};

  // ====================================================================== GÉRANT : ACCUEIL
  const VIEWS = {};
  VIEWS.home = async (v) => {
    await loadZones();
    if (!S.zone) { v.innerHTML = `<div class="card">${emptyBox('wifi', 'Aucune zone : crée ta première zone depuis le tableau de bord complet (Plus › Tableau de bord complet).')}</div>`; return; }
    const z = zoneObj();
    setTitle(z.name || 'Accueil', 'Tableau de bord');
    const [st, live] = await Promise.all([api(`/stats?${zq()}&days=30`), api(`/live?${zq()}`)]);
    const k = st.kpi || {}, s = live.status, online = s && s.age != null && s.age < 180;
    const wan = !z.wan2_port ? '' : z.wan === '2' ? ' · sur la 4G de secours' : z.wan === '1' ? ' · Starlink' : '';
    const openAlerts = (live.alerts || []).filter((a) => !a.resolved_at);
    v.innerHTML = `
      <div class="card status tap" data-go="more" data-sub="router"><span class="dot ${online ? 'ok' : 'bad'}"></span><div class="t"><b>${online ? 'Routeur en ligne' : 'Routeur hors ligne'}</b>
        <span>${s ? `${esc(s.board || 'MikroTik')} · synchro ${ago(z.last_sync_at)}${wan}` : 'Jamais connecté'}</span></div>
        <span class="badge b-br">${N(s?.active)} connecté${(s?.active || 0) > 1 ? 's' : ''}</span></div>
      <div id="hHealth"></div>
      <div class="kpis">
        <div class="kpi hero tap" data-go="sales" data-days="1"><small>Ventes aujourd'hui</small><b>${F(k.today_gross)}</b><span>${N(k.today_tickets)} vente${k.today_tickets > 1 ? 's' : ''}</span></div>
        <div class="kpi tap" data-go="sales" data-days="7"><small>7 jours</small><b>${F(k.week_gross)}</b></div>
        <div class="kpi tap" data-go="sales" data-days="30"><small>30 jours</small><b>${F(k.month_gross)}</b><span>net ${F(k.month_net)}</span></div>
        <div class="kpi tap" data-go="live"><small>Pic du jour</small><b>${N(live.peak_today)}</b><span>clients en même temps</span></div>
        <div class="kpi tap" data-go="codes" data-filter="all"><small>Codes sur le routeur</small><b>${N(s?.users)}</b></div>
      </div>
      <div class="sec-title">Actions rapides</div>
      <div class="actions">
        <button class="qa" data-qa="sell"><span class="ic">${I('cash')}</span>Vendre</button>
        <button class="qa or" data-qa="kick_all"><span class="ic">${I('plug')}</span>Tout couper</button>
        <button class="qa" data-qa="backup"><span class="ic">${I('save')}</span>Sauvegarde</button>
        <button class="qa red" data-qa="reboot"><span class="ic">${I('power')}</span>Redémarrer</button>
      </div>
      ${openAlerts.length ? `<div class="sec-title">Alertes en cours</div><div class="list">${openAlerts.map((a) => `<div class="item" data-go="more" data-sub="alerts"><div class="av" style="background:var(--${a.level === 'bad' ? 'bad' : 'warn'}-bg);color:var(--${a.level === 'bad' ? 'bad' : 'warn'})">${I('bell')}</div>
        <div class="tx"><b>${esc(a.message)}</b><span>${dt(a.created_at)}</span></div></div>`).join('')}</div>` : ''}
      <div class="sec-title">Stock de codes en ligne</div>
      <div class="list">${(st.stock || []).filter((p) => p.active).map((p) => { const pc = Math.min(100, Math.round(p.free / (st.stock_target || 60) * 100));
        return `<div class="item" data-go="codes" data-filter="available" data-pricing="${p.id}"><div class="av">${I('tag')}</div><div class="tx"><b>${esc(p.label)}</b><div class="prog"><div style="width:${pc}%;background:${p.free < 10 ? 'var(--bad)' : 'var(--brand2)'}"></div></div></div>
          <div class="rt"><b>${N(p.free)}</b><span class="note">${F(p.price)}</span></div></div>`; }).join('') || emptyBox('tag', 'Aucun forfait')}</div>`;
    api('/health?' + zq()).then((h) => { const o = $('#hHealth', v); if (o) { o.innerHTML = `<div class="card status tap mb-12" id="hhc"><span class="dot ${h.level}"></span><div class="t"><b>Santé du réseau : ${HL[h.level].toLowerCase()}</b><span>${h.bad + h.warn ? esc(h.checks[0].title) + (h.bad + h.warn > 1 ? ` · et ${h.bad + h.warn - 1} autre(s) point(s)` : '') : 'Aucun signe de panne à venir'}</span></div><span class="chev">${I('chev')}</span></div>`; $('#hhc', o).onclick = () => go('more', 'health'); } }).catch(() => {});
    v.onclick = async (e) => {
      const b = e.target.closest('[data-qa]'); if (!b) return;
      const q = b.dataset.qa;
      if (q === 'sell') return go('sell');
      const txt = { kick_all: ['Déconnecter tout le monde ?', 'Les clients gardent leur temps restant et devront retaper leur code.', 'Tout déconnecter'],
        backup: ['Sauvegarder le routeur ?', 'Crée la sauvegarde wz-auto dans les fichiers du routeur.', 'Sauvegarder'],
        reboot: ['Redémarrer le routeur ?', 'Tout le monde est coupé 1 à 2 minutes.', 'Redémarrer'] }[q];
      if (!await confirmSheet(txt[0], txt[1], txt[2], q !== 'backup')) return;
      try { await api('/commands', { body: { zoneId: S.zone, kind: q } }); toast('Commande envoyée au routeur ✓'); } catch (x) { oops(x); }
    };
  };

  // vente directe (espèces / Mobile Money reçu) par le gérant
  async function adminSell(v) {
    await loadZones();
    const z = zoneObj();
    setTitle('Vendre', z.name);
    const st = await api(`/stats?${zq()}&days=1`);
    const offers = (st.stock || []).filter((p) => p.active);
    const k = st.kpi || {};
    let chosen = null;
    v.innerHTML = `<div class="kpis"><div class="kpi hero tap" data-go="sales" data-days="1"><small>Ventes aujourd'hui</small><b>${F(k.today_gross)}</b><span>${N(k.today_tickets)} vente${k.today_tickets > 1 ? 's' : ''}</span></div></div>
      <div class="sec-title">Choisis le forfait</div>
      <div class="offers">${offers.map((o) => `<button class="offer" data-o="${o.id}" ${o.free > 0 ? '' : 'disabled'}><b>${esc(o.label)}</b><div class="px">${F(o.price)}</div><small>${o.free > 0 ? N(o.free) + ' en stock' : 'épuisé'}</small></button>`).join('') || emptyBox('tag', 'Aucun forfait en vente')}</div>
      <label class="f" for="sm">Paiement</label><select class="in" id="sm"><option value="ESPECES">Espèces</option><option value="MOMO_DIRECT">Mobile Money reçu</option></select>
      <label class="f" for="sp">Numéro du client (facultatif)</label><input class="in" id="sp" type="tel" inputmode="tel" placeholder="07 00 00 00 00">
      <p class="note" style="margin:6px 2px 0">Avec son numéro, le code arrive aussi dans sa conversation Mon Wi-Fi s'il en a une.</p>
      <button class="btn mt-14" id="sg" disabled>Choisis un forfait</button>
      <div class="sec-title">Autres ventes</div><div class="list">
        <div class="item" data-go="more" data-sub="accounts"><div class="av">${I('users')}</div><div class="tx"><b>Recharger un compte client</b><span>Identifiant + mot de passe, rechargeable</span></div><span class="chev">${I('chev')}</span></div>
        <div class="item" data-go="more" data-sub="msgs"><div class="av">${I('chat')}</div><div class="tx"><b>Vendre dans une conversation</b><span>Ouvre la conversation du client, touche « + »</span></div><span class="chev">${I('chev')}</span></div></div>`;
    if (!offers.length) return;
    $('.offers', v).onclick = (e) => { const b = e.target.closest('[data-o]'); if (!b || b.disabled) return;
      $$('.offer', v).forEach((x) => x.classList.toggle('sel', x === b)); chosen = offers.find((o) => String(o.id) === b.dataset.o);
      $('#sg', v).disabled = false; $('#sg', v).textContent = `Vendre « ${chosen.label} » — ${F(chosen.price)}`; };
    $('#sg', v).onclick = async () => {
      if (!chosen) return;
      const method = $('#sm', v).value, phone = $('#sp', v).value;
      if (!await confirmSheet(`Vendre « ${chosen.label} » ?`, `Encaisse ${F(chosen.price)} ${method === 'ESPECES' ? 'en espèces' : 'par Mobile Money'} : la vente est enregistrée et un code est attribué.`, 'Vendre')) return;
      $('#sg', v).disabled = true;
      try {
        const r = await api('/sell', { body: { zoneId: S.zone, pricingId: chosen.id, method, phone } });
        saleResult({ ...r, commission: null }, phone, { zone: z.name || '', dial: z.dial_code || '225' });
        adminSell(v).catch(oops);
      } catch (x) { oops(x); $('#sg', v).disabled = false; }
    };
  }

  // ====================================================================== GÉRANT : EN DIRECT
  let liveQ = '';   // recherche dans les clients connectés (gardée pendant les actualisations)
  // En direct : débit de la zone en ce moment (courbe des 5 dernières minutes), qui consomme, données du jour, clients connectés
  // remplace le contenu d'un bloc en gardant les éléments existants : seuls les textes et attributs modifiés changent
  function morph(el, html) {
    if (!el) return; const t = document.createElement(el.tagName); t.innerHTML = html;
    const sync = (a, b) => {
      if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) { a.replaceWith(b.cloneNode(true)); return; }
      if (a.nodeType === 3 || a.nodeType === 8) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
      if (a.nodeType !== 1) return;
      for (const at of [...a.attributes]) if (!b.hasAttribute(at.name)) a.removeAttribute(at.name);
      for (const at of [...b.attributes]) if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
      kids(a, b);
    };
    const kids = (a, b) => {
      const A = [...a.childNodes], Bn = [...b.childNodes];
      Bn.forEach((n, i) => (A[i] ? sync(A[i], n) : a.appendChild(n.cloneNode(true))));
      for (let i = Bn.length; i < A.length; i++) A[i].remove();
    };
    kids(el, t);
  }
  const LIVE_LAST = {};   // zone -> derniers relevés affichés : la page revient aussitôt avec eux, puis se met à jour
  const LIVE_HIST = {};   // zone -> [{ t, down, up }] : relevés de la session, gardés quand on change d'écran
  let liveTok = 0, live24 = 'clients';
  let dPer = '24h', dFrom = '', dTo = '', dUse = null, dKey = '';   // période des données consommées (En direct)
  const pctOf = (x, cap) => (cap > 0 ? Math.min(100, Math.round(x * 100 / cap)) : null);
  function liveSpark(h) {
    if (h.length < 2) return '<div class="note tc" style="padding:22px 0">La courbe se dessine au fil des relevés (toutes les 10 s)…</div>';
    const W = 300, H = 80, mx = Math.max(1, ...h.map((p) => Math.max(p.down, p.up))) * 1.12;
    const t0 = h[0].t, t1 = h[h.length - 1].t || t0 + 1, X = (t) => ((t - t0) / Math.max(1, t1 - t0)) * W, Y = (b) => H - (b / mx) * H;
    const line = (k) => h.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p[k]).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:90px;display:block">
      <path d="${line('down')} L${W},${H} L0,${H} Z" fill="var(--accent)" opacity=".18"/><path d="${line('down')}" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/>
      <path d="${line('up')}" fill="none" stroke="var(--brand2)" stroke-width="1.6" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/></svg>
      <div class="bars-l"><span>il y a ${Math.max(1, Math.round((Date.now() - t0) / 60000))} min</span><span>maintenant</span></div>`;
  }
  VIEWS.live = async (v) => {
    if (!S.zones.length) await loadZones();
    setTitle('En direct', zoneObj().name);
    const tok = ++liveTok, zone = S.zone, here = S.view;
    const keep = LIVE_LAST[zone] || {};
    let d = keep.d, bw = keep.bw || null, lastLive = 0;
    if (!d) { d = await api(`/live?${zq()}`); lastLive = Date.now(); }
    const H = (LIVE_HIST[zone] = LIVE_HIST[zone] || []);
    v.innerHTML = `<div class="card mb-12" id="lvHero"></div>
      <div class="kpis" id="lvK"></div>
      <div class="card mb-12"><div style="display:flex;justify-content:space-between;align-items:center"><h3 style="margin:0">Qui consomme en ce moment</h3><button class="btn ghost sm" id="lvAll" style="width:auto">Tout voir</button></div><div id="lvTop" class="mt-8"></div></div>
      <div class="card mb-12"><h3>Répartition du débit</h3><div id="lvMix"></div></div>
      <div class="card mb-12"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><h3 style="margin:0" id="lvT">Sur 24 h</h3>
        <div class="chips" style="margin:0"><button class="chip ${live24 === 'clients' ? 'on' : ''}" data-l24="clients">Clients</button><button class="chip ${live24 === 'data' ? 'on' : ''}" data-l24="data">Données</button></div></div><div id="lvPer"></div><div id="lv24"></div></div>
      <div class="sec-title">Clients connectés</div>
      <div class="searchbar"><input class="in" id="lq" type="search" placeholder="Code, appareil, marque, MAC ou IP" value="${esc(liveQ)}" autocomplete="off"></div>
      <div class="list" id="llist"></div>
      <p class="note mt-10">↓ Réception : ce que les clients téléchargent (vidéos, pages, applications). ↑ Envoi : ce qu'ils envoient (photos, messages vocaux, appels vidéo). Mis à jour toutes les 10 s pendant que cet écran est ouvert.</p>`;
    $('#lvAll', v).onclick = () => go('more', 'livebw');
    const LV = new Proxy({}, { set: (o, k, html) => (morph($('#' + k, v), html), true) });   // LV.bloc = html : mise à jour en place
    // Appareil : type + marque d'après le nom qu'il donne au réseau ; adresse MAC aléatoire = téléphone récent
    const priv = (c) => c.priv ?? /^.[26AE]/i.test(c.mac || '');
    const devName = (c) => [c.db, c.host].filter(Boolean).join(' · ') || (priv(c) ? 'Téléphone (adresse privée)' : 'Appareil sans nom');
    const devIco = (c) => I(({ phone: 'mobile', tablet: 'tablet', pc: 'laptop', tv: 'tv' })[c.dt || (priv(c) ? 'phone' : '')] || 'help');
    const acctName = (a) => (a ? (a.type === 'client' ? cliName(a) : a.name || a.login) : '');
    const acctBox = (a) => {
      if (!a) return '';
      const raw = String(a.phone || '').replace(/\D/g, ''), tel = raw.length === 10 ? '225' + raw : raw;
      return `<div class="sec-title mt-14">${a.type === 'client' ? 'Compte Mon Wi-Fi' : 'Compte client (identifiant)'}</div>
        <div class="kv"><span>Nom</span><b>${esc(acctName(a))}</b>${a.type === 'account' ? `<span>Identifiant</span><b>${esc(a.login)}</b>` : ''}
          ${tel ? `<span>Téléphone</span><b>+${esc(tel)}</b>` : ''}${a.created_at ? `<span>Compte créé le</span><b>${dt(a.created_at)}</b>` : ''}
          ${a.last_seen_at ? `<span>Dernière visite</span><b>${ago(a.last_seen_at)}</b>` : ''}${a.codes != null ? `<span>Codes du compte</span><b>${N(a.codes)}</b>` : ''}</div>
        ${tel ? `<div class="grid2 mt-8"><a class="btn soft tdn" href="tel:+${tel}">${I('phone')} Appeler</a><a class="btn wa tdn" href="https://wa.me/${tel}" target="_blank" rel="noopener">WhatsApp</a></div>
          <div class="grid2 mt-8"><a class="btn soft tdn" href="sms:+${tel}">SMS</a><button class="btn soft" data-acp="+${tel}">Copier le numéro</button></div>` : ''}
        ${a.type === 'client' ? '<div class="stack mt-8"><button class="btn soft" data-acct>Voir le compte et ses codes</button></div>' : ''}`;
    };
    const hay = (c) => [c.user, c.label, acctName(c.acct), c.acct?.phone, c.db, c.host, c.mac, String(c.mac || '').replace(/[:-]/g, ''), c.ip, devName(c),
      ({ phone: 'téléphone', pc: 'ordinateur pc', tablet: 'tablette', tv: 'télé tv' })[c.dt || (priv(c) ? 'phone' : '')] || ''].join(' ').toLowerCase();
    const rateOf = (mac) => bw?.list.find((x) => x.mac === String(mac || '').toUpperCase());
    let list = [], shown = [];
    const drawHero = () => {
      const tot = bw ? (bw.total || bw.sum) : null, cap = bw?.cap, pd = tot && cap ? pctOf(tot.down, cap.down) : null, pu = tot && cap ? pctOf(tot.up, cap.up) : null;
      const st = !bw ? 'connexion au routeur…' : bw.age == null ? 'en attente du premier relevé du routeur (jusqu’à 1 min)…' : bw.age > 40 ? `dernier relevé il y a ${bw.age} s` : `<span style="color:var(--ok)">●</span> en direct · relevé il y a ${bw.age} s`;
      const gauge = (p, lbl) => (p == null ? '' : `<div class="mt-8"><div style="display:flex;justify-content:space-between;font-size:12px"><span>${lbl}</span><b>${p} %</b></div>
        <div style="height:8px;border-radius:4px;background:var(--line);overflow:hidden"><div style="height:100%;width:${p}%;background:${p >= 85 ? 'var(--bad)' : p >= 60 ? 'var(--warn)' : 'var(--ok)'};transition:width .6s"></div></div></div>`);
      LV.lvHero = `<div style="display:flex;justify-content:space-between;align-items:baseline"><h3 style="margin:0">Débit en ce moment</h3><span class="note" style="font-size:12px">${st}</span></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0 4px">
          <div><div class="fine">↓ Réception</div><b style="font-size:28px;color:var(--accent)">${tot ? rate(tot.down) : '—'}</b></div>
          <div><div class="fine">↑ Envoi</div><b style="font-size:28px;color:var(--brand2)">${tot ? rate(tot.up) : '—'}</b></div></div>
        ${liveSpark(H)}
        ${gauge(pd, `Internet utilisé en réception (plafond ${cap ? rate(cap.down) : ''})`)}${gauge(pu, `Internet utilisé en envoi (plafond ${cap ? rate(cap.up) : ''})`)}
        ${pd != null && pd >= 85 ? '<div class="note mt-8" style="color:var(--bad);font-weight:600">La connexion est presque pleine : tout le monde ralentit. Regarde qui consomme le plus ci-dessous.</div>' : ''}`;
    };
    const drawKpis = () => {
      const today = (d.vol_hours || []).reduce((a, h) => ({ dl: a.dl + h.dl, ul: a.ul + h.ul }), { dl: 0, ul: 0 });
      const active = bw && bw.age != null ? bw.list.filter((x) => x.kind !== 'none' && x.down + x.up > 20000).length : null, nPortal = bw ? bw.list.filter((x) => x.kind === 'none').length : 0;
      LV.lvK = `<div class="kpi tap" id="kc"><small>Connectés</small><b>${N(list.length)}</b><span>avec un code</span></div>
        <div class="kpi tap" data-go="codes" data-filter="used"><small>Pic du jour</small><b>${N(d.peak_today)}</b><span>voir les codes utilisés</span></div>
        <div class="kpi tap" id="kd"><small>Données sur 24 h</small><b>${vol(today.dl + today.ul)}</b><span>↓ ${vol(today.dl)} · ↑ ${vol(today.ul)}</span></div>
        <div class="kpi tap" id="kv"><small>Clients avec code aujourd’hui</small><b>${d.visits_today ? N(d.visits_today.n) : '—'}</b><span>voir hier, semaine, mois</span></div>
        <div class="kpi tap" id="kr"><small>Routeurs sur le réseau</small><b>${d.net ? N(1 + d.net.equip) : '—'}</b><span>${d.net ? '1 MikroTik + ' + N(d.net.equip) + ' point(s) d’accès' + (d.net.down ? ' · ' + N(d.net.down) + ' hors service' : '') : ''}</span></div>
        <div class="kpi tap" id="ka"><small>Actifs maintenant</small><b>${active == null ? '—' : N(active)}</b><span>${active != null ? 'ont internet' + (nPortal ? ' · ' + N(nPortal) + ' sans code sur le portail' : '') : 'en attente du routeur'}</span></div>`;
      $('#kc', v).onclick = () => $('.sec-title', v).scrollIntoView({ behavior: 'smooth' });
      $('#ka', v).onclick = () => go('more', 'livebw');
      $('#kv', v).onclick = () => go('more', 'visits');
      $('#kr', v).onclick = () => go('more', 'aploc');   // tous les appareils actifs, avec leur débit
      $('#kd', v).onclick = () => { live24 = 'data'; $$('[data-l24]', v).forEach((x) => x.classList.toggle('on', x.dataset.l24 === 'data')); dPer = '24h'; drawPer(); draw24(); $('#lv24', v).scrollIntoView({ behavior: 'smooth', block: 'center' }); };
      $$('[data-go]', $('#lvK', v)).forEach((x) => { x.onclick = () => { codeFilter = x.dataset.filter || 'all'; go(x.dataset.go); }; });
    };
    const drawTop = () => {
      if (!bw) { LV.lvTop = loading(); return; }
      const tot = Math.max(1, (bw.total || bw.sum).down, bw.sum.down), top = bw.list.filter((x) => x.kind !== 'none' && x.down + x.up > 0).slice(0, 5);
      LV.lvTop = top.length ? top.map((x) => {
        const nm = x.who || x.name || x.brand || (x.code ? 'Code ' + x.code : 'Appareil ' + x.mac.slice(-5)), p = Math.round(x.down * 100 / tot);
        return `<div style="margin:10px 0"><div style="display:flex;justify-content:space-between;gap:8px"><span class="mw0" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><b>${esc(nm)}</b>${x.code ? ` <span class="code" style="font-size:12px">${esc(x.code)}</span>` : ''}</span>
          <span style="white-space:nowrap"><b>↓ ${rate(x.down)}</b> <span class="note">↑ ${rate(x.up)}</span></span></div>
          <div style="height:6px;border-radius:3px;background:var(--line);margin-top:4px;overflow:hidden"><div style="height:100%;width:${Math.min(100, p)}%;background:var(--accent);transition:width .6s"></div></div>
          <div class="note" style="font-size:12px">${p} % de la réception totale${x.plan ? ' · ' + esc(x.plan) : ''}</div></div>`;
      }).join('') : '<p class="note">Personne ne consomme en ce moment.</p>';
    };
    const drawMix = () => {
      if (!bw) { LV.lvMix = loading(); return; }
      const sum = (f) => bw.list.filter(f).reduce((a, x) => a + x.down, 0), all = Math.max(1, bw.sum.down);
      const row = (lbl, b, n, col) => `<div style="margin:8px 0"><div style="display:flex;justify-content:space-between"><span>${lbl} <span class="note">· ${N(n)}</span></span><b>${rate(b)}</b></div>
        <div style="height:6px;border-radius:3px;background:var(--line);overflow:hidden"><div style="height:100%;width:${Math.round(b * 100 / all)}%;background:${col}"></div></div></div>`;
      const by = (k) => bw.list.filter((x) => x.kind === k), dt2 = (t) => bw.list.filter((x) => (x.dt || 'phone') === t);
      LV.lvMix = `<div class="fine">Par type d’accès</div>
        ${row('Avec code', sum((x) => x.kind === 'code'), by('code').length, 'var(--accent)')}${row('Accès libres', sum((x) => x.kind === 'free'), by('free').length, 'var(--brand2)')}${row('Sans code (sur le portail)', sum((x) => x.kind === 'none'), by('none').length, 'var(--muted)')}
        <div class="fine mt-10">Par appareil</div>
        ${row('Téléphones et tablettes', sum((x) => !x.dt || x.dt === 'phone' || x.dt === 'tablet'), dt2('phone').length + bw.list.filter((x) => x.dt === 'tablet').length, 'var(--accent)')}${row('Ordinateurs', sum((x) => x.dt === 'pc'), dt2('pc').length, 'var(--brand2)')}${row('Télévisions', sum((x) => x.dt === 'tv'), dt2('tv').length, 'var(--warn)')}`;
    };
    // Données consommées par jour, semaine, mois ou entre deux dates (même source que l'écran Consommation)
    const DP = [['24h', '24 h'], ['day', 'Par jour'], ['week', 'Par semaine'], ['month', 'Par mois'], ['dates', 'Dates']];
    const dRange = () => { const t = new Date(), to = ymd(t);
      if (dPer === 'day') return [ymd(daysAgo(29)), to, 'day'];
      if (dPer === 'week') return [ymd(daysAgo(83)), to, 'week'];
      if (dPer === 'month') return [ymd(new Date(t.getFullYear(), t.getMonth() - 11, 1)), to, 'month'];
      const a = dFrom || ymd(daysAgo(6)), b = dTo || to; return a <= b ? [a, b, ''] : [b, a, '']; };
    const loadPer = async () => {
      const [a, b, st] = dRange(), key = [zone, dPer, a, b].join('|'); dKey = key; dUse = null; draw24();
      try { const r = await api(`/usage?${zq()}&from=${a}&to=${b}${st ? '&step=' + st : ''}&limit=1`); if (dKey === key) { dUse = r; draw24(); } }
      catch (e) { if (dKey === key) { dUse = { err: e.message }; draw24(); } }
    };
    const drawPer = () => {
      const on = live24 === 'data', [a, b] = dRange();
      $('#lvPer', v).innerHTML = !on ? '' : `<div class="chips mt-8" style="margin-bottom:0">${DP.map(([k, l]) => `<button class="chip ${dPer === k ? 'on' : ''}" data-dp="${k}">${l}</button>`).join('')}</div>
        ${dPer === 'dates' ? `<div class="grid2 mt-8"><div><label class="f" for="dpf">Du</label><input class="in" type="date" id="dpf" value="${a}" max="${ymd(new Date())}"></div><div><label class="f" for="dpt">Au</label><input class="in" type="date" id="dpt" value="${b}" max="${ymd(new Date())}"></div></div>` : ''}`;
      $$('[data-dp]', v).forEach((x) => { x.onclick = () => { dPer = x.dataset.dp; drawPer(); if (dPer === '24h') draw24(); else loadPer(); }; });
      if ($('#dpf', v)) $('#dpf', v).onchange = $('#dpt', v).onchange = () => { dFrom = $('#dpf', v).value; dTo = $('#dpt', v).value; if (dFrom && dTo) loadPer(); };
    };
    const draw24 = () => {
      const per = live24 === 'data' && dPer !== '24h'; $('#lvT', v).textContent = per ? 'Données' : 'Sur 24 h';
      if (per) {
        if (!dUse) { LV.lv24 = loading(); return; }
        if (dUse.err) { LV.lv24 = `<p class="note">${esc(dUse.err)}</p>`; return; }
        const u = dUse, tv = (x) => x.dl + x.ul, rows = u.series.filter((x) => tv(x) > 0).reverse();
        LV.lv24 = `<div class="mt-10"><b class="fs-26">${vol(tv(u.total))}</b><div class="note">du ${dayFr(u.from)} au ${dayFr(u.to)} · ↓ ${vol(u.total.dl)} · ↑ ${vol(u.total.ul)}</div></div>
          ${barsHtml(u.series, u.step)}
          <div class="list mt-10">${rows.slice(0, 31).map((x) => `<div class="item" style="cursor:default"><div class="tx"><b>${tLabel(x.t, u.step)}</b><span>↓ ${vol(x.dl)} · ↑ ${vol(x.ul)}</span></div><b>${vol(tv(x))}</b></div>`).join('') || '<p class="note">Aucune consommation enregistrée sur cette période.</p>'}</div>
          <p class="note" style="font-size:12px">Classement des clients et autres détails : Plus › Consommation.</p>`;
        return;
      }
      const data = live24 === 'data', rows = data ? (d.vol_hours || []) : (d.hours || []), val = (h) => (data ? h.dl + h.ul : h.max), mx = Math.max(1, ...rows.map(val));
      const best = rows.reduce((a, h) => (val(h) > val(a || h) ? h : a || h), null);
      LV.lv24 = `<div class="bars">${rows.map((h) => `<div title="${h.h} h : ${data ? vol(val(h)) : val(h)}" style="height:${Math.round(val(h) / mx * 100)}%"></div>`).join('')}</div>
        <div class="bars-l"><span>${esc(rows[0]?.h || '')} h</span><span>maintenant</span></div>
        <p class="note" style="font-size:12px">${data ? `Données consommées par heure (réception + envoi). Heure la plus chargée : <b>${esc(best?.h || '—')} h</b> (${vol(best ? val(best) : 0)}).`
          : `Nombre de clients connectés par heure. Heure la plus fréquentée : <b>${esc(best?.h || '—')} h</b> (${best ? val(best) : 0} clients).`}</p>`;
    };
    $$('[data-l24]', v).forEach((b) => { b.onclick = () => { live24 = b.dataset.l24; $$('[data-l24]', v).forEach((x) => x.classList.toggle('on', x === b)); drawPer(); if (live24 === 'data' && dPer !== '24h') loadPer(); else draw24(); }; });
    drawPer(); if (live24 === 'data' && dPer !== '24h') loadPer();
    const drawList = () => {
      const q = liveQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
      shown = q.length ? list.filter((c) => { const h = hay(c); return q.every((w) => h.includes(w)); }) : list;
      LV.llist = shown.length ? shown.map((c, i) => { const trial = /^T-/.test(c.user || ''), r = rateOf(c.mac);
        return `<div class="item" data-i="${i}"><div class="av">${trial ? I('gift') : devIco(c)}</div><div class="tx"><b>${trial ? 'Essai gratuit' : `<span class="code">${esc(c.user)}</span>`} <span style="font-weight:500">${esc(devName(c))}</span></b>
          <span>${c.acct?.type === 'client' ? '👤 ' + esc(acctName(c.acct)) + ' · ' : ''}${esc(c.label || '')} · depuis ${dur(c.up)}${c.left ? ' · reste ' + dur(c.left) : ''}</span></div>
          <div class="rt" style="text-align:right;white-space:nowrap"><b>${r && r.down + r.up > 0 ? '↓ ' + rate(r.down) : bytes(c.dl)}</b><span class="note">${r && r.down + r.up > 0 ? '↑ ' + rate(r.up) : 'au total'}</span></div></div>`;
      }).join('') : emptyBox('live', list.length ? 'Aucun client ne correspond à la recherche.' : 'Personne n\'est connecté pour l\'instant.');
    };
    const setData = () => { list = (d.sessions || []).slice().sort((a, b) => ((rateOf(b.mac)?.down || 0) - (rateOf(a.mac)?.down || 0)) || ((b.dl || 0) - (a.dl || 0))); };
    const drawAll = () => { setData(); drawHero(); drawKpis(); drawTop(); drawMix(); drawList(); };
    drawAll(); draw24();
    $('#lq', v).oninput = (e) => { liveQ = e.target.value; drawList(); };
    $('#llist', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const c = shown[+it.dataset.i], r = rateOf(c.mac);
      sheet(`<h2>${/^T-/.test(c.user) ? 'Essai gratuit' : esc(c.user)}</h2><div class="sub">${esc(c.label || '')}</div>
        <div class="kv"><span>Appareil</span><b>${devIco(c)} ${esc(devName(c))}</b><span>Débit en ce moment</span><b>${r ? '↓ ' + rate(r.down) + ' · ↑ ' + rate(r.up) : '—'}</b><span>Adresse MAC</span><b>${esc(c.mac)}</b><span>Adresse</span><b>${esc(c.ip)}</b><span>Connecté depuis</span><b>${dur(c.up)}</b>
          <span>Téléchargé</span><b>${bytes(c.dl)}</b><span>Envoyé</span><b>${bytes(c.ul)}</b><span>Temps restant</span><b>${c.left != null ? dur(c.left) : '—'}</b>${c.started ? '<span>Activé le</span><b>' + dt(c.started) + '</b>' : ''}${c.ends ? '<span>Fin du délai</span><b>' + dt(c.ends) + '</b>' : ''}${recharges(c.trail)}</div>
        ${acctBox(c.acct)}
        <div class="stack">${/^T-/.test(c.user) ? '' : `<button class="btn soft" data-lim>${I('gauge')} Limiter son débit</button>`}<button class="btn soft" data-k>${I('plug')} Déconnecter (il garde son temps)</button><button class="btn danger" data-b>${I('ban')} Bloquer cet appareil</button></div>`, (el, close) => {
        if ($('[data-lim]', el)) $('[data-lim]', el).onclick = () => { close(); limitSheet(c.user); };
        if ($('[data-acct]', el)) $('[data-acct]', el).onclick = () => { close(); clientSheet(c.acct); };
        if ($('[data-acp]', el)) $('[data-acp]', el).onclick = () => copy($('[data-acp]', el).dataset.acp);
        $('[data-k]', el).onclick = async () => { try { await api('/commands', { body: { zoneId: S.zone, kind: 'kick', mac: c.mac } }); close(); toast('Déconnexion envoyée ✓'); } catch (x) { oops(x); } };
        $('[data-b]', el).onclick = async () => {
          close();
          const h = await promptSheet('Bloquer l\'appareil', 'Durée en heures (vide = toujours)', { inputmode: 'decimal', ok: 'Bloquer', sub: c.mac });
          if (h === null) return;
          try { await api('/devices', { body: { zoneId: S.zone, mac: c.mac, name: 'Bloqué (' + (c.user || '').slice(0, 12) + ')', kind: 'block', hours: h || undefined } }); toast('Appareil bloqué ✓'); } catch (x) { oops(x); }
        };
      });
    };
    // relevés en direct : débit toutes les 4 s, clients et données toutes les 30 s
    const alive = () => tok === liveTok && S.view === here && !S.sub && S.zone === zone && S.token && document.body.contains(v);
    while (alive()) {
      if (document.visibilityState === 'visible') {
        try {
          const prevAt = bw && bw.age != null ? Date.now() - bw.age * 1000 : 0;
          bw = await api('/bw-live?' + zq()); if (!alive()) break;
          const at = bw.age != null ? Date.now() - bw.age * 1000 : 0, tot = bw.total || bw.sum;
          if (at && Math.abs(at - prevAt) > 2000 && (!H.length || at - H[H.length - 1].t > 2000)) { H.push({ t: at, down: tot.down, up: tot.up }); while (H.length && Date.now() - H[0].t > 5 * 60000) H.shift(); }
          if (Date.now() - lastLive > 30000) { lastLive = Date.now(); d = await api(`/live?${zq()}`); if (!alive()) break; draw24(); }
          drawAll(); LIVE_LAST[zone] = { d, bw };
        } catch (e) { /* réseau : on réessaie au tour suivant */ }
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
  };

  // ====================================================================== GÉRANT : CODES
  let codeFilter = 'all', codeQ = '', codeRows = [], codePricing = '', codeSel = false;
  const codePick = new Set();   // codes cochés en mode sélection
  const CF = [['all', 'Tous', 'total'], ['available', 'Disponibles', 'available'], ['sold', 'Vendus', 'sold'], ['used', 'Utilisés', 'used'], ['expired', 'Expirés', 'expired'], ['paper', 'Papier', 'paper'], ['disabled', 'Suspendus', 'disabled']];
  function codeState(r) {
    if (r.merged_code) return '<span class="badge b-mu">Ajouté à ' + esc(r.merged_code) + '</span>';
    if (r.disabled) return '<span class="badge b-bad">Suspendu</span>';
    if (r.expired) return '<span class="badge b-mu">Expiré</span>';
    if (r.online) return '<span class="badge b-br"><i class="dot ok"></i>Connecté</span>';
    if (r.first_used_at) return '<span class="badge b-ok">En cours</span>';
    if (r.status === 'sold') return '<span class="badge b-warn">Vendu</span>';
    return '<span class="badge b-ok">Disponible</span>';
  }
  VIEWS.codes = async (v, more) => {
    if (!S.zones.length) await loadZones();
    setTitle('Codes & tickets', zoneObj().name);
    const d = await api(`/tickets?${zq()}&filter=${codeFilter}&q=${encodeURIComponent(codeQ)}${codePricing ? '&pricing=' + codePricing : ''}&limit=60&offset=${more ? codeRows.length : 0}`);
    codeRows = more ? codeRows.concat(d.rows) : d.rows;
    const c = d.count || {};
    v.innerHTML = `<div class="searchbar"><input class="in" id="cq" placeholder="Code, lot ou numéro du client" value="${esc(codeQ)}" inputmode="search"></div>
      ${codePricing ? `<div class="chips"><button class="chip on" id="cpx">Forfait : ${esc(codeRows[0]?.label || 'choisi')} ✕</button></div>` : ''}
      <div class="chips">${CF.map(([k, l, n]) => `<button class="chip ${codeFilter === k ? 'on' : ''}" data-f="${k}">${l}<span class="n">${N(c[n])}</span></button>`).join('')}</div>
      <div class="chips"><button class="chip ${codeSel ? 'on' : ''}" id="csel">${codeSel ? 'Terminer la sélection' : 'Sélectionner plusieurs codes'}</button>
        ${codeSel ? '<button class="chip" id="call">Tout cocher</button>' : ''}</div>
      <div class="list" id="cl">${codeRows.length ? codeRows.map((r, i) => `<div class="item" data-i="${i}">${codeSel ? `<input type="checkbox" data-ck="${r.id}" ${codePick.has(r.id) ? 'checked' : ''} style="width:22px;height:22px;margin-right:10px;flex:none">` : ''}<div class="tx"><b class="code">${esc(r.code)}</b>
        <span>${esc(r.label)} · ${r.sold_at ? 'vendu ' + dt(r.sold_at) : r.channel === 'paper' ? 'papier ' + esc(r.lot || '') : 'en stock'}${r.phone ? ' · ' + esc(r.phone) : ''}</span></div>
        <div class="rt">${codeState(r)}${sharedBadge(r)}</div></div>`).join('') : emptyBox('ticket', 'Aucun code ne correspond.')}</div>
      ${codeRows.length < (c.matching || 0) ? '<button class="btn ghost sm more-btn" id="cm">Afficher plus</button>' : ''}
      ${codeSel ? `<div id="cbar" style="position:sticky;bottom:0;background:var(--card,#fff);padding:10px 0;box-shadow:0 -6px 14px rgba(0,0,0,.08);border-radius:14px 14px 0 0">
        <div class="sub" id="cn" style="text-align:center;margin-bottom:8px">${codePick.size} code(s) sélectionné(s)</div>
        <div class="grid2"><button class="btn danger sm" data-a="off">Suspendre</button><button class="btn soft sm" data-a="on">Réactiver</button>
          <button class="btn ghost sm" data-a="delay">Délai</button><button class="btn danger sm" data-a="del">Supprimer</button></div></div>` : ''}`;
    let t; $('#cq', v).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { codeQ = e.target.value.trim(); VIEWS.codes(v); }, 400); };
    $$('.chips', v).forEach((c) => { c.onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { codeFilter = b.dataset.f; VIEWS.codes(v); } }; });
    if ($('#cm', v)) $('#cm', v).onclick = () => VIEWS.codes(v, true);
    if ($('#cpx', v)) $('#cpx', v).onclick = () => { codePricing = ''; VIEWS.codes(v); };
    $('#cl', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const r = codeRows[+it.dataset.i];
      if (!codeSel) return codeSheet(r, v);
      const ck = it.querySelector('[data-ck]'); if (e.target !== ck) ck.checked = !ck.checked;
      ck.checked ? codePick.add(r.id) : codePick.delete(r.id); $('#cn', v).textContent = codePick.size + ' code(s) sélectionné(s)';
    };
    $('#csel', v).onclick = () => { codeSel = !codeSel; codePick.clear(); VIEWS.codes(v); };
    if ($('#call', v)) $('#call', v).onclick = () => { codeRows.forEach((r) => codePick.add(r.id)); VIEWS.codes(v); };
    if ($('#cbar', v)) $('#cbar', v).onclick = async (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const ids = [...codePick]; if (!ids.length) return toast('Coche d\u2019abord des codes');
      try {
        if (b.dataset.a === 'del') {
          if (!await confirmSheet(`Supprimer ${ids.length} code(s) ?`, 'Le routeur les efface et coupe les clients connectés avec ces codes. Les ventes restent dans l\u2019historique.', 'Supprimer', true)) return;
          const x = await api('/tickets/delete', { body: { zone: S.zone, ids } }); toast(x.deleted + ' code(s) supprimé(s) ✓');
        } else if (b.dataset.a === 'delay') {
          const h = await promptSheet('Délai d\'utilisation', 'En heures, compté depuis la 1re connexion (vide = celui du forfait)', { inputmode: 'decimal' });
          if (h === null) return;
          const x = await api('/tickets/validity', { body: { zone: S.zone, ids, validity_h: h || null } }); toast(`Délai modifié pour ${x.changed} code(s) ✓`);
        } else {
          const dis = b.dataset.a === 'off';
          if (dis && !await confirmSheet(`Suspendre ${ids.length} code(s) ?`, 'Les clients concernés sont déconnectés.', 'Suspendre', true)) return;
          const x = await api('/tickets/disable', { body: { zone: S.zone, ids, disabled: dis } }); toast(`${x.changed} code(s) ${dis ? 'suspendu(s)' : 'réactivé(s)'} ✓`);
        }
        codePick.clear(); codeSel = false; VIEWS.codes(v);
      } catch (x) { oops(x); }
    };
  };
  // Rechargements d'un code (codes ajoutés depuis Mon Wi-Fi) : quel code, quel forfait, date et heure
  const recharges = (list) => (list || []).map((x) => '<span>Rechargé le ' + dt(x.at) + '</span><b>+ <span class="code">' + esc(x.code) + '</span> (' + esc(x.label) + ')</b>').join('');
  const tel2 = (n) => { let d = String(n || '').replace(/\D/g, ''); const c = String(S.me?.dial || zoneObj()?.dial_code || '225'); if (d.length > 10 && d.startsWith(c)) d = d.slice(c.length); return d.replace(/(\d{2})(?=\d)/g, '$1 ').trim(); };
  // WhatsApp : on demande le numéro (rempli d'avance s'il est connu), puis la conversation s'ouvre avec le message déjà écrit
  async function waAsk(msg, phone, lock) {
    const known = phone && !String(phone).includes('•') ? tel2(phone) : '';
    const n = await promptSheet('Envoyer par WhatsApp', 'Numéro WhatsApp de la personne', { type: 'tel', inputmode: 'tel', value: known, ok: 'Ouvrir WhatsApp',
      sub: 'La conversation avec ce numéro s\'ouvre, le message est déjà écrit : il ne reste qu\'à l\'envoyer.' });
    if (!n) return;
    let d = String(n).replace(/\D/g, '').replace(/^00/, ''); const c = String(S.me?.dial || zoneObj()?.dial_code || '225');
    if (d.length < 8) return toast('Numéro WhatsApp invalide', true);
    if (d.length <= 10 && !d.startsWith(c)) d = c + d;
    if (lock) { try { await lock(d); } catch (e) { oops(e); return; } }   // code : noté « WhatsApp » et réservé à ce numéro (refusé s'il est déjà à quelqu'un d'autre)
    location.href = `https://wa.me/${d}?text=${encodeURIComponent(msg)}`;
  }
  // partage d'un code (Mon Wi-Fi, WhatsApp, copié) : noté sur le code
  const shareApi = (code, id) => (body) => S.role === 'admin' ? api('/tickets/share', { body: { zone: S.zone, id, code, ...body } }) : api('/codes/share', { body: { code, ...body } });
  const copyCode = (msg, code, id) => { copy(msg); shareApi(code, id)({ via: 'copy' }).catch(() => {}); };
  const waCode = (msg, phone, code, id) => waAsk(msg, phone, (n) => shareApi(code, id)({ via: 'wa', phone: n }));
  const VIA = { app: 'Mon Wi-Fi', wa: 'WhatsApp', copy: 'Copié' };
  const viaSet = (r) => new Set((r.share_log || []).map((x) => x.via));
  const sharedLine = (r) => (r.shared_phone ? `<span>Donné à</span><b>${esc(tel2(r.shared_phone))}</b>` : '')
    + (r.share_log || []).map((x) => `<span>${VIA[x.via] || x.via}</span><b>${dt(x.at)}${x.by ? ' · ' + esc(x.by) : ''}</b>`).join('');
  const sharedBadge = (r) => { const s = viaSet(r); if (r.shared_phone && !s.size) s.add('app'); return ['app', 'wa', 'copy'].filter((k) => s.has(k)).map((k) => ` <span class="badge ${k === 'copy' ? 'b-mu' : 'b-br'}">${VIA[k]}</span>`).join(''); };
  const canApp = (r) => !viaSet(r).has('app');
  async function shareToApp(r, send) {
    const known = r.shared_phone ? tel2(r.shared_phone) : r.phone && !String(r.phone).includes('•') ? tel2(r.phone) : '';
    const n = await promptSheet('Envoyer dans Mon Wi-Fi', 'Numéro du compte Mon Wi-Fi du client', { type: 'tel', inputmode: 'tel', value: known, ok: 'Envoyer',
      sub: `Le code ${r.code} apparaîtra dans « Mes codes » de son application. Un code envoyé ne peut plus aller à un autre client.` });
    if (!n) return false;
    try {
      const x = await send(n);
      toast(x.account ? `Code envoyé dans Mon Wi-Fi du ${tel2(x.phone)} ✓` : `Code réservé au ${tel2(x.phone)} : il apparaîtra dès qu'il crée son compte Mon Wi-Fi`);
      return true;
    } catch (e) { oops(e); return false; }
  }
  function codeSheet(r, v) {
    const msg = `Votre code Wi-Fi ${zoneObj().name || ''} : ${r.code} (${r.label}). Connectez-vous au Wi-Fi puis tapez ce code.`;
    sheet(`<h2 class="code fs-26">${esc(r.code)}</h2><div class="sub">${esc(r.label)} · ${F(r.price)} ${codeState(r)}</div>
      <div class="kv"><span>Origine</span><b>${r.channel === 'paper' ? 'Papier ' + esc(r.lot || '') : 'Vente en ligne'}</b><span>Vendu</span><b>${dt(r.sold_at)}</b>
        <span>Activé le (1re connexion)</span><b>${dt(r.first_used_at)}</b><span>Fin du délai</span><b>${r.expires_at ? dt(r.expires_at) : 'à la 1re connexion + délai'}</b>${recharges(r.stacked)}${r.stacked?.length && r.limit_s ? '<span>Connexion au total</span><b>' + dur(r.limit_s) + '</b>' : ''}${r.merged_code ? '<span>Ajouté au code</span><b><span class="code">' + esc(r.merged_code) + '</span> · ' + dt(r.merged_at) + '</b>' : ''}
        <span>Client</span><b>${esc(r.phone || '—')}</b>${sharedLine(r)}</div>
      <div class="stack">${r.sold_at && canApp(r) && !r.merged_code && !r.expired && !r.disabled && !r.first_used_at ? '<button class="btn" data-sh>Envoyer dans Mon Wi-Fi du client</button>' : ''}<div class="grid2"><button class="btn soft" data-c>${I('copy')} Copier</button><button class="btn wa" data-w>WhatsApp</button></div>
        ${r.merged_code ? '<button class="btn" data-um>Détacher : en faire un code à part</button>' : r.disabled || r.expired ? `<button class="btn" data-on>Réactiver${r.expired ? ' (remis à neuf)' : ''}</button>` : '<button class="btn danger" data-off>Suspendre</button>'}
        <button class="btn ghost" data-d>Changer le délai d'utilisation</button>
        <button class="btn ghost" data-x style="color:var(--bad)">Supprimer ce code</button></div>`, (el, close) => {
      $('[data-x]', el).onclick = async () => {
        close(); if (!await confirmSheet('Supprimer ce code ?', 'Le routeur l\u2019efface' + (r.online ? ' et coupe le client connecté' : '') + '. La vente reste dans l\u2019historique.', 'Supprimer', true)) return;
        try { await api('/tickets/delete', { body: { zone: S.zone, ids: [r.id] } }); toast('Code supprimé ✓'); VIEWS.codes(v); } catch (x) { oops(x); }
      };
      $('[data-c]', el).onclick = () => { copyCode(msg, r.code, r.id); if (r.sold_at) setTimeout(() => VIEWS.codes(v), 600); };
      $('[data-w]', el).onclick = () => (r.sold_at ? waCode(msg, r.shared_phone || r.phone, r.code, r.id) : waAsk(msg, r.phone));
      if ($('[data-sh]', el)) $('[data-sh]', el).onclick = async () => { close(); if (await shareToApp(r, (n) => api('/tickets/share', { body: { zone: S.zone, id: r.id, phone: n } }))) VIEWS.codes(v); };
      const tog = async (dis) => { try { const x = await api('/tickets/disable', { body: { zone: S.zone, ids: [r.id], disabled: dis } }); close(); toast(dis ? 'Code suspendu ✓' : x.renewed ? 'Code remis à neuf ✓' : 'Code réactivé ✓'); VIEWS.codes(v); } catch (x) { oops(x); } };
      if ($('[data-on]', el)) $('[data-on]', el).onclick = () => tog(false);
      if ($('[data-um]', el)) $('[data-um]', el).onclick = async () => {
        close(); if (!await confirmSheet('Détacher ce code ?', 'Il redevient un code à part, avec ses propres règles d\'appareils. Le code ' + r.merged_code + ' perd le temps qu\'il apportait.', 'Détacher')) return;
        try { const x = await api('/tickets/' + r.id + '/unmerge', { body: { zone: S.zone } }); toast('Code ' + x.code + ' détaché ✓'); VIEWS.codes(v); } catch (y) { oops(y); }
      };
      if ($('[data-off]', el)) $('[data-off]', el).onclick = () => tog(true);
      $('[data-d]', el).onclick = async () => {
        close(); const h = await promptSheet('Délai d\'utilisation', 'En heures, compté depuis la 1re connexion (vide = celui du forfait)', { inputmode: 'decimal' });
        if (h === null) return;
        try { await api('/tickets/validity', { body: { zone: S.zone, ids: [r.id], validity_h: h || null } }); toast('Délai modifié ✓'); VIEWS.codes(v); } catch (x) { oops(x); }
      };
    });
  }

  // ====================================================================== GÉRANT : VENTES
  let salesDays = 7;
  VIEWS.sales = async (v) => {
    if (!S.zones.length) await loadZones();
    setTitle('Ventes', zoneObj().name);
    const st = await api(`/stats?${zq()}&days=${salesDays}`);
    const total = (st.daily || []).reduce((a, d) => ({ g: a.g + d.gross, n: a.n + d.net, t: a.t + d.tickets }), { g: 0, n: 0, t: 0 });
    const mx = Math.max(1, ...(st.daily || []).map((d) => d.gross));
    const CH = { gerant: 'Gérant (lui-même)', revendeur: 'Revendeurs', papier: 'Tickets papier', direct: 'Vente directe (comptoir)', portail: 'Clients · portail Wi-Fi', monwifi: 'Clients · Mon Wi-Fi', site: 'Clients · site', compte: 'Comptes', en_ligne: 'En ligne' };
    v.innerHTML = `<div class="chips">${[[1, 'Aujourd\'hui'], [7, '7 jours'], [30, '30 jours'], [90, '3 mois']].map(([d, l]) => `<button class="chip ${salesDays === d ? 'on' : ''}" data-d="${d}">${l}</button>`).join('')}</div>
      <div class="kpis"><div class="kpi hero tap" data-go="codes" data-filter="sold"><small>Chiffre d'affaires</small><b>${F(total.g)}</b><span>${N(total.t)} ventes · net ${F(total.n)}</span></div></div>
      <div class="card"><h3>Ventes par jour</h3><div class="bars">${(st.daily || []).slice(-30).map((d) => `<div title="${d.day} : ${F(d.gross)}" style="height:${Math.round(d.gross / mx * 100)}%"></div>`).join('')}</div></div>
      <button class="btn mb-12" id="sell">${I('cash')} Vendre un code</button>
      <div class="sec-title">Par canal</div><div class="list">${(st.byChannel || []).map((c) => `<div class="item" data-go="codes" data-filter="${c.channel === 'papier' ? 'paper' : 'sold'}"><div class="tx"><b>${CH[c.channel] || esc(c.channel)}</b><span>${N(c.tickets)} vente(s)</span></div><div class="rt"><b>${F(c.gross)}</b></div></div>`).join('') || emptyBox('chart', 'Aucune vente sur la période')}</div>
      <div class="sec-title">Par forfait</div><div class="list">${(st.byPricing || []).map((p) => `<div class="item" data-go="codes" data-filter="sold" data-pricing="${(st.stock || []).find((x) => x.label === p.label)?.id || ''}"><div class="tx"><b>${esc(p.label)}</b><span>${N(p.tickets)} vente(s)</span></div><div class="rt"><b>${F(p.gross)}</b></div></div>`).join('') || emptyBox('tag', '—')}</div>
      <div class="sec-title">Dernières ventes</div><div class="list">${(st.recent || []).slice(0, 25).map((p) => `<div class="item" ${p.code ? `data-go="codes" data-filter="all" data-q="${esc(p.code)}"` : 'data-info="1"'}><div class="tx"><b>${esc(p.label)} ${p.code ? `· <span class="code">${esc(p.code)}</span>` : ''}</b>
        <span>${dt(p.completed_at || p.created_at)} · ${esc(p.origin ? origLine(p) : p.reseller ? 'Revendeur ' + p.reseller : p.account ? 'Compte ' + p.account : p.method || '')} ${p.phone ? '· ' + esc(p.phone) : ''}</span></div>
        <div class="rt"><b>${F(p.amount)}</b><span class="badge ${p.status === 'success' ? 'b-ok' : p.status === 'pending' ? 'b-warn' : 'b-bad'}">${p.status === 'success' ? 'payé' : esc(p.status)}</span></div></div>`).join('') || emptyBox('cash', '—')}</div>`;
    $('.chips', v).onclick = (e) => { const b = e.target.closest('[data-d]'); if (b) { salesDays = +b.dataset.d; VIEWS.sales(v); } };
    $('#sell', v).onclick = () => go('sell');
  };

  // ====================================================================== PLUS (menu)
  VIEWS.more = async (v) => {
    const pin = !!store.get(PIN_KEY);
    if (S.role === 'admin') {
      setTitle('Plus', zoneObj().name);
      const it = (k, ic, t, s) => `<div class="item" data-s="${k}"><div class="av">${I(ic)}</div><div class="tx"><b>${t}</b><span>${s}</span></div><span class="chev">${I('chev')}</span></div>`;
      // Menu rangé par besoin : la recherche en haut filtre tout (titre, description, mots-clés)
      const nb = zoneObj().wave_pending || 0;
      const sec = (t, items) => `<section data-sec><div class="sec-title">${t}</div><div class="list">${items.join('')}</div></section>`;
      const itk = (k, ic, t, sub, kw = '', extra = '') => it(k, ic, t, sub).replace('class="item"', `class="item" data-kw="${esc((t + ' ' + sub + ' ' + kw).toLowerCase())}"`).replace('<span class="chev">', extra + '<span class="chev">');
      v.innerHTML = `<input class="in" id="mq" type="search" placeholder="Chercher : paiement, forfait, routeur, QR…" autocomplete="off" style="margin:4px 0 6px">
        ${sec('Argent', [
          itk('compta', 'chart', 'Comptabilité', 'Où va l’argent : toi, le gérant, les vendeurs, les commissions, les dépenses', 'finance argent fonds caisse depense benefice commission dette versement tresorerie bilan'),
          itk('purchases', 'wallet', 'Achats & validations', nb ? nb + ' paiement(s) à valider' : 'Tous les achats : à valider, validés, refusés', 'vente achat valider refuser capture wave orange', nb ? `<span class="badge b-warn" style="margin-right:6px">${nb}</span>` : ''),
          itk('wave', 'wallet', 'Moyens de paiement', 'Wave, Orange, MTN, Moov : choisir, numéros, liens', 'lien numero operateur'),
          itk('resellers', 'store', 'Revendeurs', 'Grossistes, détaillants, solde, droits', 'vendeur commission'),
          itk('salealerts', 'bell', 'Alertes de vente', 'Le téléphone sonne à chaque vente', 'notification son')])}
        ${sec('Clients', [
          itk('clients', 'users', 'Clients Mon Wi-Fi', 'Noms, numéros, codes : appeler ou écrire', 'telephone contact'),
          itk('msgs', 'chat', 'Messages', 'Clients, équipe de vente, annonces', 'support discussion'),
          itk('accounts', 'users', 'Comptes clients', 'Créer, recharger, suspendre', 'login abonnement')])}
        ${sec('Forfaits & portail', [
          itk('plans', 'tag', 'Forfaits', 'Prix, débit, appareils, mise en vente', 'tarif burst'),
          itk('promos', 'ticket', 'Promos gratuites', 'Accès offerts sur le portail', 'gratuit offert'),
          itk('portal', 'eye', 'Voir le portail captif', 'Ce que voit le client en se connectant', 'apercu page connexion'),
          itk('ads', 'tag', 'Portail & publicités', 'Bannières, plein écran, vidéos', 'pub image video'),
          itk('qr', 'store', 'QR codes', 'De la zone, du Wi-Fi, du site : afficher ou imprimer', 'scanner imprimer')])}
        ${sec('Réseau', [
          itk('health', 'shield', 'Santé du réseau', 'Ce qui va bien, ce qui faiblit, quoi faire avant la panne', 'etat sante surveiller prevenir panne bug proactif verifier'),
          itk('router', 'router', 'Routeur', 'État, sauvegarde, commandes à distance', 'mikrotik redemarrer'),
          itk('aploc', 'wifi', 'Localiser un point d’accès', 'Sur quelle antenne suis-je ? Emplacement et photo de chaque antenne', 'antenne bssid mac emplacement photo trouver ou'),
          itk('linediag', 'gauge', 'Diagnostic de ligne', 'Ligne lente ? Le routeur mesure câbles et liens à distance', 'lent lenteur cable vitesse perte ping antenne video'),
          itk('netdev', 'users', 'Tous les appareils', 'Avec et sans internet · conflits d’adresses', 'ip conflit telephone tv'),
          itk('devices', 'shield', 'Accès libres', 'Appareils autorisés sans code, ou bloqués', 'bloquer autoriser mac'),
          itk('zset', 'wifi', 'Réglages de la zone', 'Essai gratuit, secours 4G, réactivité', 'parametres')])}
        ${sec('Suivi', [
          itk('livebw', 'gauge', 'Débit en direct', 'Qui utilise internet maintenant', 'bande passante'),
          itk('visits', 'users', 'Fréquentation', 'Vrais clients : hier, semaine, mois', 'clients personnes appareils frequentation visites hier semaine mois'),
          itk('bw', 'gauge', 'Bande passante', 'Débit total, par forfait, clients bridés', 'limite'),
          itk('usage', 'chart', 'Consommation', 'Par heure, jour, mois · classement', 'donnees go'),
          itk('alerts', 'bell', 'Alertes', 'Pannes, stock, réseau : historique', 'probleme'),
          itk('journal', 'clock', 'Historique', 'Toutes les opérations et connexions', 'journal')])}
        ${sec('Mon compte', [
          itk('security', 'lock', 'Sécurité', 'Code de verrouillage · appareils connectés', 'pin'),
          itk('full', 'globe', 'Tableau de bord complet', 'Sur ordinateur : équipements, réglages avancés', 'admin'),
          '<div class="item" data-s="logout" data-kw="se deconnecter sortir"><div class="av tone-bad">' + I('out') + '</div><div class="tx"><b>Se déconnecter</b><span>Ferme la session sur ce téléphone</span></div></div>'])}
        <p class="note tc" id="mqNone" hidden>Rien trouvé.</p>
        <p class="note tc mt-18">WiFi Pro · gérant · <span id="appver"></span></p>`;
    } else {
      const p = S.me?.perms || {};
      setTitle('Plus', S.me?.name);
      const it = (k, ic, t, s) => `<div class="item" data-s="${k}"><div class="av">${I(ic)}</div><div class="tx"><b>${t}</b><span>${s}</span></div><span class="chev">${I('chev')}</span></div>`;
      v.innerHTML = `<div class="list">
          ${it('myqr', 'store', 'Mon QR code', 'Le client scanne et paie avec son téléphone : commission pour toi')}
          ${S.me?.manager ? it('compta', 'chart', 'Ma comptabilité', 'Mes commissions, l\'argent reçu et versé, ce qu\'on me doit') : ''}
          ${it('rmoves', 'wallet', 'Mon solde', 'Tous les mouvements')}
          ${it('rpaper', 'ticket', 'Tickets papier', 'Lots confiés par le gérant : codes à vendre en espèces')}
          ${p.phones ? it('clients', 'users', 'Clients Mon Wi-Fi', 'Noms, numéros : appeler ou écrire') : ''}
          ${p.subs ? it('rsubs', 'store', S.me?.manager ? 'Mon équipe' : 'Mes revendeurs', S.me?.manager ? 'Grossistes et revendeurs, solde, droits' : 'Créer, transférer du solde, droits') : ''}
          ${p.purchases ? it('purchases', 'wallet', 'Achats & validations', p.payments ? 'Tous les achats : à valider, validés, refusés' : 'Tous les achats de la zone et leur état') : ''}
          ${p.payments ? it('wave', 'wallet', 'Paiements par lien', 'Wave, Orange, MTN, Moov : vérifier, valider') : ''}
          ${S.me?.wave_sell ? it('wavenum', 'wallet', 'Mon numéro Wave', S.me.wave_payer ? 'Je paie depuis le ' + esc(telFmt(S.me.wave_payer, S.me.dial)) : 'À déclarer pour vendre en payant par Wave') : ''}
          ${it('security', 'lock', 'Sécurité', 'Code de verrouillage')}
          <div class="item" data-s="logout"><div class="av tone-bad">${I('out')}</div><div class="tx"><b>Se déconnecter</b><span>Ferme la session sur ce téléphone</span></div></div></div>
        <p class="note tc mt-18"><span id="appver"></span> · WiFi Pro · ${(S.me?.manager ? 'gérant de la zone' : S.me?.level === 2 ? 'revendeur' + (S.me.parent ? ' de ' + esc(S.me.parent) : '') : p.subs ? 'grossiste' : 'revendeur')}</p>`;
    }
    showVersion();
    v.onclick = async (e) => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      const s = b.dataset.s;
      if (s === 'logout') { if (await confirmSheet('Se déconnecter ?', 'Tu devras retaper ton identifiant et ton mot de passe.', 'Se déconnecter', true)) logout('', true); return; }
      if (s === 'full') { location.href = '/admin.html#home'; return; }
      if (s === 'qrwifi') { location.href = '/qr-wifi.html?zone=' + encodeURIComponent(S.zone || ''); return; }
      if (s === 'myqr') { showQr(); return; }
      if (s === 'portal') { showPortal(); return; }
      if (s === 'qrsite') { location.href = '/qr-site.html?zone=' + encodeURIComponent(S.zone || ''); return; }
      if (s === 'wavenum') { if (await setWaveNumber(S.me)) VIEWS.more(v); return; }
      if (s === 'qr') {
        sheet(`<h2>QR codes</h2><div class="list">
          <div class="item" data-q="myqr"><div class="av">${I('store')}</div><div class="tx"><b>QR code de la zone</b><span>Afficher : le client scanne, achète et paie lui-même</span></div></div>
          <div class="item" data-q="qrwifi"><div class="av">${I('wifi')}</div><div class="tx"><b>QR code Wi-Fi à imprimer</b><span>Le client scanne : connecté au Wi-Fi, portail ouvert</span></div></div>
          <div class="item" data-q="qrsite"><div class="av">${I('store')}</div><div class="tx"><b>QR code du site à imprimer</b><span>Pour le point de vente : le site s'ouvre</span></div></div></div>
          <button class="btn ghost mt-10" data-x>Fermer</button>`, (el, close) => {
          $('[data-x]', el).onclick = close;
          el.onclick = (ev) => { const q = ev.target.closest('[data-q]'); if (!q) return; close();
            if (q.dataset.q === 'myqr') showQr(); else location.href = '/' + (q.dataset.q === 'qrwifi' ? 'qr-wifi' : 'qr-site') + '.html?zone=' + encodeURIComponent(S.zone || ''); };
        });
        return;
      }
      go('more', s);
    };
    const mq = $('#mq', v);
    if (mq) mq.oninput = () => {
      const q = mq.value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      let any = false;
      $$('[data-sec]', v).forEach((sc) => {
        let n = 0;
        $$('[data-kw]', sc).forEach((x) => { const hit = !q || x.dataset.kw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(q); x.hidden = !hit; if (hit) n++; });
        sc.hidden = !n; if (n) any = true;
      });
      $('#mqNone', v).hidden = any;
    };
  };

  // version installée (application Android) ou « navigateur »
  function showVersion() {
    const el = $('#appver'); if (!el) return;
    const a = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    const w = LOADED_V ? ' (mise à jour ' + LOADED_V.slice(0, 6) + ')' : '';
    if (a && a.getInfo) a.getInfo().then((i) => { el.textContent = 'version ' + i.version + w; }).catch(() => { el.textContent = 'application' + w; });
    else {
      // pas de module Android : soit l'APK sans module, soit l'app ajoutée depuis Chrome, soit un simple onglet
      const wv = navigator.userAgent.indexOf("; wv)") >= 0, pwa = window.matchMedia && matchMedia('(display-mode: standalone)').matches;
      el.textContent = (wv ? 'application Android sans module (installe la version 1.1)' : pwa ? 'installée depuis Chrome' : 'navigateur') + w;
    }
  }

  // ---------- comptes clients (gérant)
  let accQ = '';
  // fiche d'un compte rechargeable (liste des comptes, ou fiche du client Mon Wi-Fi)
  const acctSheet = (a, offers, done) => sheet(`<h2>${esc(a.name || a.login)}</h2><div class="sub">${esc(a.login)} · ${esc(a.phone || '')}</div>
        <div class="kv"><span>Temps restant</span><b>${a.expired ? 'expiré' : dur(a.remaining_s)}</b><span>Forfait</span><b>${esc(a.plan || '—')}</b><span>Total dépensé</span><b>${F(a.spent)}</b><span>Vu</span><b>${a.last_seen_at ? ago(a.last_seen_at) : 'jamais connecté'}</b></div>
        <label class="f">Recharger avec</label><select class="in" id="ro">${offers.map((o) => `<option value="${o.id}">${esc(o.label)} — ${F(o.price)}</option>`).join('')}</select>
        <select class="in mt-8" id="rm"><option value="ESPECES">Espèces</option><option value="MOMO_DIRECT">Mobile Money reçu</option></select>
        <div class="stack"><button class="btn" data-r>Recharger le compte</button>
          <button class="btn ghost" data-p>Nouveau mot de passe</button>
          <button class="btn ${a.disabled ? 'soft' : 'danger'}" data-d>${a.disabled ? 'Réactiver' : 'Suspendre'}</button></div>`, (el, close) => {
        $('[data-r]', el).onclick = async (e) => { e.target.disabled = true; try { const r = await api(`/accounts/${a.id}/recharge`, { body: { zone: S.zone, pricingId: $('#ro', el).value, method: $('#rm', el).value } }); close(); toast(`Rechargé : ${r.plan} ✓`); done(); } catch (x) { oops(x); e.target.disabled = false; } };
        $('[data-p]', el).onclick = async () => { try { const r = await api(`/accounts/${a.id}`, { method: 'PATCH', body: { zone: S.zone, password: '' } }); close(); sheet(`<h2>Nouveau mot de passe</h2><div class="bigcode code">${esc(r.password)}</div><div class="sub tc">Donne-le à ${esc(a.name || a.login)}.</div>`); } catch (x) { oops(x); } };
        $('[data-d]', el).onclick = async () => { try { await api(`/accounts/${a.id}`, { method: 'PATCH', body: { zone: S.zone, disabled: !a.disabled } }); close(); toast('Enregistré ✓'); done(); } catch (x) { oops(x); } };
      });
  VIEWS.accounts = async (v) => {
    setTitle('Comptes clients', zoneObj().name);
    const [rows, st] = await Promise.all([api(`/accounts?${zq()}&q=${encodeURIComponent(accQ)}`), api(`/stats?${zq()}&days=7`)]);
    const offers = (st.stock || []).filter((p) => p.active);
    v.innerHTML = `${back()}<button class="btn mb-12" id="na">${I('plus')} Nouveau compte</button>
      <p class="note">Chaque client de Mon Wi-Fi a son compte, créé tout seul : son identifiant est son numéro. Touche un compte pour le recharger. « Nouveau compte » sert à un client qui n'a pas l'application.</p>
      <input class="in mb-10" id="aq" type="search" placeholder="Chercher un nom ou un numéro" value="${esc(accQ)}">
      <div class="note" style="margin:0 2px 8px">${rows.length} compte${rows.length > 1 ? 's' : ''}</div>
      <div class="list">${rows.length ? rows.map((a, i) => `<div class="item" data-i="${i}"><div class="av">${esc((a.name || a.login)[0].toUpperCase())}</div>
        <div class="tx"><b>${esc(a.name || a.login)} ${a.online ? '<span class="badge b-br"><i class="dot ok"></i>en ligne</span>' : ''}${a.disabled ? '<span class="badge b-bad">suspendu</span>' : ''}</b>
        <span>${esc(a.login)} · ${esc(a.plan || 'aucun forfait')}</span></div><div class="rt">${a.expired || !(a.remaining_s > 0) ? `<span class="note">${a.expired ? 'expiré' : 'vide'}</span>` : `<b>${dur(a.remaining_s)}</b><span class="note">restant</span>`}</div></div>`).join('') : emptyBox('users', accQ ? 'Aucun compte trouvé.' : 'Aucun compte client.')}</div>`;
    bindBack(v);
    let t0 = 0; $('#aq', v).oninput = (e) => { clearTimeout(t0); t0 = setTimeout(() => { accQ = e.target.value; VIEWS.accounts(v).then(() => { const i = $('#aq', v); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }); }, 400); };
    $('#na', v).onclick = () => sheet(`<h2>Nouveau compte client</h2><div class="sub">Le client se connecte avec son identifiant et son mot de passe ; son temps est conservé.</div>
      <label class="f">Nom du client</label><input class="in" id="an" placeholder="Ex : Koffi Yao">
      <label class="f">Téléphone (devient l'identifiant)</label><input class="in" id="ap" type="tel" inputmode="tel">
      <label class="f">Premier forfait (facultatif)</label><select class="in" id="ao"><option value="">— aucun —</option>${offers.map((o) => `<option value="${o.id}">${esc(o.label)} — ${F(o.price)}</option>`).join('')}</select>
      <label class="f">Paiement</label><select class="in" id="am"><option value="ESPECES">Espèces</option><option value="MOMO_DIRECT">Mobile Money reçu</option></select>
      <div class="stack"><button class="btn" id="ag">Créer le compte</button></div><div id="ar"></div>`, (el) => {
      $('#ag', el).onclick = async () => {
        $('#ag', el).disabled = true;
        try {
          const r = await api('/accounts', { body: { zoneId: S.zone, name: $('#an', el).value, phone: $('#ap', el).value, pricingId: $('#ao', el).value || undefined, method: $('#am', el).value } });
          $('#ar', el).innerHTML = `<div class="card mt-12 tone-ok tc"><div class="note">Compte créé — à donner au client</div>
            <div class="bigcode code fs-24">${esc(r.login)}</div><div>Mot de passe : <b class="code fs-20">${esc(r.password)}</b></div></div>`;
          VIEWS.accounts(v);
        } catch (x) { oops(x); $('#ag', el).disabled = false; }
      };
    });
    $('.list', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      acctSheet(rows[+it.dataset.i], offers, () => VIEWS.accounts(v));
    };
  };

  // ---------- revendeurs (gérant)
  VIEWS.resellers = async (v) => {
    setTitle('Revendeurs', zoneObj().name);
    const rows = await api(`/resellers?${zq()}`);
    v.innerHTML = `${back()}<button class="btn mb-12" id="nr">${I('plus')} Nouveau revendeur</button>
      <div class="list">${rows.length ? rows.map((r, i) => `<div class="item" data-i="${i}" ${r.depth ? `style="padding-left:${14 + 16 * r.depth}px"` : ''}><div class="av">${r.depth ? '↳' : r.is_manager ? '★' : r.perms?.subs ? I('store') : I('user')}</div>
        <div class="tx"><b>${esc(r.name)} ${r.active ? '' : '<span class="badge b-bad">suspendu</span>'}</b>
        <span>${r.is_manager ? `gérant de la zone · part 30 j ${F(r.month_zone + r.month_share)}` : r.parent_id && !r.parent_manager ? 'revendeur de ' + esc(r.parent_name || '?') : r.perms?.subs ? `grossiste · ${r.subs_count} revendeur(s)` : 'revendeur'} · ${r.commission_pct} % · aujourd'hui ${F(r.today)}</span></div>
        <div class="rt"><b style="color:${r.balance < 1000 ? 'var(--bad)' : 'inherit'}">${F(r.balance)}</b><span class="note">solde</span></div></div>`).join('') : emptyBox('store', 'Aucun revendeur.')}</div>
      <p class="note">Les droits détaillés (forfaits autorisés, plafond, découvert) se règlent aussi dans Plus › Tableau de bord complet › Revendeurs.</p>`;
    bindBack(v);
    $('#nr', v).onclick = () => sheet(`<h2>Nouveau revendeur</h2>
      <label class="f">Nom</label><input class="in" id="rn" placeholder="Ex : Boutique Awa">
      <label class="f">Téléphone</label><input class="in" id="rp" type="tel" inputmode="tel">
      <label class="f">Niveau</label><select class="in" id="rl"><option value="revendeur">Revendeur</option><option value="grossiste">Grossiste (crée ses revendeurs)</option>${rows.some((r) => r.is_manager) ? '' : '<option value="gerant">Gérant de la zone (commission sur toutes les ventes)</option>'}</select>
      ${rows.some((r) => r.is_manager) ? `<label class="f">Rattaché à</label><select class="in" id="ru"><option value="manager">L'équipe du gérant ${esc(rows.find((r) => r.is_manager).name)}</option><option value="owner">Directement à toi</option></select>` : ''}
      <label class="f">Commission (%)</label><input class="in" id="rc" type="number" inputmode="decimal" value="10">
      <div class="stack"><button class="btn" id="rg">Créer</button></div><div id="rr"></div>`, (el) => {
      $('#rg', el).onclick = async () => {
        $('#rg', el).disabled = true;
        try {
          const r = await api('/resellers', { body: { zoneId: S.zone, name: $('#rn', el).value, phone: $('#rp', el).value, commission: $('#rc', el).value, level: $('#rl', el).value, under: $('#ru', el)?.value } });
          const msg = `Ton accès WiFi Pro (${zoneObj().name || ''}) : identifiant ${r.login}, mot de passe ${r.password}`;
          $('#rr', el).innerHTML = `<div class="card mt-12 tone-ok tc"><div class="note">Donne-lui ces informations (le mot de passe ne sera plus affiché)</div>
            <div class="bigcode code fs-22">${esc(r.login)}</div><div>Mot de passe : <b class="code">${esc(r.password)}</b></div>
            <div class="grid2 mt-10"><button class="btn soft" id="c">Copier</button><button class="btn wa" id="w">WhatsApp</button></div></div>`;
          $('#c', el).onclick = () => copy(msg); $('#w', el).onclick = () => waAsk(msg);
          VIEWS.resellers(v);
        } catch (x) { oops(x); $('#rg', el).disabled = false; }
      };
    });
    $('.list', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const r = rows[+it.dataset.i];
      sheet(`<h2>${esc(r.name)}</h2><div class="sub">${esc(r.login)} · ${r.commission_pct} %</div>
        <div class="kv"><span>Solde</span><b>${F(r.balance)}</b><span>Aujourd'hui</span><b>${F(r.today)}</b><span>30 jours</span><b>${F(r.month)} (${N(r.month_sales)})</b>
          <span>Sa commission 30 j</span><b>${F(r.month_commission)}</b>${r.perms?.subs ? `<span>Sa part sur détaillants</span><b>${F(r.month_share)}</b>` : ''}<span>Vu</span><b>${ago(r.last_seen_at)}</b></div>
        <label class="f">Créditer son solde (montant reçu, négatif = retrait)</label><input class="in" id="ca" type="number" inputmode="numeric" placeholder="Ex : 10000">
        <label class="f">Comment l'argent a été remis</label><select class="in" id="cv"><option value="ESPECES">En espèces</option><option value="WAVE">Par Wave / mobile money</option><option value="DU">Pas encore payé (à crédit)</option><option value="GRATUIT">Aucun argent (offert, correction)</option></select>
        <div class="stack"><button class="btn soft" data-prof>Fiche complète : gains, commissions, accès, mouvements</button><button class="btn" data-c>${I('wallet')} Créditer</button><button class="btn ghost" data-p>Nouveau mot de passe</button>
          <button class="btn ghost" data-pu>${r.perms?.purchases ? '✓ Voit la liste des achats : retirer' : 'Donner accès à la liste des achats'}</button>
          <button class="btn ${r.active ? 'danger' : 'soft'}" data-a>${r.active ? 'Suspendre' : 'Réactiver'}</button></div>`, (el, close) => {
        $('[data-prof]', el).onclick = () => { close(); sellerId = r.id; sellerTab = 'gains'; go('resellers', 'seller'); };
        $('[data-pu]', el).onclick = async () => { const on = !r.perms?.purchases;
          try { await api(`/resellers/${r.id}`, { method: 'PATCH', body: { zone: S.zone, perms: { purchases: on } } }); close(); toast(on ? 'Accès à la liste des achats donné ✓' : 'Accès à la liste des achats retiré'); VIEWS.resellers(v); } catch (x) { oops(x); } };
        $('[data-c]', el).onclick = async () => { const amt = parseInt($('#ca', el).value, 10); if (!amt) return toast('Entre un montant', true);
          try { const x = await api(`/resellers/${r.id}/credit`, { body: { zone: S.zone, amount: amt, via: $('#cv', el).value === 'DU' && amt < 0 ? 'GRATUIT' : $('#cv', el).value } }); close(); toast('Nouveau solde : ' + F(x.balance)); VIEWS.resellers(v); } catch (x) { oops(x); } };
        $('[data-p]', el).onclick = async () => { try { const x = await api(`/resellers/${r.id}`, { method: 'PATCH', body: { zone: S.zone, password: '' } }); close(); sheet(`<h2>Nouveau mot de passe</h2><div class="bigcode code">${esc(x.password)}</div><div class="sub tc">${esc(r.name)} est déconnecté de ses autres appareils.</div>`); } catch (x) { oops(x); } };
        $('[data-a]', el).onclick = async () => { try { await api(`/resellers/${r.id}`, { method: 'PATCH', body: { zone: S.zone, active: !r.active } }); close(); toast('Enregistré ✓'); VIEWS.resellers(v); } catch (x) { oops(x); } };
      });
    };
  };

  // ---------- fiche complète d'un vendeur / du gérant (gains et commissions par période, accès, mouvements)
  let sellerId = null, sellerTab = 'gains';
  VIEWS.seller = async (v) => {
    if (!sellerId) return go('resellers');
    const [p, mv] = await Promise.all([api(`/resellers/${sellerId}/profile?${zq()}`), api(`/resellers/${sellerId}/moves?${zq()}`)]);
    setTitle(p.name, p.level);
    const per = Object.fromEntries(p.periods.map((x) => [x.key, x])), tel = String(p.phone || '').replace(/\D/g, '');
    const showTeam = p.subs.length || p.periods.some((x) => x.team), showZone = p.is_manager || p.periods.some((x) => x.zone), showAp = p.periods.some((x) => x.apport);
    const MK = { credit: 'Solde rechargé', retrait: 'Retrait', vente: 'Vente', recharge: 'Recharge compte', apport: 'Client apporté (QR code)', commission: 'Part sur une vente de son équipe', zone: 'Commission sur une vente de la zone', transfert: 'Transfert', reprise: 'Reprise', wave: 'Vente payée par Wave' };
    let body = '';
    if (sellerTab === 'gains') body = p.periods.map((x) => `<div class="card mb-10"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><b>${esc(x.label)}</b><b style="color:var(--ok, #1E8A5E)">${F(x.gains)} gagnés</b></div>
        <div class="kv mt-8"><span>Ventes</span><b>${x.sales} · ${F(x.gross)}</b><span>Commission sur ses ventes</span><b>${F(x.own)}</b>${showTeam ? `<span>Part sur son équipe</span><b>${F(x.team)}</b>` : ''}${showZone ? `<span>Commission zone</span><b>${F(x.zone)}</b>` : ''}${showAp ? `<span>Clients apportés</span><b>${F(x.apport)}</b>` : ''}</div></div>`).join('');
    if (sellerTab === 'ventes') body = `<div class="sec-title">Par forfait (30 jours)</div><div class="list">${p.byPlan.map((b) => `<div class="item" style="cursor:default"><div class="tx"><b>${esc(b.label)}</b><span>${b.n} vente(s) · sa commission ${F(b.own)}</span></div><div class="rt"><b>${F(b.gross)}</b></div></div>`).join('') || '<p class="note">Aucune vente ces 30 jours.</p>'}</div>
      <div class="sec-title mt-14">Jour par jour (30 jours)</div><div class="list">${p.daily.filter((d) => d.gross || d.gains).reverse().map((d) => `<div class="item" style="cursor:default"><div class="tx"><b>${esc(d.day.split('-').reverse().join('/'))}</b><span>gagné ${F(d.gains)}</span></div><div class="rt"><b>${F(d.gross)}</b><span class="note">vendu</span></div></div>`).join('') || '<p class="note">Rien ces 30 jours.</p>'}</div>`;
    if (sellerTab === 'acces') body = `<div class="list">${p.access.map((a) => `<div class="item" style="cursor:default"><div class="tx"><b style="${a.on ? '' : 'opacity:.55'}">${a.on ? '✓' : '✗'} ${esc(a.label)}</b></div></div>`).join('')}</div>
      <div class="kv mt-12"><span>Forfaits qu'il peut vendre</span><b>${p.limits.pricings ? esc(p.limits.pricings.join(', ') || 'aucun') : 'tous'}</b><span>Plafond par jour</span><b>${p.limits.daily_limit ? F(p.limits.daily_limit) : 'aucun'}</b><span>Découvert autorisé</span><b>${p.limits.overdraft ? F(p.limits.overdraft) : 'aucun'}</b></div>`;
    if (sellerTab === 'mouv') body = `<div class="list">${mv.map((m) => `<div class="item" style="cursor:default"><div class="tx"><b>${esc(MK[m.kind] || m.kind)}</b><span>${dt(m.created_at)}${m.note ? ' · ' + esc(m.note) : ''}${m.code ? ' · ' + esc(m.code) : ''}</span></div>
      <div class="rt">${m.kind === 'wave' ? `<b>${F(m.paid)}</b><span class="note">par Wave</span>` : `<b style="color:${m.amount > 0 ? 'var(--ok, #1E8A5E)' : 'inherit'}">${m.amount > 0 ? '+' : ''}${F(m.amount)}</b><span class="note">solde ${F(m.balance_after)}</span>`}</div></div>`).join('') || '<p class="note">Aucun mouvement.</p>'}</div>`;
    if (sellerTab === 'infos') body = `<div class="kv"><span>Nom et prénom</span><b>${esc(p.name)}</b><span>Numéro</span><b>${p.phone ? '+' + esc(p.phone) : '—'}</b><span>Identifiant</span><b class="code">${esc(p.login)}</b>
      <span>Rôle</span><b>${esc(p.level)}</b><span>Rattaché à</span><b>${esc(p.parent || 'toi directement')}</b><span>Commission</span><b>${p.commission_pct} %</b><span>Numéro Wave</span><b>${esc(p.wave_number || '—')}</b>
      <span>Code vendeur</span><b>${esc(p.ref_code || '—')}</b><span>Créé le</span><b>${dt(p.created_at)}</b><span>Dernière connexion</span><b>${p.last_seen_at ? dt(p.last_seen_at) : '—'}</b><span>Téléphones connectés</span><b>${p.devices}</b><span>État</span><b>${p.active ? 'actif' : 'suspendu'}</b></div>
      ${p.subs.length ? `<div class="sec-title mt-14">Son équipe (${p.subs.length})</div><div class="list">${p.subs.map((x) => `<div class="item" data-sub="${x.id}"><div class="tx"><b>${esc(x.name)}</b><span>${x.pct} %${x.active ? '' : ' · suspendu'}</span></div></div>`).join('')}</div>` : ''}`;
    const T = [['gains', 'Gains'], ['ventes', 'Ventes'], ['acces', 'Accès'], ['mouv', 'Mouvements'], ['infos', 'Infos']];
    v.innerHTML = `${back('Revendeurs')}
      <div class="card mb-12"><div style="display:flex;justify-content:space-between;gap:10px"><div><b style="font-size:20px">${esc(p.name)}</b> ${p.active ? '' : '<span class="badge b-bad">suspendu</span>'}<div class="note">${esc(p.level)} · ${p.commission_pct} %</div></div>
        <div style="text-align:right"><b>${F(p.balance)}</b><div class="note">solde</div></div></div>
        ${tel ? `<div class="grid2 mt-10"><a class="btn tdn" href="tel:+${tel}">${I('phone')} Appeler</a><a class="btn wa tdn" href="https://wa.me/${tel}" target="_blank" rel="noopener">WhatsApp</a></div>` : ''}
        <div class="kv mt-10"><span>Gagné aujourd'hui</span><b>${F(per.today.gains)}</b><span>Gagné ce mois-ci</span><b>${F(per.month.gains)}</b><span>Gagné depuis le début</span><b>${F(per.all.gains)}</b><span>Vendu ce mois-ci</span><b>${F(per.month.gross)}</b></div></div>
      <div class="mb-12" style="display:flex;gap:6px;flex-wrap:wrap">${T.map(([k, l]) => `<button class="btn ${sellerTab === k ? '' : 'ghost'} sm" style="width:auto" data-st="${k}">${l}</button>`).join('')}</div>${body}`;
    bindBack(v);
    $('[data-back]', v).onclick = () => go('resellers');
    $$('[data-st]', v).forEach((b) => { b.onclick = () => { sellerTab = b.dataset.st; VIEWS.seller(v); }; });
    $$('[data-sub]', v).forEach((b) => { b.onclick = () => { sellerId = +b.dataset.sub; sellerTab = 'gains'; VIEWS.seller(v); window.scrollTo(0, 0); }; });
  };

  // ---------- forfaits (gérant)
  // Modifier un forfait : tout ce que le tableau de bord complet permet. Durée et volume : seuls les codes jamais utilisés
  // prennent les nouvelles valeurs (un client garde ce qu'il a acheté) ; débit et appareils : à la prochaine synchro.
  const PCAT = [['smartphone', 'Smartphone seulement'], ['ordinateur', 'Ordinateur (+ smartphone)'], ['tv', 'TV (+ smartphone)'], ['famille', 'Tous appareils (ordinateur + TV + smartphone)']];
  const mbitIn = (k) => k ? String(+(k / 1000).toFixed(2)).replace('.', ',') : '';
  const decIn = (v) => Number(String(v || '').replace(',', '.'));
  function planForm(p) {
    const m = /^(\d+)([hd])$/.exec(p.uptime || '') || [0, '', 'h'];
    const vh = p.validity_s ? String(+(p.validity_s / 3600).toFixed(2)).replace('.', ',') : '';
    return `<label class="f">Nom du forfait</label><input class="in" id="pl" maxlength="30" value="${esc(p.label)}">
      <label class="f">Prix (F CFA)</label><input class="in" id="pp" type="number" inputmode="numeric" value="${p.price}">
      <label class="f">Appareils permis</label><select class="in" id="pc">${PCAT.map(([k, t]) => `<option value="${k}" ${p.category === k ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <label class="f">Temps de connexion</label><div style="display:flex;gap:8px"><input class="in" id="pd" type="number" inputmode="numeric" min="1" max="365" value="${m[1]}" style="flex:1">
        <select class="in" id="pu" style="flex:1"><option value="h" ${m[2] === 'h' ? 'selected' : ''}>heure(s)</option><option value="d" ${m[2] === 'd' ? 'selected' : ''}>jour(s)</option></select></div>
      <label class="f">Délai d'utilisation, en heures, compté depuis la 1re connexion</label><input class="in" id="pv" inputmode="decimal" value="${vh}" data-v="${vh}" placeholder="vide = inchangé">
      <div style="display:flex;gap:8px"><div style="flex:1"><label class="f">Débit ↓ (Mbit/s)</label><input class="in" id="prd" inputmode="decimal" value="${mbitIn(p.rate_down_k)}"></div>
        <div style="flex:1"><label class="f">Débit ↑ (Mbit/s)</label><input class="in" id="pru" inputmode="decimal" value="${mbitIn(p.rate_up_k)}"></div></div>
      <label class="f">Pointe ↓ (burst, Mbit/s)</label><input class="in" id="prb" inputmode="decimal" value="${p.burst_down_k ? mbitIn(p.burst_down_k) : ''}" placeholder="vide = aucune pointe">
      <p class="note">Pointe (burst) : pendant ~4 s au début de chaque page ou photo, le client a ce débit, puis il revient au débit normal. Pages rapides, vidéo toujours limitée. Vide = pas de pointe. Conseil : 3 fois le débit normal (ex. 2 → 6).</p>
      <div style="display:flex;gap:8px"><div style="flex:1"><label class="f">Appareils en même temps</label><input class="in" id="ps" type="number" inputmode="numeric" min="1" max="20" value="${p.shared_users || 1}"></div>
        <div style="flex:1"><label class="f">Volume (Mo)</label><input class="in" id="pmb" type="number" inputmode="numeric" value="${p.data_mb || ''}" placeholder="vide = illimité"></div></div>
      <p class="note">Temps et volume changés : seuls les codes pas encore utilisés les prennent ; un client garde ce qu'il a acheté. Débit et appareils : appliqués par le routeur à la prochaine synchro.</p>`;
  }
  function planBody(el, p) {
    const b = { zone: S.zone, label: $('#pl', el).value.trim(), price: parseInt($('#pp', el).value, 10), category: $('#pc', el).value,
      rate_down_k: Math.round(decIn($('#prd', el).value) * 1000), rate_up_k: Math.round(decIn($('#pru', el).value) * 1000),
      burst_down_k: $('#prb', el).value.trim() === '' ? null : Math.round(decIn($('#prb', el).value) * 1000),
      shared_users: parseInt($('#ps', el).value, 10), data_mb: $('#pmb', el).value === '' ? null : parseInt($('#pmb', el).value, 10) };
    const d = parseInt($('#pd', el).value, 10), u = $('#pu', el).value;
    if (`${d}${u}` !== p.uptime) { b.duration = d; b.unit = u; }
    const vh = $('#pv', el).value.trim();
    // délai pas touché : on ne l'envoie pas (s'il suivait le temps de connexion, il continue de le suivre)
    if (vh !== $('#pv', el).dataset.v) b.validity_h = vh === '' ? null : decIn(vh);
    return b;
  }
  // « 5 jours » dans le nom mais 1 jour en durée : le client paie 5 jours et n'en a qu'un
  function planMismatch(p) {
    const m = /(\d+)\s*(h\b|heures?|jours?|j\b|semaines?|mois)/i.exec(p.label || ''); if (!m) return '';
    const n = +m[1], u = m[2].toLowerCase(), want = n * (/^h/.test(u) ? 3600 : /^j/.test(u) ? 86400 : /^s/.test(u) ? 604800 : 2592000);
    const k = /^(\d+)([hdw])$/.exec(p.uptime || ''), have = k ? +k[1] * { h: 3600, d: 86400, w: 604800 }[k[2]] : 0;
    if (!have || have === want) return '';
    const hum = (s) => (s % 86400 ? s / 3600 + ' h' : s / 86400 + (s === 86400 ? ' jour' : ' jours'));
    return `Le nom dit « ${m[0]} » mais la durée réglée est ${hum(have)}`;
  }
  VIEWS.plans = async (v) => {
    setTitle('Forfaits & prix', zoneObj().name);
    const st = await api(`/stats?${zq()}&days=7`);
    v.innerHTML = `${back()}<button class="btn mb-12" id="pnew">${I('plus')} Nouveau forfait</button><div class="list">${(st.stock || []).map((p, i) => `<div class="item" data-i="${i}"><div class="av">${I('tag')}</div><div class="tx"><b>${esc(p.label)} ${p.active ? '' : '<span class="badge b-mu">retiré</span>'}</b>
      <span>${esc(p.uptime)}${p.data_mb ? ' · ' + (p.data_mb >= 1024 ? (p.data_mb / 1024).toString().replace('.', ',') + ' Go' : p.data_mb + ' Mo') : ''} · ${N(p.free)} en stock · ${N(p.sold)} vendus</span>${planMismatch(p) ? `<span style="color:var(--bad)">⚠ ${esc(planMismatch(p))}</span>` : ''}</div><div class="rt"><b>${F(p.price)}</b></div></div>`).join('')}</div>
      <p class="note">Touche un forfait pour le modifier : nom, prix, appareil, temps de connexion, délai, débit, appareils en même temps, volume. Les forfaits s'affichent dans cet ordre sur le portail et dans Mon Wi-Fi : « Monter » ou « Descendre » pour les déplacer.</p>`;
    bindBack(v);
    // Créer un forfait : même formulaire que la modification. Ses codes sont créés puis envoyés au routeur à la synchro suivante.
    $('#pnew', v).onclick = () => {
      const blank = { label: '', price: '', category: 'smartphone', uptime: '1h', validity_s: null, rate_down_k: 3000, rate_up_k: 1000, shared_users: 1, data_mb: null };
      sheet(`<h2>Nouveau forfait</h2><div class="sub">Il sera en vente dès que ses codes seront sur le routeur (synchro suivante, 1 à 2 minutes).</div>
        ${planForm(blank)}<div class="stack"><button class="btn" data-c>Créer le forfait</button></div>`, (el, close) => {
        $('#pv', el).placeholder = 'vide = même durée que le temps de connexion';
        el.querySelector('.note')?.remove();   // la note sur les codes déjà existants ne concerne pas un nouveau forfait
        $('[data-c]', el).onclick = async () => {
          const b = planBody(el, { uptime: '' });
          const body = { zoneId: S.zone, label: b.label, price: b.price, category: b.category, rate_down_k: b.rate_down_k, rate_up_k: b.rate_up_k,
            shared_users: b.shared_users, duration: b.duration, unit: b.unit, burst_down_k: b.burst_down_k };
          if (b.data_mb) body.data_mb = b.data_mb;
          if (b.validity_h) body.validity_h = b.validity_h;
          try { await api('/pricing', { body }); close(); toast('Forfait créé ✓ · ses codes partent au routeur à la prochaine synchro'); VIEWS.plans(v); } catch (x) { oops(x); }
        };
      });
    };
    $('.list', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const p = st.stock[+it.dataset.i];
      sheet(`<h2>${esc(p.label)}</h2><div class="sub">${esc(p.uptime)} · ${N(p.free)} codes en stock</div>
        ${planMismatch(p) ? `<div class="note" style="color:var(--bad);margin-bottom:8px">⚠ ${esc(planMismatch(p))} : corrige le « temps de connexion » ci-dessous. Les codes déjà en cours profiteront aussi de la durée allongée.</div>` : ''}
        ${planForm(p)}
        <div class="row" style="display:flex;gap:8px;margin:12px 0 4px"><button class="btn soft f1" data-m="-1" ${+it.dataset.i ? '' : 'disabled'}>▲ Monter</button><button class="btn soft f1" data-m="1" ${+it.dataset.i < st.stock.length - 1 ? '' : 'disabled'}>▼ Descendre</button></div>
        <div class="stack"><button class="btn" data-s>Enregistrer</button><button class="btn ${p.active ? 'ghost' : 'soft'}" data-a>${p.active ? 'Retirer de la vente' : 'Remettre en vente'}</button><button class="btn danger" data-x>Supprimer le forfait</button></div>`, (el, close) => {
        $('[data-x]', el).onclick = async () => { close(); if (!await confirmSheet('Supprimer « ' + p.label + ' » ?', 'Il disparaît de la vente. Ses codes en stock sont retirés du routeur ; les codes vendus et les tickets papier restent valables jusqu’à leur fin.', 'Supprimer', true)) return;
          try { await api(`/pricing/${p.id}?${zq()}`, { method: 'DELETE' }); toast('Forfait supprimé ✓'); VIEWS.plans(v); } catch (x) { oops(x); } };
        $('[data-s]', el).onclick = async () => {
          try {
            const r = await api(`/pricing/${p.id}`, { method: 'PATCH', body: planBody(el, p) }); close();
            toast(r.tickets || r.in_use ? `Enregistré ✓ · ${N(r.tickets || 0)} code(s) en stock${r.in_use ? ` et ${N(r.in_use)} code(s) en cours` : ''} mis à jour (à la prochaine synchro)` : 'Enregistré ✓'); VIEWS.plans(v);
          } catch (x) { oops(x); }
        };
        $('[data-a]', el).onclick = async () => { try { await api(`/pricing/${p.id}`, { method: 'PATCH', body: { active: !p.active } }); close(); toast('Enregistré ✓'); VIEWS.plans(v); } catch (x) { oops(x); } };
        el.querySelectorAll('[data-m]').forEach((b) => { b.onclick = async () => { try { await api(`/pricing/${p.id}/move?${zq()}`, { method: 'POST', body: { dir: +b.dataset.m } }); close(); toast('Ordre enregistré ✓'); VIEWS.plans(v); } catch (x) { oops(x); } }; });
      });
    };
  };

  // ---------- accès libres / bloqués (gérant)
  VIEWS.devices = async (v) => {
    setTitle('Accès libres', zoneObj().name);
    const d = await api(`/devices?${zq()}`);
    const mb = (k) => String(+(k / 1000).toFixed(3)).replace('.', ',');
    const rate = (b) => { b = Number(b) || 0; return b >= 1e6 ? (b / 1e6).toFixed(b >= 1e7 ? 0 : 1).replace('.', ',') + ' Mb/s' : b >= 1e3 ? Math.round(b / 1e3) + ' kb/s' : (b ? b + ' b/s' : '0'); };
    v.innerHTML = `${back()}<button class="btn mb-12" id="nd">${I('plus')} Ajouter un appareil</button>
      <div class="list">${d.list.length ? d.list.map((x, i) => `<div class="item" data-i="${i}"><div class="av" style="${x.kind === 'block' ? 'background:var(--bad-bg);color:var(--bad)' : ''}">${I(x.kind === 'block' ? 'ban' : 'shield')}</div>
        <div class="tx"><b>${esc(x.name)}</b><span>${esc(x.mac)} · ${x.kind === 'block' ? 'bloqué' : 'accès libre'} · ${x.expires_at ? (x.expired ? 'terminé' : 'jusqu\'au ' + dt(x.expires_at)) : 'toujours'}</span>
        ${x.kind === 'block' ? '' : `<span>Max ${x.rate_k ? mb(x.rate_k) + ' Mbit/s' : 'sans limite'} · <i data-live="${esc(x.mac)}" style="font-style:normal">en direct : —</i></span>`}</div><span class="chev">${I('chev')}</span></div>`).join('') : emptyBox('shield', 'Aucun appareil.')}</div>
      <p class="note">Débit en direct : mis à jour toutes les 5 s. « Débit max » limite l'appareil dans chaque sens (réception et envoi) ; vide = sans limite, seul le partage du village le freine.</p>`
      + `
      ${d.waiting?.length ? `<div class="sec-title">Vus sur le Wi-Fi sans code</div><div class="list">${d.waiting.map((h, i) => `<div class="item" data-w="${i}"><div class="av">${I('wifi')}</div><div class="tx"><b>${esc(h.name || 'Appareil')}</b><span>${esc(h.mac)} · ${esc(h.ip)}</span></div><span class="badge b-br">Autoriser</span></div>`).join('')}</div>` : ''}`;
    bindBack(v);
    const add = (pre = {}) => sheet(`<h2>Ajouter un appareil</h2>
      <label class="f">Nom</label><input class="in" id="dn" value="${esc(pre.name || '')}" placeholder="Ex : Caméra boutique">
      <label class="f">Adresse MAC</label><input class="in" id="dm" value="${esc(pre.mac || '')}" placeholder="AA:BB:CC:11:22:33" autocapitalize="characters">
      <label class="f">Type</label><select class="in" id="dk"><option value="bypass">Accès libre (sans code)</option><option value="block">Bloqué</option></select>
      <label class="f">Durée en heures (vide = toujours)</label><input class="in" id="dh" inputmode="decimal">
      <label class="f">Débit max en Mbit/s (vide = sans limite)</label><input class="in" id="dr" inputmode="decimal" placeholder="Ex : 2">
      <div class="stack"><button class="btn" id="dg">Enregistrer</button></div>`, (el, close) => {
      $('#dg', el).onclick = async () => { try { await api('/devices', { body: { zoneId: S.zone, name: $('#dn', el).value, mac: $('#dm', el).value, kind: $('#dk', el).value, hours: $('#dh', el).value || undefined, rate_m: $('#dr', el).value } }); close(); toast('Enregistré ✓ · appliqué à la prochaine synchro du routeur'); VIEWS.devices(v); } catch (x) { oops(x); } };
    });
    // débit en direct de chaque appareil en accès libre (rafraîchi tant que l'écran est ouvert)
    const tok = (v._dl = (v._dl || 0) + 1);   // un seul rafraîchissement à la fois, même si l'écran est rouvert
    const live = async () => {
      const els = $$('[data-live]', v); if (v._dl !== tok || !els.length || !document.body.contains(v)) return;   // écran quitté : on arrête
      try {
        const b = await api(`/bw-live?${zq()}`), m = new Map((b.list || []).map((x) => [String(x.mac).toUpperCase(), x]));
        els.forEach((e) => { const x = m.get(String(e.dataset.live).toUpperCase());
          e.textContent = x ? `↓ ${rate(x.down)} · ↑ ${rate(x.up)}` : 'pas connecté'; });
      } catch (e) { /* hors ligne : on réessaie */ }
      setTimeout(live, 5000);
    };
    live();
    $('#nd', v).onclick = () => add();
    v.querySelectorAll('.list').forEach((l) => { l.onclick = async (e) => {
      const w = e.target.closest('[data-w]'); if (w) return add(d.waiting[+w.dataset.w]);
      const it = e.target.closest('[data-i]'); if (!it) return;
      const x = d.list[+it.dataset.i];
      const retire = async () => {
        if (await confirmSheet('Retirer ' + x.name + ' ?', x.kind === 'block' ? 'L\'appareil pourra de nouveau se connecter.' : 'Il devra passer par le portail avec un code.', 'Retirer', true)) {
          try { await api(`/devices/${x.id}?${zq()}`, { method: 'DELETE' }); toast('Retiré ✓'); VIEWS.devices(v); } catch (e2) { oops(e2); }
        }
      };
      if (x.kind === 'block') return retire();
      sheet(`<h2>${esc(x.name)}</h2><div class="sub">${esc(x.mac)} · accès libre ${x.expires_at ? (x.expired ? '· terminé' : 'jusqu\'au ' + dt(x.expires_at)) : '· toujours'}</div>
        <div class="kv"><span>Débit max</span><b>${x.rate_k ? mb(x.rate_k) + ' Mbit/s' : 'sans limite'}</b><span>En direct</span><b data-live1>—</b></div>
        <label class="f mt-10" for="xr">Débit max en Mbit/s (vide = sans limite)</label><input class="in" id="xr" inputmode="decimal" value="${x.rate_k ? mb(x.rate_k) : ''}" placeholder="Ex : 2">
        <div class="note">Limite l'appareil dans chaque sens. Appliqué à la prochaine synchro du routeur.</div>
        <div class="stack mt-10"><button class="btn" id="xs">Enregistrer le débit</button><button class="btn ghost" id="xd" style="color:var(--bad);border-color:var(--bad)">Retirer l'accès libre</button><button class="btn ghost" data-x>Fermer</button></div>`, (el, close) => {
        (async () => { try { const b = await api(`/bw-live?${zq()}`); const y = (b.list || []).find((z) => String(z.mac).toUpperCase() === String(x.mac).toUpperCase());
          const o = $('[data-live1]', el); if (o) o.textContent = y ? `↓ ${rate(y.down)} · ↑ ${rate(y.up)}` : 'pas connecté'; } catch (e) {} })();
        $('#xs', el).onclick = async () => { try { await api(`/devices/${x.id}`, { method: 'PATCH', body: { zone: S.zone, rate_m: $('#xr', el).value } }); close(); toast('Débit enregistré ✓ · appliqué à la prochaine synchro'); VIEWS.devices(v); } catch (e2) { oops(e2); } };
        $('#xd', el).onclick = () => { close(); retire(); };
      });
    }; });
  };

  // ---------- routeur (gérant)
  VIEWS.router = async (v) => {
    await loadZones();
    const z = zoneObj();
    setTitle('Routeur', z.name);
    const [live, cmd] = await Promise.all([api(`/live?${zq()}`), api(`/commands?${zq()}`)]);
    const s = live.status || {};
    const ST = { pending: ['b-warn', 'en attente'], sent: ['b-warn', 'envoyée'], done: ['b-ok', 'exécutée'], failed: ['b-bad', 'sans réponse'] };
    const K = { kick: 'Déconnexion', kick_all: 'Tout le monde', reboot: 'Redémarrage', kick_user: 'Code repris', backup: 'Sauvegarde' };
    v.innerHTML = `${back()}<div class="card"><div class="kv">
        <span>Modèle</span><b>${esc(s.board || '—')}</b><span>RouterOS</span><b>${esc(s.version || '—')}</b><span>N° de série</span><b>${esc(s.serial || '—')}</b>
        <span>Dernière synchro</span><b>${ago(z.last_sync_at)}</b><span>Internet</span><b>${!z.wan2_port ? 'Starlink' : z.wan === '2' ? '4G de secours' : 'Starlink · secours 4G prêt'}</b>
        <span>Heure</span><b>${cmd.ntp ? (/synchronized/i.test(cmd.ntp) ? '<i class="dot ok"></i>automatique' : '<i class="dot warn"></i>' + esc(cmd.ntp)) : '—'}</b>
        <span>Dernière sauvegarde</span><b>${esc(cmd.backup_at || '—')}</b><span>Codes sur le routeur</span><b>${N(s.users)}</b></div></div>
      <div class="actions mb-12">
        <button class="qa or" data-k="kick_all"><span class="ic">${I('plug')}</span>Tout couper</button>
        <button class="qa" data-k="backup"><span class="ic">${I('save')}</span>Sauvegarde</button>
        <button class="qa red" data-k="reboot" ${cmd.can_reboot ? '' : 'disabled'}><span class="ic">${I('power')}</span>Redémarrer</button>
        <button class="qa" data-k="full"><span class="ic">${I('globe')}</span>Réglages</button></div>
      <div class="sec-title">Dernières commandes</div><div class="list">${(cmd.list || []).map((c) => `<div class="item" data-info="1" ${c.status === 'pending' ? `data-cmd="${c.id}"` : ''}><div class="tx"><b>${K[c.kind] || esc(c.kind)}</b><span>${dt(c.created_at)} ${c.arg ? '· ' + esc(c.arg) : ''}</span></div><span class="badge ${(ST[c.status] || [])[0]}">${(ST[c.status] || [])[1] || esc(c.status)}</span></div>`).join('') || emptyBox('router', 'Aucune commande.')}</div>`;
    bindBack(v);
    $('.actions', v).onclick = async (e) => {
      const b = e.target.closest('[data-k]'); if (!b || b.disabled) return;
      if (b.dataset.k === 'full') { location.href = '/admin.html#settings'; return; }
      if (!await confirmSheet('Confirmer ?', { kick_all: 'Tous les clients seront déconnectés.', backup: 'Sauvegarde du routeur maintenant.', reboot: 'Coupure de 1 à 2 minutes.' }[b.dataset.k], 'Confirmer', b.dataset.k !== 'backup')) return;
      try { await api('/commands', { body: { zoneId: S.zone, kind: b.dataset.k } }); toast('Commande envoyée ✓'); VIEWS.router(v); } catch (x) { oops(x); }
    };
  };

  // ---------- historique de toutes les opérations
  const JCAT = { vente: ['Vente', 'b-ok'], paiement: ['Paiement', 'b-warn'], code: ['Code', 'b-br'], action: ['Action', 'b-mu'], revendeur: ['Revendeur', 'b-br'],
    connexion: ['Connexion', 'b-mu'], client: ['Client', 'b-br'], routeur: ['Routeur', 'b-mu'], alerte: ['Alerte', 'b-bad'] };
  const JS = { cat: '', q: '', rows: [], end: false };
  VIEWS.journal = async (v, more) => {
    setTitle('Historique', zoneObj().name);
    const p = new URLSearchParams({ cat: JS.cat, q: JS.q, limit: 60 });
    if (more && JS.rows.length) p.set('before', JS.rows[JS.rows.length - 1].id);
    const rows = await api('/journal?' + zq() + '&' + p);
    JS.rows = more ? JS.rows.concat(rows) : rows; JS.end = rows.length < 60;
    const dd = (d) => new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    v.innerHTML = `${back()}<p class="note">Tout ce qui se passe sur la plateforme, le plus récent en haut.</p>
      <select class="in mb-10" id="jc"><option value="">Toutes les opérations</option>${Object.entries(JCAT).map(([k, [l]]) => `<option value="${k}" ${JS.cat === k ? 'selected' : ''}>${l}s</option>`).join('')}</select>
      <input class="in mb-10" id="jq" type="search" placeholder="Chercher : code, numéro, nom, référence…" value="${esc(JS.q)}">
      <div class="list">${JS.rows.map((r) => { const [l, b] = JCAT[r.cat] || [r.cat, 'b-mu'];
        return `<div class="item"><div class="tx"><b>${esc(r.action)} <span class="badge ${b}">${esc(l)}</span></b>
          <span>${esc([r.actor, r.detail].filter(Boolean).join(' · '))}</span></div>
          <div class="rt">${r.amount != null ? `<b>${esc(Number(r.amount).toLocaleString('fr-FR'))} F</b><br>` : ''}<span class="note">${dd(r.at)}</span></div></div>`; }).join('') || emptyBox('clock', 'Aucune opération pour ces critères.')}</div>
      ${JS.end ? '' : '<button class="btn alt" id="jm" style="margin-top:10px">Voir plus ancien</button>'}`;
    bindBack(v);
    $('#jc', v).onchange = (e) => { JS.cat = e.target.value; VIEWS.journal(v).catch(oops); };
    let t0 = 0; $('#jq', v).oninput = (e) => { clearTimeout(t0); t0 = setTimeout(() => { JS.q = e.target.value; VIEWS.journal(v).then(() => { const i = $('#jq', v); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }).catch(oops); }, 400); };
    if ($('#jm', v)) $('#jm', v).onclick = () => VIEWS.journal(v, true).catch(oops);
  };
  VIEWS.alerts = async (v) => {
    setTitle('Alertes', zoneObj().name);
    const live = await api(`/live?${zq()}`);
    v.innerHTML = `${back()}<div class="list">${(live.alerts || []).map((a) => `<div class="item" data-info="1"><div class="av" style="background:var(--${a.resolved_at ? 'line' : a.level === 'bad' ? 'bad-bg' : 'warn-bg'});color:var(--${a.resolved_at ? 'muted' : a.level === 'bad' ? 'bad' : 'warn'})">${I('bell')}</div>
      <div class="tx wsn"><b class="wsn">${esc(a.message)}</b><span>${dt(a.created_at)}${a.resolved_at ? ' · réglée ' + dt(a.resolved_at) : ' · en cours'}</span></div></div>`).join('') || emptyBox('bell', 'Aucune alerte.')}</div>`;
    bindBack(v);
  };

  // ---------- publicités (gérant)
  const MOM = { before: 'avant connexion', after: 'après connexion', both: 'avant + après' };
  const AUD = { all: 'tout le monde', trial: 'essai gratuit', paid: 'clients payants' };
  // où la pub passe, et si elle y est en ligne maintenant
  const chOf = (a) => (a.on_portal === false ? 'app' : a.on_app === false ? 'portal' : 'both');
  const chTxt = (a) => [a.on_portal !== false ? `Portail${a.live_portal ? ' ●' : ''}` : '', a.on_app !== false ? `Mon Wi-Fi${a.live_app ? ' ●' : ''}` : ''].filter(Boolean).join(' + ');
  // terminée partout où elle est diffusée (sa date de fin est passée) : à prolonger ou supprimer
  const adOver = (a) => { const past = (d) => d && new Date(d) <= new Date();
    return (a.on_portal === false || past(a.ends_at)) && (a.on_app === false || past(a.app_own ? a.app_ends_at : a.ends_at)); };
  const per = (s, e) => `${s ? dt(s) : 'maintenant'} → ${e ? dt(e) : 'sans fin'}`;
  VIEWS.ads = async (v) => {
    setTitle('Publicités', zoneObj().name);
    const d = await api(`/ads?${zq()}`);
    v.innerHTML = `${back()}<button class="btn mb-12" id="na">${I('plus')} Nouvelle publicité</button>
      <div class="list">${d.list.length ? d.list.map((a, i) => `<div class="item" data-i="${i}">
        <img src="${esc(a.image)}" alt="" style="width:56px;height:40px;object-fit:cover;border-radius:9px;flex:none">
        <div class="tx"><b>${a.video_v ? '<span class="badge">Vidéo</span> ' : ''}${esc(a.title)} ${a.live ? '<span class="badge b-ok">en ligne</span>' : !a.active ? '<span class="badge b-mu">pause</span>' : adOver(a) ? '<span class="badge b-mu">terminée</span>' : '<span class="badge b-mu">programmée</span>'}</b>
          <span>${chTxt(a)} · ${a.placement === 'interstitial' ? 'Plein écran' : 'Bannière'} · ${MOM[a.moment] || ''}</span></div>
        <div class="rt"><b>${N(a.views_30)}</b><span class="note">vues · ${N(a.clicks_30)} clics</span></div></div>`).join('') : emptyBox('tag', 'Aucune publicité.')}</div>
      <p class="note">● = en ligne maintenant. Portail : jusqu'à ${d.max_live} publicités en même temps, le routeur reçoit le portail mis à jour en quelques secondes. Mon Wi-Fi : jusqu'à 20.</p>`;
    bindBack(v);
    $('#na', v).onclick = () => adSheet(null, v);
    $('.list', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const a = d.list[+it.dataset.i];
      sheet(`${a.video_v ? `<video src="/api/ad/video/${a.id}?v=${a.video_v}" poster="${esc(a.image)}" controls playsinline muted style="width:100%;max-height:240px;border-radius:14px;background:#000"></video>` : `<img src="${esc(a.image)}" alt="" style="width:100%;max-height:200px;object-fit:cover;border-radius:14px">`}
        <h2 class="mt-12">${esc(a.title)}</h2><div class="sub">${esc(a.advertiser || '')}</div>
        <div class="kv"><span>Vidéo</span><b>${a.video_v ? (a.video_size / 1048576).toFixed(1).replace('.', ',') + ' Mo' : 'non'}</b><span>Emplacement</span><b>${a.placement === 'interstitial' ? 'Plein écran ' + a.seconds + ' s' + (a.auto_close ? ' (se ferme seul)' : '') : 'Bannière'}</b>
          <span>Moment</span><b>${MOM[a.moment] || ''}</b><span>Public</span><b>${AUD[a.audience] || ''}</b>
          <span>Diffusion</span><b>${chTxt(a)}</b>
          ${a.on_portal !== false && a.on_app !== false && a.app_own
            ? `<span>Période portail</span><b>${per(a.starts_at, a.ends_at)}</b><span>Période Mon Wi-Fi</span><b>${per(a.app_starts_at, a.app_ends_at)}${a.app_seconds ? ' · ' + a.app_seconds + ' s' : ''}</b>`
            : `<span>Période</span><b>${per(a.starts_at, a.ends_at)}</b>`}
          <span>Vues aujourd'hui</span><b>${N(a.views_today)}</b><span>Vues / clics 30 j</span><b>${N(a.views_30)} / ${N(a.clicks_30)}</b>
          <span>Taux de clic</span><b>${a.views_30 ? (a.clicks_30 / a.views_30 * 100).toFixed(1).replace('.', ',') + ' %' : '—'}</b></div>
        <div class="stack"><button class="btn soft" data-e>Modifier</button><button class="btn ${a.active ? 'ghost' : ''}" data-t>${a.active ? 'Mettre en pause' : 'Activer'}</button>
          <button class="btn danger" data-d>Supprimer</button></div>`, (el, close) => {
        $('[data-e]', el).onclick = () => { close(); adSheet(a, v); };
        $('[data-t]', el).onclick = async () => { try { await api('/ads/' + a.id, { method: 'PATCH', body: { zone: S.zone, active: !a.active } }); close(); toast('Enregistré ✓'); VIEWS.ads(v); } catch (x) { oops(x); } };
        $('[data-d]', el).onclick = async () => { close(); if (!await confirmSheet('Supprimer cette publicité ?', 'Ses statistiques seront perdues.', 'Supprimer', true)) return;
          try { await api(`/ads/${a.id}?${zq()}`, { method: 'DELETE' }); toast('Supprimée ✓'); VIEWS.ads(v); } catch (x) { oops(x); } };
      });
    };
  };
  // Création / modification ; l'image est réduite sur le téléphone (900 px, JPEG) pour rester légère sur le routeur
  // Vidéo : envoyée telle quelle (10 Mo max) ; une image en est tirée pour l'aperçu si aucune n'est choisie
  function videoFrame(file) {
    return new Promise((ok) => {
      const vd = document.createElement('video'), url = URL.createObjectURL(file);
      let done = false; const end = (d) => { if (done) return; done = true; URL.revokeObjectURL(url); ok(d); };
      vd.muted = true; vd.playsInline = true; vd.preload = 'auto';
      vd.onloadeddata = () => { vd.currentTime = Math.min(1, (vd.duration || 2) / 2); };
      vd.onseeked = () => {
        try {
          const k = Math.min(1, 900 / vd.videoWidth), cv = document.createElement('canvas');
          cv.width = Math.round(vd.videoWidth * k); cv.height = Math.round(vd.videoHeight * k);
          cv.getContext('2d').drawImage(vd, 0, 0, cv.width, cv.height);
          let q = 0.78, d = cv.toDataURL('image/jpeg', q);
          while (d.length > 150000 && q > 0.4) { q -= 0.1; d = cv.toDataURL('image/jpeg', q); }
          end(d.length > 190000 ? '' : d);
        } catch (e) { end(''); }
      };
      vd.onerror = () => end('');
      setTimeout(() => end(''), 15000);
      vd.src = url;
    });
  }
  async function sendVideo(id, file) {
    let r;
    try {
      r = await fetch(`/api/admin/ads/${id}/video?${zq()}`, { method: 'PUT', cache: 'no-store',
        headers: { 'Content-Type': file.type || 'application/octet-stream', Authorization: 'Bearer ' + S.token }, body: file });
    } catch (e) { throw new Error('Pub enregistrée, mais la vidéo n’a pas pu être envoyée (connexion). Modifie la pub pour réessayer.'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Pub enregistrée, mais vidéo refusée : ' + (d.error || 'erreur ' + r.status));
  }
  function adSheet(a, v) {
    let img = '', vid = null;
    const loc = (d) => d ? new Date(new Date(d).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    const sel = (id, opts, val) => `<select class="in" id="${id}">${opts.map(([k, l]) => `<option value="${k}" ${k === val ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    sheet(`<h2>${a ? 'Modifier la publicité' : 'Nouvelle publicité'}</h2>
      <label class="f">Titre</label><input class="in" id="at" maxlength="60" value="${esc(a?.title || '')}" placeholder="Ex : Boutique Awa">
      <label class="f">Image</label><input class="in" id="ai" type="file" accept="image/*">
      <img id="ap" alt="" style="max-width:100%;max-height:160px;border-radius:12px;margin-top:8px;${a ? '' : 'display:none'}" src="${esc(a?.image || '')}">
      <label class="f">Vidéo (facultatif, MP4, 10 Mo max)</label><input class="in" id="av" type="file" accept="video/*">
      <p class="note" id="avi">${a?.video_v ? 'Vidéo en ligne (' + (a.video_size / 1048576).toFixed(1).replace('.', ',') + ' Mo). Choisis-en une autre pour la remplacer.' : 'Sans image choisie, une image de la vidéo sert d’aperçu.'}</p>
      ${a?.video_v ? '<label style="display:flex;gap:10px;align-items:center;font-weight:600"><input type="checkbox" id="avd" class="ic-20"> Retirer la vidéo</label>' : ''}
      <label class="f">Texte (facultatif)</label><input class="in" id="ax" maxlength="120" value="${esc(a?.text || '')}">
      <label class="f">Où la diffuser</label>${sel('ach', [['both', 'Portail du Wi-Fi et application Mon Wi-Fi'], ['portal', 'Portail du Wi-Fi seulement'], ['app', 'Application Mon Wi-Fi seulement']], a ? chOf(a) : 'both')}
      <label class="f">Emplacement</label>${sel('apl', [['banner', 'Bannière'], ['interstitial', 'Plein écran']], a?.placement || 'interstitial')}
      <label class="f">Moment</label>${sel('am', [['before', 'Avant la connexion'], ['after', 'Après la connexion'], ['both', 'Les deux']], a?.moment || 'before')}
      <label class="f">Public</label>${sel('au', [['all', 'Tout le monde'], ['trial', 'Clients de l\'essai gratuit'], ['paid', 'Clients payants']], a?.audience || 'all')}
      <label class="row-ic mt-12"><input type="checkbox" id="aac" ${a?.auto_close ? 'checked' : ''} class="ic-20"> Plein écran : se ferme tout seul</label>
      <label class="f">Durée plein écran (3 à 30 s)</label><input class="in" id="as" type="number" inputmode="numeric" value="${a?.seconds || 5}">
      <label class="f">Quand on touche la pub</label>${sel('ak', [['none', 'Rien'], ['tel', 'Appeler'], ['whatsapp', 'WhatsApp'], ['url', 'Ouvrir un site']], a?.link_kind || 'none')}
      <input class="in mt-8" id="al" value="${esc(a?.link || '')}" placeholder="Numéro ou lien">
      <label class="f" id="adl">Début (facultatif)</label><input class="in" id="ad1" type="datetime-local" value="${loc(a?.starts_at)}">
      <label class="f" id="adl2">Fin (facultatif)</label><input class="in" id="ad2" type="datetime-local" value="${loc(a?.ends_at)}">
      <div id="aboth"><label class="row-ic mt-12"><input type="checkbox" id="aown" ${a?.app_own ? 'checked' : ''} class="ic-20"> Période et durée différentes dans Mon Wi-Fi</label>
        <div id="aapp"><label class="f">Mon Wi-Fi : début (facultatif)</label><input class="in" id="ad3" type="datetime-local" value="${loc(a?.app_starts_at)}">
          <label class="f">Mon Wi-Fi : fin (facultatif)</label><input class="in" id="ad4" type="datetime-local" value="${loc(a?.app_ends_at)}">
          <label class="f">Mon Wi-Fi : durée plein écran (3 à 30 s, vide = la même)</label><input class="in" id="as2" type="number" inputmode="numeric" value="${a?.app_seconds || ''}"></div></div>
      <div class="stack"><button class="btn" id="ag">${a ? 'Enregistrer' : 'Publier'}</button></div>`, (el, close) => {
      // portail + Mon Wi-Fi : la même pub peut avoir une autre période (et une autre durée) dans l'application
      const chUi = () => {
        const ch = $('#ach', el).value, own = ch === 'both' && $('#aown', el).checked;
        $('#aboth', el).style.display = ch === 'both' ? '' : 'none';
        $('#aapp', el).style.display = own ? '' : 'none';
        $('#adl', el).textContent = own ? 'Portail : début (facultatif)' : 'Début (facultatif)';
        $('#adl2', el).textContent = own ? 'Portail : fin (facultatif)' : 'Fin (facultatif)';
      };
      $('#ach', el).onchange = chUi; $('#aown', el).onchange = chUi; chUi();
      $('#ai', el).onchange = () => {
        const file = $('#ai', el).files[0]; if (!file) return;
        const rd = new FileReader();
        rd.onload = () => {
          const im = new Image();
          im.onload = () => {
            let w = Math.min(900, im.width), q = 0.78, data;
            do {
              const k = w / im.width, cv = document.createElement('canvas');
              cv.width = Math.round(im.width * k); cv.height = Math.round(im.height * k);
              cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
              data = cv.toDataURL('image/jpeg', q); w = Math.round(w * 0.8); q = Math.max(0.55, q - 0.08);
            } while (data.length > 150000 && w > 250);
            if (data.length > 190000) return toast('Image trop lourde : choisis-en une plus simple', true);
            img = data; $('#ap', el).src = data; $('#ap', el).style.display = '';
          };
          im.src = rd.result;
        };
        rd.readAsDataURL(file);
      };
      $('#av', el).onchange = async () => {
        const file = $('#av', el).files[0]; vid = null; if (!file) return;
        if (file.size > 10 * 1048576) { $('#av', el).value = ''; return toast('Vidéo trop lourde : 10 Mo maximum (raccourcis-la ou baisse sa qualité)', true); }
        vid = file; $('#avi', el).textContent = 'Vidéo : ' + file.name + ' · ' + (file.size / 1048576).toFixed(1).replace('.', ',') + ' Mo';
        if (!img && !a) { const d = await videoFrame(file); if (d && !img) { img = d; $('#ap', el).src = d; $('#ap', el).style.display = ''; } }
      };
      $('#ag', el).onclick = async () => {
        const body = { zone: S.zone, zoneId: S.zone, title: $('#at', el).value, text: $('#ax', el).value, placement: $('#apl', el).value, moment: $('#am', el).value,
          audience: $('#au', el).value, auto_close: $('#aac', el).checked, seconds: parseInt($('#as', el).value, 10) || 5, link_kind: $('#ak', el).value, link: $('#al', el).value,
          starts_at: $('#ad1', el).value ? new Date($('#ad1', el).value).toISOString() : null, ends_at: $('#ad2', el).value ? new Date($('#ad2', el).value).toISOString() : null };
        const iso = (id) => ($(id, el).value ? new Date($(id, el).value).toISOString() : null);
        body.channels = $('#ach', el).value;
        body.app_own = body.channels === 'both' && $('#aown', el).checked;
        if (body.app_own) { body.app_starts_at = iso('#ad3'); body.app_ends_at = iso('#ad4'); body.app_seconds = $('#as2', el).value ? parseInt($('#as2', el).value, 10) : null; }
        else body.app_seconds = null;
        if (img) body.image = img; else if (!a) return toast(vid ? 'Choisis aussi une image d’aperçu' : 'Choisis une image', true);
        $('#ag', el).disabled = true;
        let id = a?.id;
        try { if (a) await api('/ads/' + a.id, { method: 'PATCH', body }); else id = (await api('/ads', { body })).id; }
        catch (x) { oops(x); $('#ag', el).disabled = false; return; }
        try {
          if (vid) { $('#ag', el).textContent = 'Envoi de la vidéo…'; await sendVideo(id, vid); }
          else if (a?.video_v && $('#avd', el)?.checked) await api(`/ads/${id}/video?${zq()}`, { method: 'DELETE' });
          toast(a ? 'Enregistré ✓' : 'Publicité publiée ✓');
        } catch (x) { oops(x); }
        close(); VIEWS.ads(v);
      };
    });
  }

  // ---------- promos gratuites (gérant) : bouton « J'en profite » sur le portail
  VIEWS.promos = async (v) => {
    setTitle('Promos gratuites', zoneObj().name);
    const list = await api(`/promos?${zq()}`);
    // code partagé supprimé : la promo n'est plus visible (portail, Mon Wi-Fi) tant qu'un nouveau code n'est pas choisi
    const st = (o) => o.full ? '<span class="badge b-mu">tout distribué</span>'
      : o.live && o.code_gone ? '<span class="badge b-bad">code supprimé : invisible</span>'
      : o.live ? '<span class="badge b-ok">en cours</span>' : !o.active ? '<span class="badge b-mu">arrêtée</span>'
      : o.ends_at && new Date(o.ends_at) <= new Date() ? '<span class="badge b-mu">terminée</span>' : '<span class="badge b-mu">programmée</span>';
    v.innerHTML = `${back()}<button class="btn mb-12" id="np">${I('plus')} Nouvelle promo</button>
      <div class="list">${list.length ? list.map((o, i) => `<div class="item" data-i="${i}">
        <div class="tx"><b>${esc(o.title)} ${st(o)}</b><span>${o.shared ? 'Code <b>' + esc(o.code) + '</b> · ' + o.shared_users + ' pers. à la fois · ' + esc(o.desc.replace(/^Internet gratuit /, '')) : esc(o.desc.replace(/^Internet gratuit /, '')) + ' · ' + (o.repeat === 'daily' ? '1 fois / jour' : '1 fois / téléphone')}</span></div>
        <div class="rt">${o.shared ? '<b>' + I('key') + '</b><span class="note">partagé</span>' : `<b>${N(o.claims)}${o.max_claims ? ' / ' + N(o.max_claims) : ''}</b><span class="note">codes donnés</span>`}</div></div>`).join('') : emptyBox('ticket', 'Aucune promo.')}</div>
      <p class="note">Pendant la promo, le portail affiche « J'en profite » : le client reçoit un code gratuit et il est connecté tout seul.
        Une pub « Clients de l'essai gratuit » s'affiche juste avant, s'il y en a une.</p>`;
    bindBack(v);
    $('#np', v).onclick = () => promoSheet(null, v);
    $('.list', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const o = list[+it.dataset.i];
      sheet(`<h2>${esc(o.title)}</h2><div class="sub">${esc(o.desc)}</div>
        <div class="kv"><span>État</span><b>${st(o)}</b>${o.shared ? `<span>Code partagé</span><b style="font-size:18px;letter-spacing:1px">${esc(o.code)}</b><span>En même temps</span><b>${o.shared_users} personnes</b><span>Sur le routeur</span><b>${o.code_gone ? 'Code supprimé : touche « Modifier » et choisis un nouveau code' : o.code_status === 'sold' || o.code_status === 'free' ? 'oui' : 'envoi en cours…'}</b>` : ''}<span>Combien de fois</span><b>${o.repeat === 'daily' ? 'une fois par jour et par téléphone' : 'une fois par téléphone'}</b>
          <span>Débit</span><b>${o.rate_down_k / 1000} Mbit/s</b>
          <span>Période</span><b>${o.starts_at ? dt(o.starts_at) : 'maintenant'} → ${o.ends_at ? dt(o.ends_at) : 'sans fin'}</b>
          <span>Codes donnés</span><b>${N(o.claims)}${o.max_claims ? ' / ' + N(o.max_claims) : ''}</b><span>Aujourd'hui</span><b>${N(o.claims_today)}</b>
          <span>Déjà utilisés</span><b>${N(o.used)}</b></div>
        <div class="stack"><button class="btn soft" data-e>Modifier</button><button class="btn ${o.active ? 'ghost' : ''}" data-t>${o.active ? 'Arrêter la promo' : 'Relancer'}</button>
          <button class="btn danger" data-d>Supprimer</button></div>`, (el, close) => {
        $('[data-e]', el).onclick = () => { close(); promoSheet(o, v); };
        $('[data-t]', el).onclick = async () => { try { await api('/promos/' + o.id, { method: 'PATCH', body: { zone: S.zone, active: !o.active } }); close(); toast('Enregistré ✓'); VIEWS.promos(v); } catch (x) { oops(x); } };
        $('[data-d]', el).onclick = async () => { close(); if (!await confirmSheet('Supprimer cette promo ?', 'Les codes déjà donnés restent valables jusqu\u2019à leur fin.', 'Supprimer', true)) return;
          try { await api(`/promos/${o.id}?${zq()}`, { method: 'DELETE' }); toast('Supprimée ✓'); VIEWS.promos(v); } catch (x) { oops(x); } };
      });
    };
  };
  function promoSheet(o, v) {
    const loc = (d) => d ? new Date(new Date(d).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    const m = /^(\d+)([hd])$/.exec(o?.uptime || '') || [];
    const fixed = o && !o.shared ? 'disabled' : '', sh0 = !o || o.shared;   // code partagé : tout reste modifiable
    sheet(`<h2>${o ? 'Modifier la promo' : 'Nouvelle promo gratuite'}</h2>
      ${o ? '' : `<label class="f">Type de promo</label><select class="in" id="pk"><option value="shared">Code partagé affiché sur le portail</option><option value="perso">Un code par téléphone (J'en profite)</option></select>`}
      ${!sh0 ? '' : `<div id="psh"><label class="f">Personnes connectées en même temps</label><input class="in" id="pn" type="number" inputmode="numeric" value="${o?.shared_users || 100}">
      <label class="f">Code (facultatif)</label><input class="in" id="pc" maxlength="8" value="${esc(o?.code || '')}" placeholder="vide = créé tout seul" style="text-transform:uppercase">
      <p class="note">Le code s'affiche en grand sur le portail : le client le copie ou touche « Me connecter ». Valable pour tout le monde jusqu'à la fin du délai, compté dès le début de la promo. La promo se termine toute seule à la fin du code ; pour l'arrêter plus tôt : « Arrêter la promo ».</p></div>`}
      <label class="f">Nom affiché aux clients</label><input class="in" id="pt" maxlength="40" value="${esc(o?.title || '')}" placeholder="Ex : Fête de l'indépendance">
      <label class="f">Durée d'internet offerte</label><div style="display:flex;gap:8px"><input class="in f1" id="pd" type="number" inputmode="numeric" value="${m[1] || 24}" ${fixed}>
        <select class="in f1" id="pu" ${fixed}><option value="h" ${m[2] !== 'd' ? 'selected' : ''}>heures</option><option value="d" ${m[2] === 'd' ? 'selected' : ''}>jours</option></select></div>
      <label class="f">À utiliser en (heures, facultatif)</label><input class="in" id="pv" type="number" inputmode="decimal" value="${o ? o.validity_s / 3600 : ''}" placeholder="vide = même durée" ${fixed}>
      <label class="f">Débit par client (Mbit/s)</label><input class="in" id="pr" type="number" inputmode="decimal" value="${o ? o.rate_down_k / 1000 : 2}" ${fixed}>
      <label class="f">Volume max (Mo, facultatif)</label><input class="in" id="pm" type="number" inputmode="numeric" value="${o?.data_mb || ''}" placeholder="vide = illimité" ${fixed}>
      ${o && !o.shared ? '<p class="note">La durée, le délai, le débit et le volume ne changent plus après la création : pour les changer, crée une autre promo.</p>' : ''}
      <label class="f">Combien de fois</label><select class="in" id="pp"><option value="once">Une seule fois par téléphone</option><option value="daily" ${o?.repeat === 'daily' ? 'selected' : ''}>Une fois par jour et par téléphone</option></select>
      <label class="f">Nombre max de bénéficiaires (facultatif)</label><input class="in" id="px" type="number" inputmode="numeric" value="${o?.max_claims || ''}" placeholder="vide = sans limite">
      <label class="f">Début (facultatif)</label><input class="in" id="p1" type="datetime-local" value="${loc(o?.starts_at)}">
      <label class="f">Fin (facultatif)</label><input class="in" id="p2" type="datetime-local" value="${loc(o?.ends_at)}">
      <div class="stack"><button class="btn" id="pg">${o ? 'Enregistrer' : 'Lancer la promo'}</button></div>`, (el, close) => {
      const pk = $('#pk', el);
      const pkSync = () => { if (!pk) return; const sh = pk.value === 'shared'; $('#psh', el).hidden = !sh;
        ['#pv', '#pm', '#pp', '#px', '#p2'].forEach((q) => { const x = $(q, el); x.hidden = sh; if (x.previousElementSibling?.classList.contains('f')) x.previousElementSibling.hidden = sh; }); };
      if (pk) { pk.onchange = pkSync; pkSync(); }
      else if (o?.shared) ['#pv', '#pm', '#pp', '#px', '#p2'].forEach((q) => { const x = $(q, el); x.hidden = true; if (x.previousElementSibling?.classList.contains('f')) x.previousElementSibling.hidden = true; });
      $('#pg', el).onclick = async () => {
        const body = { zone: S.zone, zoneId: S.zone, title: $('#pt', el).value, repeat: $('#pp', el).value, max_claims: $('#px', el).value,
          starts_at: $('#p1', el).value ? new Date($('#p1', el).value).toISOString() : null, ends_at: $('#p2', el).value ? new Date($('#p2', el).value).toISOString() : null };
        if (!o) Object.assign(body, { mode: pk.value, users: parseInt($('#pn', el).value, 10), code: $('#pc', el).value, duration: parseInt($('#pd', el).value, 10), unit: $('#pu', el).value, validity_h: $('#pv', el).value.replace(',', '.'),
          rate_down_m: $('#pr', el).value.replace(',', '.'), data_mb: $('#pm', el).value });
        if (o?.shared) Object.assign(body, { users: parseInt($('#pn', el).value, 10), code: $('#pc', el).value, duration: parseInt($('#pd', el).value, 10), unit: $('#pu', el).value, rate_down_m: $('#pr', el).value.replace(',', '.') });
        $('#pg', el).disabled = true;
        try { o ? await api('/promos/' + o.id, { method: 'PATCH', body }) : await api('/promos', { body }); close(); toast(o ? 'Enregistré ✓' : 'Promo lancée ✓'); VIEWS.promos(v); }
        catch (x) { oops(x); $('#pg', el).disabled = false; }
      };
    });
  }

  // ---------- réglages de la zone (gérant)
  VIEWS.zset = async (v) => {
    await loadZones();
    const z = zoneObj();
    setTitle('Réglages de la zone', z.name);
    const opt = (list, val) => list.map(([k, l]) => `<option value="${k}" ${String(k) === String(val ?? '') ? 'selected' : ''}>${l}</option>`).join('');
    v.innerHTML = `${back()}
      <div class="card"><h3>${I('wifi')} Nom du Wi-Fi</h3>
        <label class="f">Nom que les clients voient sur leur téléphone</label><input class="in" id="zn" maxlength="32" value="${esc(z.ssid || '')}" placeholder="Ex : Smart Connection">
        <p class="note">Lettres, chiffres, espaces, - _ . (32 au plus). Le routeur change le nom en quelques secondes : les téléphones connectés sont coupés et doivent choisir le nouveau nom. Réimprime ensuite les QR codes Wi-Fi.</p></div>
      <div class="card"><h3>${I('ticket')} Essai gratuit</h3>
        <label class="f">Durée par téléphone et par jour</label><select class="in" id="zt">${opt([[0, 'Désactivé'], [5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes']], z.trial_min || 0)}</select>
        <label class="f">Débit de l'essai (Mbit/s)</label><input class="in" id="ztr" type="number" inputmode="decimal" step="0.5" value="${z.trial_rate_k ? z.trial_rate_k / 1000 : 1}"></div>
      <div class="card"><h3>${I('router')} Secours 4G</h3>
        <label class="f">Port de la box 4G</label><select class="in" id="zw">${opt([['', 'Pas de secours'], ['ether2', 'ether2'], ['ether3', 'ether3'], ['ether4', 'ether4'], ['ether5', 'ether5']], z.wan2_port || '')}</select>
        <p class="note">Le port choisi sort du réseau des clients : n'y branche plus de point d'accès.</p></div>
      <div class="card"><h3>${I('refresh')} Réactivité du routeur</h3>
        <label class="f">Réaction instantanée</label><select class="in" id="zv">${opt([[3, '3 secondes'], [5, '5 secondes (recommandé)'], [10, '10 secondes'], [0, 'Désactivée']], z.watch_s ?? 5)}</select>
        <label class="f">Synchro complète</label><select class="in" id="zs">${opt([[30, '30 secondes'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes']], z.sync_interval_s || 30)}</select></div>
      <button class="btn" id="zg">Enregistrer</button>
      <p class="note mt-12">Nom de la zone, numéro, débit total : Plus › Tableau de bord complet › Réglages.</p>`;
    bindBack(v);
    $('#zg', v).onclick = async () => {
      const w = $('#zw', v).value, ssid = $('#zn', v).value.trim();
      if (ssid && !/^[A-Za-z0-9 _.\-]{1,32}$/.test(ssid)) return toast('Nom du Wi-Fi : lettres sans accent, chiffres, espaces, - _ . (32 au plus)', true);
      if (ssid !== (z.ssid || '') && !await confirmSheet('Renommer le Wi-Fi en « ' + (ssid || z.name) + ' » ?', 'Tous les téléphones connectés seront coupés : ils devront choisir le nouveau nom dans leurs réglages Wi-Fi. Les QR codes Wi-Fi déjà imprimés ne marcheront plus.', 'Renommer')) return;
      if (w !== (z.wan2_port || '') && w && !await confirmSheet('Activer le secours 4G sur ' + w + ' ?', 'Ce port sort du réseau des clients : vérifie qu\'aucun point d\'accès n\'y est branché.', 'Activer')) return;
      try {
        await api('/zones/' + S.zone, { method: 'PATCH', body: { trial_min: +$('#zt', v).value, trial_rate_k: Math.round(parseFloat($('#ztr', v).value || '1') * 1000),
          wan2_port: w || null, watch_s: +$('#zv', v).value, sync_interval_s: +$('#zs', v).value, ...(ssid !== (z.ssid || '') ? { ssid } : {}) } });
        toast('Réglages enregistrés ✓ — appliqués par le routeur en quelques secondes'); VIEWS.zset(v);
      } catch (x) { oops(x); }
    };
  };

  // ====================================================================== GÉRANT : CONSOMMATION DE DONNÉES
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
  const dayFr = (t) => { const [y, m, j] = String(t).split('-'); return `${j}/${m}/${y}`; };
  const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  function tLabel(t, step) {
    const [d, h] = String(t || '').split(' '); const [y, m, j] = d.split('-');
    return step === 'hour' ? `${j}/${m} à ${h} h` : step === 'week' ? `semaine du ${j}/${m}` : step === 'month' ? `${MOIS[+m - 1]} ${y}` : `${j}/${m}`;
  }
  const UPER = [['today', 'Aujourd\'hui'], ['yday', 'Hier'], ['7', '7 jours'], ['30', '30 jours'], ['month', 'Ce mois'], ['quarter', 'Trimestre'], ['year', 'Année'], ['custom', 'Dates']];
  const USTEP = [['', 'Auto'], ['hour', 'Heure'], ['day', 'Jour'], ['week', 'Semaine'], ['month', 'Mois']];
  const STEP_L = { hour: 'heure', day: 'jour', week: 'semaine', month: 'mois' };
  let uPer = 'today', uFrom = '', uTo = '', uStep = '', uOrder = 'desc';
  function uRange() {
    const t = new Date();
    switch (uPer) {
      case 'today': return [ymd(t), ymd(t)];
      case 'yday': return [ymd(daysAgo(1)), ymd(daysAgo(1))];
      case '7': return [ymd(daysAgo(6)), ymd(t)];
      case '30': return [ymd(daysAgo(29)), ymd(t)];
      case 'month': return [ymd(new Date(t.getFullYear(), t.getMonth(), 1)), ymd(t)];
      case 'quarter': return [ymd(new Date(t.getFullYear(), Math.floor(t.getMonth() / 3) * 3, 1)), ymd(t)];
      case 'year': return [ymd(new Date(t.getFullYear(), 0, 1)), ymd(t)];
      default: { const a = uFrom || ymd(daysAgo(6)), b = uTo || ymd(t); return a <= b ? [a, b] : [b, a]; }
    }
  }
  const usageQ = (from, to, extra = '') => `/usage?${zq()}&from=${from}&to=${to}${uStep ? '&step=' + uStep : ''}${extra}`;
  const barsHtml = (series, step) => { const mx = Math.max(1, ...series.map((x) => x.dl + x.ul));
    return `<div class="bars">${series.map((x) => `<div title="${tLabel(x.t, step)} : ${bytes(x.dl + x.ul)} (↓ ${bytes(x.dl)} · ↑ ${bytes(x.ul)}) · ${N(x.users)} client(s)" style="height:${Math.round((x.dl + x.ul) / mx * 100)}%"></div>`).join('')}</div>
      <div class="bars-l"><span>${series[0] ? tLabel(series[0].t, step) : ''}</span><span>${series.length ? tLabel(series[series.length - 1].t, step) : ''}</span></div>`; };
  const who = (c) => c.kind === 'essai' ? 'Essai gratuit' : `<span class="code">${esc(c.login)}</span>`;
  const whoSub = (c) => c.kind === 'compte' ? esc(c.label || 'Compte client') : c.kind === 'essai' ? esc(c.login) : esc(c.label || 'Code');

  VIEWS.usage = async (v) => {
    if (!S.zones.length) await loadZones();
    setTitle('Consommation', zoneObj().name);
    const [from, to] = uRange();
    const d = await api(usageQ(from, to, `&order=${uOrder}&limit=100`));
    const tot = d.total.dl + d.total.ul;
    const peak = d.series.reduce((a, x) => (x.dl + x.ul > (a ? a.dl + a.ul : 0) ? x : a), null);
    const top = Math.max(1, ...d.top.map((c) => c.total));
    v.innerHTML = `${back()}
      <div class="chips" id="up">${UPER.map(([k, l]) => `<button class="chip ${uPer === k ? 'on' : ''}" data-p="${k}">${l}</button>`).join('')}</div>
      ${uPer === 'custom' ? `<div class="grid2 mb-10"><div><label class="f">Du</label><input class="in" type="date" id="uf" value="${from}" max="${ymd(new Date())}"></div>
        <div><label class="f">Au</label><input class="in" type="date" id="ut" value="${to}" max="${ymd(new Date())}"></div></div>` : ''}
      <div class="kpis">
        <div class="kpi hero"><small>Données consommées</small><b>${bytes(tot)}</b><span>${from === to ? dayFr(from) : dayFr(from) + ' → ' + dayFr(to)}</span></div>
        <div class="kpi"><small>Téléchargé ↓</small><b>${bytes(d.total.dl)}</b></div>
        <div class="kpi"><small>Envoyé ↑</small><b>${bytes(d.total.ul)}</b></div>
        <div class="kpi tap" id="uk"><small>Clients</small><b>${N(d.total.users)}</b><span>${d.total.users ? 'moyenne ' + bytes(tot / d.total.users) : '—'}</span></div>
        <div class="kpi"><small>Plus forte ${STEP_L[d.step]}</small><b>${peak && peak.dl + peak.ul > 0 ? bytes(peak.dl + peak.ul) : '—'}</b><span>${peak && peak.dl + peak.ul > 0 ? tLabel(peak.t, d.step) : ''}</span></div>
      </div>
      <div class="card"><h3>Consommation par ${STEP_L[d.step]}</h3>
        <div class="chips" id="us">${USTEP.map(([k, l]) => `<button class="chip ${uStep === k ? 'on' : ''}" data-st="${k}">${l}</button>`).join('')}</div>
        ${barsHtml(d.series, d.step)}</div>
      <div class="sec-title" id="urk" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span>Classement des clients</span>
        <button class="chip on" id="uo">${uOrder === 'desc' ? 'Plus gros d\'abord' : 'Plus petits d\'abord'}</button></div>
      <div class="list" id="ul">${d.top.length ? d.top.map((c, i) => `<div class="item" data-i="${i}"><div class="av" style="font-weight:800;font-size:14px">${i + 1}</div>
        <div class="tx"><b>${who(c)} ${c.limit ? '<span class="badge b-warn">bridé</span>' : ''}</b><span>${whoSub(c)} · ↓ ${bytes(c.dl)} · ↑ ${bytes(c.ul)}</span>
          <div class="prog"><div style="width:${Math.max(2, Math.round(c.total / top * 100))}%;background:var(--brand2)"></div></div></div>
        <div class="rt"><b>${bytes(c.total)}</b><span class="note">${tot ? (c.total / tot * 100).toFixed(1).replace('.', ',') : 0} %</span></div></div>`).join('')
        : emptyBox('chart', 'Aucune consommation enregistrée sur cette période. Le comptage se fait à chaque rapport du routeur, depuis la mise à jour du serveur.')}</div>
      ${d.top.length >= 100 ? '<p class="note">Les 100 premiers clients sont affichés.</p>' : ''}`;
    bindBack(v);
    $('#up', v).onclick = (e) => { const b = e.target.closest('[data-p]'); if (!b) return; uPer = b.dataset.p; if (uPer !== 'custom') uStep = ''; VIEWS.usage(v); };
    if ($('#uf', v)) { const ch = () => { uFrom = $('#uf', v).value; uTo = $('#ut', v).value; if (uFrom && uTo) VIEWS.usage(v); }; $('#uf', v).onchange = ch; $('#ut', v).onchange = ch; }
    $('#us', v).onclick = (e) => { const b = e.target.closest('[data-st]'); if (b) { uStep = b.dataset.st; VIEWS.usage(v); } };
    $('#uo', v).onclick = () => { uOrder = uOrder === 'desc' ? 'asc' : 'desc'; VIEWS.usage(v); };
    $('#uk', v).onclick = () => $('#urk', v).scrollIntoView({ behavior: 'smooth' });
    $('#ul', v).onclick = (e) => { const it = e.target.closest('[data-i]'); if (it) usageSheet(d.top[+it.dataset.i], from, to, v); };
  };

  // fiche d'un client : sa consommation sur la période, brider / débrider, déconnecter
  async function usageSheet(c, from, to, v) {
    let d = null;
    try { d = await api(usageQ(from, to, '&login=' + encodeURIComponent(c.login))); } catch (x) { oops(x); }
    sheet(`<h2>${who(c)}</h2><div class="sub">${whoSub(c)} · ${from === to ? dayFr(from) : dayFr(from) + ' → ' + dayFr(to)}</div>
      <div class="kv"><span>Total</span><b>${bytes(c.total)}</b><span>Téléchargé ↓</span><b>${bytes(c.dl)}</b><span>Envoyé ↑</span><b>${bytes(c.ul)}</b>
        <span>Jours d'utilisation</span><b>${N(c.days)}</b><span>Appareil</span><b>${esc(c.mac || '—')}</b>
        ${c.limit ? `<span>Débit limité</span><b>↓ ${c.limit.down_k / 1000} · ↑ ${c.limit.up_k / 1000} Mbit/s${c.limit.expires_at ? ' jusqu\'au ' + dt(c.limit.expires_at) : ''}</b>` : ''}</div>
      ${d && d.series.length > 1 ? `<div style="margin:10px 0">${barsHtml(d.series, d.step)}</div>` : ''}
      <div class="stack">${c.kind === 'essai' ? '' : c.limit ? '<button class="btn soft" data-un>Retirer la limite de débit</button>' : `<button class="btn soft" data-lim>${I('gauge')} Limiter son débit</button>`}
        ${c.mac ? `<button class="btn ghost" data-k>${I('plug')} Déconnecter (il garde son temps)</button>` : ''}
        ${c.kind === 'code' ? `<button class="btn ghost" data-c>${I('ticket')} Voir le code</button>` : ''}</div>`, (el, close) => {
      if ($('[data-lim]', el)) $('[data-lim]', el).onclick = () => { close(); limitSheet(c.login, () => VIEWS.usage(v)); };
      if ($('[data-un]', el)) $('[data-un]', el).onclick = async () => { try { await api(`/bw-limits/${c.limit.id}?${zq()}`, { method: 'DELETE' }); close(); toast('Limite retirée ✓ — appliqué en quelques secondes'); VIEWS.usage(v); } catch (x) { oops(x); } };
      if ($('[data-k]', el)) $('[data-k]', el).onclick = async () => { try { await api('/commands', { body: { zoneId: S.zone, kind: 'kick', mac: c.mac } }); close(); toast('Déconnexion envoyée ✓'); } catch (x) { oops(x); } };
      if ($('[data-c]', el)) $('[data-c]', el).onclick = () => { close(); codeFilter = 'all'; codePricing = ''; codeQ = c.login; go('codes'); };
    });
  }

  // brider un client (code ou compte) : débit propre, pour une durée ou jusqu'à ce qu'on le retire
  function limitSheet(login, done) {
    sheet(`<h2>Limiter le débit</h2><div class="sub">Le client est déconnecté une seconde puis se reconnecte tout seul avec ce débit.</div>
      <label class="f">Code ou identifiant du client</label><input class="in code" id="ll" value="${esc(login || '')}" autocapitalize="characters" placeholder="Ex : ABCD2345">
      <div class="grid2"><div><label class="f">Débit ↓ (Mbit/s)</label><input class="in" id="ld" type="number" inputmode="decimal" step="0.1" value="1"></div>
        <div><label class="f">Débit ↑ (Mbit/s)</label><input class="in" id="lu" type="number" inputmode="decimal" step="0.1" placeholder="= ↓"></div></div>
      <label class="f">Pendant (heures, vide = jusqu'à ce que tu la retires)</label><input class="in" id="lh" type="number" inputmode="decimal" placeholder="Ex : 24">
      <label class="f">Raison (facultatif)</label><input class="in" id="ln" placeholder="Ex : téléchargements trop lourds">
      <div class="stack"><button class="btn" id="lg">${I('gauge')} Appliquer</button></div>`, (el, close) => {
      $('#lg', el).onclick = async () => {
        $('#lg', el).disabled = true;
        try {
          await api('/bw-limits', { body: { zoneId: S.zone, login: $('#ll', el).value.trim(), down_m: $('#ld', el).value, up_m: $('#lu', el).value, hours: $('#lh', el).value, note: $('#ln', el).value } });
          close(); toast('Débit limité ✓ — appliqué par le routeur en quelques secondes'); if (done) done();
        } catch (x) { oops(x); $('#lg', el).disabled = false; }
      };
    });
  }

  // ====================================================================== GÉRANT : BANDE PASSANTE
  const mbit = (k) => (k ? (k / 1000).toLocaleString('fr-FR') + ' Mbit/s' : '—');
  const BR_L = { ether2: 'Port ether2', ether3: 'Port ether3', ether4: 'Port ether4', ether5: 'Port ether5', wifi: 'Wi-Fi du routeur' };
  VIEWS.bw = async (v) => {
    await loadZones();
    setTitle('Bande passante', zoneObj().name);
    const d = await api(`/bandwidth?${zq()}`);
    const ok = (a) => (a ? '<span class="badge b-ok">appliqué</span>' : '<span class="badge b-warn">en cours d\'envoi</span>');
    const live = (d.live || []).filter((x) => !/^T-/.test(x.user || '')).sort((a, b) => (b.dl || 0) - (a.dl || 0));
    v.innerHTML = `${back()}
      <div class="card tap" id="bt"><h3>${I('gauge')} Débit total de la zone</h3>
        <div class="kv"><span>Réception ↓</span><b>${mbit(d.total.down_k)}</b><span>Envoi ↑</span><b>${mbit(d.total.up_k)}</b></div>
        <p class="note">Partagé entre tous les clients. Règle-le un peu sous le débit réel de Starlink (ex. 80 %) pour garder une connexion fluide.</p></div>
      <div class="sec-title">Débit par forfait</div>
      <div class="list" id="bp">${d.pricings.map((p, i) => `<div class="item" data-i="${i}"><div class="av">${I('tag')}</div><div class="tx"><b>${esc(p.label)} ${p.active ? '' : '<span class="badge b-mu">retiré</span>'}</b>
        <span>${p.shared_users || 1} appareil(s) par code</span></div><div class="rt"><b>↓ ${mbit(p.rate_down_k)}</b><span class="note">↑ ${mbit(p.rate_up_k)}</span></div></div>`).join('') || emptyBox('tag', 'Aucun forfait')}</div>
      <div class="sec-title">Essai gratuit</div>
      <div class="list"><div class="item" id="be"><div class="av">${I('gift')}</div><div class="tx"><b>${d.trial.min ? d.trial.min + ' min par appareil et par jour' : 'Désactivé'}</b><span>Débit des essais</span></div>
        <div class="rt"><b>${mbit(d.trial.rate_k)}</b></div></div></div>
      <div class="sec-title row-sb"><span>Clients bridés</span>${d.limits.length ? ok(d.limits_applied) : ''}</div>
      <button class="btn mb-10" id="bn">${I('plus')} Limiter le débit d'un client</button>
      <div class="list" id="bl">${d.limits.length ? d.limits.map((l, i) => `<div class="item" data-i="${i}"><div class="av" style="background:var(--warn-bg);color:var(--warn)">${I('gauge')}</div>
        <div class="tx"><b><span class="code">${esc(l.login)}</span></b><span>${esc(l.label || '')}${l.note ? ' · ' + esc(l.note) : ''} · ${l.expires_at ? 'jusqu\'au ' + dt(l.expires_at) : 'jusqu\'à retrait'}</span></div>
        <div class="rt"><b>↓ ${mbit(l.down_k)}</b><span class="note">↑ ${mbit(l.up_k)}</span></div></div>`).join('') : emptyBox('gauge', 'Aucun client bridé.')}</div>
      <div class="sec-title row-sb"><span>Débit par branche du réseau</span>${Object.values(d.branches).some((b) => b.down_k || b.up_k) ? ok(d.branches_applied) : ''}</div>
      <div class="list" id="bb">${Object.keys(BR_L).map((k) => { const b = d.branches[k] || {};
        return `<div class="item" data-k="${k}"><div class="av">${I(k === 'wifi' ? 'wifi' : 'router')}</div><div class="tx"><b>${esc(b.label || BR_L[k])}</b><span>${BR_L[k]}</span></div>
          <div class="rt"><b>${b.down_k ? '↓ ' + mbit(b.down_k) : 'sans limite'}</b><span class="note">${b.up_k ? '↑ ' + mbit(b.up_k) : ''}</span></div></div>`; }).join('')}</div>
      ${live.length ? `<div class="sec-title">Connectés maintenant (les plus gourmands d'abord)</div><div class="list" id="bc">${live.slice(0, 15).map((c, i) => `<div class="item" data-i="${i}"><div class="av">${I('user')}</div>
        <div class="tx"><b class="code">${esc(c.user)}</b><span>${esc(c.mac || '')} · depuis ${dur(c.up)}</span></div><div class="rt"><b>${bytes(c.dl)}</b><span class="badge b-br">limiter</span></div></div>`).join('')}</div>` : ''}`;
    bindBack(v);
    const reload = () => VIEWS.bw(v);
    const num = (x) => (x === '' || x == null ? null : Math.round(parseFloat(String(x).replace(',', '.')) * 1000));
    $('#bt', v).onclick = () => sheet(`<h2>Débit total de la zone</h2><div class="sub">Vide = pas de plafond (tout le débit de Starlink).</div>
      <div class="grid2"><div><label class="f">Réception ↓ (Mbit/s)</label><input class="in" id="td" type="number" inputmode="decimal" value="${d.total.down_k ? d.total.down_k / 1000 : ''}"></div>
        <div><label class="f">Envoi ↑ (Mbit/s)</label><input class="in" id="tu" type="number" inputmode="decimal" value="${d.total.up_k ? d.total.up_k / 1000 : ''}"></div></div>
      <div class="stack"><button class="btn" id="tg">Enregistrer</button></div>`, (el, close) => {
      $('#tg', el).onclick = async () => { try { await api('/zones/' + S.zone, { method: 'PATCH', body: { total_down_k: num($('#td', el).value), total_up_k: num($('#tu', el).value) } }); close(); toast('Débit total enregistré ✓'); reload(); } catch (x) { oops(x); } };
    });
    $('#bp', v).onclick = (e) => { const it = e.target.closest('[data-i]'); if (!it) return; const p = d.pricings[+it.dataset.i];
      sheet(`<h2>${esc(p.label)}</h2><div class="sub">Débit de chaque client qui a ce forfait. S'applique aux connexions suivantes.</div>
        <div class="grid2"><div><label class="f">Réception ↓ (Mbit/s)</label><input class="in" id="pd" type="number" inputmode="decimal" step="0.5" value="${p.rate_down_k / 1000}"></div>
          <div><label class="f">Envoi ↑ (Mbit/s)</label><input class="in" id="pu" type="number" inputmode="decimal" step="0.5" value="${p.rate_up_k / 1000}"></div></div>
        <label class="f">Appareils par code</label><input class="in" id="ps" type="number" inputmode="numeric" min="1" max="20" value="${p.shared_users || 1}">
        <div class="stack"><button class="btn" id="pg">Enregistrer</button></div>`, (el, close) => {
        $('#pg', el).onclick = async () => { try { await api('/pricing/' + p.id, { method: 'PATCH', body: { rate_down_k: num($('#pd', el).value), rate_up_k: num($('#pu', el).value), shared_users: parseInt($('#ps', el).value, 10) } }); close(); toast('Débit du forfait enregistré ✓'); reload(); } catch (x) { oops(x); } };
      }); };
    $('#be', v).onclick = async () => { const r = await promptSheet('Débit des essais gratuits', 'Mbit/s (même valeur en réception et en envoi)', { inputmode: 'decimal', value: String(d.trial.rate_k / 1000), ok: 'Enregistrer' });
      if (r === null) return; try { await api('/zones/' + S.zone, { method: 'PATCH', body: { trial_rate_k: num(r) } }); toast('Débit des essais enregistré ✓'); reload(); } catch (x) { oops(x); } };
    $('#bn', v).onclick = () => limitSheet('', reload);
    $('#bl', v).onclick = async (e) => { const it = e.target.closest('[data-i]'); if (!it) return; const l = d.limits[+it.dataset.i];
      if (!await confirmSheet('Retirer la limite de ' + l.login + ' ?', 'Le client retrouve le débit de son forfait (déconnecté une seconde).', 'Retirer la limite')) return;
      try { await api(`/bw-limits/${l.id}?${zq()}`, { method: 'DELETE' }); toast('Limite retirée ✓'); reload(); } catch (x) { oops(x); } };
    $('#bb', v).onclick = (e) => { const it = e.target.closest('[data-k]'); if (!it) return; const k = it.dataset.k, b = d.branches[k] || {};
      sheet(`<h2>${esc(b.label || BR_L[k])}</h2><div class="sub">Plafond partagé par tous les clients de cette branche (${BR_L[k]}). Vide = sans limite.</div>
        <label class="f">Nom de la branche</label><input class="in" id="kl" value="${esc(b.label || '')}" placeholder="Ex : Marché, Quartier nord">
        <div class="grid2"><div><label class="f">Réception ↓ (Mbit/s)</label><input class="in" id="kd" type="number" inputmode="decimal" value="${b.down_k ? b.down_k / 1000 : ''}"></div>
          <div><label class="f">Envoi ↑ (Mbit/s)</label><input class="in" id="ku" type="number" inputmode="decimal" value="${b.up_k ? b.up_k / 1000 : ''}"></div></div>
        <div class="stack"><button class="btn" id="kg">Enregistrer</button></div>`, (el, close) => {
        $('#kg', el).onclick = async () => {
          const body = {}; for (const [n, x] of Object.entries(d.branches)) body[n] = { label: x.label || '', down_m: x.down_k ? x.down_k / 1000 : '', up_m: x.up_k ? x.up_k / 1000 : '' };
          body[k] = { label: $('#kl', el).value, down_m: $('#kd', el).value, up_m: $('#ku', el).value };
          try { await api(`/zones/${S.zone}/branches`, { method: 'PUT', body }); close(); toast('Branche enregistrée ✓'); reload(); } catch (x) { oops(x); }
        };
      }); };
    if ($('#bc', v)) $('#bc', v).onclick = (e) => { const it = e.target.closest('[data-i]'); if (it) limitSheet(live[+it.dataset.i].user, reload); };
  };

  // ---------- sécurité (tous)
  VIEWS.security = async (v) => {
    setTitle('Sécurité');
    const pin = !!store.get(PIN_KEY);
    let sess = [];
    if (S.role === 'admin') sess = await api('/sessions').catch(() => []);
    v.innerHTML = `${back()}<div class="card"><h3>${I('lock')} Code de verrouillage</h3><p class="note">Obligatoire. Demandé quand tu reviens dans WiFi Pro après le délai choisi, et après 5 minutes sans toucher l'écran. 5 erreurs = déconnexion. Code oublié : « Déconnexion » sur l'écran verrouillé, puis reconnecte-toi avec ton mot de passe.</p>
        <label class="f">Verrouiller quand je quitte l'application</label>
        <div class="chips" id="ld">${[[0, 'Tout de suite'], [60_000, 'Après 1 min'], [120_000, 'Après 2 min'], [300_000, 'Après 5 min']].map(([d, l]) => `<button class="chip ${lockDelay() === d ? 'on' : ''}" data-d="${d}">${l}</button>`).join('')}</div>
        <div class="grid2"><button class="btn soft" id="pin">Changer le code</button><button class="btn ghost" id="lnow">Verrouiller maintenant</button></div></div>
      ${S.role === 'admin' ? `<div class="card"><h3>${I('phone')} Appareils connectés au compte gérant</h3><div class="list" style="box-shadow:none">${sess.map((x) => `<div class="item" data-info="1"><div class="tx"><b>${esc(x.device || 'Appareil')}</b><span>connecté ${dt(x.created_at)} · actif ${ago(x.last_seen_at)}</span></div></div>`).join('') || emptyBox('phone', '—')}</div>
        <button class="btn danger" id="rev">Déconnecter tous les autres appareils</button>
        <p class="note">À faire si un téléphone est perdu ou volé. Pour changer le mot de passe du gérant : variable ADMIN_PASSWORD sur Railway.</p></div>` : ''}
      <div class="card"><h3>${I('shield')} Protection</h3><p class="note">Connexion chiffrée (HTTPS). Aucun mot de passe n'est gardé dans l'application : seulement une session, révocable à distance.
        Trop d'erreurs de mot de passe bloquent l'accès 30 minutes.</p></div>`;
    bindBack(v);
    $('#pin', v).onclick = () => setPin(!pin);
    $('#lnow', v).onclick = () => lockScreen();
    $('#ld', v).onclick = (e) => { const b = e.target.closest('[data-d]'); if (!b) return; store.set(LOCK_D, +b.dataset.d); toast('Enregistré ✓'); VIEWS.security(v); };
    if ($('#rev', v)) $('#rev', v).onclick = async () => { if (!await confirmSheet('Déconnecter les autres appareils ?', 'Ils devront se reconnecter avec le mot de passe.', 'Déconnecter', true)) return;
      try { const r = await api('/sessions/revoke', { body: {} }); toast(`${r.revoked} appareil(s) déconnecté(s) ✓`); VIEWS.security(v); } catch (x) { oops(x); } };
  };

  // ====================================================================== VENDEURS
  async function loadMe() { S.me = await api('/me'); return S.me; }
  const telFmt = (n, dial) => { let d = String(n || '').replace(/\D/g, ''); const c = String(dial || '225'); if (d.length > 10 && d.startsWith(c)) d = d.slice(c.length); return d.replace(/(\d{2})(?=\d)/g, '$1 ').trim(); };
  function balanceCard(me) {
    const p = me.perms || {};
    return `<div class="kpis"><div class="kpi hero tap" data-go="more" data-sub="rmoves"><small>Mon solde</small><b>${F(me.balance)}</b>
      <span>commission ${me.commission_pct} %${p.daily_limit ? ` · plafond ${F(me.today.gross)} / ${F(p.daily_limit)}` : ''}${p.overdraft ? ` · découvert ${F(p.overdraft)}` : ''}</span></div>
      <div class="kpi tap" ${me.perms?.codes ? 'data-go="rcodes" data-days="1"' : ''}><small>Ventes aujourd'hui</small><b>${N(me.today.n)}</b><span>${F(me.today.gross)}</span></div>
      <div class="kpi tap" ${me.perms?.stats ? 'data-go="rstats"' : ''}><small>Gagné aujourd'hui</small><b style="color:var(--ok)">${F(me.today.earned + (me.today_shares?.team || 0) + (me.today_shares?.zone || 0) + (me.today_shares?.apport || 0))}</b></div></div>`;
  }
  // Gérant / grossiste : payer son prix par Wave (sans solde) ou par son solde
  function sellHow(o, me) {
    return new Promise((res) => {
      sheet(`<h2>Vendre « ${esc(o.label)} » — ${F(o.price)}</h2><div class="sub">Tu paies ${F(o.cost)} au lieu de ${F(o.price)} : encaisse ${F(o.price)} auprès du client, tu gagnes ${F(o.price - o.cost)}.</div>
        <div class="stack"><button class="btn" data-w>Payer ${F(o.cost)} par Wave</button>
        <button class="btn soft" data-b ${me.balance + (me.perms?.overdraft || 0) < o.cost ? 'disabled' : ''}>Prendre sur mon solde (${F(me.balance)})</button>
        <button class="btn ghost" data-wn>${me.wave_payer ? `Je paie depuis le ${esc(telFmt(me.wave_payer, me.dial))} · changer` : 'Déclarer mon numéro Wave'}</button>
        <button class="btn ghost" data-n>Annuler</button></div>`, (el, close) => {
        $('[data-wn]', el).onclick = async () => { close(); if (await setWaveNumber(me)) res(await sellHow(o, me)); else res(null); };
        $('[data-w]', el).onclick = () => { close(); res('wave'); }; $('[data-b]', el).onclick = () => { close(); res('balance'); }; $('[data-n]', el).onclick = () => { close(); res(null); };
      });
    });
  }
  async function setWaveNumber(me, ref) {
    const n = await promptSheet('Mon numéro Wave', 'Numéro Wave avec lequel tu paies', { type: 'tel', inputmode: 'tel', value: telFmt(me.wave_payer, me.dial), ok: 'Enregistrer',
      sub: 'Le numéro de TON compte Wave, celui qui envoie l\'argent. Seul un paiement fait depuis ce numéro te donnera le code.' });
    if (!n) return false;
    try { const x = await api(ref ? `/sell-wave/${ref}/payer` : '/wave-number', { body: { phone: n } }); me.wave_payer = x.wave_payer; if (S.me) S.me.wave_payer = x.wave_payer; toast('Numéro Wave enregistré'); return true; } catch (e) { oops(e); return false; }
  }
  // ---------- vente payée par Wave (gérant, grossiste) : écran d'attente avec minuteur, puis le code s'affiche TOUT SEUL,
  // quel que soit l'écran ouvert (même après « retour », un autre menu, ou l'application quittée puis rouverte).
  const WS_KEY = 'wp_wsales';
  const wsList = () => { let l = null; try { l = JSON.parse(store.get(WS_KEY) || 'null'); } catch (e) {} return Array.isArray(l) ? l.filter((x) => x && x.ref && Date.now() - x.t0 < 24 * 3600e3) : []; };
  const wsSave = (l) => store.set(WS_KEY, l.length ? JSON.stringify(l) : null);
  const wsDrop = (ref) => wsSave(wsList().filter((x) => x.ref !== ref));
  async function waveSale(o, phone, me) {
    // numéro Wave déclaré une fois : seul un paiement fait depuis ce numéro donne le code
    if (!me.wave_payer && !(await setWaveNumber(me))) return;
    let w; try { w = await api('/sell-wave', { body: { pricingId: o.id, phone } }); } catch (x) { oops(x); return; }
    const p = { ref: w.ref, due: w.due, label: w.label, price: o.price, payer: w.payer, url: w.url || null, phone: phone || '', t0: Date.now() };
    wsSave([...wsList().filter((x) => x.ref !== p.ref), p]);
    waitScreen(p);
    if (p.url) setTimeout(() => { location.href = p.url; }, 400);   // Wave s'ouvre tout de suite ; au retour, l'attente est là
  }
  function waitScreen(p) {
    const me = S.me || {};
    sheet(`<div data-wwait="${esc(p.ref)}"><h2 class="tc">Paie ${F(p.due)} par Wave</h2>
      <div class="sub tc">« ${esc(p.label)} » · paie <b>exactement ${F(p.due)}</b> (ou plus : le surplus va sur ton solde) depuis le <b>${esc(telFmt(p.payer, me.dial))}</b>.</div>
      <div class="tc" style="margin:14px 0 4px"><div class="note">Ton code s'affiche tout seul dès que le paiement est reçu</div>
        <div data-tm style="font:700 52px var(--f-disp);letter-spacing:.04em;margin:6px 0">1:30</div><div class="note" data-st>En attente du paiement…</div></div>
      <div class="stack">${p.url ? `<button class="btn" data-ow>Ouvrir Wave et payer ${F(p.due)}</button>` : ''}
        <div data-late hidden><p class="note tc">Toujours rien ? Vérifie que tu as payé <b>au moins ${F(p.due)}</b> depuis le bon numéro. Le code s'affichera ici dès que Wave le confirme.</p>
          <div class="grid2"><button class="btn soft" data-pn>Changer de numéro</button><button class="btn ghost" data-cx>Je n'ai pas payé : annuler</button></div></div>
        <button class="btn ghost" data-more>➕ Faire une autre vente pendant ce temps</button></div>
      ${(() => { const o = wsList().filter((x) => x.ref !== p.ref); return o.length ? `<div class="sec-title mt-12">Autres ventes en attente (${o.length})</div><div class="list">${o.map((x) => `<div class="item" data-wsw="${esc(x.ref)}"><div class="tx"><b>${esc(x.label)}</b><span>${F(x.due)} à payer · lancée ${dt(new Date(x.t0).toISOString())}</span></div><span class="chev">${I('chev')}</span></div>`).join('')}</div>` : ''; })()}
      </div>`, (el, close) => {
      const back = $('#sheet-layer .back'); if (back) back.onclick = () => toast('Attends ton code : il s\'affiche ici tout seul.');   // pas de fermeture par erreur
      // autre vente : l'attente continue en arrière-plan, le code de chaque vente s'affichera tout seul
      $('[data-more]', el).onclick = () => { close(); toast('Le code s\'affichera tout seul dès que le paiement est reçu'); go('sell'); };
      el.addEventListener('click', (ev) => { const it = ev.target.closest('[data-wsw]'); if (!it) return; const x = wsList().find((y) => y.ref === it.dataset.wsw); if (x) waitScreen(x); });
      if ($('[data-ow]', el)) $('[data-ow]', el).onclick = () => { location.href = p.url; };
      $('[data-pn]', el).onclick = async () => { if (await setWaveNumber(me, p.ref)) { p.payer = me.wave_payer; wsSave(wsList().map((x) => (x.ref === p.ref ? { ...x, payer: p.payer } : x))); waitScreen(p); } };
      $('[data-cx]', el).onclick = async () => {
        if (!await confirmSheet('Annuler cette vente ?', 'Seulement si tu n\'as PAS payé. Un paiement déjà fait ne donnerait plus de code automatiquement.', 'Annuler la vente', true)) return waitScreen(p);
        try { await api(`/sell-wave/${p.ref}/cancel`, { body: {} }); } catch (x) {}
        wsDrop(p.ref); toast('Vente annulée'); if (S.view === 'sell') render(true);
      };
      const tick = () => {
        if (!document.body.contains(el)) return;
        const left = Math.max(0, 90 - Math.floor((Date.now() - p.t0) / 1000));
        $('[data-tm]', el).textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
        $('[data-late]', el).hidden = left > 0;
        setTimeout(tick, 1000);
      };
      tick(); wsWatch(true);
    });
  }
  // veilleur global : interroge les ventes en attente et affiche le code par-dessus tout ce qui est ouvert
  let wsBusy = false, wsTimer = null;
  async function wsWatch(now) {
    clearTimeout(wsTimer);
    const run = async () => {
      if (wsBusy || S.role !== 'reseller' || !S.token) return;
      const list = wsList(); if (!list.length) return;
      wsBusy = true;
      try {
        for (const p of list) {
          let y; try { y = await api(`/sell-wave/${p.ref}`); } catch (e) { if (/inconnue|404/i.test(e.message)) wsDrop(p.ref); continue; }
          const box = document.querySelector(`[data-wwait="${p.ref}"]`);
          if (y.status === 'success' && y.code) {
            wsDrop(p.ref);
            document.querySelectorAll('.chat').forEach((c) => c.remove());   // une conversation ouverte ne doit pas cacher le code
            saleResult({ code: y.code, label: y.label, price: y.price, commission: y.price - y.due }, p.phone, S.me || {});
            try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {}
            if (S.view === 'sell' && !S.sub) loadMe().then(() => { const b = $('#view .kpis'); if (!b) return; }).catch(() => {});
            break;   // un code à la fois ; le suivant au prochain tour
          }
          if (y.status === 'paid_no_stock' && box) $('[data-st]', box).textContent = 'Paiement reçu, mais plus de code en stock : le code arrive dès que le stock revient.';
          if (['failed', 'cancelled'].includes(y.status)) {
            wsDrop(p.ref);
            if (!box) toast(`Vente « ${y.label} » : ${y.review_note || 'paiement non reçu, vente annulée.'}`, true);
            if (box) { $('[data-st]', box).textContent = y.review_note || 'Paiement non reçu : vente annulée.'; $('[data-tm]', box).textContent = '—';
              setTimeout(() => { if (document.body.contains(box)) $('#sheet-layer').innerHTML = ''; }, 6000); }
          }
        }
      } finally { wsBusy = false; }
      if (wsList().length) wsTimer = setTimeout(run, document.hidden ? 15000 : 4000);
    };
    if (now) run(); else wsTimer = setTimeout(run, 4000);
  }
  // au retour dans l'application (après Wave) ou à l'ouverture : l'attente revient à l'écran, ou le code s'affiche
  function wsResume() {
    if (S.role !== 'reseller' || !S.token) return;
    const l = wsList(); if (!l.length) return;
    if (!$('.lock') && !$('#sheet-layer').innerHTML) waitScreen(l[l.length - 1]);
    wsWatch(true);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(wsResume, 300); });
  function saleResult(r, phone, me) {
    const msg = r.code ? `Votre code Wi-Fi ${me.zone} : ${r.code} (${r.label}). Connectez-vous au Wi-Fi puis tapez ce code. Temps fini ? Coupez puis rallumez le Wi-Fi. Merci !`
      : `Votre compte Wi-Fi ${r.account} a été rechargé : ${r.label}.`;
    const tel = String(phone || '').replace(/\D/g, ''), intl = tel ? (tel.startsWith(me.dial || '225') ? tel : (me.dial || '225') + tel) : '';
    sheet(`<div class="tc"><div class="note">${r.code ? 'Code à donner au client' : 'Compte rechargé'}</div>
      <div class="bigcode code">${esc(r.code || r.account)}</div><div class="note">${esc(r.label)} · encaisse ${F(r.price)}${r.commission != null ? ' · tu gagnes ' + F(r.commission) : ''}</div></div>
      <div class="stack"><div class="grid2"><button class="btn soft" data-c>${I('copy')} Copier</button><button class="btn wa" data-w>WhatsApp</button></div>${r.code ? `<button class="btn" data-m>${I('chat')} Envoyer dans Mon Wi-Fi</button>` : ''}<button class="btn ghost" data-x>Fermer</button></div>`,
    (el, close) => { el.style.zIndex = 71; const bk = $('#sheet-layer .back'); if (bk) bk.style.zIndex = 70;
      $('[data-c]', el).onclick = () => (r.code ? copyCode(msg, r.code) : copy(msg)); $('[data-w]', el).onclick = () => (r.code ? waCode(msg, intl, r.code) : waAsk(msg, intl)); $('[data-x]', el).onclick = close; if (r.code) $('[data-m]', el).onclick = () => shareInApp(r.code, phone); });
  }
  // Envoyer un code vendu dans la conversation « Écrire au gérant » du client : il s'enregistre tout seul dans Mon Wi-Fi
  async function shareInApp(code, phone) {
    const adm = S.role === 'admin', list = adm || S.me?.perms?.messages;
    let threads = [];
    if (list) { try { threads = (await api('/support' + (adm ? '?' + zq() : ''))).list.slice(0, 30); } catch (e) {} }
    sheet(`<h2>Envoyer le code ${esc(code)}</h2><div class="sub">Le code apparaît dans « Mes codes » de l'application Mon Wi-Fi du client (son numéro de compte). Un code envoyé ne peut plus aller à un autre client.</div>
      <label class="f">Numéro du client</label><input class="in" id="shp" type="tel" inputmode="tel" value="${esc(phone || '')}" placeholder="07 00 00 00 00">
      <div class="stack"><button class="btn" id="shg">${I('chat')} Envoyer</button></div>
      ${threads.length ? `<div class="sec-title">Ou choisis sa conversation</div><div class="list" style="max-height:38vh;overflow:auto">${threads.map((t) => `<div class="item" data-th="${t.id}"><div class="av">${esc((t.name || '?')[0].toUpperCase())}</div><div class="tx"><b>${esc(t.name)}</b><span>${t.phone ? '+' + esc(t.phone) + ' · ' : ''}${ago(t.last_at)}</span></div></div>`).join('')}</div>` : ''}
      <button class="btn ghost mt-8" id="shx">Annuler</button>`, (el, close) => {
      const send = async (body) => {
        try { const x = await api('/support/send-code', { body: { code, zone: S.zone, ...body } }); close();
          toast(x.account === false ? `Code réservé au ${tel2(x.phone)} : il apparaîtra dès qu'il crée son compte Mon Wi-Fi` : x.phone ? `Code envoyé dans Mon Wi-Fi du ${tel2(x.phone)} ✓` : 'Code envoyé dans Mon Wi-Fi ✓'); }
        catch (e) { oops(e); }
      };
      $('#shg', el).onclick = () => { const p = $('#shp', el).value.trim(); if (p.replace(/\D/g, '').length < 8) return toast('Entre le numéro du client, ou choisis sa conversation', true); send({ phone: p }); };
      $$('[data-th]', el).forEach((b) => { b.onclick = () => send({ thread: b.dataset.th }); });
      $('#shx', el).onclick = close;
    });
  }
  VIEWS.sell = async (v) => {
    if (S.role === 'admin') return adminSell(v);
    const me = await loadMe();
    setTitle(me.name, me.zone + (me.manager ? ' · gérant' : me.level === 2 && me.parent ? ' · revendeur de ' + me.parent : me.perms?.subs ? ' · grossiste' : ''));
    let chosen = null;
    v.innerHTML = `${balanceCard(me)}<button class="btn ghost mb-12" id="myqr">${I('store')} Mon QR code</button>${me.perms?.sell ? `<div class="sec-title">Choisis le forfait</div>
      <div class="offers">${me.offers.map((o) => `<button class="offer" data-o="${o.id}" ${o.stock > 0 ? '' : 'disabled'}><b>${esc(o.label)}</b><div class="px">${F(o.price)}</div>
        <small>tu paies ${F(o.cost)} · +${F(o.price - o.cost)}${o.stock > 0 ? '' : ' · épuisé'}</small></button>`).join('')}</div>
      <label class="f">Numéro du client (facultatif)</label><input class="in" id="sp" type="tel" inputmode="tel" placeholder="07 00 00 00 00">
      <button class="btn mt-14" id="sg" disabled>Choisis un forfait</button>` : `<div class="card">${emptyBox('ban', 'Le gérant ne t\'a pas donné le droit de vendre des codes.')}</div>`}`;
    $('#myqr', v).onclick = () => showQr();
    if (!me.perms?.sell) return;
    $('.offers', v).onclick = (e) => { const b = e.target.closest('[data-o]'); if (!b || b.disabled) return;
      $$('.offer', v).forEach((x) => x.classList.toggle('sel', x === b)); chosen = me.offers.find((o) => String(o.id) === b.dataset.o);
      $('#sg', v).disabled = false; $('#sg', v).textContent = `Vendre « ${chosen.label} » — ${F(chosen.price)}`; };
    $('#sg', v).onclick = async () => {
      if (me.wave_sell) { const how = await sellHow(chosen, me); if (!how) return; if (how === 'wave') return waveSale(chosen, $('#sp', v).value, me, v); }
      else if (!await confirmSheet(`Vendre « ${chosen.label} » ?`, `${F(chosen.cost)} seront débités de ton solde. Encaisse ${F(chosen.price)} auprès du client.`, 'Vendre')) return;
      $('#sg', v).disabled = true;
      try { const phone = $('#sp', v).value; const r = await api('/sell', { body: { pricingId: chosen.id, phone } }); saleResult(r, phone, me); VIEWS.sell(v); }
      catch (x) { oops(x); $('#sg', v).disabled = false; }
    };
  };
  let rDays = 30;
  // ---------- Tickets papier confiés à ce vendeur par le gérant : vendus en espèces, comptés à leur 1re connexion
  VIEWS.rpaper = async (v) => {
    setTitle('Tickets papier', S.me?.name);
    const d = await api('/paper');
    const tot = d.lots.reduce((a, l) => ({ hand: a.hand + l.qty - l.used, used: a.used + l.used, owe: a.owe + (l.qty - l.used) * l.cost }), { hand: 0, used: 0, owe: 0 });
    v.innerHTML = `${back()}<p class="note">Le gérant t'a confié ces tickets. Vends-les en espèces : chaque ticket est compté comme vendu par toi à sa <b>1re connexion</b>, et ton solde est débité du prix moins ta commission.</p>
      ${d.lots.length ? `<div class="kpis"><div class="kpi"><small>En main</small><b>${N(tot.hand)}</b><span>tickets à vendre</span></div><div class="kpi"><small>Vendus</small><b>${N(tot.used)}</b><span>déjà utilisés</span></div></div>` : ''}
      <div class="list">${d.lots.map((l, i) => `<div class="item" data-i="${i}"><div class="av">${I('ticket')}</div><div class="tx"><b>${esc(l.label)} · ${F(l.price)}</b>
        <span>${l.qty - l.used} en main · ${l.used} vendu${l.used > 1 ? 's' : ''} sur ${l.qty} · reçu ${dt(l.created_at)}</span><span class="note">Tu paies ${F(l.cost)} par ticket vendu (commission ${F(l.price - l.cost)})</span></div>
        <span class="chev">${I('chev')}</span></div>`).join('') || emptyBox('ticket', 'Aucun ticket papier ne t’a été confié pour l’instant.')}</div>`;
    bindBack(v);
    $('.list', v).onclick = async (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const l = d.lots[+it.dataset.i];
      let k; try { k = await api('/paper/' + encodeURIComponent(l.lot)); } catch (x) { oops(x); return; }
      const hand = k.codes.filter((c) => !c.used && !c.disabled);
      const msg = (c) => `Votre code Wi-Fi ${k.zone} : ${c} (${k.label}). Connectez-vous au Wi-Fi « ${k.ssid} » puis tapez ce code.`;
      sheet(`<h2>${esc(k.label)} · ${F(k.price)}</h2><div class="sub">Lot ${esc(k.lot)} · ${hand.length} en main · ${k.codes.length - hand.length} vendus ou suspendus</div>
        ${hand.length ? '<div class="stack"><button class="btn soft" data-all>Copier les ' + hand.length + ' codes en main</button></div>' : ''}
        <div class="list mt-8">${k.codes.map((c, i) => `<div class="item" data-k="${i}" ${c.used || c.disabled ? 'style="opacity:.6"' : ''}><div class="tx"><b class="code">${esc(c.code)}</b>
          <span>${c.disabled ? 'Suspendu' : c.used ? 'Vendu · 1re connexion ' + dt(c.used) : c.ready ? 'En main · pas encore utilisé' : 'En route vers le routeur'}</span></div></div>`).join('')}</div>`, (el) => {
        if ($('[data-all]', el)) $('[data-all]', el).onclick = () => copy(hand.map((c) => c.code).join('\n'));
        $('.list', el).onclick = (e2) => {
          const r = e2.target.closest('[data-k]'); if (!r) return; const c = k.codes[+r.dataset.k];
          if (c.used || c.disabled) return;
          sheet(`<h2 class="code fs-26">${esc(c.code)}</h2><div class="sub">${esc(k.label)} · ${F(k.price)} · à encaisser en espèces</div>
            <div class="stack"><div class="grid2"><button class="btn soft" data-c>Copier</button><button class="btn wa" data-w>WhatsApp</button></div></div>`, (el2) => {
            $('[data-c]', el2).onclick = () => copy(msg(c.code)); $('[data-w]', el2).onclick = () => waAsk(msg(c.code), '');
          });
        };
      });
    };
  };
  // d'où vient la vente (même liste pour le propriétaire et les vendeurs)
  const ORIG = { moi: 'Vendu par toi', gerant: 'Vendu par le gérant', revendeur: 'Vendu par un revendeur', papier: 'Ticket papier', direct: 'Vente directe (comptoir)',
    portail: 'Acheté par le client · portail Wi-Fi', monwifi: 'Acheté par le client · Mon Wi-Fi', site: 'Acheté par le client · site' };
  const origLine = (c) => c.origin === 'gerant' || c.origin === 'revendeur' ? (c.origin === 'gerant' ? 'Gérant ' : 'Revendeur ') + (c.seller || c.reseller || '')
    : (ORIG[c.origin] || '') + (c.via ? ' · QR de ' + c.via : '');
  let rOrig = '';
  VIEWS.rcodes = async (v) => {
    setTitle('Mes codes', S.me?.name);
    const d = await api('/codes?days=' + rDays);
    const grp = (o) => o === 'moi' ? 'moi' : ['gerant', 'revendeur'].includes(o) ? 'equipe' : ['portail', 'monwifi', 'site'].includes(o) ? 'client' : 'autre';
    const all = d.rows; d.rows = rOrig ? all.filter((c) => grp(c.origin) === rOrig) : all;
    const st = (c) => c.disabled ? '<span class="badge b-bad">Suspendu</span>' : c.expired || (c.expires_at && new Date(c.expires_at) < new Date()) ? '<span class="badge b-mu">Terminé</span>'
      : c.online ? '<span class="badge b-br"><i class="dot ok"></i>Connecté</span>' : c.first_used_at ? '<span class="badge b-ok">En cours</span>' : '<span class="badge b-ok">Pas utilisé</span>';
    v.innerHTML = `<div class="chips">${[[1, 'Aujourd\'hui'], [7, '7 jours'], [30, '30 jours']].map(([x, l]) => `<button class="chip ${rDays === x ? 'on' : ''}" data-d="${x}">${l}</button>`).join('')}</div>
      ${all.some((c) => c.other) ? `<div class="chips" id="ro">${[['', 'Tout'], ['moi', 'Par moi'], ['equipe', 'Mon équipe'], ['client', 'Clients eux-mêmes'], ['autre', 'Autres']].filter(([k]) => !k || all.some((c) => grp(c.origin) === k)).map(([k, l]) => `<button class="chip ${rOrig === k ? 'on' : ''}" data-o="${k}">${l} (${k ? all.filter((c) => grp(c.origin) === k).length : all.length})</button>`).join('')}</div>` : ''}
      <div class="list">${d.rows.length ? d.rows.map((c, i) => `<div class="item" data-i="${i}"><div class="tx"><b class="code">${esc(c.code)}</b><span>${esc(c.label)} · ${dt(c.sold_at)}${c.other ? '<br>' + esc(origLine(c)) : ''}${c.phone ? ' · ' + esc(c.phone) : ''}</span></div>
        <div class="rt">${st(c)}${sharedBadge(c)}<span class="note" style="display:block">+${F(c.commission)}</span></div></div>`).join('') : emptyBox('ticket', 'Aucun code vendu sur cette période.')}</div>`;
    $('.chips', v).onclick = (e) => { const b = e.target.closest('[data-d]'); if (b) { rDays = +b.dataset.d; VIEWS.rcodes(v); } };
    if ($('#ro', v)) $('#ro', v).onclick = (e) => { const b = e.target.closest('[data-o]'); if (b) { rOrig = b.dataset.o; VIEWS.rcodes(v); } };
    $('.list', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const c = d.rows[+it.dataset.i];
      const msg = `Votre code Wi-Fi ${S.me?.zone || ''} : ${c.code} (${c.label}). Connectez-vous au Wi-Fi puis tapez ce code.`;
      sheet(`<h2 class="code fs-26">${esc(c.code)}</h2><div class="sub">${esc(c.label)} · ${F(c.amount)} ${st(c)}</div>
        <div class="kv"><span>Vendu</span><b>${dt(c.sold_at)}</b><span>1re connexion</span><b>${dt(c.first_used_at)}</b><span>Fin</span><b>${c.expires_at ? dt(c.expires_at) : '—'}</b><span>Client</span><b>${esc(c.phone || '—')}</b><span>Origine</span><b>${esc(c.other ? origLine(c) : 'Vendu par toi')}</b>${sharedLine(c)}</div>
        <div class="stack">${!c.other && canApp(c) && !c.expired && !c.disabled && !c.first_used_at ? '<button class="btn" data-sh>Envoyer dans Mon Wi-Fi du client</button>' : ''}<div class="grid2"><button class="btn soft" data-c>Copier</button><button class="btn wa" data-w>WhatsApp</button></div>
          ${d.can_suspend && !c.other && !c.expired ? `<button class="btn ${c.disabled ? 'soft' : 'danger'}" data-s>${c.disabled ? 'Réactiver' : 'Suspendre'}</button>` : ''}</div>`, (el, close) => {
        $('[data-c]', el).onclick = () => { copyCode(msg, c.code); setTimeout(() => VIEWS.rcodes(v), 600); }; $('[data-w]', el).onclick = () => waCode(msg, c.shared_phone || c.phone, c.code);
        if ($('[data-sh]', el)) $('[data-sh]', el).onclick = async () => { close(); if (await shareToApp(c, (n) => api('/codes/share', { body: { code: c.code, phone: n } }))) VIEWS.rcodes(v); };
        if ($('[data-s]', el)) $('[data-s]', el).onclick = async () => { try { await api('/codes/disable', { body: { code: c.code, disabled: !c.disabled } }); close(); toast('Enregistré ✓'); VIEWS.rcodes(v); } catch (x) { oops(x); } };
      });
    };
  };
  VIEWS.rstats = async (v) => {
    setTitle('Mes statistiques', S.me?.name);
    const d = await api('/stats');
    const mx = Math.max(1, ...d.byDay.map((x) => x.gross));
    const k = (t, x, n) => `<div class="kpi tap" ${S.me?.perms?.codes ? `data-go="rcodes" data-days="${n}"` : ''}><small>${t}</small><b>${F(x.gross)}</b><span>${N(x.n)} vente(s) · <b style="display:inline;font-size:12px;color:var(--ok)">+${F(x.earned)}</b></span></div>`;
    v.innerHTML = `<div class="kpis">${k('Aujourd\'hui', d.today, 1)}${k('7 jours', d.week, 7)}${k('30 jours', d.month, 30)}</div>
      <div class="card"><h3>14 derniers jours</h3><div class="bars">${d.byDay.map((x) => `<div title="${x.day} : ${F(x.gross)}" style="height:${Math.round(x.gross / mx * 100)}%"></div>`).join('')}</div></div>
      ${(d.byOrigin || []).length > 1 || (d.byOrigin || []).some((o) => o.origin !== 'moi') ? `<div class="sec-title">D'où viennent les ventes (30 jours)</div><div class="list">${d.byOrigin.map((o) => `<div class="item" data-info="1"><div class="tx"><b>${esc(ORIG[o.origin] || o.origin)}</b><span>${N(o.n)} vente(s) · ${F(o.gross)}</span></div><div class="rt"><b style="color:var(--ok)">+${F(o.earned)}</b></div></div>`).join('')}</div>` : ''}
      <div class="sec-title">Par forfait (30 jours)</div><div class="list">${d.byPricing.map((p) => `<div class="item" ${S.me?.perms?.codes ? 'data-go="rcodes" data-days="30"' : 'data-info="1"'}><div class="tx"><b>${esc(p.label)}</b><span>${N(p.n)} vente(s)</span></div><div class="rt"><b>${F(p.gross)}</b><span class="note">+${F(p.earned)}</span></div></div>`).join('') || emptyBox('chart', 'Pas encore de ventes.')}</div>`;
  };
  VIEWS.raccounts = async (v) => {
    const me = S.me || await loadMe(), p = me.perms || {};
    setTitle('Comptes clients', me.name);
    v.innerHTML = `${p.recharge ? `<div class="card"><h3>${I('users')} Recharger un compte</h3>
        <label class="f">Identifiant du compte client</label><input class="in" id="ra" autocapitalize="none" placeholder="Ex : 0707840431">
        <label class="f">Forfait</label><select class="in" id="ro">${me.offers.map((o) => `<option value="${o.id}">${esc(o.label)} — ${F(o.price)} (tu paies ${F(o.cost)})</option>`).join('')}</select>
        <button class="btn mt-14" id="rg">Recharger</button></div>` : ''}
      ${p.create_accounts ? `<div class="card"><h3>${I('plus')} Nouveau compte client</h3>
        <label class="f">Nom du client</label><input class="in" id="na">
        <label class="f">Téléphone (devient l'identifiant)</label><input class="in" id="np" type="tel" inputmode="tel">
        <button class="btn soft mt-14" id="ng">Créer le compte</button></div>` : ''}`;
    if ($('#rg', v)) $('#rg', v).onclick = async () => {
      const o = me.offers.find((x) => String(x.id) === $('#ro', v).value);
      if (!$('#ra', v).value.trim()) return toast('Entre l\'identifiant du compte', true);
      if (!await confirmSheet('Recharger le compte ?', `${$('#ra', v).value.trim()} · ${o.label} — ${F(o.cost)} débités de ton solde.`, 'Recharger')) return;
      try { const r = await api('/recharge', { body: { login: $('#ra', v).value, pricingId: o.id } }); $('#ra', v).value = ''; saleResult(r, '', me); loadMe(); } catch (x) { oops(x); }
    };
    if ($('#ng', v)) $('#ng', v).onclick = async () => {
      try { const r = await api('/accounts', { body: { name: $('#na', v).value, phone: $('#np', v).value } });
        sheet(`<h2>Compte créé</h2><div class="sub">À donner au client</div><div class="bigcode code fs-24">${esc(r.login)}</div>
          <div class="tc">Mot de passe : <b class="code fs-20">${esc(r.password)}</b></div>`);
        if ($('#ra', v)) $('#ra', v).value = r.login; $('#na', v).value = ''; $('#np', v).value = '';
      } catch (x) { oops(x); }
    };
  };
  // ---------- Messages des clients (« Écrire au gérant ») : le gérant, et les revendeurs à qui il les a confiés
  const plain = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  let msgFilter = 'all', msgQ = '', msgTimer = 0, msgTab = 'clients';
  VIEWS.msgs = async (v) => {
    const adm = S.role === 'admin', q = adm ? '?' + zq() : '';
    if (!adm && !S.me) await loadMe();
    const canClients = adm || !!S.me?.perms?.messages;
    if (!canClients && msgTab === 'clients') msgTab = 'team';
    if (!adm && msgTab === 'news') msgTab = 'team';
    const tabs = `<div class="chips">${canClients ? `<button class="chip ${msgTab === 'clients' ? 'on' : ''}" data-mt="clients">Clients</button>` : ''}
      <button class="chip ${msgTab === 'team' ? 'on' : ''}" data-mt="team">Équipe<span class="n" id="tmn"></span></button>
      ${adm ? `<button class="chip ${msgTab === 'news' ? 'on' : ''}" data-mt="news">Annonces clients</button>` : ''}</div>`;
    const bindTabs = () => $$('[data-mt]', v).forEach((b) => { b.onclick = () => { msgTab = b.dataset.mt; msgTimer++; VIEWS.msgs(v).catch(oops); }; });
    if (msgTab === 'team') return teamView(v, tabs, bindTabs);
    if (msgTab === 'news') return newsView(v, tabs, bindTabs);
    setTitle('Messages', adm ? zoneObj().name : S.me?.zone);
    let d = await api('/support' + q);
    v.innerHTML = `${S.sub ? back() : ''}${tabs}<p class="note">Tous les clients de Mon Wi-Fi, et ceux qui t'ont écrit depuis le portail. <b>Actif</b> : il a un code valable ou du temps sur son compte. Touche un client pour lui écrire.</p>
      <input class="in mb-10" id="mq" type="search" placeholder="Chercher un nom${adm || S.me?.perms?.phones ? ' ou un numéro' : ''}" value="${esc(msgQ)}">
      <div class="chips" id="mchips"></div><div class="list" id="mlist"></div>`;
    if (S.sub) bindBack(v);
    bindTabs();
    const KIND = { all: () => true, on: (t) => t.active, off: (t) => !t.active };
    const draw = () => {
      const chips = $('#mchips', v), box = $('#mlist', v); if (!chips || !box) return;
      chips.innerHTML = [['all', 'Tous'], ['on', 'Actifs'], ['off', 'Non actifs']].map(([k, l]) => `<button class="chip ${msgFilter === k ? 'on' : ''}" data-f="${k}">${l}<span class="n">${d.list.filter(KIND[k]).length}</span></button>`).join('');
      $$('[data-f]', chips).forEach((b) => { b.onclick = () => { msgFilter = b.dataset.f; draw(); }; });
      const q0 = plain(msgQ), dg = msgQ.replace(/\D/g, '');
      const list = d.list.filter(KIND[msgFilter]).filter((t) => !q0 || plain(t.name).includes(q0) || (dg.length > 2 && String(t.phone || '').includes(dg)));
      box.innerHTML = list.map((t) => `<div class="item" data-t="${t.id || ''}" data-c="${t.client_id || ''}"><div class="av">${esc((t.name || '?')[0].toUpperCase())}</div>
        <div class="tx"><b>${esc(t.name)} ${t.unread ? `<span class="badge b-bad">${t.unread} nouveau${t.unread > 1 ? 'x' : ''}</span>` : ''}</b>
        <span>${t.last_body ? (t.last_admin ? esc(t.last_author || 'Gérant') + ' : ' : '') + esc(t.last_body.slice(0, 70)) : 'Aucun message'}</span></div>
        <div class="rt"><span class="note" style="display:block;font-weight:700;color:var(${t.active ? '--ok' : '--muted'})">${t.online ? '● En ligne' : t.active ? 'Actif' : 'Non actif'}</span>${t.last_body ? `<span class="note" style="display:block">${t.closed ? 'terminée · ' : ''}${ago(t.last_at)}</span>` : ''}</div></div>`).join('') || emptyBox('chat', msgQ ? 'Aucun client trouvé.' : msgFilter === 'on' ? 'Aucun client actif.' : msgFilter === 'off' ? 'Aucun client non actif.' : 'Aucun client pour le moment.');
      $$('[data-t]', box).forEach((b) => { b.onclick = async () => {
        if (b.dataset.t) return openMsg(b.dataset.t);
        try { const r = await api('/support/open', { body: { zone: S.zone, client: b.dataset.c } }); openMsg(r.id); } catch (e) { oops(e); }
      }; });
    };
    draw();
    $('#mq', v).oninput = (e) => { msgQ = e.target.value.trim(); draw(); };
    // temps réel : le serveur répond dès qu'un message arrive dans la zone, la liste se redessine aussitôt
    const here = S.sub || S.view, token = ++msgTimer;
    (async () => {
      while (token === msgTimer && (S.sub || S.view) === here && S.token) {
        if (document.visibilityState !== 'visible' || $('#sheet-layer').innerHTML) { await new Promise((r) => setTimeout(r, 1500)); continue; }
        try { const n = await api('/support' + (q ? q + '&' : '?') + 'st=' + encodeURIComponent(d.st || '')); if (token !== msgTimer || msgTab !== 'clients') return; if (n.st !== d.st) { d = n; draw(); } }
        catch (e) { await new Promise((r) => setTimeout(r, 4000)); }
      }
    })();
  };
  VIEWS.rmsg = VIEWS.msgs;
  // ---- Équipe : gérant ↔ revendeurs, grossiste ↔ détaillants (chacun ne voit que ses conversations)
  async function teamView(v, tabs, bindTabs) {
    const adm = S.role === 'admin', q = adm ? '?' + zq() : '';
    const boss = adm || !!S.me?.perms?.subs;
    setTitle('Messages', adm ? zoneObj().name : S.me?.zone);
    const d = await api('/team' + q);
    v.innerHTML = `${S.sub ? back() : ''}${tabs}
      <p class="note">${adm ? 'Une conversation avec chaque revendeur et détaillant. Les crédits envoyés y apparaissent automatiquement.' : 'Ta conversation avec ' + (S.me?.parent ? 'ton grossiste et ' : '') + 'le gérant' + (S.me?.perms?.subs ? ', et une avec chacun de tes détaillants.' : '.')}</p>
      ${boss ? `<button class="btn ghost mb-10" id="tann">${I('chat')} Annonce à ${adm ? 'tous les revendeurs' : 'tous mes détaillants'}</button>` : ''}
      <div class="list">${d.list.map((t) => `<div class="item" data-tt="${t.id}"><div class="av">${esc((t.name || '?')[0].toUpperCase())}</div>
        <div class="tx"><b>${esc(t.name)} ${t.unread ? `<span class="badge b-bad">${t.unread} nouveau${t.unread > 1 ? 'x' : ''}</span>` : ''}</b>
        <span>${t.last_body ? (t.last_mine ? 'Toi : ' : '') + esc(t.last_body.slice(0, 70)) : esc(t.role)}</span></div>
        <div class="rt"><span class="note">${t.last_at ? ago(t.last_at) : ''}</span></div></div>`).join('') || emptyBox('users', adm ? 'Aucun revendeur : crée-en dans Plus › Revendeurs.' : 'Aucune conversation.')}</div>`;
    if (d.unread) $('#tmn', v).textContent = d.unread;
    if (S.sub) bindBack(v);
    bindTabs();
    $$('[data-tt]', v).forEach((b) => { b.onclick = () => openMsg(b.dataset.tt, '/team'); });
    if ($('#tann', v)) $('#tann', v).onclick = () => sheet(`<h2>Annonce à ${adm ? 'tous les revendeurs' : 'tous mes détaillants'}</h2>
      <div class="sub">Le message arrive dans la conversation de chacun, marqué « Annonce ».</div>
      <textarea class="in" id="anb" rows="4" maxlength="1000" placeholder="Ex : nouveau forfait 3 jours à 500 F dès demain"></textarea>
      <div class="stack"><button class="btn" id="ang">Envoyer à tous</button></div>`, (el, close) => {
      $('#ang', el).onclick = async () => {
        const body = $('#anb', el).value.trim(); if (!body) return;
        $('#ang', el).disabled = true;
        try { const r = await api('/team-announce', { body: { zone: S.zone, body } }); close(); toast(`Annonce envoyée à ${r.sent} personne${r.sent > 1 ? 's' : ''}`); VIEWS.msgs(v).catch(oops); }
        catch (e) { oops(e); $('#ang', el).disabled = false; }
      };
    });
    // temps réel : la liste se met à jour dès qu'un message arrive
    const token = ++msgTimer, here = S.sub || S.view;
    (async () => {
      let st = d.st || '';
      while (token === msgTimer && (S.sub || S.view) === here && msgTab === 'team' && S.token) {
        if (document.visibilityState !== 'visible' || $('#sheet-layer').innerHTML) { await new Promise((r) => setTimeout(r, 1500)); continue; }
        try { const n = await api('/team' + (q ? q + '&' : '?') + 'st=' + encodeURIComponent(st)); if (token !== msgTimer || msgTab !== 'team') return; if (n.st !== st) { VIEWS.msgs(v).catch(() => {}); return; } }
        catch (e) { await new Promise((r) => setTimeout(r, 4000)); }
      }
    })();
  }
  // ---- Annonces aux clients : affichées en haut de Mon Wi-Fi jusqu'à leur fin
  async function newsView(v, tabs, bindTabs) {
    setTitle('Messages', zoneObj().name);
    const list = await api('/news?' + zq());
    v.innerHTML = `${S.sub ? back() : ''}${tabs}
      <div class="card"><h3>Nouvelle annonce</h3>
        <textarea class="in" id="nwb" rows="3" maxlength="500" placeholder="Ex : coupure de courant prévue samedi de 8 h à 12 h"></textarea>
        <label class="f" for="nwd">Affichée pendant</label><select class="in" id="nwd"><option value="1">1 jour</option><option value="3" selected>3 jours</option><option value="7">7 jours</option><option value="30">30 jours</option></select>
        <button class="btn mt-12" id="nwg">Publier dans Mon Wi-Fi</button>
        <p class="note" style="margin:8px 0 0">Tous les clients de la zone la voient en haut de leur application.</p></div>
      <div class="sec-title">Annonces</div>
      <div class="list">${list.map((n) => `<div class="item"><div class="tx"><b class="wsn">${esc(n.body)}</b>
        <span>${dt(n.created_at)} · ${n.live ? "jusqu'au " + dt(n.ends_at) : 'terminée'}</span></div>
        ${n.live ? `<button class="btn danger sm" data-nx="${n.id}">Arrêter</button>` : '<span class="badge b-mu">terminée</span>'}</div>`).join('') || emptyBox('chat', 'Aucune annonce.')}</div>`;
    if (S.sub) bindBack(v);
    bindTabs();
    $('#nwg', v).onclick = async () => {
      const body = $('#nwb', v).value.trim(); if (!body) return;
      $('#nwg', v).disabled = true;
      try { await api('/news', { body: { zone: S.zone, body, days: +$('#nwd', v).value } }); toast('Annonce publiée'); newsView(v, tabs, bindTabs).catch(oops); }
      catch (e) { oops(e); $('#nwg', v).disabled = false; }
    };
    $$('[data-nx]', v).forEach((b) => { b.onclick = async () => {
      if (!await confirmSheet("Arrêter l'annonce ?", 'Elle disparaît de Mon Wi-Fi.', 'Arrêter', true)) return;
      try { await api(`/news/${b.dataset.nx}?${zq()}`, { method: 'DELETE' }); newsView(v, tabs, bindTabs).catch(oops); } catch (e) { oops(e); } }; });
  }
  // ---------- Bande passante en direct : tous les appareils (avec code, accès libres, sans code, équipements)
  let bwF = 'all', bwTok = 0;
  const rate = (b) => { b = Number(b) || 0; return b >= 1e6 ? (b / 1e6).toFixed(b >= 1e7 ? 0 : 1).replace('.', ',') + ' Mb/s' : b >= 1e3 ? Math.round(b / 1e3) + ' kb/s' : (b ? b + ' b/s' : '0'); };
  VIEWS.livebw = async (v) => {
    setTitle('Bande passante en direct', zoneObj().name);
    const tok = ++bwTok, here = S.sub || S.view;
    const KIND = { code: ['ticket', 'Avec code'], free: ['unlock', 'Accès libre'], none: ['clock', 'Sans code'] };
    const ico = (x) => I(({ phone: 'mobile', tablet: 'tablet', pc: 'laptop', tv: 'tv' })[x.dt] || KIND[x.kind][0]);
    v.innerHTML = `${back()}<div id="bwTop"></div>
      <div class="chips">${[['all', 'Tous'], ['code', 'Avec code'], ['free', 'Accès libres'], ['none', 'Sans code']].map(([k, l]) => `<button class="chip ${bwF === k ? 'on' : ''}" data-bf="${k}">${l}<span class="n" data-bn="${k}"></span></button>`).join('')}</div>
      <div class="list" id="bwList">${loading()}</div>
      <p class="note mt-10">« Sans code » : appareils bloqués sur le portail, sans internet. Leur petit débit vient de leurs applications qui réessaient : ce n'est pas une fuite. Mis à jour toutes les 10 s pendant que cet écran est ouvert. Le volume « aujourd’hui » compte aussi les appareils sans code et les accès libres.</p>`;
    bindBack(v);
    $$('[data-bf]', v).forEach((b) => { b.onclick = () => { bwF = b.dataset.bf; $$('[data-bf]', v).forEach((x) => x.classList.toggle('on', x === b)); draw(); }; });
    let d = null;
    function draw() {
      if (!d) return;
      const tot = d.total || d.sum, max = Math.max(1, tot.down, d.sum.down);
      $('#bwTop', v).innerHTML = `<div class="kpi hero mb-12"><div style="display:flex;justify-content:space-around;text-align:center;gap:10px">
        <div><div class="fine">↓ Réception</div><b class="fs-26">${rate(tot.down)}</b></div>
        <div><div class="fine">↑ Envoi</div><b class="fs-26">${rate(tot.up)}</b></div>
        <div><div class="fine">Appareils</div><b class="fs-26">${d.list.length}</b></div></div>
        <div style="text-align:center;font-size:12px;opacity:.75;margin-top:6px">${d.age == null ? 'En attente du premier relevé du routeur (jusqu’à 1 min)…' : d.age > 40 ? 'Dernier relevé il y a ' + d.age + ' s' : '● en direct · relevé il y a ' + d.age + ' s'}</div></div>`;
      ['all', 'code', 'free', 'none'].forEach((k) => { const n = $(`[data-bn="${k}"]`, v); if (n) n.textContent = k === 'all' ? d.list.length : d.list.filter((x) => x.kind === k).length; });
      const l = d.list.filter((x) => bwF === 'all' || x.kind === bwF);
      $('#bwList', v).innerHTML = l.map((x) => {
        const pct = Math.round(x.down * 100 / max), nm = x.who || x.name || x.brand || (x.code ? 'Code ' + x.code : 'Appareil ' + x.mac.slice(-5));
        const sub = [x.code ? `<span class="code">${esc(x.code)}</span>${x.plan ? ' · ' + esc(x.plan) : ''}` : KIND[x.kind][1], x.ip, x.phone ? '+' + esc(x.phone) : '',
          (x.today_dl + x.today_ul) > 0 ? 'aujourd’hui ' + vol(x.today_dl + x.today_ul) : ''].filter(Boolean).join(' · ');
        return `<div class="item" style="cursor:default;display:block"><div style="display:flex;gap:10px;align-items:center"><div class="av">${ico(x)}</div>
          <div class="tx f1 mw0"><b>${esc(nm)}</b><span>${sub}</span></div>
          <div class="rt" style="text-align:right;white-space:nowrap"><b>↓ ${rate(x.down)}</b><span class="note">↑ ${rate(x.up)}</span></div></div>
          <div style="height:6px;border-radius:3px;background:var(--line);margin-top:8px;overflow:hidden"><div style="height:100%;width:${Math.min(100, pct)}%;background:linear-gradient(90deg,var(--brand2),var(--accent));transition:width .6s"></div></div>
          ${x.down > 0 ? `<div class="note" style="font-size:12px;margin-top:2px">${pct} % du débit reçu</div>` : ''}</div>`;
      }).join('') || emptyBox('wifi', d.age == null ? 'Le routeur n’a pas encore envoyé de relevé.' : 'Aucun appareil dans cette catégorie.');
    }
    (async () => { while (tok === bwTok && (S.sub || S.view) === here && S.token && document.body.contains(v)) {
      if (document.visibilityState === 'visible') {
        try { d = await api('/bw-live?' + zq()); draw(); } catch (e) { if (!d) $('#bwList', v).innerHTML = `<p class="note">${esc(e.message)}</p>`; }
      }
      await new Promise((r) => setTimeout(r, 4000));
    } })();
  };
  // ---------- Clients Mon Wi-Fi : chaque client a un compte (numéro, nom, prénoms) ; ses codes lui sont rattachés
  let cliQ = '';
  const vol = (b) => { b = Number(b) || 0; return b >= 1073741824 ? (b / 1073741824).toFixed(1).replace('.', ',') + ' Go' : b >= 1048576 ? Math.round(b / 1048576) + ' Mo' : Math.round(b / 1024) + ' Ko'; };
  // Tous les appareils du réseau des clients : avec internet (code, essai, accès libre) / sans internet (sur le portail)
  let ndTab = 'on';
  // ---------- fiche d'une antenne : nom, emplacement, photo (Localiser, Diagnostic de ligne)
  const eqSt = (e) => (e.up === true ? '<i class="dot ok"></i>en ligne' : e.up === false ? '<i class="dot bad"></i>hors ligne' : 'pas encore vérifié');
  const eqPhoto = async (e) => {   // la photo n'est pas publique : chargée avec la clé de session
    if (!e?.photo_v) return '';
    try { const r = await fetch(`/api/admin/equipments/${e.id}/photo?zone=${encodeURIComponent(S.zone)}&v=${e.photo_v}`, { headers: { Authorization: 'Bearer ' + S.token } });
      return r.ok ? URL.createObjectURL(await r.blob()) : ''; } catch (x) { return ''; }
  };
  // ---------- canal radio : 1, 6 ou 11 en 2,4 GHz (les seuls qui ne se chevauchent pas), différent des antennes voisines
  const CH24 = [1, 6, 11];
  const CH5L = [36, 40, 44, 48, 149, 153, 157, 161, 165, 52, 56, 60, 64];
  const lineNo = (n) => { const k = /ligne\s*(\d+)\D+?(\d+)/i.exec(n || ''); return k ? [k[1], +k[2]] : null; };
  function chSuggest(name, selfId, all) {
    const others = (all || []).filter((x) => x.id !== selfId && x.channel), me = lineNo(name), near = [];
    if (me) for (const x of others) { const k = lineNo(x.name); if (k && k[0] === me[0] && k[1] !== me[1] && Math.abs(k[1] - me[1]) <= 2) near.push({ x, d: Math.abs(k[1] - me[1]) }); }
    if (near.length) {
      const taken = (c, d) => near.some((o) => o.d <= d && o.x.channel === c);
      near.sort((a, b) => a.d - b.d);
      return { c: CH24.find((c) => !taken(c, 2)) || CH24.find((c) => !taken(c, 1)) || null, why: near.map((o) => o.x.name + ' : canal ' + o.x.channel).join(' · ') };
    }
    const use = CH24.map((c) => [c, others.filter((x) => x.channel === c).length]).sort((a, b) => a[1] - b[1]);
    return { c: use[0][0], why: others.length ? 'le moins utilisé de la zone ; nomme l\'antenne « Ligne N, routeur N » pour comparer avec ses voisines' : '' };
  }
  const chFields = (p, e = {}) => `<label class="f mt-8" for="${p}c">Canal 2,4 GHz</label>
      <select class="in" id="${p}c"><option value="">Pas encore noté</option>${CH24.map((c) => `<option value="${c}"${e.channel === c ? ' selected' : ''}>Canal ${c}</option>`).join('')}
        <optgroup label="Déconseillés (se chevauchent)">${[2, 3, 4, 5, 7, 8, 9, 10, 12, 13].map((c) => `<option value="${c}"${e.channel === c ? ' selected' : ''}>Canal ${c} (à changer)</option>`).join('')}</optgroup></select>
      <div id="${p}cs" class="note" style="margin-top:4px"></div>
      <label class="f mt-8" for="${p}c5">Canal 5 GHz (si l'antenne en a)</label>
      <select class="in" id="${p}c5"><option value="">Pas de 5 GHz / pas noté</option>${CH5L.map((c) => `<option value="${c}"${e.channel5 === c ? ' selected' : ''}>Canal ${c}${c >= 52 && c <= 64 ? ' (radar : déconseillé)' : ''}</option>`).join('')}</select>`;
  function chBind(el, p, selfId, getName, getAll) {
    const box = $('#' + p + 'cs', el), sel = $('#' + p + 'c', el);
    const draw = () => {
      const s = chSuggest(getName(), selfId, getAll()), cur = Number(sel.value) || 0;
      const clash = cur && (getAll() || []).filter((x) => x.id !== selfId && x.channel === cur && (() => { const a = lineNo(getName()), b = lineNo(x.name); return a && b && a[0] === b[0] && Math.abs(a[1] - b[1]) === 1; })());
      box.innerHTML = (s.c ? `Conseillé : <b>canal ${s.c}</b>${s.why ? ' (' + esc(s.why) + ')' : ''}${cur !== s.c ? ` · <a href="#" data-chs="${s.c}">choisir ${s.c}</a>` : ' ✓'}` : '')
        + (clash && clash.length ? `<br><span style="color:var(--warn)">⚠ Même canal que ${esc(clash.map((x) => x.name).join(', '))}, juste à côté : elles vont se gêner.</span>` : '');
    };
    box.onclick = (ev) => { const a = ev.target.closest('[data-chs]'); if (!a) return; ev.preventDefault(); sel.value = a.dataset.chs; draw(); };
    sel.onchange = draw; draw();
    return draw;
  }
  const chVal = (el, p) => ({ channel: $('#' + p + 'c', el).value, channel5: $('#' + p + 'c5', el).value });
  // photo en grand, plein écran (touche pour fermer)
  function photoFull(src) {
    const o = document.createElement('div');
    o.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.92);display:flex;align-items:center;justify-content:center;padding:12px';
    o.innerHTML = `<img src="${src}" alt="" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:8px"><div style="position:absolute;top:14px;right:18px;color:#fff;font-size:15px">Fermer ✕</div>`;
    o.onclick = () => o.remove(); document.body.appendChild(o);
  }
  // fiche complète d'une antenne : toutes ses informations, sa photo, modification et suppression
  function eqEdit(e, img, after, all) {
    const fixed = String(e.ip || '').startsWith('adresse');
    const info = [
      ['État', eqSt(e)],
      ['Adresse IP', esc(fixed ? 'pas encore vue par le routeur' : e.ip)],
      ['Adresse MAC', esc(e.mac || '—')],
      ['Modèle', esc(e.model || '—')],
      ['Canal 2,4 GHz', e.channel ? 'canal ' + e.channel + (CH24.includes(e.channel) ? '' : ' <span style="color:var(--warn)">(à changer : 1, 6 ou 11)</span>') : '<span class="note">pas noté</span>'],
      ['Canal 5 GHz', e.channel5 ? 'canal ' + e.channel5 : '<span class="note">—</span>'],
      ['Emplacement', e.location ? '📍 ' + esc(e.location) : '<span style="color:var(--warn)">pas encore noté</span>'],
      e.located_at && ['Noté le', dt(e.located_at)],
      e.branch && ['Branche', esc(e.branch)],
      e.last_ok_at && ['Dernière réponse', dt(e.last_ok_at)],
      e.down_since && ['En panne depuis', dt(e.down_since)],
      ['Ajoutée', e.auto ? 'trouvée toute seule sur le réseau' : 'à la main'],
    ].filter(Boolean);
    sheet(`<h2>${esc(e.name)}</h2><div class="sub">${eqSt(e)}</div>
      <div id="apph" style="margin:6px 0 10px">${img ? `<img src="${img}" alt="Photo de l'antenne" style="width:100%;max-height:320px;object-fit:cover;border-radius:12px;cursor:zoom-in">`
        : e.photo_v ? '<div class="note tc" style="padding:40px 0;border:1px dashed var(--line);border-radius:12px">Chargement de la photo…</div>'
        : '<div class="note tc" style="padding:28px 0;border:1px dashed var(--line);border-radius:12px">📷 Pas encore de photo</div>'}</div>
      <div class="kv">${info.map(([k, x]) => `<span>${k}</span><b>${x}</b>`).join('')}</div>
      <div class="sec-title mt-12">Modifier</div>
      <label class="f" for="apn">Nom</label><input class="in" id="apn" maxlength="40" value="${esc(e.name)}">
      <label class="f mt-8" for="apw">Où se trouve-t-elle ?</label><input class="in" id="apw" maxlength="120" value="${esc(e.location || '')}" placeholder="Ex : poteau devant la mosquée, côté marché">
      ${chFields('ap', e)}
      <label class="f mt-8" for="apo">Modèle</label><input class="in" id="apo" maxlength="40" value="${esc(e.model || '')}" placeholder="Ex : TP-Link WL300">
      <label class="f mt-8" for="apmac">Adresse MAC</label><input class="in" id="apmac" value="${esc(e.mac || '')}" placeholder="Ex : 7C:B5:9B:00:41:19" autocapitalize="characters" spellcheck="false" autocomplete="off">
      <label class="btn soft mt-10" style="display:flex;justify-content:center">📷 ${e.photo_v ? 'Changer la photo' : 'Prendre une photo'}<input type="file" id="app" accept="image/*" capture="environment" hidden></label>
      <div id="apm" class="note tc"></div>
      <div class="stack mt-10"><button class="btn" id="aps">Enregistrer les modifications</button>
        <button class="btn ghost" id="apdel" style="color:var(--bad);border-color:var(--bad)">🗑 Supprimer cette antenne</button>
        <button class="btn ghost" id="apx">Fermer</button></div>`, (el, close) => {
      let sent = false, eqs = all || null, delArmed = 0;
      const drawCh = chBind(el, 'ap', e.id, () => $('#apn', el).value, () => eqs);
      if (!eqs) api('/equipments?' + zq()).then((d) => { eqs = d.list || []; drawCh(); }).catch(() => {});
      $('#apn', el).addEventListener('input', drawCh);
      const ph = $('#apph', el);
      const showPh = (src) => { ph.innerHTML = `<img src="${src}" alt="Photo de l'antenne" style="width:100%;max-height:320px;object-fit:cover;border-radius:12px;cursor:zoom-in"><div class="note tc" style="margin-top:2px">Touche la photo pour l'agrandir</div>`; };
      if (img) showPh(img);
      else if (e.photo_v) eqPhoto(e).then((src) => { if (src) showPh(src); else ph.innerHTML = '<div class="note tc">Photo introuvable : reprends-la.</div>'; });
      ph.onclick = () => { const i = ph.querySelector('img'); if (i) photoFull(i.src); };
      $('#apx', el).onclick = () => { close(); if (sent) after(); };
      $('#app', el).onchange = async (x) => {
        const f = x.target.files[0]; x.target.value = ''; if (!f) return;
        const m = $('#apm', el); m.style.color = ''; m.textContent = 'Préparation de la photo…';
        try {
          const photo = await shrinkImg(f, 900, 0.7);
          m.textContent = 'Envoi de la photo…';
          await api(`/equipments/${e.id}/photo`, { method: 'PUT', body: { zone: S.zone, photo } });
          sent = true; m.style.color = 'var(--ok)'; m.textContent = 'Photo enregistrée ✓'; showPh(photo);
          ph.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (y) { m.style.color = 'var(--bad)'; m.textContent = y.message === 'IMG' ? 'Photo illisible : reprends-la avec l\'appareil photo (format JPEG).' : 'Photo non enregistrée : ' + (y.message || 'erreur réseau') + '. Réessaie.'; }
      };
      $('#aps', el).onclick = async () => {
        const m = $('#apm', el), mh = hex($('#apmac', el).value);
        if (mh && mh.length !== 12) { m.style.color = 'var(--bad)'; m.textContent = 'Adresse MAC incomplète : il faut les 12 caractères (ou laisse-la vide).'; return; }
        const body = { zone: S.zone, name: $('#apn', el).value, location: $('#apw', el).value, model: $('#apo', el).value, ...chVal(el, 'ap') };
        const mac = mh ? macFmt(mh) : '';
        if (mac !== (e.mac || '')) body.mac = mac;
        try {
          await api('/equipments/' + e.id, { method: 'PATCH', body });
          close(); toast(sent ? 'Antenne et photo enregistrées ✓' : 'Modifications enregistrées ✓'); after();
        } catch (y) { m.style.color = 'var(--bad)'; m.textContent = y.message || 'Erreur'; }
      };
      // suppression en 2 touches (la 1re demande confirmation pendant 5 s)
      $('#apdel', el).onclick = async () => {
        const btn = $('#apdel', el);
        if (Date.now() - delArmed > 5000) {
          delArmed = Date.now(); btn.textContent = 'Touche encore pour supprimer « ' + e.name + ' »';
          setTimeout(() => { if (btn.isConnected && Date.now() - delArmed >= 5000) btn.textContent = '🗑 Supprimer cette antenne'; }, 5100);
          return;
        }
        try {
          await api(`/equipments/${e.id}?` + zq(), { method: 'DELETE' });
          close(); toast('Antenne « ' + e.name + ' » supprimée'); after();
        } catch (y) { oops(y); }
      };
    });
  }
  // ---------- diagnostic de ligne à distance : le routeur mesure lui-même câbles, ports et liens
  let ldTimer = 0;
  const LD_COL = { ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--bad)', off: 'var(--muted)', info: 'inherit' };
  const LD_TXT = { ok: 'Bon', warn: 'À surveiller', bad: 'Problème', off: 'Vide' };
  const ldMs = (x) => (x == null ? '—' : String(x).replace('.', ',') + ' ms');
  // Santé du réseau : ce qui faiblit, avant la panne, avec la mesure à prendre
  const HL = { ok: 'Bonne', warn: 'À surveiller', bad: 'Action nécessaire' };
  let hTimer = 0;
  VIEWS.compta = async (v) => {
    const adm = S.role === 'admin';
    setTitle(adm ? 'Comptabilité' : 'Ma comptabilité', adm ? zoneObj().name : S.me?.name);
    v.innerHTML = back(); bindBack(v);
    if (!adm) return window.Compta.mountMe(v, { get: (p) => api(p) });
    await window.Compta.mount(v, { get: (p) => api(p + (p.includes('?') ? '&' : '?') + zq()), post: (p, b) => api(p, { body: { ...b, zone: S.zone } }) });
  };
  VIEWS.health = async (v) => {
    clearTimeout(hTimer);
    setTitle('Santé du réseau', zoneObj().name);
    const h = await api('/health?' + zq()), todo = h.checks.filter((c) => c.level === 'bad' || c.level === 'warn'), rest = h.checks.filter((c) => !todo.includes(c));
    const B = { ok: ['b-ok', 'bon'], warn: ['b-warn', 'à surveiller'], bad: ['b-bad', 'à régler'], info: ['b-mu', 'à savoir'] };
    const row = (c) => `<div class="item" ${c.go ? `data-go="more" data-sub="${c.go}"` : 'style="cursor:default"'}><div class="tx wsn"><b class="wsn">${esc(c.title)} <span class="badge ${B[c.level][0]}">${B[c.level][1]}</span></b>
      <span style="white-space:normal">${esc(c.text)}</span>${c.action ? `<span style="white-space:normal;color:var(--ink);margin-top:4px">👉 ${esc(c.action)}</span>` : ''}</div>${c.go ? `<span class="chev">${I('chev')}</span>` : ''}</div>`;
    const inc = h.days.reduce((s, d) => s + d.cuts + d.aps + d.reboots, 0);
    v.innerHTML = `${back()}<div class="card mb-12" style="border-left:4px solid ${LD_COL[h.level]}"><b class="fs-26">${HL[h.level]}</b>
        <div class="note">${todo.length ? `${N(todo.length)} point(s) à traiter avant que les clients se plaignent.` : 'Aucun signe de panne à venir.'}${h.measured_at ? ' Lignes mesurées ' + dt(h.measured_at) + '.' : ''}</div></div>
      <button class="btn mb-12" id="hGo" ${h.measuring ? 'disabled' : ''}>${h.measuring ? 'Mesure en cours sur le routeur…' : 'Vérifier maintenant'}</button>
      ${todo.length ? `<div class="sec-title">À faire</div><div class="list">${todo.map(row).join('')}</div>` : ''}
      <div class="sec-title mt-14">Tout ce qui est surveillé</div>${[...new Set(rest.map((c) => c.area))].map((a) => `<div class="fine mt-10">${esc(a)}</div><div class="list">${rest.filter((c) => c.area === a).map(row).join('')}</div>`).join('')}
      <div class="sec-title mt-14">Incidents des 7 derniers jours</div>
      <div class="list">${inc ? h.days.slice().reverse().filter((d) => d.cuts + d.aps + d.reboots).map((d) => `<div class="item" data-go="more" data-sub="alerts"><div class="tx"><b>${dayFr(d.d)}</b><span>${[[d.cuts, 'coupure(s) Internet'], [d.aps, 'antenne(s) tombée(s)'], [d.reboots, 'redémarrage(s)']].filter((x) => x[0]).map((x) => x[0] + ' ' + x[1]).join(' · ')}</span></div><span class="chev">${I('chev')}</span></div>`).join('') : emptyBox('shield', 'Aucun incident.')}</div>
      <p class="note mt-10">Le système contrôle tout seul toutes les 15 minutes et mesure les lignes toutes les 8 heures. Tu reçois une alerte dès qu'un signe de faiblesse apparaît.</p>`;
    bindBack(v);
    $('#hGo', v).onclick = async () => { try { await api('/linediag', { body: { zone: S.zone } }); toast('Demande envoyée au routeur ✓'); VIEWS.health(v); } catch (x) { oops(x); } };
    if (h.measuring) hTimer = setTimeout(() => { if (S.sub === 'health' && !$('#sheet-layer').innerHTML) VIEWS.health(v).catch(() => {}); }, 5000);
  };
  VIEWS.linediag = async (v) => {
    clearTimeout(ldTimer);
    setTitle('Diagnostic de ligne', zoneObj().name);
    const d = await api('/linediag?' + zq());
    const waiting = d.cmd && ['pending', 'sent'].includes(d.cmd.status), R = d.last?.result;
    const fresh = d.last && d.cmd && d.last.cmd_id === d.cmd.id;
    const card = (lvl, title, sub, verdict, i) => `<div class="item" ${i != null ? `data-ld="${i}"` : ''} style="${i != null ? '' : 'cursor:default;'}border-left:4px solid ${LD_COL[lvl] || 'var(--line)'}"><div class="tx"><b>${title} <span class="badge ${lvl === 'bad' ? 'b-bad' : lvl === 'warn' ? 'b-warn' : 'b-mu'}">${LD_TXT[lvl] || ''}</span></b>
      <span>${sub}</span><span style="color:${LD_COL[lvl]};font-weight:600;white-space:normal">${esc(verdict)}</span></div>${i != null ? `<span class="chev">${I('chev')}</span>` : ''}</div>`;
    v.innerHTML = `${back()}<p class="note">Une ligne est lente ? Sans aller sur place : le routeur envoie des paquets de taille réelle à chaque point d'accès et à Internet, et vérifie la vitesse et les erreurs de chaque câble branché sur lui. Résultat en moins d'une minute.</p>
      <button class="btn mb-12" id="ldGo" ${waiting ? 'disabled' : ''}>${waiting ? 'Mesure en cours sur le routeur…' : 'Lancer le diagnostic'}</button>
      ${waiting ? '<div class="card mb-12 tc"><div class="note">Le routeur reçoit la demande à sa prochaine synchro, puis mesure (environ 30 s). Cette page se met à jour toute seule.</div></div>' : ''}
      ${R ? `<div class="card mb-12" style="border-left:4px solid ${LD_COL[R.level]}"><b>${R.level === 'ok' ? '✓ ' : '⚠️ '}${esc(R.summary)}</b><div class="note">Mesuré ${dt(d.last.at)}${fresh || !d.cmd ? '' : ' (ancien résultat)'}</div></div>
        ${R.wan ? `<div class="sec-title">Connexion Internet</div><div class="list">${card(R.wan.level, 'Internet (8.8.8.8)', `${R.wan.loss} % de pertes · moyenne ${ldMs(R.wan.avg)} · max ${ldMs(R.wan.max)}`, R.wan.verdict)}</div>` : ''}
        <div class="sec-title mt-14">Points d'accès et antennes</div><div class="list" id="ldEq">${R.equipments.map((e, i) => card(e.level, esc(e.name),
          `${e.branch ? esc(e.branch) + ' · ' : ''}${esc(e.ip)}${e.port ? ' · port ' + esc(e.port) : ''} · ${e.loss == null ? '' : e.loss + ' % de pertes · '}moyenne ${ldMs(e.avg)} · max ${ldMs(e.max)}`, e.verdict, i)).join('')
          || '<p class="note">Aucun point d\'accès enregistré : ajoute-les dans Plus › Routeur (ou le tableau de bord, Équipements) pour qu\'ils soient mesurés.</p>'}</div>
        <div class="sec-title mt-14">Ports du routeur</div><div class="list">${R.ports.map((p) => card(p.level, esc(p.name),
          p.level === 'off' ? 'rien de branché' : `${p.rate ? p.rate + ' Mbit/s' : 'vitesse ?'}${p.duplex === 'false' ? ' · demi-duplex' : ''}${p.fcs ? ' · ' + p.fcs + ' erreurs' : ''}${p.load_mbps != null ? ' · en cours ' + String(p.load_mbps).replace('.', ',') + ' Mbit/s' : ''}`, p.verdict)).join('')}</div>`
        : '<p class="note">Aucun diagnostic encore fait.</p>'}`;
    bindBack(v);
    $('#ldGo', v).onclick = async () => { try { await api('/linediag', { body: { zone: S.zone } }); toast('Demande envoyée au routeur ✓'); VIEWS.linediag(v); } catch (x) { oops(x); } };
    $('#ldEq', v)?.addEventListener('click', (ev) => { const it = ev.target.closest('[data-ld]'); if (it) ldDetail(R.equipments[+it.dataset.ld], R.equipments, v); });
    if (waiting) ldTimer = setTimeout(() => { if (S.view === 'linediag' || S.sub === 'linediag') VIEWS.linediag(v).catch(() => {}); }, 4000);
  };
  // fiche d'un appareil du diagnostic : ce qu'on sait de lui, où il est, et quoi faire selon le résultat
  async function ldDetail(p, all, v) {
    let eqs = [], live = [];
    try { [eqs, live] = await Promise.all([api('/equipments?' + zq()).then((d) => d.list || []), api('/bw-live?' + zq()).then((d) => d.list || []).catch(() => [])]); } catch (x) { oops(x); return; }
    const e = eqs.find((x) => x.ip === p.ip) || null;
    const base = (m) => { const h = hex(m); return h.length === 12 ? apBase(h) : ''; };
    const same = (a, b) => { const A = base(a), B = base(b); return A && B && A.slice(0, 10) === B.slice(0, 10) && Math.abs(parseInt(A.slice(10), 16) - parseInt(B.slice(10), 16)) <= 16; };
    // l'antenne répond-elle ailleurs ? (son adresse MAC vue par le routeur avec une autre adresse IP)
    const moved = e?.mac ? live.find((x) => x.ip && x.ip !== p.ip && same(x.mac, e.mac)) : null;
    const seenHere = e?.mac ? live.find((x) => x.ip === p.ip && same(x.mac, e.mac)) : null;
    const nb = all.filter((x) => x !== p && x.port && x.port === p.port), nbBad = nb.filter((x) => x.level === 'bad').length;
    const noReply = p.loss === 100 || (p.level === 'bad' && p.avg == null);
    const steps = p.level === 'ok' ? [
      'La ligne jusqu\'à cet appareil est saine : rien à réparer côté câble.',
      'Si les clients près de lui restent lents : trop de clients sur ce point d\'accès, couverture Wi-Fi faible, ou plafond de débit de sa branche.',
    ] : noReply ? [
      moved ? `<b>Son adresse a changé</b> : le routeur le voit maintenant en ${esc(moved.ip)}. Appuie sur « Corriger l'adresse » ci-dessous.` : '',
      nb.length && nbBad >= Math.max(2, Math.ceil(nb.length / 2)) ? `<b>${nbBad + 1} appareils du port ${esc(p.port)} ne répondent pas</b> : le problème est sans doute commun, en amont (câble principal, switch ou injecteur PoE de cette ligne). Commence par là.` : '',
      '<b>Courant</b> : l\'injecteur PoE (ou l\'adaptateur) est-il branché, sa lumière allumée ? La prise a-t-elle du courant ?',
      '<b>Câble</b> : suis-le du routeur (port ' + esc(p.port || '?') + ') jusqu\'à l\'appareil : coupé, écrasé, rongé, prise RJ45 oxydée ou mal sertie ?',
      '<b>Voyants de l\'appareil</b> : tout éteint = pas de courant ; allumé mais ne répond pas = câble réseau ou réglages.',
      '<b>Redémarre-le</b> : débranche 10 secondes, rebranche, puis relance le diagnostic.',
      '<b>Il a été réinitialisé (bouton reset) ?</b> Il a perdu ses réglages et son adresse : il faut le reconfigurer en point d\'accès.',
    ] : [
      nb.length && nb.some((x) => x.level !== 'ok') ? `D'autres appareils du port ${esc(p.port)} sont touchés : cherche d'abord sur la partie commune de la ligne (câble principal, switch).` : '',
      '<b>Câble ou prise abîmé</b> : une RJ45 oxydée ou mal sertie fait perdre des paquets. Refais la prise ou change le câble.',
      '<b>Liaison radio</b> (antenne vers antenne) : vérifie l\'alignement et que rien ne gêne entre les deux (arbre, toit).',
      '<b>Répéteur en cascade ou switch fatigué</b> : branche l\'appareil directement pour comparer.',
      '<b>Trop de trafic</b> sur cette ligne aux heures de pointe : relance le diagnostic à une heure calme pour comparer.',
    ];
    const img = e ? await eqPhoto(e) : '';
    const lvlTxt = { ok: 'Bon', warn: 'À surveiller', bad: 'Problème' }[p.level] || '';
    sheet(`<h2>${esc(p.name)}</h2><div class="sub"><span class="badge ${p.level === 'bad' ? 'b-bad' : p.level === 'warn' ? 'b-warn' : 'b-mu'}">${lvlTxt}</span> ${esc(p.verdict)}</div>
      ${img ? `<img src="${img}" alt="" style="width:100%;max-height:240px;object-fit:cover;border-radius:12px;margin:10px 0">` : ''}
      <div class="card mt-8" style="padding:10px 12px"><b>📍 Où est-il ?</b><div class="${e?.location ? '' : 'note'}" style="${e?.location ? '' : 'color:var(--warn)'}">${e?.location ? esc(e.location) : e ? 'Emplacement pas encore noté : la prochaine fois que tu passes devant, note-le et prends une photo.' : 'Cet appareil n\'est pas enregistré dans la liste des équipements.'}</div></div>
      <div class="kv mt-10"><span>Adresse IP</span><b>${esc(p.ip)}</b>${p.port ? `<span>Port du routeur</span><b>${esc(p.port)}</b>` : ''}
        ${e?.mac ? `<span>Adresse MAC</span><b>${esc(e.mac)}</b>` : ''}${e?.model || p.model ? `<span>Modèle</span><b>${esc(e?.model || p.model)}</b>` : ''}
        ${p.branch ? `<span>Branche</span><b>${esc(p.branch)}</b>` : ''}
        <span>Mesure</span><b>${p.loss == null ? '—' : p.loss + ' % de pertes'} · moy. ${ldMs(p.avg)} · max ${ldMs(p.max)}</b>
        ${e ? `<span>Surveillance</span><b>${eqSt(e)}</b>` : ''}${e?.last_ok_at ? `<span>Dernière réponse</span><b>${dt(e.last_ok_at)}</b>` : ''}
        ${e?.down_since ? `<span>En panne depuis</span><b>${dt(e.down_since)}</b>` : ''}
        ${e?.mac ? `<span>Vu par le routeur</span><b>${seenHere ? 'oui, à cette adresse' : moved ? 'oui, en ' + esc(moved.ip) : 'non, en ce moment'}</b>` : ''}</div>
      ${nb.length ? `<div class="note mt-8">Même port (${esc(p.port)}) : ${nb.length} autre(s) appareil(s), dont ${nbBad} en panne.</div>` : ''}
      <h3 class="mt-14" style="margin-bottom:6px">Que faire ?</h3>
      <ol style="margin:0;padding-left:20px;line-height:1.5">${steps.filter(Boolean).map((x) => `<li style="margin:4px 0">${x}</li>`).join('')}</ol>
      <div id="ldm" class="note tc mt-8"></div>
      <div class="stack mt-10">
        ${moved && e ? `<button class="btn" id="ldfix">Corriger l'adresse : ${esc(moved.ip)}</button>` : ''}
        ${e ? `<button class="btn soft" id="ldedit">${e.location ? 'Modifier nom, emplacement, photo' : 'Noter l\'emplacement et la photo'}</button>` : ''}
        <button class="btn ghost" data-x>Fermer</button></div>`, (el, close) => {
      $('#ldedit', el)?.addEventListener('click', () => { close(); eqEdit(e, img, () => toast('Relance le diagnostic pour mettre la liste à jour')); });
      $('#ldfix', el)?.addEventListener('click', async () => {
        try { await api('/equipments/' + e.id, { method: 'PATCH', body: { zone: S.zone, ip: moved.ip } });
          close(); toast('Adresse corrigée ✓ : relance le diagnostic'); VIEWS.linediag(v).catch(() => {}); }
        catch (y) { $('#ldm', el).textContent = y.message || 'Erreur'; }
      });
    });
  }
  // ---------- Localiser un point d'accès : toutes les antennes s'appellent « Smart Connection » ; leur adresse MAC les distingue.
  // Le téléphone voit le BSSID (adresse de l'antenne côté Wi-Fi), presque identique à la MAC écrite sur l'étiquette.
  let apQ = '';
  const hex = (x) => String(x || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  function apMatch(q, list) {
    const h = hex(q); if (h.length < 4) return [];
    const out = [];
    for (const e of list) {
      const m = hex(e.mac); if (m.length !== 12) continue;
      let score = 0, why = '';
      if (h.length === 12) {
        const dLast = Math.abs(parseInt(h.slice(10), 16) - parseInt(m.slice(10), 16));
        const hb = apBase(h), mb = apBase(m), dB = Math.abs(parseInt(hb.slice(10), 16) - parseInt(mb.slice(10), 16));
        if (h === m) { score = 100; why = 'adresse identique'; }
        else if (hb === mb) { score = 95; why = 'même antenne (adresse Wi-Fi dérivée de son étiquette)'; }
        else if (hb.slice(0, 6) === mb.slice(0, 6) && hb.slice(8) === mb.slice(8) && (parseInt(hb.slice(6, 8), 16) ^ parseInt(mb.slice(6, 8), 16)) === 0x20) { score = 92; why = 'même antenne (2e adresse Wi-Fi)'; }
        else if (hb.slice(0, 10) === mb.slice(0, 10) && dB <= 16) { score = 60 - dB; why = 'adresse proche : peut-être une antenne voisine du même lot'; }
        else if (h.slice(2, 10) === m.slice(2, 10) && dLast <= 16) { score = 50 - dLast; why = 'adresse proche : peut-être une antenne voisine'; }
        else if (h.slice(2, 8) === m.slice(2, 8) && Math.abs(parseInt(h.slice(8), 16) - parseInt(m.slice(8), 16)) <= 32) { score = 50; why = 'probablement la même antenne'; }
      } else if (m.endsWith(h)) { score = 85; why = 'fin d\'adresse identique'; }
      else if (m.includes(h)) { score = 60; why = 'adresse qui contient ces caractères'; }
      else if (h.length >= 4) {   // fin d'adresse tapée depuis le téléphone : le dernier octet peut différer de quelques unités
        const t = h.slice(-4), mt = m.slice(-4);
        if (t.slice(0, 2) === mt.slice(0, 2) && Math.abs(parseInt(t.slice(2), 16) - parseInt(mt.slice(2), 16)) <= 16) { score = 55; why = 'fin d\'adresse voisine'; }
      }
      if (score) out.push({ e, score, why });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 3);
  }
  const apBase = (h) => (h.length === 12 ? (parseInt(h.slice(0, 2), 16) & 0xfd).toString(16).padStart(2, '0').toUpperCase() + h.slice(2) : h);
  const macFmt = (m) => (hex(m).match(/../g) || []).join(':');
  // Fréquentation : vrais clients par période (chaque appareil compté une fois)
  let vsSel = 'all';
  VIEWS.visits = async (v) => {
    setTitle('Fréquentation', zoneObj().name);
    const d = await api('/attendance?' + zq());
    const fd = (s) => new Date(s + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
    const draw = () => {
      const q = d.periods.find((x) => x.key === vsSel) || d.periods[0], multi = q.days > 1, lo = q.loyalty, lt = Math.max(1, lo.once + lo.some + lo.often);
      const mx = Math.max(1, ...d.days.map((x) => x.devices));
      v.innerHTML = `<p class="note mb-12">Chaque appareil venu sur le Wi-Fi est compté <b>une seule fois</b> par période, avec ou sans code.</p>
        <div class="chips">${[...d.periods].sort((a, b) => (b.key === 'all') - (a.key === 'all')).map((x) => `<button class="chip ${x.key === q.key ? 'on' : ''}" data-vs="${x.key}">${esc(x.label)}</button>`).join('')}</div>
        <div class="kpi hero mb-12" style="text-align:center"><div class="fine">${esc(q.label)} · ${q.from === q.to ? fd(q.from) : fd(q.from) + ' → ' + fd(q.to)}</div>
          <b class="fs-26">${N(q.total)}</b><div class="fine">appareils différents : ${N(q.devices)} avec un code · ${N(q.potential + q.lapsed)} sans code</div></div>
        <div class="kpis">
          <div class="kpi"><small>Codes ou comptes</small><b>${N(q.codes)}</b><span>différents</span></div>
          <div class="kpi"><small>Nouveaux clients</small><b>${N(q.new)}</b><span>${N(q.back)} déjà venus</span></div>
          <div class="kpi"><small>Pic simultané</small><b>${q.peak == null ? '—' : N(q.peak)}</b><span>en même temps</span></div>
          ${multi ? `<div class="kpi"><small>Visites</small><b>${N(q.visits)}</b><span>moyenne ${(q.visits / q.days).toLocaleString('fr-FR', { maximumFractionDigits: q.visits / q.days < 10 ? 1 : 0 })} / jour</span></div>` : ''}
        </div>
        ${q.key === 'all' ? `<p class="note">${N(d.used_codes)} codes utilisés en tout${d.used_since ? ' depuis le ' + fd(d.used_since) : ''} · ${N(q.buyers)} numéros différents ont acheté sans passer par un vendeur.</p>` : ''}
        ${q.promo_all ? `<p class="note mt-10">Promo gratuite : ${N(q.promo_all)} appareils en ont profité, <b>${N(q.promo_won)}</b> ont aussi pris un code payant (${Math.round(q.promo_won / q.promo_all * 100)} %).</p>` : ''}
        <div class="sec-title">Avec ou sans code</div><div class="list">${[['Clients avec un code', q.devices, 'connectés avec un code ou un compte', ''], ['Clients potentiels', q.potential, 'jamais pris de code payant' + (q.promo ? ' · ' + N(q.promo) + ' avec une promo' : '') + (q.tries ? ' · ' + N(q.tries) + ' en essai' : ''), 'new'], ['Clients revenus sans code', q.lapsed, 'ont déjà pris un code, à relancer', 'back']].map(([l, n, t, k]) =>
          `<div class="item" ${k && n ? `data-pp="${k}"` : 'style="cursor:default"'}><div class="tx"><b>${l}</b><span>${t}</span></div><b>${N(n)}</b>${k && n ? `<span class="chev">${I('chev')}</span>` : ''}</div>`).join('')}</div>
        <p class="note">Pas comptés : ${N(q.free)} appareils en accès libre, ${N(q.own)} antennes ou routeurs à nous.</p>
        ${multi && q.devices ? `<div class="sec-title">Combien de jours les clients avec code sont venus</div><div class="list">${[['1 seul jour', lo.once], ['2 à 4 jours', lo.some], ['5 jours ou plus (habitués)', lo.often]].map(([l, n]) =>
          `<div class="item"><div class="tx"><b>${l}</b><span>${Math.round(n / lt * 100)} % des clients</span></div><b>${N(n)}</b></div>`).join('')}</div>` : ''}
        <div class="sec-title">Clients avec un code, jour par jour (60 jours)</div>
        <div style="display:flex;align-items:flex-end;gap:1px;height:110px">${d.days.map((x) => `<div style="flex:1;background:var(--c1, #0e5a49);opacity:${x.d === d.today ? .55 : 1};height:${Math.max(x.devices ? 2 : 0, x.devices / mx * 100)}%;border-radius:2px 2px 0 0"></div>`).join('')}</div>
        <div class="list mt-10">${d.days.slice().reverse().filter((x) => x.devices).slice(0, 31).map((x) => `<div class="item"><div class="tx"><b>${fd(x.d)}</b><span>${N(x.codes)} codes · ${N(x.new)} nouveaux${x.peak != null ? ' · pic ' + N(x.peak) : ''}</span></div><b>${N(x.devices)}</b></div>`).join('') || '<p class="note">Pas encore de données.</p>'}</div>
        <p class="note mt-10">On compte des appareils (téléphones, ordinateurs, télévisions). Une personne avec 2 appareils compte 2. ${q.priv ? N(q.priv) + ' de ces clients ont une adresse « privée » : si leur téléphone la change, la même personne peut être comptée deux fois. ' : ''} Visites : un client venu 3 jours = 3 visites.${d.since ? ' Historique depuis le ' + fd(d.since) + '.' : ''}</p>`;
      $$('[data-pp]', v).forEach((b) => { b.onclick = async () => {
        try {
          const back1 = b.dataset.pp === 'back', r = (await api(`/attendance/people?${zq()}&from=${q.from}&to=${q.to}`)).list.filter((x) => !!x.code_last === back1);
          const DT = { phone: 'Téléphone', tablet: 'Tablette', pc: 'Ordinateur', tv: 'Télévision' };
          sheet(`<h2>${back1 ? 'Clients revenus sans code' : 'Clients potentiels'}</h2><div class="sub">${esc(q.label)} · les plus assidus d'abord</div>
            <div class="list">${r.map((x) => `<div class="item" style="cursor:default"><div class="tx"><b>${esc(x.name || [DT[x.dt], x.brand].filter(Boolean).join(' ') || 'Appareil')}${x.here ? ' <span class="badge b-ok">ici maintenant</span>' : ''}</b>
              <span>${esc(x.mac)}${x.promo ? ' · promo gratuite' : ''}${x.try ? ' · essai gratuit' : ''}</span><span>${x.days} jour${x.days > 1 ? 's' : ''} · dernier passage ${fd(x.last)}${x.code_last ? ' · dernier code ' + fd(x.code_last) : ''}</span></div></div>`).join('') || '<p class="note">Personne.</p>'}</div>
            <div class="stack mt-10"><button class="btn ghost" data-x>Fermer</button></div>`, () => {});
        } catch (e) { oops(e); } }; });
      $$('[data-vs]', v).forEach((b) => { b.onclick = () => { vsSel = b.dataset.vs; draw(); }; });
    };
    draw();
  };
  VIEWS.aploc = async (v) => {
    setTitle('Localiser un point d’accès', zoneObj().name);
    const d = await api('/equipments?' + zq());
    const list = (d.list || []).sort((a, b) => String(a.name).localeCompare(String(b.name), 'fr', { numeric: true })), withMac = list.filter((e) => e.mac), placed = list.filter((e) => e.location || e.photo_v).length;
    const st = (e) => (e.up === true ? '<i class="dot ok"></i>en ligne' : e.up === false ? '<i class="dot bad"></i>hors ligne' : 'pas encore vérifié');
    const row = (e, extra = '') => `<div class="item" data-eq="${e.id}"><div class="av">${e.photo_v ? `<img data-ph="${e.id}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit">` : I('wifi')}</div>
      <div class="tx"><b>${esc(e.name)}</b><span>${st(e)} · ${esc(String(e.ip || '').startsWith('adresse') ? 'adresse fixe' : e.ip)}${e.mac ? ' · ' + esc(e.mac.slice(-8)) : ''}${e.channel ? ' · canal ' + e.channel : ''}</span>
      <span style="${e.location ? '' : 'color:var(--warn)'}">${e.location ? '📍 ' + esc(e.location) : 'Emplacement pas encore noté'}</span>${extra}</div><span class="chev">${I('chev')}</span></div>`;
    v.innerHTML = `${back()}
      <div class="card mb-12"><h3>Sur quelle antenne suis-je ?</h3>
        <p class="note" style="margin-top:0">Toutes les antennes s'appellent « Smart Connection », mais chacune a une adresse unique. Avec l'application gratuite <b>WiFiman</b> (ou <b>WiFi Analyzer</b>), regarde le « Smart Connection » au signal le plus fort : son <b>BSSID</b> (ex. 50:C7:BF:12:19:67) désigne l'antenne la plus proche de toi. Tape-le ici, en entier ou ses 4 derniers caractères.</p>
        <input class="in" id="apq" placeholder="BSSID, fin d’adresse ou nom (ex. 19:67, Ligne 2)" value="${esc(apQ)}" autocomplete="off" autocapitalize="characters" spellcheck="false">
        <div id="apr" class="mt-8"></div>
        <a class="btn soft sm tdn mt-8" href="https://play.google.com/store/apps/details?id=com.ubnt.usurvey" target="_blank" rel="noopener" style="width:auto;display:inline-flex">Installer WiFiman</a></div>
      <div class="sec-title">Antennes de la zone <span class="note">· ${placed}/${list.length} avec emplacement</span></div>
      ${list.length ? `<div class="list" id="apl">${list.map((e) => row(e)).join('')}</div>` : '<p class="note">Aucune antenne enregistrée : elles apparaissent toutes seules après la synchro du routeur (Plus › Réseau).</p>'}
      ${list.length > withMac.length ? `<p class="note mt-10">${list.length - withMac.length} antenne(s) sans adresse MAC : elles ne peuvent pas être reconnues par leur BSSID. Ajoute leur MAC (écrite sur l'étiquette) dans le tableau de bord, Équipements.</p>` : ''}
      <button class="btn soft mt-10" id="apadd">➕ Ajouter une antenne absente de la liste</button>
      <p class="note mt-10">Fais la tournée une fois : devant chaque antenne, lis la MAC sur l'étiquette (ou tape son BSSID ci-dessus), ouvre-la ici, note où elle se trouve et prends-la en photo. Le jour d'une panne, le diagnostic te dira laquelle, et tu sauras où aller.</p>`;
    bindBack(v);
    // vignettes : chargées avec la clé de session (l'image n'est pas publique)
    $$('[data-ph]', v).forEach(async (img) => {
      try { const e = list.find((x) => String(x.id) === img.dataset.ph);
        const r = await fetch(`/api/admin/equipments/${e.id}/photo?zone=${encodeURIComponent(S.zone)}&v=${e.photo_v}`, { headers: { Authorization: 'Bearer ' + S.token } });
        if (r.ok) img.src = URL.createObjectURL(await r.blob()); } catch (x) { /* sans photo */ }
    });
    const norm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
    const find = () => {
      if (/[g-z]/i.test(apQ)) {   // des lettres : recherche par nom ou emplacement
        const q = norm(apQ), res = list.filter((e) => norm(e.name + ' ' + (e.location || '')).includes(q));
        $('#apr', v).innerHTML = res.length ? `<div class="list">${res.map((e) => row(e)).join('')}</div>` : `<p class="note">Aucune antenne dont le nom ou l'emplacement contient « ${esc(apQ.trim())} ».</p>`;
        return;
      }
      const res = apMatch(apQ, list);
      $('#apr', v).innerHTML = hex(apQ).length < 4 ? '' : res.length ? `<div class="list">${res.map((m) => row(m.e, `<span class="note" style="font-size:12px">${m.score >= 85 ? '✓ ' : ''}${esc(m.why)}</span>`)).join('')}</div>`
        : hex(apQ).length < 12 ? `<p class="note">Aucune fin d'adresse identique à ${esc(macFmt(apQ) || apQ)}. <b>Tape l'adresse complète (12 caractères)</b> : l'adresse Wi-Fi d'une antenne diffère souvent de celle de son étiquette (7E:… au lieu de 7C:…), seule l'adresse complète permet de les relier.</p>`
        : `<p class="note">Aucune antenne enregistrée ne correspond à ${esc(macFmt(apQ) || apQ)}, même en comparant avec les adresses d'étiquette.</p><button class="btn sm mt-8" id="apadd2" style="width:auto">➕ Ajouter cette antenne</button>`;
    };
    // antenne absente de la liste : ajoutée sur place (adresse de l'étiquette ; son adresse IP est retrouvée par le serveur)
    const addAp = () => {
      const bs = hex(apQ).length === 12 ? macFmt(apQ) : '';
      sheet(`<h2>Ajouter une antenne</h2><div class="sub">Celle qui est devant toi</div>
        <label class="f mt-10" for="adm">Adresse MAC de l'étiquette (facultatif)</label><input class="in" id="adm" placeholder="Ex : 7C:B5:9B:…" autocapitalize="characters" spellcheck="false" autocomplete="off">
        <label class="f mt-8" for="adb">Adresse Wi-Fi lue sur le téléphone (BSSID)</label><input class="in" id="adb" value="${esc(bs)}" placeholder="7E:B5:9B:20:41:BE" autocapitalize="characters" spellcheck="false" autocomplete="off">
        <div class="note" style="margin-top:4px">Une des deux adresses suffit.</div>
        <label class="f mt-8" for="adn">Nom</label><input class="in" id="adn" maxlength="40" placeholder="Ex : AP01 Marché">
        <label class="f mt-8" for="ado">Modèle (facultatif)</label><input class="in" id="ado" maxlength="40" placeholder="Ex : TP-Link EAP110">
        ${chFields('ad')}
        <label class="f mt-8" for="adw">Où se trouve-t-elle ?</label><input class="in" id="adw" maxlength="120" placeholder="Ex : poteau devant la mosquée, côté marché">
        <label class="btn soft mt-10" style="display:flex;justify-content:center">📷 Prendre une photo<input type="file" id="adp" accept="image/*" capture="environment" hidden></label>
        <div id="adm2" class="note tc"></div>
        <div class="stack mt-10"><button class="btn" id="ads">Enregistrer l'antenne</button><button class="btn ghost" data-x>Annuler</button></div>`, (el, close) => {
        let photo = null, force = false;
        const drawCh = chBind(el, 'ad', null, () => $('#adn', el).value, () => list);
        $('#adn', el).addEventListener('input', drawCh);
        ['#adm', '#adb'].forEach((s) => $(s, el).addEventListener('input', () => { force = false; }));
        $('#adp', el).onchange = async (x) => { const f = x.target.files[0]; if (!f) return; $('#adm2', el).textContent = 'Préparation de la photo…';
          try { photo = await shrinkImg(f, 900, 0.7); $('#adm2', el).textContent = 'Photo prête ✓ (envoyée avec l\'antenne)'; } catch (y) { $('#adm2', el).textContent = 'Photo illisible : reprends-la avec l\'appareil photo (format JPEG).'; } };
        $('#ads', el).onclick = async () => {
          const mac = hex($('#adm', el).value) ? macFmt($('#adm', el).value) : '', bss = hex($('#adb', el).value);
          if (mac && hex(mac).length !== 12) { $('#adm2', el).textContent = 'Adresse de l\'étiquette incomplète : il faut les 12 caractères (ou laisse-la vide).'; return; }
          if (bss && bss.length !== 12) { $('#adm2', el).textContent = 'Adresse Wi-Fi incomplète : il faut les 12 caractères.'; return; }
          if (!mac && !bss) { $('#adm2', el).textContent = 'Tape l\'adresse de l\'étiquette ou l\'adresse Wi-Fi (une des deux suffit).'; return; }
          try {
            const r = await api('/equipments/field', { method: 'POST', body: { zone: S.zone, mac, bssid: $('#adb', el).value, name: $('#adn', el).value || undefined, model: $('#ado', el).value, location: $('#adw', el).value, ...chVal(el, 'ad'), force } });
            let photoKo = '';
            if (photo) await api(`/equipments/${r.id}/photo`, { method: 'PUT', body: { zone: S.zone, photo } }).catch((y) => { photoKo = y.message || 'erreur réseau'; });
            if (photoKo) { close(); toast('Antenne enregistrée, mais la photo n\'est pas passée (' + photoKo + ') : ouvre l\'antenne dans la liste pour la reprendre.', true); apQ = ''; VIEWS.aploc(v); return; }
            close(); toast(r.found ? `Antenne enregistrée ✓ (${r.ip}, surveillée)` : 'Antenne enregistrée ✓ (adresse IP pas encore vue par le routeur)'); apQ = ''; VIEWS.aploc(v);
          } catch (y) {
            const m2 = $('#adm2', el); m2.textContent = y.message || 'Erreur';
            if (y.data && y.data.near) {
              m2.insertAdjacentHTML('beforeend', '<button class="btn soft sm mt-8" id="adforce" style="width:auto;display:inline-flex">C\'est une autre antenne</button>');
              $('#adforce', el).onclick = () => { force = true; $('#ads', el).click(); };
            }
          }
        };
      });
    };
    $('#apadd', v).onclick = addAp;
    find();
    $('#apq', v).oninput = (e) => { apQ = e.target.value; find(); const b2 = $('#apadd2', v); if (b2) b2.onclick = addAp; };
    { const b2 = $('#apadd2', v); if (b2) b2.onclick = addAp; }
    v.onclick = (ev) => {
      const it = ev.target.closest('[data-eq]'); if (!it) return;
      const e = list.find((x) => String(x.id) === it.dataset.eq); if (!e) return;
      const img = it.querySelector('img[src]')?.src || '';
      eqEdit(e, img, () => VIEWS.aploc(v), list);
    };
  };
  VIEWS.netdev = async (v) => {
    setTitle('Tous les appareils', zoneObj().name);
    const d = await api('/netdevices?' + zq());
    const VIA = { code: 'Code', essai: 'Essai gratuit', libre: 'Accès libre' };
    const row = (x) => `<div class="item"><div class="av">${I('users')}</div><div class="tx"><b>${esc(x.name || 'Appareil sans nom')}</b>
      <span>${esc([x.type, x.brand].filter(Boolean).join(' · ') || 'type inconnu')} · ${esc(x.ip || '')}</span><span class="note">${esc(x.mac || '')}</span></div>
      <div class="rt">${x.via ? `<b>${VIA[x.via]}${x.code ? ' ' + esc(x.code) : ''}</b><span class="note">${esc(x.plan || '')}${x.up != null && x.via !== 'libre' ? ' · ' + dur(x.up) : ''}</span>`
        : `<b>${x.blocked ? 'Bloqué' : 'Sans code'}</b><span class="note">voit le portail</span>`}</div></div>`;
    const list = ndTab === 'on' ? d.online : d.offline;
    const cf = d.conflicts == null ? '<div class="card mb-12"><b>Conflits d\'adresses IP</b><p class="note">Pas encore vérifié : le routeur enverra ce contrôle à son prochain relevé.</p></div>'
      : !d.conflicts.length ? '<div class="card mb-12"><b>✓ Aucun conflit d\'adresse IP</b></div>'
      : `<div class="card mb-12" style="border:2px solid #dc2626"><b style="color:#dc2626">⚠ ${d.conflicts.length} conflit(s) d'adresses IP</b>` +
        d.conflicts.map((x) => `<p style="margin:8px 0 0"><b>${esc(x.ip)}</b> · ${esc(x.name || x.mac || 'appareil inconnu')}<br><span class="note">${esc(x.why)}</span></p>`).join('') +
        '<p class="note" style="margin-top:8px">Corrige : point d\'accès en adresse automatique, ou adresse fixe entre 10.10.0.2 et 10.10.0.49, différente pour chacun.</p></div>';
    v.innerHTML = `${back()}${cf}<p class="note">${d.at ? (d.fresh ? 'Relevé du routeur : ' : 'Routeur muet, dernier relevé : ') + dt(d.at) : 'Le routeur n\'a encore rien envoyé.'}</p>
      <div class="mb-12" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn ${ndTab === 'on' ? '' : 'ghost'}" style="width:auto" data-t="on">Avec internet (${d.online.length})</button><button class="btn ${ndTab === 'off' ? '' : 'ghost'}" style="width:auto" data-t="off">Sans internet (${d.offline.length})</button></div>
      <div class="list">${list.map(row).join('') || emptyBox('users', ndTab === 'on' ? 'Aucun appareil avec internet en ce moment.' : 'Aucun appareil sans internet en ce moment.')}</div>`;
    $$('[data-t]', v).forEach((b) => { b.onclick = () => { ndTab = b.dataset.t; VIEWS.netdev(v); }; });
    bindBack(v);
  };
  VIEWS.clients = async (v) => {
    const adm = S.role === 'admin', q = adm ? zq() + '&' : '';
    setTitle('Clients Mon Wi-Fi', adm ? zoneObj().name : S.me?.zone);
    const d = await api('/clients?' + q + 'q=' + encodeURIComponent(cliQ));
    const nm = (c) => `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Sans nom';
    v.innerHTML = `${back()}<p class="note">Les clients créent leur compte dans Mon Wi-Fi avec leur numéro. Touche un client pour l'appeler, lui écrire ou voir ses codes.</p>
      <input class="in mb-10" id="cq" type="search" placeholder="Chercher un nom ou un numéro" value="${esc(cliQ)}">
      <div class="note" style="margin:0 2px 8px">${d.list.length} client${d.list.length > 1 ? 's' : ''}</div>
      <div class="list">${d.list.map((c, i) => `<div class="item" data-i="${i}"><div class="av">${esc(nm(c)[0].toUpperCase())}</div>
        <div class="tx"><b>${esc(nm(c))} ${c.valid ? '<span class="badge b-br">code actif</span>' : ''}</b><span>+${esc(c.phone)} · ${c.codes} code${c.codes > 1 ? 's' : ''}${c.acct_s > 0 ? ' · compte ' + dur(c.acct_s) : ''}${c.data_30 > 0 ? ' · ' + vol(c.data_30) + ' (30 j)' : ''}</span></div>
        <div class="rt"><span class="note">${ago(c.last_seen_at || c.created_at)}</span></div></div>`).join('') || emptyBox('users', cliQ ? 'Aucun client trouvé.' : 'Aucun client pour l’instant : ils apparaissent quand ils créent leur compte dans Mon Wi-Fi.')}</div>`;
    bindBack(v);
    let t0 = 0; $('#cq', v).oninput = (e) => { clearTimeout(t0); t0 = setTimeout(() => { cliQ = e.target.value; VIEWS.clients(v).then(() => { const i = $('#cq', v); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 400); };
    $('.list', v).onclick = (e) => { const it = e.target.closest('[data-i]'); if (it) clientSheet(d.list[+it.dataset.i]); };
  };
  // fiche d'un client Mon Wi-Fi (liste des clients, ou appareil connecté dont le code est à lui)
  const cliName = (c) => `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Sans nom';
  const clientSheet = async (c) => {
    {
      const adm = S.role === 'admin', nm = cliName, tel = String(c.phone).replace(/\D/g, '');
      let codes = [], full = null, ac = null; const canR = adm || S.me?.perms?.recharge;
      try { const d = await api('/clients/' + c.id + (adm ? '?' + zq() : '')); codes = d.codes; full = d.client || null; ac = d.account || null; } catch (x) {}
      if (full) c = { ...c, ...full };
      const st = (k) => k.merged ? 'ajouté' : k.expired ? 'terminé' : k.disabled ? 'suspendu' : k.first_used_at ? 'en cours' : 'pas encore utilisé';
      sheet(`<h2>${esc(nm(c))}</h2><div class="sub">+${esc(c.phone)} · compte créé ${dt(c.created_at)} · vu ${ago(c.last_seen_at)}</div>
        <div class="grid2"><a class="btn tdn" href="tel:+${tel}">${I('phone')} Appeler</a><a class="btn wa tdn" href="https://wa.me/${tel}" target="_blank" rel="noopener">WhatsApp</a></div>
        <div class="grid2 mt-8"><a class="btn soft tdn" href="sms:+${tel}">SMS</a><button class="btn soft" id="ccp">Copier le numéro</button></div>
        ${ac ? `<div class="sec-title mt-14">Son compte rechargeable</div>
        <div class="kv"><span>Identifiant</span><b class="code">${esc(ac.login)}</b><span>Temps restant</span><b>${ac.disabled ? 'suspendu' : ac.expired ? 'expiré' : ac.remaining_s > 0 ? dur(ac.remaining_s) : 'vide'}</b></div>
        ${canR ? '<button class="btn mt-8" id="crec">Recharger son compte</button>' : ''}` : ''}
        <div class="sec-title mt-14">Ses codes</div>
        <div class="list">${codes.map((k) => `<div class="item" style="cursor:default"><div class="tx"><b class="code">${esc(k.code)}</b><span>${esc(k.label)} · ${st(k)}${k.data_b > 0 ? ' · ' + vol(k.data_b) : ''} · ${dt(k.first_used_at || k.sold_at)}</span></div></div>`).join('') || '<p class="note">Aucun code dans cette zone.</p>'}</div>
        ${adm && full ? `<div class="sec-title mt-14">Compte</div>
          <div class="list">${[['Nom', esc(c.last_name || '—')], ['Prénom(s)', esc(c.first_name || '—')], ['Numéro', '+' + esc(c.phone)], ['Zone', esc(c.zone_name || 'aucune')],
            ['Créé le', dt(c.created_at)], ['Dernière visite', c.last_seen_at ? dt(c.last_seen_at) : '—'], ['Téléphones connectés', String(c.devices)],
            ['Achats réussis', c.buys + (c.spent ? ' · ' + F(c.spent) : '')], ['Codes (toutes zones)', String(c.codes_all)], ['Inscrit via le vendeur', esc(c.ref_seller || '—')],
            ['Code de verrouillage', 'enregistré chiffré, illisible' + (c.pin_fails ? ` · ${c.pin_fails} erreur(s)` : '') + (c.pin_lock_until && new Date(c.pin_lock_until) > new Date() ? ' · <b>bloqué</b>' : '')]]
            .map(([k, v]) => `<div class="item" style="cursor:default"><div class="tx"><span>${k}</span><b>${v}</b></div></div>`).join('')}</div>
          <div class="stack"><button class="btn ghost" id="cedit">Modifier le nom ou le numéro</button>
            <button class="btn ghost" id="cpin">Donner un nouveau code de verrouillage</button>
            <button class="btn ghost" id="cout">Déconnecter ses téléphones</button>
            <button class="btn danger" id="cdel">Supprimer le compte</button></div>` : ''}`, (el) => {
        $('#ccp', el).onclick = () => copy('+' + tel);
        if ($('#crec', el)) $('#crec', el).onclick = async () => {
          try {
            if (adm) {
              const [rows, s0] = await Promise.all([api(`/accounts?${zq()}&q=${encodeURIComponent(ac.login)}`), api(`/stats?${zq()}&days=7`)]), a = rows.find((x) => x.id === ac.id);
              if (!a) throw new Error('Compte introuvable'); return acctSheet(a, (s0.stock || []).filter((p) => p.active), () => clientSheet(c));
            }
            const me = await loadMe();
            sheet(`<h2>Recharger ${esc(nm(c))}</h2><div class="sub">Compte ${esc(ac.login)}</div><label class="f">Forfait</label><select class="in" id="cro">${me.offers.map((o) => `<option value="${o.id}">${esc(o.label)} — ${F(o.price)} (tu paies ${F(o.cost)})</option>`).join('')}</select>
              <p class="note">Encaisse le prix du client : ${F(me.balance)} sur ton solde, ton prix y est débité.</p><div class="stack"><button class="btn" id="crg">Recharger le compte</button></div>`, (e2, close) => {
              $('#crg', e2).onclick = async (ev) => { ev.target.disabled = true; try { const r = await api('/recharge', { body: { login: ac.login, pricingId: me.offers.find((x) => String(x.id) === $('#cro', e2).value).id } }); close(); saleResult(r, '', me); loadMe(); } catch (x) { oops(x); ev.target.disabled = false; } };
            });
          } catch (x) { oops(x); }
        };
        if ($('#cedit', el)) $('#cedit', el).onclick = async () => {
          const ln = await promptSheet('Modifier le compte', 'Nom', { value: c.last_name || '' }); if (ln == null) return clientSheet(c);
          const fn = await promptSheet('Modifier le compte', 'Prénom(s)', { value: c.first_name || '' }); if (fn == null) return clientSheet(c);
          const ph = await promptSheet('Modifier le compte', 'Numéro de téléphone', { value: c.phone || '', type: 'tel', inputmode: 'tel' }); if (ph == null) return clientSheet(c);
          try { const d = await api('/clients/' + c.id, { method: 'PATCH', body: { last_name: ln, first_name: fn, phone: ph } }); toast('Compte modifié ✓'); clientSheet({ ...c, ...d.client }); if (S.view === 'clients') render(); }
          catch (x) { oops(x); clientSheet(c); }
        };
        if ($('#cout', el)) $('#cout', el).onclick = async () => {
          if (!await confirmSheet('Déconnecter ses téléphones ?', 'Le client devra se reconnecter avec son numéro et son code de verrouillage. Ses codes ne sont pas touchés.', 'Déconnecter')) return clientSheet(c);
          try { const d = await api('/clients/' + c.id + '/logout', { body: {} }); toast(d.devices + ' téléphone(s) déconnecté(s) ✓'); clientSheet(c); } catch (x) { oops(x); }
        };
        if ($('#cdel', el)) $('#cdel', el).onclick = async () => {
          if (!await confirmSheet('Supprimer le compte de ' + nm(c) + ' ?', 'Le compte est supprimé définitivement. Ses codes restent valables mais ne sont plus rattachés à lui. Il pourra recréer un compte avec son numéro.', 'Supprimer le compte', true)) return clientSheet(c);
          try { await api('/clients/' + c.id, { method: 'DELETE' }); toast('Compte supprimé ✓'); if (S.view === 'clients') render(); } catch (x) { oops(x); }
        };
        if ($('#cpin', el)) $('#cpin', el).onclick = async () => {
          const want = await promptSheet('Nouveau code de verrouillage', 'Code à 4 chiffres (laisse vide pour un code au hasard)', { type: 'tel', inputmode: 'numeric', sub: 'Le client le reçoit de toi au téléphone et pourra le changer dans Mon Wi-Fi. Vérifie bien que c’est lui. Ses téléphones seront déconnectés.', ok: 'Créer le code' });
          if (want == null) return clientSheet(c);
          try { const r = await api('/clients/' + c.id + '/pin', { body: { zone: S.zone, ...(want.trim() ? { pin: want.trim() } : {}) } }); sheet(`<h2>Nouveau code de ${esc(nm(c))}</h2><div class="bigcode code">${esc(r.pin)}</div><div class="sub tc">Donne-le au client (+${esc(c.phone)}). Il le changera dans Mon Wi-Fi → Compte.</div>`); }
          catch (x) { oops(x); }
        };
      });
    }
  };
  // ---------- Paiements Wave (lien Wave Business) : capture envoyée par le client, à vérifier puis valider
  // ---- achats & validations : tous les achats et tentatives, avec l'état et la façon dont ils ont été validés
  let puTab = 'all', puDays = 30;
  VIEWS.purchases = async (v) => {
    const adm = S.role === 'admin', q = adm ? '&' + zq() : '';
    setTitle('Achats & validations', adm ? zoneObj().name : S.me?.zone);
    const d = await api('/purchases?days=' + puDays + q);
    const ST = { todo: ['À valider', '#B7791F'], wait: ['En attente de l’opérateur', '#6B7280'], ok: ['Validé', '#18876C'], nostock: ['Payé · code en attente', '#B7791F'],
      refused: ['Refusé', '#C0392B'], failed: ['Échoué', '#C0392B'], cancelled: ['Annulé', '#6B7280'] };
    const TABS = [['all', 'Tous'], ['todo', 'À valider'], ['ok', 'Validés'], ['ko', 'Refusés / échoués'], ['wait', 'En attente'], ['nostock', 'Sans code'], ['cancelled', 'Annulés']];
    const has = (x, f) => f === 'all' || (f === 'ko' ? ['refused', 'failed'].includes(x.state) : x.state === f);
    const list = d.list.filter((x) => has(x, puTab));
    const row = (x) => { const [st, col] = ST[x.state] || [x.status, '#6B7280']; return `<div class="item" style="align-items:flex-start;cursor:default"><div class="tx">
      <b>${esc(x.label)} · ${F(x.amount)}</b>
      <span>${x.phone ? '+' + esc(x.phone) : 'sans numéro'}${x.pay ? ' · ' + esc(x.pay) : ''}${x.reseller ? ' · vendeur ' + esc(x.reseller) : ''}</span>
      <span>Le ${dt(x.created_at)}${x.completed_at && x.state !== 'todo' ? ' · traité le ' + dt(x.completed_at) : ''}</span>
      <span style="font-weight:800;color:${col}">${st}${x.code ? ' · code ' + esc(x.code) : ''}</span>
      ${x.mode ? `<span style="white-space:normal"><b>${x.mode === 'auto' ? 'Validation automatique' : 'Validation manuelle'}</b> · ${esc(x.who)}</span>` : ''}
      ${x.review_note && ['refused', 'failed', 'cancelled'].includes(x.state) ? `<span class="note" style="white-space:normal">« ${esc(x.review_note)} »</span>` : ''}
      ${x.state === 'todo' ? `<span class="note" style="white-space:normal">${x.proof_at ? 'Capture reçue le ' + dt(x.proof_at) : 'Sans capture : vérifie ce numéro dans ton application'}</span>` : ''}
      ${x.dup_proof ? '<span style="color:#C0392B;font-weight:700;white-space:normal">⚠ Même capture qu’un autre achat</span>' : ''}
      ${x.state === 'todo' ? `<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">${x.has_proof ? `<button class="btn ghost sm" data-pimg="${x.id}">Capture</button>` : ''}${d.can_review !== false ? `<button class="btn sm" data-pok="${x.id}">✓ Valider</button><button class="btn ghost sm" data-pno="${x.id}">✕ Refuser</button>` : ''}</div>` : ''}
      </div></div>`; };
    v.innerHTML = `${back()}<div class="mb-12" style="display:flex;gap:8px;flex-wrap:wrap">${TABS.map(([k, l]) => `<button class="btn ${puTab === k ? '' : 'ghost'} sm" style="width:auto" data-pt="${k}">${l} (${d.list.filter((x) => has(x, k)).length})</button>`).join('')}</div>
      <div class="mb-12" style="display:flex;gap:8px;flex-wrap:wrap">${[[1, 'Aujourd’hui'], [7, '7 jours'], [30, '30 jours'], [90, '90 jours']].map(([k, l]) => `<button class="btn ${puDays === k ? '' : 'ghost'} sm" style="width:auto" data-pd="${k}">${l}</button>`).join('')}</div>
      <p class="note">Automatique : confirmé sans toi (paiement en ligne, Wave Business). Manuel : validé ou refusé par une personne, ou vente directe. Avant de valider, vérifie dans ton application que l’argent est bien arrivé.</p>
      <div class="list">${list.map(row).join('') || emptyBox('wallet', 'Aucun achat ici.')}</div>`;
    bindBack(v);
    $$('[data-pt]', v).forEach((b) => { b.onclick = () => { puTab = b.dataset.pt; VIEWS.purchases(v); }; });
    $$('[data-pd]', v).forEach((b) => { b.onclick = () => { puDays = +b.dataset.pd; VIEWS.purchases(v); }; });
    $$('[data-pimg]', v).forEach((b) => { b.onclick = async () => {
      try { const r = await api(`/purchases/${b.dataset.pimg}/proof${adm ? '?' + zq() : ''}`); sheet(`<img src="${esc(r.proof)}" alt="Capture" style="width:100%;border-radius:12px">`); } catch (e) { oops(e); }
    }; });
    const wq = adm ? '?' + zq() : '';
    $$('[data-pok]', v).forEach((b) => { b.onclick = async () => {
      if (!await confirmSheet('Valider ce paiement ?', 'Tu as vérifié dans ton application (Wave, Orange Money…) que le paiement est bien arrivé. Le client reçoit son code tout de suite.', 'Oui, paiement reçu')) return;
      try { const r = await api(`/wave/${b.dataset.pok}${wq}`, { body: { action: 'ok', zone: S.zone } }); toast(r.code ? 'Validé ✓ code ' + r.code : 'Validé ✓'); } catch (e) { oops(e); }
      VIEWS.purchases(v);
    }; });
    $$('[data-pno]', v).forEach((b) => { b.onclick = async () => {
      const note = await promptSheet('Refuser ce paiement', 'Raison (le client la verra)', { value: 'Paiement non retrouvé sur notre compte.', ok: 'Refuser' });
      if (note === null) return;
      try { await api(`/wave/${b.dataset.pno}${wq}`, { body: { action: 'no', note, zone: S.zone } }); toast('Refusé'); } catch (e) { oops(e); }
      VIEWS.purchases(v);
    }; });
  };
  VIEWS.wave = async (v) => {
    const adm = S.role === 'admin', q = adm ? '?' + zq() : '';
    setTitle(adm ? 'Moyens de paiement' : 'Paiements par lien', adm ? zoneObj().name : S.me?.zone);
    const d = await api('/wave' + q);
    // le gérant choisit les moyens proposés aux clients (application Mon Wi-Fi et portail) et le numéro qui reçoit chacun
    const z = adm ? zoneObj() : null, PO = [['wave', 'Wave'], ['orange', 'Orange Money'], ['mtn', 'MTN MoMo'], ['moov', 'Moov Money']];
    const zo = z ? { orange: true, mtn: true, moov: true, wave: true, ...(z.pay_ops || {}) } : {}, zn = (z && z.pay_nums) || {};
    const hl = z ? await fetch('/api/health', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({})) : {};
    const opsCard = z ? `<details class="item" style="display:block;cursor:default" ${Object.keys(zn).length ? '' : 'open'}><summary style="font-weight:800;cursor:pointer;padding:4px 0">Moyens de paiement proposés aux clients</summary>
      <p class="note my-8">Coche ceux que les clients peuvent choisir, décoche pour les retirer. Mets le <b>numéro qui reçoit</b> l'argent : le client y envoie le montant, puis tu valides ici.</p>
      <p class="note" style="margin:8px 0;font-weight:700;color:${hl.wave === 'automatique' ? '#18876C' : 'inherit'}">${hl.wave === 'automatique' ? 'Wave : paiement confirmé automatiquement (le code s’affiche tout seul).' : 'Wave automatique : pas encore branché (clé API Wave à mettre sur Railway).'}</p>
      ${PO.map(([k, l]) => `<div style="display:flex;gap:10px;align-items:center;margin:8px 0"><label style="display:flex;gap:10px;align-items:center;font-weight:700;min-width:150px"><input type="checkbox" data-po="${k}" ${zo[k] ? 'checked' : ''} style="width:22px;height:22px"> ${l}</label>
        <input class="in" data-pn="${k}" value="${esc(zn[k] || '')}" placeholder="Numéro qui reçoit" inputmode="numeric" autocomplete="off" style="flex:1;min-width:0;margin:0"></div>`).join('')}
      <button class="btn mt-8" id="poSave">Enregistrer</button></details>` : '';
    v.innerHTML = `${back()}${opsCard}<p class="note">Ouvre <b>Wave Business</b>, <b>Orange Money</b>, <b>MTN MoMo</b> ou <b>Moov Money</b> et vérifie que le paiement est bien arrivé (montant, numéro, heure) <b>avant</b> de valider : une capture peut être truquée.</p>
      <div class="list">${d.list.map((p, i) => `<div class="item" style="align-items:flex-start;cursor:default">
        ${p.proof ? `<img src="${esc(p.proof)}" alt="Capture" data-img="${i}" style="width:74px;height:120px;object-fit:cover;border-radius:10px;flex:none;cursor:zoom-in">` : ''}
        <div class="tx"><b>${({ OM: '<i class="dot om"></i>Orange Money', MTN: '<i class="dot mtn"></i>MTN MoMo', MOOV: '<i class="dot moov"></i>Moov Money' })[p.method] || '<i class="dot wave"></i>Wave'} · ${esc(p.label)} · ${F(p.amount)}</b>
          <span>+${esc(p.phone)}${p.recharge ? ' · recharge' : ''}</span>
          <span style="white-space:normal">Demandé le ${dt(p.created_at)}${p.proof_at ? ' · capture le ' + dt(p.proof_at) : ' · sans capture : vérifie ce numéro'}</span>
          <span style="font-weight:700;white-space:normal">À retrouver dans ton application : ${F(p.amount)} reçus de +${esc(p.phone)} après ${new Date(p.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
          ${payHints(p).map((x) => `<span style="color:var(--bad,#C0392B);font-weight:700;white-space:normal">⚠ ${esc(x)}</span>`).join('')}
          <div style="display:flex;gap:8px;margin-top:10px"><button class="btn sm" data-ok="${p.id}">✓ Valider</button><button class="btn ghost sm" data-no="${p.id}">✕ Refuser</button></div></div></div>`).join('')
        || emptyBox('wallet', 'Aucun paiement à vérifier.')}</div>`;
    bindBack(v);
    if ($('#poSave', v)) $('#poSave', v).onclick = async () => {
      const pay_ops = {}, pay_nums = {};
      $$('[data-po]', v).forEach((c) => { pay_ops[c.dataset.po] = c.checked; });
      $$('[data-pn]', v).forEach((i) => { pay_nums[i.dataset.pn] = i.value.replace(/\D/g, ''); });
      if (!Object.values(pay_ops).some(Boolean)) return toast('Garde au moins un moyen de paiement.');
      const miss = PO.filter(([k]) => pay_ops[k] && !pay_nums[k] && !(k === 'wave' && z.wave_link)).map(([, l]) => l.slice(2).trim());
      try {
        await api('/zones/' + S.zone, { method: 'PATCH', body: { pay_ops, pay_nums } });
        z.pay_ops = pay_ops; z.pay_nums = Object.fromEntries(Object.entries(pay_nums).filter(([, x]) => x));
        toast(miss.length ? 'Enregistré ✓ Sans numéro : ' + miss.join(', ') + ' (lien de paiement ou CinetPay nécessaire)' : 'Enregistré ✓ visible tout de suite chez les clients');
      } catch (e) { oops(e); }
    };
    $$('[data-img]', v).forEach((im) => { im.onclick = () => sheet(`<img src="${esc(d.list[+im.dataset.img].proof)}" alt="Capture" style="width:100%;border-radius:12px">`); });
    $$('[data-ok]', v).forEach((b) => { b.onclick = async () => {
      if (!await confirmSheet('Valider ce paiement ?', 'Tu as vérifié dans Wave Business / Orange Money que le paiement est bien arrivé. Le client reçoit son code tout de suite.', 'Oui, paiement reçu')) return;
      try { const r = await api(`/wave/${b.dataset.ok}${q}`, { body: { action: 'ok', zone: S.zone } }); toast(r.code ? 'Validé ✓ code ' + r.code : 'Validé ✓'); render(); } catch (e) { oops(e); render(); }
    }; });
    $$('[data-no]', v).forEach((b) => { b.onclick = async () => {
      const note = await promptSheet('Refuser ce paiement', 'Raison (le client la verra)', { value: 'Paiement non retrouvé sur notre compte.', ok: 'Refuser' });
      if (note === null) return;
      try { await api(`/wave/${b.dataset.no}${q}`, { body: { action: 'no', note, zone: S.zone } }); toast('Refusé'); render(); } catch (e) { oops(e); render(); }
    }; });
  };
  // ---- conversation : pièces jointes (photo, PDF), messages vocaux
  const toData = (blob) => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(blob); });
  async function shrinkImg(file, max = 1600, q = 0.82) {
    // d'abord createImageBitmap (décode la photo réduite : peu de mémoire, même pour une photo de 50 Mpx)
    if (window.createImageBitmap) {
      try {
        const full = await createImageBitmap(file, { imageOrientation: 'from-image' });
        const k = Math.min(1, max / Math.max(full.width, full.height)), c = document.createElement('canvas');
        c.width = Math.round(full.width * k); c.height = Math.round(full.height * k); c.getContext('2d').drawImage(full, 0, 0, c.width, c.height); full.close?.();
        const out = c.toDataURL('image/jpeg', q); if (out.length > 1000) return out;
      } catch (e) { /* on essaie autrement */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error('IMG')); i.src = url; });
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', q);
    } finally { URL.revokeObjectURL(url); }
  }
  const kbs = (n) => n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' Mo' : Math.max(1, Math.round(n / 1024)) + ' Ko';
  const fileHtml = (f) => /^image\//.test(f.mime) ? `<a href="${esc(f.url)}" target="_blank" rel="noopener"><img class="att" loading="lazy" alt="Photo" src="${esc(f.url)}"></a>`
    : /^audio\//.test(f.mime) ? `<audio controls preload="metadata" src="${esc(f.url)}"></audio>`
    : `<a class="doc" href="${esc(f.url)}" target="_blank" rel="noopener">📄<span>${esc(f.name || 'Document')}<small>${kbs(f.size || 0)} · ouvrir</small></span></a>`;
  // demandes de paiement : doublons et indices de fraude (même capture, même numéro, même montant déjà validé)
  const payHints = (p) => {
    const hm = (x) => new Date(x).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const w = [];
    (p.same_proof || []).forEach((y) => w.push('Même capture déjà envoyée pour un autre achat (' + dt(y.at) + ', +' + y.phone + ', ' + ({ success: 'validé', paid_no_stock: 'validé', failed: 'refusé', cancelled: 'annulé', pending: 'en attente' }[y.status] || y.status) + ')'));
    if (p.near && p.near.length) w.push(p.near.length + ' paiement(s) de ' + p.amount + ' F déjà validé(s) à moins de 2 h (' + p.near.map((y) => hm(y.at) + ' +' + y.phone).join(', ') + ') : vérifie que ce sont des paiements différents dans ton application');
    if (p.same_phone > 0) w.push((p.same_phone + 1) + ' demandes de ce numéro en 24 h');
    return w;
  };
  async function openMsg(id, base = '/support') {
    const adm = S.role === 'admin', q = adm ? '?' + zq() : '', team = base === '/team';
    let d;
    try { d = await api(`${base}/${id}${q}`); } catch (e) { return oops(e); }
    const t = d.thread;
    const tel = String(t.phone || '').replace(/\D/g, '');
    const hm = (x) => new Date(x).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const dayOf = (x) => { const a = new Date(x), n = new Date(), y = new Date(Date.now() - 864e5);
      return a.toDateString() === n.toDateString() ? 'Aujourd’hui' : a.toDateString() === y.toDateString() ? 'Hier'
        : a.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }); };
    let pend = [];   // messages en cours d'envoi (affichés tout de suite, comme WhatsApp)
    // une bulle : nom de l'auteur (1re d'une série), texte, code à copier, heure et ✓✓ (bleus quand le client a lu)
    const bub = (m, first, seen) => {
      const me = !!m.from_admin, body = m.code ? m.body.replace(/^🎟️\s*/, '') : m.body, tag = { annonce: 'Annonce', credit: 'Crédit', ask: 'Demande de crédit' }[m.kind];
      return `<div class="bb${me ? ' me' : ''}${first ? ' first' : ''}${m.pend ? ' pend' : ''}">${tag ? `<div class="au">${tag}</div>` : me && first && !team ? `<div class="au">${esc(m.author || 'Gérant')}</div>` : ''}`
        + (m.file && ['image', 'voice', 'file'].includes(m.kind) ? '' : `<span class="tx">${esc(body)}</span>`)
        + (m.file ? fileHtml(m.file) : '')
        + (m.kind === 'payreq' && m.meta ? `<div class="payq">Le client voit un bouton « Payer ${F(m.meta.price)} » pour ${esc(m.meta.label)}.</div>` : '')
        + (m.kind === 'proof' && m.proof_dup ? '<div class="pst no">⚠ Cette capture a aussi été envoyée pour un autre achat</div>' : '')
        + (m.kind === 'proof' && m.pay_at ? `<div class="pst" style="color:var(--muted)">Achat demandé à ${new Date(m.pay_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} : le paiement doit dater d’après</div>` : '')
        + (m.kind === 'proof' ? (m.pay_status === 'pending' && adm && m.meta?.pay ? `<div class="pst wait">À vérifier sur ton compte ${esc({ WAVE: 'Wave', OM: 'Orange Money', MTN: 'MTN', MOOV: 'Moov' }[m.meta.method] || '')}</div><div class="pv"><button type="button" class="no" data-pv="no" data-pid="${esc(m.meta.pay)}">Refuser</button><button type="button" data-pv="ok" data-pid="${esc(m.meta.pay)}">✓ Valider</button></div>`
          : `<div class="pst ${m.pay_status === 'success' ? 'ok' : m.pay_status === 'failed' ? 'no' : 'wait'}">${m.pay_status === 'success' ? '✓ Paiement validé : le code est envoyé' : m.pay_status === 'failed' ? 'Paiement refusé' : 'En attente de vérification'}</div>`) : '')
        + (m.code ? `<div class="cd">${esc(m.code)}<button type="button" data-cp="${esc(m.code)}">Copier</button></div>` : '')
        + `<span class="mt">${m.pend ? '' : hm(m.created_at)}${me ? ` <span class="tk${seen ? ' seen' : ''}">${m.pend ? I('clock') : '✓✓'}</span>` : ''}</span></div>`;
    };
    const thread = (x) => {
      let out = '', day = '', prev = null;
      const all = x.msgs.concat(pend.map((p) => ({ ...p, from_admin: true, pend: true, created_at: new Date().toISOString() })));
      all.forEach((m) => {
        const dd = dayOf(m.created_at);
        if (dd !== day) { day = dd; prev = null; out += `<div class="ch-day"><span>${dd}</span></div>`; }
        const first = !prev || !!prev.from_admin !== !!m.from_admin || (m.from_admin && prev.author !== m.author) || !!m.kind !== !!prev.kind || new Date(m.created_at) - new Date(prev.created_at) > 10 * 60e3;
        out += bub(m, first, x.thread.seen); prev = m;
      });
      if (!all.length) out += '<div class="ch-sys">Aucun message.</div>';
      if (x.typing) out += '<div class="bb first"><span class="ch-typ"><i></i><i></i><i></i></span></div>';
      return out;
    };
    const sub = () => d.typing ? '<span class="typ">écrit…</span>'
      : team ? `<span>${esc(t.role || '')}${t.balance != null ? ' · solde ' + F(t.balance) : ''}</span>`
      : `<span>${t.phone ? '+' + esc(t.phone) : 'pas de numéro'}${t.login ? ' · ' + esc(t.login) : ''}${t.closed ? ' · terminée' : ''}</span>`;
    const layer = $('#sheet-layer');
    layer.innerHTML = `<div class="chat" role="dialog" aria-modal="true">
      <header class="ch-h"><button class="ch-ic" id="cb" aria-label="Retour"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg></button><div class="av">${esc((t.name || '?')[0].toUpperCase())}</div>
        <div class="ch-t"><b>${esc(t.name)}</b><div id="csub">${sub()}</div></div>
        ${tel ? `<a class="ch-ic" href="tel:+${tel}" aria-label="Appeler">${I('phone')}</a>` : ''}<button class="ch-ic" id="cm" aria-label="Menu">⋮</button></header>
      <div class="ch-menu" id="cmenu" hidden>
        ${team ? '' : `<button id="mclose">${t.closed ? 'Rouvrir la conversation' : 'Marquer comme terminée'}</button>`}
        ${tel ? `<a href="https://wa.me/${tel}" target="_blank" rel="noopener">Écrire sur WhatsApp</a><button id="ccopy">Copier le numéro</button>` : ''}
        <div style="padding:8px 18px;color:var(--muted);font-size:12.5px">Conversation ouverte ${dt(t.created_at)}</div></div>
      <div class="ch-body" id="mth">${thread(d)}</div>
      <button class="ch-down" id="cdown" hidden aria-label="Derniers messages">⌄</button>
      <div id="mplus" class="ch-plus" hidden></div>
      <form class="ch-bar" id="cform"><div class="ch-in"><button type="button" class="ch-ic" id="mpb" title="${team ? 'Crédit' : 'Vendre un forfait, envoyer un code'}">+</button>
        <textarea id="mrep" rows="1" maxlength="1000" placeholder="Message" enterkeyhint="send"></textarea>${team ? '' : `<button type="button" class="ch-ic" id="mclip" aria-label="Envoyer une photo ou un document"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.1 12.2 20.3a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/></svg></button><input type="file" id="mfile" accept="image/*,application/pdf" hidden>`}</div>
        <div class="ch-rec" id="mrec" hidden><i></i><b id="mrecT">0:00</b><button type="button" id="mrecX">Annuler</button></div>
        ${team ? '' : '<button type="button" class="ch-send" id="mmic" aria-label="Message vocal"><svg viewBox="0 0 24 24" fill="currentColor" style="margin:0"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-2.1A7 7 0 0 0 19 12z"/></svg></button>'}
        <button class="ch-send" id="msend" aria-label="Envoyer"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z"/></svg></button></form>
    </div>`;
    const el = $('.chat', layer), th = $('#mth', el), rep = $('#mrep', el), down = $('#cdown', el);
    const close = () => { layer.innerHTML = ''; };
    const alive = () => document.body.contains(el);
    // l'écran suit le clavier (comme WhatsApp) : en-tête et derniers messages restent visibles
    const vv = window.visualViewport;
    const fit = () => { if (!alive()) return vv && vv.removeEventListener('resize', fit);
      if (vv) { el.style.height = vv.height + 'px'; el.style.top = vv.offsetTop + 'px'; } if (atBottom) th.scrollTop = th.scrollHeight; };
    let atBottom = true, unseen = 0;
    if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }
    fit(); th.scrollTop = th.scrollHeight;
    th.addEventListener('scroll', () => { atBottom = th.scrollHeight - th.scrollTop - th.clientHeight < 60; if (atBottom) unseen = 0; down.hidden = atBottom; down.innerHTML = '⌄' + (unseen ? `<b>${unseen}</b>` : ''); });
    down.onclick = () => th.scrollTo({ top: th.scrollHeight, behavior: 'smooth' });
    const paint = () => { const n0 = th.querySelectorAll('.bb:not(.me)').length; th.innerHTML = thread(d); $('#csub', el).innerHTML = sub();
      const n1 = th.querySelectorAll('.bb:not(.me)').length;
      if (atBottom) th.scrollTop = th.scrollHeight; else if (n1 > n0) { unseen += n1 - n0; down.hidden = false; down.innerHTML = `⌄<b>${unseen}</b>`; } };
    $('#cb', el).onclick = close;
    const menu = $('#cmenu', el);
    $('#cm', el).onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
    el.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#cmenu')) menu.hidden = true;
      const c = e.target.closest('[data-cp]'); if (c) copy(c.dataset.cp); });
    if ($('#ccopy', el)) $('#ccopy', el).onclick = () => { copy('+' + tel); menu.hidden = true; };
    // temps réel : nouveaux messages, lecture (✓✓ bleus) et « écrit… » sans recharger
    (async () => {
      let st = d.st || '';
      while (alive()) {
        try {
          const n = await api(`${base}/${id}${q ? q + '&' : '?'}st=${encodeURIComponent(st)}`);
          if (!alive()) return;
          if (n.st !== st || n.typing !== d.typing || n.thread.seen !== d.thread.seen) { st = n.st; d = n; paint(); }
        } catch (e) { await new Promise((r) => setTimeout(r, 4000)); }
      }
    })();
    // zone de saisie : grandit avec le texte, bouton d'envoi rond, Entrée envoie sur ordinateur
    const grow = () => { rep.style.height = 'auto'; rep.style.height = Math.min(rep.scrollHeight, 132) + 'px'; };
    let typAt = 0;
    rep.addEventListener('input', () => {
      grow();
      if (!rep.value.trim() || Date.now() - typAt < 3000) return;
      if (team) return; typAt = Date.now(); api(`/support/${id}/typing`, { body: { zone: S.zone } }).catch(() => {});
    });
    const touch = matchMedia('(pointer: coarse)').matches;
    rep.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !touch) { e.preventDefault(); send(); } });
    async function send() {
      const body = rep.value.trim(); if (!body) { rep.focus(); return; }
      const p = { body, author: S.me?.name || (adm ? 'Gérant' : ''), k: Date.now() };
      pend.push(p); rep.value = ''; grow(); rep.focus(); atBottom = true; paint();
      try {
        await api(`${base}/${id}/reply`, { body: { body, zone: S.zone } });
        pend = pend.filter((x) => x !== p);
        const n = await api(`${base}/${id}${q}`).catch(() => null); if (n && alive()) d = n;
      } catch (e) { pend = pend.filter((x) => x !== p); if (!rep.value) rep.value = body; grow(); oops(e); }
      if (alive()) paint();
    }
    $('#cform', el).onsubmit = (e) => { e.preventDefault(); if (REC) { REC.mr.stop(); return; } send(); };
    // pièce jointe ou message vocal : affiché tout de suite, envoyé au serveur
    async function sendFile(data, extra, preview) {
      const p = { body: '', kind: extra.kind, file: preview, author: S.me?.name || (adm ? 'Gérant' : ''), k: Date.now() };
      pend.push(p); atBottom = true; paint();
      try {
        await api(`${base}/${id}/upload`, { body: { zone: S.zone, data, name: extra.name, dur: extra.dur } });
        pend = pend.filter((x) => x !== p);
        const n = await api(`${base}/${id}${q}`).catch(() => null); if (n && alive()) d = n;
      } catch (e) { pend = pend.filter((x) => x !== p); oops(e); }
      if (alive()) paint();
    }
    let REC = null;
    const mic = $('#mmic', el), sendB = $('#msend', el);
    const barMode = () => { if (!mic) return; const t = !!rep.value.trim(); sendB.hidden = !t && !REC; mic.hidden = t || !!REC; };
    if (!team) {
      rep.addEventListener('input', barMode); barMode();
      $('#mclip', el).onclick = () => $('#mfile', el).click();
      $('#mfile', el).onchange = async (e) => {
        const fl = e.target.files[0]; e.target.value = ''; if (!fl) return;
        try {
          if (/^image\//.test(fl.type)) { const data = await shrinkImg(fl); sendFile(data, { kind: 'image', name: fl.name }, { mime: 'image/jpeg', url: data }); }
          else if (fl.type === 'application/pdf') { if (fl.size > 5e6) return toast('Document trop lourd : 5 Mo au plus'); sendFile(await toData(fl), { kind: 'file', name: fl.name }, { mime: fl.type, name: fl.name, size: fl.size, url: '#' }); }
          else toast('Envoie une photo ou un PDF');
        } catch (x) { toast('Ce fichier ne peut pas être lu'); }
      };
      mic.onclick = async () => {
        if (!navigator.mediaDevices || !window.MediaRecorder) return toast('Ce téléphone ne permet pas les messages vocaux ici');
        let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (x) { return toast('Micro refusé : autorise le micro pour WiFi Pro'); }
        const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
        const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined), parts = [], t0 = Date.now();
        REC = { mr, cancel: false };
        mr.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
        mr.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          const cancel = REC.cancel, dur = Math.round((Date.now() - t0) / 1000);
          clearInterval(REC.timer); REC = null; $('#mrec', el).hidden = true; $('.ch-in', el).hidden = false; barMode();
          if (cancel || dur < 1) return;
          const blob = new Blob(parts, { type: (mr.mimeType || 'audio/webm').split(';')[0] });
          sendFile(await toData(blob), { kind: 'voice', dur }, { mime: blob.type, url: URL.createObjectURL(blob) });
        };
        mr.start(1000); $('.ch-in', el).hidden = true; $('#mrec', el).hidden = false; barMode();
        REC.timer = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); $('#mrecT', el).textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); if (s >= 180) mr.stop(); }, 250);
      };
      $('#mrecX', el).onclick = () => { if (REC) { REC.cancel = true; REC.mr.stop(); } };
      // capture de paiement : valider (le code part dans la conversation) ou refuser
      th.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-pv]'); if (!b) return;
        // la fenêtre de confirmation prend la place de la conversation : on la rouvre ensuite
        const yes = b.dataset.pv === 'no'
          ? await confirmSheet('Refuser ce paiement ?', 'Le client verra « Paiement refusé ». Fais-le seulement si l’argent n’est pas arrivé sur ton compte.', 'Refuser', true)
          : await confirmSheet('Valider ce paiement ?', 'Vérifie d’abord que l’argent est bien arrivé sur ton compte. Le code part aussitôt dans la conversation.', 'Valider');
        if (yes) try {
          const r = await api(`/wave/${b.dataset.pid}`, { body: { zone: S.zone, action: b.dataset.pv } });
          toast(b.dataset.pv === 'ok' ? (r.code ? 'Validé ✓ code ' + r.code + ' envoyé' : 'Validé ✓') : 'Paiement refusé');
        } catch (x) { oops(x); }
        if (!alive()) return openMsg(id, base);
        const n = await api(`${base}/${id}${q}`).catch(() => null); if (n && alive()) { d = n; paint(); }
      });
    }
    $('#msend', el).addEventListener('mousedown', (e) => e.preventDefault());   // le clavier reste ouvert
    if (!team) $('#mclose', el).onclick = async () => {
      try { await api(`/support/${id}`, { method: 'PATCH', body: { closed: !t.closed, zone: S.zone } }); close(); toast(t.closed ? 'Conversation rouverte' : 'Conversation terminée ✓'); render(); } catch (e) { oops(e); }
    };
    if (team) {
      const box = $('#mplus', el);
      const form = () => {
        box.innerHTML = t.boss
          ? `<b>Envoyer du crédit à ${esc(t.name)}</b><div class="note">Solde actuel : ${F(t.balance || 0)}${adm ? '' : ' · pris sur ton solde'}. Un montant négatif le reprend.</div>
            <input class="in mt-8" id="tca" type="number" inputmode="numeric" placeholder="Montant en F">
            ${adm ? '<input class="in mt-8" id="tcn" maxlength="120" placeholder="Note (facultatif) : ex. payé en espèces">' : ''}
            <div class="grid2 mt-8"><button class="btn ghost" data-tx>Fermer</button><button class="btn" id="tcg">Envoyer</button></div>`
          : `<b>Demander du crédit</b><div class="note">Ta demande arrive dans la conversation avec ${esc(t.name)}.</div>
            <input class="in mt-8" id="tca" type="number" inputmode="numeric" placeholder="Montant en F">
            <div class="grid2 mt-8"><button class="btn ghost" data-tx>Fermer</button><button class="btn" id="tcg">Demander</button></div>`;
        $('[data-tx]', box).onclick = () => { box.hidden = true; };
        let armed = false;
        $('#tcg', box).onclick = async () => {
          const amount = Math.round(Number($('#tca', box).value)); if (!amount) return;
          const go = $('#tcg', box);
          if (t.boss && !armed) { armed = true; go.textContent = amount > 0 ? `Confirmer : ${F(amount)}` : `Confirmer la reprise de ${F(-amount)}`; return; }
          go.disabled = true;
          try {
            if (t.boss) {
              const r = await api(`/team/${id}/credit`, { body: { zone: S.zone, amount, note: adm ? $('#tcn', box).value : undefined } });
              t.balance = r.balance; toast(`Crédit envoyé · solde de ${t.name} : ${F(r.balance)}`);
              if (!adm) loadMe().catch(() => {});
            } else {
              await api(`/team/${id}/reply`, { body: { zone: S.zone, body: `Je demande ${F(amount)} de crédit.`, kind: 'ask' } });
            }
            box.hidden = true;
            const n = await api(`/team/${id}${q}`).catch(() => null); if (n && alive()) { d = n; paint(); }
          } catch (e) { oops(e); go.disabled = false; armed = false; go.textContent = t.boss ? 'Envoyer' : 'Demander'; }
        };
      };
      $('#mpb', el).onclick = () => { box.hidden = !box.hidden; if (!box.hidden) { form(); if (atBottom) th.scrollTop = th.scrollHeight; } };
    } else {
      // ---- bouton « + » (comme WhatsApp) : vendre un forfait au client (vente enregistrée, code envoyé dans sa conversation)
      const box = $('#mplus', el);
      const tile = (k, ic, l) => `<button class="btn ghost tile" data-pm="${k}">${I(ic)}${l}</button>`;
      const menu = () => { box.innerHTML = `<div class="grid3">${tile('pay', 'wallet', 'Lien de paiement')}${tile('sell', 'ticket', 'Vendre un forfait')}${tile('code', 'key', 'Code déjà vendu')}${tile('x', 'close', 'Fermer')}</div>`; };
      // demande de paiement : le client reçoit une carte « Payer » avec le prix et le détail du forfait
      const payView = async () => {
        const plans = adm ? ((await api(`/stats?${zq()}&days=1`).catch(() => ({}))).stock || []).filter((x) => x.active)
          : ((await loadMe()).offers || []).map((o) => ({ ...o, free: o.stock }));
        box.innerHTML = `<b>Envoyer un lien de paiement à ${esc(t.name)}</b><div class="note">Il reçoit un bouton « Payer » avec le prix et le détail du forfait. Il paie avec son téléphone : <b>avec Wave automatique, le paiement est vérifié tout seul et son code arrive dans la conversation</b>. Sinon, sa capture arrive ici pour être validée.</div>
          <div class="offers my-8">${plans.map((o) => `<button class="offer" data-pq="${o.id}" ${o.free > 0 ? '' : 'disabled'}><b>${esc(o.label)}</b><div class="px">${F(o.price)}</div><small>${o.free > 0 ? (adm ? N(o.free) + ' en stock' : 'disponible') : 'épuisé'}</small></button>`).join('') || '<p class="note">Aucun forfait en vente.</p>'}</div>
          <button class="btn ghost" data-pm="menu">Retour</button>`;
        $('.offers', box).onclick = async (e) => {
          const b = e.target.closest('[data-pq]'); if (!b || b.disabled) return;
          b.disabled = true;
          try { await api(`/support/${id}/payreq`, { body: { zone: S.zone, pricingId: +b.dataset.pq } }); box.hidden = true; toast('Lien de paiement envoyé ✓');
            const n = await api(`${base}/${id}${q}`).catch(() => null); if (n && alive()) { d = n; paint(); } }
          catch (x) { oops(x); b.disabled = false; }
        };
      };
      const sellView = async () => {
        let plans = [];
        if (adm) plans = ((await api(`/stats?${zq()}&days=1`).catch(() => ({}))).stock || []).filter((x) => x.active).map((x) => ({ ...x, stock: x.free }));
        else { const me = await loadMe(); if (!me.perms?.sell) { box.innerHTML = `<p class="note">Le gérant ne t'a pas donné le droit de vendre des codes.</p>`; return; } plans = me.offers; }
        let chosen = null, armed = false;
        box.innerHTML = `<b>Vendre un forfait à ${esc(t.name)}</b><div class="note">${adm ? 'La vente est enregistrée' : 'Le prix coûtant est débité de ton solde'} et le code arrive dans sa conversation Mon Wi-Fi.</div>
          <div class="offers my-8">${plans.map((o) => `<button class="offer" data-o="${o.id}" ${o.stock > 0 ? '' : 'disabled'}><b>${esc(o.label)}</b><div class="px">${F(o.price)}</div>${adm ? `<small>${o.stock > 0 ? N(o.stock) + ' en stock' : 'épuisé'}</small>` : ''}${o.cost != null ? `<small>tu paies ${F(o.cost)}${o.stock > 0 ? '' : ' · épuisé'}</small>` : ''}</button>`).join('') || '<p class="note">Aucun forfait.</p>'}</div>
          ${adm ? '<select class="in" id="mpm"><option value="ESPECES">Payé en espèces</option><option value="MOMO_DIRECT">Mobile Money reçu</option></select>' : ''}
          <div class="grid2 mt-8"><button class="btn ghost" data-pm="menu">Retour</button><button class="btn" id="mps" disabled>Choisis un forfait</button></div>`;
        const go = $('#mps', box);
        $('.offers', box).onclick = (e) => { const b = e.target.closest('[data-o]'); if (!b || b.disabled) return;
          $$('.offer', box).forEach((x) => x.classList.toggle('sel', x === b)); chosen = plans.find((o) => String(o.id) === b.dataset.o); armed = false;
          go.disabled = false; go.textContent = `Vendre « ${chosen.label} »`; };
        go.onclick = async () => {
          if (!chosen) return;
          if (!armed) { armed = true; go.textContent = adm ? `Confirmer : ${F(chosen.price)} encaissés` : `Confirmer : ${F(chosen.cost)} débités`; return; }
          go.disabled = true; go.textContent = 'Vente…';
          try {
            const r = await api(`/support/${id}/sell`, { body: { zone: S.zone, pricingId: chosen.id, method: adm ? $('#mpm', box).value : undefined } });
            box.hidden = true; toast(`Vendu ✓ code ${r.code} envoyé${r.balance != null ? ' · solde ' + F(r.balance) : ''}`);
            if (!adm) loadMe().catch(() => {});
          } catch (e) { oops(e); go.disabled = false; armed = false; go.textContent = `Vendre « ${chosen.label} »`; }
        };
      };
      const codeView = () => {
        box.innerHTML = `<b>Envoyer un code déjà vendu</b><input class="in" id="mpc" placeholder="Code du ticket" autocapitalize="characters" style="text-transform:uppercase;margin-top:8px">
          <div class="grid2 mt-8"><button class="btn ghost" data-pm="menu">Retour</button><button class="btn" id="mpcs">Envoyer</button></div>`;
        $('#mpcs', box).onclick = async () => {
          const code = $('#mpc', box).value.trim(); if (!code) return;
          try { await api('/support/send-code', { body: { zone: S.zone, thread: id, code } }); box.hidden = true; toast('Code envoyé ✓'); } catch (e) { oops(e); }
        };
      };
      $('#mpb', el).onclick = () => { box.hidden = !box.hidden; if (!box.hidden) { menu(); if (atBottom) th.scrollTop = th.scrollHeight; } };
      box.addEventListener('click', (e) => { const b = e.target.closest('[data-pm]'); if (!b) return;
        const k = b.dataset.pm; if (k === 'x') box.hidden = true; else if (k === 'menu') menu(); else if (k === 'sell') sellView().catch(oops); else if (k === 'code') codeView(); else if (k === 'pay') payView().catch(oops); });
    }
  }

  VIEWS.rmoves = async (v) => {
    setTitle('Mon solde', S.me?.name);
    const m = await api('/moves');
    const K = { credit: 'Solde rechargé', retrait: 'Retrait', vente: 'Vente', recharge: 'Recharge compte', apport: 'Commission : client apporté (QR code)', commission: 'Part sur une vente de ton équipe', zone: 'Commission sur une vente de la zone', transfert: 'Transfert', reprise: 'Reprise' };
    v.innerHTML = `${back()}<div class="list">${m.map((x) => x.kind === 'wave'
      ? `<div class="item" data-info="1"><div class="tx"><b>Vente payée par Wave</b><span>${dt(x.created_at)} · ${esc(x.note || '')}${x.code ? ' · code ' + esc(x.code) : ''}</span></div>
        <div class="rt"><b>${F(x.paid)} par Wave</b><span class="note" style="color:var(--ok)">+${F(x.earned)} gagnés · solde inchangé</span></div></div>`
      : `<div class="item" data-info="1"><div class="tx"><b>${K[x.kind] || esc(x.kind)}</b><span>${dt(x.created_at)} ${x.note ? '· ' + esc(x.note) : ''}</span></div>
      <div class="rt"><b style="color:${x.amount > 0 ? 'var(--ok)' : 'inherit'}">${x.amount > 0 ? '+' : ''}${F(x.amount)}</b><span class="note">solde ${F(x.balance_after)}</span></div></div>`).join('') || emptyBox('wallet', 'Aucun mouvement.')}</div>`;
    bindBack(v);
  };
  VIEWS.rsubs = async (v) => {
    const d = await api('/subs');
    setTitle(d.manager ? 'Mon équipe' : 'Mes revendeurs', S.me?.name);
    const my = S.me?.perms || {};
    const PL = { sell: 'Vendre', recharge: 'Recharger', create_accounts: 'Créer des comptes', stats: 'Statistiques', codes: 'Voir ses codes', suspend: 'Suspendre ses codes', phones: 'Voir les numéros' };
    const boxes = (p) => Object.entries(PL).filter(([k]) => my[k]).map(([k, l]) => `<label style="display:flex;gap:10px;align-items:center;padding:6px 0"><input type="checkbox" data-pk="${k}" ${p[k] ? 'checked' : ''} class="ic-20"> ${l}</label>`).join('');
    v.innerHTML = `${back()}<p class="note">${d.manager ? `Ta commission : ${d.my_pct} % sur toutes les ventes de la zone (30 jours : ${F(d.zone_share)} sur les ventes en ligne et au comptoir). Sur les ventes de ton équipe, tu gardes la différence avec leur commission.`
      : `Ta commission : ${d.my_pct} %. Sur chaque vente d'un de tes revendeurs, tu gagnes la différence avec sa commission.`}</p>
      <button class="btn mb-12" id="nd">${I('plus')} ${d.manager ? 'Nouveau grossiste ou revendeur' : 'Nouveau revendeur'}</button>
      <div class="list">${d.rows.length ? d.rows.map((x, i) => `<div class="item" data-i="${i}"><div class="av">${esc(x.name[0].toUpperCase())}</div><div class="tx"><b>${esc(x.name)} ${x.active ? '' : '<span class="badge b-bad">suspendu</span>'}</b>
        <span>${x.perms?.subs ? 'grossiste · ' : ''}${esc(x.login)} · ${x.commission_pct} % · 30 j ${F(x.month)} · ta part +${F(x.my_share)}</span></div><div class="rt"><b>${F(x.balance)}</b><span class="note">solde</span></div></div>`).join('') : emptyBox('store', 'Personne dans ton équipe pour l\'instant.')}</div>`;
    bindBack(v);
    $('#nd', v).onclick = () => sheet(`<h2>${d.manager ? 'Nouveau grossiste ou revendeur' : 'Nouveau revendeur'}</h2>
      ${d.manager ? '<label class="f">Niveau</label><select class="in" id="dl"><option value="0">Revendeur — vend lui-même</option><option value="1">Grossiste — crée ses propres revendeurs</option></select>' : ''}
      <label class="f">Nom</label><input class="in" id="dn"><label class="f">Téléphone</label><input class="in" id="dp" type="tel" inputmode="tel">
      <label class="f">Sa commission (%) — au plus ${d.my_pct} %</label><input class="in" id="dc" type="number" inputmode="decimal" value="${Math.min(10, d.my_pct)}">
      <label class="f">Ce qu'il peut faire</label><div>${boxes({ sell: true, recharge: true, stats: true, codes: true, phones: true })}</div>
      <div class="stack"><button class="btn" id="dg">Créer</button></div><div id="dr"></div>`, (el) => {
      $('#dg', el).onclick = async () => {
        const perms = {}; $$('[data-pk]', el).forEach((c) => { perms[c.dataset.pk] = c.checked; });
        if (d.manager) perms.subs = $('#dl', el).value === '1';
        try { const r = await api('/subs', { body: { name: $('#dn', el).value, phone: $('#dp', el).value, commission: $('#dc', el).value, perms } });
          const msg = `Ton accès WiFi Pro : identifiant ${r.login}, mot de passe ${r.password}`;
          $('#dr', el).innerHTML = `<div class="card mt-12 tone-ok tc"><div class="bigcode code fs-22">${esc(r.login)}</div><div>Mot de passe : <b class="code">${esc(r.password)}</b></div>
            <div class="grid2 mt-10"><button class="btn soft" id="c">Copier</button><button class="btn wa" id="w">WhatsApp</button></div></div>`;
          $('#c', el).onclick = () => copy(msg); $('#w', el).onclick = () => waAsk(msg); VIEWS.rsubs(v);
        } catch (x) { oops(x); }
      };
    });
    $('.list', v).onclick = (e) => {
      const it = e.target.closest('[data-i]'); if (!it) return;
      const x = d.rows[+it.dataset.i];
      sheet(`<h2>${esc(x.name)}</h2><div class="sub">${esc(x.login)} · solde ${F(x.balance)} · aujourd'hui ${F(x.today)}</div>
        <label class="f">Transférer de ton solde (négatif = reprendre)</label><input class="in" id="ta" type="number" inputmode="numeric" placeholder="Ex : 5000">
        <button class="btn mt-10" data-t>${I('wallet')} Transférer</button>
        <label class="f">Ses droits</label><div>${boxes(x.perms)}</div>
        <label class="f">Sa commission (%)</label><input class="in" id="tc" type="number" inputmode="decimal" value="${x.commission_pct}">
        <div class="stack"><button class="btn soft" data-s>Enregistrer droits et commission</button><button class="btn ghost" data-p>Nouveau mot de passe</button>
          <button class="btn ${x.active ? 'danger' : 'soft'}" data-a>${x.active ? 'Suspendre' : 'Réactiver'}</button></div>`, (el, close) => {
        $('[data-t]', el).onclick = async () => { const a = parseInt($('#ta', el).value, 10); if (!a) return toast('Entre un montant', true);
          try { await api(`/subs/${x.id}/credit`, { body: { amount: a } }); close(); toast('Transfert fait ✓'); loadMe(); VIEWS.rsubs(v); } catch (er) { oops(er); } };
        $('[data-s]', el).onclick = async () => { const perms = {}; $$('[data-pk]', el).forEach((c) => { perms[c.dataset.pk] = c.checked; });
          try { await api(`/subs/${x.id}`, { body: { perms, commission: $('#tc', el).value } }); close(); toast('Enregistré ✓'); VIEWS.rsubs(v); } catch (er) { oops(er); } };
        $('[data-p]', el).onclick = async () => { try { const r = await api(`/subs/${x.id}`, { body: { new_password: true } }); close(); sheet(`<h2>Nouveau mot de passe</h2><div class="bigcode code">${esc(r.password)}</div>`); } catch (er) { oops(er); } };
        $('[data-a]', el).onclick = async () => { try { await api(`/subs/${x.id}`, { body: { active: !x.active } }); close(); toast('Enregistré ✓'); VIEWS.rsubs(v); } catch (er) { oops(er); } };
      });
    };
  };

  // ====================================================================== DÉMARRAGE
  async function start() {
    if (!S.token) return showLogin();
    if (S.role === 'reseller') { try { await loadMe(); } catch (e) { if (e.message !== '401') showLogin(e.message); return; } }
    shell();
    const saved = store.get('wp_view');
    S.view = NAV[S.role].some(([k]) => k === saved) && (S.role === 'admin' || allowedR(saved)) ? saved : (S.role === 'admin' ? 'home' : NAV.reseller.find(([k]) => allowedR(k))[0]);
    if (S.role === 'admin') await loadZones().catch(oops);
    render();
    clearInterval(S.timer);
    S.timer = setInterval(() => { if (!document.hidden && !$('#sheet-layer').innerHTML && S.view === 'home' && !S.sub) render(true); }, 10_000);
    if (store.get(PIN_KEY)) lockScreen(); else setPin(true);
    setTimeout(wsResume, 800);
    if (S.role === 'admin') alertsAuto();
  }
  // ---------- alertes de vente (application Android) : service qui sonne à chaque vente, même application fermée
  function ALERTS() { return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WZAlerts; }
  async function alertsOn() {
    const P = ALERTS(); if (!P) throw new Error('Mets à jour l’application WiFi Pro (version 1.9) pour recevoir les alertes sonores.');
    const { token } = await api('/alerts/device', { body: {} });
    store.set('wp_alerts_off', null);
    return P.enable({ token });
  }
  async function alertsOff() {
    const P = ALERTS(); store.set('wp_alerts_off', '1');
    if (P) await P.disable().catch(() => {});
  }
  // gérant : activées d'office sur son téléphone (sauf s'il les a coupées)
  async function alertsAuto() {
    const P = ALERTS(); if (!P || store.get('wp_alerts_off')) return;
    try { const st = await P.status(); if (!st.enabled) await alertsOn(); } catch (e) {}
  }
  VIEWS.salealerts = async (v) => {
    setTitle('Alertes de vente', zoneObj().name);
    const P = ALERTS();
    const st = P ? await P.status().catch(() => ({})) : null;
    v.innerHTML = `<div class="card"><h3>${I('bell')} Sonnerie à chaque vente</h3>
      <p class="muted" style="margin-top:0">Ton téléphone sonne et vibre à chaque vente (Wave, Orange, MTN, Moov, tickets papier, vendeurs) et quand un client attend son ticket,
        <b>même quand WiFi Pro est fermée</b>. Une petite notification « Alertes de vente actives » reste dans la barre du haut : c’est elle qui garde l’écoute allumée.</p>
      ${!P ? '<p class="err">Cette fonction demande l’application WiFi Pro 1.9 (Plus → Mise à jour), pas le navigateur.</p>'
        : `<p><b>État :</b> ${st.enabled ? '<span style="color:#1e8e5a">activées</span>' : 'coupées'}${st.enabled && !st.notifications ? ' · <span class="err">notifications refusées : autorise-les dans les réglages Android de WiFi Pro</span>' : ''}</p>
        <button class="btn" id="alT">${st.enabled ? 'Couper les alertes' : 'Activer les alertes'}</button>`}
      <p class="muted small" style="margin-top:12px">Si les alertes s’arrêtent au bout d’un moment : Réglages Android → Applications → WiFi Pro → Batterie → <b>Non restreinte</b>.
        Pour changer la sonnerie : Réglages Android → Notifications → WiFi Pro → « Ventes et paiements ».</p></div>`;
    if ($('#alT', v)) $('#alT', v).onclick = async () => {
      try { if (st.enabled) { await alertsOff(); toast('Alertes coupées'); } else { await alertsOn(); toast('Alertes activées ✓'); } VIEWS.salealerts(v); }
      catch (e) { oops(e); }
    };
  };
  // bouton « retour » d'Android : ferme la feuille ouverte, puis revient au menu
  // Bouton « retour » : ferme la fenêtre ouverte, puis revient à l'écran précédent (sous-menu -> Plus -> accueil).
  // Renvoie false quand il n'y a plus rien à fermer (l'application passe alors en arrière-plan).
  const stack = [];   // écrans visités, pour revenir en arrière
  const goRaw = go;
  go = function (v, sub) { if (S.view && (S.view !== v || S.sub !== (sub || null))) stack.push([S.view, S.sub]); if (stack.length > 30) stack.shift(); goRaw(v, sub); };
  function navBack() {
    if ($('.lock')) return true;                                   // écran verrouillé : on ne fait rien
    if ($('[data-wwait]')) { toast('Attends ton code : il s\'affiche ici tout seul.'); return true; }   // attente d'un paiement Wave : pas de fausse manœuvre
    if ($('#sheet-layer').innerHTML) { $('#sheet-layer').innerHTML = ''; return true; }
    if (!S.token) return false;                                    // écran de connexion
    const prev = stack.pop();
    if (prev) { goRaw(prev[0], prev[1]); return true; }
    const home = S.role === 'admin' ? 'home' : (NAV.reseller.find(([k]) => allowedR(k)) || ['sell'])[0];
    if (S.sub) { goRaw('more'); return true; }
    if (S.view !== home) { goRaw(home); return true; }
    return false;
  }
  window.__wpBack = navBack;
  const capApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (capApp && capApp.addListener) {
    // application Android : le bouton retour arrive ici (module @capacitor/app)
    let lastBack = 0;
    capApp.addListener('backButton', () => {
      if (navBack()) return;
      if (Date.now() - lastBack < 2200) { capApp.minimizeApp ? capApp.minimizeApp() : capApp.exitApp(); return; }
      lastBack = Date.now(); toast('Appuie encore sur retour pour quitter');
    });
  } else {
    // navigateur : un faux historique permet d'intercepter « retour »
    window.addEventListener('popstate', () => { if (navBack()) history.pushState(null, ''); });
    history.pushState(null, '');
  }
  start();
})();
