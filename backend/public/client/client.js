/* Mon Wi-Fi — application client (Android : APK ; iPhone et autres : application web installée sur l'écran d'accueil).
   Tout passe par ce serveur : l'application marche même sans forfait sur le Wi-Fi de la zone (adresse autorisée avant connexion). */
'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LS = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} } };
const q = new URLSearchParams(location.search);
if (q.get('zone')) LS.set('mwZone', q.get('zone'));
if (q.get('paid')) { sessionStorage.setItem('mwPaid', q.get('paid')); }
if (q.get('zone') || q.get('paid')) history.replaceState(null, '', location.pathname);
let TOKEN = LS.get('mwToken'), ME = null, ZONE = null, FEED = null, TAB = 'home', timer = null;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isApp = !!window.Capacitor || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// ---------- formats
function dhm(s) {
  s = Math.max(0, Math.round(s || 0));
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d ? `${d} j${h ? ' ' + h + ' h' : ''}` : h ? `${h} h${m ? ' ' + String(m).padStart(2, '0') : ''}` : `${m} min`;
}
function bytes(b) {
  b = Number(b) || 0;
  return b >= 1073741824 ? (b / 1073741824).toFixed(b >= 10737418240 ? 0 : 1).replace('.', ',') + ' Go'
    : b >= 1048576 ? Math.round(b / 1048576) + ' Mo' : Math.round(b / 1024) + ' Ko';
}
const mo = (m) => m >= 1024 ? String(+(m / 1024).toFixed(1)).replace('.', ',') + ' Go' : m + ' Mo';
const F = (n) => Number(n || 0).toLocaleString('fr-FR') + ' F';
function dt(d) {
  if (!d) return '';
  const x = new Date(d), now = new Date(), t = x.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const day = (a) => a.toDateString();
  if (day(x) === day(now)) return "aujourd'hui à " + t;
  const tm = new Date(now); tm.setDate(now.getDate() + 1); if (day(x) === day(tm)) return 'demain à ' + t;
  const ye = new Date(now); ye.setDate(now.getDate() - 1); if (day(x) === day(ye)) return 'hier à ' + t;
  return x.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }) + ' à ' + t;
}
const durTxt = (u) => { const m = /^(\d+)([hdw])$/.exec(u || ''); if (!m) return u || ''; const n = +m[1];
  return m[2] === 'h' ? n + (n > 1 ? ' heures' : ' heure') : m[2] === 'd' ? n + (n > 1 ? ' jours' : ' jour') : n + ' sem.'; };
function toast(t) { const e = $('toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { e.hidden = true; }, 2600); }

// ---------- serveur
async function api(path, opt = {}) {
  const r = await fetch('/api' + path, { ...opt, headers: { 'Content-Type': 'application/json', ...(TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}), ...(opt.headers || {}) } });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && TOKEN && !path.startsWith('/client/login')) { logout(true); throw new Error(d.error || 'Session expirée'); }
  if (!r.ok) throw new Error(d.error || 'Connexion impossible. Réessaie.');
  return d;
}

