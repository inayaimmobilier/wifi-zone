// =====================================================================
//  Wave Checkout (API Wave Business) — paiement Wave confirmé automatiquement
//  docs.wave.com/checkout et docs.wave.com/webhook
//
//  1. POST /v1/checkout/sessions  (Bearer clé API)  -> wave_launch_url (le client paie dans Wave)
//  2. GET  /v1/checkout/sessions/:id                -> checkout_status (open|complete|expired), payment_status (processing|cancelled|succeeded)
//  3. Notification POST (webhook) checkout.session.completed, en-tête Wave-Signature: t=<ts>,v1=<hmac>
//     hmac = HMAC-SHA256(secret, t + corps brut), en hexadécimal. Ou bien « secret partagé » : Authorization: Bearer <secret>.
//
//  Variables Railway : WAVE_API_KEY (clé API, avec l'accès « Checkout »), WAVE_WEBHOOK_SECRET (secret de la notification)
// =====================================================================
const crypto = require('crypto');
const clean = (v) => String(v || '').trim().replace(/^["']|["']$/g, '').trim();
const KEY = clean(process.env.WAVE_API_KEY);
const SECRET = clean(process.env.WAVE_WEBHOOK_SECRET);
const BASE = (process.env.WAVE_BASE_URL || 'https://api.wave.com').replace(/\/+$/, '');
console.log(`Wave : ${KEY ? 'paiement automatique activé (clé ' + KEY.length + ' caractères)' : 'clé API absente (paiement par lien ou numéro)'}` +
  `${KEY ? ', notification ' + (SECRET ? 'protégée par secret' : 'SANS secret : vérification par interrogation de Wave seulement') : ''}`);

const configured = () => !!KEY;

async function call(method, path, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = data.error || data;
    throw new Error(`Wave ${r.status} ${e.code || ''} ${e.message || ''}`.trim());
  }
  return data;
}

// session de paiement : montant entier en francs CFA (XOF n'a pas de décimales)
async function createSession({ amount, ref, successUrl, errorUrl }) {
  const s = await call('POST', '/v1/checkout/sessions', {
    amount: String(Math.round(Number(amount))), currency: 'XOF',
    success_url: successUrl, error_url: errorUrl, client_reference: ref,
  });
  if (!s.id || !s.wave_launch_url) throw new Error('Wave : réponse incomplète');
  return { id: s.id, url: s.wave_launch_url };
}

// état d'une session : success (payé), failed (expiré ou annulé), pending
async function getStatus(id) {
  const s = await call('GET', '/v1/checkout/sessions/' + encodeURIComponent(id));
  if (s.checkout_status === 'complete' && s.payment_status === 'succeeded') return { state: 'success', session: s };
  if (s.checkout_status === 'expired' || s.payment_status === 'cancelled') return { state: 'failed', session: s };
  return { state: 'pending', session: s };
}

// notification : signature (t=…,v1=…) ou secret partagé (Bearer). Sans secret configuré : refusée ici,
// le paiement est alors confirmé en interrogeant Wave (page du ticket, application).
function verify(headers, raw) {
  if (!SECRET) return false;
  const auth = String(headers.authorization || '');
  if (auth.startsWith('Bearer ')) return safeEq(auth.slice(7).trim(), SECRET);
  const sig = String(headers['wave-signature'] || '');
  const parts = sig.split(',').map((x) => x.trim().split('='));
  const t = (parts.find(([k]) => k === 't') || [])[1];
  const v1 = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !v1.length || !/^\d+$/.test(t)) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;   // plus de 5 minutes : rejouée
  const want = crypto.createHmac('sha256', SECRET).update(t + raw.toString('utf8')).digest('hex');
  return v1.some((v) => safeEq(v, want));
}
function safeEq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { configured, createSession, getStatus, verify };
