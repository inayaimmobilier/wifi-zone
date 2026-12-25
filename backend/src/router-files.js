// Fichiers à installer sur le MikroTik d'une zone, générés depuis le tableau de bord.
const fs = require('fs');
const path = require('path');

// Script de synchronisation (même contenu que mikrotik/02-sync-tickets.rsc, adresse déjà remplie)
function syncScript(syncUrl, zoneName) {
  return `# =====================================================================
#  SYNCHRO DES TICKETS — zone « ${zoneName.replace(/[\r\n]/g, ' ')} »
#  Fichier généré par le tableau de bord. Il contient le jeton SECRET du
#  routeur : importe-le, puis supprime-le de Files. Ne le partage pas.
#    /import file-name=sync-zone.rsc
#    /file remove [find name="sync-zone.rsc"]
# =====================================================================

:global SYNCURL "${syncUrl}"

:do { /certificate settings set builtin-trust-anchors=trusted } on-error={}
:do { /system scheduler remove [find name=sync-tickets] } on-error={}
:do { /system script remove [find name=sync-tickets] } on-error={}

/system script add name=sync-tickets comment=$SYNCURL policy=ftp,reboot,read,write,test,policy source={
  :local url [/system script get [find name="sync-tickets"] comment]
  :local ok true
  :do { /file remove [find name="sync.rsc"] } on-error={}
  :onerror err in={
    /tool fetch url=$url mode=https check-certificate=yes dst-path=sync.rsc output=file
  } do={
    :set ok false
    :log warning ("sync-tickets : telechargement impossible : " . $err)
  }
  :if ($ok) do={
    :delay 1s
    :if ([:len [/file find name="sync.rsc"]] > 0) do={
      :onerror err in={ /import file-name=sync.rsc verbose=no } do={
        :log warning ("sync-tickets : import impossible : " . $err)
      }
      :do { /file remove [find name="sync.rsc"] } on-error={}
    }
  }
}

/system scheduler add name=sync-tickets interval=30s on-event=sync-tickets start-time=startup policy=ftp,reboot,read,write,test,policy
/system script run sync-tickets
:log info "sync-tickets installe. Verifie : /ip hotspot user print count-only"
`;
}

// Portail captif (hotspot/login.html) personnalisé pour une zone
const DIR = path.join(__dirname, '..', 'portal');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const HEX = /^#[0-9a-f]{6}$/i;
const DEFAULT = { color: '#0E5A49', accent: '#F2A93B' };
// Couleur un peu plus claire (dégradé de l'en-tête)
function lighten(hex, k) {
  const n = parseInt(hex.slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (255 - v) * k));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
// Texte d'encre lisible sur la couleur d'accent (foncé sur fond clair, blanc sur fond foncé)
function inkOn(hex) {
  const n = parseInt(hex.slice(1), 16), l = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return l > 150 ? '#2A1A00' : '#FFFFFF';
}
// Contraste (WCAG) : luminance relative, rapport entre deux couleurs
const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const lum = (hex) => { const c = rgbOf(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const mix = (hex, to, k) => { const a = rgbOf(hex), b = rgbOf(to); return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * k).toString(16).padStart(2, '0')).join(''); };
// La couleur de la zone utilisée comme texte : assombrie (fond clair) ou éclaircie (fond sombre) jusqu'à être lisible
function readable(hex, bg, toward) { for (let k = 0; k <= 1; k += 0.05) { const c = mix(hex, toward, k); if (ratio(c, bg) >= 4.5) return c; } return toward; }
function colors(zone) {
  const p = zone.portal || {};
  const color = HEX.test(p.color || '') ? p.color : DEFAULT.color, accent = HEX.test(p.accent || '') ? p.accent : DEFAULT.accent;
  // texte posé sur la couleur de la zone : blanc ou encre, celui qui se lit le mieux
  const onBrand = ratio('#FFFFFF', color) >= Math.min(4.5, ratio('#16150F', color)) ? '#FFFFFF' : '#16150F';
  return { color, color2: lighten(color, 0.22), accent, ink: inkOn(accent), onBrand,
    inkL: readable(color, '#FFFDF8', '#000000'), inkD: readable(color, '#1A1915', '#FFFFFF') };
}
// Police des titres servie par notre serveur (autorisé avant connexion) ; sinon la police du téléphone prend le relais
const fontCss = (site) => !site ? '' : [[500, '100 549'], [700, '550 900']].map(([w, r]) =>
  `@font-face{font-family:"Barlow Condensed";font-style:normal;font-weight:${r};font-display:swap;src:url(${site}/fonts/barlow-condensed-latin-${w}-normal.woff2) format("woff2")}`).join('');

// Publicités en cours de la zone, telles qu'envoyées au portail
// vid : adresse de la vidéo sur le serveur (lue avant connexion grâce au walled garden), l'image sert d'aperçu
const adsOf = (zone, site) => (zone.ads || []).map((a) => ({ id: a.id, t: a.title, img: a.image, txt: a.text || '', lk: a.link_kind, l: a.link || '',
  p: a.placement, s: a.seconds, w: a.weight, ac: !!a.auto_close, m: a.moment || 'before', a: a.audience || 'all',
  vid: a.video_v && site ? `${site}/api/ad/video/${a.id}?v=${a.video_v}` : '' }));
const safeJson = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/\$/g, '\\u0024');

function portalPage(site, zone) {
  const p = zone.portal || {}, c = colors(zone);
  const cfg = {
    site, zone: zone.id, name: zone.name, locality: zone.locality || '',
    phone: zone.support_phone || '', dial: zone.dial_code || '225',
    tagline: p.tagline || '', notice: p.notice || '', best: p.best || '', logo: p.logo || '',
    trial: [5, 10, 15, 30].includes(zone.trial_min) ? zone.trial_min : 0,   // essai gratuit (minutes)
    ads: adsOf(zone, site).filter((a) => a.m !== 'after'),
    promos: zone.promos || [],   // promos gratuites en cours (bouton 🎁)
  };
  // JSON sûr dans une balise <script> et sans « $( » (syntaxe réservée du hotspot MikroTik)
  const json = JSON.stringify(cfg).replace(/</g, '\\u003c').replace(/\$/g, '\\u0024');
  return read('login.html')
    .replace('/*__CONFIG__*/null', json)
    .replace(/<meta name="theme-color" content="#[0-9A-Fa-f]{6}">/, `<meta name="theme-color" content="${c.color}">`)
    .replace('</head>', `<style>${fontCss(site)}:root{--brand:${c.color};--brand2:${c.color2};--accent:${c.accent};--accent-ink:${c.ink};--on-brand:${c.onBrand};--brand-ink-l:${c.inkL};--brand-ink-d:${c.inkD}}</style>\n</head>`);
}

// Les 3 pages du hotspot d'une zone, aux couleurs de la zone (envoyées au routeur par la synchro)
function hotspotFiles(site, zone) {
  const c = colors(zone);
  const brand = (html) => html.replace(/#126B57/gi, c.color);
  return { 'login.html': portalPage(site, zone), 'alogin.html': brand(read('alogin.html')).replace(/__SITE__/g, site), 'status.html': brand(read('status.html')).replace(/__SITE__/g, site).replace(/__ZONE__/g, zone.id)
    .replace('/*__ADS__*/[]', () => safeJson(adsOf(zone, site).filter((a) => a.m !== 'before'))).replace('__ADSITE__', site) };
}

module.exports = { syncScript, portalPage, hotspotFiles, HEX };