// ---------- couleurs de la zone (les mêmes que son portail)
function mix(hex, p) {   // éclaircit une couleur (#RRGGBB) de p (0..1)
  const n = parseInt(hex.slice(1), 16), c = [n >> 16, n >> 8 & 255, n & 255].map((v) => Math.round(v + (255 - v) * p));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
function theme(z) {
  if (!z) return;
  const H = /^#[0-9a-f]{6}$/i, r = document.documentElement.style;
  if (H.test(z.color || '')) { r.setProperty('--brand', z.color); r.setProperty('--brand2', mix(z.color, .28)); document.querySelector('meta[name=theme-color]').content = z.color; }
  if (H.test(z.accent || '')) r.setProperty('--accent', z.accent);
}

// ---------- connexion
let LT = 'acct';
document.querySelectorAll('[data-lt]').forEach((b) => { b.onclick = () => {
  LT = b.dataset.lt; document.querySelectorAll('[data-lt]').forEach((x) => x.classList.toggle('on', x === b));
  $('lAcct').hidden = LT !== 'acct'; $('lCode').hidden = LT !== 'code'; $('lErr').hidden = true;
  setTimeout(() => (LT === 'acct' ? $('lLogin') : $('lCodeIn')).focus(), 50);
}; });
$('lEye').onclick = () => { $('lPass').type = $('lPass').type === 'password' ? 'text' : 'password'; };
$('lCodeIn').addEventListener('input', () => { $('lCodeIn').value = $('lCodeIn').value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('lForm').onsubmit = async (e) => {
  e.preventDefault();
  $('lErr').hidden = true; $('lGo').disabled = true; $('lGo').textContent = 'Connexion…';
  try {
    const body = LT === 'code' ? { code: $('lCodeIn').value } : { login: $('lLogin').value, password: $('lPass').value, zone: LS.get('mwZone') || undefined };
    const r = await api('/client/login', { method: 'POST', body: JSON.stringify(body) });
    TOKEN = r.token; LS.set('mwToken', TOKEN); if (LT === 'acct') LS.set('mwLogin', $('lLogin').value.trim());
    $('lPass').value = ''; $('lCodeIn').value = '';
    await start();
  } catch (err) { $('lErr').textContent = err.message; $('lErr').hidden = false; }
  $('lGo').disabled = false; $('lGo').textContent = 'Se connecter';
};
async function showLogin() {
  $('app').hidden = true; $('login').hidden = false;
  if (LS.get('mwLogin')) $('lLogin').value = LS.get('mwLogin');
  const zid = LS.get('mwZone');
  if (!zid) { $('lHelp').textContent = 'Ton identifiant et ton mot de passe te sont donnés par le gérant du Wi-Fi. Tu peux aussi entrer le code de ton ticket.'; return; }
  try {
    const d = await api('/zones/' + encodeURIComponent(zid));
    $('lZone').textContent = d.zone.name + (d.zone.locality ? ' · ' + d.zone.locality : '');
    const ph = String(d.zone.support_phone || '');
    $('lHelp').innerHTML = ph ? `Pas encore de compte ? Demande-le au gérant : <a class="link" href="tel:${esc(ph.replace(/\s/g, ''))}">${esc(ph)}</a>` : '';
  } catch (e) {}
}
function logout(expired) {
  if (TOKEN && !expired) fetch('/api/client/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN } }).catch(() => {});
  TOKEN = null; LS.set('mwToken', null); ME = null; FEED = null; clearInterval(timer);
  showLogin();
}

// ---------- application
async function start() {
  $('login').hidden = true; $('app').hidden = false;
  await refresh(true);
  clearInterval(timer); timer = setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  const paid = sessionStorage.getItem('mwPaid'); if (paid) { sessionStorage.removeItem('mwPaid'); paidSheet(paid); } else waveResume();
}
// code reçu dans « Écrire au gérant » : la page de discussion l'a enregistré, l'application le suit aussitôt
function tokenChanged() { const t = LS.get('mwToken'); if (t && t !== TOKEN) { TOKEN = t; ME = null; FEED = null; start(); return true; } return false; }
window.addEventListener('pageshow', tokenChanged);
document.addEventListener('visibilitychange', () => { if (document.hidden || tokenChanged()) return; if (TOKEN && ME) refresh(); });
async function refresh(full) {
  $('tRefresh').classList.add('spin');
  try {
    const [m, f] = await Promise.all([api('/client/me'), full || !FEED ? api('/client/feed') : Promise.resolve(FEED)]);
    ME = m.me; ZONE = m.zone; FEED = f; LS.set('mwZone', ZONE.id);
    theme(ZONE); render();
  } catch (e) { if (TOKEN) toast(e.message); }
  $('tRefresh').classList.remove('spin');
}
$('tRefresh').onclick = () => refresh(true);
function go(tab) {
  if (tab === 'data') { tab = 'home'; setTimeout(() => $('hData').scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }
  if (tab === 'help') tab = 'me';
  TAB = tab;
  ['home', 'promos', 'buy', 'me'].forEach((k) => { $('t-' + k).hidden = k !== tab; });
  document.querySelectorAll('.bar [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  if (tab !== 'home') scrollTo({ top: 0 });
  document.querySelectorAll('video').forEach((v) => { if (!v.closest('#t-' + tab)) v.pause(); });
}
document.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => go(b.dataset.tab); });
document.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });

function render() {
  const m = ME, z = ZONE, acct = m.kind === 'acct';
  const name = acct ? (m.name || m.login) : 'Code ' + m.code;
  $('tName').textContent = acct ? 'Bonjour ' + String(m.name || m.login).split(' ')[0] : 'Mon code Wi-Fi';
  $('tZone').textContent = z.name + (z.locality ? ' · ' + z.locality : '');
  $('tAv').innerHTML = z.logo ? `<img src="${esc(z.logo)}" alt="">` : esc((name || '?').trim()[0].toUpperCase());
  const s = m.sessions[0];
  $('hLive').hidden = !s;
  const foot = [];
  // ---- carte principale (comme un solde)
  if (acct) {
    $('hLbl').textContent = 'Temps restant';
    $('hBig').textContent = m.disabled ? 'Suspendu' : m.expired ? 'Expiré' : dhm(m.remaining_s);
    $('hSub').textContent = m.disabled ? 'Contacte le service client.' : m.expired ? 'Recharge ton compte pour te reconnecter.'
      : m.remaining_s <= 0 ? 'Plus de crédit : recharge ton compte.' : (m.plan ? m.plan + ' · ' : '') + (m.expires_at ? 'valable jusqu’' + dt(m.expires_at).replace(/^à /, 'à ') : 'démarre à ta prochaine connexion');
    const tot = m.credit_s > 0 ? m.credit_s : 1;
    $('hBar').style.width = Math.min(100, Math.round((m.expired ? m.credit_s : m.used_s) / tot * 100)) + '%';
    foot.push(`${dhm(m.used_s)} utilisé`);
    if (m.ext_s > 0) foot.push(`⏩ prolongé de ${dhm(m.ext_s)}`);
  } else {
    $('hLbl').textContent = 'Ton code ' + m.code;
    const left = s && s.left ? s.left : null;
    $('hBig').textContent = m.disabled ? 'Suspendu' : m.expired ? 'Expiré' : left != null ? dhm(left) : m.first_used_at ? m.plan : 'Prêt';
    $('hSub').textContent = m.disabled ? 'Contacte le service client.' : m.expired ? 'Ce code est terminé : achète un nouveau code.'
      : left != null ? 'restant sur ' + m.plan : m.first_used_at ? (m.expires_at ? 'valable jusqu’' + dt(m.expires_at) : '') : m.plan + ' · démarre à ta 1ʳᵉ connexion';
    $('hBar').style.width = left != null && m.uptime_s ? Math.min(100, Math.round((1 - left / m.uptime_s) * 100)) + '%' : m.expired ? '100%' : '0%';
  }
  if (m.rate_down_k) foot.push(`↓ ${String(+(m.rate_down_k / 1000).toFixed(1)).replace('.', ',')} Mb/s`);
  if (s) foot.push(`${bytes((s.dl || 0) + (s.ul || 0))} cette session`);
  $('hFoot').innerHTML = foot.map((x) => `<span>${esc(x)}</span>`).join('');
  // ---- message utile
  let note = '';
  if (acct && m.ext_min_mb && m.ext_h && !m.ext_at && !m.expired) note = `🎁 Si tu utilises moins de ${mo(m.ext_min_mb)} avant la fin de ton délai, il est prolongé de ${dhm(m.ext_h * 3600)} automatiquement.`;
  if (!isApp) note = (note ? note + '<br>' : '') + (isIOS ? '📲 Installe Mon Wi-Fi : touche le bouton Partager de Safari, puis « Sur l’écran d’accueil ».'
    : '📲 <a class="link" href="/client/MonWiFi.apk">Télécharge l’application Android</a> pour l’avoir toujours sous la main.');
  $('hNote').innerHTML = note; $('hNote').hidden = !note;
  // ---- données
  const limit = !acct && m.data_mb ? m.data_mb * 1048576 : acct && m.ext_min_mb ? m.ext_min_mb * 1048576 : 0;
  const max = Math.max(1, ...m.days.map((d) => d.b));
  const today = m.days.length ? m.days[m.days.length - 1].day : '';
  $('hData').innerHTML = `<h3>Mes données</h3>
    <div class="stat"><b>${bytes(m.data_b)}</b><small>${limit ? (acct ? 'seuil de prolongation ' : 'sur ') + bytes(limit) : acct ? 'depuis le début du délai' : 'utilisées avec ce code'}</small></div>
    ${limit ? `<div class="mbar"><div style="width:${Math.min(100, Math.round(m.data_b / limit * 100))}%"></div></div>` : ''}
    <div class="chart" aria-label="Données des 7 derniers jours">${m.days.map((d) => `<div class="${d.day === today ? 'today' : ''}" title="${bytes(d.b)}">
      <i style="height:${Math.max(4, Math.round(d.b / max * 70))}px"></i><span>${new Date(d.day + 'T12:00').toLocaleDateString('fr-FR', { weekday: 'narrow' })}</span></div>`).join('')}</div>`;
  // ---- recharges
  $('hPays').hidden = !(acct && m.payments.length);
  if (acct) $('hPays').innerHTML = `<h3>Mes recharges</h3>` + m.payments.slice(0, 5).map((p) => `<div class="pay"><div><b>${esc(p.label)}</b><small>${esc(dt(p.completed_at))}</small></div><b>${p.method === 'CODE' ? '🎟️ code' : F(p.amount)}</b></div>`).join('');
  $('hRedeem').hidden = $('bRedeem').hidden = !acct;
  renderFeed(); renderBuy(); renderMe();
}

// ---------- promos et produits (images et vidéos)
const seen = new Set();
function adHtml(a) {
  const vid = a.video_v ? `/api/ad/video/${a.id}?v=${encodeURIComponent(a.video_v)}` : '';
  const cta = a.link_kind === 'tel' ? `<a class="cta" href="tel:+${esc(a.link)}" data-adc="${a.id}">📞 Appeler</a>`
    : a.link_kind === 'whatsapp' ? `<a class="cta" href="https://wa.me/${esc(a.link)}?text=${encodeURIComponent('Bonjour, je vous contacte pour : ' + a.title)}" target="_blank" rel="noopener" data-adc="${a.id}">💬 WhatsApp</a>`
    : a.link_kind === 'url' ? `<a class="cta" href="${esc(a.link)}" target="_blank" rel="noopener" data-adc="${a.id}">Voir l’offre →</a>` : '';
  return `<article class="ad" data-ad="${a.id}"><div class="media">${vid
    ? `<video src="${vid}" poster="${esc(a.image)}" preload="none" playsinline webkit-playsinline controls controlslist="nodownload"></video>`
    : `<img src="${esc(a.image)}" alt="" loading="lazy">`}</div>
    <div class="body">${a.advertiser ? `<div class="by">${esc(a.advertiser)}</div>` : ''}<b>${esc(a.title)}</b>${a.text ? `<p>${esc(a.text)}</p>` : ''}${cta}</div></article>`;
}
function renderFeed() {
  const ads = FEED?.ads || [];
  $('hRail').innerHTML = ads.length ? ads.slice(0, 6).map(adHtml).join('') : '<div class="empty" style="flex:1">Aucune promo pour le moment.</div>';
  $('pList').innerHTML = ads.length ? ads.map(adHtml).join('') : '<div class="empty">Aucune promo pour le moment. Reviens bientôt !</div>';
  // statistiques de l'annonceur : vue (une fois par ouverture) et clic
  ads.forEach((a) => { if (!seen.has(a.id)) { seen.add(a.id); new Image().src = '/api/ad/ev?id=' + a.id; } });
}
document.addEventListener('click', (e) => { const c = e.target.closest('[data-adc]'); if (c) new Image().src = '/api/ad/ev?k=c&id=' + c.dataset.adc; });
document.addEventListener('play', (e) => { document.querySelectorAll('video').forEach((v) => { if (v !== e.target) v.pause(); }); }, true);

// ---------- acheter / recharger
const ICON = { smartphone: '📱', ordinateur: '💻', tv: '📺', famille: '👨‍👩‍👧' };
// Ajouter un code (ticket) à son compte : le forfait du code s'ajoute au crédit du compte
function redeemSheet(err, val) {
  sheet(`<h3>Ajouter un code à mon compte</h3>
    <p class="small muted">Entre le code d’un ticket acheté chez le gérant, un revendeur ou en ligne : son forfait s’ajoute à ton compte <b>${esc(ME.login)}</b>. Le code ne pourra plus servir seul ensuite.</p>
    <label for="rCode">Code du ticket</label>
    <input id="rCode" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20" placeholder="Ex. K7M2QX9A" value="${esc(val || '')}" style="text-transform:uppercase;letter-spacing:2px;font-weight:700">
    <p class="err" id="rErr" ${err ? '' : 'hidden'}>${esc(err || '')}</p>
    <button class="btn" id="rGo">Ajouter à mon compte</button>
    <button class="btn alt" type="button" id="rX" style="background:none">Annuler</button>`);
  $('rX').onclick = closeSheet;
  const go = async () => {
    const code = $('rCode').value.trim();
    if (code.replace(/[^A-Za-z0-9]/g, '').length < 4) { $('rErr').textContent = 'Entre le code du ticket.'; $('rErr').hidden = false; return; }
    $('rGo').disabled = true; $('rGo').textContent = 'Ajout…';
    try {
      const r = await api('/client/redeem', { method: 'POST', body: JSON.stringify({ code }) });
      sheet(`<div class="ok-ic">✓</div><h3 class="center">Forfait ajouté</h3><p class="center muted">${esc(r.label)} ajouté à ton compte.<br>Crédit restant : <b>${dhm(r.remaining_s)}</b></p><button class="btn" id="rOk">Super !</button>`);
      $('rOk').onclick = closeSheet; refresh();
    } catch (e) { redeemSheet(e.message || 'Ajout impossible, réessaie.', code); }
  };
  $('rGo').onclick = go;
  $('rCode').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  setTimeout(() => $('rCode')?.focus(), 50);
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-redeem]')) redeemSheet(); });
function renderBuy() {
  const acct = ME.kind === 'acct', offers = FEED?.offers || [];
  $('bTtl').textContent = acct ? 'Recharger mon compte' : 'Acheter un code';
  $('bLead').textContent = acct ? 'Le temps s’ajoute à ton crédit. Paie par Mobile Money, c’est immédiat.' : 'Paie par Mobile Money : ton nouveau code s’affiche tout de suite ici.';
  $('bList').innerHTML = offers.length ? offers.map((o) => `<button type="button" class="offer" data-offer="${o.id}" ${o.available || ZONE.support_phone ? '' : 'disabled'}>
      <span class="ic">${ICON[o.category] || '📶'}</span>
      <span class="tx"><b>${esc(o.label)}</b><small>${esc(durTxt(o.uptime))} · ${o.data_mb ? mo(o.data_mb) : 'illimité'} · ${String(+(o.rate_down_k / 1000).toFixed(1)).replace('.', ',')} Mb/s${o.shared_users > 1 ? ' · ' + o.shared_users + ' appareils' : ''}</small>
      ${acct && o.ext_min_mb && o.ext_h ? `<span class="tag">⏩ +${dhm(o.ext_h * 3600)} si moins de ${mo(o.ext_min_mb)}</span>` : ''}${o.available ? '' : '<span class="tag">épuisé en ligne · WhatsApp</span>'}</span>
      <span class="pr">${F(o.price)}</span></button>`).join('') : '<div class="empty">Aucun forfait en vente pour le moment.</div>';
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-offer]'); if (b) buySheet((FEED.offers || []).find((o) => String(o.id) === b.dataset.offer)); });
function sheet(html) { $('sheetBody').innerHTML = html; $('sheet').hidden = $('sheetBg').hidden = false; }
function closeSheet() { $('sheet').hidden = $('sheetBg').hidden = true; clearTimeout(paidSheet.t); }
$('sheetBg').onclick = closeSheet;
function waLink(text) { const n = String(ZONE.support_phone || '').replace(/\D/g, ''); if (n.length < 8) return ''; const intl = n.length <= 10 ? (ZONE.dial_code || '225') + n : n; return `https://wa.me/${intl}?text=${encodeURIComponent(text)}`; }
// Moyens de paiement (activés par le gérant). Orange, MTN et Moov : paiement CinetPay ; Wave : lien Wave Business + capture.
const OPS = [
  ['orange', 'Orange Money', '#FF7900', 'OM'], ['mtn', 'MTN MoMo', '#FFCB05', 'MTN'],
  ['moov', 'Moov Money', '#0066B3', 'MV'], ['wave', 'Wave', '#1DC8F1', 'W'],
];
function buySheet(o, op) {
  if (!o) return;
  const acct = ME.kind === 'acct', pay = ZONE.pay || { orange: true, mtn: true, moov: true, wave: false };
  const wa = waLink(`Bonjour, je veux ${acct ? 'recharger mon compte « ' + ME.login + ' » avec' : 'acheter'} le forfait Wi-Fi « ${o.label} » à ${F(o.price)} (${ZONE.name}). Merci !`);
  const phone = (acct && ME.phone ? String(ME.phone).replace(/^225(?=\d{10}$)/, '') : '') || LS.get('mwTel') || '';
  const lk = o.links || {};
  const ops = OPS.filter(([k]) => (k === 'wave' ? pay.wave || (pay.wave_on && lk.wave) : pay[k]));
  const byLink = (k) => k === 'wave' || (k === 'orange' && lk.orange);   // paiement par lien + capture
  const NAME = { wave: 'Wave', orange: 'Orange Money' }, COL = { wave: ['#1DC8F1', '#062a33'], orange: ['#FF7900', '#fff'] };
  if (!op) op = ops.find(([k]) => k === LS.get('mwOp')) ? LS.get('mwOp') : (ops[0] || [])[0];
  sheet(`<h3>${esc(o.label)} · ${F(o.price)}</h3>
    <p class="small muted">${esc(durTxt(o.uptime))} · ${o.data_mb ? mo(o.data_mb) : 'données illimitées'}${acct ? ' · ajouté à ton compte ' + esc(ME.login) : ' · nouveau code'}</p>
    ${o.available && ops.length ? `<label>Choisis ton moyen de paiement</label>
    <div class="ops">${ops.map(([k, n, c, t]) => `<button type="button" class="op ${k === op ? 'on' : ''}" data-op="${k}"><span class="opl" style="background:${c}">${t}</span>${n}</button>`).join('')}</div>
    <label for="sTel">${byLink(op) ? 'Ton numéro ' + NAME[op] : 'Numéro Mobile Money'}</label><input id="sTel" type="tel" inputmode="numeric" autocomplete="tel" placeholder="07 00 00 00 00" value="${esc(phone)}">
    <p class="err" id="sErr" hidden></p>
    ${byLink(op) ? `<p class="small muted" style="margin:10px 0 0">Ton application ${NAME[op]} s’ouvre avec le montant. Paie, puis reviens ici envoyer la capture du paiement : le gérant vérifie et ton ${acct ? 'crédit' : 'code'} s’affiche ici.</p>
      <button class="btn" id="sPay" style="background:${COL[op][0]};color:${COL[op][1]}">Payer ${F(o.price)} avec ${NAME[op]}</button>`
      : `<button class="btn" id="sPay">Payer ${F(o.price)}</button>`}`
    : o.available ? '<p class="note">Aucun moyen de paiement en ligne pour le moment : passe par WhatsApp, le gérant te répond.</p>'
    : '<p class="note">Épuisé en ligne pour le moment : passe par WhatsApp, le gérant te répond.</p>'}
    ${wa ? `<a class="btn ${o.available && ops.length ? 'alt' : 'wa'}" href="${wa}" target="_blank" rel="noopener" style="text-decoration:none">💬 Payer via WhatsApp</a>` : ''}
    <button class="btn alt" type="button" id="sCancel" style="background:none">Annuler</button>`);
  $('sCancel').onclick = closeSheet;
  if (!o.available || !ops.length) return;
  document.querySelectorAll('[data-op]').forEach((b) => { b.onclick = () => { LS.set('mwTel', $('sTel').value.trim()); LS.set('mwOp', b.dataset.op); buySheet(o, b.dataset.op); }; });
  $('sPay').onclick = async () => {
    const tel = $('sTel').value.trim();
    if (tel.replace(/\D/g, '').length < 8) { $('sErr').textContent = byLink(op) ? 'Entre ton numéro ' + NAME[op] + '.' : 'Entre ton numéro Mobile Money.'; $('sErr').hidden = false; return; }
    LS.set('mwTel', tel); LS.set('mwOp', op); $('sPay').disabled = true; $('sPay').textContent = 'Ouverture du paiement…'; $('sErr').hidden = true;
    const body = { zoneId: ZONE.id, pricingId: o.id, phone: tel, account: acct ? ME.login : undefined, back: 'client', op };
    try {
      if (byLink(op)) {
        const r = await api('/pay/wave', { method: 'POST', body: JSON.stringify(body) });
        const w = { ref: r.ref, label: o.label, amount: r.amount, url: r.url, op };
        LS.set('mwWave', JSON.stringify(w));
        waveSheet(w);
        openOut(r.url);   // l'application Wave / Orange Money s'ouvre (le lien de paiement du gérant)
        return;
      }
      const r = await api('/pay', { method: 'POST', body: JSON.stringify(body) });
      LS.set('mwLastPay', r.payment_id);
      location.href = r.checkout_url;   // page CinetPay ; retour dans l'application après le paiement
    } catch (err) { $('sErr').textContent = err.message; $('sErr').hidden = false; $('sPay').disabled = false; $('sPay').textContent = byLink(op) ? `Payer ${F(o.price)} avec ${NAME[op]}` : 'Payer ' + F(o.price); }
  };
}
// lien externe : dans l'application Android, Android l'ouvre dans l'application concernée (Wave) ; sinon nouvel onglet
function openOut(url) {
  if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) location.href = url;
  else window.open(url, '_blank', 'noopener');
}
// Wave : après le paiement dans l'application Wave, le client envoie la capture d'écran
function waveSheet(w, err) {
  const om = w.op === 'orange', n = om ? 'Orange Money' : 'Wave';
  sheet(`<div class="ok-ic" style="${om ? 'background:#FFF0E3;color:#C75A00' : 'background:#E3F8FD;color:#0A7FA0'}">${om ? 'OM' : 'W'}</div><h3 class="center">Paiement ${n} · ${F(w.amount)}</h3>
    <p class="center small muted">${esc(w.label)}</p>
    <ol class="steps"><li>Paie <b>${F(w.amount)}</b> dans ton application ${n}${w.url ? ` (<a href="#" id="sWave">rouvrir ${n}</a>)` : ''}.</li>
      <li>Fais une <b>capture d’écran</b> du reçu ${n}.</li><li>Envoie-la ici : le gérant vérifie et ton code s’affiche.</li></ol>
    <label class="btn" for="sProof" style="margin-top:12px">📷 Envoyer la capture du paiement</label>
    <input id="sProof" type="file" accept="image/*" hidden>
    <p class="err" id="sErr" ${err ? '' : 'hidden'}>${esc(err || '')}</p>
    <button class="btn alt" type="button" id="sLater" style="background:none">Plus tard</button>
    <button class="btn alt" type="button" id="sDrop" style="background:none;color:var(--muted);font-size:14px;min-height:40px;margin-top:0">Annuler ce paiement ${n}</button>`);
  if ($('sWave')) $('sWave').onclick = (e) => { e.preventDefault(); openOut(w.url); };
  $('sLater').onclick = () => { closeSheet(); toast('Tu pourras envoyer la capture en revenant dans l’application.'); };
  $('sDrop').onclick = () => { if (confirm(`Annuler ce paiement ${n} ? Ne le fais que si tu n’as pas payé.`)) { LS.set('mwWave', null); closeSheet(); } };
  $('sProof').onchange = async () => {
    const f = $('sProof').files[0]; if (!f) return;
    sheet('<div class="spinner"></div><h3 class="center">Envoi de la capture…</h3>');
    try {
      const image = await shrink(f);
      await api(`/pay/wave/${encodeURIComponent(w.ref)}/proof`, { method: 'POST', body: JSON.stringify({ image }) });
      LS.set('mwWave', JSON.stringify({ ...w, sent: true }));
      paidSheet(w.ref);
    } catch (e) { waveSheet(w, e.message || 'Envoi impossible : réessaie.'); }
  };
}
// capture réduite (1280 px, JPEG) : envoi rapide même avec un petit débit
function shrink(file) {
  return new Promise((ok, ko) => {
    const img = new Image(), u = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
      let q = 0.75, d = c.toDataURL('image/jpeg', q);
      while (d.length > 800000 && q > 0.3) { q -= 0.15; d = c.toDataURL('image/jpeg', q); }
      ok(d);
    };
    img.onerror = () => ko(new Error('Image illisible : choisis la capture d’écran du paiement.'));
    img.src = u;
  });
}
function waveResume() {
  let w = null; try { w = JSON.parse(LS.get('mwWave') || 'null'); } catch (e) {}
  if (!w || !w.ref) return;
  if (w.sent) paidSheet(w.ref); else waveSheet(w);
}
// Retour du paiement : on attend la confirmation, puis le compte rechargé ou le nouveau code
async function paidSheet(ref, n = 0) {
  if (n === 0) sheet('<div class="spinner"></div><h3 class="center">Paiement en cours…</h3><p class="center small muted">Confirme sur ton téléphone si on te le demande. Ne ferme pas l’application.</p>');
  let d = null;
  try { d = await api('/payment/' + encodeURIComponent(ref)); } catch (e) {}
  if (d && d.status === 'success') {
    LS.set('mwLastPay', null); if (d.manual) LS.set('mwWave', null);
    if (d.account) {
      sheet(`<div class="ok-ic">✓</div><h3 class="center">Compte rechargé</h3><p class="center muted">${esc(d.label)} · ${F(d.amount)}<br>Crédit restant : <b>${dhm(d.account.remaining_s)}</b></p><button class="btn" id="sOk">Super !</button>`);
      $('sOk').onclick = closeSheet; refresh();
    } else if (d.code) {
      sheet(`<div class="ok-ic">✓</div><h3 class="center">Voici ton code</h3><p class="center small muted">${esc(d.label)} · ${F(d.amount)}</p>
        <div class="bigcode code">${esc(d.code)}</div>
        <a class="btn" href="http://login.wifi/login?username=${encodeURIComponent(d.code)}&password=${encodeURIComponent(d.code)}" style="text-decoration:none">Me connecter au Wi-Fi</a>
        <button class="btn alt" id="sCopy">Copier le code</button>
        <button class="btn alt" id="sUse" style="background:none">Suivre ce code dans l’application</button>`);
      $('sCopy').onclick = () => { navigator.clipboard?.writeText(d.code).then(() => toast('Code copié'), () => toast(d.code)); };
      $('sUse').onclick = async () => {
        try { const r = await api('/client/login', { method: 'POST', body: JSON.stringify({ code: d.code }) }); TOKEN = r.token; LS.set('mwToken', TOKEN); closeSheet(); await refresh(true); go('home'); }
        catch (err) { toast(err.message); }
      };
    } else { sheet(`<div class="ok-ic">✓</div><h3 class="center">Paiement reçu</h3><p class="center muted">Ton code arrive dans quelques secondes.</p>`); paidSheet.t = setTimeout(() => paidSheet(ref, n + 1), 3000); }
    return;
  }
  if (d && d.status === 'failed' && d.manual) {
    LS.set('mwWave', null);
    sheet(`<h3 class="center">Paiement Wave refusé</h3><p class="center muted">${esc(d.note || 'Le gérant n’a pas retrouvé ce paiement.')}</p><p class="center small muted">Si tu as bien payé, écris au gérant avec ta capture.</p><button class="btn" id="sOk">D’accord</button>`);
    $('sOk').onclick = closeSheet; return;
  }
  if (d && d.manual && d.status === 'pending') {
    if (n === 0 || !document.getElementById('wvWait')) sheet(`<div class="spinner" id="wvWait"></div><h3 class="center">Capture envoyée ✓</h3><p class="center muted">Le gérant vérifie ton paiement Wave. Ton ${ME && ME.kind === 'acct' ? 'crédit' : 'code'} s’affichera ici dès qu’il l’aura validé.</p><p class="center small muted">Tu peux fermer l’application : tu le retrouveras en revenant.</p><button class="btn alt" id="sOk">D’accord</button>`), $('sOk').onclick = closeSheet;
    paidSheet.t = setTimeout(() => { if (!$('sheet').hidden) paidSheet(ref, n + 1); }, 5000); return;
  }
  if (d && d.status === 'failed') {
    LS.set('mwLastPay', null);
    sheet(`<h3 class="center">Paiement non abouti</h3><p class="center muted">Aucun montant n’a été retiré. Tu peux réessayer.</p><button class="btn" id="sOk">Réessayer</button>`);
    $('sOk').onclick = () => { closeSheet(); go('buy'); }; return;
  }
  if (n < 40) paidSheet.t = setTimeout(() => paidSheet(ref, n + 1), 3000);
  else sheet(`<h3 class="center">Paiement en attente</h3><p class="center muted">On n’a pas encore la confirmation. Si tu as payé, ton crédit ou ton code arrive dès qu’elle est reçue.</p><button class="btn" id="sOk">D’accord</button>`), $('sOk').onclick = closeSheet;
}

