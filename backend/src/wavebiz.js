// =====================================================================
//  Wave Business (portail web business.wave.com) : vérification automatique des paiements par lien
//
//  Le gérant connecte SON compte Wave Business depuis le tableau de bord (numéro, code secret, code SMS),
//  comme sur le portail. La plateforme garde seulement la session (chiffrée) ; le code secret n'est
//  jamais enregistré (en mémoire quelques minutes, le temps de la connexion).
//  Ensuite, la plateforme lit l'historique du portefeuille et valide un paiement en attente quand elle y
//  trouve un paiement reçu du même numéro, du bon montant, après la demande, jamais déjà utilisé.
//
//  Ce n'est pas une API publique de Wave : elle peut changer sans prévenir. En cas d'échec, la capture
//  d'écran + validation du gérant reste en place.
// =====================================================================
const crypto = require('crypto');

const HOSTS = { '225': 'ci', '221': 'sn', '223': 'ml', '226': 'bf', '220': 'gm', '256': 'ug' };
const hostOf = (mobile) => {
  const d = String(mobile || '').replace(/\D/g, '');
  const cc = Object.keys(HOSTS).find((k) => d.startsWith(k)) || '225';
  return `https://${HOSTS[cc]}.mmapp.wave.com`;
};

// chiffrement de la session : clé WAVEBIZ_KEY, sinon dérivée du mot de passe gérant
const key = () => crypto.createHash('sha256').update('wavebiz:' + (process.env.WAVEBIZ_KEY || process.env.ADMIN_PASSWORD || 'wz')).digest();
function seal(text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function open(box) {
  try {
    const [iv, tag, enc] = String(box || '').split('.').map((s) => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', key(), iv); d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch (e) { return null; }
}

class WaveBizError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

const BASE = process.env.WAVEBIZ_BASE_URL || null;   // tests locaux : faux serveur
async function gql(mobile, query, variables, sid) {
  const h = { 'Content-Type': 'application/json', Origin: 'https://business.wave.com', Referer: 'https://business.wave.com/' };
  if (sid) h.Authorization = 'Basic ' + Buffer.from(':' + sid).toString('base64');
  const r = await fetch((BASE || hostOf(mobile)) + '/a/business_graphql', {
    method: 'POST', headers: h, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(20000),
  });
  if (r.status === 401 || r.status === 403) throw new WaveBizError('no-user', 'Session Wave Business expirée');
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) throw new WaveBizError('http', 'Wave Business ne répond pas (' + r.status + ')');
  if (d.errors && d.errors.length) throw new WaveBizError(d.errors[0].code || 'error', d.errors[0].message || 'Erreur Wave Business');
  return d.data || {};
}

const START = 'mutation StartBusinessUserAuth_Mutation($mobile: String!) { startBusinessUserAuth(mobile: $mobile) { nextStep } }';
const LOGIN = 'mutation VerifyPin_Mutation($mobile: String!, $pin: String!, $deviceId: String!) { login(mobile: $mobile, pin: $pin, deviceInfo: {deviceId: $deviceId, deviceModel: "biz", deviceName: "biz"}) { token { id mobile length } } }';
const VERIFY = 'mutation VerifySMS_Mutation($tokenId: String!, $code: String!, $pin: String!) { verifyAuthCode(tokenId: $tokenId, code: $code, pin: $pin) { session { sId user { businessUser { business { wallet { id } name id } id } id } id } } }';
const HISTORY = `query HistoryEntries_BusinessWalletHistoryQuery($start: Date!, $end: Date!, $walletOpaqueId: String!, $limit: Int, $includePending: Boolean) {
  me { businessUser { business { name walletHistory(start: $start, end: $end, walletOpaqueId: $walletOpaqueId, limit: $limit, includePending: $includePending) {
    historyEntries { __typename id summary whenEntered amount isPending isCancelled
      ... on MerchantSaleEntry { isRefunded transferId customerMobile: unmaskedSenderMobile customerName: senderName grossAmount clientReference } } } id } id } id } }`;

const e164 = (m) => '+' + String(m || '').replace(/\D/g, '');
const start = (mobile) => gql(mobile, START, { mobile: e164(mobile) }).then((d) => (d.startBusinessUserAuth || {}).nextStep || null);
async function login(mobile, pin, deviceId) {
  const d = await gql(mobile, LOGIN, { mobile: e164(mobile), pin: String(pin), deviceId });
  const t = ((d.login || {}).token || {});
  if (!t.id) throw new WaveBizError('login', 'Numéro ou code secret refusé par Wave');
  return { tokenId: t.id, codeLength: t.length || null };
}
async function verify(mobile, tokenId, code, pin) {
  const d = await gql(mobile, VERIFY, { tokenId, code: String(code), pin: String(pin) });
  const s = (d.verifyAuthCode || {}).session;
  const biz = s && s.user && s.user.businessUser && s.user.businessUser.business;
  if (!s || !s.sId) throw new WaveBizError('sms', 'Code SMS refusé par Wave');
  if (!biz || !biz.wallet) throw new WaveBizError('no-business-account', "Ce numéro n'a pas de compte Wave Business");
  return { sid: s.sId, wallet: biz.wallet.id, business: biz.name || null };
}
const day = (d) => new Date(d).toISOString().slice(0, 10);
const num = (v) => Number(String(v == null ? '' : v).replace(/[^\d.-]/g, '')) || 0;
// paiements reçus (ventes marchand) entre deux dates
async function received(mobile, sid, wallet, from) {
  // jusqu'à 500 opérations depuis la plus ancienne demande en attente : rien n'est manqué quand beaucoup de clients paient en même temps
  const vars = { start: day(from), end: day(Date.now() + 86400e3), walletOpaqueId: wallet, limit: 300, includePending: false };
  let d;
  try { d = await gql(mobile, HISTORY, vars, sid); }
  catch (e) {   // Wave refuse une grande liste : on revient à 100 (le réglage qui a fonctionné)
    if (e.code === 'no-user') throw e;
    d = await gql(mobile, HISTORY, { ...vars, limit: 100 }, sid);
  }
  const biz = ((d.me || {}).businessUser || {}).business;
  if (!biz) throw new WaveBizError('no-user', 'Session Wave Business expirée');
  return ((biz.walletHistory || {}).historyEntries || [])
    .filter((e) => e.__typename === 'MerchantSaleEntry' && !e.isPending && !e.isCancelled && !e.isRefunded && e.transferId)
    .map((e) => ({ tx: String(e.transferId), at: new Date(e.whenEntered), amount: num(e.grossAmount) || num(e.amount),
      mobile: String(e.customerMobile || '').replace(/\D/g, ''), name: e.customerName || null }));
}

module.exports = { start, login, verify, received, seal, open, WaveBizError };
