// Crée une zone + les 4 forfaits, puis affiche ZONE_ID et ROUTER_TOKEN
//   npm run zone:create -- "VILLAGE WI-FI" CI 2250700000000
// (Plus simple : bouton « ＋ Nouvelle zone » du tableau de bord.)
require('dotenv').config();
// Adresse publique : PUBLIC_URL, sinon celle fournie par Render ou Railway
if (!process.env.PUBLIC_URL) {
  const auto = process.env.RENDER_EXTERNAL_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "");
  if (auto) process.env.PUBLIC_URL = auto;
}
const { Pool } = require('pg');
const { createZone } = require('../src/defaults');
const db = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /@(localhost|127.0.0.1)[:/]/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });

(async () => {
  const [name = 'VILLAGE WI-FI', country = 'CI', support = null] = process.argv.slice(2);
  await db.query('alter table zones add column if not exists ssid text');
  await db.query('alter table zones add column if not exists locality text');
  const z = await createZone(db, { name, country, support_phone: support });
  const url = process.env.PUBLIC_URL;
  console.log('\nZone créée :', z.name);
  console.log('ZONE_ID      =', z.id);
  console.log('ROUTER_TOKEN =', z.router_token, '  (secret ! à ne mettre que dans le routeur)');
  console.log('\nURL de synchro à mettre dans 02-sync-tickets.rsc :');
  console.log(`${url}/api/router/sync?zone=${z.id}&token=${z.router_token}`);
  console.log('\nLien d\'achat pour login.html :', `${url}/acheter.html?zone=${z.id}`);
  console.log('Tableau de bord :', `${url}/admin.html  (mot de passe = ADMIN_PASSWORD du .env)`);
  await db.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
