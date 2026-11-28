// Valeurs par défaut d'une nouvelle zone (utilisées par le tableau de bord et par scripts/create-zone.js)
const COUNTRIES = {
  CI: { dial: '225', methods: ['OM_CI', 'MTN_CI', 'MOOV_CI', 'WAVE_CI'] },
  BJ: { dial: '229', methods: ['MTN_BJ', 'MOOV_BJ'] },
  TG: { dial: '228', methods: ['MOOV_TG', 'TMONEY_TG'] },
  SN: { dial: '221', methods: ['OM_SN', 'WAVE_SN', 'FREE_SN'] },
  ML: { dial: '223', methods: ['OM_ML', 'MOOV_ML'] },
  BF: { dial: '226', methods: ['OM_BF', 'MOOV_BF', 'WAVE_BF'] },
};
// profile = nom EXACT du profil MikroTik ; uptime = temps de connexion du ticket
// rate_up_k / rate_down_k = débit max par client en kbit/s ; shared_users = appareils en même temps
const FORFAITS = [
  { profile: '1H',  label: '1 heure',   price: 100,  uptime: '1h',  sort: 1, category: 'smartphone', rate_up_k: 1000, rate_down_k: 3000, shared_users: 1 },
  { profile: '24H', label: '24 heures', price: 200,  uptime: '1d',  sort: 2, category: 'smartphone', rate_up_k: 1000, rate_down_k: 4000, shared_users: 1 },
  { profile: '7J',  label: '7 jours',   price: 1000, uptime: '7d',  sort: 3, category: 'smartphone', rate_up_k: 2000, rate_down_k: 5000, shared_users: 1 },
  { profile: '30J', label: '30 jours',  price: 3000, uptime: '30d', sort: 4, category: 'smartphone', rate_up_k: 2000, rate_down_k: 6000, shared_users: 2 },
];

const VALIDITY = { '1h': 3600, '1d': 86400, '7d': 604800, '30d': 2592000 };

// Crée une zone et ses 4 forfaits ; renvoie la ligne zones complète
async function createZone(db, { name, country = 'CI', support_phone = null, ssid = null, locality = null }) {
  const c = COUNTRIES[country];
  if (!c) throw new Error('Pays inconnu : ' + Object.keys(COUNTRIES).join(', '));
  const client = await db.connect();
  try {
    await client.query('begin');
    const { rows: [z] } = await client.query(
      `insert into zones(name,country,dial_code,methods,support_phone,ssid,locality)
       values($1,$2,$3,$4,$5,$6,$7) returning *`,
      [name, country, c.dial, c.methods, support_phone, ssid, locality]);
    for (const f of FORFAITS) {
      await client.query(
        `insert into pricings(zone_id,profile,label,price,uptime,sort,category,rate_up_k,rate_down_k,shared_users,validity_s)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [z.id, f.profile, f.label, f.price, f.uptime, f.sort, f.category, f.rate_up_k, f.rate_down_k, f.shared_users,
         VALIDITY[f.uptime]]);   // délai d'utilisation par défaut = durée du forfait
    }
    await client.query('commit');
    return z;
  } catch (e) { await client.query('rollback').catch(() => {}); throw e; }
  finally { client.release(); }
}

module.exports = { COUNTRIES, FORFAITS, createZone };
