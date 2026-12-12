// =====================================================================
//  Moneroo — Wave, Orange Money, MTN MoMo et Moov Money (Côte d'Ivoire) confirmés automatiquement
//  docs.moneroo.io : payments/standard-integration, payments/transaction-verification, introduction/webhooks
//
//  1. POST /v1/payments/initialize  (Bearer clé secrète) -> data.checkout_url (le client paie chez Moneroo)
//  2. GET  /v1/payments/:id/verify                     -> data.status : initiated | pending | success | failed | cancelled
//  3. Notification POST (webhook) payment.success / payment.failed / payment.cancelled,
//     en-tête X-Moneroo-Signature = HMAC-SHA256(secret du webhook, corps), en hexadécimal
//
//  Variables Railway : MONEROO_SECRET_KEY (clé secrète, de test d'abord), MONEROO_WEBHOOK_SECRET (secret du webhook)
// =====================================================================
const crypto = require('crypto');
const clean = (v) => String(v || '').trim().replace(/^["']|["']$/g, '').trim();
const KEY = clean(process.env.MONEROO_SECRET_KEY);
const SECRET = clean(process.env.MONEROO_WEBHOOK_SECRET);
const BASE = (process.env.MONEROO_BASE_URL || 'https://api.moneroo.io').replace(/\/+$/, '');
// moyen de paiement de l'application -> code Moneroo (Côte d'Ivoire, francs CFA)
const METHODS = { wave: 'wave_ci', orange: 'orange_ci', mtn: 'mtn_ci', moov: 'moov_ci' };
const BY_CODE = { wave_ci: 'WAVE', orange_ci: 'OM', mtn_ci: 'MTN', moov_ci: 'MOOV' };
console.log(`Moneroo : ${KEY ? 'paiement automatique activé (clé ' + KEY.length + ' caractères)' : 'clé absente'}` +
  `${KEY ? ', notification ' + (SECRET ? 'protégée par secret' : 'SANS secret : vérification par interrogation de Moneroo seulement') : ''}`);

// opérateurs confiés à Moneroo (MONEROO_OPS, ex. « orange,mtn,moov,wave ») : par défaut Orange, MTN, Moov.
// Wave reste sur le lien de paiement Wave Business (ou l'API Wave Checkout quand elle est activée).
const OPS = new Set((clean(process.env.MONEROO_OPS) || 'orange,mtn,moov').toLowerCase().split(/[\s,;]+/).filter((k) => METHODS[k]));
const configured = () => !!KEY;
const supports = (op) => configured() && OPS.has(op);

async function call(method, path, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Moneroo ${r.status} ${data.message || ''}`.trim());
  return data;
}

// Paiement : montant entier en francs CFA ; un seul moyen proposé (celui choisi par le client dans l'application)
async function createPayment({ amount, ref, op, phone, description, returnUrl, email }) {
  const tel = String(phone || '').replace(/\D/g, '');
  const body = {
    amount: Math.round(Number(amount)), currency: 'XOF', description: String(description || 'Forfait Wi-Fi').slice(0, 200),
    return_url: returnUrl,
    customer: { email, first_name: 'Client', last_name: tel ? tel.slice(-8) : 'Wi-Fi', ...(tel ? { phone: tel } : {}) },
    metadata: { ref },
  };
  if (METHODS[op]) body.methods = [METHODS[op]];
  const d = await call('POST', '/v1/payments/initialize', body);
  const x = d.data || d;
  if (!x.id || !x.checkout_url) throw new Error('Moneroo : réponse incomplète');
  return { id: String(x.id), url: x.checkout_url };
}

// État vérifié auprès de Moneroo : success seulement si la devise et le montant sont bons
async function getStatus(id, expected) {
  const d = await call('GET', '/v1/payments/' + encodeURIComponent(id) + '/verify');
  const x = d.data || d, st = String(x.status || '');
  const method = BY_CODE[(x.capture || {}).method] || BY_CODE[x.method] || null;
  if (st === 'success') {
    const amount = Number(x.amount), cur = String(x.currency || (x.currency_code) || 'XOF').toUpperCase();
    if (cur !== 'XOF' || !(amount >= Number(expected))) return { state: 'pending', method, mismatch: true, payment: x };
    return { state: 'success', method, payment: x };
  }
  if (st === 'failed' || st === 'cancelled') return { state: 'failed', method, payment: x };
  return { state: 'pending', method, payment: x };
}

// Notification : signature HMAC-SHA256 du corps brut (ou du JSON reformé, comme dans l'exemple Node de Moneroo)
function verify(headers, raw) {
  if (!SECRET) return false;
  const sig = String(headers['x-moneroo-signature'] || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sig)) return false;
  const h = (b) => crypto.createHmac('sha256', SECRET).update(b).digest('hex');
  const tries = [h(raw)];
  try { tries.push(h(JSON.stringify(JSON.parse(raw.toString('utf8'))))); } catch (e) {}
  return tries.some((w) => safeEq(w, sig));
}
function safeEq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { configured, supports, createPayment, getStatus, verify };
