/* Mon Wi-Fi — application client (Android : APK ; iPhone et autres : application web installée sur l'écran d'accueil).
   Tout passe par ce serveur : l'application marche même sans forfait sur le Wi-Fi de la zone (adresse autorisée avant connexion). */
'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LS = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} } };
const q = new URLSearchParams(location.search);
if (q.get('zone')) LS.set('mwZone', q.get('zone'));
if (q.get('paid')) { sessionStorage.setItem('mwPaid', q.get('paid')); }
// code avec lequel ce téléphone vient de se connecter au Wi-Fi (lien de la page « Vous êtes connecté » du routeur)
if (/^[A-Z0-9]{4,20}$/.test(String(q.get('code') || '').toUpperCase())) sessionStorage.setItem('mwHere', q.get('code').toUpperCase());
if (q.get('zone') || q.get('paid') || q.get('code')) history.replaceState(null, '', location.pathname);
let TOKEN = LS.get('mwToken'), ME = null, WAL = null, ZONE = null, FEED = null, TAB = 'home', timer = null;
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
  let r;
  try { r = await fetch('/api' + path, { ...opt, headers: { 'Content-Type': 'application/json', ...(TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}), ...(LS.get('mwId') ? { 'X-Client': LS.get('mwId') } : {}), ...(opt.headers || {}) } }); }
  catch (x) { const e = new Error('Pas de connexion au serveur. Vérifie ton Wi-Fi puis réessaie.'); e.net = true; throw e; }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path.startsWith('/client/id/') && !/\/(start|login|register)$/.test(path)) { idReset(d.error); throw new Error(d.error || 'Session expirée'); }
  if (r.status === 401 && TOKEN && !path.startsWith('/client/login') && !path.startsWith('/client/id/')) { logout(true); throw new Error(d.error || 'Session expirée'); }
  if (!r.ok) { const e = new Error(d.error || 'Connexion impossible. Réessaie.'); e.data = d; throw e; }
  return d;
}