// ---------- compte
function renderMe() {
  const m = ME, acct = m.kind === 'acct', ph = String(ZONE.support_phone || '');
  $('mInfo').innerHTML = (acct ? [['Nom', esc(m.name || '—')], ['Identifiant', `<span class="code">${esc(m.login)}</span>`], ['Téléphone', esc(m.phone || '—')], ['Forfait', esc(m.plan || '—')]]
    : [['Code', `<span class="code">${esc(m.code)}</span>`], ['Forfait', esc(m.plan)], ['1ʳᵉ connexion', m.first_used_at ? esc(dt(m.first_used_at)) : 'pas encore']])
    .concat([['Wi-Fi', esc(ZONE.name)]]).map(([k, v]) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`).join('');
  $('mPhone').textContent = ph || 'numéro non renseigné';
  $('mCall').href = ph ? 'tel:' + ph.replace(/\s/g, '') : '#';
  const wa = waLink(`Bonjour, j'ai besoin d'aide pour mon ${acct ? 'compte « ' + m.login + ' »' : 'code ' + m.code} (${ZONE.name}).`);
  $('mWa').hidden = !wa; if (wa) $('mWa').href = wa;
  const sp = new URLSearchParams({ zone: ZONE.id });
  if (acct) { if (m.name) sp.set('name', m.name); if (m.phone) sp.set('phone', String(m.phone).replace(/^225(?=\d{10}$)/, '')); sp.set('login', m.login); }
  else sp.set('login', m.code);
  $('mSup').href = '/ecrire.html?' + sp;
}
$('mOut').onclick = () => { if (confirm('Se déconnecter de Mon Wi-Fi ?')) logout(); };

// ---------- démarrage
if ('serviceWorker' in navigator && !window.Capacitor) navigator.serviceWorker.register('sw.js').catch(() => {});
if (TOKEN) start(); else {
  showLogin();
  const p = sessionStorage.getItem('mwPaid'); if (p) { sessionStorage.removeItem('mwPaid'); paidSheet(p); }
}