// ---------- compte Mon Wi-Fi : numéro de téléphone + code de verrouillage (4 chiffres), nom et prénoms
// Chaque code acheté ou utilisé est rattaché à ce compte : deux personnes ne voient jamais les codes l'une de l'autre.
let WHO = null; try { WHO = JSON.parse(LS.get('mwWho') || 'null'); } catch (e) {}
const LOCK_MS = 5 * 60e3;   // verrouillage après 5 min sans utiliser l'application
let locked = false, idTel = '';
const touchAct = () => { if (!locked) LS.set('mwAct', String(Date.now())); };
['pointerdown', 'keydown'].forEach((k) => document.addEventListener(k, () => { const t = +LS.get('mwAct') || 0; if (Date.now() - t > 15e3) touchAct(); }, true));
const idle = () => Date.now() - (+LS.get('mwAct') || 0) > LOCK_MS;
// clavier à 4 chiffres (connexion et déverrouillage)
function pinPad(box, onDone) {
  let v = '';
  box.innerHTML = '<div class="pad-dots"><i></i><i></i><i></i><i></i></div><div class="pad-keys">'
    + [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-k="${n}">${n}</button>`).join('')
    + '<button type="button" class="k0" data-k="0">0</button><button type="button" class="kx" data-k="x" aria-label="Effacer">⌫</button></div>';
  const dots = box.querySelector('.pad-dots'), keys = box.querySelector('.pad-keys');
  const show = () => dots.querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i < v.length));
  const api2 = {
    reset(bad) { v = ''; show(); keys.querySelectorAll('button').forEach((b) => { b.disabled = false; }); if (bad) { dots.classList.remove('bad'); void dots.offsetWidth; dots.classList.add('bad'); navigator.vibrate?.(120); } },
  };
  const press = async (k) => {
    if (v.length >= 4 && k !== 'x') return;
    v = k === 'x' ? v.slice(0, -1) : v + k; show();
    if (v.length === 4) { keys.querySelectorAll('button').forEach((b) => { b.disabled = true; }); await onDone(v, api2); }
  };
  keys.onclick = (e) => { const b = e.target.closest('[data-k]'); if (b && !b.disabled) press(b.dataset.k); };
  box.tabIndex = -1;
  box.onkeydown = (e) => { if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('x'); };
  return api2;
}
function idScreen(step) {
  $('login').hidden = true; $('app').hidden = true; $('idScr').hidden = false;
  $('idPhoneF').hidden = step !== 'phone'; $('idPinS').hidden = step !== 'pin'; $('idRegF').hidden = step !== 'reg';
  ['idErr1', 'idErr2', 'idErr3'].forEach((k) => { $(k).hidden = true; });
  if (step === 'phone') { if (LS.get('tel') && !$('idPhone').value) $('idPhone').value = LS.get('tel'); setTimeout(() => $('idPhone').focus(), 60); }
}
const idErr = (k, m) => { $(k).textContent = m; $(k).hidden = false; };
$('idPhoneF').onsubmit = async (e) => {
  e.preventDefault();
  const phone = $('idPhone').value.trim();
  if (phone.replace(/\D/g, '').length < 8) return idErr('idErr1', 'Entre ton numéro de téléphone.');
  $('idGo1').disabled = true; $('idGo1').textContent = 'Un instant…';
  try {
    const r = await api('/client/id/start', { method: 'POST', body: JSON.stringify({ phone, zone: LS.get('mwZone') || undefined }) });
    idTel = phone; LS.set('tel', phone);
    if (r.exists) {
      $('idHello').textContent = r.first_name ? 'Bonjour ' + r.first_name + ' !' : 'Bon retour !';
      idScreen('pin');
      const pad = pinPad($('idPad'), async (pin) => {
        try { idDone(await api('/client/id/login', { method: 'POST', body: JSON.stringify({ phone: idTel, pin, zone: LS.get('mwZone') || undefined }) })); }
        catch (x) { idErr('idErr2', x.message); pad.reset(true); }
      });
      $('idPad').focus();
    } else { $('idRegTel').textContent = 'Numéro : ' + phone; idScreen('reg'); setTimeout(() => $('idLast').focus(), 60); }
  } catch (x) { idErr('idErr1', x.message); }
  $('idGo1').disabled = false; $('idGo1').textContent = 'Continuer';
};
['idPin1', 'idPin2'].forEach((k) => $(k).addEventListener('input', () => { $(k).value = $(k).value.replace(/\D/g, '').slice(0, 4); }));
$('idBack1').onclick = $('idBack2').onclick = () => idScreen('phone');
$('idRegF').onsubmit = async (e) => {
  e.preventDefault();
  const pin = $('idPin1').value;
  if (!/^\d{4}$/.test(pin)) return idErr('idErr3', 'Choisis un code de 4 chiffres.');
  if (pin !== $('idPin2').value) return idErr('idErr3', 'Les deux codes ne sont pas pareils.');
  $('idGo3').disabled = true; $('idGo3').textContent = 'Création…';
  try {
    idDone(await api('/client/id/register', { method: 'POST', body: JSON.stringify({ phone: idTel, zone: LS.get('mwZone') || undefined,
      last_name: $('idLast').value, first_name: $('idFirst').value, pin, ref: (() => { try { const r = JSON.parse(localStorage.getItem('wzRef') || 'null'); return r && Date.now() - r.t < 30 * 864e5 ? r.c : undefined; } catch (e) { return undefined; } })() }) }));
    $('idPin1').value = $('idPin2').value = '';
  } catch (x) { idErr('idErr3', x.message); }
  $('idGo3').disabled = false; $('idGo3').textContent = 'Créer mon compte';
};
// connecté : un autre compte sur ce téléphone → on oublie les codes de la personne précédente
function idDone(r) {
  const prev = WHO && WHO.id;
  LS.set('mwId', r.id_token); WHO = r.client; LS.set('mwWho', JSON.stringify(WHO)); touchAct();
  if (prev !== WHO.id) { LS.set('mwCodes', null); LS.set('mwToken', null); TOKEN = null; LS.set('mwWaveAuto', null); }
  if (r.follow && !TOKEN) { TOKEN = r.follow; LS.set('mwToken', TOKEN); }
  $('idScr').hidden = true;
  toast('Bienvenue ' + (WHO.first_name || '') + '');
  TOKEN ? start() : showLogin();
}
function idReset(msg) {
  LS.set('mwId', null); LS.set('mwToken', null); TOKEN = null; ME = null; FEED = null; clearInterval(timer);
  lockHide(); idScreen('phone'); if (msg) idErr('idErr1', msg);
}
async function idLogout() {
  if (!confirm('Changer de compte ? Tes codes restent dans ton compte : tu les retrouveras en te reconnectant avec ton numéro.')) return;
  api('/client/id/logout', { method: 'POST' }).catch(() => {});
  if (TOKEN) fetch('/api/client/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN } }).catch(() => {});
  LS.set('mwCodes', null); WHO = null; LS.set('mwWho', null); idReset();
}
// ---- verrouillage
function lockShow() {
  if (locked || !LS.get('mwId')) return;
  locked = true; closeSheet?.();
  const n = WHO ? `${WHO.first_name || ''} ${WHO.last_name || ''}`.trim() : '';
  $('lkAv').textContent = n ? n[0].toUpperCase() : '🔒'; $('lkName').textContent = n || 'Mon Wi-Fi';
  $('lkSub').textContent = 'Entre ton code de verrouillage';
  $('lockScr').hidden = false;
  document.querySelectorAll('video').forEach((v) => v.pause());
  const pad = pinPad($('lkPad'), async (pin) => {
    try { await api('/client/id/unlock', { method: 'POST', body: JSON.stringify({ pin }) }); lockHide(); touchAct(); if (TOKEN && ME) refresh(); }
    catch (x) { $('lkSub').textContent = x.message; pad.reset(true); }
  });
  $('lkPad').focus();
}
function lockHide() { locked = false; $('lockScr').hidden = true; $('lkPad').innerHTML = ''; }
$('lkOut').onclick = idLogout;
document.addEventListener('visibilitychange', () => { if (document.hidden) touchAct(); else if (idle()) lockShow(); });
setInterval(() => { if (!document.hidden && idle()) lockShow(); }, 20e3);
// ---- carte « Mon compte »
function renderWho() {
  if (!WHO) { $('mWho').hidden = true; return; }
  const n = `${WHO.first_name || ''} ${WHO.last_name || ''}`.trim();
  $('mWho').hidden = false;
  $('mWho').innerHTML = `<div class="who"><div class="av">${esc((n || '?')[0].toUpperCase())}</div><div><b>${esc(n)}</b><small>+${esc(WHO.phone)}</small></div></div>
    <div class="who-acts"><button type="button" id="wName">Mon nom</button><button type="button" id="wPin">Mon code</button><button type="button" id="wOut">↺ Changer de compte</button></div>`;
  $('wOut').onclick = idLogout;
  $('wName').onclick = () => {
    sheet(`<h3>Mon nom</h3><label for="wL">Nom</label><input id="wL" value="${esc(WHO.last_name || '')}" maxlength="40"><label for="wF">Prénoms</label><input id="wF" value="${esc(WHO.first_name || '')}" maxlength="40">
      <p class="err" id="wE" hidden></p><button class="btn" id="wS">Enregistrer</button><button class="btn alt" id="wX" style="background:none">Annuler</button>`);
    $('wX').onclick = closeSheet;
    $('wS').onclick = async () => { try { const r = await api('/client/id/me', { method: 'PATCH', body: JSON.stringify({ last_name: $('wL').value, first_name: $('wF').value }) });
      WHO = r.client; LS.set('mwWho', JSON.stringify(WHO)); closeSheet(); renderWho(); toast('Enregistré ✓'); } catch (x) { $('wE').textContent = x.message; $('wE').hidden = false; } };
  };
  $('wPin').onclick = () => {
    sheet(`<h3>Changer mon code de verrouillage</h3><label for="wO">Code actuel</label><input id="wO" type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="4" class="pinin">
      <label for="wN">Nouveau code (4 chiffres)</label><input id="wN" type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="4" class="pinin">
      <p class="err" id="wE" hidden></p><button class="btn" id="wS">Changer</button><button class="btn alt" id="wX" style="background:none">Annuler</button>`);
    $('wX').onclick = closeSheet;
    $('wS').onclick = async () => { try { await api('/client/id/pin', { method: 'POST', body: JSON.stringify({ old: $('wO').value, pin: $('wN').value }) }); closeSheet(); toast('Code changé ✓'); }
      catch (x) { $('wE').textContent = x.message; $('wE').hidden = false; } };
  };
}

// ---------- couleurs de la zone (les mêmes que son portail)
function mix(hex, p) {   // éclaircit une couleur (#RRGGBB) de p (0..1)
  const n = parseInt(hex.slice(1), 16), c = [n >> 16, n >> 8 & 255, n & 255].map((v) => Math.round(v + (255 - v) * p));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
// Contraste (WCAG) : le gérant choisit librement la couleur de sa zone ; on garantit que tout texte reste lisible
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [n >> 16, n >> 8 & 255, n & 255]; };
const hexOf = (c) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const lum = (hex) => { const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
// assombrit (vers le noir) ou éclaircit (vers le blanc) jusqu'au contraste voulu avec le fond
function readable(hex, bg, toward, min = 4.5) {
  let c = rgb(hex); const t = toward === 'white' ? 255 : 0;
  for (let i = 0; i < 20 && ratio(hexOf(c), bg) < min; i++) c = c.map((v) => v + (t - v) * .12);
  return hexOf(c);
}
function theme(z) {
  if (!z) return;
  const H = /^#[0-9a-f]{6}$/i, r = document.documentElement.style;
  if (H.test(z.color || '')) {
    r.setProperty('--brand', z.color); r.setProperty('--brand2', mix(z.color, .28)); document.querySelector('meta[name=theme-color]').content = z.color;
    r.setProperty('--on-brand', ratio(z.color, '#FFFFFF') >= Math.min(4.5, ratio(z.color, '#16150F')) ? '#FFFFFF' : '#16150F');   // texte posé sur la couleur de zone
    r.setProperty('--brand-ink-l', readable(z.color, '#FFFDF8', 'black'));                     // couleur de zone en texte, thème clair
    r.setProperty('--brand-ink-d', readable(z.color, '#1A1915', 'white'));                     // et thème sombre
  }
  if (H.test(z.accent || '')) { r.setProperty('--accent', z.accent); r.setProperty('--on-accent', ratio(z.accent, '#16150F') >= Math.min(4.5, ratio(z.accent, '#FFFFFF')) ? '#16150F' : '#FFFFFF'); }
}

// ---------- connexion
// Mon Wi-Fi : plus d'identifiant ni de mot de passe. Le client a son compte (numéro + code de verrouillage) ;
// ici il ajoute seulement un code de ticket. (Les anciens comptes Wi-Fi déjà connectés continuent de marcher.)
let LT = 'code';
// code de verrouillage : pavé numérique (champ « tel »), chiffres seulement, masqués
document.addEventListener('input', (e) => { const t = e.target; if (t.classList && t.classList.contains('pinin')) t.value = t.value.replace(/\D/g, '').slice(0, 4); });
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
// compte connecté sans code : un code envoyé par le gérant à ce numéro s'ouvre tout seul
async function followShared() {
  if (TOKEN || !LS.get('mwId')) return false;
  try { const r = await api('/client/id/follow', { method: 'POST', body: '{}' }); if (r.follow && !TOKEN) { TOKEN = r.follow; LS.set('mwToken', TOKEN); ME = null; await start(); toast(r.kind === 'acct' ? 'Ton compte est rechargé' : 'Un code t’a été envoyé : il est dans Mes codes'); return true; } } catch (e) {}
  return false;
}
// ---- compte rechargeable : chaque client a le sien (son numéro), créé tout seul
const WAL_IC = '<span class="ci"><svg viewBox="0 0 24 24"><path d="M3 7h15a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3zM3 7a2 2 0 0 1 2-2h11M16 13.5h.01"/></svg></span>';
async function openWallet(buy) {
  try {
    const r = await api('/client/id/acct', { method: 'POST', body: '{}' });
    TOKEN = r.token; LS.set('mwToken', TOKEN); ME = null; FEED = null; await start(); go(buy ? 'buy' : 'home');
  } catch (e) { toast(e.message || 'Impossible, réessaie.'); }
}
function renderWallet() {
  const w = ME.kind === 'code' ? WAL : null, b = $('hWal'); b.hidden = !w; if (!w) return;
  const ok = !w.disabled && !w.expired && w.remaining_s > 0;
  b.innerHTML = `${WAL_IC}<span class="ct"><small>Mon compte rechargeable</small><b>${w.disabled ? 'Suspendu' : ok ? dhm(w.remaining_s) + ' restant' : 'Aucun temps'}</b></span><span class="cb">${ok ? 'Ouvrir' : 'Recharger'}</span>`;
  b.onclick = () => openWallet(!ok && !w.disabled);
}
async function showLogin() {
  $('app').hidden = true; $('login').hidden = false;
  if (await followShared()) return;
  if (await hereCode()) return;
  if (LS.get('mwLogin')) $('lLogin').value = LS.get('mwLogin');
  let zid = LS.get('mwZone'), d = null;
  try { d = await api('/client/guest' + (zid ? '?zone=' + encodeURIComponent(zid) : '')); } catch (e) {}
  if (!d || !d.zone) { $('lHelp').textContent = 'Connecte-toi au Wi-Fi de la zone pour acheter un code.'; $('gArea').hidden = true; return; }
  const z = d.zone; zid = z.id; LS.set('mwZone', zid); theme(z);
  $('lZone').textContent = z.name + (z.locality ? ' · ' + z.locality : '');
  const ph = String(z.support_phone || ''), tel = ph.replace(/\s/g, '');
  $('lHelp').innerHTML = ph ? `Pas encore de code ? Achète-le ci-dessus ou appelle le gérant : <a class="link" href="tel:${esc(tel)}">${esc(ph)}</a>` : '';
  // ce que propose la page Wi-Fi : acheter, essai gratuit, retrouver son code, écrire au gérant, appeler
  $('gArea').hidden = false;
  $('gWal').hidden = !LS.get('mwId'); $('gWal').innerHTML = WAL_IC + '<span class="ct"><small>Mon compte rechargeable</small><b>Aucun temps</b></span><span class="cb">Recharger</span>'; $('gWal').onclick = () => openWallet(true);
  LS.set('mwApp', '1');
  $('gBuy').href = '/acheter.html?zone=' + encodeURIComponent(zid);
  $('gFound').href = '/retrouver.html?zone=' + encodeURIComponent(zid);
  $('gSup').href = '/ecrire.html?zone=' + encodeURIComponent(zid);
  $('gCall').hidden = !tel; $('gCall').href = 'tel:' + tel;
  ZONE = z; const wa = waLink(`Bonjour, je voudrais un forfait Wi-Fi (${z.name}).`); $('gWa').hidden = !wa; if (wa) $('gWa').href = wa;
  $('gTrial').hidden = !(z.trial_min > 0);
  $('gTrialTxt').textContent = 'Essai gratuit ' + z.trial_min + ' min';
  $('gTrial').onclick = (e) => { e.preventDefault(); toast('La page Wi-Fi s’ouvre : touche « Essai gratuit ».'); setTimeout(() => openOut('http://10.10.0.1/login'), 600); };
  renderPromos(d.promos || [], d.here);
  ADS.set(d.ads || [], $('gBan'));
}
// Promos gratuites de la zone (Tableau de bord > Promos), comme sur la page Wi-Fi
function renderPromos(list, here) { $('gPromos').innerHTML = promoCards(list); }
function promoCards(list) {
  return list.map((p, i) => p.c
    ? `<div class="gpromo"><b>${esc(p.t)}</b><div class="small muted">${esc(String(p.d || '').replace('Internet gratuit, code valable', 'Gratuit · valable'))}</div><div class="pc">${esc(p.c)}</div><button class="btn" data-pcode="${esc(p.c)}" style="margin-top:6px">Utiliser ce code gratuit</button></div>`
    : `<div class="gpromo"><b>${esc(p.t)}</b><div class="small muted">${esc(p.d || '')}${p.r === 'daily' ? ' · une fois par jour' : ' · une fois par téléphone'}</div><button class="btn" data-pfree="${i}" style="margin-top:10px">J’en profite</button></div>`).join('');
}
document.addEventListener('click', async (e) => {
  const c = e.target.closest('[data-pcode]');
  if (c) {
    c.disabled = true;
    try {
      if (ME && TOKEN) { await useCode(c.dataset.pcode); toast('Code gratuit enregistré ✓ Connecte-toi au Wi-Fi avec.'); }   // déjà dans l'application
      else { const r = await api('/client/login', { method: 'POST', body: JSON.stringify({ code: c.dataset.pcode }) }); TOKEN = r.token; LS.set('mwToken', TOKEN); await start(); toast('Code gratuit enregistré ✓'); }
    }
    catch (x) { toast(x.message); c.disabled = false; }
    return;
  }
  if (e.target.closest('[data-pfree]')) { toast('La page Wi-Fi s’ouvre : touche « J’en profite ».'); setTimeout(() => openOut('http://10.10.0.1/login'), 600); }
});

// ---------- publicités : bannière qui défile et plein écran à l'ouverture (comme la page Wi-Fi)
const ADS = (() => {
  let list = [], bt = null;
  const ping = (a, k) => { new Image().src = '/api/ad/ev?id=' + a.id + (k === 'c' ? '&k=c' : '') + '&r=' + Math.random().toString(36).slice(2); };
  const vidUrl = (a) => (a.video_v ? `/api/ad/video/${a.id}?v=${encodeURIComponent(a.video_v)}` : '');
  function go(a) {
    ping(a, 'c');
    if (a.link_kind === 'tel') location.href = 'tel:+' + a.link;
    else if (a.link_kind === 'whatsapp') openOut('https://wa.me/' + a.link + '?text=' + encodeURIComponent('Bonjour, je vous contacte pour : ' + a.title));
    else if (a.link_kind === 'url') openOut(a.link);
  }
  const CTA = { tel: 'Appeler', whatsapp: 'WhatsApp', url: 'En savoir plus' };
  function media(a, loop, onEnd) {
    const w = document.createElement('div'); w.className = 'media';
    const im = document.createElement('img'); im.alt = ''; im.src = a.image;
    if (!a.video_v) { w.appendChild(im); return w; }
    const v = document.createElement('video'); v.loop = !!loop; v.poster = a.image; v.src = vidUrl(a);
    v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', '');
    v.onerror = () => { if (v.parentNode) w.replaceChild(im, v); if (onEnd) onEnd(); };
    if (onEnd) v.onended = onEnd;
    const snd = document.createElement('button'); snd.type = 'button'; snd.className = 'adsnd'; snd.dataset.snd = '';
    // son activé d'office ; une seule vidéo avec le son à la fois
    const set = (on) => {
      v.muted = !on; snd.textContent = on ? '🔊' : '🔇';
      if (on) document.querySelectorAll('video').forEach((o) => { if (o !== v && !o.muted) { o.muted = true; const b = o.parentNode && o.parentNode.querySelector('[data-snd]'); if (b) b.textContent = '🔇'; } });
    };
    snd.onclick = (e) => { e.stopPropagation(); set(v.muted); if (v.paused) v.play().catch(() => {}); };
    w.append(v, snd);
    setTimeout(() => {
      if (!document.body.contains(v)) return;
      set(true);
      v.play().catch(() => {
        // le téléphone refuse le son avant un premier toucher : la vidéo démarre muette, le son revient au 1er toucher
        set(false); v.play().catch(() => {});
        const evs = ['touchend', 'click', 'keydown'];
        const arm = (e) => { evs.forEach((n) => document.removeEventListener(n, arm, true));
          if (e.target === snd || !document.body.contains(v)) return; set(true); if (v.paused) v.play().catch(() => {}); };
        evs.forEach((n) => document.addEventListener(n, arm, true));
      });
    }, 50);
    return w;
  }
  function pick(l) { let t = l.reduce((n, a) => n + (a.weight || 1), 0), r = Math.random() * t; for (const a of l) { r -= a.weight || 1; if (r <= 0) return a; } return l[0]; }
  function banner(box) {
    clearTimeout(bt); box.innerHTML = '';
    const ban = list.filter((a) => a.placement !== 'interstitial');
    if (!ban.length) return;
    let i = 0;
    const el = document.createElement('div'); el.className = 'ban'; box.appendChild(el);
    const draw = () => {
      clearTimeout(bt); const a = ban[i];
      el.innerHTML = '<span class="adtag">Publicité</span>' + (ban.length > 1 ? '<span class="dots">' + ban.map((_, j) => '<i' + (j === i ? ' class="on"' : '') + '></i>').join('') + '</span>' : '');
      el.appendChild(media(a, ban.length < 2, ban.length > 1 ? next : null));
      const tx = document.createElement('div'); tx.className = 'tx'; tx.textContent = a.title + (a.text ? ' — ' + a.text : '');
      if (CTA[a.link_kind]) { const c = document.createElement('small'); c.textContent = CTA[a.link_kind] + ' ›'; tx.appendChild(c); }
      el.appendChild(tx);
      el.onclick = (e) => { if (!e.target.closest('.adsnd') && a.link_kind && a.link_kind !== 'none') go(a); };
      if (!seen.has(a.id)) { seen.add(a.id); ping(a, 'v'); }
      if (ban.length > 1) bt = setTimeout(next, a.video_v ? 60000 : 6000);
    };
    const next = () => { if (!document.body.contains(el)) return; i = (i + 1) % ban.length; draw(); };
    draw();
  }
  // plein écran : « Passer » après le délai (ou fermeture automatique), au plus une fois toutes les 10 minutes
  function full() {
    const l = list.filter((a) => a.placement === 'interstitial');
    if (!l.length || document.querySelector('.adfull') || Date.now() - (+LS.get('mwPub') || 0) < 10 * 60000) return;
    LS.set('mwPub', String(Date.now()));
    const a = pick(l), ov = document.createElement('div'); ov.className = 'adfull';
    ov.innerHTML = '<div class="box"><span class="adtag">Publicité</span><button type="button" class="skip" disabled></button><div class="in"><b></b><p></p></div></div>';
    const bx = ov.querySelector('.box'); bx.insertBefore(media(a, true), ov.querySelector('.in'));
    ov.querySelector('b').textContent = a.title; ov.querySelector('p').textContent = a.text || '';
    if (CTA[a.link_kind]) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = CTA[a.link_kind]; b.onclick = () => go(a); ov.querySelector('.in').appendChild(b); }
    const sk = ov.querySelector('.skip'); let left = Math.max(3, a.seconds || 5), closed = false;
    const close = () => { if (closed) return; closed = true; ov.querySelectorAll('video').forEach((v) => v.pause()); ov.remove(); };
    (function tick() {
      if (closed) return;
      if (left <= 0) { if (a.auto_close) return close(); sk.disabled = false; sk.textContent = 'Fermer ✕'; return; }
      sk.textContent = (a.auto_close ? 'Se ferme dans ' : 'Passer dans ') + left + ' s'; left--; setTimeout(tick, 1000);
    })();
    sk.onclick = () => { if (!sk.disabled) close(); };
    document.body.appendChild(ov); ping(a, 'v');
  }
  return { set(l, box) { list = l || []; if (box) banner(box); full(); } };
})();
function logout(expired) {
  if (TOKEN && !expired) fetch('/api/client/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN } }).catch(() => {});
  TOKEN = null; LS.set('mwToken', null); LS.set('mwLast', null); ME = null; FEED = null; clearInterval(timer);
  showLogin();
}

// ---------- application
async function start() {
  $('login').hidden = true; $('app').hidden = false;
  // ouverture instantanée : dernières infos connues d'abord, puis la mise à jour du serveur
  try {
    const L = JSON.parse(LS.get('mwLast') || 'null');
    if (L && L.k === String(TOKEN || '').slice(-12) && L.m && L.m.me) { ME = L.m.me; ZONE = L.m.zone; FEED = L.f; theme(ZONE); render(); $('app').classList.remove('boot'); }
  } catch (e) {}
  await refresh(true);
  clearInterval(timer); timer = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  let wa = null; try { wa = JSON.parse(LS.get('mwWaveAuto') || 'null'); } catch (e) {}
  if (wa && Date.now() - wa.t > 40 * 60e3) { LS.set('mwWaveAuto', null); wa = null; }   // session Wave expirée (30 min)
  const paid = sessionStorage.getItem('mwPaid'); if (paid) { sessionStorage.removeItem('mwPaid'); paidSheet(paid); } else if (wa) paidSheet(wa.ref); else waveResume();
  hereCode();
}
// Code tapé sur la page Wi-Fi du routeur : il rejoint « Mes codes ». L'application le suit s'il n'y a pas de code suivi
// ou si celui-ci est terminé ; sinon il reste dans la liste (le client peut y ajouter son temps ou l'utiliser).
// Code suivi terminé : l'application passe d'elle-même au code en cours d'utilisation le plus récent du client
// (jamais à un code neuf : son temps ne démarre qu'à la connexion au Wi-Fi, le client choisit lui-même)
let nextTried = '';
async function nextCode() {
  if (!ME || nextTried === ME.code || sessionStorage.getItem('mwHere')) return;
  nextTried = ME.code;
  let l = []; try { l = JSON.parse(LS.get('mwCodes') || '[]'); } catch (e) {}
  try {
    const r = await api('/client/codes?c=' + encodeURIComponent((Array.isArray(l) ? l : []).join(',')));
    const n = r.codes.filter((c) => !c.current && c.state === 'used').sort((a, b) => new Date(b.last || b.first || 0) - new Date(a.last || a.first || 0))[0];
    if (!n) return;
    const t = await api('/client/login', { method: 'POST', body: JSON.stringify({ code: n.code }) });
    TOKEN = t.token; LS.set('mwToken', TOKEN); await refresh(true); toast('Ton code précédent est terminé : l’application suit maintenant ' + n.code);
  } catch (e) {}
}
// Code tapé sur la page Wi-Fi du routeur. Plusieurs personnes peuvent utiliser Mon Wi-Fi sur le même téléphone :
// le code ne rejoint le compte ouvert qu'après confirmation (« c'est mon code »). Sinon on change de compte et la
// question est reposée à la personne qui se connecte. Une fois confirmé, l'application le suit si le code suivi est
// terminé ou absent ; sinon il reste dans « Mes codes ».
async function hereCode() {
  const c = sessionStorage.getItem('mwHere'); if (!c || !LS.get('mwId')) return false;
  if (ME && ME.kind === 'code' && ME.code === c) { sessionStorage.removeItem('mwHere'); return false; }
  const name = WHO && (WHO.first_name || WHO.last_name) ? esc(((WHO.first_name || '') + ' ' + (WHO.last_name || '')).trim()) : 'ce compte';
  const tel = WHO && WHO.phone ? ' (' + esc(String(WHO.phone).replace(/^225/, '+225 ')) + ')' : '';
  sheet(`<h3 class="center">Code <span class="code">${esc(c)}</span></h3>
    <p class="center small muted">Ce code vient d’être utilisé sur le Wi-Fi. Mon Wi-Fi est ouvert au nom de <b>${name}</b>${tel}.<br>Est-ce ton code ?</p>
    <button class="btn" id="hYes">Oui, c’est mon code</button>
    <button class="btn alt" id="hOther">Non, je ne suis pas ${name}</button>
    <button class="btn alt" id="hNo" style="background:none">Ne pas l’ajouter</button>`);
  $('hNo').onclick = () => { sessionStorage.removeItem('mwHere'); closeSheet(); };
  // l'autre personne se connecte avec son numéro : le code lui sera proposé à elle
  $('hOther').onclick = () => { closeSheet(); idLogout(); };
  $('hYes').onclick = async () => {
    sessionStorage.removeItem('mwHere'); closeSheet();
    rememberCode(c);
    if (TOKEN && !(ME && ME.kind === 'code' && (ME.expired || ME.disabled))) { toast('Code ' + c + ' ajouté à Mes codes'); if (codesOpen) loadCodes(); return; }
    try {
      const r = await api('/client/login', { method: 'POST', body: JSON.stringify({ code: c }) });
      TOKEN = r.token; LS.set('mwToken', TOKEN); ME = null; await start(); toast('L’application suit maintenant ' + c);
    } catch (e) { toast(e.message || 'Code introuvable'); }
  };
  return false;
}
// code reçu dans « Écrire au gérant » : la page de discussion l'a enregistré, l'application le suit aussitôt
function tokenChanged() { const t = LS.get('mwToken'); if (t && t !== TOKEN) { TOKEN = t; ME = null; FEED = null; start(); return true; } return false; }
window.addEventListener('pageshow', tokenChanged);
document.addEventListener('visibilitychange', () => { if (document.hidden || tokenChanged()) return; if (TOKEN && ME) refresh(); else followShared(); });
// synchronisation : retour du réseau ou de l'application au premier plan → tout se met à jour
window.addEventListener('online', () => { if (TOKEN && ME && !document.hidden) refresh(); });
try { const A = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App; if (A && A.addListener) A.addListener('resume', () => { if (!tokenChanged() && TOKEN && ME) refresh(); }); } catch (e) {}
// bouton retour du téléphone (appback.js) : publicité, fenêtre, onglet, puis l'application passe en arrière-plan
window.mwBack = () => {
  const ad = document.querySelector('.adfull'); if (ad) { const s = ad.querySelector('.skip'); if (s && !s.disabled) s.click(); return true; }
  if (!$('sheet').hidden) { closeSheet(); return true; }
  if (!$('app').hidden && TAB && TAB !== 'home') { go('home'); return true; }
  return false;
};
// message du gérant pas encore lu : pastille sur « Messages »
async function chatDot() {
  const id = LS.get('mwId'), zone = (ZONE && ZONE.id) || LS.get('mwZone'); if (!id || !zone || document.hidden) return;
  try {
    const r = await fetch('/api/support/mine?zone=' + encodeURIComponent(zone), { headers: { 'X-Client': id } }); if (!r.ok) return;
    const n = (await r.json()).unread || 0;
    [document.querySelector('[data-tab="chat"]'), $('gSup')].forEach((b) => { if (!b) return; let x = b.querySelector('.cdot');
      if (!n) { if (x) x.remove(); return; }
      if (!x) { x = document.createElement('i'); x.className = 'cdot'; b.appendChild(x); } x.textContent = n > 9 ? '9+' : n; });
  } catch (e) {}
}
setTimeout(chatDot, 2500); setInterval(chatDot, 30000);
document.addEventListener('visibilitychange', chatDot); window.addEventListener('pageshow', (e) => { if (e.persisted) chatDot(); });
async function refresh(full) {
  $('tRefresh').classList.add('spin');
  try {
    const [m, f] = await Promise.all([api('/client/me'), full || !FEED ? api('/client/feed') : Promise.resolve(FEED)]);
    ME = m.me; WAL = m.wallet || null; ZONE = m.zone; FEED = f; LS.set('mwZone', ZONE.id);
    LS.set('mwLast', JSON.stringify({ k: String(TOKEN || '').slice(-12), m, f }));
    if (ME.kind === 'code') rememberCode(ME.code);
    theme(ZONE); render(); if (codesOpen) loadCodes();
    if (ME.kind === 'code' && (ME.expired || ME.disabled)) nextCode();
    $('netErr').hidden = true;
  } catch (e) {
    // hors connexion : bandeau qui reste (avec « Réessayer ») ; les dernières infos connues restent affichées
    if (e.net) { $('netTx').textContent = ME ? 'Hors connexion : dernières infos connues.' : e.message; $('netErr').hidden = false; }
    else if (TOKEN) toast(e.message);
  }
  $('app').classList.remove('boot');
  $('tRefresh').classList.remove('spin');
}
$('tRefresh').onclick = () => refresh(true);
$('netRe').onclick = () => refresh(true);
function go(tab) {
  if (tab === 'data') { tab = 'home'; $('hData').open = true; setTimeout(() => $('hData').scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }
  // Aide et Messages : la conversation avec le gérant s'ouvre directement (gratuite, même sans forfait)
  if (tab === 'help' || tab === 'chat') { location.href = ($('mSup') && $('mSup').getAttribute('href')) || '/ecrire.html?zone=' + encodeURIComponent((ZONE && ZONE.id) || LS.get('mwZone') || ''); return; }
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
    // Temps restant : pendant une connexion, c'est le routeur qui le donne (il baisse en direct) ; le crédit enregistré
    // sur le serveur ne bouge qu'à la déconnexion. À ne pas confondre avec le délai (« à utiliser avant… »).
    const left = s && s.left > 0 ? Math.min(s.left, m.remaining_s > 0 ? m.remaining_s : s.left) : m.remaining_s;
    $('hLbl').textContent = 'Temps restant';
    $('hBig').textContent = m.disabled ? 'Suspendu' : m.expired ? 'Expiré' : dhm(left);
    $('hSub').textContent = m.disabled ? 'Contacte le service client.' : m.expired ? 'Recharge ton compte pour te reconnecter.'
      : left <= 0 ? 'Plus de crédit : recharge ton compte.' : (m.plan ? m.plan + ' · ' : '') + (m.expires_at ? 'à utiliser avant ' + dt(m.expires_at) : 'démarre à ta prochaine connexion');
    // barre : part du forfait déjà utilisée (0 tant que la recharge n'a pas démarré)
    const plan = Math.max(m.plan_s || 0, left, 1);
    $('hBar').style.width = m.expired ? '100%' : m.expires_at ? Math.min(100, Math.max(0, Math.round((1 - left / plan) * 100))) + '%' : '0%';
    if (s && s.up > 0) foot.push(`connecté depuis ${dhm(s.up)}`);
    if (m.ext_s > 0) foot.push(`prolongé de ${dhm(m.ext_s)}`);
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
  // pas connecté au Wi-Fi avec du temps disponible : un bouton pour se connecter (identifiant du compte, ou le code).
  // Entrer un code dans l'application ne suffit pas : c'est la connexion au Wi-Fi qui l'active sur le routeur.
  const go = !s && !m.disabled && !m.expired && (acct ? m.remaining_s > 0 && m.hs_pw : true);
  $('hGo').style.display = go ? 'block' : 'none';
  if (go) $('hGo').href = acct ? acctLink(m) : hsLink(m.code);
  // ---- message utile
  let note = '';
  if (acct && m.ext_min_mb && m.ext_h && !m.ext_at && !m.expired) note = `Si tu utilises moins de ${mo(m.ext_min_mb)} avant la fin de ton délai, il est prolongé de ${dhm(m.ext_h * 3600)} automatiquement.`;
  if (!isApp) note = (note ? note + '<br>' : '') + (isIOS ? '<button type="button" class="link" data-iosinst>Installer Mon Wi-Fi sur mon iPhone</button> : sans App Store, en 3 gestes.'
    : '<a class="link" href="/client/MonWiFi.apk">Télécharge l’application Android</a> pour l’avoir toujours sous la main.');
  $('hNote').innerHTML = note; $('hNote').hidden = !note;
  // ---- données
  const limit = !acct && m.data_mb ? m.data_mb * 1048576 : acct && m.ext_min_mb ? m.ext_min_mb * 1048576 : 0;
  const max = Math.max(1, ...m.days.map((d) => d.b));
  const today = m.days.length ? m.days[m.days.length - 1].day : '';
  $('hData').innerHTML = `<summary><span class="di"><svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg></span><span>Données utilisées : <b>${bytes(m.data_b)}</b></span><span class="dm">Détails</span></summary>
    <div class="stat"><b>${bytes(m.data_b)}</b><small>${limit ? (acct ? 'seuil de prolongation ' : 'sur ') + bytes(limit) : acct ? 'depuis le début du délai' : 'utilisées avec ce code'}</small></div>
    ${limit ? `<div class="mbar"><div style="width:${Math.min(100, Math.round(m.data_b / limit * 100))}%"></div></div>` : ''}
    <div class="chart" aria-label="Données des 7 derniers jours">${m.days.map((d) => `<div class="${d.day === today ? 'today' : ''}" title="${bytes(d.b)}">
      <i style="height:${Math.max(4, Math.round(d.b / max * 70))}px"></i><span>${new Date(d.day + 'T12:00').toLocaleDateString('fr-FR', { weekday: 'narrow' })}</span></div>`).join('')}</div>
    ${m.shared ? '' : '<p style="margin:18px 0 4px"><button type="button" class="link" data-usage>Ma consommation par heure, jour, semaine, mois ›</button></p>'}`;
  // ---- recharges
  $('hPays').hidden = !(acct && m.payments.length);
  if (acct) $('hPays').innerHTML = `<h3>Mes recharges</h3>` + m.payments.slice(0, 5).map((p) => `<div class="pay"><div><b>${esc(p.label)}</b><small>${esc(dt(p.completed_at))}</small></div><b>${p.method === 'CODE' ? 'code' : F(p.amount)}</b></div>`).join('');
  $('hRedeem').hidden = $('bRedeem').hidden = false;
  $('bRedeem').textContent = acct ? 'J’ai un code : l’ajouter à mon compte' : canStack() ? 'J’ai un nouveau code : ajouter son temps au mien' : 'J’ai un nouveau code';
  $('hRedeem').innerHTML = '<b>+ J’ai un code</b><small>' + (acct ? 'l’ajouter à mon compte' : canStack() ? 'ajouter son temps' : 'le saisir') + '</small>';
  { let n = 0; try { n = JSON.parse(LS.get('mwCodes') || '[]').length; } catch (e) {} $('hCodesN').textContent = n ? n + ' code' + (n > 1 ? 's' : '') + ' gardé' + (n > 1 ? 's' : '') : 'Tous mes tickets'; }
  renderWallet(); renderFeed(); renderBuy(); renderMe();
}

// ---------- promos et produits (images et vidéos)
const seen = new Set();
function adHtml(a) {
  const vid = a.video_v ? `/api/ad/video/${a.id}?v=${encodeURIComponent(a.video_v)}` : '';
  const cta = a.link_kind === 'tel' ? `<a class="cta" href="tel:+${esc(a.link)}" data-adc="${a.id}">Appeler</a>`
    : a.link_kind === 'whatsapp' ? `<a class="cta" href="https://wa.me/${esc(a.link)}?text=${encodeURIComponent('Bonjour, je vous contacte pour : ' + a.title)}" target="_blank" rel="noopener" data-adc="${a.id}">WhatsApp</a>`
    : a.link_kind === 'url' ? `<a class="cta" href="${esc(a.link)}" target="_blank" rel="noopener" data-adc="${a.id}">Voir l’offre →</a>` : '';
  return `<article class="ad" data-ad="${a.id}"><div class="media">${vid
    ? `<video src="${vid}" poster="${esc(a.image)}" preload="none" playsinline webkit-playsinline controls controlslist="nodownload"></video>`
    : `<img src="${esc(a.image)}" alt="" loading="lazy">`}</div>
    <div class="body">${a.advertiser ? `<div class="by">${esc(a.advertiser)}</div>` : ''}<b>${esc(a.title)}</b>${a.text ? `<p>${esc(a.text)}</p>` : ''}${cta}</div></article>`;
}
function renderFeed() {
  const ads = FEED?.ads || [];
  // annonces du gérant (coupure, nouveau forfait…) : en haut de l'accueil
  { const ph = String(ZONE?.support_phone || ''), tel = ph.replace(/[^\d+]/g, '');
    $('hCall').hidden = tel.length < 8; $('hCall').href = 'tel:' + tel; $('hCallN').textContent = ph.replace(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$1 $2 $3 $4 $5'); }
  $('hNews').innerHTML = (FEED?.news || []).map((n) => `<div class="news"><b>Message du gérant</b><p>${esc(n.body)}</p><small>${esc(dt(n.created_at))}</small></div>`).join('');
  if (renderFeed.k !== ads.map((a) => a.id).join()) { renderFeed.k = ads.map((a) => a.id).join(); ADS.set(ads, $('hBan')); }
  // promos gratuites d'abord (J'en profite / code gratuit), puis les publicités
  const pr = FEED?.promos || [], pc = promoCards(pr);
  $('hRail').innerHTML = pr.map((p) => `<div style="flex:0 0 86%">${promoCards([p])}</div>`).join('') + ads.slice(0, 6).map(adHtml).join('')
    || '<div class="empty" style="flex:1">Aucune promo pour le moment.</div>';
  $('pList').innerHTML = pc + ads.map(adHtml).join('') || '<div class="empty">Aucune promo pour le moment. Reviens bientôt !</div>';
  // statistiques de l'annonceur : vue (une fois par ouverture) et clic
  ads.forEach((a) => { if (!seen.has(a.id)) { seen.add(a.id); new Image().src = '/api/ad/ev?id=' + a.id; } });
}
document.addEventListener('click', (e) => { const c = e.target.closest('[data-adc]'); if (c) new Image().src = '/api/ad/ev?k=c&id=' + c.dataset.adc; });
document.addEventListener('play', (e) => { document.querySelectorAll('video').forEach((v) => { if (v !== e.target) v.pause(); }); }, true);

// ---------- acheter / recharger
const ICON = { smartphone: 'TÉL', ordinateur: 'PC', tv: 'TV', famille: 'TOUS' };   // tampon du ticket : type d'appareil
// Ajouter un code (ticket) à son compte : le forfait du code s'ajoute au crédit du compte
// code suivi encore valable : le temps d'un nouveau code s'y ajoute (sinon le nouveau code sert seul)
// ajouter le temps d'un nouveau code : seulement si le code suivi est EN COURS d'utilisation, et seulement si le client le demande
const canStack = () => ME && ME.kind === 'code' && !ME.expired && !ME.disabled && !!ME.first_used_at;
async function stackCode(code) { return api('/client/stack', { method: 'POST', body: JSON.stringify({ code }) }); }
async function useCode(code) {
  const r = await api('/client/login', { method: 'POST', body: JSON.stringify({ code }) });
  TOKEN = r.token; LS.set('mwToken', TOKEN); closeSheet(); await refresh(true); go('home');
}
function redeemSheet(err, val) {
  const acct = ME.kind === 'acct', st = canStack();
  sheet(`<h3>${acct ? 'Ajouter un code à mon compte' : st ? 'Ajouter un code à mon code' : 'Utiliser un nouveau code'}</h3>
    <p class="small muted">${acct ? `Entre le code d’un ticket acheté chez le gérant, un revendeur ou en ligne : son forfait s’ajoute à ton compte <b>${esc(ME.login)}</b>. Le code ne pourra plus servir seul ensuite.`
      : st ? `Le temps du nouveau code s’ajoute à ce qui reste sur ton code <b>${esc(ME.code)}</b> (ex. 30 min restantes + 1 h = 1 h 30). Tu continues avec ton code actuel ; le nouveau ne servira plus seul.`
      : 'Ton code actuel est terminé : entre ton nouveau code, l’application le suivra.'}</p>
    <label for="rCode">Code du ticket</label>
    <input id="rCode" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20" placeholder="Ex. K7M2QX9A" value="${esc(val || '')}" style="text-transform:uppercase;letter-spacing:2px;font-weight:700">
    <p class="err" id="rErr" ${err ? '' : 'hidden'}>${esc(err || '')}</p>
    <button class="btn" id="rGo">${acct ? 'Ajouter à mon compte' : st ? 'Ajouter le temps à mon code' : 'Utiliser ce code'}</button>
    ${!acct && st ? '<button class="btn alt" type="button" id="rSolo" style="background:none">Utiliser le nouveau code seul</button>' : ''}
    <button class="btn alt" type="button" id="rX" style="background:none">Annuler</button>`);
  $('rX').onclick = closeSheet;
  const go = async () => {
    const code = $('rCode').value.trim();
    if (code.replace(/[^A-Za-z0-9]/g, '').length < 4) { $('rErr').textContent = 'Entre le code du ticket.'; $('rErr').hidden = false; return; }
    $('rGo').disabled = true; $('rGo').textContent = 'Ajout…';
    try {
      if (!acct && !st) { await useCode(code); return connectSheet(code); }
      if (!acct) {
        const r = await stackCode(code);
        sheet(`<div class="ok-ic">✓</div><h3 class="center">Temps ajouté</h3><p class="center muted">${esc(r.label)} ajouté à ton code <b>${esc(r.code)}</b>${r.added_s ? ' (+' + dhm(r.added_s) + ')' : ''}.<br>Le routeur l’applique dans 1 à 2 minutes ; ta connexion se relance toute seule.</p><button class="btn" id="rOk">Super !</button>`);
        $('rOk').onclick = closeSheet; refresh(); return;
      }
      const r = await api('/client/redeem', { method: 'POST', body: JSON.stringify({ code }) });
      sheet(`<div class="ok-ic">✓</div><h3 class="center">Forfait ajouté</h3><p class="center muted">${esc(r.label)} ajouté à ton compte.<br>Crédit restant : <b>${dhm(r.remaining_s)}</b></p><button class="btn" id="rOk">Super !</button>`);
      $('rOk').onclick = closeSheet; refresh();
    } catch (e) { redeemSheet(e.message || 'Ajout impossible, réessaie.', code); }
  };
  $('rGo').onclick = go;
  if ($('rSolo')) $('rSolo').onclick = async () => { const code = $('rCode').value.trim(); if (code.length < 4) return; try { await useCode(code); connectSheet(code); } catch (e) { redeemSheet(e.message, code); } };
  $('rCode').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  setTimeout(() => $('rCode')?.focus(), 50);
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-redeem]')) redeemSheet(); });
function renderBuy() {
  const acct = ME.kind === 'acct', offers = FEED?.offers || [];
  $('bTtl').textContent = acct ? 'Recharger mon compte' : 'Acheter un code';
  if ($('hBuyT')) $('hBuyT').textContent = acct ? 'Recharger mon compte' : (window.__mwHas ? 'Acheter ou recharger' : 'Acheter un code');
  $('bLead').textContent = acct ? 'Le temps s’ajoute à ton crédit. Paie par Mobile Money, c’est immédiat.' : 'Paie par Mobile Money : ton nouveau code s’affiche tout de suite ici.';
  $('bList').innerHTML = offers.length ? offers.map((o) => `<button type="button" class="offer" data-offer="${o.id}" ${o.available || ZONE.support_phone ? '' : 'disabled'}>
      <span class="ic">${ICON[o.category] || 'WI-FI'}</span>
      <span class="tx"><b>${esc(o.label)}</b><small>${esc(durTxt(o.uptime))} · ${o.data_mb ? mo(o.data_mb) : 'illimité'} · ${String(+(o.rate_down_k / 1000).toFixed(1)).replace('.', ',')} Mb/s${o.shared_users > 1 ? ' · ' + o.shared_users + ' appareils' : ''}</small>
      ${acct && o.ext_min_mb && o.ext_h ? `<span class="tag">+${dhm(o.ext_h * 3600)} si moins de ${mo(o.ext_min_mb)}</span>` : ''}${o.available ? '' : '<span class="tag">épuisé en ligne · WhatsApp</span>'}</span>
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
  const on = pay.on || { wave: pay.wave_on };
  const ops = OPS.filter(([k]) => pay[k] || (on[k] && lk[k]));
  // vérifié par le gérant (lien ou transfert à son numéro, puis capture) ; sinon CinetPay
  const byLink = (k) => k === 'wave' || !!lk[k] || pay.cp === false;
  const NAME = { wave: 'Wave', orange: 'Orange Money', mtn: 'MTN MoMo', moov: 'Moov Money' };
  const COL = { wave: ['#1DC8F1', '#062a33'], orange: ['#FF7900', '#fff'], mtn: ['#FFCB05', '#222'], moov: ['#0066B3', '#fff'] };
  // paiement confirmé automatiquement (Wave Checkout, ou Moneroo pour les 4 opérateurs)
  const isAuto = (k) => !!((pay.auto || {})[k] || (k === 'wave' && pay.wave_auto));
  if (!op) op = ops.find(([k]) => k === LS.get('mwOp')) ? LS.get('mwOp') : (ops[0] || [])[0];
  sheet(`<h3>${esc(o.label)} · ${F(o.price)}</h3>
    <p class="small muted">${esc(durTxt(o.uptime))} · ${o.data_mb ? mo(o.data_mb) : 'données illimitées'}${acct ? ' · ajouté à ton compte ' + esc(ME.login) : ' · nouveau code'}</p>
    ${o.available && ops.length ? `<label>Choisis ton moyen de paiement</label>
    <div class="ops">${ops.map(([k, n, c, t]) => `<button type="button" class="op ${k === op ? 'on' : ''}" data-op="${k}"><span class="opl" style="background:${c}">${t}</span>${n}</button>`).join('')}</div>
    <label for="sTel">${byLink(op) ? 'Ton numéro ' + NAME[op] : 'Numéro Mobile Money'}</label><input id="sTel" type="tel" inputmode="numeric" autocomplete="tel" placeholder="07 00 00 00 00" value="${esc(phone)}">
    <p class="err" id="sErr" hidden></p>
    ${isAuto(op) ? `<p class="small muted" style="margin:10px 0 0">La page de paiement ${NAME[op]} s’ouvre avec le montant. Paie, puis reviens ici : ton ${acct ? 'crédit' : 'code'} s’affiche tout seul.</p>
      <button class="btn" id="sPay" style="background:${COL[op][0]};color:${COL[op][1]}">Payer ${F(o.price)} avec ${NAME[op]}</button>`
      : byLink(op) ? `<p class="small muted" style="margin:10px 0 0">${lk[op] || (op === 'wave' && !(pay.nums || {}).wave) ? `Ton application ${NAME[op]} s’ouvre avec le montant.` : `Tu envoies ${F(o.price)} par ${NAME[op]} au numéro du gérant (affiché à l’étape suivante).`} Ensuite, envoie ici la capture du paiement : le gérant vérifie et ton ${acct ? 'crédit' : 'code'} s’affiche ici.</p>
      <button class="btn" id="sPay" style="background:${COL[op][0]};color:${COL[op][1]}">Payer ${F(o.price)} avec ${NAME[op]}</button>`
      : `<button class="btn" id="sPay">Payer ${F(o.price)}</button>`}`
    : o.available ? '<p class="note">Aucun moyen de paiement en ligne pour le moment : passe par WhatsApp, le gérant te répond.</p>'
    : '<p class="note">Épuisé en ligne pour le moment : passe par WhatsApp, le gérant te répond.</p>'}
    ${wa ? `<a class="btn ${o.available && ops.length ? 'alt' : 'wa'}" href="${wa}" target="_blank" rel="noopener" style="text-decoration:none">Payer via WhatsApp</a>` : ''}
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
        if (r.auto) {   // paiement automatique (Wave ou Moneroo) : l'opérateur confirme le paiement, le code s'affiche sans le gérant
          LS.set('mwWaveAuto', JSON.stringify({ ref: r.ref, t: Date.now() }));
          paidSheet(r.ref); openOut(r.url);
          return;
        }
        const w = { ref: r.ref, label: o.label, amount: r.amount, url: r.url || null, num: r.num || null, op };
        LS.set('mwWave', JSON.stringify(w));
        waveSheet(w);
        if (r.url) openOut(r.url);   // l'application Wave / Orange Money s'ouvre (le lien de paiement du gérant)
        return;
      }
      const r = await api('/pay', { method: 'POST', body: JSON.stringify(body) });
      LS.set('mwLastPay', r.payment_id);
      location.href = r.checkout_url;   // page CinetPay ; retour dans l'application après le paiement
    } catch (err) {
      if (err.data && err.data.pending) return pendingSheet(err.data.pending);
      $('sErr').textContent = err.message; $('sErr').hidden = false; $('sPay').disabled = false; $('sPay').textContent = byLink(op) ? `Payer ${F(o.price)} avec ${NAME[op]}` : 'Payer ' + F(o.price); }
  };
}
// son + vibration quand le code (ou la recharge) arrive. Le téléphone n'autorise le son qu'après un toucher :
// le lecteur est préparé au 1er toucher dans l'application, puis réutilisé (sinon la notification restait muette).
const SND = { ctx: null };
function sndCtx() {
  try { SND.ctx = SND.ctx || new (window.AudioContext || window.webkitAudioContext)(); if (SND.ctx.state === 'suspended') SND.ctx.resume(); } catch (e) {}
  return SND.ctx;
}
['pointerdown', 'touchstart', 'keydown'].forEach((ev) => document.addEventListener(ev, sndCtx, { capture: true, passive: true }));
document.addEventListener('visibilitychange', () => { if (!document.hidden && SND.ctx && SND.ctx.state === 'suspended') SND.ctx.resume().catch(() => {}); });
function ding() {
  const c = sndCtx();
  if (c) try {
    // petite mélodie montante, jouée deux fois : bien audible
    [0, 0.14, 0.28, 0.5, 0.64, 0.78].forEach((t, i) => { const o = c.createOscillator(), g = c.createGain(), at = c.currentTime + t;
      o.type = 'triangle'; o.frequency.value = [880, 1175, 1568][i % 3];
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.6, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
      o.connect(g); g.connect(c.destination); o.start(at); o.stop(at + 0.24); });
  } catch (e) {}
  try { navigator.vibrate && navigator.vibrate([300, 120, 300, 120, 300]); } catch (e) {}
}
// Achat déjà en attente : on le reprend (un seul à la fois), le client patiente ou l'annule s'il n'a pas payé
async function cancelPay(ref) {
  const r = await api('/pay/' + encodeURIComponent(ref) + '/cancel', { method: 'POST', body: '{}' });
  if (r.paid) { paidSheet(ref); return false; }
  LS.set('mwWave', null); LS.set('mwWaveAuto', null); LS.set('mwLastPay', null);
  return true;
}
function pendingSheet(pd) {
  const busy = 'Achat déjà en attente : patiente jusqu’à sa validation, ou annule-le si tu n’as pas payé.';
  if (pd.manual && !pd.proof) {
    const w = { ref: pd.ref, label: pd.label, amount: pd.amount, url: pd.url || null, num: pd.num || null, op: pd.op || 'wave' };
    LS.set('mwWave', JSON.stringify(w)); return waveSheet(w, busy);
  }
  if (pd.manual) { LS.set('mwWave', JSON.stringify({ ref: pd.ref, sent: true })); return paidSheet(pd.ref); }
  sheet(`<div class="ok-ic" style="background:#FFF3C4;color:#7A5C00">⏳</div><h3 class="center">Achat en attente</h3>
    <p class="center muted">${esc(pd.label)} · ${F(pd.amount)}<br>${busy}</p>
    <button class="btn" id="pdWait">Attendre mon ${ME && ME.kind === 'acct' ? 'crédit' : 'code'}</button>
    <button class="btn alt" type="button" id="pdDrop" style="background:none;color:var(--muted);font-size:14px">Annuler cet achat (je n’ai pas payé)</button>`);
  $('pdWait').onclick = () => paidSheet(pd.ref);
  $('pdDrop').onclick = async () => {
    if (!confirm('Annuler cet achat ? Ne le fais que si tu n’as pas payé.')) return;
    try { if (await cancelPay(pd.ref)) { closeSheet(); toast('Achat annulé : tu peux en faire un autre.'); } } catch (e) { toast(e.message); }
  };
}
// lien externe : dans l'application Android, Android l'ouvre dans l'application concernée (Wave) ; sinon nouvel onglet
function openOut(url) {
  if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) location.href = url;
  else window.open(url, '_blank', 'noopener');
}
// Wave : après le paiement dans l'application Wave, le client envoie la capture d'écran
const MAN = { wave: ['Wave', 'W', 'background:#E3F8FD;color:#0A7FA0'], orange: ['Orange Money', 'OM', 'background:#FFF0E3;color:#C75A00'],
  mtn: ['MTN MoMo', 'MTN', 'background:#FFF8D6;color:#7A5C00'], moov: ['Moov Money', 'MV', 'background:#E3EEFA;color:#0066B3'] };
function waveSheet(w, err) {
  const [n, ic, st] = MAN[w.op] || MAN.wave;
  // paiement validé pendant que cet écran est ouvert (Wave Business vérifie tout seul, ou le gérant) : on passe à l'annonce du code
  clearTimeout(waveSheet.t);
  const watch = async () => {
    if (!document.getElementById('sProof')) return;   // écran fermé ou remplacé
    let d = null; try { d = await api('/payment/' + encodeURIComponent(w.ref)); } catch (e) {}
    if (d && (d.status === 'success' || d.status === 'paid_no_stock')) { LS.set('mwWave', null); return paidSheet(w.ref, 1); }
    if (d && d.status === 'cancelled') { LS.set('mwWave', null); closeSheet(); return; }
    waveSheet.t = setTimeout(watch, document.hidden ? 15000 : 4000);
  };
  waveSheet.t = setTimeout(watch, 4000);
  const num = String(w.num || '').replace(/\D/g, '');
  sheet(`<div class="ok-ic" style="${st}">${ic}</div><h3 class="center">Paiement ${n} · ${F(w.amount)}</h3>
    <p class="center small muted">${esc(w.label)}</p>
    <ol class="steps">${num ? `<li>Envoie <b>${F(w.amount)}</b> par ${n} au numéro du gérant :<br><b class="code" style="font-size:20px;letter-spacing:.06em">${esc(num.replace(/(\d{2})(?=\d)/g, '$1 '))}</b> <a href="#" id="sNum">copier</a></li>`
      : `<li>Paie <b>${F(w.amount)}</b> dans ton application ${n}${w.url ? ` (<a href="#" id="sWave">rouvrir ${n}</a>)` : ''}.</li>`}
      <li>Fais une <b>capture d’écran</b> du reçu ${n}.</li><li>Envoie-la ici : le gérant vérifie et ton code s’affiche.</li></ol>
    <label class="btn" for="sProof" style="margin-top:12px">Envoyer la capture du paiement</label>
    <input id="sProof" type="file" accept="image/*" hidden>
    <p class="err" id="sErr" ${err ? '' : 'hidden'}>${esc(err || '')}</p>
    ${w.op === 'wave' || !w.op ? `<button class="btn alt" type="button" id="sOther" style="background:none;font-size:14px;min-height:40px">J’ai payé avec un autre numéro Wave${w.payer ? ' (' + esc(w.payer) + ')' : ''}</button>` : ''}
    <button class="btn alt" type="button" id="sLater" style="background:none">Plus tard</button>
    <button class="btn alt" type="button" id="sDrop" style="background:none;color:var(--muted);font-size:14px;min-height:40px;margin-top:0">Annuler ce paiement ${n}</button>`);
  if ($('sWave')) $('sWave').onclick = (e) => { e.preventDefault(); openOut(w.url); };
  if ($('sNum')) $('sNum').onclick = (e) => { e.preventDefault(); navigator.clipboard?.writeText(num).then(() => toast('Numéro copié'), () => toast(num)); };
  $('sLater').onclick = () => { closeSheet(); toast('Tu pourras envoyer la capture en revenant dans l’application.'); };
  if ($('sOther')) $('sOther').onclick = async () => {
    const v = prompt('Numéro Wave avec lequel tu as payé (10 chiffres) :', w.payer || '');
    if (!v) return;
    try {
      await api(`/pay/wave/${encodeURIComponent(w.ref)}/payer`, { method: 'POST', body: JSON.stringify({ phone: v }) });
      w = { ...w, payer: v.replace(/\D/g, '').slice(-10) }; LS.set('mwWave', JSON.stringify(w));
      toast('Numéro enregistré : la vérification continue ✓'); waveSheet(w);
    } catch (e) { waveSheet(w, e.message); }
  };
  $('sDrop').onclick = async () => {
    if (!confirm(`Annuler ce paiement ${n} ? Ne le fais que si tu n’as pas payé.`)) return;
    try { if (await cancelPay(w.ref)) { closeSheet(); toast('Achat annulé : tu peux en faire un autre.'); } } catch (e) { waveSheet(w, e.message); }
  };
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
    if (n > 0) ding();   // le client attendait : son ticket est arrivé
    LS.set('mwLastPay', null); LS.set('mwWaveAuto', null); if (d.manual) LS.set('mwWave', null);
    if (d.account) {
      sheet(`<div class="ok-ic">✓</div><h3 class="center">Compte rechargé</h3><p class="center muted">${esc(d.label)} · ${F(d.amount)}<br>Crédit restant : <b>${dhm(d.account.remaining_s)}</b></p><button class="btn" id="sOk">Super !</button>`);
      $('sOk').onclick = closeSheet; refresh();
    } else if (false) {   // plus de cumul automatique après un achat : le code acheté reste un code à part (le client peut l'ajouter lui-même)
      // code suivi encore valable : le temps acheté s'ajoute à ce qui reste dessus (forfaits cumulés)
      (paidSheet.done = paidSheet.done || {})[ref] = 1;
      try {
        const r = await stackCode(d.code);
        sheet(`<div class="ok-ic">✓</div><h3 class="center">Temps ajouté à ton code</h3><p class="center muted">${esc(d.label)} · ${F(d.amount)}<br><b>+${dhm(r.added_s || 0)}</b> sur ton code <b>${esc(r.code)}</b>.</p>
          <p class="center small muted">Le routeur l’applique dans 1 à 2 minutes ; ta connexion se relance toute seule. Le code acheté (${esc(d.code)}) est rangé dans « Mes codes ».</p>
          <button class="btn" id="sOk">Super !</button>`);
        rememberCode(d.code); $('sOk').onclick = closeSheet; refresh();
        return;
      } catch (e) { toast(e.message); return paidSheet(ref, n); }
    } else if (d.code) {
      rememberCode(d.code);
      sheet(`<div class="paid-banner"><div class="ok-ic" style="margin:0 auto 6px">✓</div><b>Paiement confirmé</b><span>${esc(d.label)} · ${F(d.amount)}${d.manual ? ' · vérifié automatiquement' : ''}</span></div>
        <h3 class="center" style="margin-top:14px">Voici ton code Wi-Fi</h3>
        <div class="bigcode code">${esc(d.code)}</div>
        <p class="center small muted" style="margin:0 0 10px">Il est rangé dans « Mes codes ». Le temps démarre seulement à ta 1ʳᵉ connexion.</p>
        <a class="btn" href="http://10.10.0.1/login?username=${encodeURIComponent(d.code)}&password=${encodeURIComponent(d.code)}" style="text-decoration:none">Me connecter maintenant</a>
        <button class="btn alt" id="sUse">Suivre ce code dans l’application</button>
        <button class="btn alt" id="sCopy">Copier le code</button>
        <button class="btn alt" id="sLaterUse" style="background:none">Plus tard (je le garde pour après)</button>`);
      $('sLaterUse').onclick = () => { closeSheet(); toast('Code gardé dans « Mes codes »'); refresh(); };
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
  if (d && d.status === 'cancelled') { LS.set('mwLastPay', null); LS.set('mwWaveAuto', null); LS.set('mwWave', null); closeSheet(); return; }
  if (d && d.status === 'failed') {
    LS.set('mwLastPay', null); LS.set('mwWaveAuto', null);
    sheet(`<h3 class="center">Paiement non abouti</h3><p class="center muted">Aucun montant n’a été retiré. Tu peux réessayer.</p><button class="btn" id="sOk">Réessayer</button>`);
    $('sOk').onclick = () => { closeSheet(); go('buy'); }; return;
  }
  if (n < 40) paidSheet.t = setTimeout(() => paidSheet(ref, n + 1), 3000);
  else sheet(`<h3 class="center">Paiement en attente</h3><p class="center muted">On n’a pas encore la confirmation. Si tu as payé, ton crédit ou ton code arrive dès qu’elle est reçue.</p><button class="btn" id="sOk">D’accord</button>`), $('sOk').onclick = closeSheet;
}

// ---------- compte
function renderMe() {
  const m = ME, acct = m.kind === 'acct', ph = String(ZONE.support_phone || '');
  renderWho();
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
// ---------- Mes codes : tous les codes suivis par l'application, achetés avec mon numéro, ajoutés à mon code ou à mon compte
function rememberCode(c) {
  let l = []; try { l = JSON.parse(LS.get('mwCodes') || '[]'); } catch (e) {}
  if (!Array.isArray(l)) l = [];
  if (l[0] === c) return;
  LS.set('mwCodes', JSON.stringify([c, ...l.filter((x) => x !== c)].slice(0, 30)));
}
const CODE_ST = { merged: ['ajouté', '#18876C'], acct: ['ajouté au compte', '#18876C'], done: ['terminé', '#8696A0'], off: ['suspendu', '#C0392B'], used: ['commencé', '#0A7FA0'], new: ['jamais utilisé', '#B7791F'] };
// « Mes codes » replié : la liste ne se charge et ne s'affiche que quand le client touche le titre
let codesOpen = false, CODES = [];
// code encore valable : jamais utilisé ou en cours d'utilisation (ni terminé, ni suspendu, ni ajouté à un autre)
const codeOk = (c) => c.current ? !(ME && (ME.expired || ME.disabled)) : c.state === 'new' || c.state === 'used';
// Le routeur ne change pas de code sur un téléphone déjà connecté : il réaffiche la session en cours
const ALREADY = '<p class="center small muted" style="margin-top:10px">Déjà connecté au Wi-Fi avec un autre code ? La page Wi-Fi affichera cet autre code : touche « Me déconnecter » sur cette page, puis reviens ici et touche à nouveau le bouton.</p>';
const hsLink = (code) => 'http://10.10.0.1/login?username=' + encodeURIComponent(code) + '&password=' + encodeURIComponent(code);
function acctLink(m) { return 'http://10.10.0.1/login?username=' + encodeURIComponent(m.login) + '&password=' + encodeURIComponent(m.hs_pw || ''); }
// toucher un code de la liste : me connecter avec, le suivre dans l'application, ou ajouter son temps au code actuel
function connectSheet(code) {
  sheet(`<div class="ok-ic">✓</div><h3 class="center">Code ${esc(code)} enregistré</h3>
    <p class="center small muted">Dernière étape : connecte-toi au Wi-Fi avec ce code. Internet marche dès que le Wi-Fi l’accepte ; son temps démarre à ce moment-là.</p>
    <a class="btn" href="${hsLink(code)}" style="text-decoration:none">Me connecter au Wi-Fi</a>${ALREADY}
    <button class="btn alt" id="cOk" style="background:none">Plus tard</button>`);
  $('cOk').onclick = closeSheet;
}
function myCodeSheet(c) {
  const st = !c.current && c.state === 'new' && canStack();
  sheet(`<h3 class="center">Code <span class="code">${esc(c.code)}</span></h3><p class="center small muted">${esc(c.label)}${c.current ? ' · code suivi par l’application' : c.state === 'used' ? ' · déjà commencé' : ' · jamais utilisé'}</p>
    ${c.current ? '' : '<button class="btn" id="cUse">Utiliser ce code maintenant</button>'}
    ${st ? `<button class="btn alt" id="cStack">Ajouter son temps à mon code ${esc(ME.code)}</button>` : ''}
    <a class="btn ${c.current ? '' : 'alt'}" href="${hsLink(c.code)}" style="text-decoration:none">Me connecter au Wi-Fi avec ce code</a>${ALREADY}
    <button class="btn alt" id="cCopy" style="background:none">Copier le code</button>
    <button class="btn alt" id="cX" style="background:none">Fermer</button>`);
  $('cX').onclick = closeSheet;
  $('cCopy').onclick = () => { navigator.clipboard?.writeText(c.code).then(() => toast('Code copié'), () => toast(c.code)); };
  if ($('cUse')) $('cUse').onclick = async () => {
    $('cUse').disabled = true; $('cUse').textContent = 'Un instant…';
    try {
      await useCode(c.code); connectSheet(c.code);
    } catch (e) { toast(e.message || 'Impossible, réessaie.'); myCodeSheet(c); }
  };
  if ($('cStack')) $('cStack').onclick = async () => {
    $('cStack').disabled = true; $('cStack').textContent = 'Ajout…';
    try {
      const r = await stackCode(c.code);
      sheet(`<div class="ok-ic">✓</div><h3 class="center">Temps ajouté</h3><p class="center muted">${esc(r.label)} ajouté à ton code <b>${esc(r.code)}</b>${r.added_s ? ' (+' + dhm(r.added_s) + ')' : ''}.<br>Le routeur l’applique dans 1 à 2 minutes ; ta connexion se relance toute seule.</p><button class="btn" id="cOk">Super !</button>`);
      $('cOk').onclick = closeSheet; refresh();
    } catch (e) { toast(e.message || 'Ajout impossible, réessaie.'); myCodeSheet(c); }
  };
}
$('mCodesList').addEventListener('click', (e) => { if (e.target.closest('[data-acct]') && ME && ME.hs_pw) { location.href = acctLink(ME); return; } const b = e.target.closest('[data-mycode]'); if (!b) return; const c = CODES.find((x) => x.code === b.dataset.mycode); if (c) myCodeSheet(c); });
// accueil : « Mes codes » ouvre directement la liste dans Mon compte
$('hCodes').onclick = () => { go('me'); if (!codesOpen) $('mCodesBtn').click(); setTimeout(() => $('mCodes').scrollIntoView({ behavior: 'smooth', block: 'start' }), 80); };
$('mCodesBtn').onclick = () => {
  codesOpen = !codesOpen;
  $('mCodesList').hidden = !codesOpen; $('mCodesBtn').setAttribute('aria-expanded', String(codesOpen));
  $('mCodesChev').style.transform = codesOpen ? 'rotate(180deg)' : '';
  if (codesOpen) { if (!$('mCodesList').innerHTML) $('mCodesList').innerHTML = '<p class="small muted">Chargement…</p>'; loadCodes(); }
};
async function loadCodes() {
  let l = []; try { l = JSON.parse(LS.get('mwCodes') || '[]'); } catch (e) {}
  try {
    const r = await api('/client/codes?c=' + encodeURIComponent((Array.isArray(l) ? l : []).join(',')));
    const box = $('mCodesList'); if (!box || !codesOpen) return;
    $('mCodesN').textContent = r.codes.length ? '(' + r.codes.length + ')' : '';
    CODES = r.codes;
    // compte Wi-Fi (identifiant + mot de passe) : les achats rechargent ce compte, sans créer de code
    const a = ME && ME.kind === 'acct' ? ME : null;
    const aOk = a && !a.disabled && !a.expired && a.remaining_s > 0 && a.hs_pw;
    const acctRow = a ? `<div class="pay"${aOk ? ' data-acct style="cursor:pointer"' : ''}><div><b class="code">${esc(a.login)}</b><small>Compte Wi-Fi · chaque recharge a son code, listé ci-dessous « ajouté au compte »<br>`
      + (a.disabled ? 'suspendu' : a.expired ? 'expiré : recharge-le' : dhm(a.remaining_s) + ' restant' + (a.expires_at ? '' : ', démarre à ta prochaine connexion'))
      + (aOk ? '<br><span style="color:var(--c1,#18876C);font-weight:700">Toucher pour me connecter ›</span>' : '') + `</small></div>
      <b style="color:#18876C;font-size:13px;text-align:right">compte</b></div>` : '';
    box.innerHTML = acctRow + (r.codes.length ? r.codes.map((c) => {
      // code suivi par l'application : son état réel (terminé, suspendu…), « en cours » seulement s'il est encore valable
      const st = c.current && ME && ME.expired ? 'done' : c.current && ME && ME.disabled ? 'off' : c.state;
      const [t, col] = c.current && st === 'used' ? ['en cours', '#18876C'] : CODE_ST[st] || ['', ''];
      // état, données utilisées avec ce code, dates (achat, 1re et dernière utilisation)
      const lines = [esc(c.label) + (c.into ? ' · temps ajouté au code ' + esc(c.into) : '')];
      if (c.data_b > 0) lines.push(bytes(c.data_b) + ' utilisées');
      if (c.first) lines.push('utilisé ' + esc(dt(c.first)) + (c.last && new Date(c.last) - new Date(c.first) > 60e3 ? ' → ' + esc(dt(c.last)) : ''));
      else if (c.bought) lines.push('acheté ' + esc(dt(c.bought)));
      const ok = codeOk(c);
      if (ok) lines.push('<span style="color:var(--c1,#18876C);font-weight:700">' + (c.current ? 'Toucher pour me connecter ›' : 'Toucher pour l’utiliser ›') + '</span>');
      return `<div class="pay"${ok ? ` data-mycode="${esc(c.code)}" style="cursor:pointer"` : ''}><div><b class="code">${esc(c.code)}</b><small>${lines.join('<br>')}</small></div>
        <b style="color:${col};font-size:13px;text-align:right">${esc(t)}</b></div>`;
    }).join('') : a ? '' : '<p class="small muted">Aucun code pour le moment.</p>');
  } catch (e) { if (codesOpen && /Chargement/.test($('mCodesList').innerHTML)) $('mCodesList').innerHTML = '<p class="small muted">Liste indisponible : touche à nouveau « Mes codes » pour réessayer.</p>'; }
}
// ---------- Ma consommation : par heure (24 h), jour (30 j), semaine (12 sem.), mois (12 mois), et par code
const USAGE_TABS = [['hour', 'Heure', 'les dernières 24 heures'], ['day', 'Jour', 'les 30 derniers jours'], ['week', 'Semaine', 'les 12 dernières semaines'], ['month', 'Mois', 'les 12 derniers mois']];
async function usageSheet(p = 'day') {
  const tab = USAGE_TABS.find((t) => t[0] === p) || USAGE_TABS[1];
  const seg = `<div class="seg" style="grid-template-columns:repeat(4,1fr);margin:6px 0 14px">${USAGE_TABS.map(([k, l]) => `<button type="button" data-up="${k}" class="${k === p ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  sheet(`<h3>Ma consommation</h3>${seg}<p class="small muted">Chargement…</p>`);
  let d;
  try { d = await api('/client/usage?p=' + p); } catch (e) { $('sheetBody').querySelector('.small').textContent = e.message || 'Indisponible, réessaie.'; return; }
  if ($('sheet').hidden || !$('sheetBody').querySelector(`[data-up="${p}"].on`)) return;   // fenêtre fermée ou autre période choisie entre-temps
  const at = (k) => new Date(k + ':00');
  const lab = (k, i, n) => {
    const x = at(k);
    if (p === 'hour') return i % 6 === 0 || i === n - 1 ? x.getHours() + 'h' : '';
    if (p === 'day') return i % 5 === 0 || i === n - 1 ? String(x.getDate()) : '';
    if (p === 'week') return i % 3 === 0 || i === n - 1 ? x.toLocaleDateString('fr-FR', { day: 'numeric', month: 'numeric' }) : '';
    return x.toLocaleDateString('fr-FR', { month: 'narrow' });
  };
  const full = (k) => {
    const x = at(k);
    if (p === 'hour') return x.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' }) + ', ' + x.getHours() + ' h – ' + (x.getHours() + 1) + ' h';
    if (p === 'day') return x.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    if (p === 'week') { const e = new Date(x); e.setDate(e.getDate() + 6); return 'Semaine du ' + x.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ' au ' + e.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }); }
    return x.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  };
  const s = d.series, n = s.length, max = Math.max(1, ...s.map((x) => x.dl + x.ul));
  const tot = d.total.dl + d.total.ul;
  sheet(`<h3>Ma consommation</h3>${seg}
    <div class="stat"><b style="white-space:nowrap">${bytes(tot)}</b><small>sur ${tab[2]} · ↓ ${bytes(d.total.dl)} reçues · ↑ ${bytes(d.total.ul)} envoyées</small></div>
    <div class="chart" style="gap:${n > 14 ? 2 : 6}px;height:120px" aria-label="Consommation sur ${tab[2]}">${s.map((x, i) => `<div data-ui="${i}" class="${i === n - 1 ? 'today' : ''}" style="cursor:pointer">
      <i style="height:${x.dl + x.ul > 0 ? Math.max(4, Math.round((x.dl + x.ul) / max * 90)) : 3}px"></i><span style="white-space:nowrap">${lab(x.k, i, n)}</span></div>`).join('')}</div>
    <p class="small" id="uPick" style="min-height:20px;margin:10px 0 0">${tot ? 'Touche une barre pour voir le détail.' : 'Aucune donnée utilisée sur cette période.'}</p>
    ${d.by_code.length ? `<h3 style="margin-top:18px">${d.kind === 'acct' ? 'Mon compte' : 'Par code'}</h3>` + d.by_code.map((c) => `<div class="pay"><div><b class="code">${esc(c.code)}</b><small>${esc(c.label || (d.kind === 'acct' ? 'Compte Wi-Fi' : ''))}${c.label || d.kind === 'acct' ? ' · ' : ''}↓ ${bytes(c.dl)} · ↑ ${bytes(c.ul)}</small></div>
      <b style="text-align:right">${bytes(c.dl + c.ul)}</b></div>`).join('') : ''}
    <button class="btn alt" type="button" id="uClose" style="margin-top:16px">Fermer</button>`);
  $('uClose').onclick = closeSheet;
  $('sheetBody').querySelector('.chart').onclick = (e) => {
    const b = e.target.closest('[data-ui]'); if (!b) return; const x = s[+b.dataset.ui];
    $('uPick').innerHTML = `<b>${esc(full(x.k))}</b> : ${bytes(x.dl + x.ul)} (↓ ${bytes(x.dl)} · ↑ ${bytes(x.ul)})`;
  };
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-usage]')) { usageSheet('day'); return; }
  const t = e.target.closest('[data-up]'); if (t && !t.classList.contains('on')) usageSheet(t.dataset.up);
});
$('mOut').onclick = () => { if (confirm('Se déconnecter de Mon Wi-Fi ?')) logout(); };

// ---------- démarrage
if ('serviceWorker' in navigator && !window.Capacitor) navigator.serviceWorker.register('sw.js').catch(() => {});
if (!LS.get('mwId')) idScreen('phone');
else if (TOKEN) { start(); if (idle()) lockShow(); } else {
  showLogin(); if (idle()) lockShow();
  const p = sessionStorage.getItem('mwPaid'); if (p) { sessionStorage.removeItem('mwPaid'); paidSheet(p); }
}

// iPhone : installation sur l'écran d'accueil (Safari), sans App Store
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-iosinst]')) return;
  const share = '<svg viewBox="0 0 24 24" style="width:22px;height:22px;vertical-align:-5px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round"><path d="M12 15V3M8 7l4-4 4 4M5 11v9h14v-9"/></svg>';
  const safari = /Safari/.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);
  sheet(`<h3 class="center">Installer Mon Wi-Fi sur l’iPhone</h3>
    ${safari ? '' : '<p class="err">Ouvre d’abord cette page dans <b>Safari</b> : seul Safari peut l’installer.</p>'}
    <ol class="steps"><li>En bas de Safari, touche le bouton <b>Partager</b> ${share}</li>
      <li>Fais défiler et touche <b>« Sur l’écran d’accueil »</b>.</li>
      <li>Touche <b>« Ajouter »</b> : l’icône Mon Wi-Fi apparaît sur ton écran, comme une application.</li></ol>
    <p class="center small muted">Ouvre ensuite Mon Wi-Fi depuis cette icône : tes codes et ton compte y sont gardés.</p>
    <button class="btn" id="iosOk">J’ai compris</button>`);
  $('iosOk').onclick = closeSheet;
});

// « Me connecter au Wi-Fi » dans l'application Android (version 1.10 et plus) : la connexion au routeur passe par
// le Wi-Fi, faite par l'application. Le navigateur, lui, part par les données mobiles quand le Wi-Fi n'a pas encore
// internet : page blanche. Ancienne application ou navigateur : le lien s'ouvre comme avant.
document.addEventListener('click', async (e) => {
  const a = e.target.closest('a[href^="http://10.10.0.1/login?"]');
  const HS = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WZHotspot;
  if (!a || !HS) return;
  e.preventDefault(); e.stopPropagation();
  if (a.dataset.busy) return;
  const label = a.textContent; a.dataset.busy = '1'; a.textContent = 'Connexion au Wi-Fi…';
  let r = null; try { r = await HS.login({ url: a.href }); } catch (x) {}
  a.textContent = label; delete a.dataset.busy;
  const st = r && r.state;
  if (st === 'ok') {
    toast('Connecté au Wi-Fi ✓ Internet marche.');
    try { if (typeof closeSheet === 'function') closeSheet(); } catch (x) {}
    setTimeout(() => location.reload(), 1500);
  } else if (st === 'refused') {
    const m = String(r.error || '');
    alert(/already|déjà|no more sessions/i.test(m) ? 'Ce code est déjà utilisé sur un autre téléphone.' : /expired|expir|limit|uptime/i.test(m) ? 'Le temps de ce code est terminé.'
      : /invalid|incorrect|not found|introuvable/i.test(m) ? 'Le Wi-Fi ne reconnaît pas ce code. Si tu viens de l\'acheter, attends une minute puis réessaie.'
      : 'Le Wi-Fi a refusé ce code' + (m ? ' : ' + m : '.'));
  } else if (st === 'nowifi') {
    alert('Ton téléphone n\'est pas connecté au Wi-Fi de la zone. Ouvre les réglages Wi-Fi, choisis le Wi-Fi de la zone (réponds « Rester connecté » s\'il dit « pas d\'accès internet »), puis reviens toucher ce bouton.');
  } else {
    alert('Le routeur du Wi-Fi ne répond pas. Vérifie que tu es bien sur le Wi-Fi de la zone, puis réessaie.' + (r && r.error ? '\n\n(détail : ' + String(r.error).slice(0, 120) + ')' : ''));
  }
}, true);
