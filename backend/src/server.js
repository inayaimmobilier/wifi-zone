// =====================================================================
//  Wi-Fi Zone Village — serveur de vente automatique de tickets
//  Client -> page d'achat -> CinetPay (Mobile Money) -> notification -> ticket
//  MikroTik <- /api/router/sync (le routeur vient chercher ses tickets)
// =====================================================================
require('dotenv').config();
// Adresse publique : PUBLIC_URL, sinon celle fournie par Render ou Railway
if (!process.env.PUBLIC_URL) {
  const auto = process.env.RENDER_EXTERNAL_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "");
  if (auto) process.env.PUBLIC_URL = auto;
}
// Tolère une adresse saisie sans "https://" ou avec un "/" final
if (process.env.PUBLIC_URL) {
  let u = process.env.PUBLIC_URL.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  process.env.PUBLIC_URL = u;
}
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const cinetpay = require('./cinetpay');
const { networkHealth, healthWarnings } = require('./health');
const COMPTA = require('./compta');
const wave = require('./wave');
const moneroo = require('./moneroo');
const wavebiz = require('./wavebiz');
const { createZone, COUNTRIES } = require('./defaults');
const { syncScript, portalPage, hotspotFiles, HEX } = require('./router-files');
// Empreinte des pages du hotspot d'une zone : si elle change, le routeur retélécharge son portail
const portalHash = (z) => crypto.createHash('sha256').update(JSON.stringify(hotspotFiles(process.env.PUBLIC_URL, z))).digest('hex').slice(0, 16);

const { PORT = 3000, PUBLIC_URL, DATABASE_URL, STOCK_TARGET = 60 } = process.env;
for (const k of ['PUBLIC_URL', 'DATABASE_URL', 'CINETPAY_API_KEY', 'CINETPAY_API_PASSWORD']) {
  if (!process.env[k]) { console.error(`Variable manquante dans .env : ${k}`); process.exit(1); }
}

const db = new Pool({ connectionString: DATABASE_URL, ssl: /@(localhost|127.0.0.1)[:/]/.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
  max: Math.min(Math.max(parseInt(process.env.PG_POOL_MAX, 10) || 15, 5), 50), connectionTimeoutMillis: 15_000, idleTimeoutMillis: 30_000 });
db.on('error', (e) => console.error('pool', e.message));   // connexion coupée côté base : on continue
// Mise à jour automatique de la base (sans effet si déjà faite)
const migrated = (async () => {
  for (const sql of [
    'alter table zones add column if not exists ssid text',
    'alter table zones add column if not exists locality text',
    'alter table zones add column if not exists total_up_k integer',      // débit total de la zone (kbit/s)
    'alter table zones add column if not exists total_down_k integer',
    // Fréquence de synchro du routeur (secondes) : 30 s par défaut, réglable par zone
    'alter table zones add column if not exists sync_interval_s integer not null default 30',
    // Veille rapide : le routeur demande toutes les N secondes s'il y a du nouveau (0 = désactivée)
    'alter table zones add column if not exists watch_s integer not null default 5',
    // Essai gratuit (minutes par appareil et par jour, 0 = désactivé) et son débit (kbit/s)
    'alter table zones add column if not exists trial_min integer not null default 0',
    // Secours 4G : port du MikroTik où est branchée la box 4G (vide = pas de secours) + empreinte appliquée
    'alter table zones add column if not exists wan2_port text',
    'alter table zones add column if not exists wan_hash text',
    'alter table zones add column if not exists trial_rate_k integer not null default 1000',
    // Telegram propre à chaque zone (jeton du bot + Id de la discussion qui reçoit les alertes)
    'alter table zones add column if not exists telegram_token text',
    'alter table zones add column if not exists telegram_chat_id text',
    "alter table pricings add column if not exists category text not null default 'smartphone'",
    'alter table pricings add column if not exists rate_up_k integer',     // débit par client (kbit/s)
    'alter table pricings add column if not exists rate_down_k integer',
    'alter table pricings add column if not exists burst_down_k integer',   // pointe de débit quelques secondes (pages vite ouvertes), vide = aucune
    'alter table pricings add column if not exists shared_users integer',  // appareils en même temps
    // Valeurs du script 01 pour les forfaits déjà créés
    `update pricings set rate_up_k = case profile when '1H' then 1000 when '24H' then 1000 else 2000 end,
       rate_down_k = case profile when '1H' then 3000 when '24H' then 4000 when '7J' then 5000 else 6000 end,
       shared_users = case profile when '30J' then 2 else 1 end
     where rate_down_k is null`,
    // Suivi en direct : dernier rapport du routeur (clients connectés, CPU, mémoire...)
    `create table if not exists router_status (
       zone_id uuid primary key references zones(id) on delete cascade,
       reported_at timestamptz not null default now(),
       active integer not null default 0, users integer, uptime_s bigint, cpu integer,
       free_mem bigint, total_mem bigint, version text, board text,
       sessions jsonb not null default '[]'::jsonb)`,
    // Historique du nombre de connectés (un point toutes les 2 min, gardé 30 jours)
    `create table if not exists router_samples (
       zone_id uuid not null references zones(id) on delete cascade,
       at timestamptz not null default now(), active integer not null)`,
    'create index if not exists router_samples_zone_at on router_samples(zone_id, at)',
    // charge du routeur dans le temps (santé du réseau) : processeur % et mémoire libre %
    'alter table router_samples add column if not exists cpu smallint',
    'alter table router_samples add column if not exists mem_free smallint',
    // Alertes : une seule alerte ouverte par zone et par sujet
    `create table if not exists alerts (
       id bigserial primary key, zone_id uuid references zones(id) on delete cascade,
       kind text not null, level text not null default 'bad', message text not null,
       created_at timestamptz not null default now(), resolved_at timestamptz, sent text)`,
    'create unique index if not exists alerts_open_uniq on alerts(zone_id, kind) where resolved_at is null',
    // Codes suspendus : appliqué par le routeur à la synchro, confirmé par l'accusé de réception
    'alter table tickets add column if not exists disabled boolean not null default false',
    'alter table tickets add column if not exists flag_pending boolean not null default false',
    'alter table tickets add column if not exists flag_batch uuid',
    'create index if not exists tickets_flag_idx on tickets(zone_id) where flag_pending',
    // Coupure par le routeur : chaque code connaît sa fin sur le routeur lui-même (planificateur), même serveur injoignable.
    // rx_pending = le routeur doit (re)apprendre le délai ou l'heure de fin de ce code ; remis à vrai par le déclencheur
    // dès que le délai, la 1re connexion ou le code change (prolongation, remise à neuf, renommage…).
    'alter table zones add column if not exists router_expiry boolean not null default false',
    'alter table tickets add column if not exists rx_pending boolean not null default true',
    'alter table tickets add column if not exists rx_batch uuid',
    // diagnostic : dernier appel du routeur (même raté) et dernière erreur de synchro, affichés dans le tableau de bord
    'alter table zones add column if not exists last_call_at timestamptz',
    'alter table zones add column if not exists sync_error text',
    'alter table zones add column if not exists sync_error_at timestamptz',
    'create index if not exists tickets_rx_idx on tickets(zone_id) where rx_pending',
    `create or replace function tickets_rx_touch() returns trigger language plpgsql as $$
     begin
       if new.validity_s is distinct from old.validity_s or new.first_used_at is distinct from old.first_used_at or new.code is distinct from old.code then
         new.rx_pending := true; new.rx_batch := null;
       end if;
       return new;
     end $$`,
    'drop trigger if exists tickets_rx_touch on tickets',
    'create trigger tickets_rx_touch before update on tickets for each row execute function tickets_rx_touch()',
    // Identité du MikroTik de chaque zone (numéro de série) : un routeur = une zone, jamais de mélange
    'alter table router_status add column if not exists serial text',
    'alter table router_status add column if not exists identity text',
    // Première / dernière connexion vue pour chaque code
    'alter table tickets add column if not exists first_used_at timestamptz',
    'alter table tickets add column if not exists last_used_at timestamptz',
    // Comptes clients rechargeables (comme Cybercafé Pro) : identifiant + mot de passe gardés,
    // crédit de temps en secondes (credit_s acheté, used_s consommé d'après le routeur)
    `create table if not exists accounts (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade,
       login text not null, password text not null, name text, phone text, profile text,
       credit_s bigint not null default 0, used_s bigint not null default 0,
       disabled boolean not null default false, sync_pending boolean not null default true, sync_batch uuid,
       last_seen_at timestamptz, created_at timestamptz not null default now(), unique (zone_id, login))`,
    'create index if not exists accounts_pending on accounts(zone_id) where sync_pending',
    'alter table payments add column if not exists account_id integer references accounts(id) on delete set null',
    // Délai d'utilisation : compté à partir de la 1re connexion. Par défaut = durée du forfait (1 heure -> 1 heure).
    // Modifiable par forfait, par lot / par code (tickets.validity_s) ou par compte (validity_override_s).
    'alter table pricings add column if not exists validity_s integer',
    // Volume de données du forfait (Mo, vide = illimité) : le code est coupé quand il est consommé
    'alter table pricings add column if not exists data_mb integer',
    // Code expiré réactivé par le gérant : remis à neuf sur le routeur (temps et données repartent de zéro)
    'alter table tickets add column if not exists reset_pending boolean not null default false',
    `update pricings set validity_s = nullif(regexp_replace(uptime,'\\D','','g'),'')::int
        * case right(uptime,1) when 'h' then 3600 when 'd' then 86400 when 'w' then 604800 else 3600 end
      where validity_s is null`,
    'alter table tickets add column if not exists validity_s integer',
    'alter table tickets add column if not exists expired boolean not null default false',
    'alter table accounts add column if not exists validity_s integer',
    'alter table accounts add column if not exists validity_override_s integer',
    'alter table accounts add column if not exists started_at timestamptz',
    'alter table accounts add column if not exists expired boolean not null default false',
    // Revendeurs : solde prépayé (F CFA) crédité par le gérant, commission en % sur chaque vente
    `create table if not exists resellers (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade,
       name text not null, phone text, login text not null unique, pass_hash text not null,
       commission_pct numeric(5,2) not null default 10, balance integer not null default 0,
       active boolean not null default true, last_seen_at timestamptz, created_at timestamptz not null default now())`,
    `create table if not exists reseller_moves (
       id bigserial primary key, reseller_id integer not null references resellers(id) on delete cascade,
       kind text not null, amount integer not null, balance_after integer not null, payment_id uuid, note text,
       created_at timestamptz not null default now())`,
    // Droits de chaque revendeur (réglés par le gérant) ; comptes clients créés par un revendeur
    "alter table resellers add column if not exists perms jsonb not null default '{}'::jsonb",
    // Publicités d'une zone (image embarquée dans le portail du routeur) et leurs statistiques par jour
    `create table if not exists ads (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade,
       title text not null, advertiser text, image text not null, text text, link_kind text not null default 'none', link text,
       placement text not null default 'banner', seconds integer not null default 5, weight integer not null default 1,
       starts_at timestamptz, ends_at timestamptz, active boolean not null default true, created_at timestamptz not null default now())`,
    // fermeture automatique ; moment : before (portail) / after (page connecté) / both ; public : all / trial / paid
    'alter table ads add column if not exists auto_close boolean not null default false',
    'alter table ads add column if not exists moment text',
    "alter table ads add column if not exists audience text not null default 'all'",
    // pubs déjà créées : la bannière était montrée avant ET après, le plein écran seulement avant
    "update ads set moment = case when placement='banner' then 'both' else 'before' end where moment is null",
    `create table if not exists ad_stats (
       ad_id integer not null references ads(id) on delete cascade, day date not null default current_date,
       views integer not null default 0, clicks integer not null default 0, primary key (ad_id, day))`,
    // Vidéo d'une publicité : gardée par le serveur (trop lourde pour le routeur), lue par le portail avant connexion (walled garden)
    `create table if not exists ad_videos (
       ad_id integer primary key references ads(id) on delete cascade, mime text not null, data bytea not null,
       size integer not null, created_at timestamptz not null default now())`,
    'alter table ads add column if not exists video_v integer',
    // Où diffuser la pub : portail du Wi-Fi et/ou application Mon Wi-Fi ; l'application peut avoir sa propre période et sa durée
    'alter table ads add column if not exists on_portal boolean not null default true',
    'alter table ads add column if not exists on_app boolean not null default true',
    'alter table ads add column if not exists app_own boolean not null default false',
    'alter table ads add column if not exists app_starts_at timestamptz',
    'alter table ads add column if not exists app_ends_at timestamptz',
    'alter table ads add column if not exists app_seconds integer',
    // Promos gratuites : un forfait caché à 0 F (promo=true, jamais en vente) ; le client prend son code gratuit sur le portail
    'alter table pricings drop constraint if exists pricings_price_check',
    'alter table pricings add column if not exists promo boolean not null default false',
    // forfait supprimé par le gérant : caché partout, jamais remis en vente (l'historique des ventes le garde)
    'alter table pricings add column if not exists archived boolean not null default false',
    'alter table tickets add column if not exists promo_id integer',
    `create table if not exists promos (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade, title text not null,
       pricing_id integer not null references pricings(id), starts_at timestamptz, ends_at timestamptz, max_claims integer,
       repeat text not null default 'once', active boolean not null default true, created_at timestamptz not null default now())`,
    `create table if not exists promo_claims (
       id bigserial primary key, promo_id integer not null references promos(id) on delete cascade, mac text not null,
       day date not null default current_date, code text not null, created_at timestamptz not null default now(), unique (promo_id, mac, day))`,
    // Promo « code partagé » : UN code affiché sur le portail, utilisable par N personnes en même temps, valable X h/jours
    'alter table promos add column if not exists shared boolean not null default false',
    'alter table promos add column if not exists code text',
    // Internet ouvert 10 min pour payer (passe) : une « promo » cachée par zone, jamais affichée ; numéro court pour rouvrir l'achat
    'alter table promos add column if not exists pass boolean not null default false',
    'create unique index if not exists promos_pass on promos(zone_id) where pass',
    'alter table payments add column if not exists pin text',
    'alter table payments add column if not exists pin_at timestamptz',
    'alter table payments add column if not exists pass_code text',
    'create index if not exists payments_pin on payments(pin) where pin is not null',
    // Consommation de données : par heure (gardée 62 jours) et par jour (gardée), par code / compte client.
    // usage_last = derniers compteurs vus pour chaque session (on n'enregistre que la différence)
    `create table if not exists usage_hourly (
       zone_id uuid not null references zones(id) on delete cascade, hour timestamptz not null, login text not null, mac text,
       dl bigint not null default 0, ul bigint not null default 0, primary key (zone_id, hour, login))`,
    `create table if not exists usage_daily (
       zone_id uuid not null references zones(id) on delete cascade, day date not null, login text not null, mac text,
       dl bigint not null default 0, ul bigint not null default 0, primary key (zone_id, day, login))`,
    `create table if not exists usage_last (
       zone_id uuid not null references zones(id) on delete cascade, login text not null, mac text not null,
       dl bigint not null, ul bigint not null, up_s integer, seen_at timestamptz not null default now(), primary key (zone_id, login, mac))`,
    'create index if not exists usage_daily_login on usage_daily(zone_id, login, day)',
    'create index if not exists usage_hourly_login on usage_hourly(zone_id, login)',
    // Fréquentation : chaque appareil (MAC) vu un jour donné, avec le code ou compte utilisé (« dev:MAC » = sans code)
    `create table if not exists client_seen (
       zone_id uuid not null references zones(id) on delete cascade, day date not null, mac text not null, login text not null,
       primary key (zone_id, day, mac, login))`,
    'create index if not exists client_seen_mac on client_seen(zone_id, mac, day)',
    // première fois : on reprend l'historique déjà gardé (consommation par jour)
    `insert into client_seen(zone_id, day, mac, login) select zone_id, day, upper(mac), login from usage_daily
       where mac is not null and not exists (select 1 from client_seen limit 1) on conflict do nothing`,
    // Débit limité pour UN client (code ou compte) : profil « wzl-<id> » sur le routeur, retiré à l'échéance
    `create table if not exists bw_limits (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade, login text not null,
       down_k integer not null, up_k integer not null, note text, expires_at timestamptz,
       created_at timestamptz not null default now(), ended_at timestamptz)`,
    'alter table zones add column if not exists bw_hash text',
    // Sessions du gérant (application WiFi Pro, tableau de bord) : jeton stocké chiffré (sha256), révocable
    `create table if not exists admin_sessions (
       token_hash text primary key, device text, created_at timestamptz not null default now(),
       last_seen_at timestamptz not null default now(), expires_at timestamptz not null)`,
    // Détaillant (niveau 2) rattaché à son grossiste (niveau 1) ; part du grossiste sur chaque vente de ses détaillants
    'alter table resellers add column if not exists parent_id integer references resellers(id) on delete set null',
    'alter table payments add column if not exists parent_commission integer not null default 0',
    'alter table accounts add column if not exists reseller_id integer',
    'create index if not exists reseller_moves_r on reseller_moves(reseller_id, created_at desc)',
    `create table if not exists reseller_sessions (
       token_hash text primary key, reseller_id integer not null references resellers(id) on delete cascade,
       expires_at timestamptz not null)`,
    'alter table payments add column if not exists reseller_id integer references resellers(id) on delete set null',
    'alter table payments add column if not exists commission integer not null default 0',
    // Maintenance : codes expirés retirés du routeur (gardés dans l'historique) + rapport du soir par zone
    'alter table tickets add column if not exists purge_batch uuid',
    'alter table tickets add column if not exists removed_at timestamptz',
    'alter table zones add column if not exists report_enabled boolean not null default true',
    'alter table zones add column if not exists report_hour integer not null default 21',
    'alter table zones add column if not exists report_sent_on date',
    // Équipements de la zone (points d'accès, antennes) surveillés par le routeur, et débit par branche (port du routeur)
    `create table if not exists equipments (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade,
       name text not null, kind text not null default 'ap', model text, ip text not null, branch text,
       up boolean, rtt_ms integer, last_ok_at timestamptz, last_check_at timestamptz, down_since timestamptz,
       created_at timestamptz not null default now(), unique (zone_id, ip))`,
    // Accès libres : appareils autorisés sans code (bypass) ou bloqués, par adresse MAC
    `create table if not exists device_access (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade,
       mac text not null, name text not null, kind text not null default 'bypass', expires_at timestamptz,
       created_at timestamptz not null default now(), unique (zone_id, mac))`,
    'alter table zones add column if not exists devices_hash text',
    // débit maximum d'un appareil en accès libre (kbit/s, dans chaque sens ; vide = sans limite)
    'alter table device_access add column if not exists rate_k integer',
    // Sites : liste blanche (avec ou sans forfait) / liste noire (jamais)
    `create table if not exists site_rules (
       id bigserial primary key, zone_id uuid not null references zones(id) on delete cascade, host text not null,
       kind text not null check (kind in ('allow','block')), note text, created_at timestamptz not null default now(), unique (zone_id, host))`,
    'alter table zones add column if not exists sites_hash text',
    'alter table site_rules add column if not exists app text',
    // Wave Business connecté (session chiffrée) : vérification automatique des paiements par lien
    'alter table zones add column if not exists wavebiz jsonb',
    'alter table payments add column if not exists pay_phone text',
    // téléphones du gérant qui sonnent à chaque vente (WiFi Pro, application ouverte ou fermée) : clé de lecture seule du flux
    `create table if not exists alert_devices (id serial primary key, token_hash text not null unique, created_at timestamptz not null default now(), last_at timestamptz)`,
    'alter table payments add column if not exists wave_tx text',
    'create unique index if not exists payments_wave_tx on payments(wave_tx) where wave_tx is not null',   // application (Wave, Orange Money…) : groupe d'adresses
    // Wave était ouverte d'office par la configuration de départ du routeur : elle passe dans la liste blanche de chaque zone
    // (visible dans le tableau de bord, le gérant peut la retirer). Une seule fois par zone.
    'alter table zones add column if not exists wave_seeded boolean not null default false',
    `insert into site_rules(zone_id, host, kind, note, app)
       select z.id, h, 'allow', 'Application de paiement', 'Wave' from zones z cross join unnest(array['wave.com','pay.wave.com','sendwave.com']) h
        where not z.wave_seeded on conflict (zone_id, host) do nothing`,
    'update zones set wave_seeded=true where not wave_seeded',
    // « Écrire au gérant » : conversations des clients (sans forfait), réponses du gérant
    `create table if not exists support_threads (
       id bigserial primary key, zone_id uuid not null references zones(id) on delete cascade, token_hash text not null unique,
       name text not null, phone text, mac text, login text, created_at timestamptz not null default now(), last_at timestamptz not null default now(),
       unread integer not null default 0, admin_unread integer not null default 0, closed boolean not null default false)`,
    'create index if not exists support_threads_zone on support_threads(zone_id, last_at desc)',
    // autres accès à une conversation : le client la retrouve sur chaque téléphone où il ouvre son compte Mon Wi-Fi
    'create table if not exists support_tokens (token_hash text primary key, thread_id bigint not null references support_threads(id) on delete cascade, created_at timestamptz not null default now())',
    `create table if not exists support_msgs (
       id bigserial primary key, thread_id bigint not null references support_threads(id) on delete cascade,
       from_admin boolean not null, body text not null, created_at timestamptz not null default now())`,
    'create index if not exists support_msgs_thread on support_msgs(thread_id, id)',
    // Qui reçoit les messages des clients : le gérant (alertes Telegram, oui/non) et les revendeurs choisis (droit « messages »)
    'alter table support_msgs add column if not exists author text',
    // code Wi-Fi envoyé dans la conversation (vente du gérant / d'un revendeur) : enregistré tout seul dans Mon Wi-Fi
    'alter table support_msgs add column if not exists code text',
    // pièces jointes (photo, capture, PDF, message vocal) et demandes de paiement dans la conversation
    'alter table support_msgs add column if not exists kind text',
    'alter table support_msgs add column if not exists file_id bigint',
    'alter table support_msgs add column if not exists meta jsonb',
    `create table if not exists support_files (
       id bigserial primary key, thread_id bigint not null references support_threads(id) on delete cascade, k text not null,
       mime text not null, name text, size integer not null, dur integer, data bytea not null, created_at timestamptz not null default now())`,
    'create index if not exists support_files_thread on support_files(thread_id)',
    // achat fait depuis la conversation : la capture et le code y arrivent
    'alter table payments add column if not exists thread_id bigint',
    // empreinte de la capture de paiement : une même capture ne sert jamais deux fois
    'alter table payments add column if not exists proof_hash text',
    'create index if not exists payments_proof_hash on payments(zone_id, proof_hash) where proof_hash is not null',
    'alter table zones add column if not exists support_admin boolean not null default true',
    // Commandes à distance (déconnecter, tout déconnecter, redémarrer) : exécutées par le routeur à sa synchro
    `create table if not exists router_commands (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade,
       kind text not null, arg text, label text, status text not null default 'pending',
       created_at timestamptz not null default now(), sent_at timestamptz, done_at timestamptz)`,
    'create index if not exists router_commands_pending on router_commands(zone_id) where status in (\'pending\',\'sent\')',
    'alter table router_status add column if not exists policy text',
    "alter table router_status add column if not exists hosts jsonb not null default '[]'::jsonb",
    "alter table router_status add column if not exists leases jsonb not null default '[]'::jsonb",
    "alter table router_status add column if not exists bypassed jsonb not null default '[]'::jsonb",
    "alter table router_status add column if not exists conflicts jsonb",   // conflits d'adresses IP vus au dernier relevé (null = pas encore relevé)   // appareils en accès libre (internet sans code)
    // Liaison internet utilisée : 1 = Starlink, 2 = 4G de secours, 0 = aucune
    'alter table router_status add column if not exists wan text',
    // Heure du routeur (NTP) et dernière sauvegarde automatique, d'après son rapport
    'alter table router_status add column if not exists ntp text',
    'alter table router_status add column if not exists backup_at text',
    "alter table zones add column if not exists branches jsonb not null default '{}'::jsonb",
    // Adresse MAC d'un équipement : le routeur lui réserve son adresse IP (bail DHCP fixe)
    'alter table equipments add column if not exists mac text',
    // Points d'accès trouvés tout seuls sur le réseau ; ceux que le gérant a retirés ne reviennent pas
    'alter table equipments add column if not exists auto boolean not null default false',
    // où se trouve physiquement l'antenne (« sur le poteau devant la mosquée ») et sa photo : pour la retrouver le jour d'une panne
    'alter table equipments add column if not exists location text',
    // Appel Telegram (CallMeBot) pour les alertes critiques : à qui (@pseudo ou +225…) et pour quelles alertes
    'alter table zones add column if not exists call_to text',
    'alter table zones add column if not exists call_kinds jsonb',
    'alter table equipments add column if not exists photo text',
    'alter table equipments add column if not exists located_at timestamptz',
    // canal radio de l'antenne (noté pendant la tournée) : 2,4 GHz (1, 6 ou 11 conseillés) et 5 GHz
    'alter table equipments add column if not exists channel smallint',
    'alter table equipments add column if not exists channel5 smallint',
    // Adresses internet publiques du routeur (Starlink / 4G) : les clients du Wi-Fi sortent par elles
    "alter table zones add column if not exists router_ips jsonb not null default '[]'::jsonb",
    "alter table zones add column if not exists equip_ignore jsonb not null default '[]'::jsonb",
    'alter table zones add column if not exists leases_hash text',
    'alter table zones add column if not exists branches_hash text',
    // Portail personnalisé (couleurs, logo, textes) et empreinte de la version installée sur le routeur
    "alter table zones add column if not exists portal jsonb not null default '{}'::jsonb",
    'alter table zones add column if not exists portal_hash text',
    // Applications Android gardées aussi sur le routeur (mise à jour des anciennes versions, même sans forfait)
    'alter table zones add column if not exists apk_hash text',
    // Moyens de paiement proposés dans l'application (activés / désactivés par le gérant) et lien de paiement Wave Business
    "alter table zones add column if not exists pay_ops jsonb not null default '{}'::jsonb",
    'alter table zones add column if not exists wave_link text',
    "alter table zones add column if not exists pay_nums jsonb not null default '{}'::jsonb",
    // Liens de paiement par forfait : { wave, orange } (lien Wave Business, lien Orange Money), montant déjà fixé dans le lien
    "alter table pricings add column if not exists pay_links jsonb not null default '{}'::jsonb",
    // Paiement Wave par lien : le client envoie la capture, le gérant (ou un revendeur autorisé) valide
    'alter table payments add column if not exists manual boolean not null default false',
    'alter table payments add column if not exists proof text',
    'alter table payments add column if not exists proof_at timestamptz',
    'alter table payments add column if not exists review_note text',
    'alter table payments add column if not exists reviewed_by text',
    'create index if not exists payments_manual on payments(zone_id, proof_at desc) where manual',
    'create index if not exists payments_account on payments(account_id) where account_id is not null',
    'create index if not exists payments_zone_done on payments(zone_id, completed_at desc)',
    'create index if not exists payments_zone_created on payments(zone_id, created_at desc)',
    'alter table zones add column if not exists portal_at timestamptz',
    // Comptes créés avant le délai d'utilisation : délai du forfait de leur dernière recharge
    `update accounts a set validity_s = p.validity_s from pricings p
      where a.validity_s is null and a.credit_s > 0 and p.zone_id=a.zone_id and p.profile=a.profile`,
    // Un code suspendu n'est jamais vendu en ligne
    `create or replace function assign_ticket(p_payment uuid, p_method text)
     returns text language plpgsql as $$
     declare pay payments%rowtype; t tickets%rowtype;
     begin
       select * into pay from payments where id = p_payment for update;
       if not found then return null; end if;
       if pay.ticket_id is not null then return (select code from tickets where id = pay.ticket_id); end if;
       select * into t from tickets
        where zone_id = pay.zone_id and pricing_id = pay.pricing_id and status = 'free' and channel = 'online' and not disabled
        order by id limit 1 for update skip locked;
       if not found then
         update payments set status = 'paid_no_stock', method = p_method, completed_at = now() where id = p_payment;
         return null;
       end if;
       update tickets set status = 'sold', payment_id = p_payment, sold_at = now() where id = t.id;
       update payments set status = 'success', ticket_id = t.id, method = p_method, completed_at = now() where id = p_payment;
       return t.code;
     end $$`,
    // Sécurité : les codes en stock (jamais vendus, jamais utilisés) de moins de 8 caractères sont retirés du routeur
    // et remplacés automatiquement par des codes de 8 caractères. Codes vendus, papier ou déjà utilisés : inchangés.
    'alter table tickets add column if not exists retire boolean not null default false',
    // code promo « un par téléphone » : utilisable seulement par l'appareil qui l'a pris (sinon de fausses adresses MAC donnent des codes à volonté)
    'alter table tickets add column if not exists bind_mac text',
    // paiement : appareil qui a payé (pour « J'ai payé : mon code ») ; comptes : verrouillage après des mots de passe faux
    'alter table payments add column if not exists mac text',
    'alter table accounts add column if not exists locked_until timestamptz',
    // code modifié dans le tableau de bord : note du gérant ; ancien nom à renommer sur le routeur ; forfait à réappliquer
    'alter table tickets add column if not exists note text',
    'alter table tickets add column if not exists old_code text',
    'alter table tickets add column if not exists edit_pending boolean not null default false',
    // Code ajouté à un compte client (Mon Wi-Fi) : son forfait est passé sur le compte, le code ne sert plus
    'alter table tickets add column if not exists redeemed_acct integer',
    'alter table tickets add column if not exists redeemed_at timestamptz',
    // forfaits cumulés sur un même code : temps et données totaux (sinon ceux du forfait), code ajouté à un autre
    'alter table tickets add column if not exists limit_s integer',
    'alter table tickets add column if not exists limit_mb integer',
    'alter table tickets add column if not exists merged_into bigint',
    'alter table tickets add column if not exists merged_at timestamptz',
    // Prolongation automatique (comptes clients) : si à la fin du délai le client a utilisé MOINS de ext_min_mb Mo,
    // son délai est prolongé de ext_h heures (une fois par recharge). ext_s = secondes ajoutées (auto + gérant).
    'alter table pricings add column if not exists ext_min_mb integer',
    'alter table pricings add column if not exists ext_h integer',
    'alter table accounts add column if not exists ext_s integer not null default 0',
    'alter table accounts add column if not exists ext_at timestamptz',
    'alter table accounts add column if not exists ext_mb integer',
    // Mon Wi-Fi : compte du client (numéro de téléphone + code de verrouillage, nom et prénoms) ; ses codes lui sont rattachés
    `create table if not exists clients (
       id bigserial primary key, phone text not null unique, last_name text, first_name text, pin_hash text not null,
       zone_id uuid references zones(id) on delete set null, created_at timestamptz not null default now(), last_seen_at timestamptz)`,
    `create table if not exists client_ids (
       token_hash text primary key, client_id bigint not null references clients(id) on delete cascade,
       created_at timestamptz not null default now(), seen_at timestamptz, expires_at timestamptz not null)`,
    'alter table tickets add column if not exists client_id bigint',
    // ticket papier confié à un vendeur : vendu par lui à sa 1re connexion (son solde est débité à ce moment-là)
    'alter table tickets add column if not exists holder_rs integer references resellers(id) on delete set null',
    'create index if not exists tickets_holder on tickets(holder_rs) where holder_rs is not null',
    'alter table payments add column if not exists client_id bigint',
    'alter table support_threads add column if not exists client_id bigint',
    'create index if not exists tickets_client on tickets(client_id) where client_id is not null',
    // code de verrouillage : erreurs comptées en base (un redémarrage du serveur ne remet plus le compteur à zéro)
    'alter table clients add column if not exists pin_fails integer not null default 0',
    'alter table clients add column if not exists pin_lock_until timestamptz',
    'create index if not exists tickets_code on tickets(code)',
    'create index if not exists tickets_pricing on tickets(pricing_id, status)',
    'create index if not exists tickets_promo on tickets(promo_id) where promo_id is not null',
    'create index if not exists tickets_merged on tickets(merged_into) where merged_into is not null',
    'create index if not exists tickets_redeemed on tickets(redeemed_acct) where redeemed_acct is not null',
    'create index if not exists tickets_payment on tickets(payment_id) where payment_id is not null',
    'create index if not exists accounts_login_lower on accounts(lower(login))',
    // forfaits des promos : intitulé sans emoji (« Promo · … » au lieu de « 🎁 … »)
    "update pricings set label = left('Promo · ' || substr(label, 3), 30) where promo and label like '🎁 %'",
    // Messagerie d'équipe : une conversation par revendeur et son responsable (le gérant, ou son grossiste pour un détaillant)
    `create table if not exists team_threads (
       id bigserial primary key, zone_id uuid not null references zones(id) on delete cascade,
       reseller_id integer not null references resellers(id) on delete cascade, boss_id integer references resellers(id) on delete cascade,
       r_unread integer not null default 0, b_unread integer not null default 0,
       created_at timestamptz not null default now(), last_at timestamptz not null default now())`,
    'create unique index if not exists team_threads_pair on team_threads(reseller_id, coalesce(boss_id, 0))',
    'create index if not exists team_threads_boss on team_threads(zone_id, boss_id, last_at desc)',
    `create table if not exists team_msgs (
       id bigserial primary key, thread_id bigint not null references team_threads(id) on delete cascade,
       from_boss boolean not null, author text, body text not null, kind text not null default 'text', created_at timestamptz not null default now())`,
    'create index if not exists team_msgs_thread on team_msgs(thread_id, id)',
    // Annonces du gérant aux clients : affichées dans Mon Wi-Fi jusqu'à leur fin
    `create table if not exists client_news (
       id serial primary key, zone_id uuid not null references zones(id) on delete cascade, body text not null,
       created_at timestamptz not null default now(), ends_at timestamptz not null, active boolean not null default true)`,
    'create index if not exists client_news_zone on client_news(zone_id, ends_at desc)',
    // Application client « Mon Wi-Fi » : sessions (compte client ou code de ticket)
    `create table if not exists client_sessions (
       token_hash text primary key, kind text not null, ref_id bigint not null, zone_id uuid not null references zones(id) on delete cascade,
       created_at timestamptz not null default now(), seen_at timestamptz, expires_at timestamptz not null)`,
    `update tickets set retire=true, disabled=true where channel='online' and status='free' and first_used_at is null
       and length(code) < 8 and removed_at is null and not retire`,
    `create or replace function assign_ticket(p_payment uuid, p_method text)
     returns text language plpgsql as $$
     declare pay payments%rowtype; t tickets%rowtype;
     begin
       select * into pay from payments where id = p_payment for update;
       if not found then return null; end if;
       if pay.ticket_id is not null then return (select code from tickets where id = pay.ticket_id); end if;
       select * into t from tickets
        where zone_id = pay.zone_id and pricing_id = pay.pricing_id and status = 'free' and channel = 'online' and not disabled
          and not retire and not expired and first_used_at is null
        order by id limit 1 for update skip locked;
       if not found then
         update payments set status = 'paid_no_stock', method = p_method, completed_at = now() where id = p_payment;
         return null;
       end if;
       update tickets set status = 'sold', payment_id = p_payment, sold_at = now() where id = t.id;
       update payments set status = 'success', ticket_id = t.id, method = p_method, completed_at = now() where id = p_payment;
       return t.code;
     end $$`,
    // Promo « code partagé » : elle dure exactement la validité du code (début + durée). Une ancienne « fin » plus tôt
    // cachait le code du portail alors qu'il marchait encore (ex. promo 3 jours arrêtée au bout de 4 h).
    `update promos o set ends_at = o.starts_at + make_interval(secs => p.validity_s) from pricings p
      where p.id=o.pricing_id and o.shared and o.active and o.starts_at is not null and p.validity_s > 0
        and o.ends_at is distinct from o.starts_at + make_interval(secs => p.validity_s)
        and o.starts_at + make_interval(secs => p.validity_s) > now()`,
    // ---- HISTORIQUE de toutes les opérations (ventes, paiements, codes, revendeurs, connexions, actions du gérant…)
    // Écrit par la base elle-même (déclencheurs) : rien n'y échappe, quel que soit le chemin du code.
    `create table if not exists journal (id bigserial primary key, at timestamptz not null default now(), zone_id uuid,
       cat text not null, actor text, action text not null, detail text, amount integer, ref text)`,
    'create index if not exists journal_zone_at on journal(zone_id, id desc)',
    `create or replace function journal_pay() returns trigger language plpgsql as $$
     declare who text; act text; code text;
     begin
       if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
       select name into who from resellers where id = new.reseller_id;
       select t.code into code from tickets t where t.id = new.ticket_id;
       act := case new.status when 'success' then 'Vente' when 'paid_no_stock' then 'Payé, mais plus de code en stock'
              when 'failed' then 'Paiement échoué' when 'cancelled' then 'Paiement annulé' else 'Demande de paiement' end;
       who := coalesce(case when new.status in ('success','paid_no_stock') then new.reviewed_by end,
                       case when who is not null then 'Revendeur ' || who end, 'Client');
       insert into journal(zone_id, cat, actor, action, detail, amount, ref)
       values (new.zone_id, case when new.status in ('success','paid_no_stock') then 'vente' else 'paiement' end, who, act,
               concat_ws(' · ', new.pricing_label, case new.method when 'WAVE' then 'Wave' when 'OM' then 'Orange Money' when 'MTN' then 'MTN MoMo' when 'MOOV' then 'Moov Money' when 'PAPIER' then 'Ticket papier' when 'ESPECES' then 'Espèces' when 'REVENDEUR' then 'Vente revendeur' else new.method end, new.phone, case when code is not null then 'code ' || code end), new.amount, new.ref);
       return new;
     end $$`,
    'drop trigger if exists journal_pay on payments; create trigger journal_pay after insert or update of status on payments for each row execute function journal_pay()',
    `create or replace function journal_ticket() returns trigger language plpgsql as $$
     begin
       if old.first_used_at is null and new.first_used_at is not null then
         insert into journal(zone_id, cat, actor, action, detail)
         values (new.zone_id, 'code', 'Client', 'Code utilisé (1re connexion)', concat_ws(' · ', new.code, (select label from pricings where id = new.pricing_id)));
       end if;
       return new;
     end $$`,
    'drop trigger if exists journal_ticket on tickets; create trigger journal_ticket after update of first_used_at on tickets for each row execute function journal_ticket()',
    `create or replace function journal_rsmove() returns trigger language plpgsql as $$
     declare r record;
     begin
       if new.payment_id is not null then return new; end if;   -- les ventes sont déjà dans l'historique
       select name, zone_id into r from resellers where id = new.reseller_id;
       insert into journal(zone_id, cat, actor, action, detail, amount)
       values (r.zone_id, 'revendeur', 'Revendeur ' || r.name, 'Solde revendeur : ' || case new.kind when 'credit' then 'crédit' when 'debit' then 'débit' else new.kind end, concat_ws(' · ', new.note, 'nouveau solde ' || new.balance_after || ' F'), new.amount);
       return new;
     end $$`,
    'drop trigger if exists journal_rsmove on reseller_moves; create trigger journal_rsmove after insert on reseller_moves for each row execute function journal_rsmove()',
    `create or replace function journal_misc() returns trigger language plpgsql as $$
     begin
       if tg_table_name = 'admin_sessions' then
         insert into journal(cat, actor, action, detail) values ('connexion', 'Gérant', 'Connexion du gérant', new.device);
       elsif tg_table_name = 'reseller_sessions' then
         insert into journal(zone_id, cat, actor, action) select zone_id, 'connexion', 'Revendeur ' || name, 'Connexion du revendeur' from resellers where id = new.reseller_id;
       elsif tg_table_name = 'clients' then
         insert into journal(zone_id, cat, actor, action, detail) values (new.zone_id, 'client', 'Client', 'Nouveau client Mon Wi-Fi', concat_ws(' ', new.first_name, new.last_name, new.phone));
       elsif tg_table_name = 'accounts' then
         insert into journal(zone_id, cat, actor, action, detail) values (new.zone_id, 'client', null, 'Compte client créé', concat_ws(' · ', new.login, new.name, new.phone));
       elsif tg_table_name = 'router_commands' then
         insert into journal(zone_id, cat, actor, action, detail) values (new.zone_id, 'routeur', null, 'Commande envoyée au routeur', coalesce(new.label, new.kind));
       elsif tg_table_name = 'alerts' then
         insert into journal(zone_id, cat, actor, action, detail) values (new.zone_id, 'alerte', 'Système', 'Alerte', new.message);
       end if;
       return new;
     end $$`,
    ...['admin_sessions', 'reseller_sessions', 'clients', 'accounts', 'router_commands', 'alerts'].map((t) =>
      `drop trigger if exists journal_misc on ${t}; create trigger journal_misc after insert on ${t} for each row execute function journal_misc()`),
    // Gérant de zone (une personne sous le propriétaire) : il touche sa commission sur TOUTES les ventes de sa zone
    'alter table resellers add column if not exists is_manager boolean not null default false',
    'create unique index if not exists resellers_one_manager on resellers(zone_id) where is_manager',
    'alter table payments add column if not exists mgr_commission integer not null default 0',
    // vente payée par Wave par le vendeur (gérant, grossiste) : il paie « due » (prix − sa commission), pas le prix
    'alter table payments add column if not exists due integer',
    'alter table payments add column if not exists payer_at timestamptz',
    // code envoyé dans l'application Mon Wi-Fi d'un client (par son numéro) : marqué pour ne pas le donner à deux personnes
    'alter table tickets add column if not exists shared_phone text',
    'alter table tickets add column if not exists shared_at timestamptz',
    'alter table tickets add column if not exists shared_by text',
    'create index if not exists tickets_shared_phone on tickets(shared_phone) where shared_phone is not null',
    // chaque partage d'un code : Mon Wi-Fi (app), WhatsApp (wa) ou copié (copy), avec le numéro, l'heure et qui l'a fait
    `alter table tickets add column if not exists share_log jsonb not null default '[]'::jsonb`,
    'alter table payments add column if not exists claimed_at timestamptz',   // « Réclamer mon code » (client, après 90 s)
    // codes envoyés dans Mon Wi-Fi avant ce journal
    `update tickets set share_log=jsonb_build_array(jsonb_build_object('via','app','phone',shared_phone,'by',shared_by,'at',shared_at)) where shared_phone is not null and share_log='[]'::jsonb`,
    // Faille corrigée : une conversation « Écrire au gérant » gardait un numéro tapé à la main, différent de celui du
    // compte qui l'a ouverte. Un code envoyé « au numéro » partait alors dans ce compte-là. 1) les codes partis ainsi,
    // jamais utilisés, sont rendus au bon numéro ; 2) une conversation rattachée à un compte prend le numéro du compte.
    `update tickets t set client_id=(select c2.id from clients c2 where c2.phone=x.phone), shared_phone=x.phone,
        shared_at=coalesce(t.shared_at, x.at), shared_by=coalesce(t.shared_by, x.author, 'gérant')
       from (select distinct on (m.code) m.code, th.zone_id, th.client_id, th.phone, m.created_at as at, m.author
               from support_msgs m join support_threads th on th.id=m.thread_id join clients c on c.id=th.client_id
              where m.from_admin and m.code is not null and th.phone is not null and th.phone <> c.phone order by m.code, m.id) x
      where t.code=x.code and t.zone_id=x.zone_id and t.client_id=x.client_id and t.shared_phone is null and t.first_used_at is null`,
    `update support_threads t set phone=c.phone from clients c where c.id=t.client_id and t.phone is distinct from c.phone`,
    'alter table resellers add column if not exists wave_number text',   // numéro Wave déclaré par le vendeur (seul numéro accepté)
    'alter table payments add column if not exists shares_at timestamptz',
    // QR code de chaque vendeur (et du gérant) : le client le scanne, son achat et son compte Mon Wi-Fi sont attribués au vendeur,
    // qui touche sa commission après le paiement (même partage qu'une vente faite par lui)
    'alter table resellers add column if not exists ref_code text',
    'create unique index if not exists resellers_ref_code on resellers(ref_code) where ref_code is not null',
    'alter table payments add column if not exists ref_rs integer references resellers(id) on delete set null',
    'alter table clients add column if not exists ref_rs integer references resellers(id) on delete set null',
    'create index if not exists payments_ref_rs on payments(ref_rs) where ref_rs is not null',
    // Vente sans vendeur (en ligne, comptoir, ticket papier du propriétaire) : la commission du gérant est créditée sur son solde
    `create or replace function pay_mgr() returns trigger language plpgsql as $$
     declare m record; me record; pa record; tp record; share integer; bal integer; cost integer; pcost integer; com integer; ps integer := 0; ts integer := 0; lbl text;
     begin
       if new.status <> 'success' or new.reseller_id is not null or coalesce(new.amount, 0) <= 0 or new.mgr_commission <> 0 or new.commission <> 0 then return null; end if;
       if tg_op = 'UPDATE' and old.status = 'success' then return null; end if;
       -- client apporté par le QR code d'un vendeur : sa commission, puis la part de chaque niveau au-dessus (comme shares())
       if new.ref_rs is not null then
         select id, commission_pct, parent_id, active, is_manager into me from resellers where id = new.ref_rs and zone_id = new.zone_id for update;
         if found and me.active and not me.is_manager then
           lbl := 'Client apporté · ' || coalesce(new.pricing_label, '') || coalesce(' · ' || new.phone, '');
           cost := new.amount - round(new.amount * me.commission_pct / 100); com := new.amount - cost; pcost := cost;
           if me.parent_id is not null then
             select id, commission_pct, parent_id, active into pa from resellers where id = me.parent_id for update;
             if found then
               pcost := new.amount - round(new.amount * pa.commission_pct / 100);
               if pa.active then ps := greatest(0, cost - pcost); end if;
               if pa.parent_id is not null then
                 select id, commission_pct, active into tp from resellers where id = pa.parent_id for update;
                 if found and tp.active then ts := greatest(0, pcost - (new.amount - round(new.amount * tp.commission_pct / 100))); end if;
               end if;
             end if;
           end if;
           update payments set commission = com, parent_commission = ps, mgr_commission = ts where id = new.id;
           if com > 0 then
             update resellers set balance = balance + com where id = me.id returning balance into bal;
             insert into reseller_moves(reseller_id, kind, amount, balance_after, payment_id, note) values (me.id, 'apport', com, bal, new.id, lbl);
           end if;
           if ps > 0 then
             update resellers set balance = balance + ps where id = pa.id returning balance into bal;
             insert into reseller_moves(reseller_id, kind, amount, balance_after, payment_id, note) values (pa.id, 'commission', ps, bal, new.id, lbl);
           end if;
           if ts > 0 then
             update resellers set balance = balance + ts where id = tp.id returning balance into bal;
             insert into reseller_moves(reseller_id, kind, amount, balance_after, payment_id, note) values (tp.id, 'commission', ts, bal, new.id, lbl);
           end if;
           return null;
         end if;
       end if;
       select id, commission_pct into m from resellers where zone_id = new.zone_id and is_manager and active limit 1 for update;
       if not found then return null; end if;
       share := round(new.amount * m.commission_pct / 100);
       if share <= 0 then return null; end if;
       update payments set mgr_commission = share where id = new.id;
       update resellers set balance = balance + share where id = m.id returning balance into bal;
       insert into reseller_moves(reseller_id, kind, amount, balance_after, payment_id, note)
         values (m.id, 'zone', share, bal, new.id, coalesce(new.pricing_label, '') || ' · ' ||
           case new.method when 'WAVE' then 'Wave' when 'OM' then 'Orange Money' when 'MTN' then 'MTN MoMo' when 'MOOV' then 'Moov Money'
             when 'PAPIER' then 'ticket papier' when 'ESPECES' then 'espèces' else coalesce(new.method, 'en ligne') end);
       return null;
     end $$`,
    ...COMPTA.MIGRATIONS,
    // compte rechargeable du client Mon Wi-Fi : un par client et par zone, créé tout seul
    'alter table accounts add column if not exists client_id bigint',
    'create unique index if not exists accounts_client on accounts(zone_id, client_id) where client_id is not null',
    'drop trigger if exists pay_mgr on payments; create trigger pay_mgr after insert or update of status on payments for each row execute function pay_mgr()',
  ]) await db.query(sql);
  await countPaperSales(null);   // tickets papier déjà utilisés avant cette version
  // Moneroo : ses adresses sont désormais intégrées (toujours ouvertes, voie rapide) : plus dans la liste blanche
  await db.query("delete from site_rules where app='Moneroo' and note='Application de paiement'").catch(() => {});
})().catch((e) => console.error('migration', e.message));
const CATEGORIES = ['smartphone', 'ordinateur', 'tv', 'famille'];
const PROFILE_RE = /^[A-Za-z0-9_-]{1,20}$/;
const rate = (k) => (k % 1000 === 0 ? `${k / 1000}M` : `${k}k`);   // 4000 -> 4M, 512 -> 512k
// Limite MikroTik « envoi/réception » avec pointe (burst) : débit de pointe tant que la moyenne des 16 dernières
// secondes reste sous 75 % de la limite -> environ 4 s de pointe au début de chaque page ou photo, puis la limite normale.
// L'envoi suit la même proportion que la réception.
function rlStr(upK, downK, burstK) {
  const base = `${rate(upK)}/${rate(downK)}`;
  if (!(burstK > downK)) return base;
  const bu = Math.max(upK + 100, Math.round(upK * burstK / downK / 100) * 100);
  return `${base} ${rate(bu)}/${rate(burstK)} ${rate(Math.round(upK * 0.75))}/${rate(Math.round(downK * 0.75))} 16/16`;
}
const SSID_RE = /^[A-Za-z0-9 _.\-]{1,32}$/;   // nom de Wi-Fi accepté par le routeur sans risque
const SYNC_INTERVALS = [30, 60, 120, 300];      // fréquences de synchro proposées (secondes)
const WATCH_INTERVALS = [0, 3, 5, 10];          // veille rapide : 0 = désactivée
// Fuseau horaire du routeur selon le pays de la zone (heure exacte des journaux, rapports et sauvegardes)
const TIMEZONES = { CI: 'Africa/Abidjan', BJ: 'Africa/Porto-Novo', TG: 'Africa/Lome', SN: 'Africa/Dakar', ML: 'Africa/Bamako', BF: 'Africa/Ouagadougou' };
// Sauvegarde automatique, gardée sur le routeur : configuration complète (.backup) + version lisible (.rsc)
const BACKUP_SRC = ':do { /system backup save name=wz-auto dont-encrypt=yes } on-error={ :log warning "sauvegarde : echec du fichier backup" }; ' +
  ':do { /export file=wz-auto } on-error={ :log warning "sauvegarde : echec de l export" }; :log info "sauvegarde automatique faite (wz-auto)"';
const TRIAL_MINUTES = [0, 5, 10, 15, 30];       // essai gratuit proposé (0 = désactivé)
const trialOf = (z) => (TRIAL_MINUTES.includes(z.trial_min) ? z.trial_min : 0);
const watchOf = (z) => (WATCH_INTERVALS.includes(z.watch_s) ? z.watch_s : 5);
// Délai avant que le routeur applique une demande : veille rapide si active, sinon la synchro normale
const reactS = (z) => watchOf(z) || (SYNC_INTERVALS.includes(z.sync_interval_s) ? z.sync_interval_s : 30);
// Réveil des routeurs : un changement fait dans le tableau de bord déclenche une synchro tout de suite
const WAKE = new Map(); let WAKE_ALL = 0;
const wake = (zid) => { if (zid) WAKE.set(String(zid), Date.now()); else WAKE_ALL = Date.now(); };
const LIVE = new Map();   // zone affichée en direct dans le tableau de bord -> rapport toutes les 10 s
// Comptes : identifiant en minuscules/chiffres (jamais confondu avec un code en MAJUSCULES), mot de passe simple
const LOGIN_RE = /^[a-z0-9._-]{3,20}$/;
const PASS_RE = /^[A-Za-z0-9]{4,20}$/;
// Fin de session (temps écoulé, code pris par un autre appareil, suspension...) : le routeur décroche le
// téléphone du Wi-Fi une seconde. Il se reconnecte tout seul, Android/iPhone revérifient l'accès à internet
// et le portail captif s'ouvre automatiquement pour racheter un forfait ou entrer un code.
//
// ATTENTION : un routeur récent (hAP ax³…) n'a que « /interface wifi », un ancien que « /interface wireless ».
// Une commande inconnue fait rejeter TOUTE la ligne par RouterOS avant même de l'exécuter (on-error ne la
// rattrape pas). Ces commandes sont donc écrites en texte et interprétées à l'exécution avec :parse : sur un
// routeur qui ne les connaît pas, seule cette petite partie échoue, proprement.
const rscStr = (s) => s.replace(/[\\"$]/g, (c) => '\\' + c);   // texte échappé pour une chaîne RouterOS "..."
const RADIO = ['wifi', 'wireless'];
// ---- Coupure par le routeur : fin de chaque code programmée sur le routeur (planificateur « wzx<CODE> »)
// Le planificateur se retire lui-même puis bloque le code, coupe la connexion et oublie l'appareil.
const RX_CODE = /^[A-Za-z0-9]{3,20}$/;
const rxEvent = (code) => `:do { /system scheduler remove [find name=wzx${code}] } on-error={}; ` +
  `:do { /ip hotspot user set [find name=${code}] disabled=yes; /ip hotspot active remove [find user=${code}]; /ip hotspot cookie remove [find user=${code}] } on-error={}`;
const rxDrop = (code) => `:do { /system scheduler remove [find name="wzx${code}"] } on-error={}`;
// À la 1re connexion d'un code dont le commentaire porte « v=<secondes> » (délai d'utilisation), le routeur programme
// lui-même la fin, sans attendre le serveur. Les comptes (acct:) et les codes sans « v= » (promos partagées) ne sont pas touchés.
const RX_ON_LOGIN = ':do { :local u [/ip hotspot user find name=$user]; :if ([:len $u]=1) do={ ' +
  ':local c [/ip hotspot user get $u comment]; :local i [:find $c " v="]; :local n ("wzx" . $user); ' +
  ':if ([:pick $c 0 5]="auto:" && [:typeof $i]="num" && [:len [/system scheduler find name=$n]]=0) do={ ' +
  ':local v [:tonum [:pick $c ($i + 3) [:len $c]]]; :if ($v > 0) do={ ' +
  '/system scheduler add name=$n interval=[:totime ($v . "s")] comment="wz : fin du code" on-event=(' +
  '":do { /system scheduler remove [find name=" . $n . "] } on-error={}; :do { /ip hotspot user set [find name=" . $user . ' +
  '"] disabled=yes; /ip hotspot active remove [find user=" . $user . "]; /ip hotspot cookie remove [find user=" . $user . "] } on-error={}"); ' +
  ':log info ("wz : fin du code " . $user . " dans " . $v . " s") } } } } on-error={ :log warning "wz : fin du code non programmee" }';
const runIfExists = (code) => `:do { [[:parse "${rscStr(code)}"]] } on-error={}`;
// macExpr : expression RouterOS donnant l'adresse MAC ($m, ou "AA:BB:…" entre guillemets)
const regRemove = (macExpr) => RADIO.map((r) =>
  `:do { [[:parse ("/interface ${r} registration-table remove [find mac-address=" . ${macExpr} . "]")]] } on-error={}`).join('; ');
const ON_LOGOUT = ':local m $"mac-address"; :log info ("hotspot fin de session " . $user . " " . $m); ' + regRemove('$m');
// Décrocher un appareil du Wi-Fi du routeur principal (même effet que la fin de session) pour réafficher le portail
const unhook = (mac) => regRemove(`"${mac}"`);
const ON_LOGOUT_RSC = rscStr(ON_LOGOUT);
// temps et données d'un code sur le routeur : ceux du forfait, ou le total quand des forfaits ont été cumulés
const tUp = (t) => (t.limit_s > 0 ? t.limit_s + 's' : t.uptime);
const tMb = (t) => (t.limit_mb != null ? t.limit_mb : t.data_mb);
const durSec = (u) => { const m = /^(\d+)([hdw])$/.exec(u || ''); return m ? Number(m[1]) * { h: 3600, d: 86400, w: 604800 }[m[2]] : 0; };

const app = express();
app.set('trust proxy', 1);

// ---------------------------------------------------------------- utilitaires
// Échecs de connexion : au-delà de MAX en 30 min, la clé (identifiant, compte, adresse IP…) est bloquée 30 min
const FAILS = new Map();
const LOGIN_FAILS = new Map();   // zone -> 30 derniers refus du portail (code essayé, raison donnée par le routeur)
const PROMO_SEEN = new Map();    // zone -> état des codes promo partagés sur le routeur (dernier rapport)
function failed(key) { const now = Date.now(), l = (FAILS.get(key) || []).filter((t) => now - t < 30 * 60_000); l.push(now); FAILS.set(key, l); return l.length; }
function lockedOut(key, max = 10) { const now = Date.now(), l = (FAILS.get(key) || []).filter((t) => now - t < 30 * 60_000); FAILS.set(key, l); return l.length >= max; }
setInterval(() => { const now = Date.now(); for (const [k, l] of FAILS) if (!l.some((t) => now - t < 30 * 60_000)) FAILS.delete(k); }, 10 * 60_000).unref();
const BF_MAX = 8;   // codes faux tolérés par appareil en 30 min avant blocage
const ACC_MAX = 6;  // mots de passe faux tolérés par compte client en 30 min (tous appareils confondus) avant verrouillage
// Nouveaux mots de passe des comptes : 6 caractères minimum (les anciens à 4 chiffres continuent de marcher)
const NEW_PASS_RE = /^[A-Za-z0-9]{6,20}$/;
const payMac = (m) => { const x = String(m || '').trim().toUpperCase().replace(/-/g, ':'); return MAC_RE.test(x) ? x : null; };
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans 0/O, 1/I/L
// 8 caractères parmi 31 = 852 milliards de combinaisons : impossible à deviner, même avec des milliers d'essais par seconde.
// crypto.randomInt : tirage uniforme et imprévisible (pas de biais, pas de suite devinable).
const CODE_LEN = 8;
function newCode(len = CODE_LEN) {
  let c = '';
  for (let i = 0; i < len; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return c;
}
function normalizePhone(raw, dial) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (!d.startsWith(dial)) d = dial + d;          // garde le 0 initial (CI/BJ : 10 chiffres)
  return d.length >= 11 && d.length <= 15 ? d : null;
}
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// --------------------------------------------- finaliser un paiement (idempotent)
// Appelée par la notification CinetPay ET par la page ticket (filet de sécurité).
// On ne croit JAMAIS la notification seule : on redemande le statut à CinetPay.
// Le montant est fixé par NOTRE serveur à la création : il ne vient jamais du navigateur.
// Recharge de compte : la durée du forfait s'AJOUTE au crédit du compte (idempotent : une seule fois par paiement)
// Ajouter le forfait d'un tarif à un compte (achat, ou code ajouté au compte)
async function creditAccount(c, accountId, pricingId) {
  const { rows: [pr] } = await c.query('select profile, uptime, validity_s from pricings where id=$1', [pricingId]);
  // Le temps s'ajoute ; un crédit déjà expiré est perdu. Le délai d'utilisation repart à la prochaine connexion.
  await c.query(`update accounts set credit_s = case when expired then used_s else credit_s end + $2,
      profile=$3, validity_s=$4, validity_override_s=null, started_at=null, expired=false, ext_s=0, ext_at=null, ext_mb=null, sync_pending=true, sync_batch=null where id=$1`,
    [accountId, durSec(pr.uptime), pr.profile, pr.validity_s || durSec(pr.uptime)]);
}
// Recharge d'un compte : un code du stock lui est rattaché (suivi : chaque recharge a son code, « ajouté au compte »).
// Le code est suspendu sur le routeur (son temps est déjà sur le compte) et rattaché au client Mon Wi-Fi qui a payé.
// Sans stock pour ce forfait, la recharge se fait quand même (sans code).
async function acctCode(c, paymentId, accountId) {
  const { rows: [t] } = await c.query(`update tickets t set status='sold', payment_id=p.id, sold_at=now(), disabled=true, flag_pending=true, flag_batch=null,
        redeemed_acct=$2, redeemed_at=now(), note='Recharge du compte', client_id=coalesce(t.client_id, p.client_id, (select k.client_id from accounts k where k.id=$2))
      from payments p where p.id=$1 and t.id=(select x.id from tickets x where x.zone_id=p.zone_id and x.pricing_id=p.pricing_id
        and x.status='free' and x.channel='online' and not x.disabled order by x.id limit 1 for update skip locked)
      returning t.id`, [paymentId, accountId]);
  if (t) await c.query('update payments set ticket_id=$2 where id=$1 and ticket_id is null', [paymentId, t.id]);
}
async function creditPayment(paymentId, method, outer) {
  // outer : transaction déjà ouverte par l'appelant (vente d'un revendeur) -> on l'utilise telle quelle
  const c = outer || await db.connect();
  try {
    if (!outer) await c.query('begin');
    const { rows: [p] } = await c.query(
      `update payments set status='success', method=$2, completed_at=now()
        where id=$1 and status='pending' and account_id is not null returning account_id, pricing_id`, [paymentId, method]);
    if (p) { await creditAccount(c, p.account_id, p.pricing_id); await acctCode(c, paymentId, p.account_id); }
    if (!outer) await c.query('commit');
    return Boolean(p);
  } catch (e) { if (!outer) await c.query('rollback').catch(() => {}); throw e; }
  finally { if (!outer) c.release(); }
}

async function finalize(paymentId) {
  const { rows: [p] } = await db.query('select * from payments where id=$1', [paymentId]);
  if (!p || p.status !== 'pending' || !p.ref || p.manual) return;
  // paiement Wave automatique (session Wave Checkout « cos-… ») : on demande l'état à Wave
  const isWave = String(p.provider_id || '').startsWith('cos-');
  // paiement Moneroo (référence « MR… ») : état vérifié auprès de Moneroo (montant et devise compris)
  const isMnr = p.ref.startsWith('MR');
  if (isMnr && !p.provider_id) return;
  const st = isMnr ? await moneroo.getStatus(p.provider_id, p.amount) : isWave ? await wave.getStatus(p.provider_id) : await cinetpay.getStatus(p.ref);
  if (isWave) st.method = 'WAVE';
  if (isMnr) {
    if (st.mismatch) console.error('moneroo : montant ou devise différents pour', p.ref);
    st.method = st.method || p.method || 'MONEROO';
  }
  if (st.state === 'success' && p.account_id) {
    await creditPayment(paymentId, st.method);
  } else if (st.state === 'success') {
    await db.query('select assign_ticket($1,$2)', [paymentId, st.method]);
    codeToThread(paymentId); passRelog(paymentId);
  } else if (st.state === 'failed') {
    await db.query("update payments set status='failed', completed_at=now() where id=$1 and status='pending'", [paymentId]);
  }
}

// ======================================================= NOTIFICATION CINETPAY
// CinetPay envoie {notify_token, transaction_id, merchant_transaction_id}.
// On vérifie que notify_token est bien celui reçu à la création du paiement.
app.post('/api/cinetpay/notify', express.json({ limit: '50kb' }), express.urlencoded({ extended: false, limit: '50kb' }),
  async (req, res) => {
    const b = req.body || {};
    const ref = String(b.merchant_transaction_id || '');
    try {
      const { rows: [p] } = await db.query('select id, notify_token from payments where ref=$1', [ref]);
      if (!p || !p.notify_token || !safeEq(b.notify_token || '', p.notify_token)) {
        return res.status(401).json({ error: 'notification invalide' });
      }
      await db.query('update payments set provider_id=coalesce(provider_id,$2) where id=$1', [p.id, b.transaction_id || null]);
      await finalize(p.id);
      res.status(200).json({ ok: true });
    } catch (e) {
      console.error('notify', e.message);
      res.status(500).json({ error: 'réessayez' });      // CinetPay renverra la notification
    }
  });
app.get('/api/cinetpay/notify', (_, res) => res.status(200).send('ok')); // test d'accessibilité

// ======================================================= NOTIFICATION WAVE (webhook Wave Business)
// Corps brut obligatoire : la signature porte sur les octets reçus. L'état est ensuite redemandé à Wave avant de donner le code.
app.post('/api/wave/webhook', express.raw({ type: '*/*', limit: '100kb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!wave.verify(req.headers, raw)) return res.status(401).json({ error: 'signature invalide' });
  try {
    const ev = JSON.parse(raw.toString('utf8') || '{}'), d = ev.data || {};
    if (String(ev.type || '').startsWith('checkout.session.') && d.id) {
      const { rows: [p] } = await db.query('select id from payments where provider_id=$1 or ref=$2 limit 1', [String(d.id), String(d.client_reference || '')]);
      if (p) await finalize(p.id);
    }
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error('wave webhook', e.message);
    res.status(500).json({ error: 'réessayez' });   // Wave renverra la notification
  }
});
app.get('/api/wave/webhook', (_, res) => res.status(200).send('ok'));

// ======================================================= NOTIFICATION MONEROO (webhook)
// Signature vérifiée sur le corps brut ; l'état est ensuite redemandé à Moneroo (montant, devise) avant de donner le code.
// Réponse rapide (Moneroo attend 3 s au plus) : 200 si la signature est bonne, 403 sinon.
app.post('/api/moneroo/webhook', express.raw({ type: '*/*', limit: '100kb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!moneroo.verify(req.headers, raw)) return res.status(403).json({ error: 'signature invalide' });
  res.status(200).json({ ok: true });
  try {
    const ev = JSON.parse(raw.toString('utf8') || '{}'), d = ev.data || {};
    if (!String(ev.event || '').startsWith('payment.') || !d.id) return;
    const ref = String((d.metadata || {}).ref || '');
    const { rows: [p] } = await db.query("select id from payments where provider_id=$1 or (ref=$2 and ref like 'MR%') limit 1", [String(d.id), ref]);
    if (p) await finalize(p.id);
  } catch (e) { console.error('moneroo webhook', e.message); }   // la page du ticket redemande l'état à Moneroo toutes les 3 s
});
app.get('/api/moneroo/webhook', (_, res) => res.status(200).send('ok'));

// Le logo du portail peut peser jusqu'à ~90 Ko : limite plus large pour ces seules adresses
app.use(/^\/api\/admin\/zones\/[^/]+\/portal/, express.json({ limit: '200kb' }));
app.use(/^\/api\/admin\/ads/, express.json({ limit: '300kb' }));   // image de la publicité (150 Ko après réduction)
app.use(/^\/api\/pay\/wave\/[^/]+\/proof$/, express.json({ limit: '900kb' }));   // capture du paiement Wave (réduite par l'application)
app.use(/^\/api\/(support\/upload|admin\/support\/\d+\/upload|reseller\/support\/\d+\/upload)$/, express.json({ limit: '7mb' }));   // photo, PDF, vocal
app.use(/^\/api\/admin\/equipments\/\d+\/photo$/, express.json({ limit: '1mb' }));   // photo d'une antenne (réduite par l'application)
app.use(express.json({ limit: '20kb' }));
app.use('/app', (req, res, next) => {
  res.set({ 'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-cache' });
  next();
});
// Page de l'application : les fichiers portent l'empreinte de leur contenu (app.js?v=…), le téléphone prend donc
// forcément la dernière version à chaque ouverture, sans jamais garder un ancien code en cache.
const APP_DIR = path.join(__dirname, '..', 'public', 'app');
// Les anciennes versions des applications ne savent pas télécharger elles-mêmes : elles ouvrent le navigateur du
// téléphone, qui n'a pas accès au serveur sans forfait. Le routeur garde donc une copie des applications dans son
// dossier hotspot (servie à http://10.10.0.1/monwifi.apk, accessible à tous les téléphones du Wi-Fi de la zone).
const ROUTER_APKS = [['client/MonWiFi.apk', 'monwifi.apk'], ['app/WiFiPro.apk', 'wifipro.apk']];
const APK_HASH = (() => {
  try {
    const h = crypto.createHash('sha256');
    for (const [f] of ROUTER_APKS) h.update(fs.readFileSync(path.join(__dirname, '..', 'public', f)));
    return h.digest('hex').slice(0, 16);
  } catch (e) { return null; }
})();
const appVersion = () => crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(APP_DIR, 'app.js'))).update(fs.readFileSync(path.join(APP_DIR, 'app.css')))
  .update(fs.readFileSync(path.join(__dirname, '..', 'public', 'tokens.css'))).update(fs.readFileSync(path.join(__dirname, '..', 'public', 'compta.js'))).digest('hex').slice(0, 10);
const APP_V = appVersion();
// Ancienne adresse Railway (…up.railway.app) : les PAGES ouvertes dans un navigateur passent sur le nom de domaine.
// Les appels /api (routeurs, paiements, anciennes applications) continuent de fonctionner sur les deux adresses.
const CANON = (() => { try { const h = new URL(PUBLIC_URL).host; return /\.up\.railway\.app$/i.test(h) ? null : h; } catch (e) { return null; } })();
app.use((req, res, next) => {
  if (!CANON || (req.method !== 'GET' && req.method !== 'HEAD') || !/\.up\.railway\.app$/i.test(req.hostname || '')
    || req.path.startsWith('/api/') || req.path.startsWith('/.well-known/')) return next();
  res.redirect(301, 'https://' + CANON + req.originalUrl);
});
app.get(['/app', '/app/', '/app/index.html'], (req, res) => {
  if (req.path === '/app') return res.redirect(301, '/app/');
  const html = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8')
    .replace('href="app.css"', `href="app.css?v=${APP_V}"`).replace('href="/tokens.css"', `href="/tokens.css?v=${APP_V}"`).replace('src="/compta.js"', `src="/compta.js?v=${APP_V}"`).replace('src="app.js"', `src="app.js?v=${APP_V}"`);
  res.set('Cache-Control', 'no-store').type('html').send(html);
});
app.get('/api/app-version', (_, res) => res.set('Cache-Control', 'no-store').json({ v: APP_V }));
// Mon Wi-Fi : même principe. L'application installée ouvre cette page à chaque lancement : seuls la page (petite) et les
// données passent par le réseau ; le code, les styles et les polices restent sur le téléphone tant qu'ils ne changent pas.
const CLIENT_DIR = path.join(__dirname, '..', 'public', 'client');
const CLIENT_V = crypto.createHash('sha256').update(fs.readFileSync(path.join(CLIENT_DIR, 'client.js'))).update(fs.readFileSync(path.join(CLIENT_DIR, 'client.css')))
  .update(fs.readFileSync(path.join(__dirname, '..', 'public', 'tokens.css'))).digest('hex').slice(0, 10);
app.get(['/client/', '/client/index.html'], (req, res) => {
  const html = fs.readFileSync(path.join(CLIENT_DIR, 'index.html'), 'utf8')
    .replace('href="client.css"', `href="client.css?v=${CLIENT_V}"`).replace('href="/tokens.css"', `href="/tokens.css?v=${CLIENT_V}"`).replace('src="client.js"', `src="client.js?v=${CLIENT_V}"`);
  res.set('Cache-Control', 'no-cache').type('html').send(html);
});
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res, p) => {
    // fichier demandé avec son empreinte (?v=…) : il ne changera jamais sous cette adresse -> gardé 1 an
    if (res.req && res.req.query && res.req.query.v && /\.(js|css)$/.test(p)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    else if (/[\\/]fonts[\\/].+\.woff2$/.test(p)) res.set('Cache-Control', 'public, max-age=2592000');   // polices : 30 jours
  },
}));
// Accueil : envoie vers la page d'achat (directement s'il n'y a qu'une zone)
// Site (smartconnection.app) : la page d'accueil EST le portail du Wi-Fi de la zone (même disposition, pubs, essai gratuit,
// promos, onglets), adapté à Internet : connexion par le portail du routeur (http://login.wifi), sans adresse MAC.
const HS_LOGIN = 'http://10.10.0.1/login';   // adresse du routeur : marche même quand le téléphone ne trouve pas « login.wifi »
const SITE_SHIM = `<script>
/* Version site du portail : pas de formulaire envoyé en clair depuis https (alerte du navigateur), on ouvre le portail du routeur */
(function () {
  var HS = '${HS_LOGIN}';
  // QR code d'un vendeur (?v=CODE) : gardé 30 jours, envoyé avec l'achat et l'ouverture du compte Mon Wi-Fi
  try { var rv = new URLSearchParams(location.search).get('v'); if (rv) localStorage.setItem('wzRef', JSON.stringify({ c: rv, t: Date.now() })); } catch (e) {}
  function nav(f) {
    var p = [];
    [].forEach.call(f.elements, function (e) { if (e.name && e.name !== 'dst' && e.name !== 'popup') p.push(encodeURIComponent(e.name) + '=' + encodeURIComponent(e.value)); });
    location.href = HS + '?' + p.join('&');
  }
  HTMLFormElement.prototype.submit = function () { nav(this); };
  window.addEventListener('submit', function (e) { if (e.defaultPrevented) return; e.preventDefault(); nav(e.target); });
  // essai gratuit et promos à réclamer : liés au téléphone (adresse MAC), seul le portail du routeur les donne
  var tb = document.getElementById('btn-trial');
  if (tb) { var nb = tb.cloneNode(true); nb.href = HS + '#go=trial'; tb.parentNode.replaceChild(nb, tb); }
  var tn = document.getElementById('trial-note'); if (tn && tn.textContent) tn.textContent += ' · sur le Wi-Fi de la zone';
  window.promoClaim = function (p) { location.href = HS + '#go=promo&id=' + p.id; };
  [].forEach.call(document.querySelectorAll('#promos .promo p'), function (x) { if (!x.parentNode.querySelector('.pcode')) x.textContent += ' · sur le Wi-Fi de la zone'; });
})();
</script>`;
async function sitePortal(id, res) {
  const { rows: [z] } = await db.query('select * from zones where id=$1', [id]);
  if (!z) return false;
  const page = portalPage(PUBLIC_URL, await withAds(z))
    .replace(/\$\(if error\)[\s\S]*?\$\(endif\)/g, '')
    .replace(/\$\(link-login-only-esc\)/g, encodeURIComponent(HS_LOGIN))
    .replace(/\$\(link-login-only\)/g, HS_LOGIN)
    .replace(/\$\([a-z-]+\)/g, '')
    .replace(/<\/body>(?![\s\S]*<\/body>)/, SITE_SHIM + '</body>');
  res.set('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(page);
  return true;
}
app.get('/', async (req, res) => {
  try {
    if (UUID.test(String(req.query.zone || '')) && await sitePortal(req.query.zone, res)) return;
    const { rows } = await db.query('select id, name from zones order by name');
    if (rows.length === 1) return void await sitePortal(rows[0].id, res);
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    res.send(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wi-Fi</title><link rel="stylesheet" href="style.css"></head><body><div class="wrap"><h1>Choisissez votre zone Wi-Fi</h1>
${rows.map((z) => `<a class="offer" href="/?zone=${z.id}"><span>${esc(z.name)}</span></a>`).join('') || '<p>Aucune zone.</p>'}
</div></body></html>`);
  } catch (e) { res.status(500).send('Erreur'); }
});
app.get('/api/health', (_, res) => res.json({ status: 'ok', paiement: cinetpay.isSandbox() ? 'bac a sable' : 'production', wave: wave.configured() ? 'automatique' : 'manuel', moneroo: moneroo.configured() ? 'actif' : 'absent' }));

// ============================================================ API PUBLIQUE CLIENT
// Tous les clients d'une zone sortent sur internet par la MÊME adresse (celle du routeur) : une limite « par adresse »
// s'appliquerait à toute la zone (des centaines de clients). Depuis une adresse de zone, la limite est comptée par
// appareil (jeton de session, sinon adresse MAC envoyée par le portail), et le reste de la zone a une limite large.
let ZONE_IPS = new Set();
async function loadZoneIps() {
  const { rows } = await db.query('select distinct jsonb_array_elements_text(router_ips) as ip from zones').catch(() => ({ rows: null }));
  if (rows) ZONE_IPS = new Set(rows.map((r) => r.ip));
}
setInterval(loadZoneIps, 60_000).unref();
setTimeout(loadZoneIps, 3_000).unref();
function devKey(req) {
  if (!ZONE_IPS.has(req.ip)) return 'ip:' + req.ip;
  const t = String(req.get('Authorization') || '').replace(/^Bearer /, '') || String(req.get('X-Client') || '') || String(req.get('X-Support-Token') || '');
  if (/^[a-f0-9]{32,64}$/i.test(t)) return 'tk:' + sha(t).slice(0, 24);
  const mac = String(req.body?.mac || req.query?.mac || '').toUpperCase().replace(/-/g, ':');
  if (/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) return 'mac:' + req.ip + ':' + mac;
  return 'zip:' + req.ip;
}
// max : par appareil (ou par adresse hors zone) ; zoneMax : pour les appareils d'une zone qui ne se font pas reconnaître
const limiter = (windowMs, max, zoneMax = max * 40) => rateLimit({ windowMs, keyGenerator: devKey, limit: (req) => (devKey(req).startsWith('zip:') ? zoneMax : max),
  standardHeaders: true, legacyHeaders: false, validate: false, message: { error: 'Trop de demandes : réessaie dans un instant.' } });
const payLimiter = limiter(60_000, 10);
// Moyens de paiement : Orange Money, MTN MoMo, Moov Money passent par CinetPay ; Wave par le lien Wave Business du gérant
const CP_OPS = ['orange', 'mtn', 'moov'];
const PAY_OPS_DEFAULT = { orange: true, mtn: true, moov: true, wave: true };
const payOps = (z) => ({ ...PAY_OPS_DEFAULT, ...(z?.pay_ops || {}) });
const WAVE_LINK_RE = /^https:\/\/pay\.wave\.com\/[A-Za-z0-9_\-/]{3,200}\/?(\?[A-Za-z0-9_=&.\-]{0,100})?$/;
// lien Wave avec le montant du forfait (le client n'a plus qu'à confirmer dans son application Wave)
// Lien Wave « marchand » (https://pay.wave.com/m/M_…/c/ci/) : le même lien sert pour n'importe quel montant (?amount=…).
// Retrouvé dans le lien général de la zone, sinon dans les liens déjà enregistrés pour les forfaits.
const WAVE_MERCHANT_RE = /^https:\/\/pay\.wave\.com\/m\/[A-Za-z0-9_-]+\/c\/[a-z]{2}\/?$/;
async function waveMerchantLink(z) {
  const bases = [z.wave_link];
  const { rows } = await db.query("select pay_links->>'wave' as l from pricings where zone_id=$1 and pay_links->>'wave' is not null order by active desc, archived, sort", [z.id]).catch(() => ({ rows: [] }));
  bases.push(...rows.map((r) => r.l));
  for (const l of bases) {
    try { const u = new URL(String(l || '')); u.search = ''; u.hash = ''; const s = u.toString(); if (WAVE_MERCHANT_RE.test(s)) return s; } catch (e) {}
  }
  return null;
}
function waveUrl(link, amount) {
  const u = new URL(link);
  if (!u.searchParams.has('amount')) u.searchParams.set('amount', String(amount));
  return u.toString();
}
// Lien Orange Money (Max it / Orange Money Business) : adresse https, sans espace ni caractère spécial
const LINK_RE = /^https:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/[^\s<>"'`]*)?$/;
const LINK_OPS = { wave: { name: 'Wave', method: 'WAVE', pre: 'WV' }, orange: { name: 'Orange Money', method: 'OM', pre: 'OM' } };
// paiement vérifié par le gérant : par lien, ou par simple transfert vers son numéro (Wave, Orange, MTN, Moov)
const MAN_OPS = { ...LINK_OPS, mtn: { name: 'MTN MoMo', method: 'MTN', pre: 'MT' }, moov: { name: 'Moov Money', method: 'MOOV', pre: 'MV' } };
const MAN_NAME = { WAVE: 'Wave', OM: 'Orange Money', MTN: 'MTN MoMo', MOOV: 'Moov Money' };
// numéro qui reçoit les transferts, par opérateur (affiché au client au moment de payer)
const payNums = (z) => { const n = z?.pay_nums || {}, o = {}; for (const k of Object.keys(MAN_OPS)) if (/^\d{8,15}$/.test(String(n[k] || ''))) o[k] = String(n[k]); return o; };
// lien de paiement d'un forfait : celui du forfait, sinon (Wave) le lien général de la zone avec le montant
function payLink(z, p, op) {
  const l = (p.pay_links || {})[op];
  if (l) return l;
  if (op === 'wave' && z.wave_link) return waveUrl(z.wave_link, p.price);
  return null;
}
function cleanLinks(b) {
  const out = {};
  for (const op of Object.keys(LINK_OPS)) {
    const l = String(b?.[op] || '').trim();
    if (!l) continue;
    if (l.length > 400 || !(op === 'wave' ? WAVE_LINK_RE : LINK_RE).test(l))
      throw new Error(op === 'wave' ? 'Lien Wave invalide : il commence par https://pay.wave.com/' : 'Lien Orange Money invalide : copie le lien de paiement complet (il commence par https://)');
    out[op] = l;
  }
  return out;
}
// wave_on : Wave activé (les forfaits qui ont leur propre lien sont payables même sans lien général)
// cp : Orange / MTN / Moov passent par CinetPay (en production) ; sinon par transfert au numéro du gérant (nums)
const clientPay = (z) => {
  // Moneroo branché : Wave, Orange, MTN et Moov passent tous par lui (payé = code tout de suite), plus par CinetPay
  const mn = moneroo.configured(), o = payOps(z), n = payNums(z), cp = !cinetpay.isSandbox() && !mn;
  const via = (k) => !!(o[k] && (cp || moneroo.supports(k) || n[k]));
  // auto : opérateurs confirmés sans le gérant (Wave Checkout pour Wave ; Moneroo pour les opérateurs qui lui sont confiés)
  const auto = {}; for (const k of ['wave', 'orange', 'mtn', 'moov']) auto[k] = !!(o[k] && ((k === 'wave' && wave.configured()) || moneroo.supports(k)));
  return { orange: via('orange'), mtn: via('mtn'), moov: via('moov'), wave: !!(o.wave && (auto.wave || z.wave_link || n.wave)), wave_on: o.wave, wave_auto: auto.wave, auto,
    on: { wave: o.wave, orange: o.orange, mtn: o.mtn, moov: o.moov }, nums: Object.fromEntries(Object.entries(n).filter(([k]) => o[k])), cp };
};
// pour l'application : quels forfaits ont un lien (jamais l'adresse elle-même avant le paiement)
const linkFlags = (pl) => ({ wave: !!(pl || {}).wave, orange: !!(pl || {}).orange });
// Liens de paiement des forfaits sans lien (nouveaux forfaits) ou dont le prix a changé : faits tout seuls à partir des liens
// déjà là. Wave : le lien marchand de la zone (même lien, montant du forfait). Wave ou Orange : le lien d'un autre forfait qui
// porte son montant dans l'adresse (?amount=200) -> même adresse avec le nouveau montant. Un lien saisi à la main sans montant
// reconnaissable n'est jamais touché.
function linkWithAmount(tpl, oldPrice, price) {
  try {
    const u = new URL(tpl); let hit = false;
    for (const [k, v] of [...u.searchParams]) if (/^\d+$/.test(v) && Number(v) === Number(oldPrice)) { u.searchParams.set(k, String(price)); hit = true; }
    return hit ? u.toString() : null;
  } catch (e) { return null; }
}
async function fillPayLinks(zoneId) {
  try {
    const { rows: [z] } = await db.query('select id, wave_link from zones where id=$1', [zoneId]);
    if (!z) return 0;
    const { rows: ps } = await db.query('select id, price, pay_links from pricings where zone_id=$1 and not promo and not archived', [z.id]);
    const merchant = await waveMerchantLink(z);
    let n = 0;
    for (const p of ps) {
      const pl = { ...(p.pay_links || {}) }, before = JSON.stringify(pl);
      for (const op of Object.keys(LINK_OPS)) {
        const cur = pl[op];
        // lien existant qui porte un AUTRE montant que le prix du forfait (prix changé) : on remet le bon montant
        if (cur) { try { const u = new URL(cur), a = u.searchParams.get('amount'); if (a && /^\d+$/.test(a) && Number(a) !== Number(p.price)) { u.searchParams.set('amount', String(p.price)); pl[op] = u.toString(); } } catch (e) {} continue; }
        if (op === 'wave' && merchant) { pl.wave = waveUrl(merchant, p.price); continue; }
        for (const o of ps) {   // modèle : un autre forfait dont le lien contient son propre montant
          const t = (o.pay_links || {})[op]; if (!t || o.id === p.id) continue;
          const l = linkWithAmount(t, o.price, p.price); if (l) { pl[op] = l; break; }
        }
      }
      if (JSON.stringify(pl) !== before) { await db.query('update pricings set pay_links=$2 where id=$1', [p.id, JSON.stringify(pl)]); n++; }
    }
    return n;
  } catch (e) { console.error('fillPayLinks', e.message); return 0; }
}

// Forfaits d'une zone (avec disponibilité)
app.get('/api/zones/:id', async (req, res) => {
  // Données publiques : le portail captif du routeur (http://login.wifi) les lit en direct
  res.set('Access-Control-Allow-Origin', '*');
  try {
    const { rows: [z] } = await db.query(
      'select id,name,locality,ssid,country,dial_code,support_phone,coalesce(trial_min,0) as trial_min, pay_ops, wave_link, pay_nums, portal from zones where id=$1', [req.params.id]);
    if (!z) return res.status(404).json({ error: 'Zone inconnue' });
    const { rows: offers } = await db.query(`
      select p.id,p.label,p.price,p.category,p.uptime,p.rate_down_k,p.shared_users,p.data_mb,p.pay_links,
        (select count(*) from tickets t where t.pricing_id=p.id and t.status='free' and t.channel='online' and not t.disabled)::int as stock
      from pricings p where p.zone_id=$1 and p.active order by p.sort, p.price`, [z.id]);
    const pay = clientPay(z); delete z.pay_ops; delete z.wave_link; delete z.pay_nums;
    // ?full=1 (site smartconnection.app) : personnalisation du portail ; le portail du routeur ne la demande pas (logo lourd)
    const pp = z.portal || {}; delete z.portal;
    if (req.query.full) z.portal = { tagline: pp.tagline || '', notice: pp.notice || '', best: pp.best || '', logo: pp.logo || '', color: pp.color || '' };
    res.json({ zone: { ...z, pay }, offers: offers.map((o) => ({ ...o, available: o.stock > 0, stock: undefined, pay_links: undefined, links: linkFlags(o.pay_links) })) });
  } catch (e) { res.status(400).json({ error: 'Zone invalide' }); }
});

// « Ce code est déjà utilisé sur un autre appareil » : le client peut le reprendre sur l'appareil qu'il a en main.
// On ne garde qu'un appareil à la fois : l'ancienne session est coupée par le routeur à sa prochaine synchro.
// Code : le code lui-même est le secret. Compte : identifiant + mot de passe obligatoires.
// Données restantes d'un code (page « connecté » du portail) : d'après le dernier rapport du routeur
app.get('/api/remaining', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const user = String(req.query.user || '');
  if (!UUID_IN.test(String(req.query.zone || '')) || !/^[A-Za-z0-9._-]{3,20}$/.test(user)) return res.status(400).json({ error: 'Requête invalide' });
  const { rows: [r] } = await db.query(`
    select rs.sessions, rs.reported_at,
      (select p.data_mb from tickets t join pricings p on p.id=t.pricing_id where t.zone_id=$1 and t.code=upper($2) limit 1) as data_mb
      from router_status rs where rs.zone_id=$1`, [req.query.zone, user]).catch(() => ({ rows: [] }));
  // fin du délai (comptée depuis la 1re connexion) : la page « Vous êtes connecté » affiche le vrai temps restant
  const { rows: [t] } = await db.query(`select case when t.first_used_at is not null then ${T_EXPIRES} end as ends, t.expired
      from tickets t join pricings p on p.id=t.pricing_id where t.zone_id=$1 and t.code=upper($2) limit 1`, [req.query.zone, user]).catch(() => ({ rows: [] }));
  const ends = t?.ends ? { ends: t.ends, ends_in: Math.max(0, Math.round((new Date(t.ends) - Date.now()) / 1000)), expired: t.expired } : {};
  const s = r && (r.sessions || []).find((x) => String(x.user).toUpperCase() === user.toUpperCase());
  if (!r || !r.data_mb || !s) return res.json({ remaining_b: null, ...ends });
  const used = s ? (s.dl || 0) + (s.ul || 0) : 0;
  const limit = s && s.lb ? s.lb : r.data_mb * 1048576;   // le routeur donne le volume restant au début de la session
  res.json({ remaining_b: Math.max(0, limit - used), total_b: r.data_mb * 1048576, at: r.reported_at, ...ends });
});

const takeoverZoneLimit = rateLimit({ windowMs: 10 * 60_000, max: 400, keyGenerator: (req) => 'z:' + String(req.body?.zone || '') });
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
app.get('/api/ad/ev', limiter(60_000, 60, 3000), async (req, res) => {
  const id = parseInt(req.query.id, 10), k = req.query.k === 'c' ? 'clicks' : 'views';
  if (Number.isInteger(id) && id > 0)
    await db.query(`insert into ad_stats(ad_id, day, ${k}) select id, current_date, 1 from ads where id=$1
       on conflict (ad_id, day) do update set ${k} = ad_stats.${k} + 1`, [id]).catch(() => {});
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }).send(GIF);
});

// Vidéo d'une pub, lue par le portail (avant connexion : l'adresse du serveur est dans le walled garden).
// Lecture par morceaux (Range) : indispensable pour l'iPhone ; quelques vidéos gardées en mémoire.
const videoCache = new Map();
async function adVideo(id) {
  if (videoCache.has(id)) { const v = videoCache.get(id); videoCache.delete(id); videoCache.set(id, v); return v; }
  const { rows: [v] } = await db.query('select mime, data from ad_videos where ad_id=$1', [id]).catch(() => ({ rows: [] }));
  if (!v) return null;
  videoCache.set(id, v);
  while (videoCache.size > 6) videoCache.delete(videoCache.keys().next().value);
  return v;
}
app.get('/api/ad/video/:id', limiter(60_000, 300, 6000), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const v = Number.isInteger(id) && id > 0 ? await adVideo(id) : null;
  if (!v) return res.status(404).send('');
  const total = v.data.length;
  res.set({ 'Content-Type': v.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=604800, immutable', 'Access-Control-Allow-Origin': '*' });
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? parseInt(m[1], 10) : total - parseInt(m[2], 10), end = m[1] && m[2] ? parseInt(m[2], 10) : total - 1;
    start = Math.max(0, start); end = Math.min(end, total - 1);
    if (start > end) return res.status(416).set('Content-Range', `bytes */${total}`).end();
    return res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 }).end(v.data.subarray(start, end + 1));
  }
  res.set('Content-Length', total).end(v.data);
});

// ---------------------------------------------------------------- PROMOS GRATUITES (portail)
// « 24 h », « 3 jours » ; + délai pour les utiliser et volume s'il y en a
const durTxt = (u) => { const m = /^(\d+)([hd])$/.exec(u || ''); if (!m) return u; const n = +m[1];
  return m[2] === 'h' ? (n % 24 === 0 && n >= 48 ? n / 24 + ' jours' : n + ' h') : n + (n > 1 ? ' jours' : ' jour'); };
function promoDesc(o) {
  let d = 'Internet gratuit ' + durTxt(o.uptime);
  if (o.validity_s && o.validity_s !== durSec(o.uptime)) {
    const h = o.validity_s / 3600; d += ', à utiliser en ' + (h % 24 === 0 ? (h / 24) + (h > 24 ? ' jours' : ' jour') : String(h).replace('.', ',') + ' h');
  }
  if (o.data_mb) d += ' (' + (o.data_mb >= 1024 ? String(+(o.data_mb / 1024).toFixed(1)).replace('.', ',') + ' Go' : o.data_mb + ' Mo') + ')';
  return d;
}
const promoZoneLimit = rateLimit({ windowMs: 10 * 60_000, max: 1000, keyGenerator: (req) => 'pz:' + String(req.body?.zone || '') });
// Le client touche 🎁 sur le portail : il reçoit un code gratuit (une fois par téléphone, ou une fois par jour).
// S'il l'a déjà pris, on lui redonne le même code (il se reconnecte avec).
// Une promo se prend DEPUIS le Wi-Fi de la zone : la demande sort alors par l'adresse internet du routeur.
// Une demande venue d'ailleurs (quelqu'un qui invente des adresses MAC pour vider la promo) est limitée à 3 par heure et par zone.
async function promoWhere(req, res, next) {
  const { rows: [z] } = await db.query('select router_ips from zones where id=$1', [String(req.body?.zone || '')]).catch(() => ({ rows: [] }));
  const ips = z?.router_ips || [];
  req.wzInside = !ips.length || ips.includes(req.ip);
  if (!req.wzInside) console.warn('promo : demande hors du Wi-Fi de la zone', req.ip);
  next();
}
const promoOutside = rateLimit({ windowMs: 60 * 60_000, max: 3, keyGenerator: (req) => 'po:' + String(req.body?.zone || ''), skip: (req) => req.wzInside,
  handler: (req, res) => res.set('Access-Control-Allow-Origin', '*').status(429).json({ error: 'Ouvre cette page depuis le Wi-Fi de la zone pour profiter de la promo.' }) });
app.post('/api/promo/claim', limiter(10 * 60_000, 20, 1000), promoZoneLimit, promoWhere, promoOutside, async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const b = req.body || {};
  const mac = String(b.mac || '').trim().toUpperCase().replace(/-/g, ':');
  if (!MAC_RE.test(mac)) return res.status(400).json({ error: 'Appareil non reconnu : ouvre cette page depuis le Wi-Fi.' });
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [o] } = await c.query(`select o.*, z.sync_interval_s, z.watch_s, p.validity_s from promos o join zones z on z.id=o.zone_id join pricings p on p.id=o.pricing_id
       where o.id=$1 and o.zone_id=$2 for update of o`, [parseInt(b.promo, 10) || 0, String(b.zone || '')]);
    const now = new Date();
    if (!o || !o.active || (o.starts_at && o.starts_at > now) || (o.ends_at && o.ends_at <= now)) {
      await c.query('rollback'); return res.status(404).json({ error: 'Cette promo est terminée.' });
    }
    const { rows: [old] } = await c.query(`select code from promo_claims where promo_id=$1 and mac=$2 ${o.repeat === 'daily' ? 'and day=current_date' : ''} order by id desc limit 1`, [o.id, mac]);
    if (old) { await c.query('rollback'); return res.json({ code: old.code, again: true, wait_s: reactS(o) + 8 }); }
    if (o.max_claims) {
      const { rows: [{ n }] } = await c.query('select count(*)::int n from promo_claims where promo_id=$1', [o.id]);
      if (n >= o.max_claims) { await c.query('rollback'); return res.status(410).json({ error: 'Désolé, tous les accès gratuits de cette promo ont été distribués.' }); }
    }
    let code = null;
    for (let i = 0; i < 6 && !code; i++) {
      const r = await c.query('insert into tickets(zone_id,pricing_id,code,validity_s,promo_id,bind_mac) values($1,$2,$3,$4,$5,$6) on conflict do nothing returning code',
        [o.zone_id, o.pricing_id, newCode(), o.validity_s, o.id, mac]);
      if (r.rowCount) code = r.rows[0].code;
    }
    if (!code) throw new Error('aucun code libre');
    await c.query('insert into promo_claims(promo_id, mac, code) values($1,$2,$3)', [o.id, mac, code]);
    await c.query('commit');
    wake(o.zone_id);
    res.json({ code, wait_s: reactS(o) + 8 });
  } catch (e) { await c.query('rollback').catch(() => {}); console.error('promo', e.message); res.status(400).json({ error: 'Réessaie dans un instant.' }); }
  finally { c.release(); }
});
app.options(/^\/api\/promo\//, (_, res) => res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET, POST' }).sendStatus(204));
// Le code gratuit est-il arrivé sur le routeur ? (le portail attend avant de connecter le client)
app.get('/api/promo/ready', limiter(60_000, 60, 6000), async (req, res) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  const { rows: [t] } = await db.query('select status from tickets where zone_id=$1 and code=$2 and promo_id is not null',
    [String(req.query.zone || ''), String(req.query.code || '').toUpperCase()]).catch(() => ({ rows: [] }));
  res.json({ ready: !!t && (t.status === 'free' || t.status === 'sold') });
});

// ---- INTERNET OUVERT POUR PAYER ----
// La fenêtre « Se connecter au Wi-Fi » du téléphone n'ouvre pas l'application Wave, et sans connexion validée les applications
// passent par les données mobiles (souvent vides). L'appareil qui a lancé un achat reçoit donc 10 min d'internet (débit réduit) :
// il paie dans Wave, puis son code le connecte tout seul. 3 ouvertures sans achat payé par appareil et par 24 h.
const PASS_S = 600, PASS_MAX = 3;
async function passPromo(zoneId) {
  const get = () => db.query('select id, pricing_id from promos where zone_id=$1 and pass', [zoneId]).then((r) => r.rows[0]);
  const x = await get(); if (x) return x;
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [p] } = await c.query(`insert into pricings(zone_id,profile,label,price,uptime,sort,category,rate_up_k,rate_down_k,shared_users,validity_s,active,promo)
       values($1,'tmp','Internet pour payer',0,'1h',999,'famille',1000,1000,1,$2,false,true) returning id`, [zoneId, PASS_S]);
    await c.query("update pricings set profile='F' || id where id=$1", [p.id]);
    await c.query("insert into promos(zone_id,pricing_id,title,active,pass) values($1,$2,'Internet pour payer',false,true)", [zoneId, p.id]);
    await c.query('commit');
  } catch (e) { await c.query('rollback').catch(() => {}); if (e.code !== '23505') throw e; } finally { c.release(); }
  return get();
}
const passOutside = rateLimit({ windowMs: 60 * 60_000, max: 3, keyGenerator: (req) => 'ps:' + String(req.body?.zone || ''), skip: (req) => req.wzInside, validate: false,
  handler: (req, res) => res.status(429).json({ error: 'Ouvre cette page depuis le Wi-Fi de la zone.' }) });
app.post('/api/pay/pass', limiter(10 * 60_000, 15, 600), promoWhere, passOutside, async (req, res) => {
  const b = req.body || {};
  let mac = String(b.mac || ''); try { mac = decodeURIComponent(mac); } catch (e) {}
  mac = mac.trim().toUpperCase().replace(/-/g, ':');
  const zone = String(b.zone || '');
  if (!MAC_RE.test(mac) || !UUID.test(zone)) return res.status(400).json({ error: 'Appareil non reconnu : ouvre cette page depuis le Wi-Fi.' });
  try {
    const { rows: [p] } = await db.query(`select p.id, p.pin, p.mac, z.sync_interval_s, z.watch_s from payments p join zones z on z.id=p.zone_id
       where p.ref=$1 and p.zone_id=$2 and p.status='pending' and p.reseller_id is null and p.created_at > now() - interval '24 hours'`, [String(b.ref || ''), zone]);
    if (!p) return res.status(404).json({ error: 'Achat introuvable ou terminé.' });
    if (p.mac && String(p.mac).toUpperCase() !== mac) return res.status(403).json({ error: 'Cet achat a été lancé sur un autre appareil.' });
    const o = await passPromo(zone);
    const c = await db.connect();
    let code = null, left = PASS_S;
    try {
      await c.query('begin');
      await c.query('select pg_advisory_xact_lock(hashtext($1))', ['pass:' + zone + mac]);
      // ouverture encore utilisable (pas commencée, ou il reste plus de 4 min) : la même
      const { rows: [old] } = await c.query(`select code, case when first_used_at is null then $3::int else ceil(extract(epoch from first_used_at + $3::int * interval '1 second' - now()))::int end as left_s
         from tickets where zone_id=$1 and promo_id=$2 and bind_mac=$4 and not expired and not retire and not disabled and removed_at is null
           and created_at > now() - interval '6 hours' and (first_used_at is null or first_used_at > now() - interval '6 minutes') order by id desc limit 1`, [zone, o.id, PASS_S, mac]);
      if (old) { code = old.code; left = old.left_s; } else {
        const { rows: [n] } = await c.query(`select (select count(*) from tickets where zone_id=$1 and promo_id=$2 and bind_mac=$3 and first_used_at > now() - interval '24 hours')::int used,
            (select count(*) from payments where zone_id=$1 and upper(mac)=$3 and pass_code is not null and status='success' and completed_at > now() - interval '24 hours')::int paid`, [zone, o.id, mac]);
        if (n.used >= PASS_MAX + n.paid) { await c.query('rollback'); return res.status(429).json({ error: 'Internet pour payer a déjà été ouvert plusieurs fois aujourd’hui sur ce téléphone.', limit: true }); }
        for (let i = 0; i < 6 && !code; i++) {
          const r = await c.query('insert into tickets(zone_id,pricing_id,code,validity_s,limit_s,promo_id,bind_mac) values($1,$2,$3,$4,$4,$5,$6) on conflict do nothing returning code',
            [zone, o.pricing_id, 'PAYE' + newCode(6), PASS_S, o.id, mac]);
          if (r.rowCount) code = r.rows[0].code;
        }
      }
      if (!code) throw new Error('aucun code libre');
      let pin = p.pin;
      for (let i = 0; i < 20 && !pin; i++) {
        const v = String(crypto.randomInt(10000, 100000));
        const { rows: dup } = await c.query("select 1 from payments where pin=$1 and created_at > now() - interval '24 hours'", [v]);
        if (!dup.length) pin = v;
      }
      await c.query('update payments set pin=$2, pin_at=now(), pass_code=$3, mac=coalesce(mac,$4) where id=$1', [p.id, pin, code, mac]);
      await c.query('commit');
      wake(zone);
      res.json({ code, pin, left_s: left, min: Math.round(PASS_S / 60), wait_s: reactS(p) + 8 });
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  } catch (e) { console.error('passe paiement', e.message); if (!res.headersSent) res.status(500).json({ error: 'Réessaie dans un instant.' }); }
});
// L'achat payé reconnecte l'appareil avec son code (seulement s'il a eu l'ouverture « pour payer »)
async function passRelog(paymentId) {
  try {
    const { rows: [x] } = await db.query(`select p.zone_id, upper(p.mac) mac, t.code from payments p join tickets t on t.id=p.ticket_id
       where p.id=$1 and p.status='success' and p.pass_code is not null and p.account_id is null and p.completed_at > now() - interval '15 minutes'`, [paymentId]);
    if (!x || !MAC_RE.test(x.mac || '')) return;
    await db.query("insert into router_commands(zone_id, kind, arg, label) values($1,'relog',$2,'Connexion après paiement')", [x.zone_id, x.mac + '|' + x.code]);
    wake(x.zone_id);
  } catch (e) { console.error('connexion après paiement', e.message); }
}
// smartconnection.app/12345 (numéro court) ou /w/PAYE… (page du routeur après l'ouverture) : reprend l'achat, Wave s'ouvre
const pinLimit = rateLimit({ windowMs: 10 * 60_000, max: 20, keyGenerator: (req) => 'pin:' + req.ip, validate: false, skipSuccessfulRequests: true, requestWasSuccessful: (req, res) => !!res.locals.found,
  handler: (req, res) => res.status(429).type('text').send('Trop d’essais : attends quelques minutes.') });
app.get([/^\/(\d{5})$/, /^\/w\/(PAYE[A-Z0-9]{6})$/], pinLimit, async (req, res) => {
  const v = req.params[0], { rows: [p] } = await db.query(`select ref, zone_id from payments where ${v.length === 5 ? "pin_at > now() - interval '2 hours' and pin" : 'pass_code'}=$1 and created_at > now() - interval '24 hours' order by created_at desc limit 1`, [v]).catch(() => ({ rows: [] }));
  res.locals.found = !!p;
  res.set('Cache-Control', 'no-store').redirect(302, p ? `/acheter.html?zone=${p.zone_id}&suivre=${p.ref}` : '/');
});
app.get('/api/pay/suivre/:ref', limiter(60_000, 30, 2000), async (req, res) => {
  const { rows: [p] } = await db.query(`select p.ref, p.status, p.pin, p.method, p.amount, p.pricing_label as label, p.proof_at is not null as sent, p.manual, pr.price, pr.pay_links, z.wave_link, z.pay_nums
      from payments p join zones z on z.id=p.zone_id left join pricings pr on pr.id=p.pricing_id where p.ref=$1 and p.pass_code is not null and p.created_at > now() - interval '24 hours'`, [req.params.ref]).catch(() => ({ rows: [] }));
  if (!p) return res.status(404).json({ error: 'Achat introuvable' });
  const op = OP_OF[p.method] || 'wave', url = LINK_OPS[op] ? payLink(p, { price: p.price, pay_links: p.pay_links }, op) : null;
  res.set('Cache-Control', 'no-store').json({ ref: p.ref, status: p.status, pin: p.pin, op, amount: p.amount, label: p.label, sent: p.sent, url, num: url ? null : payNums(p)[op] || null });
});
// Portail rouvert après le paiement : cet appareil a un code payé qu'il n'a pas encore utilisé
app.get('/api/pay/mine', limiter(60_000, 20, 2000), async (req, res) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  const zone = String(req.query.zone || ''); let mac = String(req.query.mac || '').toUpperCase();
  if (!UUID.test(zone) || !MAC_RE.test(mac)) return res.json({});
  const { rows: [z] } = await db.query('select router_ips from zones where id=$1', [zone]).catch(() => ({ rows: [] }));
  if (!z || ((z.router_ips || []).length && !z.router_ips.includes(req.ip))) return res.json({});
  const { rows: [x] } = await db.query(`select t.code, p.pricing_label as label from payments p join tickets t on t.id=p.ticket_id
     where p.zone_id=$1 and upper(p.mac)=$2 and p.pass_code is not null and p.status='success' and p.completed_at > now() - interval '24 hours'
       and t.first_used_at is null and not t.disabled and not t.expired and not t.retire order by p.completed_at desc limit 1`, [zone, mac]).catch(() => ({ rows: [] }));
  res.json(x || {});
});

app.post('/api/takeover', limiter(10 * 60_000, 10, 400), takeoverZoneLimit, async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  try {
    const { zone, code, login, password } = req.body || {};
    const { rows: [z] } = await db.query('select id, sync_interval_s, watch_s from zones where id=$1', [zone]).catch(() => ({ rows: [] }));
    if (!z) return res.status(404).json({ error: 'Zone inconnue' });
    let user = null;
    if (code) {
      const c = String(code).trim().toUpperCase();
      const { rows: [t] } = await db.query(`select t.code, t.disabled, t.expired from tickets t where t.zone_id=$1 and t.code=$2`, [z.id, c]);
      // Code inconnu, suspendu ou expiré : on répond EXACTEMENT comme pour un bon code (rien n'est fait).
      // Sinon ce point d'accès servirait à tester des codes au hasard. Le routeur refusera la connexion ensuite.
      if (!t || t.disabled || t.expired) return res.json({ ok: true, wait_s: reactS(z) + 8 });
      user = t.code;
    } else if (login) {
      const key = 'acc:' + z.id + ':' + String(login).trim().toLowerCase();
      if (lockedOut(key)) return res.status(429).json({ error: 'Trop d\'essais : réessaie dans 30 minutes.' });
      const { rows: [a] } = await db.query('select login, password, disabled, expired from accounts where zone_id=$1 and login=$2',
        [z.id, String(login).trim().toLowerCase()]);
      if (!a || !safeEq(String(password || ''), a.password)) { failed(key); return res.status(403).json({ error: 'Identifiant ou mot de passe incorrect' }); }
      if (a.disabled || a.expired) return res.status(403).json({ error: 'Ce compte est suspendu ou son délai est dépassé.' });
      user = a.login;
    } else return res.status(400).json({ error: 'Code manquant' });
    const { rows: [dup] } = await db.query("select 1 from router_commands where zone_id=$1 and kind='kick_user' and arg=$2 and status in ('pending','sent')", [z.id, user]);
    if (!dup) await db.query("insert into router_commands(zone_id,kind,arg,label) values($1,'kick_oldest',$2,'limite d''appareils : le plus ancien libéré')", [z.id, user]);
    wake(z.id);
    res.json({ ok: true, wait_s: reactS(z) + 8 });
  } catch (e) { console.error('takeover', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});
app.options('/api/takeover', (_, res) => res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST' }).sendStatus(204));

// Démarrer un paiement
// Vérifications communes à tous les paiements (CinetPay, Wave) : zone, forfait, numéro, compte ou stock de codes
class PayError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
async function payCheck(b) {
  const { rows: [z] } = await db.query('select * from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
  if (!z) throw new PayError(404, 'Zone inconnue');
  const { rows: [p] } = await db.query('select * from pricings where id=$1 and zone_id=$2 and active', [b.pricingId, z.id]).catch(() => ({ rows: [] }));
  if (!p) throw new PayError(404, 'Forfait inconnu');
  const tel = normalizePhone(b.phone, z.dial_code);
  if (!tel) throw new PayError(400, 'Numéro de téléphone invalide');
  // Recharge d'un compte client : pas besoin de stock de codes
  let account = null;
  if (b.account) {
    const login = String(b.account).trim().toLowerCase();
    ({ rows: [account] } = await db.query('select id, login from accounts where zone_id=$1 and login=$2', [z.id, login]));
    if (!account) throw new PayError(404, 'Compte introuvable : vérifie ton identifiant');
  } else {
    // Ne JAMAIS faire payer s'il n'y a plus de ticket
    const { rows: [s] } = await db.query(
      "select count(*)::int n from tickets where pricing_id=$1 and status='free' and channel='online' and not disabled", [p.id]);
    if (s.n < 1) throw new PayError(409, 'Forfait momentanément épuisé, réessayez dans 2 minutes');
  }
  return { z, p, tel, account };
}
// Un seul achat en attente par client (même numéro, même compte ou même appareil) : il patiente jusqu'à la validation,
// ou annule s'il n'a pas payé. Paiement vérifié par le gérant : 24 h ; Wave automatique / CinetPay : 15 min.
const OP_OF = { WAVE: 'wave', OM: 'orange', MTN: 'mtn', MOOV: 'moov' };
// un seul achat en attente par numéro, compte Wi-Fi, appareil ET compte Mon Wi-Fi (changer de numéro ne suffit pas)
async function pendingOf(z, tel, account, mac, clientId) {
  const { rows: [x] } = await db.query(`select p.ref, p.method, p.manual, p.pricing_label as label, p.amount, p.proof_at is not null as proof, p.provider_id, p.pricing_id, pr.pay_links, pr.price
      from payments p left join pricings pr on pr.id=p.pricing_id
     where p.zone_id=$1 and p.status='pending' and (p.phone=$2 or ($3::int is not null and p.account_id=$3) or ($4::text is not null and p.mac=$4) or ($5::bigint is not null and p.client_id=$5))
       and ((p.manual and p.created_at > now() - interval '24 hours') or (not p.manual and p.created_at > now() - interval '15 minutes'))
     order by p.created_at desc limit 1`, [z.id, tel, account?.id || null, mac || null, clientId || null]);
  if (!x) return null;
  const op = OP_OF[x.method] || null;
  const url = x.manual && op && LINK_OPS[op] ? payLink(z, { price: x.price, pay_links: x.pay_links }, op) : null;
  return { ref: x.ref, op, label: x.label, amount: x.amount, manual: !!x.manual, proof: x.proof, auto: !x.manual && String(x.provider_id || '').startsWith('cos-'),
    url, num: x.manual && op && !url ? payNums(z)[op] || null : null };
}
function pendingErr(res, pd) {
  return res.status(409).json({ pending: pd, error: `Tu as déjà un achat en attente (${pd.label} · ${pd.amount} F). Patiente jusqu’à sa validation par le gérant : ton code s’affichera tout seul. Si tu n’as pas payé, annule-le pour en faire un autre.` });
}
// achat lancé depuis « Écrire au gérant » : la capture et le code arriveront dans cette conversation
async function payThread(req, ref, zid) {
  const t = await supThread(req.body?.sup).catch(() => null);
  if (t && t.zone_id === zid) await db.query('update payments set thread_id=$2, client_id=coalesce(client_id, $3) where ref=$1', [ref, t.id, t.client_id]).catch(() => {});
}
async function payOwner(req, ref) {
  const me = await idAuth(req).catch(() => null); if (me) await db.query('update payments set client_id=$2 where ref=$1', [ref, me.id]).catch(() => {});
  await payRef(ref, req.body?.ref).catch((e) => console.error('apport', e.message));
}
const refCode = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
async function payRef(ref, code) {
  await db.query(`update payments y set ref_rs = coalesce(
      (select r.id from resellers r where r.zone_id=y.zone_id and r.active and r.ref_code=$2 and $2 <> ''),
      (select r.id from clients c join resellers r on r.id=c.ref_rs where r.zone_id=y.zone_id and r.active
         and (c.id=y.client_id or right(regexp_replace(c.phone, '\\D', '', 'g'), 10)=right(regexp_replace(coalesce(y.phone, ''), '\\D', '', 'g'), 10))
       order by (c.id=y.client_id) desc limit 1))
    where ref=$1 and reseller_id is null and status='pending'`, [ref, refCode(code)]);
}
// code personnel d'un vendeur (6 caractères faciles à lire), créé à la première demande
async function rsRefCode(id) {
  const { rows: [x] } = await db.query('select ref_code from resellers where id=$1', [id]);
  if (x?.ref_code) return x.ref_code;
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 8; i++) {
    const c = Array.from(crypto.randomBytes(6), (b) => A[b % A.length]).join('');
    const { rowCount } = await db.query('update resellers set ref_code=$2 where id=$1 and ref_code is null', [id, c]).catch(() => ({ rowCount: 0 }));
    if (rowCount) return c;
    const { rows: [y] } = await db.query('select ref_code from resellers where id=$1', [id]);
    if (y?.ref_code) return y.ref_code;
  }
  return null;
}
app.post('/api/pay', payLimiter, async (req, res) => {
  let z, p, tel, account;
  try { ({ z, p, tel, account } = await payCheck(req.body || {})); }
  catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  try { const pd = await pendingOf(z, tel, account, payMac(req.body?.mac), (await idAuth(req).catch(() => null))?.id); if (pd) return pendingErr(res, pd); } catch (e) { console.error('pendingOf', e.message); }
  // opérateur choisi dans l'application : il doit être activé par le gérant (page d'achat du portail : au moins un)
  const ops = payOps(z), op = String(req.body?.op || '');
  if (op ? !(CP_OPS.includes(op) && ops[op]) : !CP_OPS.some((k) => ops[k])) return res.status(403).json({ error: 'Ce moyen de paiement est désactivé : choisis-en un autre.' });
  if (cinetpay.isSandbox()) return res.status(503).json({ error: 'Ce moyen de paiement n’est pas encore ouvert : choisis-en un autre ou écris au gérant.' });
  try {
    const { login } = req.body || {};

    // Adresse de connexion du hotspot transmise par login.html (http://login.wifi/login)
    const loginUrl = /^http:\/\/[a-z0-9.-]+(:\d+)?\/login$/i.test(login || '') ? login : null;
    // Référence courte et imprévisible (CinetPay : 30 caractères max) — sert aussi de clé à la page ticket
    const ref = 'WZ' + crypto.randomBytes(12).toString('hex').toUpperCase();
    const { rows: [pay] } = await db.query(
      `insert into payments(zone_id,pricing_id,pricing_label,amount,phone,ref,login_url,account_id,mac)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [z.id, p.id, account ? 'Recharge ' + p.label : p.label, p.price, tel, ref, loginUrl, account?.id || null, payMac(req.body.mac)]);
    await payOwner(req, ref); await payThread(req, ref, z.id);

    const back = req.body.back === 'client' ? `${PUBLIC_URL}/client/?paid=${ref}` : `${PUBLIC_URL}/ticket.html?r=${ref}`;
    const cp = await cinetpay.initPayment({
      ref, amount: p.price,
      designation: `Ticket Wi-Fi ${p.label} - ${z.name}`.slice(0, 255),
      phone: tel,
      email: `client${tel}@${new URL(PUBLIC_URL).hostname}`,
      successUrl: back, failedUrl: back,
      notifyUrl: `${PUBLIC_URL}/api/cinetpay/notify`,
    });
    await db.query('update payments set notify_token=$2, provider_id=$3 where id=$1',
      [pay.id, cp.notifyToken, cp.transactionId]);
    // Avec le canal PUSH, CinetPay peut envoyer la demande directement sur le téléphone :
    // dans ce cas pas de page de paiement, on va directement attendre le ticket.
    res.json({ checkout_url: cp.paymentUrl || back, payment_id: ref });
  } catch (e) {
    console.error('pay', e.message);
    res.status(502).json({ error: 'Paiement indisponible, réessayez' });
  }
});

// Statut du paiement + ticket (la page ticket.html l'interroge toutes les 3 s)
// Accepte la référence WZ... (ou l'identifiant interne)
// interrogée toutes les 3 s par la page du ticket ; un appel peut interroger CinetPay : limité par appareil
app.get('/api/payment/:key', limiter(60_000, 60, 3000), async (req, res) => {
  try {
    const key = req.params.key;
    const where = UUID.test(key) ? 'id=$1' : 'ref=$1';
    let { rows: [p] } = await db.query(`select * from payments where ${where}`, [key]);
    if (!p) return res.status(404).json({ error: 'Paiement inconnu' });
    if (p.status === 'pending' && Date.now() - new Date(p.created_at) > 8000) {
      await finalize(p.id).catch((e) => console.error('finalize', e.message));
      ({ rows: [p] } = await db.query('select * from payments where id=$1', [p.id]));
    }
    let code = null, account = null;
    if (p.ticket_id) ({ rows: [{ code }] } = await db.query('select code from tickets where id=$1', [p.ticket_id]));
    if (p.account_id) ({ rows: [account] } = await db.query(
      'select login, greatest(credit_s-used_s,0)::int as remaining_s from accounts where id=$1', [p.account_id]));
    let moved;
    if (p.status === 'cancelled' && p.manual) {
      const { rows: [m] } = await db.query(`select ref from payments where zone_id=$1 and manual and status in ('success','paid_no_stock') and id<>$2
          and right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = right(regexp_replace(coalesce($3,''), '\\D', '', 'g'), 10)
          and created_at between $4::timestamptz - interval '30 minutes' and $4::timestamptz + interval '30 minutes' order by completed_at desc limit 1`,
        [p.zone_id, p.id, p.phone || '', p.created_at]).catch(() => ({ rows: [] }));
      moved = m && m.ref;
    }
    res.json({ status: p.status, label: p.pricing_label, amount: p.amount, code, login: p.login_url, account, moved,
      manual: p.manual || undefined, proof: p.manual ? !!p.proof_at : undefined, note: p.manual && p.status === 'failed' ? p.review_note : undefined });
  } catch { res.status(400).json({ error: 'Paiement invalide' }); }
});

// ---- Paiement Wave par lien (Wave Business) : 1) le client ouvre le lien et paie dans son application Wave,
// 2) il envoie la capture d'écran du paiement, 3) le gérant (ou un revendeur autorisé) vérifie et valide :
// le code (ou la recharge du compte) apparaît alors dans l'application du client.
app.post('/api/pay/wave', payLimiter, async (req, res) => {
  try {
    const { z, p, tel, account } = await payCheck(req.body || {});
    const pd = await pendingOf(z, tel, account, payMac(req.body?.mac), (await idAuth(req).catch(() => null))?.id);
    if (pd) return pendingErr(res, pd);
    const op = MAN_OPS[req.body?.op] ? req.body.op : 'wave', L = MAN_OPS[op];
    // Wave automatique : le client paie dans Wave, Wave nous prévient, le code s'affiche tout seul
    // fenêtre « Se connecter au Wi-Fi » du téléphone : elle ne peut pas ouvrir l'application Wave (la page Wave
    // renvoie vers le Play Store, bloqué sans ticket) → transfert au numéro du gérant quand il en a un
    const captive = !!req.body?.captive && !!payNums(z)[op];
    if (op === 'wave' && payOps(z).wave && wave.configured() && !captive) {
      const ref = 'WA' + crypto.randomBytes(12).toString('hex').toUpperCase();
      const loginUrl = /^http:\/\/[a-z0-9.-]+(:\d+)?\/login$/i.test(req.body.login || '') ? req.body.login : null;
      const { rows: [pay] } = await db.query(`insert into payments(zone_id,pricing_id,pricing_label,amount,phone,ref,login_url,account_id,mac,method)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,'WAVE') returning id`, [z.id, p.id, account ? 'Recharge ' + p.label : p.label, p.price, tel, ref, loginUrl, account?.id || null, payMac(req.body.mac)]);
      await payOwner(req, ref); await payThread(req, ref, z.id);
      const back = req.body.back === 'client' ? `${PUBLIC_URL}/client/?paid=${ref}` : `${PUBLIC_URL}/ticket.html?r=${ref}`;
      try {
        const w = await wave.createSession({ amount: p.price, ref, successUrl: back, errorUrl: back });
        await db.query('update payments set provider_id=$2 where id=$1', [pay.id, w.id]);
        return res.json({ ref, url: w.url, auto: true, amount: p.price, op });
      } catch (e) {
        console.error('wave checkout', e.message);
        await db.query("update payments set status='failed', completed_at=now() where id=$1", [pay.id]);
        if (!z.wave_link && !payNums(z).wave && !(p.pay_links || {}).wave) throw new PayError(502, 'Wave ne répond pas : réessaie dans un instant ou choisis un autre moyen.');
        // sinon : paiement par lien ou par numéro, vérifié par le gérant
      }
    }
    // Moneroo : Wave, Orange Money, MTN ou Moov, confirmé automatiquement (pas de capture, pas de validation du gérant)
    if (moneroo.supports(op) && payOps(z)[op] && !captive) {
      const ref = 'MR' + crypto.randomBytes(12).toString('hex').toUpperCase();
      const loginUrl = /^http:\/\/[a-z0-9.-]+(:\d+)?\/login$/i.test(req.body.login || '') ? req.body.login : null;
      const { rows: [pay] } = await db.query(`insert into payments(zone_id,pricing_id,pricing_label,amount,phone,ref,login_url,account_id,mac,method)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`, [z.id, p.id, account ? 'Recharge ' + p.label : p.label, p.price, tel, ref, loginUrl, account?.id || null, payMac(req.body.mac), L.method]);
      await payOwner(req, ref); await payThread(req, ref, z.id);
      const back = req.body.back === 'client' ? `${PUBLIC_URL}/client/?paid=${ref}` : `${PUBLIC_URL}/ticket.html?r=${ref}`;
      try {
        const m = await moneroo.createPayment({ amount: p.price, ref, op, phone: tel, returnUrl: back,
          description: `${account ? 'Recharge ' : ''}Wi-Fi ${p.label} - ${z.name}`, email: `client${tel || 'wifi'}@${new URL(PUBLIC_URL).hostname}` });
        await db.query('update payments set provider_id=$2 where id=$1', [pay.id, m.id]);
        return res.json({ ref, url: m.url, auto: true, amount: p.price, op, name: L.name });
      } catch (e) {
        console.error('moneroo', e.message);
        await db.query("update payments set status='failed', completed_at=now() where id=$1", [pay.id]);
        if (!payNums(z)[op] && !(LINK_OPS[op] && payLink(z, p, op))) throw new PayError(502, `${L.name} ne répond pas : réessaie dans un instant ou choisis un autre moyen.`);
        // sinon : paiement par lien ou par numéro, vérifié par le gérant
      }
    }
    const on = payOps(z)[op], url = on && LINK_OPS[op] && !(captive && op === 'wave') ? payLink(z, p, op) : null;
    // sans lien : transfert au numéro du gérant (Wave toujours ; Orange / MTN / Moov quand CinetPay n'est pas en production)
    const num = on && !url && (op === 'wave' || cinetpay.isSandbox()) ? payNums(z)[op] || null : null;
    if (!url && !num) throw new PayError(403, `Le paiement ${L.name} n'est pas disponible pour ce forfait : choisis un autre moyen ou écris au gérant.`);
    const ref = L.pre + crypto.randomBytes(12).toString('hex').toUpperCase();
    await db.query(`insert into payments(zone_id,pricing_id,pricing_label,amount,phone,ref,account_id,mac,manual,method)
       values($1,$2,$3,$4,$5,$6,$7,$8,true,$9)`, [z.id, p.id, account ? 'Recharge ' + p.label : p.label, p.price, tel, ref, account?.id || null, payMac(req.body.mac), L.method]);
    await payOwner(req, ref); await payThread(req, ref, z.id);
    notify(`🔔 Un client attend son ticket — ${z.name}\n${account ? 'Recharge ' : ''}${p.label} · ${p.price} F · ${L.name} · +${tel}\nVérifie le paiement puis valide dans WiFi Pro → Moyens de paiement.`, z.id).catch(() => {});
    res.json({ ref, url, num, amount: p.price, op, name: L.name });
  } catch (e) { res.status(e.status || 400).json({ error: e.status ? e.message : 'Paiement indisponible, réessayez' }); }
});
// Annuler un achat en attente (le client n'a pas payé). Impossible après l'envoi d'une capture : le gérant tranche.
// Wave automatique : on demande d'abord à Wave, un paiement déjà fait n'est jamais annulé.
// « Réclamer mon code » : 90 s après la demande, le client relance la recherche de son paiement ; s'il n'est toujours pas
// reconnu, le gérant est prévenu (une fois toutes les 2 min au plus).
app.post('/api/pay/:ref/claim', limiter(10 * 60_000, 10, 300), async (req, res) => {
  try {
    const ref = String(req.params.ref || '');
    if (!/^[A-Z]{2}[0-9A-F]{24}$/.test(ref)) throw new Error('Paiement inconnu');
    const { rows: [p] } = await db.query('select id, zone_id, status, manual, method, amount, pricing_label, phone, pay_phone, created_at, claimed_at, extract(epoch from now() - created_at)::int as age from payments where ref=$1', [ref]);
    if (!p) throw new Error('Paiement inconnu');
    if (p.status === 'success' || p.status === 'paid_no_stock') return res.json({ ok: true, paid: true });
    if (p.status !== 'pending') throw new Error('Ce paiement est terminé : recommence un achat.');
    if (p.age < 85) throw new Error('Patiente encore un peu : ton paiement est en cours de vérification.');
    if (p.manual && p.method === 'WAVE') await wbCheck().catch(() => {});   // relance tout de suite la lecture de Wave Business
    const { rows: [n] } = await db.query('select status from payments where id=$1', [p.id]);
    if (n.status === 'success' || n.status === 'paid_no_stock') return res.json({ ok: true, paid: true });
    const { rows: [c] } = await db.query("update payments set claimed_at=now() where id=$1 and (claimed_at is null or claimed_at < now() - interval '2 minutes') returning id", [p.id]);
    if (c) {
      const tel = String(p.pay_phone || p.phone || '').replace(/\D/g, '');
      notify(`🙋 Un client réclame son code — ${p.pricing_label} · ${p.amount} F (${METHOD_NAME[p.method] || p.method || 'paiement'})\nNuméro : ${tel ? '+' + tel : 'non indiqué'} · demandé à ${new Date(p.created_at).toLocaleTimeString('fr-FR', { timeZone: 'Africa/Abidjan', hour: '2-digit', minute: '2-digit' })}\nVérifie son paiement dans Paiements par lien.`, p.zone_id).catch(() => {});
    }
    res.json({ ok: true, paid: false, claimed: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/pay/:ref/cancel', limiter(10 * 60_000, 20, 400), async (req, res) => {
  try {
    const ref = String(req.params.ref || '');
    if (!/^[A-Z]{2}[0-9A-F]{24}$/.test(ref)) throw new Error('Paiement inconnu');
    const { rows: [p] } = await db.query('select id, status, provider_id, proof_at, manual from payments where ref=$1', [ref]);
    if (!p) throw new Error('Paiement inconnu');
    if (p.status === 'pending' && !p.manual) await finalize(p.id).catch(() => {});
    const { rows: [x] } = await db.query(`update payments set status='cancelled', completed_at=now(), review_note=coalesce(review_note, 'Annulé par le client')
       where id=$1 and status='pending' and proof_at is null returning id`, [p.id]);
    if (x) return res.json({ ok: true });
    const { rows: [n] } = await db.query('select status, proof_at from payments where id=$1', [p.id]);
    if (n.status === 'success' || n.status === 'paid_no_stock') return res.json({ ok: false, paid: true });
    if (n.status === 'pending') throw new Error('Ta capture est déjà envoyée : le gérant vérifie ce paiement, patiente.');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
const proofLimit = rateLimit({ windowMs: 10 * 60_000, max: 20, keyGenerator: (req) => 'pf:' + String(req.params.ref || '') });
// le client a payé depuis un autre numéro Wave que celui saisi : il l'indique, la vérification automatique le prend en compte
app.post('/api/pay/wave/:ref/payer', proofLimit, async (req, res) => {
  let m = String(req.body?.phone || '').replace(/\D/g, '');
  if (m.length === 13 && m.startsWith('225')) m = m.slice(3);
  if (!/^0\d{9}$/.test(m)) return res.status(400).json({ error: 'Numéro invalide : 10 chiffres, ex. 07 01 02 03 04' });
  const { rowCount } = await db.query("update payments set pay_phone=$2 where ref=$1 and manual and status='pending'", [req.params.ref, m]);
  if (!rowCount) return res.status(404).json({ error: 'Paiement introuvable ou déjà vérifié.' });
  res.json({ ok: true });
});
app.post('/api/pay/wave/:ref/proof', proofLimit, async (req, res) => {
  try {
    const img = String(req.body?.image || '');
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 850_000) throw new Error('Capture invalide : choisis une image (capture d\'écran du paiement).');
    // empreinte du contenu de l'image : la même capture renvoyée pour un autre achat est reconnue
    const ph = crypto.createHash('sha256').update(Buffer.from(img.slice(img.indexOf(',') + 1), 'base64')).digest('hex');
    const { rows: [mine] } = await db.query("select id, zone_id from payments where ref=$1 and manual and status='pending'", [req.params.ref]);
    if (mine) {
      const { rows: [used] } = await db.query(`select status, coalesce(proof_at, created_at) as at from payments where zone_id=$1 and proof_hash=$2 and id<>$3 and status in ('success','paid_no_stock') limit 1`, [mine.zone_id, ph, mine.id]);
      if (used) throw new Error(`Cette capture a déjà servi pour un achat validé (${new Date(used.at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Abidjan' })}). Envoie la capture de TON nouveau paiement.`);
    }
    const { rows: [p] } = await db.query(`update payments set proof=$2, proof_at=now(), proof_hash=$3 where ref=$1 and manual and status='pending' returning id, zone_id, pricing_label, amount, phone, method, thread_id`, [req.params.ref, img, ph]);
    if (!p) throw new Error('Paiement introuvable ou déjà vérifié.');
    try {
      let t = p.thread_id ? (await db.query('select * from support_threads where id=$1', [p.thread_id])).rows[0] : null;
      if (!t) { const s2 = await supThread(req.body?.sup); if (s2 && s2.zone_id === p.zone_id) { t = s2; await db.query('update payments set thread_id=$2 where id=$1', [p.id, t.id]); } }
      if (t) {
        const { rows: [dup] } = await db.query("select 1 from support_msgs where thread_id=$1 and kind='proof' and meta->>'pay'=$2", [t.id, p.id]);
        if (!dup) {
          await supAttach(t.id, false, null, supFile({ data: img, name: 'capture-paiement' }),
            `🧾 Capture du paiement : ${p.pricing_label} · ${p.amount} F (${MAN_NAME[p.method] || 'Wave'})`, { pay: p.id, label: p.pricing_label, amount: p.amount, method: p.method });
          await supFromClient(t, `capture de paiement ${p.pricing_label} · ${p.amount} F`);
        }
      }
    } catch (e) { console.error('proof thread', e.message); }
    const { rows: [z] } = await db.query('select name from zones where id=$1', [p.zone_id]);
    notify(`💰 Paiement ${MAN_NAME[p.method] || 'Wave'} à vérifier — ${z?.name || ''}\n${p.pricing_label} · ${p.amount} F · +${p.phone}\nOuvre le tableau de bord → Paiements par lien pour voir la capture et valider.`, p.zone_id).catch(() => {});
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Retrouver ses tickets (numéro de téléphone + montant payé, pour limiter les abus)
const recoverZoneLimit = rateLimit({ windowMs: 60 * 60_000, max: 400, keyGenerator: (req) => 'z:' + String(req.body?.zoneId || '') });
app.post('/api/recover', limiter(60_000, 5, 150), recoverZoneLimit, async (req, res) => {
  const { zoneId, phone, amount } = req.body || {}, mac = payMac(req.body?.mac), mine = UUID.test(String(req.body?.pay || '')) ? req.body.pay : null;
  try {
    const { rows: [z] } = await db.query('select dial_code from zones where id=$1', [zoneId]);
    const tel = z && normalizePhone(phone, z.dial_code);
    if (!tel) return res.status(400).json({ error: 'Numéro invalide' });
    const { rows } = await db.query(`
      select t.code, p.pricing_label as label, p.completed_at as date, t.first_used_at, p.mac, p.id
        from payments p join tickets t on t.id=p.ticket_id
       where p.zone_id=$1 and p.phone=$2 and p.amount=$3 and p.status='success'
         and p.completed_at > now() - interval '35 days'
       order by p.completed_at desc limit 5`, [zoneId, tel, Number(amount)]);
    // Code entier : s'il n'a jamais servi, ou pour l'appareil / le navigateur qui a payé.
    // Sinon masqué : connaître le numéro de quelqu'un ne suffit plus pour utiliser son temps.
    res.json({ tickets: rows.map((r) => {
      const ok = !r.first_used_at || (mac && r.mac === mac) || (mine && r.id === mine);
      return { code: ok ? r.code : r.code.slice(0, 2) + '••••' + r.code.slice(-2), masked: !ok, label: r.label, date: r.date };
    }) });
  } catch { res.status(400).json({ error: 'Requête invalide' }); }
});

// ============================================================ API ROUTEUR MIKROTIK
async function checkRouter(req, res) {
  const { zone, token } = req.query;
  const { rows: [z] } = await db.query('select * from zones where id=$1', [zone]).catch(() => ({ rows: [] }));
  if (!z || !safeEq(token || '', z.router_token)) { res.status(403).send('# acces refuse\n'); return null; }
  // tout appel du routeur (synchro, relevé…) : « le routeur joint le serveur », même si la synchro échoue ensuite
  db.query('update zones set last_call_at=now() where id=$1', [z.id]).catch(() => {});
  return z;
}

// ---------------------------------------------------------------- PUBLICITÉS
const MAX_LIVE_ADS = 5;   // au-delà, le portail devient trop lourd pour le routeur et les téléphones
async function withAds(z) {
  const { rows } = await db.query(`select id, title, image, text, link_kind, link, placement, seconds, weight, auto_close, coalesce(moment,'before') as moment, audience, video_v from ads
     where zone_id=$1 and active and on_portal and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now())
     order by id limit ${MAX_LIVE_ADS}`, [z.id]).catch(() => ({ rows: [] }));
  // promos gratuites en cours (bouton 🎁 du portail) ; le portail se met à jour au début et à la fin de chaque promo
  // Code partagé : affiché seulement quand il existe sur le routeur et qu'il est encore valable
  const { rows: promos } = await db.query(`select o.id, o.title, o.repeat, o.shared, o.code, o.ends_at, p.uptime, p.validity_s, p.data_mb, p.shared_users from promos o join pricings p on p.id=o.pricing_id
     where o.zone_id=$1 and o.active and (o.starts_at is null or o.starts_at <= now()) and (o.ends_at is null or o.ends_at > now())
       and (o.shared or o.max_claims is null or (select count(*) from promo_claims c where c.promo_id=o.id) < o.max_claims)
       and (not o.shared or exists(select 1 from tickets t where t.zone_id=o.zone_id and t.code=o.code and t.promo_id=o.id
                                    and t.status in ('free','sold') and not t.disabled and not t.expired))
     order by o.id limit 3`, [z.id]).catch(() => ({ rows: [] }));
  return { ...z, ads: rows, promos: promos.map((o) => o.shared
    ? { id: o.id, t: o.title, d: 'Internet gratuit, code valable ' + durTxt(o.uptime), c: o.code, e: o.ends_at, n: o.shared_users }
    : { id: o.id, t: o.title, d: promoDesc(o), r: o.repeat }) };
}

// Le routeur récupère ici un script .rsc qui crée les nouveaux tickets.
app.get('/api/router/sync', async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  await expireDue(z.id).catch((e) => console.error('expiration', e.message));
  const client = await db.connect();
  try {
    await client.query('begin');
    // les 4 dernières adresses publiques du routeur (Starlink, 4G de secours) : les clients du Wi-Fi sortent par elles
    const rips = [req.ip, ...(z.router_ips || []).filter((x) => x !== req.ip)].filter(Boolean).slice(0, 4);
    await client.query('update zones set last_sync_at=now(), router_ips=$2 where id=$1', [z.id, JSON.stringify(rips)]);
    // 1. Réapprovisionner le stock de chaque forfait
    const { rows: pricings } = await client.query('select * from pricings where zone_id=$1 and active', [z.id]);
    for (const p of pricings) {
      const { rows: [c] } = await client.query(
        "select count(*)::int n from tickets where pricing_id=$1 and status<>'sold' and channel='online' and not retire", [p.id]);
      const missing = Number(STOCK_TARGET) - c.n;
      for (let i = 0; i < missing; i++) {
        await client.query(
          'insert into tickets(zone_id,pricing_id,code) values($1,$2,$3) on conflict do nothing',
          [z.id, p.id, newCode()]);
      }
    }
    // 2. Envoyer les tickets pas encore confirmés (ou tous les libres si ?full=1 après un reset)
    const statuses = req.query.full === '1' ? ['pending_router', 'pushing', 'free'] : ['pending_router', 'pushing'];
    const batch = crypto.randomUUID();
    const { rows: list } = await client.query(`
      update tickets t set status = case when t.status='free' then 'free' else 'pushing' end, batch_id=$3
        from pricings p
       where t.pricing_id=p.id and t.zone_id=$1 and t.status = any($2)
         and t.id in (select id from tickets where zone_id=$1 and status = any($2) order by id limit 300)
      returning t.code, p.profile, p.uptime, p.id as pid, t.disabled, p.data_mb, (p.promo and p.shared_users > 1) as shared, t.bind_mac, t.limit_s, t.limit_mb`, [z.id, statuses, batch]);
    // Codes suspendus / réactivés depuis le tableau de bord, pas encore appliqués par le routeur
    const { rows: flags } = await client.query(`
      update tickets t set flag_batch=$2 from pricings p
       where p.id=t.pricing_id and t.id in (select id from tickets where zone_id=$1 and flag_pending order by id limit 300)
      returning t.code, t.disabled, t.expired, t.reset_pending, p.profile, p.uptime, p.id as pid, p.data_mb, t.edit_pending, t.old_code, t.limit_s, t.limit_mb,
             (p.promo and p.shared_users > 1) as shared`, [z.id, batch]);
    // Ménage : codes expirés depuis plus de 24 h retirés du routeur (il reste rapide), gardés dans l'historique
    const { rows: purge } = await client.query(`
      update tickets set purge_batch=$2
       where id in (select t.id from tickets t join pricings p on p.id=t.pricing_id
                     where t.zone_id=$1 and t.removed_at is null and not t.flag_pending
                       and ((t.expired and ${T_EXPIRES} < now() - interval '24 hours') or t.retire) order by t.id limit 300)
      returning code`, [z.id, batch]);
    // Coupure par le routeur : délai (commentaire « v= ») et, pour un code déjà commencé, fin programmée à la seconde près
    // dans un point de sauvegarde : si cette étape échoue, elle est sautée et tout le reste de la synchro passe
    let rx = [], rxFailed = false;
    if (z.router_expiry) try {
      await client.query('savepoint rx');
      ({ rows: rx } = await client.query(`
      update tickets t set rx_batch=$2 from pricings p
       where p.id=t.pricing_id and t.id in (
         select t2.id from tickets t2 join pricings p2 on p2.id=t2.pricing_id
          where t2.zone_id=$1 and t2.rx_pending and t2.removed_at is null and not t2.expired and not t2.retire
            and t2.status not in ('pending_router','pushing') and not (p2.promo and p2.shared_users > 1)
            and coalesce(t2.validity_s, p2.validity_s) > 0
          order by t2.id limit 200)
      returning t.code, p.id as pid, coalesce(t.validity_s, p.validity_s) as v,
                case when t.first_used_at is not null then ceil(extract(epoch from ${T_EXPIRES} - now()))::int end as left_s`, [z.id, batch]));
      await client.query('release savepoint rx');
    } catch (e) {
      rx = []; rxFailed = true; await client.query('rollback to savepoint rx').catch(() => {});
      console.error('sync rx', e.message);
      db.query('update zones set sync_error=$2, sync_error_at=now() where id=$1', [z.id, 'coupure par le routeur : ' + e.message]).catch(() => {});
    }
    // Comptes clients créés, rechargés, suspendus ou modifiés : à (re)écrire sur le routeur
    const { rows: accts } = await client.query(`
      update accounts set sync_batch=$2
       where id in (select id from accounts where zone_id=$1 and sync_pending order by id limit 200)
      returning id, login, password, profile, credit_s, disabled, expired, coalesce(locked_until > now(), false) as locked`, [z.id, batch]);
    await client.query('commit');
    if (z.sync_error && !rxFailed) db.query('update zones set sync_error=null, sync_error_at=null where id=$1', [z.id]).catch(() => {});

    // Débit, appareils et reconnexion automatique de chaque forfait, réglés dans le tableau de bord.
    // Appliqués seulement s'ils ont changé (évite d'écrire dans la mémoire du routeur toutes les 2 min).
    const { rows: profs } = await db.query(
      'select profile, uptime, rate_up_k, rate_down_k, burst_down_k, shared_users from pricings where zone_id=$1', [z.id]);
    const pre = [];   // profils AVANT les tickets : un nouveau forfait doit exister sur le routeur
    // Le serveur doit rester joignable AVANT la connexion (walled garden) : promos gratuites, pubs (vidéos, statistiques),
    // achat en ligne, « utiliser mon code ici ». Si la règle manque sur le routeur, on la remet.
    const host = (() => { try { return new URL(PUBLIC_URL).hostname; } catch (e) { return ''; } })();
    if (/^[a-z0-9.-]+$/i.test(host)) {
      // HTTPS seulement (port 443) : l'adresse du serveur est partagée avec d'autres sites hébergés au même endroit ;
      // ouverte sur tous les ports, elle servirait de passage pour naviguer sans ticket. L'ancienne règle sans port est remplacée.
      pre.push(`:do { :foreach r in=[/ip hotspot walled-garden ip find dst-host="${host}" action=accept] do={ :if ([/ip hotspot walled-garden ip get $r dst-port] != "443") do={ /ip hotspot walled-garden ip remove $r } }; ` +
        `:if ([:len [/ip hotspot walled-garden ip find dst-host="${host}" action=accept dst-port="443" disabled=no]]=0) do={ /ip hotspot walled-garden ip add action=accept dst-host="${host}" protocol=tcp dst-port=443 comment="wz : serveur (promos, pubs, achat)"; :log info "sync-tickets : serveur autorise avant connexion (HTTPS)" } } on-error={ :log warning "sync-tickets : walled garden ip non modifie" }`);
      pre.push(`:do { :if ([:len [/ip hotspot walled-garden find dst-host="${host}" action=allow disabled=no]]=0) do={ /ip hotspot walled-garden add action=allow dst-host="${host}" comment="wz : serveur (promos, pubs, achat)" } } on-error={ :log warning "sync-tickets : walled garden non modifie" }`);
    }
    // Connexion d'un client : le routeur prévient le serveur tout de suite -> début exact du délai d'utilisation
    const onLogin = rscStr(`:do { /tool fetch url="${PUBLIC_URL}/api/router/login?zone=${z.id}&token=${z.router_token}&user=$user" mode=https check-certificate=yes output=none } on-error={}`
      + (z.router_expiry ? '; ' + RX_ON_LOGIN : ''));
    for (const p of profs) {
      if (!PROFILE_RE.test(p.profile)) continue;
      // Reconnexion sans retaper le code : le téléphone est reconnu par son adresse MAC pendant toute la validité
      const days = /^(\d+)d$/.exec(p.uptime);
      const cookie = days && Number(days[1]) > 30 ? `${days[1]}d` : '30d';
      const g = (f) => `[/ip hotspot user profile get $p ${f}]`;
      const want = [`add-mac-cookie=yes`, `mac-cookie-timeout=${cookie}`, `on-logout="${ON_LOGOUT_RSC}"`, `on-login="${onLogin}"`],
        diff = [`${g('add-mac-cookie')} != true`, `${g('mac-cookie-timeout')} != [:totime "${cookie}"]`, `${g('on-logout')} != "${ON_LOGOUT_RSC}"`,
                `${g('on-login')} != "${onLogin}"`];
      if (p.rate_up_k > 0 && p.rate_down_k > 0) {
        const rl = rlStr(p.rate_up_k, p.rate_down_k, p.burst_down_k);
        want.push(`rate-limit="${rl}"`); diff.push(`${g('rate-limit')} != "${rl}"`);
      }
      if (p.shared_users > 0) { want.push(`shared-users=${p.shared_users}`); diff.push(`${g('shared-users')} != ${p.shared_users}`); }
      pre.push(`:if ([:len [/ip hotspot user profile find name="${p.profile}"]]=0) do={/ip hotspot user profile add name="${p.profile}" keepalive-timeout=2m status-autorefresh=1m}`);
      pre.push(`:do { :local p [/ip hotspot user profile find name="${p.profile}"]; :if (${diff.map((d) => `(${d})`).join(' || ')}) do={ /ip hotspot user profile set $p ${want.join(' ')} } } on-error={ :log warning "sync-tickets : profil ${p.profile} non modifie" }`);
    }
    // Le portail accepte la connexion automatique par adresse MAC (en plus du code)
    // Liste écrite en clair (jamais reconstruite à partir de l'ancienne valeur) : le code reste toujours accepté.
    // Essai gratuit : fonction native du hotspot (X minutes par appareil, remises à zéro chaque jour), profil à débit réduit
    const trial = trialOf(z), trialRate = Math.max(128, Math.min(100000, Number(z.trial_rate_k) || 1000));
    if (trial) pre.push(`:if ([:len [/ip hotspot user profile find name="wz-essai"]]=0) do={ /ip hotspot user profile add name="wz-essai" keepalive-timeout=2m status-autorefresh=1m shared-users=1 }`,
      `:do { :local p [/ip hotspot user profile find name="wz-essai"]; :if ([/ip hotspot user profile get $p rate-limit] != "${rate(trialRate)}/${rate(trialRate)}") do={ /ip hotspot user profile set $p rate-limit="${rate(trialRate)}/${rate(trialRate)}" } } on-error={}`);
    const loginBy = 'http-pap,cookie,mac-cookie' + (trial ? ',trial' : '');
    pre.push(':do { :foreach h in=[/ip hotspot profile find] do={ :local lb [:tostr [/ip hotspot profile get $h login-by]]; :if (([:typeof [:find $lb "http-chap"]] != "nil") || ([:typeof [:find $lb "http-pap"]] = "nil") || ([:typeof [:find $lb "mac-cookie"]] = "nil")' +
      ` || ([:typeof [:find $lb "trial"]] ${trial ? '=' : '!='} "nil")) do={ /ip hotspot profile set $h login-by=${loginBy} } } } on-error={ :log warning "sync-tickets : connexion automatique non activee" }`);
    if (trial) pre.push(`:do { :foreach h in=[/ip hotspot profile find] do={ :if (([/ip hotspot profile get $h trial-uptime-limit] != [:totime "${trial}m"]) || ([/ip hotspot profile get $h trial-user-profile] != "wz-essai")) do={ ` +
      `/ip hotspot profile set $h trial-uptime-limit=${trial}m trial-uptime-reset=1d trial-user-profile=wz-essai; :log info "sync-tickets : essai gratuit ${trial} min" } } } on-error={ :log warning "sync-tickets : essai gratuit non active" }`);
    if (z.total_up_k > 0 && z.total_down_k > 0)
      // Réécrit seulement si la valeur a changé (le routeur la renvoie en bits/s : 10M -> 10000000)
      pre.push(`:do { :local q [/queue simple find name="TOTAL-VILLAGE"]; :local m [:tostr [/queue simple get $q max-limit]]; ` +
        `:if ($m != "${z.total_up_k * 1000}/${z.total_down_k * 1000}" && $m != "${rate(z.total_up_k)}/${rate(z.total_down_k)}") do={ ` +
        `/queue simple set $q max-limit="${rate(z.total_up_k)}/${rate(z.total_down_k)}" } } on-error={}`);
    const lines = ['# sync ' + new Date().toISOString(), ...pre];
    const bw = await bwScript(z.id);
    if (bw.hash !== z.bw_hash && (bw.cmds.length || z.bw_hash)) {
      lines.push(`:do { ${bw.cmds.join('; ')}; /tool fetch url="${PUBLIC_URL}/api/router/cfg-ack?zone=${z.id}&token=${z.router_token}&k=bw&h=${bw.hash}" mode=https check-certificate=yes output=none; ` +
        `:log info "sync-tickets : debits par client appliques" } on-error={ :log warning "sync-tickets : debits par client non appliques" }`);
    }
    for (const t of list) {
      lines.push(`:if ([:len [/ip hotspot user find name="${t.code}"]]=0) do={/ip hotspot user add server=all ` +
        `name="${t.code}" password="${t.code}" profile="${t.profile}" limit-uptime=${t.shared ? '0s' : tUp(t)}${tMb(t) > 0 && !t.shared ? ` limit-bytes-total=${tMb(t) * 1048576}` : ''} comment="auto:${t.pid}"${MAC_RE.test(t.bind_mac || '') ? ` mac-address=${t.bind_mac}` : ''}${t.disabled ? ' disabled=yes' : ''}}`);
    }
    // Suspendre : bloque le code, coupe la connexion en cours et oublie l'appareil reconnu
    for (const f of flags) {
      // code modifié dans le tableau de bord : renommé (ancien code coupé et oublié), forfait réappliqué
      if (f.old_code && f.old_code !== f.code) lines.push(`:do { :if ([:len [/ip hotspot user find name="${f.old_code}"]]>0) do={ /ip hotspot user set [find name="${f.old_code}"] name="${f.code}" password="${f.code}" }; ` +
        `:foreach a in=[/ip hotspot active find user="${f.old_code}"] do={ /ip hotspot active remove $a }; /ip hotspot cookie remove [find user="${f.old_code}"]; :log info "sync-tickets : code ${f.old_code} renomme ${f.code}" } on-error={}`);
      // forfaits cumulés : nouvelle limite, puis la connexion en cours est relancée (l'appareil se reconnecte tout seul) pour profiter du temps ajouté
      if (f.edit_pending) lines.push(`:do { /ip hotspot user set [find name="${f.code}"] profile="${f.profile}" limit-uptime=${f.shared ? '0s' : tUp(f)} limit-bytes-total=${tMb(f) > 0 && !f.shared ? tMb(f) * 1048576 : 0} comment="auto:${f.pid}"` +
        (f.limit_s > 0 ? `; :foreach a in=[/ip hotspot active find user="${f.code}"] do={ /ip hotspot active remove $a }` : '') + ' } on-error={}');
      // Fin programmée sur le routeur : retirée quand le code change (prolongé, remis à neuf, renommé, expiré) ;
      // si la coupure par le routeur est active, la nouvelle fin est reprogrammée juste après (lignes « rx »)
      if (f.edit_pending || f.reset_pending || f.expired) lines.push(rxDrop(f.code));
      if (f.old_code && f.old_code !== f.code && RX_CODE.test(f.old_code)) lines.push(rxDrop(f.old_code));
      lines.push(f.disabled || f.expired
        ? `:do { /ip hotspot user set [find name="${f.code}"] disabled=yes; :foreach a in=[/ip hotspot active find user="${f.code}"] do={ :local m [/ip hotspot active get $a mac-address]; /ip hotspot active remove $a; ${regRemove('$m')} }; /ip hotspot cookie remove [find user="${f.code}"] } on-error={}`
        : f.reset_pending
          // remis à neuf ; recréé s'il avait été retiré du routeur par le ménage
          ? `:do { :if ([:len [/ip hotspot user find name="${f.code}"]]=0) do={ /ip hotspot user add server=all name="${f.code}" password="${f.code}" profile="${f.profile}" limit-uptime=${f.shared ? '0s' : tUp(f)}${tMb(f) > 0 && !f.shared ? ` limit-bytes-total=${tMb(f) * 1048576}` : ''} comment="auto:${f.pid}" } ` +
            `else={ /ip hotspot user reset-counters [find name="${f.code}"]; /ip hotspot user set [find name="${f.code}"] disabled=no }; :log info "sync-tickets : code ${f.code} remis a neuf" } on-error={}`
          : `:do { /ip hotspot user set [find name="${f.code}"] disabled=no } on-error={}`);
    }
    // Comptes : créer ou mettre à jour (mot de passe, débit, crédit total). Le compteur "uptime" du routeur
    // n'est jamais remis à zéro : crédit restant = crédit total acheté - temps déjà consommé.
    // Délai qui se termine avant la prochaine synchro : le routeur coupe lui-même à la seconde près
    const { rows: soon } = await db.query(`
      select t.code as name, ceil(extract(epoch from ${T_EXPIRES} - now()))::int as secs
        from tickets t join pricings p on p.id=t.pricing_id
       where t.zone_id=$1 and not t.expired and not t.disabled and t.first_used_at is not null
         and ${T_EXPIRES} > now() and ${T_EXPIRES} <= now() + interval '150 seconds'
      union all
      select a.login, ceil(extract(epoch from ${A_EXPIRES} - now()))::int
        from accounts a
       where a.zone_id=$1 and not a.expired and not a.disabled and a.started_at is not null and ${A_VALIDITY} is not null
         and ${A_EXPIRES} > now() and ${A_EXPIRES} <= now() + interval '150 seconds'`, [z.id]);
    for (const s of soon) {
      if (!/^[A-Za-z0-9._-]{3,20}$/.test(s.name)) continue;
      const job = `:delay ${Math.max(1, s.secs)}s; :do { /ip hotspot user set [find name="${s.name}"] disabled=yes; /ip hotspot active remove [find user="${s.name}"] } on-error={}`;
      lines.push(`:execute script="${rscStr(job)}"`);
    }
    // Accès libre qui se termine avant la prochaine synchro : retiré par le routeur à la seconde près
    const { rows: devSoon } = await db.query(`
      select id, mac, ceil(extract(epoch from expires_at - now()))::int as secs from device_access
       where zone_id=$1 and kind='bypass' and expires_at > now() and expires_at <= now() + interval '150 seconds'`, [z.id]);
    for (const d of devSoon) {
      if (!MAC_RE.test(d.mac)) continue;
      const job = `:delay ${Math.max(1, d.secs)}s; :do { /ip hotspot ip-binding remove [find comment="wz-dev ${d.id}"]; /ip hotspot host remove [find mac-address=${d.mac}] } on-error={}`;
      lines.push(`:execute script="${rscStr(job)}"`);
    }
    const defProfile = profs.find((p) => PROFILE_RE.test(p.profile))?.profile;
    const limited = accts.length ? await bwProfiles(z.id) : new Map();
    for (const a of accts) {
      const prof = limited.get(a.login) || a.profile || defProfile;
      if (!LOGIN_RE.test(a.login) || !PASS_RE.test(a.password) || !PROFILE_RE.test(prof || '')) continue;
      const off = a.disabled || a.expired || Number(a.credit_s) <= 0;   // sans crédit : bloqué (limit-uptime=0 voudrait dire illimité)
      // verrouillé (trop de mots de passe faux) : plus de nouvelle connexion, mais le client déjà connecté n'est pas coupé
      const set = `password="${a.password}" profile="${prof}" limit-uptime=${Math.max(1, Number(a.credit_s))}s comment="acct:${a.id}" disabled=${off || a.locked ? 'yes' : 'no'}`;
      lines.push(`:do { :local u [/ip hotspot user find name="${a.login}"]; :if ([:len $u]=0) do={ /ip hotspot user add server=all name="${a.login}" ${set} } else={ /ip hotspot user set $u ${set} }` +
        (off ? `; /ip hotspot active remove [find user="${a.login}"]; /ip hotspot cookie remove [find user="${a.login}"]` : '') +
        ` } on-error={ :log warning "sync-tickets : compte ${a.login} non mis a jour" }`);
    }
    // Secours 4G : appliqué seulement quand le réglage change
    const wsx = wanScript(z);
    if (wsx.hash !== z.wan_hash && (wsx.port || z.wan_hash)) {
      lines.push(`:do { ${wsx.cmds.join('; ')}; /tool fetch url="${PUBLIC_URL}/api/router/cfg-ack?zone=${z.id}&token=${z.router_token}&k=wan&h=${wsx.hash}" mode=https check-certificate=yes output=none; ` +
        `:log info "sync-tickets : secours 4G ${wsx.port ? 'actif sur ' + wsx.port : 'retire'}" } on-error={ :log warning "sync-tickets : secours 4G non applique" }`);
    }
    // Débit par branche (port du routeur principal ou son propre Wi-Fi) : réappliqué seulement quand il change
    const bs = branchScript(z);
    if (bs.hash !== z.branches_hash) {
      lines.push(`:do { ${bs.cmds.join('; ')}; /tool fetch url="${PUBLIC_URL}/api/router/cfg-ack?zone=${z.id}&token=${z.router_token}&k=branches&h=${bs.hash}" mode=https check-certificate=yes output=none; ` +
        `:log info "sync-tickets : debit des branches applique" } on-error={ :log warning "sync-tickets : debit des branches non applique" }`);
    }
    // Adresses fixes des points d'accès / antennes (ceux qui ne permettent pas de régler leur IP eux-mêmes)
    const ls = await leasesScript(z.id);
    if (ls.hash !== z.leases_hash) {
      lines.push(`:do { ${ls.cmds.join('; ')}; /tool fetch url="${PUBLIC_URL}/api/router/cfg-ack?zone=${z.id}&token=${z.router_token}&k=leases&h=${ls.hash}" mode=https check-certificate=yes output=none; ` +
        `:log info "sync-tickets : adresses fixes des equipements appliquees" } on-error={ :log warning "sync-tickets : adresses fixes non appliquees" }`);
    }
    // Accès libres / appareils bloqués : réappliqués quand la liste change (ou quand une autorisation arrive à échéance)
    const ds = await devicesScript(z.id);
    if (ds.hash !== z.devices_hash) {
      lines.push(`:do { ${ds.cmds.join('; ')}; /tool fetch url="${PUBLIC_URL}/api/router/cfg-ack?zone=${z.id}&token=${z.router_token}&k=devices&h=${ds.hash}" mode=https check-certificate=yes output=none; ` +
        `:log info "sync-tickets : acces libres mis a jour" } on-error={ :log warning "sync-tickets : acces libres non mis a jour" }`);
    }
    // Sites autorisés sans forfait / sites interdits : réappliqués quand la liste change
    const ss = await sitesScript(z.id);
    if (ss.hash !== (z.sites_hash || null) && !(ss.cmds.length === 6 && !z.sites_hash)) {
      // Chaque étape est interprétée à part (:parse) : une commande que ce RouterOS refuse ne bloque plus toute la
      // liste (avant, une seule erreur empêchait d'autoriser l'application). L'étape refusée est notée dans le journal.
      const steps = ss.cmds.map((c, i) => `:do { [[:parse "${rscStr(c)}"]] } on-error={ :set e ($e + 1); :log warning "sync-tickets : sites, etape ${i + 1} refusee" }`);
      lines.push(`:do { :local e 0; ${steps.join('; ')}; /tool fetch url="${PUBLIC_URL}/api/router/cfg-ack?zone=${z.id}&token=${z.router_token}&k=sites&h=${ss.hash}" mode=https check-certificate=yes output=none; ` +
        `:log info ("sync-tickets : sites autorises / interdits mis a jour, erreurs : " . $e) } on-error={ :log warning "sync-tickets : sites autorises / interdits non mis a jour" }`);
    }
    // Applications Android : copie sur le routeur quand une nouvelle version sort (une fois, ~7 Mo)
    if (APK_HASH && APK_HASH !== z.apk_hash) {
      lines.push(`:do { ${ROUTER_APKS.map(([src, dst]) => `/tool fetch url="${PUBLIC_URL}/${src}?v=${APK_HASH}" mode=https check-certificate=yes dst-path="hotspot/${dst}" output=file`).join('; ')}; ` +
        `/tool fetch url="${PUBLIC_URL}/api/router/cfg-ack?zone=${z.id}&token=${z.router_token}&k=apk&h=${APK_HASH}" mode=https check-certificate=yes output=none; ` +
        `:log info "sync-tickets : applications copiees sur le routeur" } on-error={ :log warning "sync-tickets : applications non copiees sur le routeur" }`);
    }
    // Portail : nouvelle version (réglages, nom, numéro ou mise à jour de la plateforme) -> le routeur la télécharge
    // dans son dossier hotspot, puis confirme. Si un téléchargement échoue, il réessaiera à la synchro suivante.
    const ph = portalHash(await withAds(z));
    if (ph !== z.portal_hash) {
      const f = (name) => `/tool fetch url="${PUBLIC_URL}/api/router/file?zone=${z.id}&token=${z.router_token}&name=${name}" mode=https check-certificate=yes dst-path="hotspot/${name}" output=file`;
      lines.push(`:do { ${f('login.html')}; ${f('alogin.html')}; ${f('status.html')}; ` +
        `/tool fetch url="${PUBLIC_URL}/api/router/portal-ack?zone=${z.id}&token=${z.router_token}&h=${ph}" mode=https check-certificate=yes output=none; ` +
        `:log info "sync-tickets : portail mis a jour" } on-error={ :log warning "sync-tickets : portail non mis a jour" }`);
    }
    for (const r of rx) {
      if (!RX_CODE.test(r.code) || !(r.v > 0)) continue;
      lines.push(`:do { /ip hotspot user set [find name="${r.code}"] comment="auto:${r.pid} v=${r.v}" } on-error={}`);
      if (r.left_s != null) lines.push(rxDrop(r.code),
        `:do { /system scheduler add name="wzx${r.code}" interval=${Math.max(1, r.left_s)}s comment="wz : fin du code" on-event="${rscStr(rxEvent(r.code))}" } on-error={ :log warning "wz : fin du code ${r.code} non programmee" }`);
    }
    for (const t of purge) {
      if (/^[A-Z0-9]{4,8}$/.test(t.code)) lines.push(`:do { /ip hotspot active remove [find user="${t.code}"]; /ip hotspot user remove [find name="${t.code}"]; /ip hotspot cookie remove [find user="${t.code}"] } on-error={}`, rxDrop(t.code));
    }
    if (list.length || flags.length || accts.length || purge.length || rx.length) {
      const ack = `${PUBLIC_URL}/api/router/ack?zone=${z.id}&token=${z.router_token}&batch=${batch}`;
      lines.push(`/tool fetch url="${ack}" mode=https check-certificate=yes output=none`);
      if (list.length) lines.push(`:log info "sync-tickets : ${list.length} tickets ajoutes"`);
      if (flags.length) lines.push(`:log info "sync-tickets : ${flags.length} code(s) suspendu(s) ou reactive(s)"`);
      if (accts.length) lines.push(`:log info "sync-tickets : ${accts.length} compte(s) client mis a jour"`);
      if (purge.length) lines.push(`:log info "sync-tickets : menage, ${purge.length} code(s) expire(s) retire(s)"`);
    }
    // Promos à code partagé en cours : le code doit exister sur le routeur, actif, sans limite de temps, avec son profil.
    // Recréé ou réparé s'il manque (routeur réinitialisé, code remis à neuf avec une limite…) ; son état part dans le rapport.
    const { rows: liveShared } = await db.query(`select t.code, p.profile, p.id as pid from promos o
        join tickets t on t.zone_id=o.zone_id and t.promo_id=o.id and t.code=o.code join pricings p on p.id=t.pricing_id
       where o.zone_id=$1 and o.shared and o.active and (o.starts_at is null or o.starts_at <= now()) and (o.ends_at is null or o.ends_at > now())
         and not t.retire and not t.disabled and not t.expired and t.status in ('free','sold') limit 5`, [z.id]).catch(() => ({ rows: [] }));
    const shOk = liveShared.filter((t) => /^[A-Z0-9]{4,8}$/.test(t.code) && PROFILE_RE.test(t.profile));
    for (const t of shOk) {
      const g = (k) => `[/ip hotspot user get $u ${k}]`;
      lines.push(`:do { :local u [/ip hotspot user find name="${t.code}"]; :if ([:len $u]=0) do={ /ip hotspot user add server=all name="${t.code}" password="${t.code}" profile="${t.profile}" limit-uptime=0s comment="auto:${t.pid}"; ` +
        `:log warning "sync-tickets : code promo ${t.code} absent, recree" } else={ :local lu ${g('limit-uptime')}; ` +
        `:if (${g('disabled')} || (${g('profile')} != "${t.profile}") || (([:typeof $lu] = "time") && ($lu > 0s))) do={ ` +
        `/ip hotspot user set $u disabled=no profile="${t.profile}" limit-uptime=0s limit-bytes-total=0; :log warning "sync-tickets : code promo ${t.code} repare" } } } ` +
        `on-error={ :log warning "sync-tickets : code promo ${t.code} non verifie" }`);
    }
    const shRep = shOk.map((t) => ` :do { :local u [/ip hotspot user find name="${t.code}"]; :if ([:len $u]=0) do={ :set d ($d . "\\npc=${t.code};absent") } else={` +
      ` :set d ($d . "\\npc=${t.code};" . [:tostr [/ip hotspot user get $u disabled]] . ";" . [:tostr [/ip hotspot user get $u uptime]] . ";" . [:tostr [/ip hotspot user get $u limit-uptime]]` +
      ` . ";" . [/ip hotspot user get $u profile] . ";" . [:len [/ip hotspot active find user="${t.code}"]]) } } on-error={};`).join('');
    // Rapport en direct : état du routeur + clients connectés (une ligne "s=" par client)
    const rep = `${PUBLIC_URL}/api/router/report?zone=${z.id}&token=${z.router_token}`;
    const ag = (f) => `[/ip hotspot active get $a ${f}]`;
    const { rows: eqRows } = await db.query('select ip from equipments where zone_id=$1 order by id limit 40', [z.id]);
    const eqIps = eqRows.map((e) => e.ip).filter((ip) => IPV4.test(ip));
    lines.push(':do { :local sn ""; :do { :set sn [/system routerboard get serial-number] } on-error={};' +
      ' :local d ("v=1\\nserial=" . $sn . "\\nidentity=" . [/system identity get name] . "\\nuptime=" . [/system resource get uptime] . "\\ncpu=" . [/system resource get cpu-load]' +
      ' . "\\nfree=" . [/system resource get free-memory] . "\\ntotal=" . [/system resource get total-memory]' +
      ' . "\\nversion=" . [/system resource get version] . "\\nboard=" . [/system resource get board-name]' +
      ' . "\\nusers=" . [/ip hotspot user print count-only]); :local n 0;' +
      // droits du script de synchro (le redémarrage à distance demande le droit « reboot »)
      ' :do { :set d ($d . "\\npol=" . [:tostr [/system script get [find name="sync-tickets"] policy]]) } on-error={};' +
      // échecs de connexion au portail depuis le dernier rapport (force brute) : f=mac;ip;code essayé
      ' :do { :global wzLastFail; :if ([:typeof $wzLastFail] != "num") do={ :set wzLastFail 0;' +
      // premier passage (après installation ou redémarrage) : on ignore les anciens échecs déjà dans le journal
      ' :foreach i in=[/log find where message~"login failed"] do={ :local n [:tonum ("0x" . [:pick [:tostr $i] 1 [:len [:tostr $i]]])]; :if ($n > $wzLastFail) do={ :set wzLastFail $n } } };' +
      ' :local mx $wzLastFail; :local fc 0;' +
      ' :foreach i in=[/log find where message~"login failed"] do={ :local n [:tonum ("0x" . [:pick [:tostr $i] 1 [:len [:tostr $i]]])];' +
      ' :if ($n > $wzLastFail) do={ :if ($n > $mx) do={ :set mx $n }; :local m [/log get $i message]; :local a [:find $m " ("]; :local b [:find $m "): login failed"];' +
      ' :if (([:typeof $a] = "num") && ([:typeof $b] = "num") && ($fc < 60)) do={ :local ip [:pick $m ($a + 2) $b]; :local u [:pick $m 0 $a]; :if ([:pick $u 0 4] = "->: ") do={ :set u [:pick $u 4 [:len $u]] };' +
      ' :local mac ""; :do { :set mac [/ip hotspot host get [find address=$ip] mac-address] } on-error={}; :set fc ($fc + 1); :set d ($d . "\\nf=" . $mac . ";" . $ip . ";" . [:pick $u 0 20] . ";" . [:pick $m ($b + 15) ($b + 75)]) } } };' +
      ' :set wzLastFail $mx } on-error={};' +
      // liaison internet utilisée (secours 4G) : 1 = Starlink, 2 = 4G, 0 = aucune
      ' :do { :if ([:len [/ip route find comment="wz-wan1"]]>0) do={ :local w "0"; :if ([:len [/ip route find where comment="wz-wan1" active=yes]]>0) do={ :set w "1" } else={' +
      ' :if ([:len [/ip route find where comment="wz-wan2" active=yes]]>0) do={ :set w "2" } }; :set d ($d . "\\nwan=" . $w) } } on-error={};' +
      // heure synchronisée ? date de la dernière sauvegarde automatique ?
      ' :do { :set d ($d . "\\nntp=" . [:tostr [/system ntp client get status]]) } on-error={};' +
      ' :do { :local f [/file find name="wz-auto.backup"]; :if ([:len $f]>0) do={ :local t ""; :do { :set t [:tostr [/file get $f last-modified]] } on-error={ :do { :set t [:tostr [/file get $f creation-time]] } on-error={} }; :set d ($d . "\\nbk=" . $t) } } on-error={};' +
      ' :foreach a in=[/ip hotspot active find] do={ :set n ($n + 1); :if ($n <= 450) do={ :local tl ""; :local hn "";' +
      ` :do { :set hn [/ip dhcp-server lease get [find mac-address=${ag('mac-address')}] host-name] } on-error={};` +
      ` :do { :set tl ${ag('session-time-left')} } on-error={}; :local lb ""; :do { :set lb ${ag('limit-bytes-total')} } on-error={};` +
      ` :set d ($d . "\\ns=" . ${ag('user')} . ";" . ${ag('address')} . ";" . ${ag('mac-address')} . ";" . ${ag('uptime')}` +
      ` . ";" . ${ag('bytes-in')} . ";" . ${ag('bytes-out')} . ";" . $tl . ";" . $lb . ";" . $hn) } };` +
      // temps consommé par chaque compte client (pour le solde affiché dans le tableau de bord)
      ' :foreach u in=[/ip hotspot user find where comment~"^acct:"] do={ :set d ($d . "\\na=" . [/ip hotspot user get $u name] . ";" . [/ip hotspot user get $u uptime]) };' + shRep +
      // appareils connectés au Wi-Fi mais sans code (pour les « autoriser » d'un clic dans le tableau de bord)
      ' :local hc 0; :foreach h in=[/ip hotspot host find where authorized=no bypassed=no] do={ :set hc ($hc + 1); :if ($hc <= 150) do={' +
      ' :local m [/ip hotspot host get $h mac-address]; :local hn ""; :do { :set hn [/ip dhcp-server lease get [find mac-address=$m] host-name] } on-error={};' +
      ' :set d ($d . "\\nh=" . $m . ";" . [/ip hotspot host get $h address] . ";" . $hn) } };' +
      // appareils en accès libre (internet sans code : ip-binding « bypassed »)
      ' :local yc 0; :foreach h in=[/ip hotspot host find where bypassed=yes] do={ :set yc ($yc + 1); :if ($yc <= 100) do={' +
      ' :local m [/ip hotspot host get $h mac-address]; :local hn ""; :do { :set hn [/ip dhcp-server lease get [find mac-address=$m] host-name] } on-error={};' +
      ' :set d ($d . "\\ny=" . $m . ";" . [/ip hotspot host get $h address] . ";" . $hn) } };' +
      // appareils du réseau qui ne sont pas des clients connectés (points d'accès, antennes…) : pour choisir leur MAC
      ' :do { :local lc 0; :foreach l in=[/ip dhcp-server lease find where dynamic=yes] do={ :local m [/ip dhcp-server lease get $l mac-address];' +
      ' :if (($lc < 40) && ([:len [/ip hotspot active find mac-address=$m]] = 0)) do={ :set lc ($lc + 1);' +
      ' :set d ($d . "\\nl=" . $m . ";" . [/ip dhcp-server lease get $l address] . ";" . [/ip dhcp-server lease get $l host-name]) } } } on-error={};' +
      // appareils branchés en câble mais SANS bail DHCP (point d'accès resté en adresse fixe, ex. 192.168.1.1)
      ' :do { :local bc 0; :foreach b in=[/interface bridge host find where local=no] do={ :local m [/interface bridge host get $b mac-address];' +
      ' :local i [/interface bridge host get $b on-interface];' +
      ' :if (($bc < 20) && ([:pick $i 0 5] = "ether") && ([:len [/ip dhcp-server lease find mac-address=$m]] = 0) && ([:len [/ip hotspot active find mac-address=$m]] = 0)) do={' +
      ' :set bc ($bc + 1); :set d ($d . "\\nb=" . $m . ";" . $i) } } } on-error={};' +
      // autre serveur d'adresses (DHCP) sur le réseau des clients : Starlink ou un point d'accès branché à l'envers = internet sans code
      ' :do { :local hi [/ip hotspot get [:pick [/ip hotspot find] 0] interface]; :local ra [/ip dhcp-server alert find where interface=$hi];' +
      ' :if ([:len $ra] > 0) do={ :set d ($d . "\\nrgok=1"); :local ru [:tostr [/ip dhcp-server alert get [:pick $ra 0] unknown-server]];' +
      ' :if ([:len $ru] > 0) do={ :set d ($d . "\\nrg=" . $ru) } } } on-error={};' +
      // conflits d'adresses : réseau du hotspot, plage DHCP, appareils qui parlent avec une adresse que le DHCP ne leur a pas donnée
      ' :do { :local hi [/ip hotspot get [:pick [/ip hotspot find] 0] interface]; :set d ($d . "\\ncfok=1");' +
      ' :do { :set d ($d . "\\nhn=" . [/ip address get [:pick [/ip address find where interface=$hi] 0] address]) } on-error={};' +
      ' :do { :local ds [:pick [/ip dhcp-server find where interface=$hi] 0]; :set d ($d . "\\npr=" . [:tostr [/ip pool get [find name=[/ip dhcp-server get $ds address-pool]] ranges]]) } on-error={};' +
      ' :local al; :do { :set al [/ip arp find where interface=$hi dynamic=yes complete=yes] } on-error={ :set al [/ip arp find where interface=$hi dynamic=yes] };' +
      ' :local xc 0; :foreach a in=$al do={ :do { :local m [/ip arp get $a mac-address]; :local ip [/ip arp get $a address];' +
      ' :if (($xc < 40) && ([:len [:tostr $m]] > 0) && ([:len [/ip dhcp-server lease find where mac-address=$m address=$ip]] = 0)) do={ :set xc ($xc + 1); :local o 0;' +
      ' :if ([:len [/ip dhcp-server lease find where address=$ip mac-address!=$m]] > 0) do={ :set o 1 };' +
      ' :set d ($d . "\\nx=" . $m . ";" . $ip . ";" . $o) } } on-error={} };' +
      ' :foreach l in=[/ip dhcp-server lease find where status="busy"] do={ :local bm ""; :do { :set bm [:tostr [/ip dhcp-server lease get $l mac-address]] } on-error={};' +
      ' :set d ($d . "\\nk=" . [/ip dhcp-server lease get $l address] . ";" . $bm) } } on-error={};' +
      // voisins réseau (points d'accès qui s'annoncent : TP-Link Omada, Ubiquiti, MikroTik…) : mac ; ip ; nom ; plateforme ; modèle ; port
      ' :do { :local nc 0; :foreach x in=[/ip neighbor find] do={ :if ($nc < 20) do={ :set nc ($nc + 1); :local m ""; :local a ""; :local id ""; :local pf ""; :local bd ""; :local it "";' +
      ' :do { :set m [/ip neighbor get $x mac-address] } on-error={}; :do { :set a [/ip neighbor get $x address] } on-error={}; :do { :set id [/ip neighbor get $x identity] } on-error={};' +
      ' :do { :set pf [/ip neighbor get $x platform] } on-error={}; :do { :set bd [/ip neighbor get $x board] } on-error={}; :do { :set it [:tostr [/ip neighbor get $x interface]] } on-error={};' +
      ' :set d ($d . "\\nn=" . $m . ";" . $a . ";" . $id . ";" . $pf . ";" . $bd . ";" . $it) } } } on-error={};' +
      // points d'accès / antennes de la zone : répondent-ils ? (2 pings chacun)
      (eqIps.length ? ` :foreach ip in={${eqIps.map((x) => `"${x}"`).join(';')}} do={ :local r 0; :do { :set r [/ping $ip count=2 interval=300ms] } on-error={}; :set d ($d . "\\ne=" . $ip . ";" . $r) };` : '') +
      ` :set d ($d . "\\nactive=" . $n); /tool fetch url="${rep}" mode=https check-certificate=yes http-method=post` +
      ' http-header-field="Content-Type: text/plain" http-data=$d output=none }' +
      ' on-error={ :log warning "sync-tickets : rapport en direct impossible" }');
    // Commandes à distance demandées dans le tableau de bord (en DERNIER : un redémarrage passe après tout le reste)
    await db.query("update router_commands set status='failed' where zone_id=$1 and status='sent' and sent_at < now() - interval '15 minutes'", [z.id]);
    const { rows: cmdsTodo } = await db.query(
      "update router_commands set status='sent', sent_at=now() where zone_id=$1 and status='pending' returning id, kind, arg, label", [z.id]);
    const cmdLines = [], rebootLines = [];   // déconnexions EN PREMIER (effet immédiat), redémarrage en tout dernier
    const tailLines = [];   // mesures automatiques : après les codes
    for (const c of cmdsTodo.sort((a, b) => (a.kind === 'reboot') - (b.kind === 'reboot') || a.id - b.id)) {
      const ack = `/tool fetch url="${PUBLIC_URL}/api/router/cmd-ack?zone=${z.id}&token=${z.router_token}&id=${c.id}" mode=https check-certificate=yes output=none`;
      if (c.kind === 'kick' && MAC_RE.test(c.arg || ''))
        cmdLines.push(`:do { /ip hotspot active remove [find mac-address=${c.arg}]; /ip hotspot cookie remove [find mac-address=${c.arg}]; :delay 1s; ${unhook(c.arg)}; ${ack}; :log info "sync-tickets : client ${c.arg} deconnecte" } on-error={}`);
      else if (c.kind === 'kick_user' && /^[A-Za-z0-9._-]{3,20}$/.test(c.arg || ''))
        // le client veut utiliser son code / compte sur un AUTRE appareil : on libère l'ancienne session
        cmdLines.push(`:do { :foreach a in=[/ip hotspot active find user="${c.arg}"] do={ :local m [/ip hotspot active get $a mac-address]; /ip hotspot active remove $a; ${regRemove('$m')} }; ` +
          `/ip hotspot cookie remove [find user="${c.arg}"]; ${ack}; :log info "sync-tickets : ${c.arg} libere pour un autre appareil" } on-error={}`);
      else if (c.kind === 'kick_oldest' && /^[A-Za-z0-9._-]{3,20}$/.test(c.arg || ''))
        // code au maximum de ses appareils, repris sur un nouvel appareil : SEUL l'appareil connecté depuis le plus longtemps est libéré
        cmdLines.push(`:do { :local o; :local ou 0s; :local f false; :foreach a in=[/ip hotspot active find user="${c.arg}"] do={ :local up [/ip hotspot active get $a uptime]; :if (($f = false) || ($up > $ou)) do={ :set o $a; :set ou $up; :set f true } }; ` +
          `:if ($f) do={ :local m [/ip hotspot active get $o mac-address]; /ip hotspot active remove $o; /ip hotspot cookie remove [find mac-address=$m]; ${regRemove('$m')}; ` +
          `/tool fetch url=("${PUBLIC_URL}/api/router/cmd-ack?zone=${z.id}&token=${z.router_token}&id=${c.id}&m=" . $m) mode=https check-certificate=yes output=none; :log info ("sync-tickets : ${c.arg} au maximum d'appareils, " . $m . " libere") } else={ ${ack} } } on-error={}`);
      else if (c.kind === 'kick_dev' && MAC_RE.test(c.arg || ''))
        // forfait smartphone utilisé sur un ordinateur ou une télé : seule cette session est fermée (l'appareil reste sur le Wi-Fi et revoit le portail)
        cmdLines.push(`:do { /ip hotspot active remove [find mac-address=${c.arg}]; /ip hotspot cookie remove [find mac-address=${c.arg}]; ${ack}; :log info "sync-tickets : ${c.arg} forfait smartphone sur ordinateur ou tele, deconnecte" } on-error={}`);
      else if (c.kind === 'relog' && /^([0-9A-F]{2}:){5}[0-9A-F]{2}\|[A-Z0-9]{4,20}$/.test(c.arg || '')) {
        // achat payé pendant l'ouverture « pour payer » : l'appareil est reconnecté avec son code, sans rien taper.
        // Un appareil déjà connecté avec un autre code n'est pas touché. Commande lue par [:parse] : si le routeur ne la
        // connaît pas, l'appareil revient simplement au portail, qui lui propose son code.
        const [m, code] = c.arg.split('|');
        cmdLines.push(`:do { :local ok true; :foreach a in=[/ip hotspot active find mac-address=${m}] do={ :if (!([/ip hotspot active get $a user] ~ "^(PAYE|T-)")) do={ :set ok false } }; ` +
          `:if (\$ok && [:len [/ip hotspot user find name="${code}"]] > 0) do={ :local ip ""; :do { :set ip [/ip hotspot active get [:pick [/ip hotspot active find mac-address=${m}] 0] address] } on-error={}; ` +
          `:if ([:len $ip] = 0) do={ :do { :set ip [/ip hotspot host get [:pick [/ip hotspot host find mac-address=${m}] 0] address] } on-error={} }; ` +
          `/ip hotspot cookie remove [find mac-address=${m}]; /ip hotspot active remove [find mac-address=${m}]; :delay 500ms; ` +
          `:if ([:len $ip] > 0) do={ :do { [[:parse ("/ip hotspot active login user=${code} password=${code} mac-address=${m} ip=" . $ip)]]; :log info "sync-tickets : ${m} connecte apres paiement" } on-error={ :log warning "sync-tickets : ${m} a paye, connexion par le portail" } } }; ${ack} } on-error={}`);
      } else if (c.kind === 'kick_all')
        cmdLines.push(`:do { /ip hotspot active remove [find]; /ip hotspot cookie remove [find]; :delay 1s; ` +
          RADIO.map((r) => runIfExists(`/interface ${r} registration-table remove [find]`)).join('; ') + '; ' +
          `${ack}; :log info "sync-tickets : tous les clients deconnectes" } on-error={}`);
      else if (c.kind === 'linediag')
        // Diagnostic de ligne demandé depuis le tableau de bord : le routeur mesure lui-même la qualité de chaque ligne
        (c.label === AUTO_DIAG ? tailLines : cmdLines).push(lineDiagScript(z, c.id, eqIps));
      else if (c.kind === 'backup')
        cmdLines.push(`:do { /system script run wz-sauvegarde; ${ack}; :log info "sync-tickets : sauvegarde demandee depuis le tableau de bord" } on-error={ :log warning "sync-tickets : sauvegarde impossible" }`);
      else if (c.kind === 'reboot')
        rebootLines.push(`:do { ${ack}; :log warning "sync-tickets : redemarrage demande depuis le tableau de bord"; :execute script=":delay 5s; /system reboot" } on-error={ :log warning "sync-tickets : redemarrage refuse (droit reboot manquant ?)" }`);
    }
    // Heure automatique : client NTP + fuseau du pays (le hAP n'a pas de pile : sans NTP, l'heure repart de zéro à chaque coupure)
    const tz = TIMEZONES[z.country] || 'Africa/Abidjan';
    lines.push(':do { :if (([/system ntp client get enabled] != true) || ([:len [/system ntp client get servers]] = 0)) do={ ' +
      '/system ntp client set enabled=yes servers=time.cloudflare.com,pool.ntp.org; :log info "sync-tickets : heure automatique (NTP) activee" } } on-error={ :log warning "sync-tickets : NTP non active" }');
    lines.push(`:do { :if ([/system clock get time-zone-name] != "${tz}") do={ /system clock set time-zone-autodetect=no time-zone-name=${tz} } } on-error={}`);
    // Sauvegarde automatique chaque nuit à 3 h 30 (script + planificateur installés une fois, mis à jour s'ils changent)
    const BK = rscStr(BACKUP_SRC);
    lines.push(`:do { :local s [/system script find name="wz-sauvegarde"]; :if ([:len $s]=0) do={ :do { /system script add name=wz-sauvegarde policy=ftp,reboot,read,write,test,policy,sensitive source="${BK}" } on-error={ /system script add name=wz-sauvegarde policy=ftp,reboot,read,write,test,policy source="${BK}" } } ` +
      `else={ :if ([/system script get $s source] != "${BK}") do={ /system script set $s source="${BK}" } } } on-error={ :log warning "sync-tickets : sauvegarde automatique non installee" }`);
    lines.push(':do { :if ([:len [/system scheduler find name="wz-sauvegarde"]]=0) do={ :do { /system scheduler add name=wz-sauvegarde interval=1d start-time=03:30:00 on-event=wz-sauvegarde policy=ftp,reboot,read,write,test,policy,sensitive } on-error={ /system scheduler add name=wz-sauvegarde interval=1d start-time=03:30:00 on-event=wz-sauvegarde policy=ftp,reboot,read,write,test,policy }; ' +
      ':log info "sync-tickets : sauvegarde automatique chaque nuit a 3h30" } } on-error={}');
    // Première sauvegarde tout de suite si aucune n'existe encore
    lines.push(':do { :if ([:len [/file find name~"^wz-auto"]]=0) do={ /system script run wz-sauvegarde } } on-error={}');
    // Veille rapide : petit script qui demande au serveur toutes les N s s'il y a du nouveau, et lance alors la synchro.
    // Il ne démarre jamais une synchro si une autre tourne déjà, ni deux veilles en même temps.
    const ws = watchOf(z);
    const pollUrl = `${PUBLIC_URL}/api/router/poll?zone=${z.id}&token=${z.router_token}`;
    const wsrc = `:if (([:len [/system script job find where script="sync-tickets"]] = 0) && ([:len [/system script job find where script="wz-watch"]] <= 1) && ([:len [/ip route find where comment="wz-wan2" active=yes]] = 0)) do={ ` +
      `:do { :local r [/tool fetch url="${pollUrl}" mode=https check-certificate=yes output=user as-value]; ` +
      `:if (($r->"data") = "1") do={ /system script run sync-tickets } } on-error={} }`;
    const W = rscStr(wsrc);
    lines.push(`:do { :local s [/system script find name="wz-watch"]; :if ([:len $s]=0) do={ /system script add name=wz-watch policy=ftp,reboot,read,write,test,policy source="${W}" } ` +
      `else={ :if ([/system script get $s source] != "${W}") do={ /system script set $s source="${W}" } } } on-error={ :log warning "sync-tickets : veille rapide non installee" }`);
    lines.push(ws
      ? `:do { :local k [/system scheduler find name="wz-watch"]; :if ([:len $k]=0) do={ /system scheduler add name=wz-watch interval=${ws}s on-event=wz-watch start-time=startup policy=ftp,reboot,read,write,test,policy; :log info "sync-tickets : veille rapide toutes les ${ws} s" } ` +
        `else={ :if ([/system scheduler get $k interval] != [:totime "${ws}s"]) do={ /system scheduler set $k interval=${ws}s } } } on-error={}`
      : ':do { /system scheduler remove [find name="wz-watch"] } on-error={}');
    // Bande passante en direct : tous les appareils du réseau (avec code, accès libre, sans code, équipements)
    const liveUrl = `${PUBLIC_URL}/api/router/live?zone=${z.id}&token=${z.router_token}`;
    const lsrc = ':global wzLiveOn; :global wzLiveTick; :if ([:typeof $wzLiveOn] != "num") do={ :set wzLiveOn 0 }; :if ([:typeof $wzLiveTick] != "num") do={ :set wzLiveTick 0 }; ' +
      ':set wzLiveTick ($wzLiveTick + 1); :local wan2 ([:len [/ip route find where comment="wz-wan2" active=yes]] > 0); ' +
      ':if ((($wzLiveOn > 0) && !$wan2) || ($wzLiveTick >= 6)) do={ :set wzLiveTick 0; :if ($wzLiveOn > 0) do={ :set wzLiveOn ($wzLiveOn - 1) }; ' +
      ':local d "v=1"; :do { :local q [/queue simple find name="TOTAL-VILLAGE"]; :if ([:len $q] > 0) do={ :set d ($d . "\\nt=" . [/queue simple get $q rate] . ";" . [/queue simple get $q bytes]) } } on-error={}; ' +
      ':local n 0; :foreach h in=[/ip hotspot host find] do={ :set n ($n + 1); :if ($n <= 400) do={ :local f "-"; ' +
      ':do { :if ([/ip hotspot host get $h bypassed]) do={ :set f "b" } else={ :if ([/ip hotspot host get $h authorized]) do={ :set f "a" } } } on-error={}; ' +
      ':do { :set d ($d . "\\nx=" . [/ip hotspot host get $h mac-address] . ";" . [/ip hotspot host get $h address] . ";" . [/ip hotspot host get $h bytes-in] . ";" . [/ip hotspot host get $h bytes-out] . ";" . $f) } on-error={} } }; ' +
      `:do { :local r [/tool fetch url="${liveUrl}" mode=https check-certificate=yes http-method=post http-header-field="Content-Type: text/plain" http-data=$d output=user as-value]; ` +
      ':if (($r->"data") = "1") do={ :set wzLiveOn 6 } } on-error={} }';
    const LV = rscStr(lsrc);
    lines.push(`:do { :local s [/system script find name="wz-live"]; :if ([:len $s]=0) do={ /system script add name=wz-live policy=ftp,reboot,read,write,test,policy source="${LV}" } ` +
      `else={ :if ([/system script get $s source] != "${LV}") do={ /system script set $s source="${LV}" } } } on-error={ :log warning "sync-tickets : suivi en direct non installe" }`);
    lines.push(':do { :if ([:len [/system scheduler find name="wz-live"]]=0) do={ /system scheduler add name=wz-live interval=10s on-event=wz-live start-time=startup policy=ftp,reboot,read,write,test,policy; ' +
      ':log info "sync-tickets : suivi de la bande passante en direct installe" } } on-error={}');
    // Fréquence de synchro choisie dans le tableau de bord (le routeur règle lui-même son planificateur)
    const iv = SYNC_INTERVALS.includes(z.sync_interval_s) ? z.sync_interval_s : 30;
    // Détection d'un serveur d'adresses étranger sur le réseau des clients (installée une fois, sans effet sur le trafic)
    lines.push(':do { :local hi [/ip hotspot get [:pick [/ip hotspot find] 0] interface]; :if ([:len [/ip dhcp-server alert find where interface=$hi]] = 0) do={ ' +
      '/ip dhcp-server alert add interface=$hi valid-server=[/interface get [find name=$hi] mac-address] alert-timeout=1h on-alert=":log warning \\"wz : serveur DHCP etranger sur le reseau des clients\\""; ' +
      ':log info "sync-tickets : detection DHCP etranger installee" } } on-error={ :log warning "sync-tickets : detection DHCP etranger non installee" }');
    lines.push(`:do { :local s [/system scheduler find name="sync-tickets"]; :if ([/system scheduler get $s interval] != [:totime "${iv}s"]) do={ ` +
      `/system scheduler set $s interval=${iv}s; :log info "sync-tickets : synchro toutes les ${iv} s" } } on-error={}`);
    // Nom du Wi-Fi choisi dans le tableau de bord : appliqué seulement s'il a changé
    if (z.ssid && SSID_RE.test(z.ssid)) {
      lines.push(runIfExists(`:foreach i in=[/interface wifi find] do={ :if ([/interface wifi get $i configuration.ssid] != "${z.ssid}") do={ /interface wifi set $i configuration.ssid="${z.ssid}"; :log info "sync-tickets : nom du Wi-Fi change" } }`));
      lines.push(runIfExists(`:foreach i in=[/interface wireless find] do={ :if ([/interface wireless get $i ssid] != "${z.ssid}") do={ /interface wireless set $i ssid="${z.ssid}" } }`));
    }
    res.type('text/plain').send([lines[0], ...cmdLines, ...lines.slice(1), ...tailLines, ...rebootLines].join('\n') + '\n');
  } catch (e) {
    await client.query('rollback').catch(() => {});
    console.error('sync', e.message);
    db.query('update zones set sync_error=$2, sync_error_at=now() where id=$1', [z.id, String(e.message).slice(0, 300)]).catch(() => {});
    res.status(500).send('# erreur\n');
  } finally { client.release(); }
});

// Le routeur confirme : les tickets du lot deviennent vendables.
app.get('/api/router/ack', async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  const { rowCount } = await db.query(
    "update tickets set status = case when promo_id is null then 'free' else 'sold' end, sold_at = case when promo_id is null then sold_at else now() end where zone_id=$1 and batch_id=$2 and status='pushing'",
    [z.id, req.query.batch]).catch(() => ({ rowCount: 0 }));
  // Suspensions appliquées (sauf si le gérant a encore changé d'avis entre-temps : flag_batch remis à null)
  await db.query('update tickets set flag_pending=false, reset_pending=false, edit_pending=false, old_code=null where zone_id=$1 and flag_batch=$2 and flag_pending',
    [z.id, req.query.batch]).catch(() => {});
  await db.query('update accounts set sync_pending=false where zone_id=$1 and sync_batch=$2 and sync_pending',
    [z.id, req.query.batch]).catch(() => {});
  await db.query('update tickets set rx_pending=false where zone_id=$1 and rx_batch=$2 and rx_pending',
    [z.id, req.query.batch]).catch(() => {});
  await db.query('update tickets set removed_at=now() where zone_id=$1 and purge_batch=$2 and removed_at is null',
    [z.id, req.query.batch]).catch(() => {});
  res.type('text/plain').send(`# ${rowCount} ok\n`);
});

// Tickets papier : vendus en espèces par un revendeur, on ne le sait qu'à leur 1re connexion.
// Chaque ticket papier utilisé et pas encore compté devient une vente « PAPIER » (date = 1re connexion).
async function countPaperSales(zoneId) {
  // tickets confiés à un vendeur : vente à son nom, solde débité de (prix - sa commission), part du grossiste créditée
  const { rows: held } = await db.query(`select t.id from tickets t where t.channel='paper' and t.first_used_at is not null
      and t.payment_id is null and t.holder_rs is not null and ($1::uuid is null or t.zone_id=$1) limit 500`, [zoneId]);
  for (const { id } of held) await paperSaleByReseller(id).catch((e) => console.error('vente papier vendeur', e.message));
  await db.query(`
    with x as (
      select t.id, t.zone_id, t.pricing_id, p.label, p.price, t.first_used_at
        from tickets t join pricings p on p.id=t.pricing_id
       where t.channel='paper' and t.first_used_at is not null and t.payment_id is null and t.holder_rs is null
         and ($1::uuid is null or t.zone_id=$1)
       for update of t skip locked),
    ins as (
      insert into payments(zone_id,pricing_id,pricing_label,amount,phone,method,status,ticket_id,created_at,completed_at)
      select zone_id, pricing_id, label, price, '', 'PAPIER', 'success', id, first_used_at, first_used_at from x
      returning id, ticket_id)
    update tickets t set status='sold', sold_at=coalesce(t.first_used_at, now()), payment_id=ins.id
      from ins where t.id=ins.ticket_id`, [zoneId]);
}

async function paperSaleByReseller(ticketId) {
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [t] } = await c.query(`select t.id, t.zone_id, t.pricing_id, t.code, t.first_used_at, t.holder_rs, p.label, p.price
        from tickets t join pricings p on p.id=t.pricing_id
       where t.id=$1 and t.payment_id is null and t.first_used_at is not null and t.holder_rs is not null for update of t skip locked`, [ticketId]);
    if (!t) { await c.query('rollback'); return; }
    const { rows: [me] } = await c.query('select id, name, commission_pct, parent_id from resellers where id=$1 for update', [t.holder_rs]);
    if (!me) { await c.query('rollback'); return; }
    const { parent, top } = await upline(c, me);
    const { cost, commission, pShare, tShare } = shares(t.price, me, parent, top);
    const { rows: [pay] } = await c.query(
      `insert into payments(zone_id,pricing_id,pricing_label,amount,phone,method,status,ticket_id,reseller_id,commission,parent_commission,mgr_commission,created_at,completed_at)
       values($1,$2,$3,$4,'','PAPIER','success',$5,$6,$7,$8,$9,$10,$10) returning id`,
      [t.zone_id, t.pricing_id, t.label, t.price, t.id, me.id, commission, pShare, tShare, t.first_used_at]);
    await c.query("update tickets set status='sold', sold_at=coalesce(first_used_at, now()), payment_id=$2 where id=$1", [t.id, pay.id]);
    const { rows: [b] } = await c.query('update resellers set balance=balance-$2 where id=$1 returning balance', [me.id, cost]);
    await c.query(`insert into reseller_moves(reseller_id,kind,amount,balance_after,payment_id,note,created_at) values($1,'vente',$2,$3,$4,$5,$6)`,
      [me.id, -cost, b.balance, pay.id, `Ticket papier ${t.code} · ${t.label}`, t.first_used_at]);
    await creditShare(c, parent?.id, pShare, pay.id, `ticket papier de ${me.name} · ${t.label}`, t.first_used_at);
    await creditShare(c, top?.id, tShare, pay.id, `ticket papier de ${me.name} (équipe de ${parent?.name}) · ${t.label}`, t.first_used_at);
    await c.query('commit');
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; }
  finally { c.release(); }
}

// Fin du délai d'utilisation (t = tickets, p = pricings, a = accounts)
const T_EXPIRES = 't.first_used_at + make_interval(secs => coalesce(t.validity_s, p.validity_s))';
const A_VALIDITY = '(coalesce(a.validity_override_s, a.validity_s) + a.ext_s)';
const A_EXPIRES = `a.started_at + make_interval(secs => ${A_VALIDITY})`;

// Délai dépassé : le code / le compte est marqué expiré et le routeur le bloque à la synchro
// Données consommées par un compte depuis le début de son délai (octets, comptées par heure)
const A_DATA = `(select coalesce(sum(u.dl + u.ul), 0) from usage_hourly u where u.zone_id=a.zone_id and u.login=a.login and u.hour >= date_trunc('hour', a.started_at))`;
async function extendDue(zoneId) {
  const { rows } = await db.query(`
    update accounts a set ext_s = a.ext_s + p.ext_h * 3600, ext_at = now(), ext_mb = (${A_DATA} / 1048576)::int,
           expired = false, sync_pending = sync_pending or a.expired, sync_batch = case when a.expired then null else a.sync_batch end
      from pricings p
     where p.zone_id=a.zone_id and p.profile=a.profile and p.ext_h > 0 and p.ext_min_mb > 0
       and a.ext_at is null and not a.disabled and a.started_at is not null and ${A_VALIDITY} is not null
       and ${A_EXPIRES} <= now() + interval '180 seconds' and ${A_EXPIRES} > now() - interval '1 hour'
       and ${A_DATA} < p.ext_min_mb::bigint * 1048576
       and ($1::uuid is null or a.zone_id=$1)
    returning a.zone_id, a.login, a.name, p.ext_h, p.ext_min_mb, a.ext_mb`, [zoneId]);
  for (const r of rows) console.log(`prolongation : compte ${r.login} +${r.ext_h} h (${r.ext_mb} Mo utilisés < ${r.ext_min_mb} Mo)`);
}
async function expireDue(zoneId) {
  await extendDue(zoneId).catch((e) => console.error('prolongation', e.message));
  await db.query(`
    update tickets t set expired=true, flag_pending=true, flag_batch=null from pricings p
     where p.id=t.pricing_id and not t.expired and t.first_used_at is not null and ${T_EXPIRES} <= now()
       and ($1::uuid is null or t.zone_id=$1)`, [zoneId]);
  await db.query(`
    update accounts a set expired=true, sync_pending=true, sync_batch=null
     where not a.expired and a.started_at is not null and ${A_VALIDITY} is not null and ${A_EXPIRES} <= now()
       and ($1::uuid is null or a.zone_id=$1)`, [zoneId]);
}

// ---------------------------------------------------------------- BRANCHES DU ROUTEUR PRINCIPAL
// Chaque port (ether2..ether5) ou le Wi-Fi du routeur lui-même = une branche du réseau (un point d'accès,
// une chaîne de points d'accès en série, ou une antenne). On peut plafonner le débit de chaque branche :
// connexions marquées selon le port d'entrée, puis files d'attente (queue tree) partagées équitablement (PCQ).
const BRANCHES = ['ether2', 'ether3', 'ether4', 'ether5', 'wifi'];
const IPV4 = /^(10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
// ---------------------------------------------------------------- CONFLITS D'ADRESSES IP (relevé du routeur)
const IP4 = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const ipNum = (ip) => String(ip).split('.').reduce((a, b) => a * 256 + (Number(b) & 255), 0);
const CONF_TXT = {
  dup: 'utilise une adresse que le MikroTik a déjà donnée à un autre appareil : les deux se coupent l\'un l\'autre',
  busy: 'adresse prise par un appareil réglé à la main : le MikroTik ne peut plus la donner',
  out: 'adresse hors du réseau de la zone : routeur resté en mode routeur ou remis à zéro',
  pool: 'adresse fixe dans la plage réservée aux clients : conflit dès qu\'un client reçoit la même',
};
// Analyse : réseau du hotspot (hn=10.10.0.1/22), plage DHCP (pr=10.10.0.50-10.10.3.250), adresses fixes (x=) et baux occupés (k=).
// L'alerte ne part que si le même problème est vu à deux relevés de suite (évite les fausses alertes d'un appareil qui change d'adresse).
function findConflicts(kv, fixed, busy, sessions) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(String(kv.hn || ''));
  const net = m ? { base: ipNum(m[1]) - (ipNum(m[1]) % 2 ** (32 - Number(m[2]))), size: 2 ** (32 - Number(m[2])), gw: m[1] } : null;
  const pools = [...String(kv.pr || '').matchAll(/(\d{1,3}(?:\.\d{1,3}){3})\s*-\s*(\d{1,3}(?:\.\d{1,3}){3})/g)].map((r) => [ipNum(r[1]), ipNum(r[2])]);
  const clients = new Set(sessions.map((x) => String(x.mac || '').toUpperCase()));
  const out = [], seen = new Set();
  const add = (c) => { const k = c.kind + c.ip + c.mac; if (!seen.has(k)) { seen.add(k); out.push(c); } };
  for (const f of fixed) {
    const n = ipNum(f.ip);
    if (f.other) add({ kind: 'dup', ip: f.ip, mac: f.mac });
    else if (clients.has(f.mac)) continue;   // client connecté avec un code : pas un équipement du réseau
    else if (net && (n < net.base || n >= net.base + net.size)) add({ kind: 'out', ip: f.ip, mac: f.mac });
    else if (pools.some(([a, b]) => n >= a && n <= b)) add({ kind: 'pool', ip: f.ip, mac: f.mac });
  }
  for (const b of busy) add({ kind: 'busy', ip: b.ip, mac: b.mac });
  return out;
}
async function ipConflicts(z, kv, fixed, busy, sessions) {
  const now = findConflicts(kv, fixed, busy, sessions);
  const { rows: [st] } = await db.query('select conflicts from router_status where zone_id=$1', [z.id]);
  const prev = new Set((st?.conflicts || []).map((c) => c.kind + c.ip + c.mac));
  await db.query('update router_status set conflicts=$2 where zone_id=$1', [z.id, JSON.stringify(now)]);
  const sure = now.filter((c) => prev.has(c.kind + c.ip + c.mac));
  if (!sure.length) { if (!now.length) await clear(z, 'ip_conflict', 'plus aucun conflit d\'adresse IP sur le réseau.'); return; }
  const { rows: eq } = await db.query('select upper(mac) as mac, name from equipments where zone_id=$1 and mac is not null', [z.id]);
  const nm = new Map(eq.map((e) => [e.mac, e.name]));
  const msg = `${sure.length} conflit(s) d'adresse IP sur le réseau : ` + sure.slice(0, 3).map((c) => `${c.ip} (${nm.get(c.mac) || c.mac || 'appareil inconnu'}) ${CONF_TXT[c.kind]}`).join(' ; ') +
    (sure.length > 3 ? ` ; et ${sure.length - 3} autre(s)` : '') + '. Détail : Tous les appareils.';
  const bad = sure.some((c) => c.kind !== 'pool');
  await raise(z, 'ip_conflict', bad ? 'bad' : 'warn', msg);
  await db.query('update alerts set message=$3, level=$4 where zone_id=$1 and kind=$2 and resolved_at is null', [z.id, 'ip_conflict', msg, bad ? 'bad' : 'warn']);
}   // adresses privées uniquement (réseau local de la zone)
function branchScript(z) {
  const b = z.branches || {}, cmds = [
    '/queue tree remove [find comment~"^wz-branch"]',
    '/ip firewall mangle remove [find comment~"^wz-branch"]',
  ];
  // interface internet (liste WAN) : seulement si un plafond d'envoi est demandé
  if (BRANCHES.some((k) => b[k]?.up_k > 0))
    cmds.push(':local wan [/interface list member get [:pick [/interface list member find list=WAN] 0] interface]');
  for (const k of BRANCHES) {
    const v = b[k] || {};
    if (!(v.down_k > 0) && !(v.up_k > 0)) continue;
    const c = `comment="wz-branch ${k}"`, cm = `wzb-${k}`;
    const mark = (port) => `/ip firewall mangle add chain=prerouting in-interface=HOTSPOT in-bridge-port=${port} connection-mark=no-mark action=mark-connection new-connection-mark=${cm} passthrough=yes ${c}`;
    if (k === 'wifi') cmds.push(...RADIO.map((r) => runIfExists(`:foreach i in=[/interface ${r} find] do={ ${mark(`[/interface ${r} get $i name]`)} }`)));
    else cmds.push(mark(k));
    cmds.push(`/ip firewall mangle add chain=prerouting in-interface=HOTSPOT connection-mark=${cm} action=mark-packet new-packet-mark=${cm}-up passthrough=no ${c}`);
    cmds.push(`/ip firewall mangle add chain=forward out-interface=HOTSPOT connection-mark=${cm} action=mark-packet new-packet-mark=${cm}-down passthrough=no ${c}`);
    if (v.down_k > 0) cmds.push(`/queue tree add name="wz-branch-${k}-down" parent=HOTSPOT packet-mark=${cm}-down queue=pcq-download-default max-limit=${rate(v.down_k)} ${c}`);
    if (v.up_k > 0) cmds.push(`/queue tree add name="wz-branch-${k}-up" parent=$wan packet-mark=${cm}-up queue=pcq-upload-default max-limit=${rate(v.up_k)} ${c}`);
  }
  const hash = crypto.createHash('sha256').update(JSON.stringify(cmds)).digest('hex').slice(0, 16);
  return { cmds, hash };
}
// Appareils autorisés sans code (ip-binding « bypassed ») ou bloqués (« blocked »), reconnus par leur adresse MAC.
// Seules les règles créées par la plateforme (commentaire wz-dev) sont remplacées ; celles du routeur restent.
const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
// ---------------------------------------------------------------- SITES : LISTE BLANCHE / LISTE NOIRE
// Liste blanche : le site passe avec ou sans forfait (walled garden HTTP + HTTPS).
// Liste noire : le site ne passe jamais, même avec un forfait actif. Trois verrous :
//  1) le DNS du routeur répond « n'existe pas » (le nom et tous ses sous-domaines) ;
//  2) les adresses du site (résolues par le routeur) sont refusées ;
//  3) les connexions HTTPS dont le nom (SNI) est celui du site sont coupées (sites derrière un CDN).
// Pour que les téléphones n'échappent pas au DNS du routeur : DNS (port 53) redirigé vers le routeur, DNS chiffré (853) refusé.
const SITE_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
const IP4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/([12]?\d|3[0-2]))?$/;
function normSite(v) {
  let h = String(v || '').trim().toLowerCase();
  h = h.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^\*?\./, '').replace(/^www\./, '').replace(/\.$/, '');
  return h;
}
const PAY_ALWAYS = ['cinetpay.com', 'cinetpay.co', 'cinetpay.net'];
const PAY_ALWAYS_IP = ['cinetpay.com', 'checkout.cinetpay.com', 'api-checkout.cinetpay.com', 'api.cinetpay.co', 'api.cinetpay.net'];
// Adresses de paiement : toujours ouvertes avant connexion (le gérant ne peut pas les retirer) et en VOIE RAPIDE :
// leur trafic sort du partage du débit du village (TOTAL-VILLAGE) et passe dans une file prioritaire à part,
// pour que la page de paiement s'ouvre vite même quand le réseau est chargé.
const PAY_APPS = /^(wave|orange money|mtn( momo)?|moov( money)?|moneroo|cinetpay)$/i;
// Moneroo : checkout., js. (module de paiement), api. (données du paiement) ; axazara.com : logos des opérateurs
const payHostsBuiltIn = () => [...PAY_ALWAYS, ...(moneroo.configured() ? ['moneroo.io', 'axazara.com'] : []), ...(moneroo.configured() || wave.configured() ? ['wave.com'] : [])];
const isPayRule = (r) => r.kind === 'allow' && (r.note === 'Application de paiement' || PAY_APPS.test(String(r.app || '').trim()));
async function sitesScript(zoneId) {
  const { rows } = await db.query('select id, host, kind, note, app from site_rules where zone_id=$1 order by kind, host', [zoneId]);
  const cmds = [
    // retraits une ligne à la fois : une ligne déjà disparue (synchro précédente encore en cours) ne bloque pas les autres
    ...['/ip hotspot walled-garden', '/ip hotspot walled-garden ip', '/ip dns static', '/ip firewall address-list', '/ip firewall filter', '/ip firewall nat', '/ip firewall mangle']
      .map((m) => `:foreach i in=[${m} find where comment="wz-site"] do={ :do { ${m} remove $i } on-error={} }`),
    // adresses apprises par le DNS pour les applications autorisées : effacées à chaque changement, sinon une
    // application retirée resterait ouverte jusqu'à 24 h (elles sont réapprises aussitôt pour celles qui restent)
    ':do { /ip firewall address-list remove [find list=wz-site-allow] } on-error={}',
    // Anciennes lignes fixes de la configuration de départ (Wave, CinetPay, WhatsApp) : invisibles dans le tableau de bord,
    // elles ouvraient l'application Wave à tous. Désormais tout passe par la plateforme (ci-dessous + liste blanche).
    // (une par une : une ligne dynamique, non supprimable, ne doit pas empêcher de retirer les autres)
    ':foreach i in=[/ip hotspot walled-garden find where comment~"^(Wave|CinetPay|WhatsApp)"] do={ :do { /ip hotspot walled-garden remove $i } on-error={} }',
    ':foreach i in=[/ip hotspot walled-garden ip find where comment~"^(HTTPS CinetPay|HTTPS Wave|WhatsApp)"] do={ :do { /ip hotspot walled-garden ip remove $i } on-error={} }',
    '/ip hotspot walled-garden remove [find comment="wz-pay"]',
    '/ip hotspot walled-garden ip remove [find comment="wz-pay"]',
  ];
  // Paiement des forfaits (CinetPay) : toujours autorisé avant connexion, sinon personne ne peut acheter sans forfait
  for (const h of PAY_ALWAYS) {
    cmds.push(`/ip hotspot walled-garden add action=allow dst-host="*.${h}" comment="wz-pay"`, `/ip hotspot walled-garden add action=allow dst-host="${h}" comment="wz-pay"`);
  }
  for (const h of PAY_ALWAYS_IP) cmds.push(`/ip hotspot walled-garden ip add action=accept dst-host="${h}" comment="wz-pay"`);
  const block = rows.filter((r) => r.kind === 'block');
  // adresses de paiement (intégrées + applications de paiement de la liste blanche) : liste wz-pay-fast ; les autres : wz-site-allow
  const pay = new Set([...payHostsBuiltIn(), ...rows.filter(isPayRule).map((r) => r.host).filter((h) => SITE_RE.test(h))]);
  const allow = [...rows.filter((r) => r.kind === 'allow' && !pay.has(r.host)), ...[...pay].sort().map((host) => ({ host }))];
  // règles EN TÊTE du pare-feu (avant « connexions établies acceptées »), après les règles dynamiques du hotspot
  const top = (r) => `:do { :local f [/ip firewall filter find dynamic=no]; :if ([:len $f]>0) do={ /ip firewall filter add ${r} place-before=[:pick $f 0] } else={ /ip firewall filter add ${r} } }`;
  const names = allow.filter((r) => SITE_RE.test(r.host));
  if (names.length || block.length) {
    // les téléphones passent par le DNS du routeur (le DNS chiffré 853 est refusé : ils reviennent au DNS normal)
    cmds.push(top('chain=forward protocol=tcp dst-port=853 action=reject reject-with=tcp-reset comment="wz-site"'),
      '/ip firewall nat add chain=dstnat in-interface=HOTSPOT protocol=udp dst-port=53 action=redirect to-ports=53 comment="wz-site"',
      '/ip firewall nat add chain=dstnat in-interface=HOTSPOT protocol=tcp dst-port=53 action=redirect to-ports=53 comment="wz-site"');
  }
  for (const { host: h } of allow) {
    if (IP4_RE.test(h)) { cmds.push(`/ip hotspot walled-garden ip add action=accept dst-address=${h} comment="wz-site"`); continue; }
    if (!SITE_RE.test(h)) continue;
    cmds.push(`/ip hotspot walled-garden add action=allow dst-host="${h}" comment="wz-site"`,
      `/ip hotspot walled-garden add action=allow dst-host="*.${h}" comment="wz-site"`,
      `/ip hotspot walled-garden ip add action=accept dst-host="${h}" comment="wz-site"`,
      // HTTPS : le walled garden ne connaît que des noms exacts. Les applications (Wave, Orange Money…) appellent
      // beaucoup de sous-domaines (api., cdn.…) : le DNS du routeur ajoute chaque adresse demandée pour ce domaine
      // ET ses sous-domaines à la liste wz-site-allow, autorisée avant connexion.
      `:do { /ip dns static add name="${h}" match-subdomain=yes type=FWD forward-to=1.1.1.1 address-list=${pay.has(h) ? 'wz-pay-fast' : 'wz-site-allow'} comment="wz-site" } on-error={ :log warning "sync-tickets : sous-domaines de ${h} non suivis (RouterOS trop ancien ?)" }`);
  }
  // voie rapide du paiement : ouverte avant connexion, marquée, puis file prioritaire placée AVANT le partage du village
  // (une file simple prend le paquet : TOTAL-VILLAGE ne le ralentit plus). Les clients connectés gardent leur propre file.
  const topM = (r) => `:do { :local f [/ip firewall mangle find dynamic=no]; :if ([:len $f]>0) do={ /ip firewall mangle add ${r} place-before=[:pick $f 0] } else={ /ip firewall mangle add ${r} } }`;
  cmds.push(
    ':do { /ip firewall address-list remove [find list=wz-pay-fast] } on-error={}',
    ':do { /ip hotspot walled-garden ip add action=accept dst-address-list=wz-pay-fast comment="wz-site" } on-error={ :log warning "sync-tickets : paiement non autorise avant connexion" }',
    topM('chain=prerouting in-interface=HOTSPOT dst-address-list=wz-pay-fast action=mark-packet new-packet-mark=wz-pay passthrough=no comment="wz-site"'),
    topM('chain=forward out-interface=HOTSPOT src-address-list=wz-pay-fast action=mark-packet new-packet-mark=wz-pay passthrough=no comment="wz-site"'),
    ':do { /queue simple remove [find name="wz-paiement"] } on-error={}',
    ':do { :local v [/queue simple find name="TOTAL-VILLAGE"]; :if ([:len $v]>0) do={ /queue simple add name="wz-paiement" target=[/queue simple get $v target] packet-marks=wz-pay priority=1/1 queue=default-small/default-small comment="wz-site : paiement prioritaire" place-before=$v } else={ /queue simple add name="wz-paiement" target=HOTSPOT packet-marks=wz-pay priority=1/1 queue=default-small/default-small comment="wz-site : paiement prioritaire" } } on-error={ :log warning "sync-tickets : file prioritaire du paiement non creee" }');
  if (names.length) cmds.push(':do { /ip hotspot walled-garden ip add action=accept dst-address-list=wz-site-allow comment="wz-site" } on-error={ :log warning "sync-tickets : liste wz-site-allow non autorisee avant connexion" }');
  if (block.length) {
    cmds.push(top('chain=forward dst-address-list=wz-site-block action=reject reject-with=icmp-admin-prohibited comment="wz-site"'));
    for (const { host: h } of block) {
      if (IP4_RE.test(h)) { cmds.push(`/ip firewall address-list add list=wz-site-block address=${h} comment="wz-site"`); continue; }
      if (!SITE_RE.test(h)) continue;
      cmds.push(`/ip dns static add name="${h}" type=NXDOMAIN match-subdomain=yes comment="wz-site"`,
        `:do { /ip firewall address-list add list=wz-site-block address="${h}" comment="wz-site" } on-error={}`,
        top(`chain=forward protocol=tcp dst-port=443 tls-host="${h}" action=reject reject-with=tcp-reset comment="wz-site"`),
        top(`chain=forward protocol=tcp dst-port=443 tls-host="*.${h}" action=reject reject-with=tcp-reset comment="wz-site"`));
    }
  }
  // le cache DNS du routeur oublie les anciennes réponses (blocages et autorisations prennent effet tout de suite)
  if (names.length || block.length) cmds.push(':do { /ip dns cache flush } on-error={}');
  return { cmds, hash: crypto.createHash('sha256').update(JSON.stringify(cmds)).digest('hex').slice(0, 16) };
}

async function devicesScript(zoneId) {
  const { rows } = await db.query(`select id, mac, kind, expires_at, rate_k from device_access
     where zone_id=$1 and (expires_at is null or expires_at > now()) order by id`, [zoneId]);
  const cmds = ['/ip hotspot ip-binding remove [find comment~"^wz-dev"]',
    ':do { /queue tree remove [find comment~"^wz-devrate"] } on-error={}',
    ':do { /ip firewall mangle remove [find comment~"^wz-devrate"] } on-error={}'];
  // Débit maximum d'un appareil en accès libre : ses connexions sont marquées par son adresse MAC (règle en tête, avant
  // celles des branches), puis deux files (réception vers le Wi-Fi, envoi vers internet) le plafonnent.
  const lim = rows.filter((d) => d.kind !== 'block' && d.rate_k > 0 && MAC_RE.test(d.mac));
  if (lim.length) {
    cmds.push(':local wan [/interface list member get [:pick [/interface list member find list=WAN] 0] interface]');
    const top = (r) => `:do { :local f [/ip firewall mangle find dynamic=no]; :if ([:len $f]>0) do={ /ip firewall mangle add ${r} place-before=[:pick $f 0] } else={ /ip firewall mangle add ${r} } }`;
    for (const d of lim) {
      const c = `comment="wz-devrate ${d.id}"`, cm = `wzd${d.id}`;
      cmds.push(top(`chain=prerouting in-interface=HOTSPOT connection-mark=${cm} action=mark-packet new-packet-mark=${cm}-up passthrough=no ${c}`),
        top(`chain=forward out-interface=HOTSPOT connection-mark=${cm} action=mark-packet new-packet-mark=${cm}-down passthrough=no ${c}`),
        top(`chain=prerouting in-interface=HOTSPOT src-mac-address=${d.mac} action=mark-connection new-connection-mark=${cm} passthrough=yes ${c}`),
        `/queue tree add name="wz-devrate-${d.id}-down" parent=HOTSPOT packet-mark=${cm}-down max-limit=${rate(d.rate_k)} ${c}`,
        `:do { /queue tree add name="wz-devrate-${d.id}-up" parent=$wan packet-mark=${cm}-up max-limit=${rate(d.rate_k)} ${c} } on-error={}`);
    }
  }
  for (const d of rows) {
    if (!MAC_RE.test(d.mac)) continue;
    cmds.push(`/ip hotspot ip-binding add mac-address=${d.mac} type=${d.kind === 'block' ? 'blocked' : 'bypassed'} comment="wz-dev ${d.id}"`);
    // effet immédiat : on oublie l'ancien état de l'appareil (connecté avec un code, ou en attente du portail)
    cmds.push(`:do { /ip hotspot active remove [find mac-address=${d.mac}]; /ip hotspot host remove [find mac-address=${d.mac}] } on-error={}`);
  }
  // l'échéance compte dans l'empreinte : une durée prolongée renvoie la liste au routeur, même si une coupure
  // programmée (« :execute ... :delay ») a déjà retiré l'appareil de son côté
  const hash = crypto.createHash('sha256').update(JSON.stringify([cmds, rows.map((d) => [d.id, d.expires_at, d.rate_k])])).digest('hex').slice(0, 16);
  return { cmds, hash };
}

// ---------------------------------------------------------------- SECOURS 4G (Starlink -> box 4G)
// Chaque liaison est vérifiée par un « ping » vers une adresse internet qui ne passe QUE par elle
// (Quad9 pour Starlink, OpenDNS pour la 4G) : si Starlink n'a plus internet (même si le câble est branché),
// sa route tombe et la 4G prend le relais en 20 à 30 s ; retour automatique sur Starlink quand il revient.
// La route d'origine de Starlink reste en dernier recours (distance 5) : jamais de routeur coupé du monde.
const WAN2_PORTS = ['ether2', 'ether3', 'ether4', 'ether5'];
const CHK1 = '9.9.9.9', CHK2 = '208.67.222.222';
const dhcpHook = (ip, tag) => `:if ($bound=1) do={ /ip route remove [find comment="${tag}"]; /ip route add dst-address=${ip}/32 gateway=$"gateway-address" scope=10 comment="${tag}" } else={ /ip route remove [find comment="${tag}"] }`;
function wanScript(z) {
  const p = WAN2_PORTS.includes(z.wan2_port) ? z.wan2_port : null;
  // ports ethernet sortis du bridge pour un ancien secours : on les remet dans le réseau des clients
  const rebridge = (keep) => `:foreach i in=[/interface ethernet find] do={ :local n [/interface ethernet get $i name]; ` +
    `:if (($n != "ether1") && ($n != "${keep}") && ([:len [/interface bridge port find interface=$n]]=0) && ([:len [/interface list member find interface=$n]]=0)) do={ /interface bridge port add bridge=HOTSPOT interface=$n } }`;
  const cmds = [
    '/interface list member remove [find comment="wz-wan"]',
    '/ip route remove [find comment~"^wz-(wan|chk)"]',
    '/ip dhcp-client remove [find comment="wz-4g"]',
  ];
  if (!p) {
    cmds.push('/ip dhcp-client set [find interface=ether1] default-route-distance=1 script=""', rebridge(''));
  } else {
    cmds.push(rebridge(p),
      `/interface bridge port remove [find interface=${p}]`,
      `/interface list member add list=WAN interface=${p} comment="wz-wan"`,
      `/ip dhcp-client set [find interface=ether1] default-route-distance=5 script="${rscStr(dhcpHook(CHK1, 'wz-chk1'))}"`,
      `/ip dhcp-client add interface=${p} use-peer-dns=no add-default-route=yes default-route-distance=6 comment="wz-4g" script="${rscStr(dhcpHook(CHK2, 'wz-chk2'))}"`,
      `:do { :local g [/ip dhcp-client get [find interface=ether1] gateway]; :if ([:len $g]>0) do={ /ip route add dst-address=${CHK1}/32 gateway=$g scope=10 comment="wz-chk1" } } on-error={}`,
      `/ip route add dst-address=0.0.0.0/0 gateway=${CHK1} target-scope=11 check-gateway=ping distance=1 comment="wz-wan1"`,
      `/ip route add dst-address=0.0.0.0/0 gateway=${CHK2} target-scope=11 check-gateway=ping distance=2 comment="wz-wan2"`);
  }
  const hash = crypto.createHash('sha256').update(JSON.stringify(cmds)).digest('hex').slice(0, 16);
  return { cmds, hash, port: p };
}

// Débit limité pour un client : profil « wzl-<id> » copié de son forfait (mêmes réglages) avec un autre débit.
// Sa session est coupée une fois : il se reconnecte tout seul (appareil reconnu) avec le nouveau débit.
// Limite terminée (retirée ou échue) : le client retrouve le profil de son forfait.
async function bwScript(zoneId) {
  const { rows } = await db.query(`
    select l.id, l.login, l.down_k, l.up_k, (l.ended_at is null and (l.expires_at is null or l.expires_at > now())) as on,
           coalesce(p.profile, a.profile, (select profile from pricings where zone_id=$1 order by sort, price limit 1)) as orig
      from bw_limits l
      left join tickets t on t.zone_id=l.zone_id and t.code=l.login left join pricings p on p.id=t.pricing_id
      left join accounts a on a.zone_id=l.zone_id and a.login=l.login
     where l.zone_id=$1 and coalesce(l.ended_at, l.expires_at, now()) > now() - interval '30 days'
     order by l.id`, [zoneId]);
  const cmds = [];
  for (const r of rows) {
    if (!/^[A-Za-z0-9._-]{3,20}$/.test(r.login) || !PROFILE_RE.test(r.orig || '')) continue;
    const pn = 'wzl-' + r.id, rl = `${rate(r.up_k)}/${rate(r.down_k)}`;
    if (r.on) cmds.push(`:do { :if ([:len [/ip hotspot user profile find name="${pn}"]]=0) do={ :do { /ip hotspot user profile add name="${pn}" copy-from="${r.orig}" } ` +
      `on-error={ /ip hotspot user profile add name="${pn}" keepalive-timeout=2m status-autorefresh=1m add-mac-cookie=yes mac-cookie-timeout=30d } }; ` +
      `/ip hotspot user profile set [find name="${pn}"] rate-limit="${rl}"; :local u [/ip hotspot user find name="${r.login}"]; ` +
      `:if (([:len $u]>0) && ([/ip hotspot user get $u profile] != "${pn}")) do={ /ip hotspot user set $u profile="${pn}"; /ip hotspot active remove [find user="${r.login}"] } } on-error={ :log warning "sync-tickets : debit de ${r.login} non limite" }`);
    else cmds.push(`:do { :local u [/ip hotspot user find name="${r.login}" profile="${pn}"]; :if ([:len $u]>0) do={ /ip hotspot user set $u profile="${r.orig}"; /ip hotspot active remove [find user="${r.login}"] } } on-error={}`,
      `:do { /ip hotspot user profile remove [find name="${pn}"] } on-error={}`);
  }
  return { cmds, hash: crypto.createHash('sha256').update(JSON.stringify(cmds)).digest('hex').slice(0, 16) };
}
// profil à donner à un compte client dont le débit est limité
async function bwProfiles(zoneId) {
  const { rows } = await db.query(`select login, max(id) as id from bw_limits where zone_id=$1 and ended_at is null
     and (expires_at is null or expires_at > now()) group by login`, [zoneId]).catch(() => ({ rows: [] }));
  return new Map(rows.map((r) => [r.login, 'wzl-' + r.id]));
}

// Le routeur confirme l'exécution d'une commande à distance
// Veille rapide : réponse minuscule ("1" = lance une synchro maintenant, "0" = rien de nouveau)
app.get('/api/router/poll', async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  const id = String(z.id), now = Date.now();
  const last = z.last_sync_at ? new Date(z.last_sync_at).getTime() : 0;
  let go = Math.max(WAKE.get(id) || 0, WAKE_ALL) > last                       // changement depuis la dernière synchro
    || ((LIVE.get(id) || 0) > now && now - last > 10_000);                     // page « En direct » ouverte
  if (!go) {
    const { rows: [r] } = await db.query(`select
        exists(select 1 from router_commands where zone_id=$1 and status='pending')
        or exists(select 1 from tickets where zone_id=$1 and ((flag_pending and flag_batch is null) or status='pending_router'))
        or exists(select 1 from accounts where zone_id=$1 and sync_pending and sync_batch is null) as p`, [z.id]).catch(() => ({ rows: [{}] }));
    go = !!r.p;
  }
  if (go && now - last < 2000) go = false;   // anti-rafale : une synchro vient de passer
  res.type('text/plain').send(go ? '1' : '0');
});

app.get('/api/router/cmd-ack', async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  await db.query("update router_commands set status='done', done_at=now() where id=$1 and zone_id=$2", [Number(req.query.id) || 0, z.id]).catch(() => {});
  const m = String(req.query.m || '').toUpperCase();
  if (MAC_RE.test(m)) { EVICTED.set(z.id + ':' + m, Date.now()); if (EVICTED.size > 5000) EVICTED.delete(EVICTED.keys().next().value); }
  res.type('text/plain').send('# ok\n');
});

// ---- Points d'accès trouvés tout seuls : ils apparaissent dans « Réseau » sans rien saisir.
// Retenus : les voisins réseau (l'appareil s'annonce : LLDP / MNDP / CDP), les appareils branchés en câble sans DHCP,
// et les bails DHCP d'un fabricant de points d'accès (ou au nom d'un point d'accès). Jamais un téléphone (adresse MAC
// aléatoire ou nom de téléphone), jamais un appareil que le gérant a retiré.
const AP_OUI = new Set(['7C:B5:9B', '50:C7:BF', '60:E3:27', '98:DA:C4', 'A4:2B:B0', 'C0:4A:00', 'EC:08:6B', 'F4:F2:6D', '14:CC:20', '18:A6:F7',
  '30:B5:C2', '54:AF:97', '74:DA:88', '84:16:F9', 'AC:84:C6', 'B0:4E:26', 'C4:6E:1F', 'D8:07:B6', 'E8:48:B8', '5C:A6:E6',   // TP-Link
  '24:A4:3C', '44:D9:E7', '68:72:51', '78:8A:20', '80:2A:A8', 'B4:FB:E4', 'DC:9F:DB', 'F0:9F:C2', 'FC:EC:DA', '74:83:C2', 'E0:63:DA', '18:E8:29', '70:A7:41', // Ubiquiti
  '4C:5E:0C', '6C:3B:6B', 'D4:CA:6D', 'E4:8D:8C', '48:8F:5A', '74:4D:28', 'CC:2D:E0', 'B8:69:F4', '2C:C8:1B', 'DC:2C:6E', '18:FD:74', '64:D1:54', '08:55:31', '48:A9:8A', 'C4:AD:34', 'D4:01:C3', 'F4:1E:57', '78:9A:18', // MikroTik
  '00:31:92', '1C:3B:F3', '28:87:BA', '3C:84:6A', '40:ED:00', '5C:62:8B', '9C:A2:F4', 'B0:95:75', 'CC:32:E5', 'E4:C3:2A', '10:27:F5', '3C:52:A1', '48:22:54', '78:8C:B5', 'A8:42:A1', // TP-Link
  '04:18:D6', '24:5A:4C', '68:D7:9A', 'AC:8B:A9', 'F4:92:BF', '00:27:22', '00:15:6D', // Ubiquiti
  'C8:3A:35', 'D8:32:14', '50:2B:73', 'CC:2D:21', // Tenda
  '40:A5:EF']); // Comfast
const PHONE_RE = /iphone|ipad|android|galaxy|redmi|xiaomi|tecno|infinix|itel|oppo|vivo|huawei|honor|realme|pixel|nokia|samsung|^s\d\d|^a\d\d|desktop|laptop|^pc|macbook|windows/i;
const AP_NAME_RE = /^(eap|tl-|archer|deco|cpe|wa\d|wl\d|omada|uap|u6|nano|loco|tenda|cudy|mercusys|re\d|ap[-_ ]?\d|access.?point|mikrotik|cap|hap|wap|ubnt|reyee|ruijie)/i;
const randomMac = (m) => /^.[26AE]/i.test(m);
// fixed : appareils qui parlent avec une adresse que le DHCP ne leur a pas donnée (table ARP du routeur). Un point d'accès
// réglé en adresse fixe (DHCP coupé) y apparaît avec sa vraie adresse : il est alors surveillé et mesuré comme les autres.
async function autoEquip(z, nbs, leases, fixed = []) {
  const HOT = /^10\.10\.\d+\.\d+$/;
  const arpIp = new Map(fixed.filter((x) => !x.other && HOT.test(x.ip) && x.ip !== '10.10.0.1').map((x) => [x.mac, x.ip]));
  const { rows: eq } = await db.query('select id, ip, mac, auto from equipments where zone_id=$1', [z.id]);
  // déjà trouvés sans adresse (« adresse fixe … ») : leur adresse est maintenant connue -> surveillés et mesurés
  for (const e of eq) {
    const ip = e.mac && /^adresse fixe/.test(e.ip) ? arpIp.get(e.mac) : null;
    if (ip && !eq.some((x) => x.ip === ip)) {
      const { rowCount } = await db.query('update equipments set ip=$3 where id=$1 and zone_id=$2', [e.id, z.id, ip]).catch(() => ({ rowCount: 0 }));
      if (rowCount) { e.ip = ip; wake(z.id); }
    }
  }
  if (!nbs.length && !leases.length) return;
  const { rows: [zz] } = await db.query('select equip_ignore from zones where id=$1', [z.id]);
  const known = new Set(eq.map((e) => e.mac).filter(Boolean)), ign = new Set(zz?.equip_ignore || []), used = new Set(eq.map((e) => e.ip));
  const ouis = new Set([...AP_OUI, ...eq.filter((e) => e.mac).map((e) => e.mac.slice(0, 8))]);
  const lease = new Map(leases.filter((l) => !l.nodhcp).map((l) => [l.mac, l]));
  const cands = new Map();
  for (const n of nbs) {
    if (/^ether1(,|$)/.test(n.port)) continue;                       // côté Starlink : pas un équipement de la zone
    cands.set(n.mac, { mac: n.mac, ip: lease.get(n.mac)?.ip || arpIp.get(n.mac) || n.ip, name: n.name, model: n.model });
  }
  for (const l of leases) {
    if (cands.has(l.mac) || randomMac(l.mac)) continue;
    const nm = l.nodhcp ? '' : l.name;
    if (PHONE_RE.test(nm)) continue;
    if (l.nodhcp || ouis.has(l.mac.slice(0, 8)) || AP_NAME_RE.test(nm)) cands.set(l.mac, { mac: l.mac, ip: l.nodhcp ? (arpIp.get(l.mac) || '') : l.ip, name: nm, model: '' });
  }
  let added = 0;
  for (const c of cands.values()) {
    if (known.has(c.mac) || ign.has(c.mac) || added >= 5) continue;
    // adresse : celle qu'il a déjà dans le réseau des clients (le routeur la lui réserve) ; sinon il est en adresse fixe ailleurs
    let ip = /^10\.10\.\d+\.\d+$/.test(c.ip) && c.ip !== '10.10.0.1' && !used.has(c.ip) ? c.ip : '';
    const fixed = !ip;
    if (fixed) ip = 'adresse fixe ' + c.mac.slice(-5);
    const vendor = c.mac.slice(0, 8) === '7C:B5:9B' || /tp-?link|eap|archer|deco/i.test(c.model + c.name) ? 'TP-Link' : '';
    const name = (c.name && !/^[0-9A-F:]+$/i.test(c.name) ? c.name : 'Point d\'accès ' + (vendor ? vendor + ' ' : '') + c.mac.slice(-5)).slice(0, 40);
    const { rows: [e] } = await db.query(`insert into equipments(zone_id,name,kind,model,ip,mac,auto) values($1,$2,'ap',$3,$4,$5,true)
       on conflict (zone_id, ip) do nothing returning id`, [z.id, name, (c.model || vendor || null), ip, c.mac]);
    if (!e) continue;
    added++; known.add(c.mac); used.add(ip);
    await raise(z, 'eq_new:' + c.mac, 'warn', `nouveau point d'accès détecté sur le réseau : « ${name} » (${c.mac}${fixed ? ', en adresse fixe : mets-le en DHCP pour le surveiller' : ', ' + ip}). Il apparaît dans Réseau ; retire-le s'il ne fait pas partie de la zone.`, true).catch(() => {});
  }
  if (added) wake(z.id);   // le routeur réserve tout de suite leur adresse
}

// Bail DHCP fixe pour chaque équipement déclaré avec son adresse MAC : il reçoit toujours son adresse IP.
// Seuls les bails créés par la plateforme (commentaire wz-eq) sont remplacés.
async function leasesScript(zoneId) {
  const { rows } = await db.query("select id, mac, ip from equipments where zone_id=$1 and mac is not null order by id", [zoneId]);
  const cmds = ['/ip dhcp-server lease remove [find comment~"^wz-eq"]'];
  const ok = rows.filter((e) => MAC_RE.test(e.mac) && IPV4.test(e.ip));
  if (ok.length) cmds.push(':local srv [/ip dhcp-server get [:pick [/ip dhcp-server find] 0] name]');
  for (const e of ok) {
    cmds.push(`/ip dhcp-server lease remove [find mac-address=${e.mac}]`);   // l'ancien bail automatique de cet appareil
    cmds.push(`/ip dhcp-server lease add mac-address=${e.mac} address=${e.ip} server=$srv comment="wz-eq ${e.id}"`);
  }
  return { cmds, hash: crypto.createHash('sha256').update(JSON.stringify(cmds)).digest('hex').slice(0, 16) };
}

app.get('/api/router/cfg-ack', async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  if (req.query.k === 'leases' && /^[0-9a-f]{16}$/.test(req.query.h || ''))
    await db.query('update zones set leases_hash=$2 where id=$1', [z.id, req.query.h]);
  if (req.query.k === 'branches' && /^[0-9a-f]{16}$/.test(req.query.h || ''))
    await db.query('update zones set branches_hash=$2 where id=$1', [z.id, req.query.h]);
  if (req.query.k === 'wan' && /^[0-9a-f]{16}$/.test(req.query.h || ''))
    await db.query('update zones set wan_hash=$2 where id=$1', [z.id, req.query.h]);
  if (req.query.k === 'devices' && /^[0-9a-f]{16}$/.test(req.query.h || ''))
    await db.query('update zones set devices_hash=$2 where id=$1', [z.id, req.query.h]);
  if (req.query.k === 'sites' && /^[0-9a-f]{16}$/.test(req.query.h || ''))
    await db.query('update zones set sites_hash=$2 where id=$1', [z.id, req.query.h]);
  if (req.query.k === 'apk' && /^[0-9a-f]{16}$/.test(req.query.h || ''))
    await db.query('update zones set apk_hash=$2 where id=$1', [z.id, req.query.h]);
  if (req.query.k === 'bw' && /^[0-9a-f]{16}$/.test(req.query.h || ''))
    await db.query('update zones set bw_hash=$2 where id=$1', [z.id, req.query.h]);
  res.type('text/plain').send('# ok\n');
});

// Pages du hotspot de la zone, téléchargées par le routeur lui-même
app.get('/api/router/file', async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  const f = hotspotFiles(PUBLIC_URL, await withAds(z))[req.query.name];
  if (!f) return res.status(404).send('# fichier inconnu\n');
  res.type('text/html; charset=utf-8').send(f);
});
app.get('/api/router/portal-ack', async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  if (/^[0-9a-f]{16}$/.test(req.query.h || '')) await db.query('update zones set portal_hash=$2, portal_at=now() where id=$1', [z.id, req.query.h]);
  res.type('text/plain').send('# ok\n');
});

// Le routeur signale chaque connexion : le délai d'utilisation démarre à la seconde près
app.get('/api/router/login', async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  const user = String(req.query.user || '');
  if (!/^[A-Za-z0-9._-]{3,20}$/.test(user)) return res.type('text/plain').send('# ignore\n');
  try {
    await db.query('update tickets set first_used_at=coalesce(first_used_at, now()), last_used_at=now() where zone_id=$1 and code=$2', [z.id, user]);
    await db.query('update accounts set started_at=coalesce(started_at, now()), last_seen_at=now() where zone_id=$1 and login=$2 and not expired', [z.id, user]);
    await countPaperSales(z.id);
    res.type('text/plain').send('# ok\n');
  } catch (e) { console.error('login', e.message); res.status(500).send('# erreur\n'); }
});

// ---------------------------------------------------------------- SUIVI EN DIRECT
// Durée RouterOS -> secondes : "1w2d03:04:05", "03:04:05" ou "3h4m5s"
function durS(v) {
  const s = String(v || '');
  let t = 0;
  for (const [re, k] of [[/(\d+)w/, 604800], [/(\d+)d/, 86400]]) { const m = re.exec(s); if (m) t += m[1] * k; }
  const hms = /(\d+):(\d+):(\d+)/.exec(s);
  if (hms) return t + hms[1] * 3600 + hms[2] * 60 + +hms[3];
  for (const [re, k] of [[/(\d+)h/, 3600], [/(\d+)m(?!s)/, 60], [/(\d+)s/, 1]]) { const m = re.exec(s); if (m) t += m[1] * k; }
  return s ? t : null;
}
const int = (v) => (/^\d{1,15}$/.test(String(v || '').trim()) ? Number(v) : null);
const txt = (v, n) => String(v || '').replace(/[^\w .:+\-/()]/g, '').slice(0, n);

// Consommation : le routeur donne les compteurs CUMULÉS de chaque session ; on enregistre la différence
// depuis le rapport précédent (une session repartie de zéro = nouvelle session : tout compte).
async function recordUsage(z, sessions) {
  const ok = sessions.filter((x) => x.user && MAC_RE.test(String(x.mac || '').toUpperCase()) && x.dl != null && x.ul != null);
  if (!ok.length) return;
  const tz = TIMEZONES[z.country] || 'Africa/Abidjan';
  const { rows: last } = await db.query('select login, mac, dl, ul, up_s from usage_last where zone_id=$1 and login = any($2)', [z.id, ok.map((x) => x.user)]);
  const prev = new Map(last.map((r) => [r.login + '|' + r.mac, r]));
  const per = new Map();   // par code : un même code peut être sur 2 appareils
  for (const x of ok) {
    const mac = x.mac.toUpperCase(), p = prev.get(x.user + '|' + mac);
    const same = p && Number(p.dl) <= x.dl && Number(p.ul) <= x.ul && (p.up_s == null || x.up == null || Number(p.up_s) <= x.up);
    const dd = same ? x.dl - Number(p.dl) : x.dl, du = same ? x.ul - Number(p.ul) : x.ul;
    const o = per.get(x.user) || { mac, dl: 0, ul: 0 };
    o.dl += dd; o.ul += du; o.mac = mac; per.set(x.user, o);
  }
  await db.query(`insert into usage_last(zone_id,login,mac,dl,ul,up_s,seen_at)
      select $1, l, m, d, u, s, now() from unnest($2::text[],$3::text[],$4::bigint[],$5::bigint[],$6::int[]) x(l,m,d,u,s)
      on conflict (zone_id, login, mac) do update set dl=excluded.dl, ul=excluded.ul, up_s=excluded.up_s, seen_at=now()`,
    [z.id, ok.map((x) => x.user), ok.map((x) => x.mac.toUpperCase()), ok.map((x) => x.dl), ok.map((x) => x.ul), ok.map((x) => x.up ?? null)]);
  await db.query(`insert into client_seen(zone_id, day, mac, login) select $1, (now() at time zone '${tz}')::date, m, l
      from unnest($2::text[], $3::text[]) x(l, m) on conflict do nothing`, [z.id, ok.map((x) => x.user), ok.map((x) => x.mac.toUpperCase())]).catch(() => {});
  const rows = [...per].filter(([, o]) => o.dl + o.ul > 0);
  if (rows.length) {
    const args = [z.id, rows.map((r) => r[0]), rows.map((r) => r[1].mac), rows.map((r) => r[1].dl), rows.map((r) => r[1].ul)];
    const un = 'from unnest($2::text[],$3::text[],$4::bigint[],$5::bigint[]) x(l,m,d,u)';
    await db.query(`insert into usage_hourly(zone_id,hour,login,mac,dl,ul) select $1, date_trunc('hour', now()), l, m, d, u ${un}
      on conflict (zone_id, hour, login) do update set dl=usage_hourly.dl+excluded.dl, ul=usage_hourly.ul+excluded.ul, mac=excluded.mac`, args);
    await db.query(`insert into usage_daily(zone_id,day,login,mac,dl,ul) select $1, (now() at time zone '${tz}')::date, l, m, d, u ${un}
      on conflict (zone_id, day, login) do update set dl=usage_daily.dl+excluded.dl, ul=usage_daily.ul+excluded.ul, mac=excluded.mac`, args);
  }
  if (Math.random() < 0.02) {   // ménage de temps en temps
    await db.query("delete from usage_hourly where hour < now() - interval '62 days'");
    await db.query("delete from usage_last where seen_at < now() - interval '2 days'");
  }
}

// Le routeur envoie son état toutes les 2 minutes (texte "clé=valeur", une ligne "s=" par client)
// Type et marque d'un appareil, d'après le nom qu'il donne au réseau (DHCP) : « Galaxy-A14 », « iPhone-de-Awa »,
// « DESKTOP-4F2K », « Redmi-Note-12 »… Sans nom : seulement « téléphone (adresse privée) » si l'adresse MAC est aléatoire.
const DEV_BRANDS = [
  [/iphone/i, 'Apple', 'phone', 'iPhone'], [/ipad/i, 'Apple', 'tablet', 'iPad'], [/macbook|imac|\bmac\b/i, 'Apple', 'pc', 'Mac'],
  [/galaxy[-_ ]?tab|\bsm-t\d/i, 'Samsung', 'tablet'], [/galaxy|samsung|\bsm-[a-z]\d/i, 'Samsung', 'phone'],
  [/redmi|xiaomi|\bpoco|\bmi[-_ ]\d/i, 'Xiaomi', 'phone'], [/tecno|camon|\bspark[-_ ]?\d|\bpova|\bpop[-_ ]?\d/i, 'Tecno', 'phone'],
  [/infinix|\bhot[-_ ]?\d|\bzero[-_ ]?\d/i, 'Infinix', 'phone'], [/\bitel\b|^itel/i, 'itel', 'phone'],
  [/huawei|honor|\bnova[-_ ]?\d/i, 'Huawei', 'phone'], [/oppo|\breno\d|realme|oneplus/i, 'Oppo / Realme', 'phone'], [/vivo/i, 'Vivo', 'phone'],
  [/nokia/i, 'Nokia', 'phone'], [/motorola|\bmoto[-_ ]/i, 'Motorola', 'phone'], [/pixel/i, 'Google', 'phone'],
  [/^desktop-|^laptop-|^win(dows)?[-_]|^pc[-_]/i, 'Windows', 'pc'], [/thinkpad|lenovo/i, 'Lenovo', 'pc'], [/^hp[-_]|elitebook|probook/i, 'HP', 'pc'],
  [/dell|latitude|inspiron/i, 'Dell', 'pc'], [/\btv\b|bravia|roku|chromecast|firestick/i, '', 'tv'], [/^android/i, 'Android', 'phone'],
];
function devInfo(hn, mac) {
  const name = txt(hn, 40);
  const priv = /^.[26AE]/i.test(String(mac || ''));
  // une télé passe avant la marque (« Samsung-TV », « LG-webOS-TV » : pas des téléphones)
  const tv = /(^|[^a-z])tv([^a-z]|$)|smart-?tv|tizen|webos|bravia|roku|chromecast|firestick|androidtv/i.test(name);
  for (const [re, brand, type, model] of DEV_BRANDS) if (re.test(name)) return { host: name, dt: tv ? 'tv' : type, db: brand + (model && !name.toLowerCase().startsWith(model.toLowerCase()) ? ' ' + model : '') };
  return name ? { host: name, dt: priv ? 'phone' : '', db: '' } : { dt: priv ? 'phone' : '', db: '', priv };
}
// ---- Forfaits smartphone : interdits sur ordinateur et télévision
// Le portail vérifie avant la connexion (type d'appareil d'après le navigateur). Si un ordinateur ou une télé passe quand
// même, le routeur le signale (nom de l'appareil sur le réseau) : sa session est fermée, le portail lui explique pourquoi.
const DEV_REFUSED = new Map();   // zone:mac -> { at, dt } : appareil refusé récemment (message sur le portail)
const WRONG_DT = { pc: 'un ordinateur', tv: 'une télévision' };
// appareils permis EN PLUS des smartphones (un forfait ordinateur ou TV marche aussi sur smartphone, jamais l'inverse)
const CAT_DT = { smartphone: [], ordinateur: ['pc'], tv: ['tv'], famille: ['pc', 'tv'] };
const catAllows = (cat, dt) => !WRONG_DT[dt] || (CAT_DT[cat] || CAT_DT.smartphone).includes(dt);
const CAT_TXT = { smartphone: 'les smartphones', ordinateur: 'les ordinateurs et smartphones', tv: 'les télévisions et smartphones', famille: 'tous les appareils' };
// appareils déconnectés parce que leur code a été pris sur un autre appareil (message sur leur portail)
const EVICTED = new Map();   // zone:mac -> at
async function planCats(zoneId, users) {
  if (!users.length) return new Map();
  const { rows } = await db.query(`select t.code as u, p.category from tickets t join pricings p on p.id=t.pricing_id where t.zone_id=$1 and t.code = any($2)
     union all select a.login, p.category from accounts a join pricings p on p.zone_id=a.zone_id and p.profile=a.profile and not p.archived
      where a.zone_id=$1 and a.login = any($3)`, [zoneId, users.map((u) => String(u).toUpperCase()), users.map((u) => String(u).toLowerCase())]);
  return new Map(rows.map((r) => [String(r.u).toUpperCase(), r.category]));
}
async function devRule(z, sessions) {
  const out = new Set(), bad = sessions.filter((s) => WRONG_DT[s.dt] && MAC_RE.test(String(s.mac || '').toUpperCase()) && !/^T-/i.test(s.user || ''));
  if (!bad.length) return out;
  const cats = await planCats(z.id, bad.map((s) => s.user));
  for (const s of bad) {
    const cat = cats.get(String(s.user).toUpperCase()); if (!cat || catAllows(cat, s.dt)) continue;
    const mac = s.mac.toUpperCase(); out.add(s);
    DEV_REFUSED.set(z.id + ':' + mac, { at: Date.now(), dt: s.dt, cat });
    const { rows: [dup] } = await db.query("select 1 from router_commands where zone_id=$1 and kind='kick_dev' and arg=$2 and status in ('pending','sent')", [z.id, mac]);
    if (!dup) { await db.query("insert into router_commands(zone_id,kind,arg,label) values($1,'kick_dev',$2,'forfait non permis sur ' || $3)", [z.id, mac, WRONG_DT[s.dt]]); wake(z.id); }
  }
  return out;
}
// Le portail demande avant de connecter un ordinateur ou une télé (ou au chargement, pour un appareil déjà refusé)
app.post('/api/portal/devcheck', limiter(60_000, 30, 3000), express.json({ limit: '4kb' }), async (req, res) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  try {
    const b = req.body || {}, zone = String(b.zone || '');
    if (!UUID.test(zone)) return res.json({ ok: true });
    const mac = String(b.mac || '').toUpperCase(), seen = MAC_RE.test(mac) && DEV_REFUSED.get(zone + ':' + mac);
    const recent = seen && Date.now() - seen.at < 6 * 3600e3 ? seen : null;
    const dt = WRONG_DT[b.dt] ? b.dt : recent ? recent.dt : '';
    const user = String(b.code || b.login || '').trim();
    let cat = null;
    if (dt && user) cat = (await planCats(zone, [user])).get(user.toUpperCase()) || null;
    // sans code : seulement un appareil déjà refusé ; avec un code inconnu : on laisse le routeur répondre (pas de test de codes ici)
    // appareil dont le code a été pris sur un autre (limite d'appareils) : on lui explique, sans le bloquer
    const ev = !user && MAC_RE.test(mac) && EVICTED.get(zone + ':' + mac);
    if (ev && Date.now() - ev < 3600e3) { EVICTED.delete(zone + ':' + mac); return res.json({ ok: false, evicted: true, msg: 'Ton appareil a été déconnecté : ton code a été utilisé sur un autre appareil et il avait atteint son nombre maximum d\'appareils.', offers: [] }); }
    if (!dt || (user ? !cat || catAllows(cat, dt) : !recent)) return res.json({ ok: true });
    const { rows: offers } = await db.query(`select id, label, price, category from pricings where zone_id=$1 and active and not promo and not archived
        and category = any($2) order by sort, price`, [zone, dt === 'tv' ? ['tv', 'famille'] : ['ordinateur', 'famille']]);
    res.json({ ok: false, dt, msg: `${user ? 'Ce forfait' : 'Ton forfait'} est fait pour ${CAT_TXT[cat || recent?.cat] || 'les smartphones'} : il ne marche pas sur ${WRONG_DT[dt]}. ` +
      (offers.length ? `Prends un forfait ${dt === 'tv' ? 'TV' : 'Ordinateur'} pour cet appareil.` : 'Demande au gérant un forfait pour cet appareil.'), offers });
  } catch (e) { console.error('devcheck', e.message); res.json({ ok: true }); }
});
app.options('/api/portal/devcheck', (_, res) => res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST' }).sendStatus(204));
const BW = new Map();        // zone -> { at, total, hosts: Map(mac -> relevé et débit) }
const BW_WATCH = new Map();  // zone -> fin de la période « quelqu'un regarde » (le routeur envoie alors toutes les 10 s)
app.post('/api/router/live', express.text({ type: () => true, limit: '200kb' }), async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  try {
    const now = Date.now(), cur = BW.get(z.id) || { hosts: new Map() }, hosts = new Map(), add = new Map();
    let total = null;
    for (const line of String(req.body || '').split(/\r?\n/)) {
      const i = line.indexOf('='); if (i < 1) continue;
      const k = line.slice(0, i), v = line.slice(i + 1);
      if (k === 't') {   // file TOTAL-VILLAGE : débit "envoi/réception" (bit/s) ; octets
        const [rate] = v.split(';'); const [up, down] = String(rate || '').split('/').map(Number);
        if (Number.isFinite(up) && Number.isFinite(down)) total = { up, down };
      } else if (k === 'x' && hosts.size < 400) {   // appareil : mac ; ip ; octets reçus du client ; octets envoyés au client ; a/b/-
        const [m, ip, bi, bo, f] = v.split(';'); const mac = String(m || '').toUpperCase();
        if (!MAC_RE.test(mac)) continue;
        const h = { ip: IPV4.test(ip || '') ? ip : '', i: Number(bi) || 0, o: Number(bo) || 0, f: f === 'a' || f === 'b' ? f : '-', t: now, up: 0, down: 0 };
        const p = cur.hosts.get(mac);
        if (p) {
          const dt = (now - p.t) / 1000, di = h.i >= p.i ? h.i - p.i : h.i, dO = h.o >= p.o ? h.o - p.o : h.o;
          if (dt >= 3 && dt <= 400) { h.up = Math.round(di * 8 / dt); h.down = Math.round(dO * 8 / dt); }
          if (h.f !== 'a' && dt <= 400 && di + dO > 0) add.set('dev:' + mac, { mac, dl: dO, ul: di });
        }
        hosts.set(mac, h);
      }
    }
    BW.set(z.id, { at: now, total, hosts });
    if (add.size) {
      const tz = TIMEZONES[z.country] || 'Africa/Abidjan', rows = [...add];
      db.query(`insert into client_seen(zone_id, day, mac, login) select $1, (now() at time zone '${tz}')::date, m, l
          from unnest($2::text[], $3::text[]) x(l, m) on conflict do nothing`, [z.id, rows.map((x) => x[0]), rows.map((x) => x[1].mac)]).catch(() => {});
      const args = [z.id, rows.map((r) => r[0]), rows.map((r) => r[1].mac), rows.map((r) => r[1].dl), rows.map((r) => r[1].ul)];
      const un = 'from unnest($2::text[],$3::text[],$4::bigint[],$5::bigint[]) x(l,m,d,u)';
      await db.query(`insert into usage_hourly(zone_id,hour,login,mac,dl,ul) select $1, date_trunc('hour', now()), l, m, d, u ${un}
        on conflict (zone_id, hour, login) do update set dl=usage_hourly.dl+excluded.dl, ul=usage_hourly.ul+excluded.ul, mac=excluded.mac`, args);
      await db.query(`insert into usage_daily(zone_id,day,login,mac,dl,ul) select $1, (now() at time zone '${tz}')::date, l, m, d, u ${un}
        on conflict (zone_id, day, login) do update set dl=usage_daily.dl+excluded.dl, ul=usage_daily.ul+excluded.ul, mac=excluded.mac`, args);
    }
    res.type('text/plain').send((BW_WATCH.get(z.id) || 0) > now ? '1' : '0');
  } catch (e) { console.error('router/live', e.message); res.type('text/plain').send('0'); }
});
app.post('/api/router/report', express.text({ type: () => true, limit: '400kb' }), async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  try {
    const kv = {}, sessions = [], used = [], eqs = [], hosts = [], leases = [], fails = [], nbs = [], promoSeen = [], byp = [], fixed = [], busy = [];
    for (const line of String(req.body || '').split(/\r?\n/)) {
      const i = line.indexOf('='); if (i < 1) continue;
      const k = line.slice(0, i), v = line.slice(i + 1);
      if (k === 'n') {                                   // voisin réseau : mac ; ip ; nom ; plateforme ; modèle ; port
        const [mac, ip, id, pf, bd, it] = v.split(';');
        if (MAC_RE.test(String(mac || '').toUpperCase()) && nbs.length < 20)
          nbs.push({ mac: mac.toUpperCase(), ip: IPV4.test(ip || '') ? ip : '', name: txt(id, 40), model: txt(bd || pf, 40), port: txt(it, 30) });
      } else if (k === 'b') {                                   // appareil branché sans bail DHCP : mac ; port
        const [mac, port] = v.split(';');
        if (MAC_RE.test(String(mac || '').toUpperCase()) && leases.length < 60)
          leases.push({ mac: mac.toUpperCase(), ip: 'adresse fixe (pas de DHCP)', name: 'Appareil sans nom sur ' + txt(port, 12), nodhcp: true });
      } else if (k === 'l') {                            // bail DHCP (hors clients connectés) : mac ; ip ; nom
        const [mac, ip, name] = v.split(';');
        if (MAC_RE.test(String(mac || '').toUpperCase()) && leases.length < 40) leases.push({ mac: mac.toUpperCase(), ip: txt(ip, 40), name: txt(name, 40) });
      } else if (k === 'f') {                            // échec de connexion : mac ; ip ; code essayé
        const [mac, ip, u, why] = v.split(';');
        if (fails.length < 60) fails.push({ mac: String(mac || '').toUpperCase(), ip: txt(ip, 40), user: txt(u, 20), why: txt(String(why || '').replace(/^[:\s]+/, ''), 60) });
      } else if (k === 'pc') {                           // code partagé d'une promo vu par le routeur : code ; désactivé ; temps ; limite ; profil ; connectés
        const [code, dis, up, lim, prof, n] = v.split(';');
        if (promoSeen.length < 5) promoSeen.push({ code: txt(code, 8), absent: dis === 'absent', disabled: dis === 'true', uptime: txt(up, 20), limit: txt(lim, 20), profile: txt(prof, 20), active: int(n) });
      } else if (k === 'h') {                            // appareil sans code : mac ; ip ; nom
        const [mac, ip, name] = v.split(';');
        if (MAC_RE.test(String(mac || '').toUpperCase()) && hosts.length < 150) hosts.push({ mac: mac.toUpperCase(), ip: txt(ip, 40), name: txt(name, 40) });
      } else if (k === 'y') {                            // appareil en accès libre : mac ; ip ; nom
        const [mac, ip, name] = v.split(';');
        if (MAC_RE.test(String(mac || '').toUpperCase()) && byp.length < 100) byp.push({ mac: mac.toUpperCase(), ip: txt(ip, 40), name: txt(name, 40) });
      } else if (k === 'e') {                            // équipement : adresse ; nombre de pings revenus
        const [ip, n] = v.split(';');
        if (IPV4.test(ip || '') && eqs.length < 60) eqs.push([ip, Number(n) > 0]);
      } else if (k === 'a') {                            // compte client : identifiant ; temps consommé
        const [login, up] = v.split(';');
        if (LOGIN_RE.test(login || '') && used.length < 2000) used.push([login, durS(up) || 0]);
      } else if (k === 's') {
        const [user, ip, mac, up, bin, bout, left, lb, hn] = v.split(';');
        if (sessions.length < 450) sessions.push({ user: txt(user, 40), ip: txt(ip, 40), mac: txt(mac, 17), ...devInfo(hn, mac),
          up: durS(up), dl: int(bout), ul: int(bin), left: durS(left),   // bytes-out = ce que le client télécharge
          ...(int(lb) > 0 ? { lb: int(lb) } : {}) });                     // volume permis pour cette session (forfaits en Go)
      } else if (k === 'x') {                            // appareil qui parle sans bail DHCP pour son adresse : mac ; ip ; adresse donnée à un autre (1)
        const [mac, ip, o] = v.split(';');
        if (MAC_RE.test(String(mac || '').toUpperCase()) && IP4.test(ip || '') && fixed.length < 40) fixed.push({ mac: mac.toUpperCase(), ip, other: o === '1' });
      } else if (k === 'k') {                            // bail que le DHCP a trouvé déjà occupé : ip ; mac
        const [ip, mac] = v.split(';');
        if (IP4.test(ip || '') && busy.length < 40) busy.push({ ip, mac: MAC_RE.test(String(mac || '').toUpperCase()) ? mac.toUpperCase() : '' });
      } else kv[k] = v;
    }
    const active = int(kv.active) ?? sessions.length;
    const uptime = durS(kv.uptime);
    const serial = txt(kv.serial, 30) || null, identity = txt(kv.identity, 40) || null;
    const { rows: [prev] } = await db.query('select uptime_s, serial from router_status where zone_id=$1', [z.id]);
    // Un AUTRE MikroTik utilise le jeton de cette zone (script copié, routeur remplacé) : on prévient
    if (prev?.serial && serial && prev.serial !== serial) {
      await raise(z, 'router_changed', 'bad', `un autre routeur (n° ${serial}) utilise le jeton de cette zone à la place du n° ${prev.serial}. ` +
        `Si tu as remplacé le routeur, ignore ce message ; sinon crée un nouveau jeton dans Réglages.`, true);
    }
    await db.query(`
      insert into router_status(zone_id,reported_at,active,users,uptime_s,cpu,free_mem,total_mem,version,board,sessions,serial,identity)
      values($1,now(),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      on conflict (zone_id) do update set reported_at=now(), active=$2, users=$3, uptime_s=$4, cpu=$5,
        free_mem=$6, total_mem=$7, version=$8, board=$9, sessions=$10, serial=coalesce($11, router_status.serial), identity=$12`,
      [z.id, active, int(kv.users), uptime, int(kv.cpu), int(kv.free), int(kv.total),
       txt(kv.version, 40) || null, txt(kv.board, 40) || null, JSON.stringify(sessions), serial, identity]);
    const pct = (v) => (v == null || !Number.isFinite(v) ? null : Math.max(0, Math.min(100, Math.round(v))));
    await db.query('insert into router_samples(zone_id,active,cpu,mem_free) values($1,$2,$3,$4)', [z.id, active, pct(int(kv.cpu)), int(kv.total) > 0 && int(kv.free) != null ? pct(int(kv.free) / int(kv.total) * 100) : null]);
    await db.query('update router_status set hosts=$2, policy=coalesce($3, policy), leases=$4, ntp=coalesce($5, ntp), backup_at=coalesce($6, backup_at), wan=$7, bypassed=$8 where zone_id=$1',
      [z.id, JSON.stringify(hosts), kv.pol ? txt(kv.pol, 80) : null, JSON.stringify(leases), txt(kv.ntp, 40) || null, txt(kv.bk, 40) || null,
       ['0', '1', '2'].includes(kv.wan) ? kv.wan : null, JSON.stringify(byp)]);
    if (kv.cfok === '1') await ipConflicts(z, kv, fixed, busy, sessions).catch((e) => console.error('ipConflicts', e.message));
    await autoEquip(z, nbs, leases, fixed).catch((e) => console.error('autoEquip', e.message));
    // Autre serveur d'adresses sur le réseau des clients (vu par la détection du routeur, active seulement si rgok=1) :
    // ses utilisateurs reçoivent internet sans passer par le hotspot, donc sans code
    if (kv.rgok === '1') {
      const rogue = [...new Set(String(kv.rg || '').toUpperCase().match(/([0-9A-F]{2}:){5}[0-9A-F]{2}/g) || [])].slice(0, 5);
      if (rogue.length) await raise(z, 'rogue_dhcp', 'bad', `un autre appareil (${rogue.join(', ')}) distribue des adresses sur le réseau des clients : ` +
        'les téléphones qui passent par lui ont internet SANS code. Vérifie le câblage : Starlink doit être branché dans le port 1 du MikroTik, ' +
        'et chaque point d\'accès (TP-Link…) par un port LAN, en mode point d\'accès avec son DHCP désactivé.').catch(() => {});
      else await clear(z, 'rogue_dhcp', 'plus aucun autre serveur d\'adresses sur le réseau des clients : tout repasse par le hotspot.').catch(() => {});
    }
    // Bascule Starlink <-> 4G : le gérant est prévenu
    if (kv.wan === '2') await raise(z, 'failover', 'warn', 'Starlink n\'a plus internet : la zone fonctionne sur la 4G de secours (données mobiles).').catch(() => {});
    if (kv.wan === '1') await clear(z, 'failover', 'Starlink est revenu : la zone repasse sur Starlink.').catch(() => {});
    // Force brute : un appareil qui enchaîne les codes faux est bloqué 30 minutes, le gérant est prévenu
    // Compte client : mots de passe faux à répétition (même en changeant d'appareil) -> verrouillé 30 minutes
    for (const fl of fails) {
      const login = String(fl.user || '').trim().toLowerCase();
      if (!LOGIN_RE.test(login) || /^t-/.test(login)) continue;
      if (failed('acc:' + z.id + ':' + login) !== ACC_MAX) continue;
      const { rows: [a] } = await db.query(`update accounts set locked_until=now() + interval '30 minutes', sync_pending=true, sync_batch=null
          where zone_id=$1 and lower(login)=$2 and (locked_until is null or locked_until < now()) returning login`, [z.id, login]).catch(() => ({ rows: [] }));
      if (a) { wake(z.id); await raise(z, 'acclock', 'warn', `compte « ${a.login} » : ${ACC_MAX} mots de passe faux en moins de 30 min, verrouillé 30 minutes (quelqu'un essaie de deviner le mot de passe ?)`, true).catch(() => {}); }
    }
    await db.query(`update accounts set locked_until=null, sync_pending=true, sync_batch=null where zone_id=$1 and locked_until <= now()`, [z.id]).catch(() => {});
    for (const fl of fails) {
      if (!MAC_RE.test(fl.mac) || /^T-/i.test(fl.user || '')) continue;   // essais gratuits : pas des codes devinés
      const n = failed('bf:' + z.id + ':' + fl.mac);
      if (n !== BF_MAX) continue;
      const { rowCount } = await db.query(`insert into device_access(zone_id,mac,name,kind,expires_at)
        values($1,$2,$3,'block',now() + interval '30 minutes') on conflict (zone_id, mac) do nothing`,
        [z.id, fl.mac, `Bloqué auto : ${BF_MAX} codes faux`]).catch(() => ({ rowCount: 0 }));
      if (rowCount) {
        wake(z.id);
        await raise(z, 'bruteforce', 'warn', `l'appareil ${fl.mac} (${fl.ip}) a essayé ${BF_MAX} codes faux en moins de 30 min : bloqué 30 minutes (tentative de deviner des codes ?)`, true).catch(() => {});
      }
    }
    if (fails.length) LOGIN_FAILS.set(z.id, [...fails.map((x) => ({ ...x, at: new Date().toISOString() })), ...(LOGIN_FAILS.get(z.id) || [])].slice(0, 30));
    PROMO_SEEN.set(z.id, { at: new Date().toISOString(), list: promoSeen });
    await recordUsage(z, sessions).catch((e) => console.error('usage', e.message));
    const refused = await devRule(z, sessions).catch((e) => { console.error('devRule', e.message); return new Set(); });
    // Codes vus connectés : première et dernière utilisation (uniquement dans CETTE zone)
    // (un forfait smartphone refusé sur un ordinateur ou une télé ne démarre pas pour autant)
    if (sessions.length) {
      const codes = [...new Set(sessions.filter((s) => !refused.has(s)).map((s) => s.user))];
      await db.query('update tickets set first_used_at=coalesce(first_used_at, now()), last_used_at=now() where zone_id=$1 and code = any($2)', [z.id, codes]);
      await countPaperSales(z.id);   // un ticket papier qui se connecte = une vente (espèces chez le revendeur)
      await db.query('update accounts set last_seen_at=now(), started_at=coalesce(started_at, now()) where zone_id=$1 and login = any($2) and not expired', [z.id, codes]);
    }
    for (const [ip, up] of eqs) await db.query(`
      update equipments set up=$3, last_check_at=now(), last_ok_at = case when $3 then now() else last_ok_at end,
             down_since = case when $3 then null else coalesce(down_since, now()) end
       where zone_id=$1 and ip=$2`, [z.id, ip, up]);
    if (used.length) await db.query(`
      update accounts a set used_s=x.u from unnest($2::text[], $3::bigint[]) as x(l, u)
       where a.zone_id=$1 and a.login=x.l`, [z.id, used.map((x) => x[0]), used.map((x) => x[1])]);
    // Redémarrage détecté (coupure de courant ?) : le compteur "en marche depuis" est reparti de zéro
    if (prev?.uptime_s && uptime !== null && uptime + 120 < prev.uptime_s) {
      await raise(z, 'reboot', 'warn', `Le routeur a redémarré (en marche depuis ${Math.round(uptime / 60)} min). Coupure de courant ?`, true);
    }
    res.type('text/plain').send('# ok\n');
  } catch (e) { console.error('report', e.message); res.status(400).send('# erreur\n'); }
});

// ---------------------------------------------------------------- ALERTES (WhatsApp / Telegram)
// Telegram : réglé PAR ZONE dans le tableau de bord (chaque village prévient son propre compte Telegram).
// Les variables Railway TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID servent seulement de secours pour les zones sans réglage.
// WhatsApp via CallMeBot (gratuit) : ALERT_WHATSAPP=225XXXXXXXXXX et CALLMEBOT_APIKEY=... (pour toutes les zones)
const TG_API = process.env.TELEGRAM_API || 'https://api.telegram.org';
const TG_TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/;
const cleanTok = (t) => String(t || '').replace(/["'\s]/g, '').replace(/^bot(?=\d)/i, '');
const cleanChat = (c) => String(c || '').replace(/["'\s]/g, '');
async function telegramOf(zoneId) {
  if (zoneId) {
    const { rows: [z] } = await db.query('select telegram_token, telegram_chat_id from zones where id=$1', [zoneId]).catch(() => ({ rows: [] }));
    if (z?.telegram_token && z?.telegram_chat_id) return { tok: z.telegram_token, chat: z.telegram_chat_id, own: true };
  }
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID)
    return { tok: cleanTok(process.env.TELEGRAM_BOT_TOKEN), chat: cleanChat(process.env.TELEGRAM_CHAT_ID), own: false };
  return null;
}
async function channels(zoneId) {
  const tg = await telegramOf(zoneId);
  return { whatsapp: Boolean(process.env.ALERT_WHATSAPP && process.env.CALLMEBOT_APIKEY),
           telegram: Boolean(tg), telegram_own: Boolean(tg?.own) };
}
async function notify(text, zoneId) {
  const c = await channels(zoneId), jobs = [];
  if (c.whatsapp) {
    const phone = '+' + process.env.ALERT_WHATSAPP.replace(/\D/g, '');
    jobs.push(['WhatsApp', fetch(`https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}` +
      `&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(process.env.CALLMEBOT_APIKEY.trim())}`,
      { signal: AbortSignal.timeout(20000) })]);
  }
  if (c.telegram) {
    const tg = await telegramOf(zoneId);
    jobs.push(['Telegram', fetch(`${TG_API}/bot${tg.tok}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ chat_id: tg.chat, text }) })]);
  }
  // Erreur lisible : la raison donnée par Telegram, traduite (jamais le jeton)
  const why = async (r) => {
    const d = await r.json().catch(() => ({}));
    const desc = String(d.description || '');
    if (r.status === 401 || r.status === 404) return 'jeton du bot refusé : recopie-le depuis @BotFather';
    if (/chat not found/i.test(desc)) return 'discussion introuvable : appuie sur Démarrer dans TON bot, puis « Détecter mon Id »';
    if (/blocked/i.test(desc)) return 'tu as bloqué le bot : débloque-le dans Telegram';
    return 'HTTP ' + r.status + (desc ? ' — ' + desc.slice(0, 120) : '');
  };
  const out = await Promise.allSettled(jobs.map(([, p]) => p.then(async (r) => { if (!r.ok) throw new Error(await why(r)); })));
  const sent = [], errors = [];
  out.forEach((r, i) => (r.status === 'fulfilled' ? sent : errors).push(jobs[i][0] + (r.status === 'rejected' ? ' : ' + r.reason.message : '')));
  if (errors.length) console.error('alerte non envoyée', errors.join(', '));
  return { sent, errors };
}

// Ouvre une alerte (une seule à la fois par sujet) et prévient le gérant
// ---- Appel Telegram pour les alertes critiques (service gratuit CallMeBot : une voix lit l'alerte)
const CALL_KINDS = {
  offline: 'Routeur MikroTik hors ligne (toute la zone coupée)',
  wavebiz_down: 'Wave Business déconnecté (paiements bloqués)',
  paid_no_stock: 'Client qui a payé mais plus de code à lui donner',
  eq: 'Point d’accès hors service',
  failover: 'Internet principal coupé (passage sur le secours)',
  security: 'Sécurité : routeur remplacé ou faux serveur DHCP',
  stock: 'Plus aucun code en stock pour un forfait',
};
const SIREN_TITLE = { offline: 'Routeur MikroTik hors ligne', wavebiz_down: 'Wave Business déconnecté', paid_no_stock: 'Client payé sans code',
  eq: 'Point d’accès hors service', failover: 'Internet principal coupé', security: 'Sécurité du réseau', stock: 'Plus de codes en stock' };
const CALL_DEFAULT = ['offline', 'wavebiz_down', 'paid_no_stock', 'security'];
const callGroup = (kind) => (kind === 'rogue_dhcp' || kind === 'router_changed' ? 'security' : String(kind).split(':')[0]);
const CALL_TO = /^(@[A-Za-z0-9_]{5,32}|\+\d{8,15})$/;
const CALL_LAST = new Map();   // zone -> dernier appel : jamais plus d'un appel toutes les 10 min (plusieurs pannes d'un coup = 1 appel)
function callText(z, message) {
  const t = `Alerte ${z.name}. ${String(message).replace(/[^\p{L}\p{N}\s.,:;'’()«»%/+-]/gu, ' ').replace(/\s+/g, ' ')}`;
  return t.length <= 250 ? t : t.slice(0, 250).replace(/\s\S*$/, '') + '.';
}
async function telegramCall(to, text) {
  const url = `${process.env.CALLMEBOT_CALL_URL || 'https://api.callmebot.com/start.php'}?user=${CALL_TO.test(to) ? to : encodeURIComponent(to)}&text=${encodeURIComponent(text)}&lang=fr-FR-Standard-A&rpt=2&cc=missed`;
  const res = await fetch(url, { signal: AbortSignal.timeout(45000) });
  const raw = await res.text().catch(() => ''), m = /ERROR:?\s*([^<]{3,240})/i.exec(raw);
  const body = (m ? 'ERROR: ' + m[1] : raw.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!res.ok || /error|not authori[sz]ed|blocked|invalid|refus/i.test(body)) throw new Error(body || 'HTTP ' + res.status);
  return body;
}
async function callAlert(z, kind, level, message) {
  try {
    const { rows: [c] } = await db.query('select call_to, call_kinds from zones where id=$1', [z.id]);
    if (!c?.call_to || level !== 'bad' && !['failover'].includes(callGroup(kind))) return null;
    if (!(c.call_kinds || CALL_DEFAULT).includes(callGroup(kind))) return null;
    const last = CALL_LAST.get(z.id) || 0; if (Date.now() - last < 10 * 60_000) return null;
    CALL_LAST.set(z.id, Date.now());
    await telegramCall(c.call_to, callText(z, message));
    return 'Appel Telegram';
  } catch (e) { console.error('appel alerte', e.message); return null; }
}
async function raise(z, kind, level, message, oneShot = false) {
  const { rows: [a] } = await db.query(`
    insert into alerts(zone_id,kind,level,message,resolved_at) values($1,$2,$3,$4,${oneShot ? 'now()' : 'null'})
    on conflict (zone_id, kind) where resolved_at is null do nothing returning id`, [z.id, kind, level, message]);
  if (!a) return;
  const [r, called] = await Promise.all([notify(`${level === 'bad' ? '🔴' : '🟠'} ${z.name} : ${message}`, z.id), callAlert(z, kind, level, message)]);
  await db.query('update alerts set sent=$2 where id=$1', [a.id, [...r.sent, ...(called ? [called] : [])].join(', ') || null]);
}
// Ferme l'alerte ; message optionnel pour annoncer le retour à la normale
async function clear(z, kind, message) {
  const { rowCount } = await db.query(
    'update alerts set resolved_at=now() where zone_id=$1 and kind=$2 and resolved_at is null', [z.id, kind]);
  if (rowCount && message) await notify(`🟢 ${z.name} : ${message}`, z.id);
}

// Santé du réseau : contrôle toutes les 15 min, alerte AVANT la panne ; mesure des lignes toutes les 8 h, hors achat en cours
const HEALTH_AT = new Map();
async function healthWatch(z) {
  if (Date.now() - (HEALTH_AT.get(z.id) || 0) < 15 * 60_000) return;
  HEALTH_AT.set(z.id, Date.now());
  const h = await networkHealth(db, z.id); if (!h) return;
  for (const { g, msg } of healthWarnings(h)) { if (msg) await raise(z, 'sante:' + g, 'warn', msg); else await clear(z, 'sante:' + g); }
  await db.query(`insert into router_commands(zone_id, kind, label) select $1, 'linediag', $2
     where not exists (select 1 from line_diags where zone_id=$1 and at > now() - interval '8 hours')
       and not exists (select 1 from router_commands where zone_id=$1 and kind='linediag' and (status in ('pending','sent') or created_at > now() - interval '8 hours'))
       and not exists (select 1 from payments where zone_id=$1 and status='pending' and created_at > now() - interval '5 minutes')`, [z.id, AUTO_DIAG]);
}
const OFFLINE_MIN = Number(process.env.ALERT_OFFLINE_MIN || 5);
const LOW_STOCK = Number(process.env.ALERT_LOW_STOCK || 5);
async function monitor() {
  await expireDue(null);   // délais d'utilisation dépassés (toutes les zones)
  const { rows: zones } = await db.query(
    'select id, name, last_sync_at, extract(epoch from now()-last_sync_at)::int as idle from zones');
  for (const z of zones) {
    if (!z.last_sync_at) continue;                         // routeur pas encore installé
    const off = z.idle > OFFLINE_MIN * 60;
    if (off) await raise(z, 'offline', 'bad', `routeur hors ligne depuis ${Math.round(z.idle / 60)} min (courant, Starlink ou internet ?). Les ventes continuent tant qu'il reste du stock.`);
    else await clear(z, 'offline', 'routeur de nouveau en ligne.');
    const { rows: stock } = await db.query(`
      select p.id, p.label, count(t.id) filter (where t.status='free' and t.channel='online' and not t.disabled)::int as free
        from pricings p left join tickets t on t.pricing_id=p.id
       where p.zone_id=$1 and p.active group by p.id`, [z.id]);
    for (const s of stock) {
      if (s.free < LOW_STOCK) await raise(z, 'stock:' + s.id, s.free === 0 ? 'bad' : 'warn',
        s.free === 0 ? `forfait « ${s.label} » épuisé : plus aucun ticket à vendre.` : `stock bas pour « ${s.label} » : ${s.free} ticket(s).`);
      else if (s.free >= LOW_STOCK * 2) await clear(z, 'stock:' + s.id);
    }
    const { rows: [n] } = await db.query(
      "select count(*)::int as n from payments where zone_id=$1 and status='paid_no_stock'", [z.id]);
    // Points d'accès / antennes : alerte si muets depuis plus de 4 min (routeur principal en ligne, sinon c'est lui le problème)
    if (!off) {
      const { rows: eq } = await db.query('select id, name, kind, ip, up, down_since from equipments where zone_id=$1', [z.id]);
      for (const e of eq) {
        const what = e.kind === 'antenna' ? 'antenne' : 'point d\'accès';
        if (e.up === false && e.down_since && Date.now() - new Date(e.down_since) > 4 * 60000)
          await raise(z, 'eq:' + e.id, 'bad', `${what} « ${e.name} » (${e.ip}) ne répond plus : courant coupé, câble débranché ou appareil en panne ? Les clients derrière lui n'ont plus de Wi-Fi.`);
        else if (e.up) await clear(z, 'eq:' + e.id, `${what} « ${e.name} » répond de nouveau.`);
      }
    }
    if (!off) await healthWatch(z).catch((e) => console.error('santé', e.message));
    if (n.n) await raise(z, 'paid_no_stock', 'bad', `${n.n} client(s) ont payé sans recevoir de ticket : ouvre le tableau de bord pour leur en attribuer un.`);
    else await clear(z, 'paid_no_stock');
  }
  // Ménage : historique gardé 30 jours, alertes fermées 90 jours
  await db.query("delete from router_samples where at < now() - interval '30 days'");
  await db.query("delete from alerts where resolved_at < now() - interval '90 days'");
}
// ---------------------------------------------------------------- RAPPORT DU SOIR (par zone, sur son Telegram)
const fcfa = (n) => Math.round(n || 0).toLocaleString('fr-FR').replace(/ | /g, ' ') + ' F';
const CH_LABEL = { en_ligne: '🌐 En ligne', papier: '🎫 Papier', direct: '📞 Vente directe', compte: '👤 Recharges comptes', revendeur: '🤝 Revendeurs' };
async function buildReport(zoneId) {
  const one = (sql, p = [zoneId]) => db.query(sql, p).then((r) => r.rows);
  const day = "completed_at::date = now()::date and status='success' and zone_id=$1";
  const [[z], [tot], chans, [best], [peak], stock, [st], [alerts], lowRs] = await Promise.all([
    one('select name, locality, last_sync_at from zones where id=$1'),
    one(`select count(*)::int as n, coalesce(sum(amount),0)::int as gross,
           coalesce(sum(amount - commission - parent_commission - mgr_commission - case when method in (${OFFLINE_SQL}) then 0 else round(amount * ${FEE}) end),0)::int as net
           from payments where ${day}`),
    one(`select case when reseller_id is not null then 'revendeur' when account_id is not null then 'compte' when method='PAPIER' then 'papier'
                 when method in ('ESPECES','MOMO_DIRECT') then 'direct' else 'en_ligne' end as ch, count(*)::int as n, sum(amount)::int as gross
           from payments where ${day} group by 1 order by 3 desc`),
    one(`select pricing_label as label, count(*)::int as n from payments where ${day} group by 1 order by 2 desc limit 1`),
    one(`select coalesce(max(active),0)::int as max,
           (select to_char(at,'HH24"h"') from router_samples where zone_id=$1 and at::date=now()::date order by active desc, at limit 1) as at
           from router_samples where zone_id=$1 and at::date = now()::date`),
    one(`select p.label, count(t.id) filter (where t.status='free' and t.channel='online' and not t.disabled)::int as free
           from pricings p left join tickets t on t.pricing_id=p.id where p.zone_id=$1 and p.active group by p.id order by p.sort, p.price`),
    one('select users, reported_at from router_status where zone_id=$1'),
    one(`select count(*) filter (where kind='offline')::int as off, count(*) filter (where kind='reboot')::int as reboots
           from alerts where zone_id=$1 and created_at::date = now()::date`),
    one('select name, balance from resellers where zone_id=$1 and active and balance < 1000 order by balance'),
  ]);
  if (!z) return null;
  const online = z.last_sync_at && Date.now() - new Date(z.last_sync_at) < OFFLINE_MIN * 60000;
  const lines = [
    `📊 ${z.name}${z.locality ? ' (' + z.locality + ')' : ''} — bilan du ${new Date().toLocaleDateString('fr-FR')}`,
    '',
    `💰 Ventes : ${tot.n} · ${fcfa(tot.gross)} (net ${fcfa(tot.net)})`,
    ...chans.map((c) => `   ${CH_LABEL[c.ch] || c.ch} : ${c.n} · ${fcfa(c.gross)}`),
    best ? `🏆 Le plus vendu : ${best.label} (${best.n})` : '🏆 Aucune vente aujourd\'hui',
    `👥 Connectés : pic de ${peak.max}${peak.at ? ' vers ' + peak.at : ''}`,
    `🎟️ Codes disponibles : ${stock.map((s) => `${s.label} ${s.free}`).join(' · ') || '—'}`,
    `📡 Routeur : ${online ? 'en ligne' : '⚠️ HORS LIGNE'}${alerts.off ? ` · ${alerts.off} coupure(s)` : ''}${alerts.reboots ? ` · ${alerts.reboots} redémarrage(s)` : ''}${st?.users != null ? ` · ${st.users} codes/comptes sur le routeur` : ''}`,
  ];
  if (lowRs.length) lines.push(`🤝 Solde bas : ${lowRs.map((r) => `${r.name} (${fcfa(r.balance)})`).join(', ')}`);
  return lines.join('\n');
}

// Ménage quotidien côté base + envoi des rapports du soir à l'heure choisie pour chaque zone
async function maintenance() {
  // paiements en ligne jamais terminés (client parti, opérateur muet) : clos après 24 h
  await db.query("update payments set status='cancelled' where status='pending' and created_at < now() - interval '24 hours'");
  await db.query('delete from reseller_sessions where expires_at < now()');
  const { rows: due } = await db.query(`
    select id from zones where report_enabled and extract(hour from now())::int >= report_hour
       and (report_sent_on is null or report_sent_on < now()::date)`);
  for (const z of due) {
    // marquer d'abord : un seul rapport par jour, même si l'envoi échoue
    const { rowCount } = await db.query(
      'update zones set report_sent_on=now()::date where id=$1 and (report_sent_on is null or report_sent_on < now()::date)', [z.id]);
    if (!rowCount) continue;
    const text = await buildReport(z.id);
    if (text && (await channels(z.id)).telegram) await notify(text, z.id);
  }
}

let monitoring = false;
function startMonitor() {
  const run = () => {
    if (monitoring) return;
    monitoring = true;
    monitor().then(maintenance).catch((e) => console.error('surveillance', e.message)).finally(() => { monitoring = false; });
  };
  setTimeout(run, Number(process.env.ALERT_FIRST_RUN_S || 180) * 1000);   // laisse 3 min aux routeurs pour se manifester après un redémarrage du serveur
  setInterval(run, 60_000);
}

// ============================================================ « ÉCRIRE AU GÉRANT » (messagerie sans forfait)
// WhatsApp ne peut pas être ouvert sans forfait (le routeur ne peut pas le limiter au seul numéro du gérant).
// Le client écrit donc ici : la page est servie par ce serveur, autorisé avant connexion. Le gérant est prévenu
// (Telegram / WhatsApp d'alerte) et répond depuis le tableau de bord ; le client voit la réponse sur la même page.
// Une conversation = un jeton secret gardé par le téléphone du client (haché ici, comme les mots de passe).
// Tous les clients d'une zone sortent par la même adresse IP (celle du routeur) : limites par conversation et par zone.
const SUP_TOK_RE = /^[a-f0-9]{48}$/;
const supText = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const supIpLimit = limiter(10 * 60_000, 600, 12000);
const supNewLimit = rateLimit({ windowMs: 60 * 60_000, max: 40, keyGenerator: (req) => 'sn:' + String(req.body?.zone || ''),
  skip: (req) => SUP_TOK_RE.test(String(req.body?.token || '')), handler: (req, res) => res.status(429).json({ error: 'Beaucoup de messages en ce moment : réessaie dans quelques minutes.' }) });
const supMsgLimit = rateLimit({ windowMs: 10 * 60_000, max: 15, keyGenerator: (req) => 'sm:' + String(req.body?.token || req.body?.zone || ''),
  handler: (req, res) => res.status(429).json({ error: 'Tu as envoyé beaucoup de messages : attends quelques minutes, le gérant va te répondre.' }) });
const supReadLimit = rateLimit({ windowMs: 60_000, max: 40, keyGenerator: (req) => 'sr:' + String(req.get('X-Support-Token') || '') });
// Messagerie en temps réel : chaque écran ouvert (client, gérant, revendeur) garde une requête en attente ;
// le serveur y répond à l'instant où un message, une lecture (✓✓) ou « en train d'écrire… » arrive.
const RT = { waits: new Map(), typing: new Map() };
function rtPing(...keys) {
  for (const k of keys) { const set = RT.waits.get(k); if (!set) continue; RT.waits.delete(k); for (const f of set) f(); }
}
function rtWait(req, key, ms) {
  return new Promise((done) => {
    let set = RT.waits.get(key); if (!set) RT.waits.set(key, (set = new Set()));
    const fin = () => { clearTimeout(t); set.delete(fin); if (!set.size && RT.waits.get(key) === set) RT.waits.delete(key); done(); };
    const t = setTimeout(fin, ms); set.add(fin); req.on('close', fin);
  });
}
// qui écrit en ce moment (6 s) : c = client, s = gérant / revendeur
function rtTyping(id) {
  const x = RT.typing.get(String(id)), now = Date.now();
  return { client: !!(x && x.c > now - 6000), staff: x && x.s > now - 6000 ? x.sn || 'Gérant' : null };
}
function rtSetTyping(id, who, name) {
  const k = String(id), x = RT.typing.get(k) || {};
  if (who === 'c') x.c = Date.now(); else { x.s = Date.now(); x.sn = name; }
  RT.typing.set(k, x); rtPing('t:' + k);
}
setInterval(() => { const old = Date.now() - 60000; for (const [k, x] of RT.typing) if ((x.c || 0) < old && (x.s || 0) < old) RT.typing.delete(k); }, 60000).unref();
const supAlerted = new Map();   // conversation -> dernière alerte (une alerte toutes les 3 min au plus, par conversation)
async function supThread(token) {
  if (!SUP_TOK_RE.test(String(token || ''))) return null;
  const { rows: [t] } = await db.query('select * from support_threads where token_hash=$1 or id=(select thread_id from support_tokens where token_hash=$1) limit 1', [sha(token)]).catch(() => ({ rows: [] }));
  return t || null;
}
// ---- Pièces jointes : photo / capture (JPEG, PNG, WebP), PDF, message vocal. Gardées dans la base (le disque du serveur
// est effacé à chaque mise à jour), servies par une adresse secrète (jamais devinable), jamais exécutées par le navigateur.
const SUP_MIME = { 'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'image', 'application/pdf': 'file',
  'audio/webm': 'voice', 'audio/ogg': 'voice', 'audio/mp4': 'voice', 'audio/mpeg': 'voice', 'audio/aac': 'voice', 'audio/x-m4a': 'voice' };
const SUP_MAX = { image: 2.5e6, voice: 3e6, file: 5e6 };
const SUP_MSG_COLS = `m.id, m.from_admin, m.author, m.body, m.code, m.created_at, m.kind, m.meta,
  case when f.id is not null then json_build_object('url', '/api/support/file/' || f.id || '/' || f.k, 'mime', f.mime, 'name', f.name, 'size', f.size, 'dur', f.dur) end as file,
  case when m.kind='proof' then (select y.status from payments y where y.id::text = m.meta->>'pay') end as pay_status,
  case when m.kind='proof' then (select y.created_at from payments y where y.id::text = m.meta->>'pay') end as pay_at,
  case when m.kind='proof' then exists(select 1 from payments x join payments y on y.zone_id=x.zone_id and y.id<>x.id and y.proof_hash=x.proof_hash
    where x.id::text = m.meta->>'pay' and x.proof_hash is not null) end as proof_dup`;
const SUP_MSG_JOIN = 'left join support_files f on f.id=m.file_id';
function supFile(b) {
  const m = /^data:([a-z0-9.+\/-]+)(;[a-z0-9=.+-]*)*;base64,([A-Za-z0-9+/=]+)$/i.exec(String(b.data || ''));
  if (!m) throw new Error('Fichier invalide');
  const mime = m[1].toLowerCase(), kind = SUP_MIME[mime];
  if (!kind) throw new Error('Type non accepté : photo, capture d\'écran, PDF ou message vocal');
  const buf = Buffer.from(m[3], 'base64');
  if (!buf.length) throw new Error('Fichier vide');
  if (buf.length > SUP_MAX[kind]) throw new Error(kind === 'file' ? 'Fichier trop lourd : 5 Mo au plus' : kind === 'voice' ? 'Message vocal trop long : 3 minutes au plus' : 'Photo trop lourde');
  // le contenu doit correspondre au type annoncé (une page web déguisée en image est refusée)
  const head = buf.subarray(0, 12).toString('latin1');
  const okHead = mime === 'image/jpeg' ? buf[0] === 0xFF && buf[1] === 0xD8 : mime === 'image/png' ? head.startsWith('\x89PNG')
    : mime === 'image/webp' ? head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP' : mime === 'application/pdf' ? head.startsWith('%PDF') : true;
  if (!okHead) throw new Error('Fichier invalide');
  const name = supText(b.name, 80).replace(/[\\/"<>:*?|]/g, '') || null;
  const dur = kind === 'voice' ? Math.max(0, Math.min(600, Math.round(Number(b.dur) || 0))) : null;
  return { kind, mime, buf, name, dur };
}
const supLabel = (x) => x.kind === 'voice' ? '🎤 Message vocal' + (x.dur ? ` (${Math.floor(x.dur / 60)}:${String(x.dur % 60).padStart(2, '0')})` : '')
  : x.kind === 'image' ? '📷 Photo' : '📄 ' + (x.name || 'Document');
async function supAttach(threadId, fromAdmin, author, x, body, meta) {
  const k = crypto.randomBytes(16).toString('hex');
  const { rows: [r] } = await db.query('insert into support_files(thread_id,k,mime,name,size,dur,data) values($1,$2,$3,$4,$5,$6,$7) returning id',
    [threadId, k, x.mime, x.name, x.buf.length, x.dur, x.buf]);
  await db.query('insert into support_msgs(thread_id, from_admin, author, body, kind, file_id, meta) values($1,$2,$3,$4,$5,$6,$7)',
    [threadId, fromAdmin, author || null, body || supLabel(x), meta?.pay ? 'proof' : x.kind, r.id, meta ? JSON.stringify(meta) : null]);
}
// message du client (pièce jointe, capture de paiement) : le gérant est prévenu comme pour un texte
async function supFromClient(t, label) {
  await db.query('update support_threads set last_at=now(), unread=unread+1, closed=false where id=$1', [t.id]);
  rtPing('t:' + t.id, 'z:' + t.zone_id);
  const last = supAlerted.get(t.id) || 0;
  if (Date.now() - last > 3 * 60_000) {
    supAlerted.set(t.id, Date.now());
    const { rows: [z] } = await db.query('select name, support_admin from zones where id=$1', [t.zone_id]);
    if (z?.support_admin !== false) notify(`💬 Message client — ${z?.name || ''}\n${t.name}${t.phone ? ' (+' + t.phone + ')' : ''} : ${label}\nRéponds dans le tableau de bord → Messages clients.`, t.zone_id).catch(() => {});
  }
}
app.post('/api/support/upload', supIpLimit, supMsgLimit, async (req, res) => {
  try {
    const t = await supThread(req.body?.token);
    if (!t) throw new Error('Écris d\'abord un message (avec ton nom) avant d\'envoyer un fichier.');
    const x = supFile(req.body || {});
    await supAttach(t.id, false, null, x);
    await supFromClient(t, supLabel(x));
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// gérant ou revendeur : pièce jointe dans la conversation
async function supStaffUpload(zone, id, author, b) {
  const { rows: [t] } = await db.query('select id from support_threads where id=$1 and zone_id=$2', [id, zone]).catch(() => ({ rows: [] }));
  if (!t) return false;
  const x = supFile(b || {});
  await supAttach(t.id, true, author, x);
  await db.query('update support_threads set last_at=now(), unread=0, admin_unread=admin_unread+1, closed=false where id=$1', [t.id]);
  rtPing('t:' + t.id, 'z:' + zone);
  return true;
}
app.get('/api/support/file/:id/:k', supIpLimit, async (req, res) => {
  if (!/^\d{1,15}$/.test(req.params.id) || !/^[a-f0-9]{32}$/.test(req.params.k)) return res.status(404).end();
  const { rows: [x] } = await db.query('select mime, name, data from support_files where id=$1 and k=$2', [req.params.id, req.params.k]).catch(() => ({ rows: [] }));
  if (!x || !SUP_MIME[x.mime]) return res.status(404).end();
  const pdf = x.mime === 'application/pdf';
  res.set({ 'Content-Type': x.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable',
    'Content-Security-Policy': "default-src 'none'; sandbox", 'Accept-Ranges': 'bytes',
    'Content-Disposition': `${pdf ? 'attachment' : 'inline'}; filename="${encodeURIComponent(x.name || (pdf ? 'document.pdf' : 'fichier'))}"` });
  const len = x.data.length, r = /^bytes=(\d*)-(\d*)$/.exec(req.get('Range') || '');
  if (r && (r[1] || r[2])) {   // lecture des messages vocaux : le lecteur demande des morceaux
    let a = r[1] ? Number(r[1]) : len - Number(r[2]), z = r[1] && r[2] ? Number(r[2]) : len - 1;
    if (a < 0) a = 0; if (z >= len) z = len - 1;
    if (a > z) return res.status(416).set('Content-Range', `bytes */${len}`).end();
    return res.status(206).set({ 'Content-Range': `bytes ${a}-${z}/${len}`, 'Content-Length': z - a + 1 }).end(x.data.subarray(a, z + 1));
  }
  res.set('Content-Length', len).end(x.data);
});
// La conversation du client identifié (Mon Wi-Fi) : celle que le gérant a pu commencer, ou celle d'un autre téléphone
async function myThread(clientId, zone) {
  if (!UUID.test(String(zone || ''))) return null;
  const { rows: [t] } = await db.query(`select * from support_threads where client_id=$1 and zone_id=$2 order by (admin_unread > 0) desc, last_at desc limit 1`, [clientId, zone]);
  return t || null;
}
async function threadToken(id) {
  const token = crypto.randomBytes(24).toString('hex');
  await db.query('insert into support_tokens(token_hash, thread_id) values($1,$2)', [sha(token), id]);
  return token;
}
app.get('/api/support/mine', supIpLimit, async (req, res) => {
  const me = await idAuth(req); if (!me) return res.status(401).json({ error: 'Reconnecte-toi' });
  const t = await myThread(me.id, req.query.zone);
  res.set('Cache-Control', 'no-store').json({ unread: t?.admin_unread || 0 });
});
app.post('/api/support/mine', supIpLimit, async (req, res) => {
  const me = await idAuth(req); if (!me) return res.status(401).json({ error: 'Reconnecte-toi' });
  const t = await myThread(me.id, req.body?.zone), cur = req.body?.token ? await supThread(req.body.token) : null;
  // une conversation déjà ouverte sur ce téléphone reste, sauf si un message attend dans une autre
  if (!t || (cur && (String(cur.id) === String(t.id) || !t.admin_unread))) return res.json({ token: null });
  res.set('Cache-Control', 'no-store').json({ token: await threadToken(t.id) });
});
app.post('/api/support/send', supIpLimit, supNewLimit, supMsgLimit, async (req, res) => {
  try {
    const b = req.body || {};
    const body = supText(b.body, 600);
    if (body.length < 2) throw new Error('Écris ton message');
    let t = null, token = null;
    const me = await idAuth(req).catch(() => null);   // compte Mon Wi-Fi : la conversation lui est rattachée (nom, numéro)
    if (b.token) { t = await supThread(b.token); if (!t) throw new Error('Conversation introuvable : recharge la page'); token = b.token;
      if (me && !t.client_id) await db.query('update support_threads set client_id=$2, phone=$3 where id=$1', [t.id, me.id, me.phone]); }
    else if (me && (t = await myThread(me.id, b.zone))) token = await threadToken(t.id);
    else {
      const { rows: [z] } = await db.query('select id, dial_code from zones where id=$1', [String(b.zone || '')]).catch(() => ({ rows: [] }));
      if (!z) throw new Error('Zone inconnue');
      const name = supText(b.name, 40) || (me ? supText(`${me.first_name || ''} ${me.last_name || ''}`, 40) : '');
      if (name.length < 2) throw new Error('Entre ton nom');
      const phone = String(b.phone || '').replace(/\D/g, '') ? normalizePhone(b.phone, z.dial_code) : null;
      if (phone === null && String(b.phone || '').replace(/\D/g, '')) throw new Error('Numéro de téléphone invalide');
      const mac = String(b.mac || '').trim().toUpperCase().replace(/-/g, ':');
      token = crypto.randomBytes(24).toString('hex');
      ({ rows: [t] } = await db.query(`insert into support_threads(zone_id, token_hash, name, phone, mac, login, client_id)
         values($1,$2,$3,$4,$5,$6,$7) returning *`, [z.id, sha(token), name, me?.phone || phone || null, MAC_RE.test(mac) ? mac : null, supText(b.login, 40) || null, me?.id || null]));
    }
    if (t.closed) await db.query('update support_threads set closed=false where id=$1', [t.id]);
    await db.query('insert into support_msgs(thread_id, from_admin, body) values($1,false,$2)', [t.id, body]);
    await db.query('update support_threads set last_at=now(), unread=unread+1 where id=$1', [t.id]);
    { const x = RT.typing.get(String(t.id)); if (x) x.c = 0; }
    rtPing('t:' + t.id, 'z:' + t.zone_id);
    const last = supAlerted.get(t.id) || 0;
    if (Date.now() - last > 3 * 60_000) {
      supAlerted.set(t.id, Date.now());
      const { rows: [z] } = await db.query('select name, support_admin from zones where id=$1', [t.zone_id]);
      if (z?.support_admin !== false) notify(`💬 Message client — ${z?.name || ''}\n${t.name}${t.phone ? ' (+' + t.phone + ')' : ''} :\n« ${body.slice(0, 300)} »\nRéponds dans le tableau de bord → Messages clients.`, t.zone_id).catch(() => {});
    }
    res.json({ ok: true, token });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
async function supClientState(id) {
  const { rows: [t] } = await db.query('select id, zone_id, name, unread, admin_unread from support_threads where id=$1', [id]);
  const { rows: [m] } = await db.query('select coalesce(max(id),0)::text as last from support_msgs where thread_id=$1', [id]);
  const ty = rtTyping(id);
  return { t, st: [m.last, t.unread ? 0 : 1, ty.staff ? 1 : 0].join('.'), typing: ty.staff };
}
app.get('/api/support/thread', supIpLimit, supReadLimit, async (req, res) => {
  const t0 = await supThread(req.get('X-Support-Token'));
  if (!t0) return res.status(404).json({ error: 'Conversation introuvable' });
  let s = await supClientState(t0.id);
  // attente longue : rien de neuf depuis l'état connu -> on attend un événement (25 s au plus)
  if (req.query.st && req.query.st === s.st) {
    await rtWait(req, 't:' + t0.id, s.typing ? 6500 : 25000);
    if (req.destroyed) return;
    s = await supClientState(t0.id);
  }
  const { rows: msgs } = await db.query(`select ${SUP_MSG_COLS} from support_msgs m ${SUP_MSG_JOIN} where m.thread_id=$1 order by m.id desc limit 100`, [t0.id]);
  if (s.t.admin_unread) { await db.query('update support_threads set admin_unread=0 where id=$1', [t0.id]); rtPing('t:' + t0.id, 'z:' + t0.zone_id); }
  // seen : le gérant a lu tous les messages du client (✓✓ bleus)
  res.set('Cache-Control', 'no-store').json({ name: s.t.name, msgs: msgs.reverse(), seen: !s.t.unread, typing: s.typing, st: s.st });
});
const typLimit = rateLimit({ windowMs: 60_000, max: 40, keyGenerator: (req) => 'ty:' + String(req.get('X-Support-Token') || '') });
app.post('/api/support/typing', supIpLimit, typLimit, async (req, res) => {
  const t = await supThread(req.get('X-Support-Token'));
  if (!t) return res.status(404).json({ error: 'Conversation introuvable' });
  rtSetTyping(t.id, 'c'); res.json({ ok: true });
});
// ============================================================ APPLICATION CLIENT (« Mon Wi-Fi »)
// Le client se connecte avec son compte (identifiant + mot de passe) ou avec son code de ticket.
// L'application est servie par ce serveur (/client/) : elle marche même sans forfait, car l'adresse du serveur
// est autorisée avant connexion sur le routeur (walled garden HTTPS).
async function clientAuth(req, res) {
  const tok = (req.get('Authorization') || '').replace(/^Bearer /, '');
  const { rows: [s] } = /^[a-f0-9]{48}$/.test(tok) ? await db.query(
    "update client_sessions set seen_at=now() where token_hash=$1 and expires_at > now() returning kind, ref_id, zone_id", [sha(tok)]).catch(() => ({ rows: [] })) : { rows: [] };
  if (!s) { res.status(401).json({ error: 'Session expirée : reconnecte-toi' }); return null; }
  return s;
}
const clientLimiter = limiter(15 * 60_000, 30, 1500);
// ---- Compte Mon Wi-Fi (identité du client) : numéro + code de verrouillage à 4 chiffres. Sert à savoir à qui
// appartient chaque code (plus de confusion entre deux clients) et permet au gérant de joindre ses clients.
const pinHash = (pin) => { const salt = crypto.randomBytes(12).toString('hex'); return salt + ':' + crypto.scryptSync(String(pin), salt, 32).toString('hex'); };
const pinOk = (pin, h) => { const [salt, x] = String(h || '').split(':'); if (!salt || !x) return false;
  return safeEq(crypto.scryptSync(String(pin), salt, 32).toString('hex'), x); };
const PIN_RE = /^\d{4}$/;
// 4 chiffres = 10 000 possibilités : blocage de plus en plus long (5 erreurs : 30 min, 10 : 6 h, 15 et plus : 24 h)
const pinWait = (c) => { const ms = c?.pin_lock_until ? new Date(c.pin_lock_until) - Date.now() : 0;
  return ms > 0 ? (ms >= 3600e3 ? Math.ceil(ms / 3600e3) + ' h' : Math.ceil(ms / 60e3) + ' min') : ''; };
async function pinFailed(id) {
  const { rows: [r] } = await db.query(`update clients set pin_fails=pin_fails+1,
      pin_lock_until = case when (pin_fails+1) % 5 = 0 then now() + case when pin_fails+1 >= 15 then interval '24 hours' when pin_fails+1 >= 10 then interval '6 hours' else interval '30 minutes' end else pin_lock_until end
      where id=$1 returning pin_fails, pin_lock_until`, [id]);
  if (r?.pin_lock_until && new Date(r.pin_lock_until) > Date.now()) return `Code faux : compte bloqué ${pinWait(r)}. Le gérant peut te donner un nouveau code.`;
  const left = 5 - ((r?.pin_fails || 0) % 5);
  return `Code faux (${left} essai${left > 1 ? 's' : ''} restant${left > 1 ? 's' : ''})`;
}
const cleanName = (v) => String(v || '').replace(/[<>"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
async function idAuth(req) {
  const tok = String(req.get('X-Client') || '');
  if (!/^[a-f0-9]{48}$/.test(tok)) return null;
  const { rows: [c] } = await db.query(`with s as (update client_ids set seen_at=now() where token_hash=$1 and expires_at > now() returning client_id)
     update clients set last_seen_at=now() where id=(select client_id from s) returning id, phone, last_name, first_name, zone_id`, [sha(tok)]).catch(() => ({ rows: [] }));
  return c || null;
}
// rattache un code au compte du client (seulement s'il n'appartient encore à personne)
// Envoyer un code vendu dans le compte Mon Wi-Fi d'un client (son numéro de téléphone). Un code ne va qu'à UN numéro.
// Sans compte encore : le code l'attend et arrive dans son application dès qu'il crée son compte avec ce numéro.
// via : 'app' (dans Mon Wi-Fi), 'wa' (WhatsApp, avant d'ouvrir la conversation) ou 'copy' (copié : noté, sans numéro).
// Le premier numéro (Mon Wi-Fi ou WhatsApp) devient le seul destinataire possible du code.
const SHARE_LOG = `share_log = share_log || jsonb_build_array(jsonb_build_object('via', $5::text, 'phone', $2::text, 'by', $3::text, 'at', now()))`;
async function shareTicket(ticketId, zoneId, rawPhone, by, via = 'app') {
  if (!['app', 'wa', 'copy'].includes(via)) throw Object.assign(new Error('Partage inconnu'), { status: 400 });
  if (via === 'copy') {
    const { rows: [c] } = await db.query(`update tickets set ${SHARE_LOG} where id=$1 and zone_id=$4 returning code`, [ticketId, null, String(by || '').slice(0, 80), zoneId, 'copy']);
    if (!c) throw Object.assign(new Error('Code introuvable'), { status: 404 });
    return { ok: true, code: c.code };
  }
  const { rows: [z] } = await db.query('select dial_code from zones where id=$1', [zoneId]);
  const tel = normalizePhone(rawPhone || '', z?.dial_code || '225');
  if (!tel) throw Object.assign(new Error('Numéro de téléphone invalide'), { status: 400 });
  const { rows: [t] } = await db.query(`select t.id, t.code, t.sold_at, t.first_used_at, t.disabled, t.expired, t.removed_at, t.merged_into, t.redeemed_acct, t.shared_phone, t.client_id, c.phone as owner
      from tickets t left join clients c on c.id=t.client_id where t.id=$1 and t.zone_id=$2`, [ticketId, zoneId]);
  const err = (m, s = 409) => Object.assign(new Error(m), { status: s });
  if (!t) throw err('Code introuvable', 404);
  if (t.shared_phone && t.shared_phone !== tel) throw err(`Ce code a déjà été donné au ${t.shared_phone} : il ne peut pas aller à un autre client.`);
  if (t.owner && t.owner !== tel) throw err('Ce code est déjà dans le compte Mon Wi-Fi d\'un autre client.');
  if (!t.sold_at) throw err('Ce code n\'est pas encore vendu.');
  if (t.disabled || t.expired || t.removed_at || t.merged_into || t.redeemed_acct) throw err('Ce code n\'est plus utilisable.');
  if (t.first_used_at && !t.shared_phone && !t.owner) throw err('Ce code a déjà servi : il ne peut plus être envoyé.');
  const { rows: [cl] } = await db.query('select id from clients where phone=$1', [tel]);
  await db.query(`update tickets set shared_phone=$2, shared_at=coalesce(shared_at, now()), shared_by=coalesce(shared_by, $3), client_id=coalesce(client_id, $4), ${SHARE_LOG} where id=$1`,
    [t.id, tel, String(by || '').slice(0, 80), via === 'app' ? cl?.id || null : null, via]);
  return { ok: true, code: t.code, phone: tel, account: Boolean(cl), again: t.shared_phone === tel };
}
async function claimTicket(clientId, ticketId) {
  if (clientId && ticketId) await db.query(`update tickets set client_id=$1 where id=$2 and client_id is null
      and (shared_phone is null or shared_phone=(select phone from clients where id=$1))
      and not (promo_id is not null and bind_mac is null)`, [clientId, ticketId]).catch(() => {});   // code promo partagé : à tout le monde
}
// Zone du client : celle envoyée par l'application ; sinon celle du routeur par lequel il passe ; sinon la seule zone
// s'il n'y en a qu'une. (Compte créé avec les données mobiles, application jamais ouverte sur le Wi-Fi : avant, le compte
// restait sans zone et n'apparaissait ni dans le tableau de bord ni dans WiFi Pro.)
async function guessZone(ip) {
  const { rows: [w] } = await db.query('select id from zones where router_ips @> to_jsonb($1::text) limit 1', [String(ip || '')]).catch(() => ({ rows: [] }));
  if (w) return w.id;
  const { rows } = await db.query('select id from zones limit 2').catch(() => ({ rows: [] }));
  return rows.length === 1 ? rows[0].id : null;
}
async function idPhone(b, ip) {
  if (!UUID.test(String(b.zone || ''))) b = { ...b, zone: await guessZone(ip) };
  const { rows: [z] } = UUID.test(String(b.zone || '')) ? await db.query('select id, dial_code from zones where id=$1', [b.zone]).catch(() => ({ rows: [] })) : { rows: [] };
  const tel = normalizePhone(b.phone, z?.dial_code || '225');
  if (!tel) throw new Error('Numéro de téléphone invalide');
  return { tel, zone: z?.id || null };
}
const idOut = (c) => ({ id: c.id, phone: c.phone, last_name: c.last_name, first_name: c.first_name });
// ---- Compte rechargeable de chaque client Mon Wi-Fi : créé tout seul (identifiant = son numéro), vide jusqu'à la 1re recharge.
// Un compte déjà créé à la main avec ce numéro devient le sien. Un compte vide n'est pas envoyé au routeur.
async function ensureAccts(clientId) {
  const { rows } = await db.query(`select c.id, c.phone, trim(concat_ws(' ', c.first_name, c.last_name)) as name, c.zone_id, z.dial_code
      from clients c join zones z on z.id=c.zone_id
     where ($1::bigint is null or c.id=$1) and not exists (select 1 from accounts a where a.zone_id=c.zone_id and a.client_id=c.id) order by c.id limit 2000`, [clientId || null]);
  let made = 0;
  for (const c of rows) {
    const local = c.dial_code && c.phone.startsWith(c.dial_code) ? c.phone.slice(c.dial_code.length) : c.phone;
    const { rowCount } = await db.query(`update accounts set client_id=$1, name=coalesce(nullif(name, ''), $5), phone=$4 where id=(select a.id from accounts a
        where a.zone_id=$2 and (a.client_id is null or not exists (select 1 from clients k where k.id=a.client_id))
          and (regexp_replace(coalesce(a.phone, ''), '\\D', '', 'g') in ($3, $4) or (coalesce(a.phone, '')='' and a.login in ($3, $4)))
        order by (a.credit_s > a.used_s) desc, a.id limit 1)`, [c.id, c.zone_id, local, c.phone, c.name]);
    if (rowCount) { made++; continue; }
    for (const login of [local, c.phone]) {
      if (!LOGIN_RE.test(login)) continue;
      const { rowCount: n } = await db.query(`insert into accounts(zone_id, login, password, name, phone, client_id, sync_pending)
          select $1, $2, $3, $4, $5, $6, false where not exists (select 1 from tickets where zone_id=$1 and code=$2) on conflict do nothing`,
        [c.zone_id, login, newPin(), c.name.slice(0, 60), c.phone, c.id]);
      if (n) { made++; break; }
    }
  }
  return made;
}
const ensureAcct = (id) => ensureAccts(id).catch((e) => console.error('compte client', e.message));
// nom ou numéro changé : le compte suit (l'identifiant ne change que s'il n'a jamais servi)
async function followAcct(clientId) {
  await db.query(`update accounts a set name=left(trim(concat_ws(' ', c.first_name, c.last_name)), 60), phone=c.phone from clients c where c.id=$1 and a.client_id=c.id`, [clientId]);
  await db.query('delete from accounts a using clients c where c.id=$1 and a.client_id=c.id and a.credit_s=0 and a.used_s=0 and not a.sync_pending and not exists (select 1 from payments p where p.account_id=a.id) and right(c.phone, length(a.login)) <> a.login', [clientId]);
  await ensureAccts(clientId);
}
const WALLET = `select a.id, a.login, a.disabled, a.expired, a.credit_s > 0 as used, greatest(a.credit_s - a.used_s, 0)::float8 as remaining_s,
    case when a.started_at is not null then ${A_EXPIRES} end as expires_at, (select p.label from pricings p where p.zone_id=a.zone_id and p.profile=a.profile limit 1) as plan`;
const clientAcct = async (zone, id) => (await db.query(`${WALLET} from accounts a where a.zone_id=$1 and a.client_id=$2`, [zone, id])).rows[0] || null;
async function acctSession(accountId, zoneId) {
  const t = crypto.randomBytes(24).toString('hex');
  await db.query("insert into client_sessions(token_hash,kind,ref_id,zone_id,expires_at) values($1,'acct',$2,$3,now()+interval '180 days')", [sha(t), accountId, zoneId]);
  return t;
}
// pas de code à suivre : son compte, s'il a été rechargé
async function followWallet(clientId) {
  const { rows: [a] } = await db.query(`select a.id, a.zone_id from accounts a join clients c on c.id=a.client_id
     where a.client_id=$1 and not a.disabled and not a.expired and a.credit_s > a.used_s order by (a.zone_id=c.zone_id) desc limit 1`, [clientId]).catch(() => ({ rows: [] }));
  return a ? acctSession(a.id, a.zone_id) : null;
}
async function idSession(c, zone) {
  const token = crypto.randomBytes(24).toString('hex');
  await db.query("insert into client_ids(token_hash, client_id, expires_at) values($1,$2,now()+interval '365 days')", [sha(token), c.id]);
  if (zone) await db.query('update clients set zone_id=$2, last_seen_at=now() where id=$1', [c.id, zone]).catch(() => {});
  await ensureAcct(c.id);
  // son code encore valable le plus récent : l'application le suit tout de suite (même sur un nouveau téléphone)
  let follow = null;
  const { rows: [t] } = await db.query(`select id, zone_id from tickets where client_id=$1 and not retire and not disabled and not expired and merged_into is null
     and redeemed_acct is null order by coalesce(first_used_at, sold_at, created_at) desc limit 1`, [c.id]).catch(() => ({ rows: [] }));
  if (t) {
    follow = crypto.randomBytes(24).toString('hex');
    await db.query("insert into client_sessions(token_hash,kind,ref_id,zone_id,expires_at) values($1,'code',$2,$3,now()+interval '180 days')", [sha(follow), t.id, t.zone_id]);
  } else follow = await followWallet(c.id);
  return { id_token: token, client: idOut(c), follow };
}
const idLimiter = limiter(15 * 60_000, 60, 2000);
app.post('/api/client/id/start', idLimiter, async (req, res) => {
  try {
    const { tel } = await idPhone(req.body || {}, req.ip);
    // le prénom n'est jamais renvoyé ici : sinon n'importe qui saurait qui a un compte, et son prénom, à partir d'un numéro
    const { rows: [c] } = await db.query('select 1 from clients where phone=$1', [tel]);
    res.json({ exists: !!c, phone: tel });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/client/id/register', idLimiter, async (req, res) => {
  try {
    const b = req.body || {}, { tel, zone } = await idPhone(b, req.ip);
    const last = cleanName(b.last_name), first = cleanName(b.first_name);
    if (last.length < 2) throw new Error('Entre ton nom');
    if (first.length < 2) throw new Error('Entre ton ou tes prénoms');
    if (!PIN_RE.test(String(b.pin || ''))) throw new Error('Choisis un code de verrouillage à 4 chiffres');
    if (/^(\d)\1{3}$|^(0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210)$/.test(b.pin)) throw new Error('Code trop facile à deviner : choisis-en un autre');
    const { rows: [c] } = await db.query(`insert into clients(phone, last_name, first_name, pin_hash, zone_id, last_seen_at) values($1,$2,$3,$4,$5,now())
       on conflict (phone) do nothing returning *`, [tel, last, first, pinHash(b.pin), zone]);
    if (!c) throw new Error('Ce numéro a déjà un compte : entre ton code de verrouillage');
    await db.query('update tickets set client_id=$1 where client_id is null and shared_phone=$2', [c.id, tel]).catch(() => {});
    if (refCode(b.ref)) await db.query('update clients set ref_rs=(select id from resellers where ref_code=$2 and active and ($3::uuid is null or zone_id=$3)) where id=$1 and ref_rs is null', [c.id, refCode(b.ref), zone]).catch(() => {});
    res.json(await idSession(c, zone));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/client/id/login', idLimiter, async (req, res) => {
  try {
    const b = req.body || {}, { tel, zone } = await idPhone(b, req.ip);
    const { rows: [c] } = await db.query('select * from clients where phone=$1', [tel]);
    if (!c) throw new Error('Aucun compte avec ce numéro');
    const wait = pinWait(c);
    if (wait) return res.status(429).json({ error: `Trop d’erreurs : compte bloqué encore ${wait}. Le gérant peut te donner un nouveau code.` });
    if (!pinOk(String(b.pin || ''), c.pin_hash)) return res.status(403).json({ error: await pinFailed(c.id) });
    await db.query('update clients set pin_fails=0, pin_lock_until=null where id=$1 and pin_fails > 0', [c.id]);
    res.json(await idSession(c, zone));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// déverrouillage après une pause : 5 erreurs et la session est fermée (il faut se reconnecter)
app.post('/api/client/id/unlock', idLimiter, async (req, res) => {
  const c = await idAuth(req); if (!c) return res.status(401).json({ error: 'Session expirée : reconnecte-toi' });
  const { rows: [x] } = await db.query('select id, pin_hash, pin_fails, pin_lock_until from clients where id=$1', [c.id]);
  if (pinWait(x)) { await db.query('delete from client_ids where token_hash=$1', [sha(req.get('X-Client'))]); return res.status(401).json({ error: 'Trop d’erreurs : reconnecte-toi avec ton numéro plus tard.' }); }
  if (pinOk(String(req.body?.pin || ''), x.pin_hash)) {
    await db.query('update clients set pin_fails=0, pin_lock_until=null where id=$1 and pin_fails > 0', [c.id]);
    return res.json({ ok: true, client: idOut(c) });
  }
  const msg = await pinFailed(c.id);
  const { rows: [y] } = await db.query('select pin_lock_until from clients where id=$1', [c.id]);
  if (y?.pin_lock_until) { await db.query('delete from client_ids where token_hash=$1', [sha(req.get('X-Client'))]); return res.status(401).json({ error: msg }); }
  res.status(403).json({ error: msg });
});
// Compte connecté sans code suivi : un code envoyé par le gérant (ou acheté ailleurs) est repris tout de suite
app.post('/api/client/id/follow', limiter(60_000, 20, 2000), async (req, res) => {
  const c = await idAuth(req); if (!c) return res.status(401).json({ error: 'Session expirée : reconnecte-toi' });
  await db.query('update tickets set client_id=$1 where client_id is null and shared_phone=$2', [c.id, c.phone]).catch(() => {});
  const { rows: [t] } = await db.query(`select id, zone_id from tickets where client_id=$1 and not retire and not disabled and not expired and merged_into is null
     and redeemed_acct is null order by coalesce(first_used_at, sold_at, created_at) desc limit 1`, [c.id]).catch(() => ({ rows: [] }));
  if (!t) return res.json({ follow: await followWallet(c.id), kind: 'acct' });
  const follow = crypto.randomBytes(24).toString('hex');
  await db.query("insert into client_sessions(token_hash,kind,ref_id,zone_id,expires_at) values($1,'code',$2,$3,now()+interval '180 days')", [sha(follow), t.id, t.zone_id]);
  res.json({ follow });
});
// Ouvrir son compte rechargeable (pour voir son temps, le recharger, s'y connecter)
app.post('/api/client/id/acct', limiter(60_000, 20, 2000), async (req, res) => {
  const c = await idAuth(req); if (!c) return res.status(401).json({ error: 'Session expirée : reconnecte-toi' });
  await ensureAcct(c.id);
  const { rows: [a] } = await db.query('select a.id, a.zone_id from accounts a where a.client_id=$1 order by (a.zone_id is not distinct from $2) desc, a.id limit 1', [c.id, c.zone_id]);
  if (!a) return res.status(404).json({ error: 'Ouvre d’abord Mon Wi-Fi sur le Wi-Fi de la zone : ton compte sera créé.' });
  res.json({ token: await acctSession(a.id, a.zone_id) });
});
app.get('/api/client/id/me', async (req, res) => {
  const c = await idAuth(req); if (!c) return res.status(401).json({ error: 'Session expirée : reconnecte-toi' });
  res.json({ client: idOut(c) });
});
app.post('/api/client/id/pin', idLimiter, async (req, res) => {
  const c = await idAuth(req); if (!c) return res.status(401).json({ error: 'Session expirée : reconnecte-toi' });
  const { rows: [x] } = await db.query('select id, pin_hash, pin_fails, pin_lock_until from clients where id=$1', [c.id]);
  const wait = pinWait(x);
  if (wait) return res.status(429).json({ error: `Trop d’erreurs : réessaie dans ${wait}.` });
  if (!pinOk(String(req.body?.old || ''), x.pin_hash)) return res.status(403).json({ error: 'Ancien code faux. ' + await pinFailed(c.id) });
  if (/^(\d)\1{3}$|^(0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210)$/.test(String(req.body?.pin || ''))) return res.status(400).json({ error: 'Code trop facile à deviner : choisis-en un autre' });
  if (!PIN_RE.test(String(req.body?.pin || ''))) return res.status(400).json({ error: 'Le nouveau code doit avoir 4 chiffres' });
  await db.query('update clients set pin_hash=$2 where id=$1', [c.id, pinHash(req.body.pin)]);
  res.json({ ok: true });
});
app.patch('/api/client/id/me', async (req, res) => {
  const c = await idAuth(req); if (!c) return res.status(401).json({ error: 'Session expirée : reconnecte-toi' });
  const last = cleanName(req.body?.last_name), first = cleanName(req.body?.first_name);
  if (last.length < 2 || first.length < 2) return res.status(400).json({ error: 'Entre ton nom et tes prénoms' });
  await db.query('update clients set last_name=$2, first_name=$3 where id=$1', [c.id, last, first]);
  await followAcct(c.id).catch((e) => console.error('compte client', e.message));
  res.json({ ok: true, client: { ...idOut(c), last_name: last, first_name: first } });
});
app.post('/api/client/id/logout', async (req, res) => {
  const tok = String(req.get('X-Client') || '');
  if (/^[a-f0-9]{48}$/.test(tok)) await db.query('delete from client_ids where token_hash=$1', [sha(tok)]).catch(() => {});
  res.json({ ok: true });
});
app.post('/api/client/login', clientLimiter, async (req, res) => {
  try {
    const b = req.body || {};
    let kind, row;
    if (b.code !== undefined) {
      const code = String(b.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length < 4) throw new Error('Entre ton code');
      if (lockedOut('clc:' + devKey(req), devKey(req).startsWith('zip:') ? 300 : 15)) return res.status(429).json({ error: 'Trop d\'essais : réessaie dans 30 minutes.' });
      ({ rows: [row] } = await db.query('select id, zone_id from tickets where code=$1 and not retire order by id desc limit 1', [code]));
      if (!row) { failed('clc:' + devKey(req)); throw new Error('Code introuvable : vérifie-le (lettres et chiffres)'); }
      kind = 'code';
    } else {
      const login = String(b.login || '').trim().toLowerCase(), pw = String(b.password || '').trim();
      if (!login || !pw) throw new Error('Entre ton identifiant et ton mot de passe');
      if (lockedOut('cla:' + login, ACC_MAX)) return res.status(429).json({ error: 'Trop d\'essais : compte bloqué 30 minutes. Contacte le service client si besoin.' });
      const { rows } = await db.query(`select id, zone_id, password from accounts where lower(login)=$1 order by last_seen_at desc nulls last`, [login]);
      row = rows.find((a) => safeEq(a.password, pw) && (!b.zone || a.zone_id === b.zone)) || rows.find((a) => safeEq(a.password, pw));
      if (!row) { failed('cla:' + login); throw new Error('Identifiant ou mot de passe incorrect'); }
      kind = 'acct';
    }
    const token = crypto.randomBytes(24).toString('hex');
    if (kind === 'code') { const me = await idAuth(req); if (me) await claimTicket(me.id, row.id); }
    await db.query("insert into client_sessions(token_hash,kind,ref_id,zone_id,expires_at) values($1,$2,$3,$4,now()+interval '180 days')", [sha(token), kind, row.id, row.zone_id]);
    await db.query('delete from client_sessions where expires_at < now()').catch(() => {});
    res.json({ token, kind });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/client/logout', async (req, res) => {
  const tok = (req.get('Authorization') || '').replace(/^Bearer /, '');
  if (tok) await db.query('delete from client_sessions where token_hash=$1', [sha(tok)]).catch(() => {});
  res.json({ ok: true });
});
// Tout ce que l'application affiche : zone, compte ou code, connexion en cours, conso des 7 derniers jours, recharges
app.get('/api/client/me', async (req, res) => {
  const s = await clientAuth(req, res); if (!s) return;
  try {
    // compte client encore sans zone : il prend celle du code qu'il utilise
    if (/^[a-f0-9]{48}$/.test(String(req.get('X-Client') || ''))) await db.query('update clients set zone_id=$2 where zone_id is null and id=(select client_id from client_ids where token_hash=$1)', [sha(req.get('X-Client')), s.zone_id]).catch(() => {});
    const { rows: [z] } = await db.query(`select z.id, z.name, z.locality, z.support_phone, z.dial_code, z.country, z.portal, z.pay_ops, z.wave_link, z.pay_nums, rs.sessions, rs.reported_at
        from zones z left join router_status rs on rs.zone_id=z.id where z.id=$1`, [s.zone_id]);
    if (!z) return res.status(401).json({ error: 'Zone inconnue : reconnecte-toi' });
    const live = (user) => (z.reported_at && Date.now() - new Date(z.reported_at) < 10 * 60_000 ? (z.sessions || []) : [])
      .filter((x) => String(x.user).toUpperCase() === String(user).toUpperCase())
      .map((x) => ({ up: x.up, dl: x.dl, ul: x.ul, left: x.left, dt: x.dt, db: x.db, host: x.host }));
    const p = z.portal || {};
    const zone = { id: z.id, name: z.name, locality: z.locality, support_phone: z.support_phone, dial_code: z.dial_code,
      color: p.color || null, accent: p.accent || null, logo: logoUrl(z.id, p.logo), tagline: p.tagline || null, pay: clientPay(z) };
    let me, login;
    if (s.kind === 'acct') {
      const { rows: [a] } = await db.query(`
        select a.login, a.password as hs_pw, a.name, a.phone, a.disabled, a.expired, a.started_at, a.last_seen_at, ${A_VALIDITY} as validity_s,
               case when a.started_at is not null then ${A_EXPIRES} end as expires_at,
               a.credit_s::float8 as credit_s, a.used_s::float8 as used_s, greatest(a.credit_s - a.used_s, 0)::float8 as remaining_s,
               case when a.started_at is not null then ${A_DATA} else 0 end::float8 as data_b, a.ext_s, a.ext_at,
               p.label as plan, p.uptime as plan_uptime, p.rate_down_k, p.ext_min_mb, p.ext_h
          from accounts a left join pricings p on p.zone_id=a.zone_id and p.profile=a.profile and not p.archived
         where a.id=$1`, [s.ref_id]);
      if (!a) return res.status(401).json({ error: 'Compte supprimé : contacte le service client' });
      const { rows: pays } = await db.query(`select * from (
           select y.completed_at, y.pricing_label || coalesce(' (code ' || t.code || ')', '') as label, y.amount, y.method
             from payments y left join tickets t on t.id=y.ticket_id where y.account_id=$1 and y.status='success'
           union all
           select t.redeemed_at, p.label || ' (code ' || t.code || ')', null, 'CODE' from tickets t join pricings p on p.id=t.pricing_id where t.redeemed_acct=$1
             and not exists (select 1 from payments y where y.ticket_id=t.id and y.account_id=$1)
         ) x order by completed_at desc limit 10`, [s.ref_id]);
      me = { kind: 'acct', ...a, plan_s: a.plan_uptime ? durSec(a.plan_uptime) : null, plan_uptime: undefined, payments: pays };
      login = a.login;
    } else {
      const { rows: [t] } = await db.query(`
        select t.code, t.status, t.disabled, t.expired, t.first_used_at, t.removed_at, coalesce(t.validity_s, p.validity_s) as validity_s, t.limit_s, t.limit_mb,
               case when t.first_used_at is not null then ${T_EXPIRES} end as expires_at, p.label as plan, p.uptime, p.data_mb, p.rate_down_k,
               (select coalesce(sum(u.dl + u.ul), 0) from usage_hourly u where u.zone_id=t.zone_id and u.login=t.code)::float8 as data_b,
               (p.promo and t.bind_mac is null and p.shared_users > 1) as shared
          from tickets t join pricings p on p.id=t.pricing_id where t.id=$1`, [s.ref_id]);
      if (!t) return res.status(401).json({ error: 'Code supprimé : contacte le service client' });
      me = { kind: 'code', ...t, uptime_s: t.limit_s > 0 ? t.limit_s : durSec(t.uptime), data_mb: tMb(t), limit_s: undefined, limit_mb: undefined };
      // code promo partagé : la conso et les appareils des AUTRES personnes ne sont jamais montrés
      if (t.shared) me.data_b = 0;
      login = t.code;
    }
    const tz = TIMEZONES[z.country] || 'Africa/Abidjan';
    const { rows: days } = await db.query(`select to_char(d, 'YYYY-MM-DD') as day, coalesce(sum(u.dl + u.ul), 0)::float8 as b
        from generate_series((now() at time zone '${tz}')::date - 6, (now() at time zone '${tz}')::date, interval '1 day') d
        left join usage_daily u on u.zone_id=$1 and u.login=$2 and u.day=d::date group by d order by d`, [z.id, login]).catch(() => ({ rows: [] }));
    const shared = me.shared === true;
    // son compte rechargeable, montré à côté du code qu'il utilise
    let wallet;
    if (s.kind === 'code' && /^[a-f0-9]{48}$/.test(String(req.get('X-Client') || ''))) {
      const { rows: [w] } = await db.query(`${WALLET} from accounts a join client_ids i on i.client_id=a.client_id where i.token_hash=$1 and i.expires_at > now() and a.zone_id=$2`, [sha(req.get('X-Client')), z.id]);
      if (w) wallet = { ...w, id: undefined };
    }
    res.json({ zone, wallet, me: { ...me, sessions: shared ? [] : live(login), days: shared ? days.map((d) => ({ ...d, b: 0 })) : days } });
  } catch (e) { console.error('client/me', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});
// Ma consommation : données utilisées par heure (24 h), jour (30 j), semaine (12 sem.) ou mois (12 mois), et par code.
// Seulement les codes du client : son compte Wi-Fi, ou le code suivi + les codes rattachés à son compte Mon Wi-Fi.
// Un code promo partagé n'est jamais compté (sa conso est celle de plusieurs personnes).
const USAGE_P = {
  hour: { n: 24, step: '1 hour', table: 'usage_hourly' },
  day: { n: 30, step: '1 day', table: 'usage_daily' },
  week: { n: 12, step: '1 week', table: 'usage_daily' },
  month: { n: 12, step: '1 month', table: 'usage_daily' },
};
app.get('/api/client/usage', limiter(60_000, 40, 4000), async (req, res) => {
  const s = await clientAuth(req, res); if (!s) return;
  try {
    const per = USAGE_P[req.query.p] ? String(req.query.p) : 'day', P = USAGE_P[per];
    const { rows: [z] } = await db.query('select id, country from zones where id=$1', [s.zone_id]);
    if (!z) return res.status(401).json({ error: 'Zone inconnue : reconnecte-toi' });
    const tz = TIMEZONES[z.country] || 'Africa/Abidjan';
    let codes;
    if (s.kind === 'acct') {
      const { rows } = await db.query('select login as code, null::text as label from accounts where id=$1', [s.ref_id]);
      codes = rows;
    } else {
      const me = await idAuth(req).catch(() => null);
      ({ rows: codes } = await db.query(`select t.code, p.label from tickets t join pricings p on p.id=t.pricing_id
          where t.zone_id=$1 and (t.id=$2 or ($3::bigint is not null and t.client_id=$3)) and t.merged_into is null
            and not (p.promo and t.bind_mac is null and p.shared_users > 1)`, [z.id, s.ref_id, me?.id || null]));
    }
    const logins = codes.map((c) => c.code);
    // série : chaque créneau de la période, même vide ; heures et jours comptés à l'heure locale de la zone
    const unit = per === 'hour' ? 'hour' : per;
    const slot = per === 'hour' ? `date_trunc('hour', u.hour at time zone '${tz}')` : `date_trunc('${unit}', u.day::timestamp)`;
    const now = `date_trunc('${unit}', now() at time zone '${tz}')`;
    const { rows: series } = await db.query(`
      with g as (select generate_series(${now} - interval '${P.step}' * ${P.n - 1}, ${now}, interval '${P.step}') as k),
           u as (select ${slot} as k, sum(u.dl)::float8 as dl, sum(u.ul)::float8 as ul from ${P.table} u
                  where u.zone_id=$1 and u.login = any($2::text[]) and ${slot} >= (select min(k) from g) group by 1)
      select to_char(g.k, 'YYYY-MM-DD"T"HH24:MI') as k, coalesce(u.dl, 0) as dl, coalesce(u.ul, 0) as ul from g left join u on u.k=g.k order by g.k`,
      [z.id, logins]);
    const from = series[0]?.k;
    const { rows: by } = logins.length ? await db.query(`
      select u.login as code, sum(u.dl)::float8 as dl, sum(u.ul)::float8 as ul from ${P.table} u
       where u.zone_id=$1 and u.login = any($2::text[]) and ${slot} >= $3::timestamp group by u.login order by sum(u.dl + u.ul) desc`,
      [z.id, logins, from]) : { rows: [] };
    const L = Object.fromEntries(codes.map((c) => [c.code, c.label]));
    const sum = series.reduce((a, x) => ({ dl: a.dl + x.dl, ul: a.ul + x.ul }), { dl: 0, ul: 0 });
    res.set('Cache-Control', 'no-store').json({ p: per, kind: s.kind, series, total: sum,
      by_code: by.filter((x) => x.dl + x.ul > 0).map((x) => ({ ...x, label: L[x.code] || null })) });
  } catch (e) { console.error('client/usage', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});
// Ajouter un code (ticket acheté chez le gérant, un revendeur ou en ligne) à son compte : le forfait du code passe sur le
// compte, et le code est désactivé sur le routeur (il ne peut plus servir seul). Seulement un code jamais utilisé.
const redeemLimit = rateLimit({ windowMs: 15 * 60_000, max: 10, keyGenerator: (req) => 'rd:' + sha((req.get('Authorization') || '').slice(-48)) });
app.post('/api/client/redeem', redeemLimit, async (req, res) => {
  const s = await clientAuth(req, res); if (!s) return;
  if (s.kind !== 'acct') return res.status(400).json({ error: 'Connecte-toi à ton compte pour y ajouter un code.' });
  const code = String(req.body?.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 4 || code.length > 20) return res.status(400).json({ error: 'Entre le code du ticket.' });
  const c = await db.connect();
  try {
    await c.query('begin');
    // code de la zone, vendu (ou ticket papier), jamais utilisé, ni suspendu, ni expiré, ni code promo partagé
    const { rows: [t] } = await c.query(`update tickets set disabled=true, flag_pending=true, flag_batch=null, redeemed_acct=$3, redeemed_at=now(),
          status='sold', sold_at=coalesce(sold_at, now()), note=coalesce(note, 'Ajouté au compte')
        where zone_id=$1 and code=$2 and redeemed_acct is null and first_used_at is null and not disabled and not expired and not retire
          and promo_id is null and (status='sold' or channel='paper')
        returning id, pricing_id`, [s.zone_id, code, s.ref_id]);
    if (!t) {
      const { rows: [x] } = await c.query('select redeemed_acct, first_used_at, disabled, expired from tickets where zone_id=$1 and code=$2', [s.zone_id, code]);
      await c.query('rollback');
      return res.status(400).json({ error: !x ? 'Code inconnu : vérifie les lettres et les chiffres.'
        : x.redeemed_acct ? 'Ce code a déjà été ajouté à un compte.'
        : x.first_used_at ? 'Ce code a déjà été utilisé pour se connecter : il ne peut plus être ajouté à un compte.'
        : x.expired ? 'Ce code a expiré.' : 'Ce code n\'est pas valable.' });
    }
    await creditAccount(c, s.ref_id, t.pricing_id);
    await c.query('commit');
    const { rows: [p] } = await db.query('select label from pricings where id=$1', [t.pricing_id]);
    const { rows: [a] } = await db.query('select greatest(credit_s - used_s, 0)::float8 as remaining_s from accounts where id=$1', [s.ref_id]);
    res.json({ ok: true, label: p.label, remaining_s: a.remaining_s });
  } catch (e) { await c.query('rollback').catch(() => {}); console.error('redeem', e.message); res.status(400).json({ error: 'Ajout impossible, réessaie.' }); }
  finally { c.release(); }
});
// Cumuler les forfaits sur un même code : le temps (et les données) d'un nouveau code jamais utilisé s'ajoutent
// à ce qui reste sur le code suivi par l'application. Le nouveau code est désactivé (il ne peut plus servir seul).
// Ex. 1 h acheté, 30 min utilisées, nouveau code de 1 h ajouté : il reste 1 h 30.
app.post('/api/client/stack', redeemLimit, async (req, res) => {
  const s = await clientAuth(req, res); if (!s) return;
  if (s.kind !== 'code') return res.status(400).json({ error: 'Avec un compte, utilise « Ajouter un code à mon compte ».' });
  const code = String(req.body?.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 4 || code.length > 20) return res.status(400).json({ error: 'Entre le nouveau code.' });
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [cur] } = await c.query(`select t.id, t.code, t.disabled, t.expired, t.retire, t.promo_id, t.removed_at, t.merged_into, t.limit_s, t.limit_mb,
        extract(epoch from now() - t.first_used_at)::int as elapsed, coalesce(t.validity_s, p.validity_s) as validity_s, p.uptime, p.data_mb, p.shared_users, p.promo, p.category
        from tickets t join pricings p on p.id=t.pricing_id where t.id=$1 for update of t`, [s.ref_id]);
    if (!cur || cur.disabled || cur.expired || cur.retire || cur.removed_at || cur.promo_id || cur.merged_into || cur.promo) {
      await c.query('rollback');
      return res.status(400).json({ error: 'Ton code actuel ne peut plus recevoir de temps (expiré ou suspendu) : utilise le nouveau code seul.' });
    }
    if (cur.code === code) { await c.query('rollback'); return res.status(400).json({ error: 'C’est déjà ton code actuel.' }); }
    if (cur.elapsed == null) { await c.query('rollback'); return res.status(400).json({ solo: true, error: 'Ton code actuel n’est pas encore en cours d’utilisation : utilise le nouveau code seul.' }); }
    // un forfait pour d'autres appareils (TV, ordinateur) ou un autre nombre d'appareils ne se cumule pas : il garderait les règles de l'ancien code
    { const { rows: [np] } = await c.query('select p.category, p.shared_users, p.label from tickets t join pricings p on p.id=t.pricing_id where t.zone_id=$1 and t.code=$2', [s.zone_id, code]);
      if (np && (np.category !== cur.category || (np.shared_users || 1) !== (cur.shared_users || 1))) {
        await c.query('rollback');
        return res.status(409).json({ solo: true, error: `« ${np.label} » est fait pour d'autres appareils que ton code actuel : il ne s'ajoute pas, utilise-le seul.` });
      } }
    const { rows: [n] } = await c.query(`update tickets t set disabled=true, flag_pending=true, flag_batch=null, merged_into=$3, merged_at=now(),
          status='sold', sold_at=coalesce(t.sold_at, now()), note=coalesce(t.note, 'Ajouté au code ' || $4::text)
        from pricings p
        where p.id=t.pricing_id and t.zone_id=$1 and t.code=$2 and t.merged_into is null and t.redeemed_acct is null and t.first_used_at is null
          and not t.disabled and not t.expired and not t.retire and t.promo_id is null and (t.status='sold' or t.channel='paper')
        returning t.id, p.label, p.uptime, p.data_mb, p.validity_s`, [s.zone_id, code, cur.id, cur.code]);
    if (!n) {
      const { rows: [x] } = await c.query('select merged_into, redeemed_acct, first_used_at, expired from tickets where zone_id=$1 and code=$2', [s.zone_id, code]);
      await c.query('rollback');
      return res.status(400).json({ error: !x ? 'Code inconnu : vérifie les lettres et les chiffres.'
        : x.merged_into || x.redeemed_acct ? 'Ce code a déjà été ajouté.'
        : x.first_used_at ? 'Ce code a déjà servi pour se connecter : il ne peut plus être ajouté.'
        : x.expired ? 'Ce code a expiré.' : 'Ce code n’est pas valable.' });
    }
    const baseS = cur.limit_s > 0 ? cur.limit_s : durSec(cur.uptime), addS = durSec(n.uptime);
    const baseMb = cur.limit_mb != null ? cur.limit_mb : cur.data_mb;
    const limitS = baseS > 0 && addS > 0 ? baseS + addS : cur.limit_s;
    const limitMb = baseMb > 0 && n.data_mb > 0 ? baseMb + n.data_mb : 0;
    // validité : les délais s'additionnent aussi (1 h valable 1 h + 1 h valable 1 h = 2 h valables 2 h), sinon le temps ajouté serait perdu
    const validity = cur.validity_s && n.validity_s ? cur.validity_s + n.validity_s : cur.validity_s;
    await c.query(`update tickets set limit_s=$2, limit_mb=$3, validity_s=$4, edit_pending=true, flag_pending=true, flag_batch=null where id=$1`,
      [cur.id, limitS || null, limitMb, validity || null]);
    await c.query('commit');
    { const me = await idAuth(req).catch(() => null); if (me) await claimTicket(me.id, cur.id); }
    res.json({ ok: true, code: cur.code, label: n.label, added_s: addS, total_s: limitS || null });
  } catch (e) { await c.query('rollback').catch(() => {}); console.error('stack', e.message); res.status(400).json({ error: 'Ajout impossible, réessaie.' }); }
  finally { c.release(); }
});
// Mes codes : codes achetés avec mon numéro, ajoutés à mon compte ou à mon code, et ceux déjà suivis par l'application
app.get('/api/client/codes', limiter(60_000, 30, 3000), async (req, res) => {
  const s = await clientAuth(req, res); if (!s) return;
  try {
    const extra = String(req.query.c || '').toUpperCase().split(',').map((x) => x.replace(/[^A-Z0-9]/g, '')).filter((x) => x.length >= 4 && x.length <= 20).slice(0, 30);
    let ids = [], acct = null, cur = null;
    if (s.kind === 'acct') acct = s.ref_id; else { cur = s.ref_id; ids = [cur]; }
    // compte Mon Wi-Fi : seulement SES codes (rattachés à son compte). Le code suivi et ceux gardés sur ce téléphone lui sont
    // rattachés s'ils n'appartiennent encore à personne ; un code d'un autre compte n'apparaît jamais.
    const me = await idAuth(req);
    if (me) {
      await claimTicket(me.id, cur);
      await db.query('update tickets set client_id=$1 where client_id is null and shared_phone=$2', [me.id, me.phone]).catch(() => {});
      if (extra.length) await db.query('update tickets set client_id=$1 where client_id is null and (shared_phone is null or shared_phone=$3) and code = any($2::text[]) and not retire and not (promo_id is not null and bind_mac is null)', [me.id, extra, me.phone]).catch(() => {});
    }
    const { rows } = await db.query(`
      with mine as (select id from tickets where ($1::bigint is not null and client_id=$1) or id = any($2::bigint[]) or redeemed_acct=$3
                      or ($1::bigint is null and code = any($4::text[]))),
      linked as (select id from mine union select id from tickets where merged_into in (select id from mine))
      select t.id, t.code, p.label, t.first_used_at, t.last_used_at, t.sold_at, t.merged_at, t.redeemed_at, t.expired, t.disabled, t.removed_at,
             (select coalesce(sum(u.dl + u.ul), 0) from usage_hourly u where u.zone_id=t.zone_id and u.login=t.code)::float8 as data_b,
             (t.redeemed_acct is not null) as in_acct, m.code as merged_code
        from tickets t join pricings p on p.id=t.pricing_id left join tickets m on m.id=t.merged_into
       where t.id in (select id from linked)
       order by coalesce(t.merged_at, t.redeemed_at, t.first_used_at, t.sold_at, t.created_at) desc limit 50`,
      [me?.id || null, ids, acct, extra]);
    res.json({ codes: rows.map((t) => ({
      code: t.code, label: t.label, current: t.id === cur, date: t.merged_at || t.redeemed_at || t.first_used_at || t.sold_at,
      bought: t.sold_at, first: t.first_used_at, last: t.last_used_at, data_b: t.data_b,
      state: t.merged_code ? 'merged' : t.in_acct ? 'acct' : t.expired || t.removed_at ? 'done' : t.disabled ? 'off' : t.first_used_at ? 'used' : 'new',
      into: t.merged_code || undefined,
    })) });
  } catch (e) { console.error('client/codes', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});
// Promos, produits (publicités de la zone, images et vidéos) et forfaits à acheter
const APP_AD_COLS = "id, title, advertiser, 'img:' || left(md5(image), 10) as image, text, link_kind, link, video_v, placement, coalesce(app_seconds, seconds) as seconds, auto_close, weight";
// Images servies à part (et gardées en cache par le téléphone) au lieu d'être recopiées dans chaque réponse de l'application :
// le logo de la zone partait toutes les 15 s avec l'état du code, les images des publicités à chaque ouverture.
const appAds = (rows) => rows.map((a) => ({ ...a, image: `/api/ads/${a.id}/img?v=${String(a.image).slice(4)}` }));
const logoUrl = (zid, logo) => (/^data:image\//.test(String(logo || '')) ? `/api/zones/${zid}/logo?v=${crypto.createHash('md5').update(logo).digest('hex').slice(0, 10)}` : logo || null);
function sendDataImage(res, d) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(String(d || ''));
  if (!m) return res.status(404).end();
  res.set({ 'Content-Type': m[1], 'Cache-Control': 'public, max-age=31536000, immutable', 'Access-Control-Allow-Origin': '*' }).send(Buffer.from(m[2], 'base64'));
}
app.get('/api/zones/:id/logo', async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).end();
  const { rows: [z] } = await db.query("select portal->>'logo' as logo from zones where id=$1", [req.params.id]).catch(() => ({ rows: [] }));
  sendDataImage(res, z?.logo);
});
app.get('/api/ads/:id/img', async (req, res) => {
  if (!/^\d{1,9}$/.test(req.params.id)) return res.status(404).end();
  const { rows: [a] } = await db.query('select image from ads where id=$1', [req.params.id]).catch(() => ({ rows: [] }));
  sendDataImage(res, a?.image);
});
// pub en ligne dans l'application : diffusée sur Mon Wi-Fi, avec sa propre période si le gérant en a mis une, sinon celle du portail
const APP_AD_LIVE = `active and on_app and (case when app_own
    then (app_starts_at is null or app_starts_at <= now()) and (app_ends_at is null or app_ends_at > now())
    else (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now()) end)`;
// Mon Wi-Fi sans connexion (comme le portail) : zone, publicités, promos gratuites. La zone est celle demandée, ou
// reconnue par l'adresse internet du routeur quand le téléphone est sur le Wi-Fi de la zone.
app.get('/api/client/guest', limiter(60_000, 60, 6000), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    let id = UUID.test(String(req.query.zone || '')) ? req.query.zone : null, here = false;
    const { rows: [w] } = await db.query("select id from zones where router_ips @> to_jsonb($1::text) limit 1", [req.ip]).catch(() => ({ rows: [] }));
    if (w) { here = !id || w.id === id; if (!id) id = w.id; }
    if (!id) return res.json({ zone: null });
    const { rows: [z] } = await db.query('select * from zones where id=$1', [id]);
    if (!z) return res.json({ zone: null });
    const p = z.portal || {};
    const { rows: ads } = await db.query(`select ${APP_AD_COLS} from ads
       where zone_id=$1 and ${APP_AD_LIVE} and audience = 'all'
       order by weight desc, id desc limit 20`, [z.id]).catch(() => ({ rows: [] }));
    const { promos } = await withAds(z);
    res.json({ here, zone: { id: z.id, name: z.name, locality: z.locality, support_phone: z.support_phone, dial_code: z.dial_code, trial_min: z.trial_min || 0,
      color: p.color || null, accent: p.accent || null, logo: logoUrl(z.id, p.logo), tagline: p.tagline || null, pay: clientPay(z) }, ads: appAds(ads), promos });
  } catch (e) { console.error('guest', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});
app.get('/api/client/feed', async (req, res) => {
  const s = await clientAuth(req, res); if (!s) return;
  const [{ rows: ads }, { rows: offers }] = await Promise.all([
    db.query(`select ${APP_AD_COLS} from ads
       where zone_id=$1 and ${APP_AD_LIVE} and audience <> 'trial'
       order by weight desc, id desc limit 20`, [s.zone_id]).catch(() => ({ rows: [] })),
    db.query(`select p.id, p.label, p.price, p.category, p.uptime, p.rate_down_k, p.shared_users, p.data_mb, p.validity_s, p.ext_min_mb, p.ext_h, p.pay_links,
        (select count(*) from tickets t where t.pricing_id=p.id and t.status='free' and t.channel='online' and not t.disabled)::int as stock
        from pricings p where p.zone_id=$1 and p.active and not p.promo and not p.archived order by p.sort, p.price`, [s.zone_id]),
  ]);
  // promos gratuites en cours (Tableau de bord > Promos), comme sur la page Wi-Fi
  const { promos } = await withAds({ id: s.zone_id }).catch(() => ({ promos: [] }));
  const { rows: news } = await db.query('select id, body, created_at from client_news where zone_id=$1 and active and ends_at > now() order by created_at desc limit 3', [s.zone_id]).catch(() => ({ rows: [] }));
  res.json({ ads: appAds(ads), promos, news, offers: offers.map((o) => ({ ...o, available: s.kind === 'acct' || o.stock > 0, stock: undefined, pay_links: undefined, links: linkFlags(o.pay_links) })) });
});

// ============================================================ ESPACE REVENDEUR
// Le revendeur se connecte sur /revendeur.html avec son identifiant + mot de passe. Il ne voit que SA zone.
// Chaque vente débite son solde du prix moins sa commission ; il encaisse le prix complet auprès du client.
const hashPw = (pw, salt = crypto.randomBytes(12).toString('hex')) => salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex');
const checkPw = (pw, stored) => { const [salt] = String(stored).split(':'); return safeEq(hashPw(pw, salt), stored); };
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const costOf = (price, pct) => price - Math.round(price * Number(pct) / 100);   // ce que paie le revendeur
// Au-dessus du vendeur : son parent (grossiste ou gérant) et, s'il existe, le parent de celui-ci (le gérant de la zone).
async function upline(c, me) {
  let parent = null, top = null;
  if (me.parent_id) {
    ({ rows: [parent] } = await c.query('select id, name, active, perms, commission_pct, parent_id, is_manager from resellers where id=$1 for update', [me.parent_id]));
    if (parent?.parent_id) ({ rows: [top] } = await c.query('select id, name, active, commission_pct, is_manager from resellers where id=$1 for update', [parent.parent_id]));
  }
  return { parent, top };
}
// Partage d'une vente : le vendeur garde sa commission ; chaque niveau au-dessus garde la différence avec le niveau en dessous.
// Ex. gérant 20 %, grossiste 10 %, revendeur 5 % : sur 1 000 F -> revendeur 50, grossiste 50, gérant 100.
// Un gérant suspendu ne touche plus rien (le propriétaire garde sa part) ; son équipe peut continuer à vendre.
function shares(price, me, parent, top) {
  const cost = costOf(price, me.commission_pct);
  const pCost = parent ? costOf(price, parent.commission_pct) : cost;
  const pShare = parent && parent.active ? Math.max(0, cost - pCost) : 0;
  const tShare = parent && top && top.active ? Math.max(0, pCost - costOf(price, top.commission_pct)) : 0;
  return { cost, commission: price - cost, pShare, tShare };
}
async function creditShare(c, id, amount, payId, note, at) {
  if (!(amount > 0)) return;
  const { rows: [b] } = await c.query('update resellers set balance=balance+$2 where id=$1 returning balance', [id, amount]);
  await c.query(`insert into reseller_moves(reseller_id,kind,amount,balance_after,payment_id,note,created_at) values($1,'commission',$2,$3,$4,$5,coalesce($6::timestamptz, now()))`,
    [id, amount, b.balance, payId, note, at || null]);
}
// Plus petite commission possible pour un vendeur : celle de ses propres vendeurs
async function pctFloor(id) {
  const { rows: [x] } = await db.query('select coalesce(max(commission_pct), 0)::float8 as m from resellers where parent_id=$1', [id]);
  return Number(x.m);
}

app.post('/api/reseller/login', rateLimit({ windowMs: 15 * 60_000, max: 20 }), async (req, res) => {
  const login = String(req.body?.login || '').trim().toLowerCase();
  if (lockedOut('rs:' + login)) return res.status(429).json({ error: 'Trop d\'essais : compte bloqué 30 minutes. Contacte le gérant si besoin.' });
  const { rows: [r] } = await db.query('select * from resellers where login=$1', [login]).catch(() => ({ rows: [] }));
  if (!r || !checkPw(req.body?.password || '', r.pass_hash)) { failed('rs:' + login); return res.status(401).json({ error: 'Identifiant ou mot de passe incorrect' }); }
  if (!r.active) return res.status(403).json({ error: 'Compte revendeur suspendu : contacte le gérant' });
  const token = crypto.randomBytes(24).toString('hex');
  await db.query("insert into reseller_sessions(token_hash,reseller_id,expires_at) values($1,$2,now()+interval '30 days')", [sha(token), r.id]);
  await db.query("delete from reseller_sessions where expires_at < now()");
  res.json({ token });
});

// ---- Droits d'un revendeur. Par défaut : vendre, recharger, voir ses statistiques et ses codes.
const RS_DEFAULT = { sell: true, recharge: true, create_accounts: false, stats: true, codes: true, suspend: false, phones: true, subs: false, messages: false, payments: false, purchases: false,
  pricings: null, daily_limit: 0, overdraft: 0 };
const rsPerms = (r) => ({ ...RS_DEFAULT, ...(r?.perms || {}) });
function cleanPerms(p) {
  const o = {};
  for (const k of ['sell', 'recharge', 'create_accounts', 'stats', 'codes', 'suspend', 'phones', 'subs', 'messages', 'payments', 'purchases']) if (p[k] !== undefined) o[k] = Boolean(p[k]);
  if (p.pricings !== undefined) {
    if (p.pricings === null) o.pricings = null;
    else if (Array.isArray(p.pricings) && p.pricings.every((x) => Number.isInteger(Number(x)))) o.pricings = [...new Set(p.pricings.map(Number))].slice(0, 50);
    else throw new Error('Forfaits autorisés invalides');
  }
  for (const k of ['daily_limit', 'overdraft']) if (p[k] !== undefined) {
    const n = Math.round(Number(p[k] || 0));
    if (!Number.isInteger(n) || n < 0 || n > 10_000_000) throw new Error(k === 'daily_limit' ? 'Plafond par jour invalide' : 'Découvert invalide');
    o[k] = n;
  }
  return o;
}
// Droits réels d'un détaillant : les siens, plafonnés par ceux de son grossiste (jamais de détaillants à lui)
function capPerms(child, parent) {
  const c = rsPerms(child), p = rsPerms(parent), o = { ...c, subs: Boolean(c.subs && parent.is_manager) };
  for (const k of ['sell', 'recharge', 'create_accounts', 'stats', 'codes', 'suspend', 'phones']) o[k] = c[k] && p[k];
  if (p.pricings) o.pricings = (c.pricings || p.pricings).filter((x) => p.pricings.includes(x));
  return o;
}
const maskPhone = (p) => (p ? String(p).replace(/^(\d*?)(\d{2})\d{4}(\d{2})$/, '$1$2••••$3') : p);

// Ventes qui rapportent à un vendeur : les siennes, et celles de son équipe ou de la zone (gérant) sur lesquelles il touche une part.
// « Gagné » = sa commission sur ses ventes, sa part sur les autres. Les jours suivent l'heure de la zone (minuit à minuit).
const rsTz = (r) => TIMEZONES[r.country] || 'Africa/Abidjan';
// Origine d'une vente : le gérant lui-même, un revendeur, le propriétaire (comptoir, ticket papier), ou le client lui-même
// (portail captif du Wi-Fi, application Mon Wi-Fi, site smartconnection.app). y = payments.
const ORIGIN = (y) => `(case when ${y}.reseller_id is not null then (case when (select is_manager from resellers o where o.id=${y}.reseller_id) then 'gerant' else 'revendeur' end)
  when ${y}.method='PAPIER' then 'papier' when ${y}.method in ('ESPECES','MOMO_DIRECT') then 'direct'
  when ${y}.client_id is not null then 'monwifi' when ${y}.mac is not null or ${y}.login_url is not null then 'portail' else 'site' end)`;
const RS_MINE = `(y.reseller_id=$1 or exists(select 1 from reseller_moves m where m.payment_id=y.id and m.reseller_id=$1 and m.kind in ('commission','zone','apport')))`;
const RS_EARN = `(case when y.reseller_id=$1 then coalesce(y.commission,0) else coalesce((select sum(m.amount) from reseller_moves m where m.payment_id=y.id and m.reseller_id=$1 and m.kind in ('commission','zone','apport')),0) end)`;
const rsSince = (r, days) => `(y.completed_at at time zone '${rsTz(r)}')::date > (now() at time zone '${rsTz(r)}')::date - ${Math.max(1, parseInt(days, 10) || 1)}`;
async function reseller(req, res, next) {
  const tok = (req.get('Authorization') || '').replace(/^Bearer /, '');
  const { rows: [r] } = tok ? await db.query(`
    select r.*, z.name as zone_name, z.locality, z.dial_code, z.country from reseller_sessions s
      join resellers r on r.id=s.reseller_id join zones z on z.id=r.zone_id
     where s.token_hash=$1 and s.expires_at > now()`, [sha(tok)]).catch(() => ({ rows: [] })) : { rows: [] };
  if (!r) return res.status(401).json({ error: 'Session expirée : reconnecte-toi' });
  if (!r.active) return res.status(403).json({ error: 'Compte revendeur suspendu : contacte le gérant' });
  if (r.parent_id) {
    const { rows: [p] } = await db.query('select id, name, active, perms, commission_pct, is_manager from resellers where id=$1', [r.parent_id]);
    if (p && !p.active && !p.is_manager) return res.status(403).json({ error: 'Ton grossiste est suspendu : contacte-le.' });
    if (p) { r.parent = p; r.perms = capPerms(r, p); }
  }
  req.rs = r;
  db.query('update resellers set last_seen_at=now() where id=$1', [r.id]).catch(() => {});
  next();
}
app.use('/api/reseller', (req, res, next) => (req.path === '/login' ? next() : reseller(req, res, next)));
app.use('/api/reseller', (req, res, next) => journalHook('reseller')(req, res, next));   // historique (fonction définie plus bas)
// Refus propre quand le gérant n'a pas donné le droit
const needPerm = (k, msg) => (req, res, next) => (rsPerms(req.rs)[k] ? next() : res.status(403).json({ error: msg || "Le gérant ne t'a pas donné ce droit." }));

// Paiements Wave à vérifier : revendeurs autorisés par le gérant (droit « payments »)
const wavePerm = needPerm('payments', "Le gérant ne t'a pas confié la vérification des paiements Wave.");
app.get('/api/reseller/wave', wavePerm, async (req, res) => res.json(await WAVE.list(req.rs.zone_id, req.query.all)));
app.post('/api/reseller/wave/:id', wavePerm, async (req, res) => {
  try { res.json(await WAVE.review(req.rs.zone_id, req.params.id, req.body || {}, req.rs.name)); } catch (e) { res.status(400).json({ error: e.message }); }
});
// Envoyer un code vendu dans la conversation Mon Wi-Fi du client
app.post('/api/reseller/support/send-code', rateLimit({ windowMs: 60_000, max: 20 }), async (req, res) => {
  try {
    const b = { ...(req.body || {}) };
    if (b.thread && !rsPerms(req.rs).messages) delete b.thread;
    res.json(await SUP.sendCode(req.rs.zone_id, b, req.rs.name, req.rs.id));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Messages des clients : seulement les revendeurs que le gérant a choisis (droit « messages »), pour leur zone
const supPerm = needPerm('messages', "Le gérant ne t'a pas confié les messages des clients.");
app.get('/api/reseller/support', supPerm, async (req, res) => {
  const out = await SUP.listWait(req, req.rs.zone_id); if (!out) return;
  if (!rsPerms(req.rs).phones) out.list.forEach((t) => { t.phone = maskPhone(t.phone); t.mac = null; });
  res.json(out);
});
app.post('/api/reseller/support/open', supPerm, async (req, res) => { try { res.json(await SUP.open(req.rs.zone_id, req.body?.client)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.get('/api/reseller/support/:id', supPerm, async (req, res) => {
  const r = await SUP.getWait(req, req.rs.zone_id, req.params.id, rsPerms(req.rs).phones); if (r === undefined) return; r ? res.json(r) : supNF(res);
});
app.post('/api/reseller/support/:id/typing', supPerm, async (req, res) => ((await SUP.typing(req.rs.zone_id, req.params.id, req.rs.name)) ? res.json({ ok: true }) : supNF(res)));
app.post('/api/reseller/support/:id/sell', supPerm, async (req, res) => {
  try {
    const { rows: [t] } = await db.query('select id, phone from support_threads where id=$1 and zone_id=$2', [req.params.id, req.rs.zone_id]).catch(() => ({ rows: [] }));
    if (!t) return res.status(404).json({ error: 'Conversation inconnue' });
    const sale = await resellerSale(req.rs, req.body?.pricingId, { phone: t.phone || undefined });
    await SUP.sendCode(req.rs.zone_id, { thread: t.id, code: sale.code }, req.rs.name, req.rs.id);
    res.json(sale);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
const phonePerm = needPerm('phones', "Le gérant ne t'a pas donné le droit de voir les numéros des clients.");
app.get('/api/reseller/clients', phonePerm, async (req, res) => res.set('Cache-Control', 'no-store').json({ list: await zoneClients(req.rs.zone_id, req.query.q) }));
app.get('/api/reseller/clients/:id', phonePerm, async (req, res) => (/^\d+$/.test(req.params.id) ? res.json({ codes: await clientCodes(req.rs.zone_id, req.params.id), account: await clientAcct(req.rs.zone_id, req.params.id) }) : res.status(400).json({ error: 'Requête invalide' })));
app.post('/api/reseller/support/:id/payreq', supPerm, async (req, res) => {
  try { (await supPayReq(req.rs.zone_id, req.params.id, req.body?.pricingId, req.rs.name)) ? res.json({ ok: true }) : supNF(res); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/reseller/support/:id/upload', supPerm, async (req, res) => {
  try { (await supStaffUpload(req.rs.zone_id, req.params.id, req.rs.name, req.body)) ? res.json({ ok: true }) : supNF(res); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/reseller/support/:id/reply', supPerm, async (req, res) => {
  try { (await SUP.reply(req.rs.zone_id, req.params.id, req.body?.body, req.rs.name)) ? res.json({ ok: true }) : supNF(res); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.patch('/api/reseller/support/:id', supPerm, async (req, res) => ((await SUP.close(req.rs.zone_id, req.params.id, req.body?.closed)) ? res.json({ ok: true }) : supNF(res)));

app.get('/api/reseller/me', async (req, res) => {
  const r = req.rs;
  const [{ rows: offers }, { rows: [day] }, { rows: recent }, { rows: [team] }] = await Promise.all([
    db.query(`select p.id, p.label, p.price, p.uptime, p.category, p.data_mb,
                (select count(*) from tickets t where t.pricing_id=p.id and t.status='free' and t.channel='online' and not t.disabled)::int as stock
                from pricings p where p.zone_id=$1 and p.active order by p.sort, p.price`, [r.zone_id]),
    db.query(`select count(*)::int as n, coalesce(sum(amount),0)::int as gross, coalesce(sum(commission) filter (where y.reseller_id=$1),0)::int as earned
                from payments y where ${RS_MINE} and y.status='success' and ${rsSince(r, 1)}`, [r.id]),
    db.query(`select y.completed_at, y.pricing_label as label, y.amount, y.commission, y.phone, t.code, a.login as account
                from payments y left join tickets t on t.id=y.ticket_id left join accounts a on a.id=y.account_id
               where y.reseller_id=$1 and y.status='success' order by y.completed_at desc limit 30`, [r.id]),
    db.query(`select coalesce(sum(amount) filter (where kind='commission'),0)::int as team, coalesce(sum(amount) filter (where kind='zone'),0)::int as zone,
                coalesce(sum(amount) filter (where kind='apport'),0)::int as apport, count(*) filter (where kind='apport')::int as apports
                from reseller_moves where reseller_id=$1 and kind in ('commission','zone','apport') and (created_at at time zone '${rsTz(r)}')::date = (now() at time zone '${rsTz(r)}')::date`, [r.id]),
  ]);
  const ref_code = await rsRefCode(r.id).catch(() => null);
  const perms = rsPerms(r);
  const allowed = (o) => !perms.pricings || perms.pricings.includes(o.id);
  res.json({ name: r.name, zone: r.zone_name, locality: r.locality, dial: r.dial_code, balance: r.balance, commission_pct: Number(r.commission_pct),
    level: r.is_manager ? 0 : (!r.parent_id || r.parent?.is_manager) ? 1 : 2, manager: r.is_manager, parent: r.parent?.name || null,
    parent_manager: Boolean(r.parent?.is_manager), perms, today_shares: team, ref_code, zone_id: r.zone_id, wave_sell: canWaveSell(r), wave_payer: r.wave_number || null, offers: offers.filter(allowed).map((o) => ({ ...o, cost: costOf(o.price, r.commission_pct) })), today: day,
    recent: recent.map((h) => ({ ...h, phone: perms.phones ? h.phone : maskPhone(h.phone) })) });
});

// Vente d'un code (ou recharge d'un compte) par le revendeur : tout ou rien, dans une seule transaction
async function resellerSale(r, pricingId, { phone, accountLogin }) {
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [me] } = await c.query('select balance, commission_pct, active, perms, parent_id, is_manager from resellers where id=$1 for update', [r.id]);
    if (!me?.active) throw new Error('Compte revendeur suspendu');
    const { parent, top } = await upline(c, me);
    if (parent && !parent.active && !parent.is_manager) throw new Error('Ton grossiste est suspendu : contacte-le.');
    const perms = parent ? capPerms(me, parent) : rsPerms(me);
    if (accountLogin ? !perms.recharge : !perms.sell) throw new Error(accountLogin ? "Le gérant ne t'autorise pas à recharger des comptes." : "Le gérant ne t'autorise pas à vendre des codes.");
    const { rows: [p] } = await c.query('select * from pricings where id=$1 and zone_id=$2 and active', [pricingId, r.zone_id]);
    if (!p) throw new Error('Forfait inconnu');
    if (perms.pricings && !perms.pricings.includes(p.id)) throw new Error(`Le forfait « ${p.label} » ne fait pas partie de ceux que tu peux vendre.`);
    if (perms.daily_limit > 0) {
      const { rows: [d] } = await c.query(`select coalesce(sum(amount),0)::int as n from payments
        where reseller_id=$1 and status='success' and completed_at::date = now()::date`, [r.id]);
      if (d.n + p.price > perms.daily_limit) throw new Error(`Plafond du jour atteint : ${d.n} F déjà vendus sur ${perms.daily_limit} F autorisés. Contacte le gérant.`);
    }
    const { cost, commission, pShare, tShare } = shares(p.price, me, parent, top);
    if (me.balance + perms.overdraft < cost) throw new Error(`Solde insuffisant : il faut ${cost} F, tu as ${me.balance} F${perms.overdraft ? ` (+ ${perms.overdraft} F de découvert)` : ''}. Demande au gérant de recharger ton solde.`);
    let tel = '';
    if (String(phone || '').replace(/\D/g, '')) { tel = normalizePhone(phone, r.dial_code); if (!tel) throw new Error('Numéro du client invalide'); }
    let account = null;
    if (accountLogin) {
      ({ rows: [account] } = await c.query('select id, login from accounts where zone_id=$1 and login=$2', [r.zone_id, String(accountLogin).trim().toLowerCase()]));
      if (!account) throw new Error('Compte client introuvable dans ta zone');
    }
    // Parts du grossiste et du gérant : différences de commission, créditées sur leur solde
    const { rows: [pay] } = await c.query(
      `insert into payments(zone_id,pricing_id,pricing_label,amount,phone,reseller_id,commission,account_id,parent_commission,mgr_commission)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [r.zone_id, p.id, (account ? 'Recharge ' : '') + p.label, p.price, tel, r.id, commission, account?.id || null, pShare, tShare]);
    let code = null;
    if (account) await creditPayment(pay.id, 'REVENDEUR', c);
    else {
      ({ rows: [{ code }] } = await c.query('select assign_ticket($1,$2) as code', [pay.id, 'REVENDEUR']));
      if (!code) throw new Error(`Plus aucun code « ${p.label} » disponible pour l'instant. Réessaie dans 2 minutes.`);
    }
    const { rows: [b] } = await c.query('update resellers set balance=balance-$2 where id=$1 returning balance', [r.id, cost]);
    await c.query(`insert into reseller_moves(reseller_id,kind,amount,balance_after,payment_id,note) values($1,$2,$3,$4,$5,$6)`,
      [r.id, account ? 'recharge' : 'vente', -cost, b.balance, pay.id, (account ? account.login + ' · ' : '') + p.label]);
    await creditShare(c, parent?.id, pShare, pay.id, `vente de ${r.name} · ${p.label}`);
    await creditShare(c, top?.id, tShare, pay.id, `vente de ${r.name} (équipe de ${parent?.name}) · ${p.label}`);
    await c.query('commit');
    return { code, account: account?.login || null, label: p.label, price: p.price, cost, commission, balance: b.balance, pid: pay.id };
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; }
  finally { c.release(); }
}
// ---- Vente payée par Wave (gérant, grossistes) : pas besoin de solde. Le vendeur paie SON prix (prix − sa commission)
// sur le Wave de la zone ; le paiement est reconnu tout seul (Wave Business) ou validé par le propriétaire, puis le code s'affiche.
const canWaveSell = (r) => Boolean(r.is_manager || rsPerms(r).subs);
async function sellerWaveShares(payId) {
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [y] } = await c.query(`update payments set shares_at=now() where id=$1 and shares_at is null and reseller_id is not null
        returning reseller_id, parent_commission, mgr_commission, pricing_label`, [payId]);
    if (y) {
      const { rows: [me] } = await c.query('select id, name, parent_id from resellers where id=$1', [y.reseller_id]);
      const { parent, top } = await upline(c, me);
      await creditShare(c, parent?.id, y.parent_commission, payId, `vente de ${me.name} (payée par Wave) · ${y.pricing_label}`);
      await creditShare(c, top?.id, y.mgr_commission, payId, `vente de ${me.name} (équipe de ${parent?.name}, payée par Wave) · ${y.pricing_label}`);
    }
    await c.query('commit');
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; }
  finally { c.release(); }
}
app.post('/api/reseller/sell-wave', rateLimit({ windowMs: 60_000, max: 10 }), async (req, res) => {
  const c = await db.connect();
  try {
    const r = req.rs, b = req.body || {}, perms = rsPerms(r);
    if (!canWaveSell(r)) throw new Error('Le paiement par Wave est réservé au gérant et aux grossistes.');
    if (!perms.sell) throw new Error("Le gérant ne t'autorise pas à vendre des codes.");
    const { rows: [z] } = await c.query('select id, name, dial_code, wave_link, pay_nums from zones where id=$1', [r.zone_id]);
    const { rows: [p] } = await c.query('select * from pricings where id=$1 and zone_id=$2 and active', [b.pricingId, r.zone_id]);
    if (!p) throw new Error('Forfait inconnu');
    if (perms.pricings && !perms.pricings.includes(p.id)) throw new Error(`Le forfait « ${p.label} » ne fait pas partie de ceux que tu peux vendre.`);
    const { rows: [st] } = await c.query("select count(*)::int as n from tickets where pricing_id=$1 and status='free' and channel='online' and not disabled", [p.id]);
    if (!st.n) throw new Error(`Plus aucun code « ${p.label} » disponible pour l'instant. Réessaie dans 2 minutes.`);
    const payer = r.wave_number;   // seul numéro accepté pour ce paiement
    if (!payer) throw new Error('Déclare d’abord ton numéro Wave : seul un paiement fait depuis ce numéro te donnera le code.');
    let tel = '';
    if (String(b.phone || '').replace(/\D/g, '')) { tel = normalizePhone(b.phone, z.dial_code); if (!tel) throw new Error('Numéro du client invalide'); }
    // lien Wave lu AVANT la transaction (une seule connexion à la fois)
    const base = await waveMerchantLink(z), num = payNums(z).wave || null;
    if (!base && !num) throw new Error("Le paiement Wave de la zone n'est pas configuré : demande au propriétaire d'enregistrer le lien Wave de la zone.");
    await c.query('begin');
    const { rows: [me] } = await c.query('select id, name, commission_pct, parent_id from resellers where id=$1', [r.id]);
    const { parent, top } = await upline(c, me);
    const { cost, commission, pShare, tShare } = shares(p.price, me, parent, top);
    const url = base ? waveUrl(base, cost) : null;
    const ref = 'WV' + crypto.randomBytes(12).toString('hex').toUpperCase();
    await c.query(`insert into payments(zone_id,pricing_id,pricing_label,amount,phone,pay_phone,ref,manual,method,reseller_id,commission,parent_commission,mgr_commission,due)
       values($1,$2,$3,$4,$5,$6,$7,true,'WAVE',$8,$9,$10,$11,$12)`, [z.id, p.id, p.label, p.price, tel, payer, ref, r.id, commission, pShare, tShare, cost]);
    await c.query('commit');
    notify(`🔔 ${r.name} paie un code par Wave — ${z.name}\n${p.label} · ${cost} F (au lieu de ${p.price} F) · Wave +${payer}\nReconnu tout seul avec Wave Business, sinon valide dans WiFi Pro → Moyens de paiement.`, z.id).catch(() => {});
    res.json({ ref, url, num, due: cost, price: p.price, label: p.label, payer });
  } catch (e) { await c.query('rollback').catch(() => {}); res.status(400).json({ error: e.message }); }
  finally { c.release(); }
});
app.get('/api/reseller/sell-wave/:ref', async (req, res) => {
  const { rows: [y] } = await db.query(`select y.status, y.pricing_label as label, y.amount as price, y.due, y.phone, y.review_note, t.code
      from payments y left join tickets t on t.id=y.ticket_id where y.ref=$1 and y.reseller_id=$2 and y.due is not null`, [String(req.params.ref), req.rs.id]).catch(() => ({ rows: [] }));
  if (!y) return res.status(404).json({ error: 'Vente inconnue' });
  res.set('Cache-Control', 'no-store').json(y);
});
// Numéro Wave déclaré par le vendeur : SEUL un paiement fait depuis ce numéro lui donne son code.
// Il peut le changer pour ses prochaines ventes ; une vente déjà demandée garde le numéro du moment.
app.post('/api/reseller/wave-number', async (req, res) => {
  const tel = normalizePhone(req.body?.phone || '', req.rs.dial_code);
  if (!tel) return res.status(400).json({ error: 'Numéro Wave invalide' });
  await db.query('update resellers set wave_number=$2 where id=$1', [req.rs.id, tel]);
  res.json({ ok: true, wave_payer: tel });
});
// Changer de numéro Wave pendant le paiement : la vente en attente attend désormais ce numéro (paiement fait après le changement)
app.post('/api/reseller/sell-wave/:ref/payer', async (req, res) => {
  const tel = normalizePhone(req.body?.phone || '', req.rs.dial_code);
  if (!tel) return res.status(400).json({ error: 'Numéro Wave invalide' });
  const { rowCount } = await db.query("update payments set pay_phone=$3, payer_at=now() where ref=$1 and reseller_id=$2 and due is not null and status='pending' and wave_tx is null", [String(req.params.ref), req.rs.id, tel]);
  if (!rowCount) return res.status(404).json({ error: 'Vente introuvable ou déjà traitée' });
  await db.query('update resellers set wave_number=$2 where id=$1', [req.rs.id, tel]);
  res.json({ ok: true, wave_payer: tel });
});
app.post('/api/reseller/sell-wave/:ref/cancel', async (req, res) => {
  const { rowCount } = await db.query(`update payments set status='cancelled', completed_at=now() where ref=$1 and reseller_id=$2 and due is not null
      and status='pending' and wave_tx is null`, [String(req.params.ref), req.rs.id]).catch(() => ({ rowCount: 0 }));
  res.json({ ok: rowCount > 0 });
});
app.post('/api/reseller/sell', async (req, res) => {
  try {
    const sale = await resellerSale(req.rs, req.body?.pricingId, { phone: req.body?.phone });
    if (sale.pid && sale.code) codeToThread(sale.pid);
    res.json({ ...sale, pid: undefined });
  }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/reseller/recharge', async (req, res) => {
  try {
    if (!req.body?.login) throw new Error('Identifiant du compte client manquant');
    res.json(await resellerSale(req.rs, req.body?.pricingId, { accountLogin: req.body.login }));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Mes codes vendus, avec leur état (disponible, en cours, terminé, suspendu)
app.get('/api/reseller/codes', needPerm('codes'), async (req, res) => {
  const r = req.rs, perms = rsPerms(r), days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const [{ rows }, { rows: [st] }] = await Promise.all([
    db.query(`select t.code, t.disabled, t.expired, t.first_used_at, ${T_EXPIRES} as expires_at, y.completed_at as sold_at, t.shared_phone, t.shared_at, t.share_log,
                     y.pricing_label as label, y.amount, ${RS_EARN}::int as commission, y.phone, (y.reseller_id is distinct from $1) as other,
                     (select name from resellers s where s.id=y.reseller_id) as seller, y.method,
                     case when y.reseller_id=$1 then 'moi' else ${ORIGIN('y')} end as origin, (select name from resellers q2 where q2.id=y.ref_rs) as via
                from payments y join tickets t on t.id=y.ticket_id join pricings p on p.id=t.pricing_id
               where ${RS_MINE} and y.status='success' and ${rsSince(r, days)}
               order by y.completed_at desc limit 300`, [r.id]),
    db.query("select sessions from router_status where zone_id=$1 and reported_at > now() - interval '10 minutes'", [r.zone_id]),
  ]);
  const online = new Set((st?.sessions || []).map((x) => x.user));
  res.json({ can_suspend: perms.suspend, rows: rows.map((x) => ({ ...x, online: online.has(x.code), phone: perms.phones ? x.phone : maskPhone(x.phone) })) });
});
// Envoyer un code qu'il a vendu dans l'application Mon Wi-Fi du client
app.post('/api/reseller/codes/share', async (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase();
  const { rows: [t] } = await db.query(`select t.id from tickets t join payments y on y.ticket_id=t.id and y.reseller_id=$1 and y.status='success' where t.code=$2 and t.zone_id=$3 limit 1`, [req.rs.id, code, req.rs.zone_id]);
  if (!t) return res.status(404).json({ error: 'Code introuvable parmi tes ventes.' });
  try { res.json(await shareTicket(t.id, req.rs.zone_id, req.body?.phone, req.rs.name, req.body?.via || 'app')); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
// Suspendre / réactiver un code qu'il a lui-même vendu
app.post('/api/reseller/codes/disable', needPerm('suspend'), async (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase(), disabled = Boolean(req.body?.disabled);
  const { rowCount } = await db.query(`update tickets t set disabled=$3, flag_pending=true, flag_batch=null from payments y
      where y.ticket_id=t.id and y.reseller_id=$1 and t.code=$2 and t.zone_id=$4 and t.disabled <> $3
        and ($3 or (t.merged_into is null and t.redeemed_acct is null))`, [req.rs.id, code, disabled, req.rs.zone_id])
    .catch(() => ({ rowCount: 0 }));
  if (rowCount) wake(req.rs.zone_id);
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Code introuvable parmi tes ventes (ou déjà dans cet état).' });
});
// Mes statistiques : aujourd'hui, 7 jours, 30 jours, par forfait, par jour
app.get('/api/reseller/stats', needPerm('stats'), async (req, res) => {
  const id = req.rs.id, tz = rsTz(req.rs);
  const per = (n) => db.query(`select count(*)::int as n, coalesce(sum(amount),0)::int as gross, coalesce(sum(${RS_EARN}),0)::int as earned
      from payments y where ${RS_MINE} and y.status='success' and ${rsSince(req.rs, n)}`, [id]).then((x) => x.rows[0]);
  const [today, week, month, { rows: byPricing }, { rows: byDay }, { rows: byOrigin }] = await Promise.all([
    per(1), per(7), per(30),
    db.query(`select pricing_label as label, count(*)::int as n, sum(amount)::int as gross, sum(${RS_EARN})::int as earned from payments y
       where ${RS_MINE} and y.status='success' and ${rsSince(req.rs, 30)} group by 1 order by 3 desc`, [id]),
    db.query(`select to_char(d, 'YYYY-MM-DD') as day, coalesce(sum(y.amount),0)::int as gross, count(y.id)::int as n
       from generate_series((now() at time zone '${tz}')::date - 13, (now() at time zone '${tz}')::date, interval '1 day') d
       left join payments y on ${RS_MINE} and y.status='success' and (y.completed_at at time zone '${tz}')::date = d::date group by d order by d`, [id]),
    db.query(`select case when y.reseller_id=$1 then 'moi' else ${ORIGIN('y')} end as origin, count(*)::int as n, sum(y.amount)::int as gross, sum(${RS_EARN})::int as earned
       from payments y where ${RS_MINE} and y.status='success' and ${rsSince(req.rs, 30)} group by 1 order by 3 desc`, [id]),
  ]);
  res.json({ today, week, month, byPricing, byDay, byOrigin });
});
// Mouvements de mon solde
app.get('/api/reseller/moves', async (req, res) => {
  // + ventes payées par Wave : elles ne touchent pas le solde, mais doivent figurer dans l'historique (ce qu'il a payé, ce qu'il a gagné)
  const { rows } = await db.query(`select * from (
      select m.created_at, m.kind, m.amount, m.balance_after, m.note, null::text as code, null::int as paid, null::int as earned from reseller_moves m where m.reseller_id=$1
      union all
      select coalesce(y.completed_at, y.created_at), 'wave', 0, null, y.pricing_label || ' · ' || y.amount || ' F', t.code, y.due, y.commission
        from payments y left join tickets t on t.id=y.ticket_id where y.reseller_id=$1 and y.due is not null and y.status in ('success','paid_no_stock')
    ) x order by created_at desc limit 150`, [req.rs.id]);
  res.json(rows);
});
// Créer un compte client (rechargeable ensuite)
app.post('/api/reseller/accounts', needPerm('create_accounts'), async (req, res) => {
  try {
    const r = req.rs, b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 60);
    if (name.length < 2) throw new Error('Nom du client : 2 caractères minimum');
    const phone = String(b.phone || '').replace(/\D/g, '') ? normalizePhone(b.phone, r.dial_code) : '';
    if (phone === null) throw new Error('Numéro du client invalide');
    const login = String(b.login || '').trim().toLowerCase() || (phone ? phone.slice(r.dial_code.length) : '');
    if (!LOGIN_RE.test(login)) throw new Error('Identifiant : 3 à 20 caractères (minuscules, chiffres, . _ -)');
    const password = newPin();
    const { rows: [clash] } = await db.query('select 1 from tickets where zone_id=$1 and code=$2', [r.zone_id, login.toUpperCase()]);
    if (clash) throw new Error('Cet identifiant est déjà pris');
    const { rows: [a] } = await db.query(`insert into accounts(zone_id,login,password,name,phone,reseller_id) values($1,$2,$3,$4,$5,$6)
       on conflict (zone_id, login) do nothing returning id`, [r.zone_id, login, password, name, phone || null, r.id]);
    if (!a) throw new Error('Ce numéro a déjà un compte : recharge-le directement avec cet identifiant');
    wake(r.zone_id);
    res.json({ login, password });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ====== Grossiste : ses détaillants (création, solde, droits, suspension)
const subOf = async (req, res) => {
  const { rows: [x] } = await db.query('select * from resellers where id=$1 and parent_id=$2', [req.params.id, req.rs.id]).catch(() => ({ rows: [] }));
  if (!x) res.status(404).json({ error: 'Détaillant introuvable' });
  return x;
};
const SUB_KEYS = ['sell', 'recharge', 'create_accounts', 'stats', 'codes', 'suspend', 'phones'];
function subPerms(body, parentPerms, canSubs) {   // ce que le grossiste donne : jamais plus que ce qu'il a lui-même
  const o = cleanPerms(Object.fromEntries(Object.entries(body || {}).filter(([k]) => [...SUB_KEYS, 'pricings', 'daily_limit'].includes(k))));
  for (const k of SUB_KEYS) if (o[k] && !parentPerms[k]) o[k] = false;
  if (o.pricings && parentPerms.pricings) o.pricings = o.pricings.filter((x) => parentPerms.pricings.includes(x));
  o.subs = Boolean(canSubs && body?.subs); o.overdraft = 0;   // seul le gérant peut créer des grossistes
  return o;
}
app.get('/api/reseller/subs', needPerm('subs'), async (req, res) => {
  const { rows } = await db.query(`
    select r.id, r.name, r.phone, r.login, r.commission_pct::float8 as commission_pct, r.balance, r.active, r.last_seen_at, r.perms,
      coalesce((select sum(amount) from payments y where y.reseller_id=r.id and y.status='success' and y.completed_at::date=now()::date),0)::int as today,
      coalesce((select sum(amount) from payments y where y.reseller_id=r.id and y.status='success' and y.completed_at > now()-interval '30 days'),0)::int as month,
      (coalesce((select sum(parent_commission) from payments y where y.reseller_id=r.id and y.status='success' and y.completed_at > now()-interval '30 days'),0)
       + coalesce((select sum(y.mgr_commission) from payments y join resellers d on d.id=y.reseller_id where d.parent_id=r.id and y.status='success' and y.completed_at > now()-interval '30 days'),0))::int as my_share,
      (select count(*) from resellers x where x.parent_id=r.id)::int as subs_count
      from resellers r where r.parent_id=$1 order by r.active desc, r.name`, [req.rs.id]);
  const { rows: [z] } = req.rs.is_manager ? await db.query(`select coalesce(sum(amount),0)::int as n from reseller_moves where reseller_id=$1 and kind='zone' and created_at > now()-interval '30 days'`, [req.rs.id]) : { rows: [{ n: 0 }] };
  res.json({ my_pct: Number(req.rs.commission_pct), manager: req.rs.is_manager, zone_share: z.n, rows: rows.map((x) => ({ ...x, perms: rsPerms(x) })) });
});
app.post('/api/reseller/subs', needPerm('subs'), async (req, res) => {
  try {
    const r = req.rs, b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 60);
    if (name.length < 2) throw new Error('Nom : 2 caractères minimum');
    const phone = String(b.phone || '').replace(/\D/g, '') ? normalizePhone(b.phone, r.dial_code) : null;
    if (phone === null && String(b.phone || '').replace(/\D/g, '')) throw new Error('Numéro invalide');
    const login = String(b.login || '').trim().toLowerCase() || (phone ? 'r' + phone.slice(r.dial_code.length) : '');
    if (!LOGIN_RE.test(login)) throw new Error('Identifiant : 3 à 20 caractères (minuscules, chiffres, . _ -)');
    const c = pct(b.commission ?? 0);
    if (c > Number(r.commission_pct)) throw new Error(`Sa commission ne peut pas dépasser la tienne (${Number(r.commission_pct)} %).`);
    const password = newPass();
    const perms = subPerms({ sell: true, recharge: true, stats: true, codes: true, phones: true, ...(b.perms || {}) }, rsPerms(r), r.is_manager);
    const { rows: [x] } = await db.query(
      `insert into resellers(zone_id,name,phone,login,pass_hash,commission_pct,parent_id,perms) values($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (login) do nothing returning id`, [r.zone_id, name, phone, login, hashPw(password), c, r.id, JSON.stringify(perms)]);
    if (!x) throw new Error('Cet identifiant est déjà utilisé');
    res.json({ id: x.id, login, password });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/reseller/subs/:id', needPerm('subs'), async (req, res) => {
  try {
    const x = await subOf(req, res); if (!x) return;
    const b = req.body || {}, set = {};
    let password;
    if (b.active !== undefined) set.active = Boolean(b.active);
    if (b.commission !== undefined) {
      set.commission_pct = pct(b.commission);
      if (set.commission_pct > Number(req.rs.commission_pct)) throw new Error(`Sa commission ne peut pas dépasser la tienne (${Number(req.rs.commission_pct)} %).`);
      const fl = await pctFloor(x.id);
      if (set.commission_pct < fl) throw new Error(`Sa commission ne peut pas être plus petite que celle de ses revendeurs (${fl} %).`);
    }
    if (b.perms !== undefined) {
      const np = subPerms({ subs: rsPerms(x).subs, ...b.perms }, rsPerms(req.rs), req.rs.is_manager);
      if (!np.subs && rsPerms(x).subs && (await db.query('select 1 from resellers where parent_id=$1 limit 1', [x.id])).rows.length) throw new Error('Il a encore ses propres revendeurs : il reste grossiste.');
      set.perms = JSON.stringify({ ...rsPerms(x), ...np });
    }
    if (b.new_password) { password = newPass(); set.pass_hash = hashPw(password); }
    const keys = Object.keys(set);
    if (keys.length) await db.query(`update resellers set ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} where id=$1`, [x.id, ...keys.map((k) => set[k])]);
    if (set.active === false || password) await db.query('delete from reseller_sessions where reseller_id=$1', [x.id]);
    res.json({ ok: true, password });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Transfert de solde grossiste -> détaillant (négatif : il reprend du solde)
app.post('/api/reseller/subs/:id/credit', needPerm('subs'), async (req, res) => {
  try { res.json(await subCredit(req.rs.id, req.params.id, Math.round(Number(req.body?.amount)))); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// Tickets papier confiés à ce vendeur : ses lots (en main / vendus) et leurs codes, pour les vendre en espèces
app.get('/api/reseller/paper', async (req, res) => {
  try {
    const { rows: [me] } = await db.query('select commission_pct from resellers where id=$1', [req.rs.id]);
    const { rows } = await db.query(`
      select t.lot, p.label, p.price, min(t.created_at) as created_at, count(*)::int as qty,
             count(*) filter (where t.first_used_at is not null)::int as used,
             count(*) filter (where t.status in ('free','sold'))::int as on_router
        from tickets t join pricings p on p.id=t.pricing_id
       where t.zone_id=$1 and t.channel='paper' and t.holder_rs=$2
       group by t.lot, p.label, p.price order by min(t.created_at) desc limit 100`, [req.rs.zone_id, req.rs.id]);
    res.set('Cache-Control', 'no-store').json({ lots: rows.map((l) => ({ ...l, cost: costOf(l.price, me?.commission_pct || 0) })) });
  } catch (e) { console.error('reseller/paper', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});
app.get('/api/reseller/paper/:lot', async (req, res) => {
  const { rows } = await db.query(`
    select t.code, t.first_used_at, t.disabled, t.status, p.label, p.price, z.name as zone, z.support_phone, z.ssid
      from tickets t join pricings p on p.id=t.pricing_id join zones z on z.id=t.zone_id
     where t.lot=$1 and t.channel='paper' and t.zone_id=$2 and t.holder_rs=$3 order by t.id`, [req.params.lot, req.rs.zone_id, req.rs.id]);
  if (!rows.length) return res.status(404).json({ error: 'Lot inconnu' });
  res.set('Cache-Control', 'no-store').json({ lot: req.params.lot, zone: rows[0].zone, support: rows[0].support_phone, ssid: rows[0].ssid || rows[0].zone,
    label: rows[0].label, price: rows[0].price,
    codes: rows.map((r) => ({ code: r.code, used: r.first_used_at, disabled: r.disabled, ready: r.status === 'free' || r.status === 'sold' })) });
});
app.post('/api/reseller/logout', async (req, res) => {
  const tok = (req.get('Authorization') || '').replace(/^Bearer /, '');
  await db.query('delete from reseller_sessions where token_hash=$1', [sha(tok)]).catch(() => {});
  res.json({ ok: true });
});

// ============================================================ TABLEAU DE BORD GÉRANT
// Page : https://mazone.com/admin.html  —  mot de passe = ADMIN_PASSWORD (fichier .env / Render)
const FEE = Number(process.env.COMMISSION_PERCENT || 3) / 100;  // commission CinetPay de ton contrat
// Ventes hors CinetPay : ticket papier (compté à sa 1re connexion), espèces, Mobile Money reçu directement
const OFFLINE = ['PAPIER', 'ESPECES', 'MOMO_DIRECT', 'REVENDEUR'];
const OFFLINE_SQL = OFFLINE.map((m) => `'${m}'`).join(',');
const adminLimiter = rateLimit({ windowMs: 15 * 60_000, max: 300 });
async function admin(req, res, next) {
  const pw = process.env.ADMIN_PASSWORD;
  const given = (req.get('Authorization') || '').replace(/^Bearer /, '');
  if (!pw || pw.length < 10) return res.status(503).json({ error: 'ADMIN_PASSWORD absent ou trop court (10 caractères min.)' });
  const key = 'adm:' + req.ip;
  if (lockedOut(key)) return res.status(429).json({ error: 'Trop d\'essais : réessaie dans 30 minutes.' });
  if (safeEq(given, pw)) return next();
  // jeton de session (application WiFi Pro) : 48 caractères hexadécimaux
  if (/^[0-9a-f]{48}$/.test(given)) {
    const { rows: [sess] } = await db.query(
      "update admin_sessions set last_seen_at=now() where token_hash=$1 and expires_at > now() returning token_hash", [sha(given)]).catch(() => ({ rows: [] }));
    if (sess) { req.adminToken = sess.token_hash; return next(); }
    return res.status(401).json({ error: 'Session expirée : reconnecte-toi' });
  }
  failed(key); return res.status(401).json({ error: 'Mot de passe incorrect' });
}
// Connexion unique de l'application : « admin » + mot de passe du gérant, ou identifiant d'un vendeur
app.post('/api/auth/login', rateLimit({ windowMs: 15 * 60_000, max: 30 }), async (req, res) => {
  const login = String(req.body?.login || '').trim().toLowerCase(), password = String(req.body?.password || '');
  const device = String(req.body?.device || '').slice(0, 80) || null;
  // identifiant du gérant : variable ADMIN_LOGIN sur Railway (par défaut « admin »), jamais affiché dans l'application
  if (login === String(process.env.ADMIN_LOGIN || 'admin').trim().toLowerCase()) {
    const pw = process.env.ADMIN_PASSWORD, key = 'adm:' + req.ip;
    if (!pw || pw.length < 10) return res.status(503).json({ error: 'Mot de passe du gérant non configuré' });
    if (lockedOut(key)) return res.status(429).json({ error: 'Trop d\'essais : réessaie dans 30 minutes.' });
    if (!safeEq(password, pw)) { failed(key); return res.status(401).json({ error: 'Identifiant ou mot de passe incorrect' }); }
    const token = crypto.randomBytes(24).toString('hex');
    await db.query("insert into admin_sessions(token_hash,device,expires_at) values($1,$2,now()+interval '30 days')", [sha(token), device]);
    await db.query('delete from admin_sessions where expires_at < now()').catch(() => {});
    return res.json({ role: 'admin', token });
  }
  if (lockedOut('rs:' + login)) return res.status(429).json({ error: 'Trop d\'essais : compte bloqué 30 minutes. Contacte le gérant si besoin.' });
  const { rows: [r] } = await db.query('select * from resellers where login=$1', [login]).catch(() => ({ rows: [] }));
  if (!r || !checkPw(password, r.pass_hash)) { failed('rs:' + login); return res.status(401).json({ error: 'Identifiant ou mot de passe incorrect' }); }
  if (!r.active) return res.status(403).json({ error: 'Compte suspendu : contacte le gérant' });
  const token = crypto.randomBytes(24).toString('hex');
  await db.query("insert into reseller_sessions(token_hash,reseller_id,expires_at) values($1,$2,now()+interval '30 days')", [sha(token), r.id]);
  res.json({ role: 'reseller', token });
});
app.use('/api/admin', adminLimiter, admin);
app.use('/api/admin', (req, res, next) => journalHook('admin')(req, res, next));   // historique des actions du gérant
// Déconnexion de cet appareil / de tous les appareils du gérant
app.post('/api/admin/logout', async (req, res) => {
  if (req.adminToken) await db.query('delete from admin_sessions where token_hash=$1', [req.adminToken]).catch(() => {});
  res.json({ ok: true });
});
app.get('/api/admin/sessions', async (_, res) => {
  const { rows } = await db.query("select device, created_at, last_seen_at from admin_sessions where expires_at > now() order by last_seen_at desc limit 20");
  res.json(rows);
});
app.post('/api/admin/sessions/revoke', async (req, res) => {
  const { rowCount } = await db.query('delete from admin_sessions where token_hash <> coalesce($1, \'\')', [req.adminToken || null]);
  res.json({ revoked: rowCount });
});
// Toute modification réussie dans le tableau de bord réveille le routeur concerné (ou tous si la zone n'est pas connue)
const UUID_IN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
// ---------------------------------------------------------------- HISTORIQUE : actions du gérant et des revendeurs
const J_WHAT = { zones: 'Zone', equipments: 'Équipement', commands: 'Commande routeur', devices: 'Accès libre', paylinks: 'Liens de paiement',
  alerts: 'Alertes', wavebiz: 'Wave Business', wave: 'Paiement par lien', support: 'Messages clients', 'team-announce': 'Annonce à l’équipe',
  news: 'Annonce clients', sites: 'Sites autorisés / interdits', 'bw-limits': 'Bande passante', ads: 'Publicité', promos: 'Promo gratuite',
  sell: 'Vente au comptoir', compta: 'Comptabilité', clients: 'Client Mon Wi-Fi', accounts: 'Compte client', resellers: 'Revendeur', resolve: 'Paiement', recheck: 'Paiement',
  pricing: 'Forfait', paper: 'Tickets papier', tickets: 'Codes', codes: 'Codes', recharge: 'Recharge de compte', subs: 'Détaillant',
  sessions: 'Appareils connectés', logout: 'Déconnexion' };
const J_SKIP = /^\/reset(\/|$)|\/(typing|preview|login)$|^\/alerts\/device$|^\/support\/[^/]+$/;
const J_HIDE = /pass|pin|secret|token|key|image|proof|otp|sid|video|data|html|file/i;
const J_KEY = { name: 'nom', phone: 'numéro', mobile: 'numéro', login: 'identifiant', amount: 'montant', note: 'note', label: 'nom', price: 'prix',
  code: 'code', codes: 'codes', action: 'décision', reason: 'motif', days: 'jours', hours: 'heures', count: 'nombre', qty: 'quantité', mac: 'appareil',
  host: 'site', title: 'titre', text: 'texte', message: 'message', active: 'actif', disabled: 'suspendu', commission_pct: 'commission %', kind: 'type', ip: 'adresse' };
async function jDetail(path, b) {
  const out = [];
  if (b && b.pricingId) {
    const { rows: [p] } = await db.query('select label from pricings where id=$1', [Number(b.pricingId) || 0]).catch(() => ({ rows: [] }));
    if (p) out.push('forfait : ' + p.label);
  }
  for (const [k, v] of Object.entries(b || {})) {
    if (['zone', 'zoneId', 'pricingId'].includes(k) || J_HIDE.test(k) || (k === 'code' && /wavebiz/.test(path))) continue;
    if (v == null || v === '' || typeof v === 'object') continue;
    out.push((J_KEY[k] || k) + ' : ' + (typeof v === 'boolean' ? (v ? 'oui' : 'non') : String(v).slice(0, 60)));
    if (out.length >= 6) break;
  }
  return out.join(' · ').slice(0, 300) || null;
}
function jAction(method, path) {
  const seg = path.split('/').filter(Boolean), what = J_WHAT[seg[0]] || seg[0], last = seg[seg.length - 1];
  if (seg[0] === 'wave' || seg[0] === 'resolve' || seg[0] === 'recheck') return 'Paiement par lien : vérification';
  if (seg[0] === 'clients' && last === 'pin') return 'Client Mon Wi-Fi : code PIN réinitialisé';
  if (seg[0] === 'sell' || (seg[0] === 'support' && last === 'sell')) return 'Vente au comptoir';
  if (seg[0] === 'logout') return 'Déconnexion';
  const verb = { DELETE: 'Suppression', PUT: 'Modification', PATCH: 'Modification' }[method]
    || ({ disable: 'Suspension / réactivation', delete: 'Suppression', validity: 'Durée modifiée', credit: 'Crédit', extend: 'Prolongation', recharge: 'Recharge',
      revoke: 'Déconnexion à distance', move: 'Déplacement', holder: 'Attribution', reply: 'Réponse', upload: 'Fichier envoyé', sell: 'Vente', payreq: 'Demande de paiement',
      'send-code': 'Code envoyé', send: 'Envoi', test: 'Test', detect: 'Détection', token: 'Nouvelle clé', telegram: 'Telegram', report: 'Rapport',
      portal: 'Portail', branches: 'Branches', start: 'Connexion (étape 1)', pin: 'Connexion (étape 2)', sms: 'Connexion (code SMS)', video: 'Vidéo', pin_: '' }[last])
    || (seg.length > 1 && /^[\w-]{1,40}$/.test(seg[1]) && !J_WHAT[last] ? 'Action' : 'Création / enregistrement');
  return verb.toLowerCase() === String(what).toLowerCase() ? what : `${what} : ${verb.toLowerCase()}`;
}
function journalHook(role) {
  return (req, res, next) => {
    if (req.method === 'GET' || J_SKIP.test(req.path)) return next();
    const path = req.path;   // chemin sans « /api/admin » (Express le remet en entier après la réponse)
    res.on('finish', async () => {
      if (res.statusCode >= 400) return;
      try {
        const b = req.body || {};
        let zone = req.query.zone || b.zoneId || b.zone || (/^\/zones\//.test(path) && (UUID_IN.exec(path) || [])[0]) || null;
        let actor = 'Gérant';
        if (role === 'reseller') { actor = req.rs ? 'Revendeur ' + req.rs.name : 'Revendeur'; zone = req.rs?.zone_id || zone; }
        else if (req.adminToken) {
          const { rows: [d] } = await db.query('select device from admin_sessions where token_hash=$1', [req.adminToken]);
          actor = 'Gérant (WiFi Pro' + (d?.device ? ' · ' + String(d.device).slice(0, 40) : '') + ')';
        } else actor = 'Gérant (tableau de bord)';
        if (typeof zone !== 'string' || !UUID_IN.test(zone)) zone = null;
        let detail = await jDetail(path, b);
        if (req.method === 'POST' && /^\/wave\/[^/]+$/.test(path)) detail = [b.action === 'ok' ? 'validé' : b.action === 'no' ? 'refusé' : b.action, b.note].filter(Boolean).join(' · ');
        await db.query('insert into journal(zone_id, cat, actor, action, detail) values($1,$2,$3,$4,$5)',
          [zone, 'action', actor, jAction(req.method, path), detail]);
      } catch (e) { console.error('journal', e.message); }
    });
    next();
  };
}
// historique : liste filtrable, la plus récente d'abord (pagination par « before »)
app.get('/api/admin/journal', async (req, res) => {
  const zone = req.query.zone, cat = String(req.query.cat || ''), q = String(req.query.q || '').trim().slice(0, 60);
  const before = Number(req.query.before) || null, limit = Math.min(Number(req.query.limit) || 80, 200);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') ? req.query.day : null;
  const { rows } = await db.query(`select id, at, zone_id, cat, actor, action, detail, amount, ref from journal
     where (zone_id = $1 or zone_id is null) and ($2 = '' or cat = $2) and ($3::bigint is null or id < $3)
       and ($4 = '' or concat_ws(' ', actor, action, detail, ref) ilike '%' || $4 || '%')
       and ($6::date is null or (at at time zone 'UTC')::date = $6::date)
     order by id desc limit $5`, [UUID_IN.test(zone || '') ? zone : null, cat, before, q, limit, day]);
  res.set('Cache-Control', 'no-store').json(rows);
});
// l'historique est gardé 2 ans
setInterval(() => db.query("delete from journal where at < now() - interval '2 years'").catch(() => {}), 24 * 3600e3);
// captures de reçu : effacées au bout de 6 mois (page Confidentialité) ; l'empreinte reste pour refuser une capture déjà utilisée
setInterval(() => db.query("update payments set proof=null where proof is not null and coalesce(proof_at, created_at) < now() - interval '6 months'").catch(() => {}), 24 * 3600e3);

app.use('/api/admin', (req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => {
    if (res.statusCode >= 400) return;
    const b = req.body || {};
    const zid = req.query.zone || b.zoneId || b.zone || (/\/zones\//.test(req.path) && (UUID_IN.exec(req.path) || [])[0]);
    wake(typeof zid === 'string' && UUID_IN.test(zid) ? zid : null);
  });
  next();
});

// ---------------------------------------------------------------- ZONES (plusieurs villages / routeurs)
app.get('/api/admin/zones', async (_, res) => {
  const { rows } = await db.query(`
    select z.id, z.name, z.locality, z.ssid, z.support_phone, z.country, z.last_sync_at, z.total_up_k, z.total_down_k,
      coalesce((select sum(amount) from payments p where p.zone_id=z.id and p.status='success'
                and p.completed_at::date = now()::date),0)::int as today_gross,
      coalesce((select sum(amount) from payments p where p.zone_id=z.id and p.status='success'
                and p.completed_at > now()-interval '30 days'),0)::int as month_gross,
      rs.active, rs.reported_at, rs.serial, rs.identity, rs.board,
      (z.telegram_token is not null) as telegram_set, z.telegram_chat_id, z.report_enabled, z.router_expiry, z.report_hour, z.report_sent_on, z.sync_interval_s, z.watch_s, z.trial_min, z.trial_rate_k, z.wan2_port, z.support_admin, z.pay_ops, z.wave_link, z.pay_nums, rs.wan,
      (select count(*) from payments w where w.zone_id=z.id and w.manual and w.status='pending' and w.proof_at is not null)::int as wave_pending,
      (select count(*) from alerts a where a.zone_id=z.id and a.resolved_at is null)::int as open_alerts,
      (select coalesce(sum(s.unread),0) from support_threads s where s.zone_id=z.id)::int as support_unread
    from zones z left join router_status rs on rs.zone_id=z.id order by z.created_at`);
  res.json(rows);
});

function zoneFields(body, partial) {
  const out = {};
  const b = body || {};
  if (!partial || b.name !== undefined) {
    const name = String(b.name || '').trim();
    if (name.length < 2 || name.length > 40 || /[$<>"]/.test(name)) throw new Error('Nom : 2 à 40 caractères, sans $ < > "');
    out.name = name;
  }
  if (b.locality !== undefined) out.locality = String(b.locality || '').trim().slice(0, 60) || null;
  if (b.ssid !== undefined) {
    const ssid = String(b.ssid || '').trim();
    if (ssid && !SSID_RE.test(ssid)) throw new Error('Nom du Wi-Fi : 1 à 32 lettres, chiffres, espaces, - _ .');
    out.ssid = ssid || null;
  }
  for (const k of ['total_up_k', 'total_down_k']) if (b[k] !== undefined) {
    const n = b[k] === '' || b[k] === null ? null : Number(b[k]);
    if (n !== null && (!Number.isInteger(n) || n < 1000 || n > 10000000)) throw new Error('Débit total : 1 Mbit/s minimum');
    out[k] = n;
  }
  if (b.sync_interval_s !== undefined) {
    const n = Number(b.sync_interval_s);
    if (!SYNC_INTERVALS.includes(n)) throw new Error('Fréquence de synchro : 30 s, 1 min, 2 min ou 5 min');
    out.sync_interval_s = n;
  }
  if (b.wan2_port !== undefined) {
    const p = b.wan2_port || null;
    if (p !== null && !WAN2_PORTS.includes(p)) throw new Error('Secours 4G : port ether2 à ether5, ou désactivé');
    out.wan2_port = p;
  }
  if (b.trial_min !== undefined) {
    const n = Number(b.trial_min);
    if (!TRIAL_MINUTES.includes(n)) throw new Error('Essai gratuit : 5, 10, 15 ou 30 minutes, ou désactivé');
    out.trial_min = n;
  }
  if (b.trial_rate_k !== undefined) {
    const n = Number(b.trial_rate_k);
    if (!Number.isInteger(n) || n < 128 || n > 100000) throw new Error("Débit de l'essai : 0,128 à 100 Mbit/s");
    out.trial_rate_k = n;
  }
  if (b.watch_s !== undefined) {
    const n = Number(b.watch_s);
    if (!WATCH_INTERVALS.includes(n)) throw new Error('Veille rapide : 3 s, 5 s, 10 s ou désactivée');
    out.watch_s = n;
  }
  if (b.support_admin !== undefined) out.support_admin = Boolean(b.support_admin);
  if (b.router_expiry !== undefined) out.router_expiry = Boolean(b.router_expiry);
  if (b.pay_ops !== undefined) {
    const o = {};
    for (const k of Object.keys(PAY_OPS_DEFAULT)) if (b.pay_ops?.[k] !== undefined) o[k] = Boolean(b.pay_ops[k]);
    out.pay_ops = JSON.stringify(o);
  }
  if (b.pay_nums !== undefined) {
    const o = {};
    for (const k of Object.keys(MAN_OPS)) {
      const d = String(b.pay_nums?.[k] || '').replace(/\D/g, '');
      if (!d) continue;
      if (d.length < 8 || d.length > 15) throw new Error(`Numéro ${MAN_OPS[k].name} : 8 à 15 chiffres`);
      o[k] = d;
    }
    out.pay_nums = JSON.stringify(o);
  }
  if (b.wave_link !== undefined) {
    const l = String(b.wave_link || '').trim();
    if (l && !WAVE_LINK_RE.test(l)) throw new Error('Lien Wave invalide : copie le lien de paiement de Wave Business (il commence par https://pay.wave.com/)');
    out.wave_link = l || null;
  }
  if (b.support_phone !== undefined) {
    const d = String(b.support_phone || '').replace(/\D/g, '');
    if (d && (d.length < 8 || d.length > 15)) throw new Error('Numéro : 8 à 15 chiffres');
    out.support_phone = d || null;
  }
  return out;
}

app.post('/api/admin/zones', async (req, res) => {
  try {
    const f = zoneFields(req.body, false);
    const country = String(req.body?.country || 'CI').toUpperCase();
    if (!COUNTRIES[country]) throw new Error('Pays inconnu');
    if (f.support_phone) {
      f.support_phone = normalizePhone(f.support_phone, COUNTRIES[country].dial);
      if (!f.support_phone) throw new Error('Numéro invalide');
    }
    const z = await createZone(db, { ...f, country });
    // Wave autorisée d'office (paiement sans forfait), comme pour les zones existantes : le gérant peut la retirer
    await db.query(`insert into site_rules(zone_id, host, kind, note, app) select $1, h, 'allow', 'Application de paiement', 'Wave'
       from unnest(array['wave.com','pay.wave.com','sendwave.com']) h on conflict (zone_id, host) do nothing`, [z.id]).catch(() => {});
    await db.query('update zones set wave_seeded=true where id=$1', [z.id]).catch(() => {});
    res.json({ id: z.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.patch('/api/admin/zones/:id', async (req, res) => {
  try {
    const f = zoneFields(req.body, true);
    const { rows: [z] } = await db.query('select dial_code from zones where id=$1', [req.params.id]);
    if (!z) return res.status(404).json({ error: 'Zone inconnue' });
    if (f.support_phone) {
      f.support_phone = normalizePhone(f.support_phone, z.dial_code);
      if (!f.support_phone) throw new Error('Numéro invalide');
    }
    const keys = Object.keys(f);
    if (!keys.length) return res.json({ ok: true });
    await db.query(`update zones set ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} where id=$1`,
      [req.params.id, ...keys.map((k) => f[k])]);
    // Coupure par le routeur activée : tous les codes en service repartent vers le routeur avec leur délai
    if (f.router_expiry === true) await db.query('update tickets set rx_pending=true, rx_batch=null where zone_id=$1 and removed_at is null and not expired', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

async function zoneOr404(req, res) {
  const { rows: [z] } = await db.query('select * from zones where id=$1', [req.params.id]).catch(() => ({ rows: [] }));
  if (!z) res.status(404).json({ error: 'Zone inconnue' });
  return z;
}
const fileName = (z, ext) => z.name.normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() + ext;

// Script de synchro du routeur de CETTE zone (contient son jeton secret)
app.get('/api/admin/zones/:id/sync.rsc', async (req, res) => {
  const z = await zoneOr404(req, res); if (!z) return;
  const url = `${PUBLIC_URL}/api/router/sync?zone=${z.id}&token=${z.router_token}`;
  res.type('text/plain; charset=utf-8')
     .set('Content-Disposition', 'attachment; filename="sync-zone.rsc"')
     .send(syncScript(url, z.name));
});

// Portail captif (login.html) de CETTE zone
app.get('/api/admin/zones/:id/login.html', async (req, res) => {
  const z = await zoneOr404(req, res); if (!z) return;
  res.type('text/html; charset=utf-8')
     .set('Content-Disposition', 'attachment; filename="login.html"')
     .send(portalPage(PUBLIC_URL, z));
});

// Nouveau jeton routeur (si l'ancien a fuité) : il faudra réimporter le script de synchro
app.post('/api/admin/zones/:id/token', async (req, res) => {
  const { rowCount } = await db.query(
    "update zones set router_token=encode(gen_random_bytes(24),'hex') where id=$1", [req.params.id])
    .catch(() => ({ rowCount: 0 }));
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Zone inconnue' });
});

app.get('/api/admin/stats', async (req, res) => {
  try {
    const zone = req.query.zone;
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const ok = "zone_id=$1 and status='success'";
    // Commission CinetPay seulement sur les paiements en ligne (pas sur papier ni vente directe), arrondie au franc
    const fee = (col, m = 'method') => `(case when ${m} in (${OFFLINE_SQL}) then 0 else round(${col} * ${FEE}) end)`;
    const q = (sql, params = [zone]) => db.query(sql, params).then((r) => r.rows);
    const [[z], [kpi], daily, byPricing, byMethod, stock, recent, issues, [pend], byChannel] = await Promise.all([
      q('select id, name, last_sync_at, last_call_at, sync_error, sync_error_at from zones where id=$1'),
      q(`select
           coalesce(sum(amount) filter (where completed_at::date = now()::date),0)::int as today_gross,
           count(*) filter (where completed_at::date = now()::date)::int as today_tickets,
           coalesce(sum(amount) filter (where completed_at > now()-interval '7 days'),0)::int as week_gross,
           coalesce(sum(amount) filter (where completed_at > now()-interval '30 days'),0)::int as month_gross,
           count(*) filter (where completed_at > now()-interval '30 days')::int as month_tickets,
           coalesce(sum(amount - ${fee('amount')} - commission - parent_commission - mgr_commission) filter (where completed_at > now()-interval '30 days'),0)::int as month_net,
           coalesce(sum(amount),0)::int as all_gross
         from payments where ${ok}`),
      q(`select to_char(d,'YYYY-MM-DD') as day, coalesce(sum(p.amount),0)::int as gross,
                coalesce(sum(p.amount - ${fee('p.amount', 'p.method')} - p.commission - p.parent_commission - p.mgr_commission),0)::int as net, count(p.id)::int as tickets
           from generate_series(now()::date - ($2::int - 1), now()::date, interval '1 day') d
           left join payments p on p.zone_id=$1 and p.status='success' and p.completed_at::date = d::date
          group by d order by d`, [zone, days]),
      q(`select pricing_label as label, count(*)::int as tickets, sum(amount)::int as gross
           from payments where ${ok} and completed_at > now() - ($2::int * interval '1 day')
          group by 1 order by 3 desc`, [zone, days]),
      q(`select coalesce(method,'inconnu') as method, count(*)::int as tickets, sum(amount)::int as gross
           from payments where ${ok} and completed_at > now() - ($2::int * interval '1 day')
          group by 1 order by 3 desc`, [zone, days]),
      q(`select p.id, p.label, p.price, p.profile, p.active, p.category, p.uptime,
                p.rate_up_k, p.rate_down_k, p.burst_down_k, p.shared_users, p.validity_s, p.data_mb, p.ext_min_mb, p.ext_h,
                count(t.id) filter (where t.status='free' and t.channel='online' and not t.disabled)::int as free,
                count(t.id) filter (where t.status in ('pending_router','pushing') and t.channel='online')::int as waiting,
                count(t.id) filter (where t.status='sold')::int as sold,
                count(t.id) filter (where t.channel='paper')::int as paper
           from pricings p left join tickets t on t.pricing_id=p.id
          where p.zone_id=$1 and not p.promo and not p.archived group by p.id order by p.sort, p.price`),
      q(`select p.id, p.created_at, p.completed_at, p.phone, p.amount, p.pricing_label as label,
                p.method, p.status, t.code, r.name as reseller, a.login as account, ${ORIGIN('p')} as origin,
                (select name from resellers q2 where q2.id=p.ref_rs) as via
           from payments p left join tickets t on t.id=p.ticket_id
           left join resellers r on r.id=p.reseller_id left join accounts a on a.id=p.account_id
          where p.zone_id=$1 order by p.created_at desc limit 40`),
      q(`select id, created_at, phone, amount, pricing_label as label from payments
          where zone_id=$1 and status='paid_no_stock' order by created_at`),
      q(`select count(*)::int as n from payments
          where zone_id=$1 and status='pending' and created_at between now()-interval '1 day' and now()-interval '10 minutes'`),
      q(`select ${ORIGIN('payments')} as channel,
                count(*)::int as tickets, sum(amount)::int as gross
           from payments where ${ok} and completed_at > now() - ($2::int * interval '1 day')
          group by 1 order by 3 desc`, [zone, days]),
    ]);
    if (!z) return res.status(404).json({ error: 'Zone inconnue' });
    res.json({ zone: z, fee_percent: FEE * 100, kpi, daily, byPricing, byMethod, byChannel, stock, recent, issues,
               stale_pending: pend.n, stock_target: Number(STOCK_TARGET) });
  } catch (e) { console.error('admin/stats', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});

// Suivi en direct d'une zone : état du routeur, clients connectés, courbe 24 h, alertes
app.get('/api/admin/bw-live', async (req, res) => {
  try {
    const zone = String(req.query.zone || '');
    if (!UUID.test(zone)) return res.status(400).json({ error: 'Zone inconnue' });
    BW_WATCH.set(zone, Date.now() + 45_000);
    LIVE.set(zone, Date.now() + 60_000);
    const b = BW.get(zone);
    const [{ rows: [st] }, { rows: free }, { rows: [zc] }] = await Promise.all([
      db.query('select sessions from router_status where zone_id=$1', [zone]),
      db.query('select total_down_k, total_up_k from zones where id=$1', [zone]),
      db.query('select mac, name, kind from device_access where zone_id=$1', [zone]),
    ]).then(([a, b2, c]) => [a, c, b2]);
    const sess = new Map((st?.sessions || []).map((x) => [String(x.mac || '').toUpperCase(), x]));
    const fa = new Map(free.map((x) => [x.mac.toUpperCase(), x]));
    const list = b ? [...b.hosts].map(([mac, h]) => {
      const se = sess.get(mac), d = fa.get(mac);
      return { mac, ip: h.ip, up: h.up, down: h.down, kind: h.f === 'a' ? 'code' : h.f === 'b' ? 'free' : 'none',
        code: se?.user || null, name: d?.name || se?.host || '', dt: se?.dt || '', brand: se?.db || '' };
    }) : [];
    // nom du client (compte Mon Wi-Fi) et volume du jour de chaque appareil
    const codes = list.filter((x) => x.code).map((x) => x.code);
    const { rows: who } = codes.length ? await db.query(`select t.code, p.label, c.first_name, c.last_name, c.phone from tickets t join pricings p on p.id=t.pricing_id
        left join clients c on c.id=t.client_id where t.zone_id=$1 and t.code = any($2)`, [zone, codes]) : { rows: [] };
    const W = new Map(who.map((x) => [x.code, x]));
    const keys = list.map((x) => (x.code || 'dev:' + x.mac));
    const { rows: vol } = keys.length ? await db.query(`select login, sum(dl)::float8 as dl, sum(ul)::float8 as ul from usage_hourly
        where zone_id=$1 and hour >= date_trunc('day', now()) and login = any($2) group by login`, [zone, keys]) : { rows: [] };
    const V = new Map(vol.map((x) => [x.login, x]));
    for (const x of list) {
      const w = x.code && W.get(x.code); const v = V.get(x.code || 'dev:' + x.mac);
      if (w) { x.plan = w.label; if (w.first_name) { x.who = `${w.first_name} ${w.last_name || ''}`.trim(); x.phone = w.phone; } }
      x.today_dl = v ? v.dl : 0; x.today_ul = v ? v.ul : 0;
    }
    list.sort((a, b2) => (b2.down + b2.up) - (a.down + a.up) || (b2.today_dl - a.today_dl));
    const sum = list.reduce((a, x) => ({ up: a.up + x.up, down: a.down + x.down }), { up: 0, down: 0 });
    const cap = zc && (zc.total_down_k > 0 || zc.total_up_k > 0) ? { down: (zc.total_down_k || 0) * 1000, up: (zc.total_up_k || 0) * 1000 } : null;   // plafond Internet de la zone (bit/s)
    res.set('Cache-Control', 'no-store').json({ age: b ? Math.round((Date.now() - b.at) / 1000) : null, total: b?.total || null, sum, cap, list });
  } catch (e) { console.error('admin/bw-live', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});
// Fréquentation : un CLIENT = un appareil connecté avec un code ou un compte ; un CLIENT POTENTIEL = venu sur le Wi-Fi sans jamais
// avoir pris de code ; « revenu sans code » = déjà client, mais sans code pendant la période. Classement de chaque passage :
// essai gratuit (try), code gratuit d'une promo (promo : pas un client payant), accès libre (free), nos antennes et routeurs (own), vu sans code (none : portail ouvert, voisin…).
// codes gratuits : ceux des promos ; et, si la promo a été effacée depuis, un code vu sur 15 appareils ou plus le même jour
const FREE_CODES = `select upper(code) c from tickets where zone_id=$1 and promo_id is not null and code is not null
    union select upper(code) from promos where zone_id=$1 and code is not null
    union select upper(pc.code) from promo_claims pc join promos o on o.id=pc.promo_id where o.zone_id=$1
    union select upper(login) from client_seen where zone_id=$1 and login not like 'dev:%' group by day, upper(login) having count(distinct mac) >= 15`;
const seenCte = (own) => `fc as materialized (${FREE_CODES}), cs as materialized (select s.day, s.mac, s.login, case when s.login ~* '^T-' then 'try' when s.login ~ '^PAYE[A-Z0-9]{6}$' then 'none'
    when s.login not like 'dev:%' then case when upper(s.login) in (select c from fc) then 'promo' else 'code' end
    when s.mac = any(${own}::text[]) then 'own' when exists (select 1 from device_access d where d.zone_id=s.zone_id and upper(d.mac)=s.mac and d.kind='bypass') then 'free' else 'none' end cat
  from client_seen s where s.zone_id=$1)`;
// adresses de nos équipements, avec leurs variantes Wi-Fi (bit « privé » et 2e réseau des TP-Link)
async function ownMacs(zone) {
  const { rows } = await db.query('select mac from equipments where zone_id=$1 and mac is not null', [zone]);
  const out = new Set(), h2 = (n) => n.toString(16).padStart(2, '0').toUpperCase();
  for (const { mac } of rows) {
    const p = String(mac).split(':').map((x) => parseInt(x, 16)); if (p.length !== 6 || p.some((x) => !Number.isFinite(x))) continue;
    for (const a of [0, 2]) for (const c of [0, 0x20]) out.add([p[0] ^ a, p[1], p[2], p[3] ^ c, p[4], p[5]].map(h2).join(':'));
  }
  return [...out];
}
app.get('/api/admin/attendance', async (req, res) => {
  try {
    const zone = String(req.query.zone || ''); if (!UUID.test(zone)) return res.status(400).json({ error: 'Zone inconnue' });
    const { rows: [z] } = await db.query('select country from zones where id=$1', [zone]);
    if (!z) return res.status(404).json({ error: 'Zone inconnue' });
    const tz = TIMEZONES[z.country] || 'Africa/Abidjan';
    const { rows: [{ d: today }] } = await db.query(`select to_char((now() at time zone '${tz}')::date, 'YYYY-MM-DD') d`);
    const D = (x) => new Date(x + 'T00:00:00Z'), S = (d) => d.toISOString().slice(0, 10), add = (x, n) => { const d = D(x); d.setUTCDate(d.getUTCDate() + n); return S(d); };
    const dow = (D(today).getUTCDay() + 6) % 7, monday = add(today, -dow), m1 = today.slice(0, 8) + '01';
    const pm = D(m1); pm.setUTCMonth(pm.getUTCMonth() - 1);
    const P = [['today', 'Aujourd’hui', today, today], ['yesterday', 'Hier', add(today, -1), add(today, -1)], ['before', 'Avant-hier', add(today, -2), add(today, -2)],
      ['week', '7 derniers jours', add(today, -6), today], ['lastweek', 'Semaine passée', add(monday, -7), add(monday, -1)],
      ['month', 'Ce mois-ci', m1, today], ['lastmonth', 'Mois passé', S(pm), add(m1, -1)], ['d30', '30 derniers jours', add(today, -29), today]];
    const cf = req.query.from, ct = req.query.to;   // période au choix
    if (/^\d{4}-\d{2}-\d{2}$/.test(cf || '') && /^\d{4}-\d{2}-\d{2}$/.test(ct || '') && cf <= ct) P.push(['custom', `Du ${cf} au ${ct}`, cf, ct]);
    const { rows: [first] } = await db.query("select to_char(min(day), 'YYYY-MM-DD') d from client_seen where zone_id=$1", [zone]);
    P.push(['all', 'Depuis le début', first?.d || today, today]);
    const own = await ownMacs(zone);
    const args = [zone, P.map((p) => p[0]), P.map((p) => p[2]), P.map((p) => p[3]), own];
    const PER = 'unnest($2::text[], $3::date[], $4::date[]) p(k, f, e)';
    const [{ rows: agg }, { rows: loy }, { rows: pk }, { rows: days }, { rows: buy }, { rows: [used] }] = await Promise.all([
      db.query(`with ${seenCte('$5')}, fs as (select mac, min(day) f from cs where cat='code' group by mac),
        per as (select p.k, p.f, s.mac, s.day, s.login, s.cat from ${PER} join cs s on s.day between p.f and p.e),
        m as (select k, per.mac, bool_or(fs.mac is not null) ever, bool_or(cat='code') code, bool_or(cat='try') try, bool_or(cat='promo') promo, bool_or(cat='free') free, bool_or(cat='own') own from per left join fs on fs.mac=per.mac group by k, per.mac)
        select x.*, y.codes, y.visits, y.new from
          (select k, count(*) filter (where code)::int devices, count(*) filter (where not code and ever and not free and not own)::int lapsed, count(*) filter (where not ever and try and not promo and not free and not own)::int tries, count(*) filter (where not ever and promo and not free and not own)::int promo, count(*) filter (where promo)::int promo_all, count(*) filter (where promo and code)::int promo_won, count(*) filter (where not code and free)::int free,
                  count(*) filter (where not code and not free and own)::int own, count(*) filter (where not ever and not try and not promo and not free and not own)::int nocode,
                  count(*) filter (where code and substr(mac, 2, 1) in ('2','6','A','E'))::int priv from m group by k) x
          left join (select per.k, count(distinct per.login)::int codes, count(distinct (per.day, per.mac))::int visits, count(distinct per.mac) filter (where fs.f >= per.f)::int as new
                       from per join fs on fs.mac=per.mac where per.cat='code' group by per.k) y on y.k=x.k`, args),
      db.query(`with ${seenCte('$5')} select k, count(*) filter (where n=1)::int once, count(*) filter (where n between 2 and 4)::int some, count(*) filter (where n>=5)::int often
          from (select p.k, s.mac, count(distinct s.day) n from ${PER} join cs s on s.cat='code' and s.day between p.f and p.e group by p.k, s.mac) x group by k`, args),
      db.query(`select p.k, max(r.active)::int peak from ${PER} left join router_samples r on r.zone_id=$1 and (r.at at time zone '${tz}')::date between p.f and p.e group by p.k`, args.slice(0, 4)),
      db.query(`with ${seenCte('$3')}, fs as (select mac, min(day) f from cs where cat='code' group by mac)
        select to_char(g, 'YYYY-MM-DD') d, count(distinct s.mac)::int devices, count(distinct s.login)::int codes,
               count(distinct s.mac) filter (where fs.f = g::date)::int as new,
               (select max(r.active)::int from router_samples r where r.zone_id=$1 and (r.at at time zone '${tz}')::date = g::date) peak
          from generate_series($2::date - 59, $2::date, interval '1 day') g
          left join cs s on s.cat='code' and s.day = g::date left join fs on fs.mac=s.mac group by g order by g`, [zone, today, own]),
      // acheteurs : numéros différents dont l'achat a réussi (hors vendeurs, qui mettent souvent leur propre numéro)
      db.query(`select p.k, count(distinct right(regexp_replace(y.phone, '\\D', '', 'g'), 10))::int n from ${PER} join payments y on y.zone_id=$1 and y.status='success' and y.reseller_id is null
          and length(regexp_replace(y.phone, '\\D', '', 'g')) >= 8 and (p.k='all' or (coalesce(y.completed_at, y.created_at) at time zone '${tz}')::date between p.f and p.e) group by p.k`, args.slice(0, 4)),
      db.query(`select count(*)::int n, to_char(min(first_used_at at time zone '${tz}'), 'YYYY-MM-DD') d from tickets where zone_id=$1 and first_used_at is not null and promo_id is null`, [zone]),
    ]);
    const by = (rows) => Object.fromEntries(rows.map((x) => [x.k, x]));
    const A = by(agg), L = by(loy), K = by(pk), B = by(buy);
    res.json({ today, since: first?.d || null, used_codes: used?.n || 0, used_since: used?.d || null, periods: P.map(([k, label, from, to]) => {
      const a = A[k] || {}, n = Math.round((D(to) - D(from)) / 864e5) + 1;
      return { key: k, label, from, to, days: n, devices: a.devices || 0, codes: a.codes || 0, visits: a.visits || 0, new: a.new || 0,
        back: Math.max(0, (a.devices || 0) - (a.new || 0)), peak: K[k]?.peak ?? null, buyers: B[k]?.n || 0,
        lapsed: a.lapsed || 0, potential: (a.tries || 0) + (a.promo || 0) + (a.nocode || 0), total: (a.devices || 0) + (a.lapsed || 0) + (a.tries || 0) + (a.promo || 0) + (a.nocode || 0),
        promo: a.promo || 0, promo_all: a.promo_all || 0, promo_won: a.promo_won || 0,
        tries: a.tries || 0, free: a.free || 0, nocode: a.nocode || 0, own: a.own || 0, priv: a.priv || 0,
        loyalty: L[k] ? { once: L[k].once, some: L[k].some, often: L[k].often } : { once: 0, some: 0, often: 0 } };
    }), days });
  } catch (e) { console.error('attendance', e.message); res.status(500).json({ error: 'Fréquentation indisponible' }); }
});
// Repérer les clients potentiels (jamais de code) et les clients revenus sans code, sur une période
app.get('/api/admin/attendance/people', async (req, res) => {
  try {
    const { zone, from, to } = req.query, okD = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x || '');
    if (!UUID.test(String(zone || '')) || !okD(from) || !okD(to)) return res.status(400).json({ error: 'Période invalide' });
    const [{ rows }, { rows: [st] }] = await Promise.all([
      db.query(`with ${seenCte('$4')}, ever as (select mac, max(day) d from cs where cat='code' group by mac)
        select s.mac, to_char(min(s.day), 'YYYY-MM-DD') first, to_char(max(s.day), 'YYYY-MM-DD') last, count(distinct s.day)::int days, bool_or(s.cat='try') try, bool_or(s.cat='promo') promo,
               to_char(max(e.d), 'YYYY-MM-DD') code_last
          from cs s left join ever e on e.mac=s.mac where s.day between $2 and $3 group by s.mac
        having not bool_or(s.cat in ('code','free','own')) order by count(distinct s.day) desc, max(s.day) desc, s.mac limit 500`, [zone, from, to, await ownMacs(zone)]),
      db.query("select hosts from router_status where zone_id=$1 and reported_at > now() - interval '10 minutes'", [zone]),
    ]);
    const now = new Map((st?.hosts || []).map((h) => [String(h.mac).toUpperCase(), h.name || '']));
    res.set('Cache-Control', 'no-store').json({ list: rows.map((x) => { const i = devInfo(now.get(x.mac) || '', x.mac);
      return { ...x, name: i.host || '', dt: i.dt || '', brand: i.db || '', here: now.has(x.mac) }; }) });
  } catch (e) { console.error('attendance/people', e.message); res.status(500).json({ error: 'Liste indisponible' }); }
});
app.get('/api/admin/alert-call', async (req, res) => {
  const { rows: [z] } = await db.query('select call_to, call_kinds from zones where id=$1', [req.query.zone]).catch(() => ({ rows: [] }));
  if (!z) return res.status(404).json({ error: 'Zone inconnue' });
  res.json({ to: z.call_to || '', kinds: z.call_kinds || CALL_DEFAULT, all: Object.entries(CALL_KINDS).map(([key, label]) => ({ key, label })) });
});
app.put('/api/admin/alert-call', async (req, res) => {
  const b = req.body || {}, to = String(b.to || '').replace(/\s/g, '');
  if (!UUID.test(String(b.zone || ''))) return res.status(400).json({ error: 'Zone inconnue' });
  if (to && !CALL_TO.test(to)) return res.status(400).json({ error: 'Écris ton nom d’utilisateur Telegram avec @ (ex. @prince_wifi) ou ton numéro avec l’indicatif (ex. +2250700000000).' });
  const kinds = (Array.isArray(b.kinds) ? b.kinds : []).filter((k) => CALL_KINDS[k]);
  await db.query('update zones set call_to=$2, call_kinds=$3 where id=$1', [b.zone, to || null, JSON.stringify(kinds)]);
  res.json({ ok: true });
});
app.post('/api/admin/alert-call/test', async (req, res) => {
  const { rows: [z] } = await db.query('select id, name, call_to from zones where id=$1', [req.body?.zone]).catch(() => ({ rows: [] }));
  if (!z) return res.status(404).json({ error: 'Zone inconnue' });
  if (!z.call_to) return res.status(400).json({ error: 'Enregistre d’abord à qui téléphoner.' });
  try {
    const reply = await telegramCall(z.call_to, callText(z, 'Ceci est un essai. Les alertes graves vous appelleront de cette façon.'));
    res.json({ ok: true, reply });
  } catch (e) { res.status(502).json({ error: 'Appel refusé par CallMeBot : ' + e.message.slice(0, 200) }); }
});
app.get('/api/admin/live', async (req, res) => {
  try {
    const zone = req.query.zone;
    if (UUID_IN.test(zone || '')) LIVE.set(String(zone), Date.now() + 60_000);   // page « En direct » ouverte
    const [{ rows: [st] }, { rows: hours }, { rows: [peak] }, { rows: alerts }, { rows: volh }, { rows: eqs }, { rows: [vt] }] = await Promise.all([
      db.query(`select *, extract(epoch from now()-reported_at)::int as age from router_status where zone_id=$1`, [zone]),
      db.query(`select to_char(h,'HH24') as h, coalesce(max(s.active),0)::int as max
                  from generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') h
                  left join router_samples s on s.zone_id=$1 and s.at >= h and s.at < h + interval '1 hour'
                 group by h order by h`, [zone]),
      db.query(`select coalesce(max(active),0)::int as today from router_samples where zone_id=$1 and at::date = now()::date`, [zone]),
      db.query(`select id, kind, level, message, created_at, resolved_at, sent from alerts
                 where zone_id=$1 order by resolved_at is null desc, created_at desc limit 30`, [zone]),
      // données consommées heure par heure (24 h) : réception / envoi de tous les appareils
      db.query(`select to_char(h,'HH24') as h, coalesce(sum(u.dl),0)::float8 as dl, coalesce(sum(u.ul),0)::float8 as ul
                  from generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') h
                  left join usage_hourly u on u.zone_id=$1 and u.hour=h group by h order by h`, [zone]),
      db.query('select kind, up from equipments where zone_id=$1', [zone]).catch(() => ({ rows: [] })),
      db.query("select count(distinct c.mac)::int n, count(distinct c.login)::int codes from client_seen c join zones z on z.id=c.zone_id where c.zone_id=$1 and c.login not like 'dev:%' and c.login !~* '^T-' and c.login !~ '^PAYE[A-Z0-9]{6}$' and upper(c.login) not in (" + FREE_CODES + ") and c.day = (now() at time zone coalesce((select tz from (values " + Object.entries(TIMEZONES).map(([k, v]) => "('" + k + "','" + v + "')").join(',') + ") t(c, tz) where t.c = z.country), 'Africa/Abidjan'))::date", [zone]).catch(() => ({ rows: [{}] })),
    ]);
    const net = { main: 1, equip: eqs.length, ap: eqs.filter((e) => e.kind === 'ap').length, antenna: eqs.filter((e) => e.kind === 'antenna').length,
      other: eqs.filter((e) => e.kind === 'other').length, up: eqs.filter((e) => e.up === true).length, down: eqs.filter((e) => e.up === false).length };
    // Forfait de chaque client connecté (retrouvé grâce à son code de ticket)
    const sessions = st?.sessions || [];
    const { rows: codes } = sessions.length ? await db.query(
      `select t.code, p.label, p.uptime, t.limit_s, (select count(*)::int from tickets m where m.merged_into=t.id) as merged,
                case when t.first_used_at is not null then ${T_EXPIRES} end as expires_at, t.first_used_at,
                (select json_agg(json_build_object('code', c.code, 'label', cp.label, 'at', c.merged_at) order by c.merged_at)
                  from tickets c join pricings cp on cp.id=c.pricing_id where c.merged_into=t.id) as stacked,
                cl.id as cl_id, cl.first_name as cl_first, cl.last_name as cl_last, cl.phone as cl_phone, cl.created_at as cl_created, cl.last_seen_at as cl_seen,
                (select count(*)::int from tickets x where x.client_id=cl.id and x.zone_id=t.zone_id) as cl_codes
         from tickets t join pricings p on p.id=t.pricing_id left join clients cl on cl.id=t.client_id where t.zone_id=$1 and t.code = any($2)`,
      [zone, sessions.map((s) => s.user)]) : { rows: [] };
    // codes cumulés (« Recharger » dans Mon Wi-Fi) : le temps total réel, pas seulement le forfait de départ
    const tot = (sec) => (sec % 86400 === 0 ? sec / 86400 + ' j' : sec % 3600 === 0 ? sec / 3600 + ' h' : Math.round(sec / 60) + ' min');
    const label = Object.fromEntries(codes.map((c) => [c.code, c.limit_s > 0 && c.limit_s !== durSec(c.uptime)
      ? `${c.label} · ${c.merged ? c.merged + 1 + ' codes cumulés, ' : 'modifié, '}${tot(c.limit_s)} au total` : c.label]));
    const byCode = Object.fromEntries(codes.map((c) => [c.code, c]));
    // Compte rattaché à la session : client Mon Wi-Fi (le code est à lui) ou compte du routeur (identifiant + mot de passe)
    const acct = {};
    for (const c of codes) if (c.cl_id) acct[c.code] = { type: 'client', id: Number(c.cl_id), first_name: c.cl_first, last_name: c.cl_last,
      phone: c.cl_phone, created_at: c.cl_created, last_seen_at: c.cl_seen, codes: c.cl_codes };
    if (sessions.length) {   // clients connectés avec un compte : on affiche leur nom
      const { rows: acc } = await db.query('select id, login, name, phone, created_at, last_seen_at from accounts where zone_id=$1 and login = any($2)', [zone, sessions.map((s) => s.user)]);
      acc.forEach((a) => { label[a.login] = '👤 Compte' + (a.name ? ' · ' + a.name : '');
        acct[a.login] = { type: 'account', id: a.id, login: a.login, name: a.name, phone: a.phone, created_at: a.created_at, last_seen_at: a.last_seen_at }; });
    }
    const num = (v) => (v == null ? null : Number(v));   // bigint arrive en texte depuis Postgres
    res.json({ net, visits_today: vt || null, status: st ? { ...st, sessions: undefined, uptime_s: num(st.uptime_s), free_mem: num(st.free_mem), total_mem: num(st.total_mem) } : null,
      // Temps restant réel : le plus court entre le temps de connexion restant (routeur) et la fin du délai
      // compté depuis la 1re connexion (le délai a la priorité : 1 h activée à 10 h = coupé à 11 h)
      sessions: sessions.map((s) => {
        const c = byCode[s.user];
        const ends = c?.expires_at ? new Date(c.expires_at) : null;
        const byClock = ends ? Math.max(0, Math.round((ends - Date.now()) / 1000)) : null;
        return { ...s, label: label[s.user] || null, left_conn: s.left, left: byClock != null && (s.left == null || byClock < s.left) ? byClock : s.left,
          ends, started: c?.first_used_at || null, trail: c?.stacked || undefined, acct: acct[s.user] || undefined };
      }),
      hours, vol_hours: volh, peak_today: peak.today, alerts, channels: await channels(zone), offline_min: OFFLINE_MIN, low_stock: LOW_STOCK,
      login_fails: LOGIN_FAILS.get(String(zone)) || [], promo_router: PROMO_SEEN.get(String(zone)) || null });
  } catch (e) { console.error('admin/live', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});

// Envoie un message d'essai sur WhatsApp / Telegram
app.post('/api/admin/alerts/test', async (req, res) => {
  const { rows: [z] } = await db.query('select id, name from zones where id=$1', [req.body?.zone || req.query.zone]).catch(() => ({ rows: [] }));
  const c = await channels(z?.id);
  if (!c.whatsapp && !c.telegram) return res.status(400).json({ error: 'Aucun canal configuré pour cette zone : enregistre d\'abord son bot Telegram.' });
  const r = await notify(`✅ Test ${z ? '« ' + z.name + ' »' : ''} : les alertes de cette zone Wi-Fi arrivent bien ici.`, z?.id);
  r.sent.length ? res.json(r) : res.status(502).json({ error: 'Envoi impossible : ' + r.errors.join(', ') });
});

// Telegram de la zone : enregistrer le jeton du bot (jamais renvoyé au navigateur) et l'Id de la discussion
app.put('/api/admin/zones/:id/telegram', async (req, res) => {
  try {
    const z = await zoneOr404(req, res); if (!z) return;
    const b = req.body || {};
    if (b.remove) {
      await db.query('update zones set telegram_token=null, telegram_chat_id=null where id=$1', [z.id]);
      return res.json({ ok: true });
    }
    const set = {};
    if (b.token) { set.telegram_token = cleanTok(b.token); if (!TG_TOKEN_RE.test(set.telegram_token)) throw new Error('Jeton invalide : copie-le en entier depuis @BotFather (ex. 123456789:AAH...)'); }
    if (b.chat_id !== undefined) { set.telegram_chat_id = cleanChat(b.chat_id) || null; if (set.telegram_chat_id && !/^-?\d{3,20}$/.test(set.telegram_chat_id)) throw new Error('Id de discussion : un nombre (ex. 987654321)'); }
    const keys = Object.keys(set);
    if (keys.length) await db.query(`update zones set ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} where id=$1`, [z.id, ...keys.map((k) => set[k])]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------------------------------------------------------------- ÉQUIPEMENTS & BRANCHES
const CH5 = [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165];
function eqFields(b, z) {
  const out = {};
  if (b.name !== undefined) { out.name = String(b.name).trim().slice(0, 40); if (out.name.length < 2) throw new Error('Nom : 2 caractères minimum'); }
  if (b.kind !== undefined) { if (!['ap', 'antenna', 'other'].includes(b.kind)) throw new Error('Type inconnu'); out.kind = b.kind; }
  if (b.model !== undefined) out.model = String(b.model || '').trim().slice(0, 40) || null;
  if (b.ip !== undefined) {
    out.ip = String(b.ip).trim();
    if (!IPV4.test(out.ip) || out.ip.split('.').some((x) => Number(x) > 255)) throw new Error('Adresse IP invalide (ex. 10.10.0.11)');
    if (out.ip === '10.10.0.1') throw new Error('10.10.0.1 est le routeur principal lui-même');
  }
  if (b.location !== undefined) out.location = String(b.location || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) || null;
  if (b.branch !== undefined) { out.branch = b.branch || null; if (out.branch && !BRANCHES.includes(out.branch)) throw new Error('Branche inconnue'); }
  if (b.channel !== undefined) {
    out.channel = b.channel === '' || b.channel === null ? null : Number(b.channel);
    if (out.channel !== null && !(Number.isInteger(out.channel) && out.channel >= 1 && out.channel <= 13)) throw new Error('Canal 2,4 GHz : de 1 à 13');
  }
  if (b.channel5 !== undefined) {
    out.channel5 = b.channel5 === '' || b.channel5 === null ? null : Number(b.channel5);
    if (out.channel5 !== null && !CH5.includes(out.channel5)) throw new Error('Canal 5 GHz inconnu');
  }
  if (b.mac !== undefined) {
    out.mac = String(b.mac || '').trim().toUpperCase().replace(/-/g, ':') || null;
    if (out.mac && !MAC_RE.test(out.mac)) throw new Error('Adresse MAC invalide (ex. 50:C7:BF:12:34:56)');
    if (out.mac && out.ip && !/^10\.10\.[0-3]\.(\d+)$/.test(out.ip)) throw new Error('Avec une adresse MAC, choisis une adresse du réseau de la zone (10.10.0.2 à 10.10.0.49 conseillé)');
  }
  return out;
}
app.get('/api/admin/equipments', async (req, res) => {
  const [{ rows }, { rows: [st] }, { rows: [z] }] = await Promise.all([
    db.query(`select id, name, kind, model, ip, mac, branch, up, last_ok_at, last_check_at, down_since, auto, location, located_at, channel, channel5,
        left(md5(photo), 10) as photo_v
      from equipments where zone_id=$1 order by branch nulls last, ip`, [req.query.zone]).catch(() => ({ rows: [] })),
    db.query('select leases from router_status where zone_id=$1', [req.query.zone]).catch(() => ({ rows: [] })),
    db.query('select leases_hash from zones where id=$1', [req.query.zone]).catch(() => ({ rows: [] })),
  ]);
  // appareils vus sur le réseau (bails DHCP), pour choisir l'adresse MAC d'un point d'accès sans la recopier
  const known = new Set(rows.map((e) => e.mac));
  const { rows: [zi] } = await db.query('select equip_ignore from zones where id=$1', [req.query.zone]).catch(() => ({ rows: [] }));
  res.json({ list: rows, seen: (st?.leases || []).filter((l) => !known.has(l.mac)), ignored: zi?.equip_ignore || [],
    leases_applied: z ? (await leasesScript(req.query.zone)).hash === z.leases_hash : false });
});
// Détection automatique : « Rechercher maintenant » (le routeur fait une synchro tout de suite) et retour d'un appareil retiré
app.post('/api/admin/equipments/scan', async (req, res) => {
  const zone = String(req.body?.zone || ''); if (!UUID.test(zone)) return res.status(400).json({ error: 'Zone inconnue' });
  wake(zone); res.json({ ok: true });
});
app.post('/api/admin/equipments/unignore', async (req, res) => {
  const zone = String(req.body?.zone || ''), mac = String(req.body?.mac || '').toUpperCase();
  if (!UUID.test(zone) || !MAC_RE.test(mac)) return res.status(400).json({ error: 'Appareil inconnu' });
  await db.query("update zones set equip_ignore = coalesce((select jsonb_agg(x) from jsonb_array_elements_text(equip_ignore) x where x <> $2), '[]'::jsonb) where id=$1", [zone, mac]);
  wake(zone); res.json({ ok: true });
});
app.post('/api/admin/equipments', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const f = eqFields({ kind: 'ap', ...b }, z);
    if (!f.name || !f.ip) throw new Error('Nom et adresse IP obligatoires');
    if (f.mac) {
      const { rows: [dup] } = await db.query('select name from equipments where zone_id=$1 and mac=$2', [z.id, f.mac]);
      if (dup) throw new Error(`Cette adresse MAC est déjà celle de « ${dup.name} »`);
    }
    const { rows: [e] } = await db.query(`insert into equipments(zone_id,name,kind,model,ip,branch,mac) values($1,$2,$3,$4,$5,$6,$7)
       on conflict (zone_id, ip) do nothing returning id`, [z.id, f.name, f.kind, f.model || null, f.ip, f.branch || null, f.mac || null]);
    if (!e) throw new Error('Cette adresse IP est déjà utilisée par un autre équipement de la zone');
    res.json({ id: e.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// photo de l'antenne (prise sur place depuis WiFi Pro) : JPEG réduit par le téléphone
// Même appareil ? L'adresse Wi-Fi (BSSID) d'une antenne est souvent son adresse câble avec le bit « adresse locale »
// du premier octet allumé (7C:… -> 7E:…) et/ou le dernier octet décalé de quelques unités.
const macHex = (m) => String(m || '').toUpperCase().replace(/[^0-9A-F]/g, '');
const macBase = (h) => (h.length === 12 ? (parseInt(h.slice(0, 2), 16) & 0xfd).toString(16).padStart(2, '0').toUpperCase() + h.slice(2) : h);
function sameStrict(a, b) {
  const A = macBase(macHex(a)), B = macBase(macHex(b));
  if (A.length !== 12 || B.length !== 12) return false;
  return A === B || (A.slice(0, 6) === B.slice(0, 6) && A.slice(8) === B.slice(8) && (parseInt(A.slice(6, 8), 16) ^ parseInt(B.slice(6, 8), 16)) === 0x20);
}
function sameDevice(a, b) {
  const A = macBase(macHex(a)), B = macBase(macHex(b));
  if (A.length !== 12 || B.length !== 12) return false;
  return A.slice(0, 10) === B.slice(0, 10) && Math.abs(parseInt(A.slice(10), 16) - parseInt(B.slice(10), 16)) <= 16;
}
// Antenne ajoutée sur place : adresse MAC de l'étiquette (et BSSID lu sur le téléphone). Son adresse IP est retrouvée
// dans ce que le routeur voit (bails DHCP, appareils du hotspot) ; sinon elle est notée « adresse fixe ».
app.post('/api/admin/equipments/field', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zone]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    // une seule adresse suffit : celle de l'étiquette, ou à défaut l'adresse Wi-Fi (BSSID) lue sur le téléphone
    const bssid = macHex(b.bssid).length === 12 ? macHex(b.bssid).match(/../g).join(':') : '';
    if (String(b.bssid || '').trim() && !bssid) throw new Error('Adresse Wi-Fi incomplète : 12 caractères (ex. 7E:B5:9B:20:41:BE)');
    const f = eqFields({ name: b.name, model: b.model, location: b.location, mac: String(b.mac || '').trim() || bssid, channel: b.channel ?? null, channel5: b.channel5 ?? null });
    if (!f.mac) throw new Error('Tape l\'adresse MAC de l\'étiquette ou l\'adresse Wi-Fi (BSSID) lue sur le téléphone');
    const { rows: eq } = await db.query('select id, name, ip, mac from equipments where zone_id=$1', [z.id]);
    const isSame = (m) => sameStrict(m, f.mac) || (bssid && sameStrict(m, bssid)), isNear = (m) => sameDevice(m, f.mac) || (bssid && sameDevice(m, bssid));
    const dup = eq.find((e) => e.mac && isSame(e.mac));
    if (dup) return res.status(409).json({ error: `Cette antenne est déjà enregistrée : « ${dup.name} » (${dup.mac}). Ouvre-la dans la liste pour noter son emplacement.`, id: dup.id });
    // adresse seulement proche (antennes du même lot : 41:16, 41:19…) : c'est souvent une autre antenne, le gérant confirme
    const near = !b.force && eq.find((e) => e.mac && isNear(e.mac));
    if (near) return res.status(409).json({ error: `Adresse proche de « ${near.name} » (${near.mac}). Si c'est bien une autre antenne, appuie sur « C'est une autre antenne ».`, id: near.id, near: true });
    // adresse IP : bail DHCP ou appareil vu par le hotspot, pour l'adresse de l'étiquette ou son adresse Wi-Fi
    const { rows: [st] } = await db.query('select leases from router_status where zone_id=$1', [z.id]).catch(() => ({ rows: [] }));
    const seen = [...(st?.leases || []).map((l) => [l.mac, l.ip]), ...[...(BW.get(z.id)?.hosts || new Map())].map(([m, h]) => [m, h.ip])];
    const used = new Set(eq.map((e) => e.ip));
    const hit = seen.find(([m, ip]) => /^10\.10\.\d+\.\d+$/.test(ip || '') && ip !== '10.10.0.1' && !used.has(ip) && isSame(m)) || (!b.force && seen.find(([m, ip]) => /^10\.10\.\d+\.\d+$/.test(ip || '') && ip !== '10.10.0.1' && !used.has(ip) && isNear(m)));
    const ip = hit ? hit[1] : 'adresse fixe ' + f.mac.slice(-5);
    const { rows: [e] } = await db.query(`insert into equipments(zone_id,name,kind,model,ip,mac,location,located_at,channel,channel5) values($1,$2,'ap',$3,$4,$5,$6, case when $6::text is null then null else now() end,$7,$8)
       on conflict (zone_id, ip) do nothing returning id`, [z.id, f.name || 'Point d\'accès ' + f.mac.slice(-5), f.model || null, ip, f.mac, f.location || null, f.channel, f.channel5]);
    if (!e) throw new Error('Cette adresse IP est déjà utilisée par un autre équipement de la zone');
    if (hit) wake(z.id);   // le routeur réserve son adresse et la surveille
    res.json({ id: e.id, ip, found: !!hit });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/admin/equipments/:id/photo', async (req, res) => {
  const p = String(req.body?.photo || '');
  if (p && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(p)) return res.status(400).json({ error: 'Photo illisible' });
  if (p.length > 700_000) return res.status(400).json({ error: 'Photo trop lourde' });
  const { rowCount } = await db.query('update equipments set photo=$3, located_at=now() where id=$1 and zone_id=$2', [req.params.id, req.body?.zone, p || null]).catch(() => ({ rowCount: 0 }));
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Équipement inconnu' });
});
app.get('/api/admin/equipments/:id/photo', async (req, res) => {
  const { rows: [e] } = await db.query('select photo from equipments where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rows: [] }));
  const m = /^data:(image\/\w+);base64,(.*)$/.exec(e?.photo || '');
  if (!m) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=86400').type(m[1]).send(Buffer.from(m[2], 'base64'));
});
app.patch('/api/admin/equipments/:id', async (req, res) => {
  try {
    const f = eqFields(req.body || {});
    const keys = Object.keys(f); if (!keys.length) return res.json({ ok: true });
    const { rowCount } = await db.query(`update equipments set ${keys.map((k, i) => `${k}=$${i + 3}`).join(',')}${f.location !== undefined ? ', located_at=now()' : ''} where id=$1 and zone_id=$2`,
      [req.params.id, req.body.zone, ...keys.map((k) => f[k])]);
    rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Équipement inconnu' });
  } catch (e) { res.status(400).json({ error: /unique/.test(e.message) ? 'Adresse IP déjà utilisée' : e.message }); }
});
app.delete('/api/admin/equipments/:id', async (req, res) => {
  const { rows: [gone] } = await db.query('select mac, auto, name, ip from equipments where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rows: [] }));
  if (gone?.auto && gone.mac) await db.query("update zones set equip_ignore = equip_ignore || to_jsonb($2::text) where id=$1 and not equip_ignore ? $2", [req.query.zone, gone.mac]).catch(() => {});
  const { rowCount } = await db.query('delete from equipments where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  await db.query("update alerts set resolved_at=now() where zone_id=$1 and kind=$2 and resolved_at is null", [req.query.zone, 'eq:' + req.params.id]).catch(() => {});
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Équipement inconnu' });
});
// ---------------------------------------------------------------- COMMANDES À DISTANCE
const AUTO_DIAG = 'Diagnostic automatique';
const CMD_LABEL = { relog: 'Connexion après paiement', kick_oldest: 'Limite d\'appareils : le plus ancien déconnecté', kick_dev: 'Forfait non permis sur cet appareil', kick: 'Déconnecter un client', kick_all: 'Déconnecter tout le monde', reboot: 'Redémarrer le routeur', backup: 'Sauvegarder maintenant', linediag: 'Diagnostic de ligne' };   // kick_user : demandé par le client lui-même (/api/takeover)
app.get('/api/admin/commands', async (req, res) => {
  const zone = req.query.zone;
  const [{ rows }, { rows: [st] }] = await Promise.all([
    db.query(`select id, kind, arg, label, status, created_at, sent_at, done_at from router_commands
               where zone_id=$1 order by id desc limit 20`, [zone]).catch(() => ({ rows: [] })),
    db.query('select policy, ntp, backup_at from router_status where zone_id=$1', [zone]).catch(() => ({ rows: [] })),
  ]);
  res.json({ list: rows, can_reboot: /reboot/.test(st?.policy || ''), policy_known: Boolean(st?.policy), ntp: st?.ntp || null, backup_at: st?.backup_at || null });
});
// ---------------------------------------------------------------- DIAGNOSTIC DE LIGNE À DISTANCE
// Le gérant appuie sur un bouton (sans être sur place). À sa synchro suivante, le routeur mesure lui-même :
//  - chaque point d'accès / antenne : 50 paquets de taille réelle (1400 octets) -> pertes, temps moyen et maximal,
//    et le port du routeur derrière lequel il se trouve ;
//  - la connexion Internet (8.8.8.8), pour savoir si le problème touche toute la zone ;
//  - chaque port du routeur : vitesse négociée (10 / 100 / 1000 Mbit/s), duplex, erreurs de câble, débit en cours.
// Le serveur en tire un verdict clair par ligne (câble abîmé, lien saturé, Internet lent…).
function lineDiagScript(z, cmdId, eqIps) {
  const url = `${PUBLIC_URL}/api/router/linediag?zone=${z.id}&token=${z.router_token}&id=${cmdId}`;
  const ack = `/tool fetch url="${PUBLIC_URL}/api/router/cmd-ack?zone=${z.id}&token=${z.router_token}&id=${cmdId}" mode=https check-certificate=yes output=none`;
  // mesure : chaque réponse est relevée avec son temps (ping « as-value »). Si l'appareil ignore les gros paquets, on refait la mesure
  // avec des petits (beaucoup d'antennes limitent les pings) ; en dernier recours, simple compte des réponses (anciennes versions).
  const pingLoop = (ipExpr, opt) => ` :do { :foreach p in=[/ping ${ipExpr} ${opt} as-value] do={ :if ([:typeof ($p->"seq")] != "nothing") do={ :set s ($s + 1);` +
    ` :local tm ($p->"time"); :if ([:typeof $tm] != "nothing") do={ :set r ($r + 1); :set ts ($ts . [:tostr $tm] . ",") } } } } on-error={};`;
  const probe = (key, ipExpr, size, count) =>
    ` :local s 0; :local r 0; :local ts ""; :local sz ${size};` +
    pingLoop(ipExpr, `count=${count} size=${size} interval=50ms`) +
    ` :if ($r = 0) do={ :set s 0; :set ts ""; :set sz 64;` + pingLoop(ipExpr, 'count=10 interval=100ms') + ' };' +
    ` :if ($s = 0) do={ :set sz 64; :do { :set s 10; :set r [/ping ${ipExpr} count=10 interval=100ms] } on-error={ :set s 0 } };` +
    ` :local pt ""; :do { :local m [/ip arp get [:pick [/ip arp find where address=${ipExpr}] 0] mac-address];` +
    ` :set pt [:tostr [/interface bridge host get [:pick [/interface bridge host find where mac-address=$m] 0] on-interface]] } on-error={};` +
    ` :set d ($d . "\\n${key}=" . ${ipExpr} . ";" . $s . ";" . $r . ";;;;" . $pt . ";" . $ts . ";" . $sz);`;
  return ':do { :local d "v=1";' +
    (eqIps.length ? ` :foreach ip in={${eqIps.map((x) => `"${x}"`).join(';')}} do={${probe('q', '$ip', 1400, 20)} };` : '') +
    ` :do {${probe('w', '"8.8.8.8"', 1000, 20)} } on-error={};` +
    ' :foreach i in=[/interface ethernet find] do={ :local n [/interface ethernet get $i name]; :local st ""; :local rt ""; :local fd "";' +
    ' :do { :local m [/interface ethernet monitor $i once as-value]; :set st [:tostr ($m->"status")]; :set rt [:tostr ($m->"rate")]; :set fd [:tostr ($m->"full-duplex")] } on-error={};' +
    ' :local fc ""; :local re ""; :local te ""; :local rp ""; :local rb ""; :local tb "";' +
    ' :do { :set fc [:tostr [/interface ethernet get $i rx-fcs-error]] } on-error={};' +
    ' :do { :set re [:tostr [/interface get [find name=$n] rx-error]] } on-error={}; :do { :set te [:tostr [/interface get [find name=$n] tx-error]] } on-error={};' +
    ' :do { :set rp [:tostr [/interface get [find name=$n] rx-packet]] } on-error={};' +
    ' :do { :local t [/interface monitor-traffic $n once as-value]; :set rb [:tostr ($t->"rx-bits-per-second")]; :set tb [:tostr ($t->"tx-bits-per-second")] } on-error={};' +
    ' :set d ($d . "\\ni=" . $n . ";" . $st . ";" . $rt . ";" . $fd . ";" . $fc . ";" . $re . ";" . $te . ";" . $rp . ";" . $rb . ";" . $tb) };' +
    ` /tool fetch url="${url}" mode=https check-certificate=yes http-method=post http-header-field="Content-Type: text/plain" http-data=$d output=none; ${ack};` +
    ' :log info "sync-tickets : diagnostic de ligne envoye" } on-error={ :log warning "sync-tickets : diagnostic de ligne impossible" }';
}
db.query(`create table if not exists line_diags (id serial primary key, zone_id uuid not null references zones(id) on delete cascade,
  at timestamptz not null default now(), cmd_id integer, result jsonb not null)`)
  .then(() => db.query("delete from line_diags where at < now() - interval '60 days'")).catch((e) => console.error('line_diags', e.message));
// temps renvoyé par RouterOS : « 1ms », « 0.5ms », « 00:00:00.001234 » ou « 1ms234us » selon la version -> millisecondes
function rosMs(v) {
  const s = String(v || '').trim(); if (!s) return null;
  let m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(s);
  if (m) return Math.round(((+m[1] * 3600 + +m[2] * 60 + +m[3]) * 1000) * 10) / 10;
  let ms = 0, hit = false;
  for (const [, n, u] of s.matchAll(/(\d+(?:\.\d+)?)(ms|us|s)/g)) { hit = true; ms += u === 's' ? +n * 1000 : u === 'ms' ? +n : +n / 1000; }
  if (hit) return Math.round(ms * 10) / 10;
  return /^\d+(\.\d+)?$/.test(s) ? +s : null;
}
const rosRate = (v) => { const m = /^([\d.]+)\s*([MG])bps$/i.exec(String(v || '')); return m ? Math.round(+m[1] * (m[2].toUpperCase() === 'G' ? 1000 : 1)) : null; };   // Mbit/s
const numOr = (v) => (/^\d+$/.test(String(v || '')) ? +v : null);
function diagPort(p) {
  const issues = [];
  if (p.status && !/link-ok/.test(p.status)) return { ...p, level: 'off', verdict: 'Rien de branché (ou câble coupé)' };
  if (p.rate === 10) issues.push(['bad', 'Port bloqué à 10 Mbit/s : câble ou prise RJ45 abîmé, à refaire (ou câble trop long)']);
  if (p.duplex === 'false') issues.push(['bad', 'Liaison en demi-duplex : mauvaise négociation, câble ou équipement à vérifier']);
  if (p.fcs != null && p.fcs > 50 && p.rx_packets && p.fcs / p.rx_packets > 0.0005) issues.push(['bad', `Erreurs de câble (${p.fcs} paquets abîmés) : câble ou prise défectueux`]);
  if (p.rate && p.load_mbps != null && p.load_mbps > p.rate * 0.8) issues.push(['warn', `Port presque saturé (${p.load_mbps} Mbit/s sur ${p.rate})`]);
  if (p.rate === 100 && !issues.length) issues.push(['info', 'Port à 100 Mbit/s : correct pour une trentaine de clients ; si tout le matériel est gigabit, un fil du câble est peut-être coupé']);
  const lvl = issues.some((x) => x[0] === 'bad') ? 'bad' : issues.some((x) => x[0] === 'warn') ? 'warn' : 'ok';
  return { ...p, level: lvl, verdict: issues.length ? issues.map((x) => x[1]).join(' · ') : 'Bon' };
}
function diagProbe(q, port, wan) {
  const loss = q.sent ? Math.round((q.sent - q.recv) / q.sent * 1000) / 10 : null, out = { ...q, loss };
  if (!q.recv) return { ...out, level: 'bad', verdict: wan ? 'Internet ne répond pas : la connexion de la zone est coupée' : 'Ne répond pas : éteint, débranché, ou adresse IP changée' };
  const issues = [];
  if (loss >= 5) issues.push(['bad', `${loss} % de pertes`]); else if (loss >= 1) issues.push(['warn', `${loss} % de pertes`]);
  if (wan) {
    if (q.avg > 150) issues.push(['warn', `Internet lent (${q.avg} ms de moyenne)`]);
    const lvl = issues.some((x) => x[0] === 'bad') ? 'bad' : issues.length ? 'warn' : 'ok';
    return { ...out, level: lvl, verdict: lvl === 'ok' ? 'Connexion Internet bonne : le problème est sur le réseau de la zone, pas chez le fournisseur'
      : issues.map((x) => x[1]).join(' · ') + ' : la connexion Internet elle-même est mauvaise, toute la zone est touchée (voir le fournisseur ou l\'antenne Internet)' };
  }
  if (q.avg != null && q.avg > 20) issues.push(['warn', `réponse lente (${q.avg} ms en moyenne)`]);
  else if (q.max != null && q.max > 150) issues.push(['warn', `pics de lenteur (jusqu'à ${q.max} ms)`]);
  if (port && port.level === 'bad') issues.push(['bad', 'son port (' + port.name + ') : ' + port.verdict]);
  if (q.size && q.size < 1000 && !wan) issues.push(['info', 'mesuré avec de petits paquets : cet appareil ignore les gros pings (réglage de l\'antenne, sans gravité)']);
  let lvl = issues.some((x) => x[0] === 'bad') ? 'bad' : issues.some((x) => x[0] === 'warn') ? 'warn' : 'ok';
  let why = '';
  if (lvl !== 'ok' && !(port && port.level === 'bad'))
    why = ' : lien saturé ou fragile entre le routeur et cet appareil (liaison radio mal alignée, répéteur en cascade, switch, ou câble abîmé). Si plusieurs appareils de la même ligne sont touchés, le problème est en amont, sur leur partie commune.';
  const note = issues.filter((x) => x[0] === 'info').map((x) => ' (' + x[1] + ')').join('');
  return { ...out, level: lvl, verdict: lvl === 'ok' ? 'Bon' + note + ' : la ligne jusqu\'à cet appareil est saine (si les clients restent lents ici : couverture Wi-Fi, trop de clients, ou plafond de la branche)' : issues.map((x) => x[1]).join(' · ') + why };
}
app.post('/api/router/linediag', express.text({ type: () => true, limit: '100kb' }), async (req, res) => {
  const z = await checkRouter(req, res); if (!z) return;
  try {
    const probes = [], ports = []; let wan = null;
    for (const line of String(req.body || '').split(/\r?\n/)) {
      const i = line.indexOf('='); if (i < 1) continue;
      const k = line.slice(0, i), f = line.slice(i + 1).split(';');
      if (k === 'q' || k === 'w') {
        const q = { ip: (k === 'w' ? /^\d{1,3}(\.\d{1,3}){3}$/ : IPV4).test(f[0] || '') ? f[0] : null, sent: numOr(f[1]) || 0, recv: numOr(f[2]) || 0, min: rosMs(f[3]), avg: rosMs(f[4]), max: rosMs(f[5]), port: txt(f[6], 30) || null, size: numOr(f[8]) };
        const T = String(f[7] || '').split(',').map(rosMs).filter((x) => x != null).slice(0, 60);
        if (T.length && q.avg == null) { q.min = Math.min(...T); q.max = Math.max(...T); q.avg = Math.round(T.reduce((a, x) => a + x, 0) / T.length * 10) / 10; }
        if (q.recv > q.sent) q.recv = q.sent;
        if (!q.ip) continue;
        if (k === 'w') wan = q; else if (probes.length < 40) probes.push(q);
      } else if (k === 'i' && ports.length < 30) {
        const rb = numOr(f[8]), tb = numOr(f[9]);
        ports.push({ name: txt(f[0], 30), status: txt(f[1], 20), rate: rosRate(f[2]), duplex: txt(f[3], 6), fcs: numOr(f[4]), rx_err: numOr(f[5]), tx_err: numOr(f[6]), rx_packets: numOr(f[7]),
          load_mbps: rb != null || tb != null ? Math.round(Math.max(rb || 0, tb || 0) / 1e5) / 10 : null });
      }
    }
    const P = ports.map(diagPort), byName = Object.fromEntries(P.map((p) => [p.name, p]));
    const { rows: eqs } = await db.query('select id, name, kind, model, ip, branch from equipments where zone_id=$1', [z.id]);
    const E = probes.map((q) => { const e = eqs.find((x) => x.ip === q.ip) || {}; return { ...diagProbe(q, byName[q.port], false), name: e.name || q.ip, branch: e.branch || null, kind: e.kind || null, model: e.model || null }; });
    const W = wan ? diagProbe(wan, null, true) : null;
    const bad = E.filter((x) => x.level === 'bad').length + P.filter((x) => x.level === 'bad').length, warn = E.filter((x) => x.level === 'warn').length + P.filter((x) => x.level === 'warn').length;
    const summary = W && W.level !== 'ok' ? W.verdict
      : bad ? `${bad} problème(s) trouvé(s) : regarde les lignes en rouge.` : warn ? `${warn} point(s) à surveiller (en orange).`
      : 'Aucun problème de câble ni de lien trouvé. Si une ligne reste lente : couverture Wi-Fi, trop de clients sur un point d\'accès, ou plafond de débit de la branche.';
    const result = { wan: W, equipments: E, ports: P, summary, level: (W && W.level === 'bad') || bad ? 'bad' : (W && W.level === 'warn') || warn ? 'warn' : 'ok' };
    await db.query('insert into line_diags(zone_id, cmd_id, result) values($1,$2,$3)', [z.id, Number(req.query.id) || null, JSON.stringify(result)]);
    await db.query("update router_commands set status='done', done_at=now() where id=$1 and zone_id=$2", [Number(req.query.id) || 0, z.id]).catch(() => {});
    res.type('text/plain').send('# ok\n');
  } catch (e) { console.error('linediag', e.message); res.status(400).type('text/plain').send('# erreur\n'); }
});
app.post('/api/admin/linediag', async (req, res) => {
  const zone = String(req.body?.zone || '');
  if (!UUID.test(zone)) return res.status(400).json({ error: 'Zone inconnue' });
  const { rows: [dup] } = await db.query("select id from router_commands where zone_id=$1 and kind='linediag' and status in ('pending','sent')", [zone]);
  const id = dup ? dup.id : (await db.query("insert into router_commands(zone_id,kind,label) values($1,'linediag','Diagnostic de ligne') returning id", [zone])).rows[0].id;
  wake(zone);
  res.json({ id });
});
app.get('/api/admin/health', async (req, res) => {
  try {
    const zone = String(req.query.zone || ''); if (!UUID.test(zone)) return res.status(400).json({ error: 'Zone inconnue' });
    const h = await networkHealth(db, zone); if (!h) return res.status(404).json({ error: 'Zone inconnue' });
    const { rows: [c] } = await db.query("select 1 from router_commands where zone_id=$1 and kind='linediag' and status in ('pending','sent') and created_at > now() - interval '10 minutes'", [zone]);
    res.set('Cache-Control', 'no-store').json({ ...h, measuring: !!c });
  } catch (e) { console.error('health', e.message); res.status(500).json({ error: 'Santé du réseau indisponible' }); }
});
app.get('/api/admin/linediag', async (req, res) => {
  const zone = String(req.query.zone || '');
  if (!UUID.test(zone)) return res.status(400).json({ error: 'Zone inconnue' });
  const [{ rows: [last] }, { rows: [cmd] }] = await Promise.all([
    db.query('select id, at, cmd_id, result from line_diags where zone_id=$1 order by id desc limit 1', [zone]),
    db.query("select id, status, created_at, sent_at from router_commands where zone_id=$1 and kind='linediag' order by id desc limit 1", [zone]),
  ]);
  res.set('Cache-Control', 'no-store').json({ last: last || null, cmd: cmd || null });
});
app.post('/api/admin/commands', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    if (!CMD_LABEL[b.kind]) throw new Error('Commande inconnue');
    let arg = null;
    if (b.kind === 'kick') { arg = normMac(b.mac); if (!MAC_RE.test(arg)) throw new Error('Adresse MAC invalide'); }
    // pas de doublon : un redémarrage déjà en attente suffit
    if (b.kind !== 'kick') {
      const { rows: [dup] } = await db.query("select 1 from router_commands where zone_id=$1 and kind=$2 and status in ('pending','sent')", [z.id, b.kind]);
      if (dup) throw new Error('Cette commande est déjà en attente : le routeur l\'exécute à sa prochaine synchro.');
    }
    const label = String(b.label || '').slice(0, 60) || null;
    const { rows: [c] } = await db.query('insert into router_commands(zone_id,kind,arg,label) values($1,$2,$3,$4) returning id', [z.id, b.kind, arg, label]);
    res.json({ id: c.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/commands/:id', async (req, res) => {   // annuler une commande pas encore partie
  const { rowCount } = await db.query("delete from router_commands where id=$1 and zone_id=$2 and status='pending'", [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  rowCount ? res.json({ ok: true }) : res.status(409).json({ error: 'Déjà envoyée au routeur : impossible d\'annuler' });
});

// ---------------------------------------------------------------- ACCÈS LIBRES (sans code) / APPAREILS BLOQUÉS
const normMac = (m) => String(m || '').trim().toUpperCase().replace(/-/g, ':');
// Durée de l'accès libre : en heures (hours) ou en jours (days) à partir de maintenant ; vide = toujours
function accessUntil(b) {
  const h = b.hours !== undefined && b.hours !== null && b.hours !== '' ? Number(String(b.hours).replace(',', '.'))
          : b.days ? Number(b.days) * 24 : null;
  if (h === null) return null;
  if (!Number.isFinite(h) || h < 0.25 || h > 87600) throw new Error('Durée : de 15 minutes (0,25 h) à 10 ans');
  return new Date(Date.now() + Math.round(h * 3600) * 1000);
}
// Débit maximum (Mbit/s, dans chaque sens) : vide ou 0 = sans limite
function devRate(v) {
  if (v === null || v === '' || v === undefined || Number(String(v).replace(',', '.')) === 0) return null;
  const k = Math.round(Number(String(v).replace(',', '.')) * 1000);
  if (!(k >= 128 && k <= 1000000)) throw new Error('Débit : de 0,128 à 1000 Mbit/s (vide = sans limite)');
  return k;
}
// Changer la durée d'un appareil déjà enregistré (repart de maintenant ; vide = toujours)
app.patch('/api/admin/devices/:id', async (req, res) => {
  try {
    const b = req.body || {}, set = {};
    if (b.hours !== undefined || b.days !== undefined || b.rate_m === undefined) set.expires_at = accessUntil(b);
    if (b.rate_m !== undefined) set.rate_k = devRate(b.rate_m);
    const keys = Object.keys(set);
    const { rowCount } = await db.query(`update device_access set ${keys.map((k, i) => `${k}=$${i + 3}`).join(',')} where id=$1 and zone_id=$2`, [req.params.id, b.zone, ...keys.map((k) => set[k])]);
    rowCount ? res.json({ ok: true, ...set }) : res.status(404).json({ error: 'Appareil inconnu' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Tous les appareils présents sur le réseau des clients, en deux groupes : avec internet (code, compte, accès libre) et sans internet
app.get('/api/admin/netdevices', async (req, res) => {
  const zone = String(req.query.zone || '');
  if (!UUID.test(zone)) return res.status(400).json({ error: 'Zone invalide' });
  const { rows: [st] } = await db.query(`select sessions, hosts, bypassed, conflicts, reported_at, reported_at > now() - interval '10 minutes' as fresh
      from router_status where zone_id=$1`, [zone]).catch(() => ({ rows: [] }));
  if (!st) return res.json({ at: null, fresh: false, online: [], offline: [], conflicts: null });
  const [{ rows: acc }, { rows: eq }] = await Promise.all([
    db.query('select mac, name, kind from device_access where zone_id=$1', [zone]).catch(() => ({ rows: [] })),
    db.query('select mac, name from equipments where zone_id=$1 and mac is not null', [zone]).catch(() => ({ rows: [] })),
  ]);
  const known = new Map([...eq.map((e) => [String(e.mac).toUpperCase(), { name: e.name, eq: true }]), ...acc.map((a) => [String(a.mac).toUpperCase(), { name: a.name, kind: a.kind }])]);
  const sessions = st.sessions || [];
  const users = [...new Set(sessions.map((x) => x.user).filter((u) => u && !/^T-/i.test(u)))];
  const plans = new Map();
  if (users.length) {
    const { rows } = await db.query(`select t.code as u, p.label from tickets t join pricings p on p.id=t.pricing_id where t.zone_id=$1 and t.code = any($2)
       union all select a.login, p.label from accounts a left join pricings p on p.zone_id=a.zone_id and p.profile=a.profile and not p.archived where a.zone_id=$1 and a.login = any($3)`,
      [zone, users.map((u) => u.toUpperCase()), users.map((u) => u.toLowerCase())]).catch(() => ({ rows: [] }));
    for (const x of rows) plans.set(String(x.u).toUpperCase(), x.label || 'compte client');
  }
  const DTX = { phone: 'Téléphone', tablet: 'Tablette', pc: 'Ordinateur', tv: 'Télévision' };
  const dev = (mac, hn, ip) => { const i = devInfo(hn, mac), k = known.get(String(mac || '').toUpperCase());
    return { mac, ip, name: k?.name || i.host || '', type: DTX[i.dt] || '', brand: i.db || '', equipment: !!k?.eq }; };
  const online = [
    ...sessions.map((x) => ({ ...dev(x.mac, x.host, x.ip), via: /^T-/i.test(x.user || '') ? 'essai' : 'code', code: /^T-/i.test(x.user || '') ? '' : x.user,
      plan: plans.get(String(x.user || '').toUpperCase()) || (/^T-/i.test(x.user || '') ? 'essai gratuit' : ''), up: x.up, dl: x.dl, ul: x.ul, left: x.left })),
    ...(st.bypassed || []).map((h) => ({ ...dev(h.mac, h.name, h.ip), via: 'libre' })),
  ];
  const offline = (st.hosts || []).map((h) => ({ ...dev(h.mac, h.name, h.ip), blocked: known.get(h.mac)?.kind === 'block' }));
  const conflicts = st.conflicts == null ? null : st.conflicts.map((c) => ({ ...c, name: known.get(c.mac)?.name || '', why: CONF_TXT[c.kind] || '' }));
  res.set('Cache-Control', 'no-store').json({ at: st.reported_at, fresh: !!st.fresh, online, offline, conflicts });
});
app.get('/api/admin/devices', async (req, res) => {
  const zone = req.query.zone;
  const [{ rows: list }, { rows: [st] }, { rows: [z] }] = await Promise.all([
    db.query(`select id, mac, name, kind, expires_at, created_at, rate_k, (expires_at is not null and expires_at <= now()) as expired
                from device_access where zone_id=$1 order by kind, name`, [zone]).catch(() => ({ rows: [] })),
    db.query("select hosts, reported_at > now() - interval '10 minutes' as fresh from router_status where zone_id=$1", [zone]).catch(() => ({ rows: [] })),
    db.query('select devices_hash from zones where id=$1', [zone]).catch(() => ({ rows: [] })),
  ]);
  const known = new Set(list.map((d) => d.mac));
  res.json({ list, applied: z ? (await devicesScript(zone)).hash === z.devices_hash : false,
    waiting: st?.fresh ? (st.hosts || []).filter((h) => !known.has(h.mac)) : [] });
});
app.post('/api/admin/devices', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const mac = normMac(b.mac);
    if (!MAC_RE.test(mac)) throw new Error('Adresse MAC invalide (ex. AA:BB:CC:11:22:33)');
    const name = String(b.name || '').trim().slice(0, 40);
    if (name.length < 2) throw new Error('Nom de l\'appareil : 2 caractères minimum');
    const kind = b.kind === 'block' ? 'block' : 'bypass';
    const exp = accessUntil(b), rk = kind === 'block' ? null : devRate(b.rate_m);
    const { rows: [r] } = await db.query(`
      insert into device_access(zone_id,mac,name,kind,expires_at,rate_k) values($1,$2,$3,$4,$5,$6)
      on conflict (zone_id, mac) do update set name=excluded.name, kind=excluded.kind, expires_at=excluded.expires_at, rate_k=excluded.rate_k returning id`,
      [z.id, mac, name, kind, exp, rk]);
    res.json({ id: r.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/devices/:id', async (req, res) => {
  const { rowCount } = await db.query('delete from device_access where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Appareil inconnu' });
});

// « Écrire au gérant » : conversations dans le tableau de bord (et dans WiFi Pro pour les revendeurs choisis)
const SUP = {
  async listWait(req, zone) {
    const get = async () => { const o = await this.list(zone); o.st = sha(JSON.stringify(o)).slice(0, 24); return o; };
    let out = await get();
    if (req.query.st && req.query.st === out.st) { await rtWait(req, 'z:' + zone, 25000); if (req.destroyed) return null; out = await get(); }
    return out;
  },
  async getWait(req, zone, id, phones) {
    const st = async () => {
      const { rows: [x] } = await db.query(`select coalesce((select max(id) from support_msgs where thread_id=$1),0)::text || '.' || (case when admin_unread=0 then 1 else 0 end) || '.' || (case when closed then 1 else 0 end) as s
        from support_threads where id=$1 and zone_id=$2`, [id, zone]).catch(() => ({ rows: [] }));
      return x ? x.s + '.' + (rtTyping(id).client ? 1 : 0) : null;
    };
    if (req.query.st && req.query.st === await st()) { await rtWait(req, 't:' + id, rtTyping(id).client ? 6500 : 25000); if (req.destroyed) return undefined; }
    const r = await this.get(zone, id, phones); if (!r) return null;
    r.st = await st(); r.typing = rtTyping(id).client; return r;
  },
  // Tous les clients de la zone : les conversations, puis les comptes Mon Wi-Fi qui n'ont encore rien écrit (id vide).
  // active : a un code encore valable ou du temps sur son compte ; online : connecté au dernier relevé du routeur.
  async list(zone) {
    const { rows: [rs] } = await db.query('select sessions, reported_at from router_status where zone_id=$1', [zone]).catch(() => ({ rows: [] }));
    const on = rs?.reported_at && Date.now() - new Date(rs.reported_at) < 10 * 60_000 ? (rs.sessions || []).map((x) => String(x.user || '').toUpperCase()).filter(Boolean) : [];
    const { rows } = await db.query(`
      with tk as (select client_id, upper(code) as login, sold_at is not null or first_used_at is not null as sold from tickets where zone_id=$1 and not expired and not disabled and not retire
                    and removed_at is null and merged_into is null and redeemed_acct is null and (client_id is not null or sold_at is not null or first_used_at is not null)),
      ac as (select client_id, upper(login) as login from accounts where zone_id=$1 and not expired and not disabled and credit_s > used_s),
      act as (select client_id, login from tk where sold union all select client_id, login from ac),
      th as (select t.*, coalesce(t.client_id, (select c.id from clients c where c.phone=t.phone)) as cid from support_threads t where t.zone_id=$1 order by t.last_at desc limit 1000),
      p as (select id, cid, name, phone, mac, login, created_at, last_at, unread, closed from th
        union all select null, c.id, trim(concat_ws(' ', c.first_name, c.last_name)), c.phone, null, null, c.created_at, null, 0, false from clients c
          where (c.zone_id=$1 or exists (select 1 from tickets t where t.client_id=c.id and t.zone_id=$1)) and not exists (select 1 from th where th.cid=c.id))
      select p.id, p.cid as client_id, p.name, p.phone, p.mac, p.login, p.created_at, p.last_at, p.unread, p.closed, m.body as last_body, m.from_admin as last_admin, m.author as last_author,
             (p.cid in (select client_id from act where client_id is not null) or upper(p.login) in (select login from act)) is true as active,
             (p.cid in (select client_id from act where client_id is not null and login = any($2)) or upper(p.login) = any($2)) is true as online
        from p left join lateral (select body, from_admin, author from support_msgs m where m.thread_id=p.id order by m.id desc limit 1) m on true
       order by (p.unread > 0) desc, (m.body is null), p.closed, p.last_at desc nulls last, lower(p.name), p.cid`, [zone, on]).catch((e) => { console.error('messages clients', e.message); return { rows: [] }; });
    rows.forEach((t) => { if (t.online) t.active = true; });
    return { list: rows, unread: rows.reduce((n, t) => n + (t.unread || 0), 0) };
  },
  // Ouvrir la conversation d'un client, même s'il n'a jamais écrit
  async open(zone, clientId) {
    if (!UUID.test(String(zone || '')) || !/^\d+$/.test(String(clientId || ''))) throw new Error('Requête invalide');
    const { rows: [c] } = await db.query(`select c.id, c.phone, trim(concat_ws(' ', c.first_name, c.last_name)) as name from clients c
       where c.id=$2 and (c.zone_id=$1 or exists (select 1 from tickets t where t.client_id=c.id and t.zone_id=$1))`, [zone, clientId]);
    if (!c) throw new Error('Client introuvable');
    const q = 'select id from support_threads where zone_id=$1 and client_id=$2 order by last_at desc limit 1';
    let { rows: [t] } = await db.query(q, [zone, c.id]);
    if (!t) ({ rows: [t] } = await db.query('insert into support_threads(zone_id, token_hash, name, phone, client_id) values($1,$2,$3,$4,$5) returning id',
      [zone, sha(crypto.randomBytes(24).toString('hex')), c.name.slice(0, 40) || 'Client', c.phone, c.id]));
    return { id: t.id };
  },
  async get(zone, id, phones = true) {
    const { rows: [t] } = await db.query('select id, name, phone, mac, login, created_at, closed, admin_unread from support_threads where id=$1 and zone_id=$2', [id, zone]).catch(() => ({ rows: [] }));
    if (!t) return null;
    const { rows: msgs } = await db.query(`select ${SUP_MSG_COLS} from support_msgs m ${SUP_MSG_JOIN} where m.thread_id=$1 order by m.id`, [t.id]);
    // lu par le gérant : le client voit ✓✓ bleus aussitôt
    const { rowCount: read } = await db.query('update support_threads set unread=0 where id=$1 and unread>0', [t.id]);
    if (read) rtPing('t:' + t.id, 'z:' + zone);
    t.seen = !t.admin_unread; delete t.admin_unread;   // le client a lu les réponses
    if (!phones) { t.phone = maskPhone(t.phone); t.mac = null; }
    return { thread: t, msgs };
  },
  async reply(zone, id, text, author) {
    const body = supText(text, 1000);
    if (!body) throw new Error('Écris ta réponse');
    const { rowCount } = await db.query('update support_threads set last_at=now(), unread=0, admin_unread=admin_unread+1, closed=false where id=$1 and zone_id=$2', [id, zone]);
    if (!rowCount) return false;
    await db.query('insert into support_msgs(thread_id, from_admin, author, body) values($1,true,$2,$3)', [id, author, body]);
    { const x = RT.typing.get(String(id)); if (x) x.s = 0; }
    rtPing('t:' + id, 'z:' + zone);
    return true;
  },
  // Code vendu envoyé dans la conversation Mon Wi-Fi du client (choisie dans la liste, ou retrouvée par son numéro)
  async sendCode(zone, b, author, resellerId) {
    const code = String(b.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const { rows: [t] } = await db.query(`select t.id, t.code, p.label from tickets t join pricings p on p.id=t.pricing_id
       where t.zone_id=$1 and t.code=$2 and not t.retire and not t.disabled and not t.expired order by t.id desc limit 1`, [zone, code]).catch(() => ({ rows: [] }));
    if (!t) throw new Error('Code introuvable ou plus valable');
    if (resellerId) {   // un revendeur n'envoie que les codes qu'il a vendus
      const { rows: [mine] } = await db.query("select 1 from payments where ticket_id=$1 and reseller_id=$2 and status='success'", [t.id, resellerId]);
      if (!mine) throw new Error('Tu ne peux envoyer que les codes que tu as vendus');
    }
    // le code va dans le compte Mon Wi-Fi du numéro (marqué « envoyé », un seul numéro possible) ;
    // si le client a une conversation, il y reçoit aussi un message
    let th = null, tel = null;
    if (b.thread) {
      ({ rows: [th] } = await db.query('select t.id, coalesce(c.phone, t.phone) as phone from support_threads t left join clients c on c.id=t.client_id where t.id=$1 and t.zone_id=$2', [b.thread, zone]).catch(() => ({ rows: [] })));
      if (!th) throw new Error('Conversation introuvable');
      tel = th.phone || null;
    } else if (String(b.phone || '').replace(/\D/g, '')) tel = b.phone;
    else throw new Error('Entre le numéro du client, ou choisis sa conversation');
    let out = { ok: true };
    if (tel) out = await shareTicket(t.id, zone, tel, author).catch((er) => { throw new Error(er.message); });
    if (!th && out.phone) ({ rows: [th] } = await db.query(`select t.id from support_threads t left join clients c on c.id=t.client_id
       where t.zone_id=$1 and coalesce(c.phone, t.phone)=$2 order by t.last_at desc limit 1`, [zone, out.phone]));
    if (!th) return out;
    const { rows: [dup] } = await db.query('select 1 from support_msgs where thread_id=$1 and code=$2', [th.id, t.code]);
    if (dup) return { ...out, thread: th.id };
    const body = `🎟️ Ton code Wi-Fi : ${t.code} (${t.label}). Il est enregistré dans ton application Mon Wi-Fi.`;
    await db.query('update support_threads set last_at=now(), admin_unread=admin_unread+1, closed=false where id=$1', [th.id]);
    await db.query('insert into support_msgs(thread_id, from_admin, author, body, code) values($1,true,$2,$3,$4)', [th.id, author, body, t.code]);
    rtPing('t:' + th.id, 'z:' + zone);
    return { ...out, thread: th.id };
  },
  async typing(zone, id, name) {
    const { rows: [t] } = await db.query('select id from support_threads where id=$1 and zone_id=$2', [id, zone]).catch(() => ({ rows: [] }));
    if (t) rtSetTyping(t.id, 's', name);
    return !!t;
  },
  async close(zone, id, closed) {
    const { rowCount } = await db.query('update support_threads set closed=$3, unread=0 where id=$1 and zone_id=$2', [id, zone, !!closed]).catch(() => ({ rowCount: 0 }));
    if (rowCount) rtPing('t:' + id, 'z:' + zone);
    return rowCount > 0;
  },
};
async function codeToThread(paymentId) {
  try {
    const { rows: [x] } = await db.query(`select p.zone_id, p.phone, p.client_id, p.thread_id, t.id as tid, t.code, pr.label, r.name as rs
        from payments p join tickets t on t.id=p.ticket_id join pricings pr on pr.id=t.pricing_id left join resellers r on r.id=p.reseller_id
       where p.id=$1 and p.status='success' and p.account_id is null`, [paymentId]);
    if (!x) return;
    await claimTicket(x.client_id, x.tid);   // acheté depuis Mon Wi-Fi : le code est à ce compte
    const { rows: [th] } = x.thread_id ? { rows: [{ id: x.thread_id }] } : x.client_id
      ? await db.query('select id from support_threads where zone_id=$1 and client_id=$2 order by last_at desc limit 1', [x.zone_id, x.client_id])
      : x.phone ? await db.query('select id from support_threads where zone_id=$1 and phone=$2 order by last_at desc limit 1', [x.zone_id, x.phone]) : { rows: [] };
    if (!th) return;
    const { rows: [dup] } = await db.query('select 1 from support_msgs where thread_id=$1 and code=$2', [th.id, x.code]);
    if (dup) return;
    const body = `🎟️ Ton code Wi-Fi : ${x.code} (${x.label}). Il est enregistré dans ton application Mon Wi-Fi.`;
    await db.query('update support_threads set last_at=now(), closed=false where id=$1', [th.id]);
    await db.query('insert into support_msgs(thread_id, from_admin, author, body, code) values($1,true,$2,$3,$4)', [th.id, x.rs || 'Gérant', body, x.code]);
    rtPing('t:' + th.id, 'z:' + x.zone_id);
  } catch (e) { console.error('codeToThread', e.message); }
}
const supNF = (res) => res.status(404).json({ error: 'Conversation inconnue' });
app.get('/api/admin/support', async (req, res) => { const r = await SUP.listWait(req, req.query.zone); if (r) res.set('Cache-Control', 'no-store').json(r); });
// Paiements Wave par lien : liste (avec la capture) et validation / refus
const WAVE = {
  async list(zone, all) {
    const { rows: [zz] } = await db.query("select (wavebiz->>'sid') is not null as auto from zones where id=$1", [zone]).catch(() => ({ rows: [] }));
    const { rows } = await db.query(`select id, ref, method, pricing_label || case when due is not null then ' · payé par le vendeur ' || coalesce((select name from resellers s where s.id=payments.reseller_id), '') else '' end as label,
        coalesce(due, amount) as amount, case when due is not null then coalesce(pay_phone, phone) else phone end as phone, status, created_at, proof_at, case when status='pending' then proof end as proof, review_note, reviewed_by, completed_at,
        (account_id is not null) as recharge, (select code from tickets t where t.id=payments.ticket_id) as code,
        -- même capture envoyée pour un autre achat
        (select json_agg(json_build_object('status', y.status, 'at', coalesce(y.proof_at, y.created_at), 'phone', y.phone, 'label', y.pricing_label) order by y.created_at)
           from payments y where y.zone_id=payments.zone_id and y.id<>payments.id and payments.proof_hash is not null and y.proof_hash=payments.proof_hash) as same_proof,
        -- autres demandes du même numéro dans les 24 h (même demande faite plusieurs fois)
        (select count(*)::int from payments y where y.zone_id=payments.zone_id and y.id<>payments.id and y.manual and y.phone=payments.phone
            and y.created_at between payments.created_at - interval '24 hours' and payments.created_at + interval '24 hours') as same_phone,
        -- paiements du même montant, même moyen, déjà validés à moins de 2 h : un seul vrai paiement pour plusieurs demandes ?
        (select json_agg(json_build_object('at', coalesce(y.proof_at, y.created_at), 'phone', y.phone) order by y.created_at)
           from payments y where y.zone_id=payments.zone_id and y.id<>payments.id and y.manual and y.status in ('success','paid_no_stock')
            and y.amount=payments.amount and y.method is not distinct from payments.method
            and abs(extract(epoch from coalesce(y.proof_at, y.created_at) - coalesce(payments.proof_at, payments.created_at))) < 7200) as near
      from payments where zone_id=$1 and manual and (proof_at is not null or status <> 'pending' or created_at > now() - interval '24 hours')
        and (${all ? "created_at > now() - interval '30 days'" : "status='pending'"})
        ${zz?.auto && !all ? 'and due is null' : ''}   -- vente d'un vendeur : validée toute seule par Wave Business, jamais à la main
      order by (status='pending') desc, coalesce(proof_at, created_at) desc limit 60`, [zone]).catch(() => ({ rows: [] }));
    return { list: rows, pending: rows.filter((r) => r.status === 'pending').length };
  },
  async review(zone, id, b, who) {
    if (!UUID.test(String(id))) throw new Error('Paiement inconnu');
    const { rows: [p] } = await db.query("select * from payments where id=$1 and zone_id=$2 and manual", [id, zone]);
    if (!p) throw new Error('Paiement inconnu');
    if (p.status !== 'pending') throw new Error('Déjà traité' + (p.reviewed_by ? ' par ' + p.reviewed_by : ''));
    if (b.action === 'no') {
      const note = String(b.note || '').replace(/[<>]/g, '').trim().slice(0, 200) || `Paiement non retrouvé sur le compte ${MAN_NAME[p.method] || 'Wave'}.`;
      await db.query("update payments set status='failed', completed_at=now(), review_note=$2, reviewed_by=$3 where id=$1 and status='pending'", [p.id, note, who]);
      return { ok: true, status: 'failed' };
    }
    if (b.action !== 'ok') throw new Error('Action inconnue');
    await db.query('update payments set reviewed_by=$2 where id=$1', [p.id, who]);
    let code = null;
    if (p.account_id) await creditPayment(p.id, p.method || 'WAVE');
    else ({ rows: [{ assign_ticket: code }] } = await db.query('select assign_ticket($1,$2)', [p.id, p.method || 'WAVE']));
    const { rows: [n] } = await db.query('select status from payments where id=$1', [p.id]);
    if (p.reseller_id && p.due != null && ['success', 'paid_no_stock'].includes(n.status)) await sellerWaveShares(p.id).catch((e) => console.error('parts vente Wave', e.message));
    if (n.status === 'success') { codeToThread(p.id); passRelog(p.id); }
    if (n.status === 'paid_no_stock') throw new Error('Paiement validé, mais plus aucun code en stock pour ce forfait : ajoute des codes, le client le recevra.');
    return { ok: true, status: n.status, code };
  },
};
app.get('/api/admin/wave', async (req, res) => res.json(await WAVE.list(req.query.zone, req.query.all)));
// ---------------------------------------------------------------- ACHATS : tous les achats et tentatives d'achat
// Pour chacun : état (à valider, validé, refusé, échoué, en attente, annulé), dates, et comment il a été validé
// (automatiquement : paiement en ligne, Wave Business ; ou à la main : par qui).
// ---------------------------------------------------------------- RÉINITIALISATION (gérant, tableau de bord uniquement)
// Efface des données d'activité d'une zone ou de toutes les zones (par ex. les ventes faites pendant les essais).
// Barrières contre les accidents :
//   1. tableau de bord seulement (pas depuis l'application WiFi Pro) ;
//   2. aperçu obligatoire de ce qui sera effacé, avec une phrase de confirmation tirée au hasard à recopier ;
//   3. mot de passe du gérant retapé (les erreurs comptent dans le blocage de 30 minutes) ;
//   4. au moins 15 secondes entre l'aperçu et l'effacement, aperçu valable 10 minutes et une seule fois ;
//   5. copie de secours automatique, gardée 30 jours, qui permet de tout remettre en place ;
//   6. inscrit dans l'historique et signalé sur Telegram.
// La configuration n'est jamais touchée : zones, forfaits, routeurs, vendeurs, codes, publicités, promos.
const RS_CHILD = (t, col, parent) => ({ t, w: `${col} in (select id from ${parent} where zone_id = any($1))` });
const RC_BASE = "zone_id = any($1) and not retire and not exists (select 1 from promos o where o.zone_id=tickets.zone_id and o.shared and o.code=tickets.code and o.active and (o.ends_at is null or o.ends_at > now()))";
const RESET_SECTIONS = {
  codes_done: { label: 'Codes terminés', desc: 'Codes expirés, épuisés, suspendus ou ajoutés à un autre code. Aucun client n\'est touché : ils sont retirés des listes et du routeur.',
    tables: [], retire: RC_BASE + ' and (expired or disabled or merged_into is not null)' },
  codes_live: { label: 'Codes vendus ou en cours', desc: 'Codes vendus pas encore utilisés et codes en cours d\'utilisation. ⚠️ Les clients concernés perdent leur accès (déconnectés à la synchro suivante) : pour effacer des essais seulement.',
    tables: [], retire: RC_BASE + " and not expired and not disabled and merged_into is null and (status='sold' or first_used_at is not null)" },
  codes_stock: { label: 'Codes en stock (vente en ligne)', desc: 'Codes pas encore vendus. Ils sont remplacés aussitôt par des codes neufs à la synchro suivante : la vente en ligne continue. Les tickets papier ne sont pas touchés.',
    tables: [], retire: RC_BASE + " and not expired and not disabled and merged_into is null and status<>'sold' and first_used_at is null and channel='online'" },
  sales: { label: 'Ventes et achats', desc: 'Toutes les ventes, achats et tentatives d\'achat (chiffre d\'affaires remis à zéro), l\'historique des soldes des vendeurs et leurs soldes, et les opérations notées dans la comptabilité (dépenses, apports, retraits). Les codes déjà vendus continuent de fonctionner.',
    tables: [{ t: 'payments', w: 'zone_id = any($1)' }, RS_CHILD('reseller_moves', 'reseller_id', 'resellers'), { t: 'acc_moves', w: 'zone_id = any($1)' }] },
  messages: { label: 'Messages', desc: 'Conversations avec les clients et messages de l\'équipe (vendeurs).',
    tables: [{ t: 'support_threads', w: 'zone_id = any($1)' }, RS_CHILD('support_msgs', 'thread_id', 'support_threads'), RS_CHILD('support_files', 'thread_id', 'support_threads'),
      { t: 'team_threads', w: 'zone_id = any($1)' }, RS_CHILD('team_msgs', 'thread_id', 'team_threads')] },
  clients: { label: 'Comptes clients Mon Wi-Fi', desc: 'Comptes clients créés avec un numéro de téléphone (ils devront recréer leur compte). Leurs codes restent valables.',
    tables: [{ t: 'clients', w: 'zone_id = any($1)' }, RS_CHILD('client_ids', 'client_id', 'clients')] },
  stats: { label: 'Statistiques et alertes', desc: 'Consommation des clients, courbes du routeur, alertes, vues et clics des publicités.',
    tables: [{ t: 'alerts', w: 'zone_id = any($1)' }, { t: 'usage_hourly', w: 'zone_id = any($1)' }, { t: 'usage_daily', w: 'zone_id = any($1)' }, { t: 'client_seen', w: 'zone_id = any($1)' },
      { t: 'router_samples', w: 'zone_id = any($1)' }, RS_CHILD('ad_stats', 'ad_id', 'ads')] },
};
const RESET_PREV = new Map();   // aperçus en attente : id -> { zones, sections, phrase, at, tries }
const RESET_WAIT_S = 15;
db.query(`create table if not exists reset_backups (
  id serial primary key, created_at timestamptz not null default now(), zone_ids uuid[] not null, all_zones boolean not null default false,
  sections text[] not null, summary jsonb not null, data jsonb not null, restored_at timestamptz)`)
  .then(() => db.query("delete from reset_backups where created_at < now() - interval '30 days'")).catch((e) => console.error('reset_backups', e.message));
const resetZones = async (zone) => (zone === 'all'
  ? (await db.query('select id from zones')).rows.map((r) => r.id)
  : UUID.test(String(zone || '')) ? (await db.query('select id from zones where id=$1', [zone])).rows.map((r) => r.id) : []);
const resetSecs = (s) => [...new Set((Array.isArray(s) ? s : []).filter((k) => RESET_SECTIONS[k]))];
const resetDashOnly = (req, res) => { if (req.adminToken) { res.status(403).json({ error: 'La réinitialisation se fait seulement depuis le tableau de bord (ordinateur).' }); return false; } return true; };
function resetPw(req, res) {
  const key = 'adm:' + req.ip, pw = process.env.ADMIN_PASSWORD;
  if (lockedOut(key)) { res.status(429).json({ error: 'Trop d\'essais : réessaie dans 30 minutes.' }); return false; }
  if (!pw || !safeEq(String(req.body?.password || ''), pw)) { failed(key); res.status(403).json({ error: 'Mot de passe incorrect : rien n\'a été effacé.' }); return false; }
  return true;
}
async function resetCounts(c, zones, secs) {
  const out = [];
  for (const k of secs) {
    const rows = [];
    for (const tb of RESET_SECTIONS[k].tables) rows.push([tb.t, (await c.query(`select count(*)::int as n from ${tb.t} where ${tb.w}`, [zones])).rows[0].n]);
    if (RESET_SECTIONS[k].retire) rows.push(['tickets', (await c.query(`select count(*)::int as n from tickets where ${RESET_SECTIONS[k].retire}`, [zones])).rows[0].n]);
    const o = { key: k, label: RESET_SECTIONS[k].label, rows };
    if (k === 'sales') {
      const { rows: [s] } = await c.query("select count(*) filter (where status='success')::int as ok, coalesce(sum(amount) filter (where status='success'),0)::int as gross from payments where zone_id = any($1)", [zones]);
      const { rows: [b] } = await c.query('select coalesce(sum(balance),0)::int as bal, count(*) filter (where balance<>0)::int as n from resellers where zone_id = any($1)', [zones]);
      Object.assign(o, { sales_ok: s.ok, gross: s.gross, balances: b.bal, sellers: b.n });
    }
    out.push(o);
  }
  return out;
}
app.get('/api/admin/reset/info', async (req, res) => {
  const { rows } = await db.query(`select b.id, b.created_at, b.all_zones, b.sections, b.summary, b.restored_at,
      (select string_agg(z.name, ', ') from zones z where z.id = any(b.zone_ids)) as zones
      from reset_backups b where b.created_at > now() - interval '30 days' order by b.id desc limit 30`).catch(() => ({ rows: [] }));
  res.json({ sections: Object.entries(RESET_SECTIONS).map(([key, s]) => ({ key, label: s.label, desc: s.desc })), backups: rows, wait_s: RESET_WAIT_S });
});
app.post('/api/admin/reset/preview', async (req, res) => {
  try {
    if (!resetDashOnly(req, res)) return;
    const zones = await resetZones(req.body?.zone), secs = resetSecs(req.body?.sections);
    if (!zones.length) return res.status(400).json({ error: 'Choisis une zone.' });
    if (!secs.length) return res.status(400).json({ error: 'Coche au moins une partie à effacer.' });
    const counts = await resetCounts(db, zones, secs);
    const id = crypto.randomBytes(12).toString('hex'), phrase = 'EFFACER ' + crypto.randomInt(1000, 10000);
    for (const [k, v] of RESET_PREV) if (Date.now() - v.at > 10 * 60_000) RESET_PREV.delete(k);
    RESET_PREV.set(id, { zones, all: req.body.zone === 'all', sections: secs, phrase, at: Date.now(), tries: 0 });
    res.json({ id, phrase, wait_s: RESET_WAIT_S, counts, zone_count: zones.length });
  } catch (e) { console.error('reset/preview', e.message); res.status(400).json({ error: 'Aperçu impossible : ' + e.message }); }
});
app.post('/api/admin/reset', async (req, res) => {
  if (!resetDashOnly(req, res)) return;
  const id = String(req.body?.id || ''), p = RESET_PREV.get(id);
  if (!p || Date.now() - p.at > 10 * 60_000) { RESET_PREV.delete(id); return res.status(400).json({ error: 'Aperçu expiré : refais « Voir ce qui sera effacé ».' }); }
  if (Date.now() - p.at < RESET_WAIT_S * 1000) return res.status(400).json({ error: `Attends encore ${Math.ceil((RESET_WAIT_S * 1000 - (Date.now() - p.at)) / 1000)} s et relis bien ce qui sera effacé.` });
  if (String(req.body?.phrase || '').trim().toUpperCase().replace(/\s+/g, ' ') !== p.phrase) {
    if (++p.tries >= 3) RESET_PREV.delete(id);
    return res.status(400).json({ error: `Phrase de confirmation incorrecte : recopie exactement « ${p.phrase} ».` + (p.tries >= 3 ? ' Aperçu annulé.' : '') });
  }
  if (!resetPw(req, res)) { if (++p.tries >= 3) RESET_PREV.delete(id); return; }
  RESET_PREV.delete(id);   // un aperçu ne sert qu'une fois
  const c = await db.connect();
  try {
    await c.query('begin');
    const summary = await resetCounts(c, p.zones, p.sections), data = {};
    for (const k of p.sections) for (const tb of RESET_SECTIONS[k].tables) {
      data[tb.t] = (await c.query(`select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) as j from ${tb.t} x where ${tb.w}`, [p.zones])).rows[0].j;
    }
    for (const k of p.sections) if (RESET_SECTIONS[k].retire)
      data['codes:' + k] = (await c.query(`select id, disabled, status, first_used_at is not null as used, removed_at is not null as gone from tickets where ${RESET_SECTIONS[k].retire}`, [p.zones])).rows;
    if (p.sections.includes('sales')) data._balances = (await c.query('select id, balance from resellers where zone_id = any($1) and balance <> 0', [p.zones])).rows;
    const { rows: [b] } = await c.query('insert into reset_backups(zone_ids, all_zones, sections, summary, data) values($1,$2,$3,$4,$5) returning id',
      [p.zones, p.all, p.sections, JSON.stringify(summary), JSON.stringify(data)]);
    let total = 0;
    for (const k of p.sections) for (const tb of [...RESET_SECTIONS[k].tables].reverse()) total += (await c.query(`delete from ${tb.t} where ${tb.w}`, [p.zones])).rowCount;
    if (p.sections.includes('sales')) await c.query('update resellers set balance=0 where zone_id = any($1) and balance <> 0', [p.zones]);
    for (const k of p.sections) if (RESET_SECTIONS[k].retire) {
      const ids = (data['codes:' + k] || []).map((x) => x.id);
      if (ids.length) total += (await c.query(`update tickets set retire=true, disabled=true, flag_pending=false, flag_batch=null, purge_batch=null,
          removed_at = case when status='pending_router' then now() else removed_at end where id = any($1) and zone_id = any($2)`, [ids, p.zones])).rowCount;
    }
    // le direct reste juste : un relevé « maintenant » remplace la courbe effacée, et le routeur se synchronise tout de suite
    if (p.sections.includes('stats')) await c.query('insert into router_samples(zone_id, active) select zone_id, active from router_status where zone_id = any($1) and active is not null', [p.zones]);
    const what = p.sections.map((k) => RESET_SECTIONS[k].label).join(', ');
    const { rows: zn } = await c.query('select name from zones where id = any($1)', [p.zones]);
    const where = p.all ? 'toutes les zones' : zn.map((z) => z.name).join(', ');
    await c.query('insert into journal(zone_id, cat, actor, action, detail) values($1,$2,$3,$4,$5)',
      [p.all ? null : p.zones[0], 'action', 'Gérant (tableau de bord)', 'Réinitialisation : données effacées', `${what} · ${where} · ${total} élément(s) · copie de secours n° ${b.id}`]);
    await c.query('commit');
    for (const zz of p.zones) wake(zz);
    notify(`⚠️ Réinitialisation faite depuis le tableau de bord\n${what}\nZone : ${where}\n${total} élément(s) effacé(s). Copie de secours n° ${b.id} (30 jours).`, p.all ? null : p.zones[0]).catch(() => {});
    res.json({ ok: true, backup: b.id, deleted: total, summary });
  } catch (e) {
    await c.query('rollback').catch(() => {});
    console.error('reset', e.message); res.status(500).json({ error: 'Réinitialisation annulée, rien n\'a été effacé : ' + e.message });
  } finally { c.release(); }
});
// Remettre en place une copie de secours (mot de passe retapé). Une ligne qui ne peut plus revenir (forfait ou code
// supprimé depuis) est sautée ; tout le reste revient tel quel.
app.post('/api/admin/reset/backups/:id/restore', async (req, res) => {
  if (!resetDashOnly(req, res)) return;
  if (!/^\d{1,9}$/.test(req.params.id)) return res.status(404).json({ error: 'Copie inconnue' });
  if (!resetPw(req, res)) return;
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [b] } = await c.query("select * from reset_backups where id=$1 and created_at > now() - interval '30 days' for update", [req.params.id]);
    if (!b) { await c.query('rollback'); return res.status(404).json({ error: 'Copie inconnue ou trop ancienne (30 jours)' }); }
    if (b.restored_at) { await c.query('rollback'); return res.status(400).json({ error: 'Cette copie a déjà été remise en place.' }); }
    let back = 0, skipped = 0;
    for (const k of b.sections) for (const tb of RESET_SECTIONS[k]?.tables || []) {
      const rows = b.data[tb.t] || [];
      if (!rows.length) continue;
      const ins = `insert into ${tb.t} select * from jsonb_populate_recordset(null::${tb.t}, $1) on conflict do nothing`;
      await c.query('savepoint rs');
      try { back += (await c.query(ins, [JSON.stringify(rows)])).rowCount; await c.query('release savepoint rs'); } catch (e) {
        await c.query('rollback to savepoint rs');
        for (const r of rows) {   // une ligne qui bloque (forfait supprimé…) ne doit pas empêcher les autres
          await c.query('savepoint rs1');
          try { back += (await c.query(ins, [JSON.stringify([r])])).rowCount; await c.query('release savepoint rs1'); } catch (x) { skipped++; await c.query('rollback to savepoint rs1'); }
        }
      }
    }
    for (const r of b.data._balances || []) await c.query('update resellers set balance = balance + $2 where id=$1', [r.id, r.balance]);
    for (const k of b.sections) for (const x of b.data['codes:' + k] || []) {
      // jamais utilisé : recréé sur le routeur (même code, même état de vente) ; déjà utilisé : revient dans l'historique seulement
      back += (await c.query(`update tickets set retire=false, disabled=$2, flag_pending=true, flag_batch=null, purge_batch=null,
          reset_pending = not $3, removed_at = case when $3 then removed_at else null end
        where id=$1 and retire`, [x.id, x.disabled, !!x.used])).rowCount;
    }
    await c.query('update reset_backups set restored_at=now() where id=$1', [b.id]);
    for (const zz of b.zone_ids) wake(zz);
    await c.query('insert into journal(zone_id, cat, actor, action, detail) values($1,$2,$3,$4,$5)',
      [b.all_zones ? null : b.zone_ids[0], 'action', 'Gérant (tableau de bord)', 'Réinitialisation : copie de secours remise en place', `Copie n° ${b.id} · ${back} élément(s) revenu(s)` + (skipped ? ` · ${skipped} impossible(s)` : '')]);
    await c.query('commit');
    notify(`↩️ Copie de secours n° ${b.id} remise en place : ${back} élément(s) revenu(s).`, b.all_zones ? null : b.zone_ids[0]).catch(() => {});
    res.json({ ok: true, restored: back, skipped });
  } catch (e) {
    await c.query('rollback').catch(() => {});
    console.error('reset/restore', e.message); res.status(500).json({ error: 'Remise en place impossible : ' + e.message });
  } finally { c.release(); }
});

const DIRECT_METHODS = ['PAPIER', 'ESPECES', 'MOMO_DIRECT', 'REVENDEUR'];
const PAY_EXTRA = { ESPECES: 'Espèces', MOMO_DIRECT: 'Mobile money (direct)', REVENDEUR: 'Solde du vendeur', CINETPAY: 'CinetPay' };
const payName = (m) => PAY_EXTRA[m] || METHOD_NAME[m] || m || '';
function purchaseInfo(p) {
  const by = p.reviewed_by || '', okd = ['success', 'paid_no_stock'].includes(p.status);
  let state, mode = null, who = '';
  if (p.status === 'pending') state = p.manual ? 'todo' : 'wait';
  else if (okd) state = p.status === 'paid_no_stock' ? 'nostock' : 'ok';
  else if (p.status === 'failed') state = p.manual && by ? 'refused' : 'failed';
  else state = 'cancelled';
  if (okd) {
    if (by === 'Wave Business (auto)') { mode = 'auto'; who = 'Wave Business (paiement retrouvé tout seul)'; }
    else if (p.manual && by) { mode = 'manual'; who = by; }
    else if (DIRECT_METHODS.includes(p.method)) { mode = 'manual'; who = 'vente directe' + (p.reseller ? ' par ' + p.reseller : ' du gérant'); }
    else { mode = 'auto'; who = 'paiement en ligne confirmé par ' + (payName(p.method) || 'l’opérateur'); }
  } else if (state === 'refused') { mode = 'manual'; who = by; }
  else if (state === 'failed') { mode = 'auto'; who = 'refusé par l’opérateur de paiement'; }
  return { state, mode, who };
}
const PURCH = {
  async list(zone, days) {
    const d = [1, 7, 30, 90].includes(Number(days)) ? Number(days) : 30;
    const { rows } = await db.query(`
      select p.id, p.created_at, p.completed_at, p.proof_at, coalesce(p.due, p.amount) as amount, p.amount as price, p.due,
             p.pricing_label as label, p.method, p.status, p.manual, p.reviewed_by, p.review_note, p.claimed_at,
             case when p.due is not null then coalesce(p.pay_phone, p.phone) else p.phone end as phone,
             (p.proof is not null) as has_proof, (p.account_id is not null) as recharge, t.code, r.name as reseller, ${ORIGIN('p')} as origin,
             (p.proof_hash is not null and exists(select 1 from payments y where y.zone_id=p.zone_id and y.id<>p.id and y.proof_hash=p.proof_hash)) as dup_proof
        from payments p left join tickets t on t.id=p.ticket_id left join resellers r on r.id=p.reseller_id
       where p.zone_id=$1 and (p.created_at > now() - ($2::int * interval '1 day') or p.status in ('pending','paid_no_stock') and p.created_at > now() - interval '90 days')
       order by (p.status='pending' and p.manual) desc, p.created_at desc limit 500`, [zone, d]).catch(() => ({ rows: [] }));
    const list = rows.map((p) => ({ ...p, ...purchaseInfo(p), pay: payName(p.method) }));
    const count = {};
    for (const x of list) count[x.state] = (count[x.state] || 0) + 1;
    return { days: d, list, count };
  },
  async proof(zone, id) {
    if (!UUID.test(String(id))) return null;
    const { rows: [p] } = await db.query('select proof from payments where id=$1 and zone_id=$2', [id, zone]).catch(() => ({ rows: [] }));
    return p?.proof || null;
  },
};
app.get('/api/admin/purchases', async (req, res) => res.set('Cache-Control', 'no-store').json({ ...(await PURCH.list(req.query.zone, req.query.days)), can_review: true }));
app.get('/api/admin/purchases/:id/proof', async (req, res) => { const p = await PURCH.proof(req.query.zone, req.params.id); p ? res.json({ proof: p }) : res.status(404).json({ error: 'Pas de capture' }); });
// Liste des achats pour le gérant / un vendeur : seulement si l'administrateur lui a donné le droit « purchases ».
// Valider ou refuser reste lié au droit « payments » (vérifier les paiements).
const purchPerm = needPerm('purchases', "L'administrateur ne t'a pas donné accès à la liste des achats.");
app.get('/api/reseller/purchases', purchPerm, async (req, res) => {
  const r = await PURCH.list(req.rs.zone_id, req.query.days);
  res.set('Cache-Control', 'no-store').json({ ...r, can_review: !!rsPerms(req.rs).payments });
});
app.get('/api/reseller/purchases/:id/proof', purchPerm, async (req, res) => { const p = await PURCH.proof(req.rs.zone_id, req.params.id); p ? res.json({ proof: p }) : res.status(404).json({ error: 'Pas de capture' }); });
// Liens de paiement de chaque forfait (Wave, Orange Money)
app.get('/api/admin/paylinks', async (req, res) => {
  if (UUID.test(String(req.query.zone || ''))) await fillPayLinks(req.query.zone);
  const { rows } = await db.query('select id, label, price, active, pay_links from pricings where zone_id=$1 and not promo and not archived order by sort, price', [req.query.zone]).catch(() => ({ rows: [] }));
  res.json(rows);
});
app.post('/api/admin/paylinks', async (req, res) => {
  try {
    const all = req.body?.links || {}, done = [];
    for (const [id, l] of Object.entries(all)) {
      if (!/^\d{1,9}$/.test(id)) continue;
      const pl = cleanLinks(l);
      const { rowCount } = await db.query('update pricings set pay_links=$3 where id=$1 and zone_id=$2', [id, req.body.zone, JSON.stringify(pl)]);
      if (rowCount) done.push(id);
    }
    res.json({ ok: true, saved: done.length });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// ---------------------------------------------------------------- ALERTES DE VENTE (WiFi Pro, téléphone du gérant)
// L'application installe une clé propre au téléphone : elle ne sert QU'À lire le flux des ventes (pas de gestion).
// Le service Android interroge ce flux toutes les 15 s, même application fermée, et sonne à chaque événement.
const alertHash = (t) => crypto.createHash('sha256').update('alert:' + String(t)).digest('hex');
app.post('/api/admin/alerts/device', async (_, res) => {
  const t = crypto.randomBytes(24).toString('base64url');
  await db.query('insert into alert_devices(token_hash) values($1)', [alertHash(t)]);
  res.json({ token: t });
});
app.post('/api/alerts/off', express.json({ limit: '2kb' }), async (req, res) => {
  await db.query('delete from alert_devices where token_hash=$1', [alertHash(req.body?.t || '')]).catch(() => {});
  res.json({ ok: true });
});
const METHOD_NAME = { WAVE: 'Wave', OM: 'Orange Money', MTN: 'MTN MoMo', MOOV: 'Moov Money', PAPIER: 'Ticket papier', MONEROO: 'Moneroo' };
app.get('/api/alerts/feed', limiter(60_000, 30, 400), async (req, res) => {
  const { rows: [d] } = await db.query('update alert_devices set last_at=now() where token_hash=$1 returning id', [alertHash(req.query.t || '')]).catch(() => ({ rows: [] }));
  if (!d) return res.status(401).json({ error: 'Alerte désactivée' });
  const now = new Date(), since = new Date(String(req.query.since || ''));
  if (isNaN(since) || now - since > 6 * 3600e3) return res.json({ now: now.toISOString(), events: [] });   // 1er appel : rien d'ancien
  const { rows } = await db.query(`
    select p.id, 'sale' as kind, p.completed_at as at, p.amount, p.pricing_label as label, p.method, p.reviewed_by, p.status, z.name as zone, r.name as seller
      from payments p join zones z on z.id=p.zone_id left join resellers r on r.id=p.reseller_id
     where p.status in ('success','paid_no_stock') and p.completed_at > $1 and p.completed_at <= $2
    union all
    select p.id, 'wait', p.created_at, coalesce(p.due, p.amount), p.pricing_label, p.method, null, p.status, z.name, null
      from payments p join zones z on z.id=p.zone_id
     where p.manual and p.status='pending' and p.created_at > $1 and p.created_at <= $2
     order by at limit 30`, [since, now]);
  // Sirène : Wave Business déconnecté (toujours), et les alertes graves cochées dans « Appel et sirène » de la zone.
  // Elle sonne à l'ouverture de l'alerte puis toutes les 15 min tant qu'elle dure (Wave : sans limite ; les autres : 4 fois au plus).
  const { rows: urg } = await db.query(`select a.id, a.kind, a.level, a.message, a.created_at, z.name as zone, z.call_kinds
      from alerts a join zones z on z.id=a.zone_id where a.resolved_at is null and a.created_at > now() - interval '2 days'
        and (a.kind='wavebiz_down' or a.level='bad' or a.kind='failover') order by a.created_at`).catch(() => ({ rows: [] }));
  const REP = 15 * 60e3, urgent = [], perZone = new Map();
  for (const a of urg) {
    const g = callGroup(a.kind), wave = a.kind === 'wavebiz_down';
    if (!wave && !(a.call_kinds || CALL_DEFAULT).includes(g)) continue;
    const t0 = new Date(a.created_at).getTime(), slot = Math.floor((now - t0) / REP), at = t0 + slot * REP;
    if (!wave && slot > 3) continue;
    if (!(at > since.getTime() && at <= now.getTime())) continue;
    const n = perZone.get(a.zone) || 0; if (n >= 2) continue; perZone.set(a.zone, n + 1);   // plusieurs pannes d'un coup : 2 sirènes au plus par zone
    urgent.push({ id: `${a.id}:u${slot}`, urgent: true, title: `🚨 URGENT · ${SIREN_TITLE[g] || 'Alerte grave'} · ${a.zone}`,
      body: (slot ? `Toujours en cours depuis ${Math.round((now - t0) / 60e3)} min. ` : '') + a.message });
  }
  const F0 = (n) => Number(n || 0).toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ') + ' F';
  res.json({ now: now.toISOString(), events: [...urgent, ...rows.map((e) => e.kind === 'sale'
    ? { id: e.id + ':s', title: `💰 Vente ${F0(e.amount)} · ${e.label || ''}`,
        body: [METHOD_NAME[e.method] || e.method || 'Paiement', e.reviewed_by === 'Wave Business (auto)' ? 'vérifié automatiquement' : e.reviewed_by ? 'validé par ' + e.reviewed_by : null,
          e.seller ? 'vendeur ' + e.seller : null, e.status === 'paid_no_stock' ? '⚠️ plus de code en stock' : null, e.zone].filter(Boolean).join(' · ') }
    : { id: e.id + ':w', title: `🔔 Un client attend son ticket · ${F0(e.amount)}`, body: `${e.label || ''} · ${METHOD_NAME[e.method] || 'Wave'} · à vérifier · ${e.zone}` })] });
});

// ---------------------------------------------------------------- WAVE BUSINESS CONNECTÉ
// Connexion en 3 étapes comme sur business.wave.com : numéro -> code secret -> code SMS. Le code secret reste en
// mémoire 10 minutes au plus (jamais en base) ; seule la session Wave est gardée, chiffrée.
const WB_PENDING = new Map();   // zone -> { mobile, deviceId, pin, tokenId, exp }
const wbView = (w) => (w && w.mobile ? { mobile: w.mobile, business: w.business || null, connected: !!w.sid, at: w.at || null,
  ok_at: w.ok_at || null, err: w.err || null, matched: w.matched || 0, seen: w.seen ?? null, pending: w.pending ?? null, unmatched: w.unmatched || [] } : { connected: false });
const wbZone = async (zone) => { const { rows: [z] } = await db.query('select id, wavebiz from zones where id=$1', [zone]).catch(() => ({ rows: [] })); return z; };
const wbErr = (e) => (e instanceof wavebiz.WaveBizError ? e.message : 'Wave Business ne répond pas : réessaie dans un instant');
app.get('/api/admin/wavebiz', async (req, res) => {
  const z = await wbZone(req.query.zone); if (!z) return res.status(404).json({ error: 'Zone inconnue' });
  const p = WB_PENDING.get(z.id);
  res.json({ ...wbView(z.wavebiz), step: p && p.exp > Date.now() ? (p.tokenId ? 'sms' : 'pin') : null });
});
app.post('/api/admin/wavebiz/start', async (req, res) => {
  try {
    const z = await wbZone(req.body?.zone); if (!z) throw new Error('Zone inconnue');
    let m = String(req.body?.mobile || '').replace(/\D/g, '');
    if (/^0\d{9}$/.test(m)) m = '225' + m;                         // numéro ivoirien local
    if (!/^\d{11,15}$/.test(m)) throw new Error('Numéro Wave Business invalide (ex. 0707000000)');
    const next = await wavebiz.start(m).catch((e) => { throw new Error(wbErr(e)); });
    WB_PENDING.set(z.id, { mobile: m, deviceId: crypto.randomUUID(), exp: Date.now() + 10 * 60e3 });
    res.json({ ok: true, step: 'pin', next });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/admin/wavebiz/pin', async (req, res) => {
  try {
    const p = WB_PENDING.get(req.body?.zone);
    if (!p || p.exp < Date.now()) throw new Error('Recommence : entre d’abord le numéro');
    const pin = String(req.body?.pin || '');
    if (!/^\d{4,8}$/.test(pin)) throw new Error('Code secret Wave : 4 chiffres');
    const t = await wavebiz.login(p.mobile, pin, p.deviceId).catch((e) => { throw new Error(wbErr(e)); });
    Object.assign(p, { pin, tokenId: t.tokenId, exp: Date.now() + 10 * 60e3 });
    res.json({ ok: true, step: 'sms', length: t.codeLength });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/admin/wavebiz/sms', async (req, res) => {
  const zone = req.body?.zone, p = WB_PENDING.get(zone);
  try {
    if (!p || !p.tokenId || p.exp < Date.now()) throw new Error('Recommence : entre d’abord le numéro et le code secret');
    const code = String(req.body?.code || '').replace(/\s/g, '');
    if (!/^\d{3,8}$/.test(code)) throw new Error('Code SMS invalide');
    const v = await wavebiz.verify(p.mobile, p.tokenId, code, p.pin).catch((e) => { throw new Error(wbErr(e)); });
    WB_PENDING.delete(zone);
    const w = { mobile: p.mobile, business: v.business, wallet: v.wallet, sid: wavebiz.seal(v.sid), at: new Date().toISOString(), err: null, matched: 0 };
    await db.query('update zones set wavebiz=$2 where id=$1', [zone, JSON.stringify(w)]);
    const { rows: [zz] } = await db.query('select id, name from zones where id=$1', [zone]);
    if (zz) await clear(zz, 'wavebiz_down', 'Wave Business reconnecté : les paiements Wave sont de nouveau validés tout seuls.').catch(() => {});
    wbCheck().catch(() => {});
    res.json({ ok: true, ...wbView(w) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/wavebiz', async (req, res) => {
  WB_PENDING.delete(req.query.zone);
  await db.query("update alerts set resolved_at=now() where zone_id=$1 and kind='wavebiz_down' and resolved_at is null", [req.query.zone]).catch(() => {});   // déconnexion voulue : pas d'alarme
  await db.query('update zones set wavebiz=null where id=$1', [req.query.zone]).catch(() => {});
  res.json({ ok: true });
});
// Vérification : toutes les 45 s, paiements Wave par lien en attente (24 h) comparés à l'historique Wave Business.
// Même numéro (10 derniers chiffres), montant au moins égal, reçu au plus tôt 10 min avant la demande, jamais déjà utilisé.
let wbBusy = false;
// Demandes Wave mises de côté automatiquement (Wave Business connecté) : plus proposées à la validation du gérant,
// mais un vrai paiement reçu ensuite (bon numéro, bon montant, après la demande) les sert encore pendant 24 h.
const WB_EXPIRED = 'Paiement Wave non reçu dans les 30 min : vente annulée. Si tu paies quand même, le code arrivera dans « Mes codes ».';
const WB_DUP = 'Demande en double : un paiement de ce numéro a déjà reçu son code.';
// Surplus d'un paiement Wave de vendeur, ajouté une seule fois à son solde (mouvement « credit » lié au paiement)
async function wbSurplus(p, extra) {
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [seen] } = await c.query("select 1 from reseller_moves where payment_id=$1 and kind='credit' and note like 'Surplus Wave%'", [p.id]);
    if (!seen) {
      const { rows: [b] } = await c.query('update resellers set balance=balance+$2 where id=$1 returning balance', [p.reseller_id, extra]);
      await c.query("insert into reseller_moves(reseller_id,kind,amount,balance_after,payment_id,note,paid_via) values($1,'credit',$2,$3,$4,$5,'WAVE')",
        [p.reseller_id, extra, b.balance, p.id, `Surplus Wave : payé ${Number(p.amount) + extra} F pour ${Number(p.amount)} F dus`]);
    }
    await c.query('commit');
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
async function wbCheck() {
  if (wbBusy) return; wbBusy = true;
  try {
    const { rows: zones } = await db.query("select id, name, wavebiz from zones where wavebiz->>'sid' is not null");
    for (const z of zones) {
      const w = z.wavebiz, sid = wavebiz.open(w.sid);
      const off = async (msg) => {
        await db.query("update zones set wavebiz = wavebiz - 'sid' || jsonb_build_object('err', $2::text) where id=$1", [z.id, msg]);
        await raise(z, 'wavebiz_down', 'bad', `Wave Business DÉCONNECTÉ (${msg}) : les paiements Wave ne sont plus validés tout seuls. Reconnecte-le tout de suite (Paiements par lien) ; en attendant, valide les paiements Wave à la main.`).catch(() => {});
      };
      if (!sid) { await off('Session illisible (mot de passe gérant changé ?)'); continue; }
      await db.query(`update payments set status='cancelled', completed_at=now(), review_note=$2 where zone_id=$1 and manual and method='WAVE' and status='pending'
          and due is not null and wave_tx is null and created_at < now() - interval '30 minutes'`, [z.id, WB_EXPIRED]).catch(() => {});
      const { rows: pend } = await db.query(`select id, coalesce(due, amount) as amount, due, reseller_id, phone, pay_phone, payer_at, created_at from payments where zone_id=$1 and manual
          and (status='pending' or (status='cancelled' and review_note in ($2, $3)))
          and method='WAVE' and wave_tx is null and created_at > now() - interval '24 hours' order by created_at`, [z.id, WB_EXPIRED, WB_DUP]);
      // sans paiement en attente : on vérifie quand même la session toutes les 10 min (alerte d'urgence si elle a expiré)
      if (!pend.length && w.ok_at && Date.now() - new Date(w.ok_at) < 10 * 60e3) continue;
      let got;
      try { got = await wavebiz.received(w.mobile, sid, w.wallet, pend.length ? new Date(pend[0].created_at) - 15 * 60e3 : Date.now() - 3600e3); }
      catch (e) {
        if (e.code === 'no-user') await off('Session Wave Business expirée');
        else await db.query("update zones set wavebiz = wavebiz || jsonb_build_object('err', $2::text) where id=$1", [z.id, e.message]);
        continue;
      }
      let matched = 0;
      const done = new Set();
      if (got.length && pend.length) {
        const { rows: used } = await db.query('select wave_tx from payments where wave_tx = any($1)', [got.map((g) => g.tx)]);
        const usedSet = new Set(used.map((u) => u.wave_tx));
        // Ventes des vendeurs : dans l'ordre où elles ont été lancées (un vendeur peut en lancer plusieurs, du même forfait ou non :
        // chaque paiement reçu sert une vente). Clients : la demande la plus récente d'abord (celle que l'on attend).
        // 1er passage : montant exact seulement (un paiement de 500 F ne doit pas servir une vente de 300 F lancée juste après) ;
        // 2e passage : montant supérieur (surplus du vendeur sur son solde).
        const order = [...pend.filter((q) => q.due != null), ...pend.filter((q) => q.due == null).reverse()];
        for (const exact of [true, false]) for (const p of order) {
          if (done.has(p.id)) continue;
          // numéro saisi à l'achat, ou numéro Wave indiqué ensuite par le client (« j'ai payé avec un autre numéro »)
          const tels = (p.due != null ? [p.pay_phone] : [p.phone, p.pay_phone]).map((v) => String(v || '').replace(/\D/g, '').slice(-10)).filter((v) => v.length === 10);
          const g = got.filter((x) => !usedSet.has(x.tx) && tels.includes(x.mobile.slice(-10))
            // vente d'un vendeur : ce qu'il doit (prix moins sa commission) ou plus — le surplus va sur son solde ; client : le forfait ou plus
            && (exact ? x.amount === Number(p.amount) : x.amount > Number(p.amount))
            // vente d'un vendeur : seul un paiement fait APRÈS la demande (ou après le changement de numéro) compte
            && x.at >= (p.due != null ? new Date(new Date(p.payer_at || p.created_at) - 15e3) : new Date(new Date(p.created_at) - 10 * 60e3)))
            // le plus ancien paiement d'abord (le plus petit surplus au 2e passage)
            .sort((a, b) => a.amount - b.amount || a.at - b.at)[0];
          if (!g) continue;
          // demande mise de côté puis payée quand même : elle reprend et reçoit son code
          const { rowCount } = await db.query(`update payments set wave_tx=$2, status='pending', completed_at=null, review_note=null where id=$1 and wave_tx is null
              and (status='pending' or (status='cancelled' and review_note in ($3, $4)))`, [p.id, g.tx, WB_EXPIRED, WB_DUP]).catch(() => ({ rowCount: 0 }));
          if (!rowCount) continue;
          usedSet.add(g.tx); done.add(p.id);
          try {
            await WAVE.review(z.id, p.id, { action: 'ok' }, 'Wave Business (auto)'); matched++;
            // vendeur qui a payé plus que ce qu'il devait (ex. le prix entier au lieu du prix moins sa commission) : surplus sur son solde
            const extra = p.due != null && p.reseller_id ? g.amount - Number(p.amount) : 0;
            if (extra > 0) await wbSurplus(p, extra).catch((e) => console.error('wavebiz surplus', e.message));
          } catch (e) { console.error('wavebiz valider', e.message); }
        }

        // Pas de doublon à valider : une demande servie automatiquement met de côté les autres demandes du même numéro et
        // du même montant, sans capture, faites avant elle — sauf s'il reste un paiement reçu de ce numéro non encore utilisé.
        for (const p of pend.filter((q) => done.has(q.id) && q.due == null)) {
          const tel = String((p.due != null ? p.pay_phone : p.phone) || '').replace(/\D/g, '').slice(-10);
          if (tel.length !== 10 || got.some((x) => !usedSet.has(x.tx) && x.mobile.slice(-10) === tel)) continue;
          await db.query(`update payments set status='cancelled', completed_at=now(), review_note=$5 where zone_id=$1 and manual and method='WAVE'
              and status='pending' and wave_tx is null and proof_at is null and id<>$2 and created_at <= $3 and created_at > now() - interval '24 hours'
              and coalesce(due, amount)=$4 and reseller_id is not distinct from $6
              and right(regexp_replace(coalesce(case when due is not null then pay_phone else phone end, ''), '\\D', '', 'g'), 10)=$7`,
            [z.id, p.id, p.created_at, Number(p.amount), WB_DUP, p.reseller_id || null, tel]).catch((e) => console.error('doublons wave', e.message));
        }
        // diagnostic pour le gérant : paiements Wave reçus qui ne correspondent à aucune demande
        w.unmatched = got.filter((x) => !usedSet.has(x.tx) && x.at > Date.now() - 6 * 3600e3).slice(0, 5)
          .map((x) => ({ at: x.at, amount: x.amount, tel: '…' + x.mobile.slice(-4) }));
      }
      await db.query("update zones set wavebiz = wavebiz || jsonb_build_object('ok_at', now()::text, 'err', null::text, 'matched', coalesce((wavebiz->>'matched')::int,0) + $2, 'seen', $3::int, 'pending', $4::int, 'unmatched', $5::jsonb) where id=$1",
        [z.id, matched, got.length, pend.length, JSON.stringify(w.unmatched || [])]);
    }
  } catch (e) { console.error('wavebiz', e.message); }
  finally { wbBusy = false; }
}
setInterval(() => wbCheck().catch(() => {}), Number(process.env.WAVEBIZ_EVERY_MS) || 45_000);

app.post('/api/admin/wave/:id', async (req, res) => {
  try { res.json(await WAVE.review(req.query.zone || req.body?.zone, req.params.id, req.body || {}, 'Gérant')); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/admin/support/open', async (req, res) => { try { res.json(await SUP.open(req.body?.zone, req.body?.client)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.get('/api/admin/support/:id', async (req, res) => { const r = await SUP.getWait(req, req.query.zone, req.params.id); if (r === undefined) return; r ? res.set('Cache-Control', 'no-store').json(r) : supNF(res); });
app.post('/api/admin/support/send-code', async (req, res) => {
  try { res.json(await SUP.sendCode(req.body?.zone, req.body || {}, 'Gérant', null)); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/admin/support/:id/typing', async (req, res) => ((await SUP.typing(req.body?.zone || req.query.zone, req.params.id, 'Gérant')) ? res.json({ ok: true }) : supNF(res)));
app.post('/api/admin/support/:id/upload', async (req, res) => {
  try { (await supStaffUpload(req.body?.zone, req.params.id, 'Gérant', req.body)) ? res.json({ ok: true }) : supNF(res); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// Demande de paiement : une carte « Payer » avec le prix et le détail du forfait, dans la conversation du client.
// Le client paie (Wave, Orange Money…), sa capture arrive ici, le gérant valide : le code arrive aussi ici.
// Avec Wave automatique (ou un paiement en ligne), le code arrive tout seul dans la conversation après le paiement.
async function supPayReq(zone, threadId, pricingId, author) {
  const { rows: [t] } = await db.query('select id from support_threads where id=$1 and zone_id=$2', [threadId, zone]).catch(() => ({ rows: [] }));
  if (!t) return false;
  const { rows: [p] } = await db.query('select id, label, price, uptime, data_mb, rate_down_k, shared_users, category, validity_s from pricings where id=$1 and zone_id=$2 and active and not promo and not archived',
      [pricingId, zone]).catch(() => ({ rows: [] }));
  if (!p) throw new Error('Forfait introuvable ou retiré de la vente');
  const meta = { pid: p.id, label: p.label, price: p.price, uptime: p.uptime, data_mb: p.data_mb, rate_down_k: p.rate_down_k, shared_users: p.shared_users, category: p.category, validity_s: p.validity_s };
  await db.query('insert into support_msgs(thread_id, from_admin, author, body, kind, meta) values($1,true,$2,$3,$4,$5)',
    [t.id, author, `💳 ${p.label} · ${p.price} F : touche « Payer » pour acheter ce forfait.`, 'payreq', JSON.stringify(meta)]);
  await db.query('update support_threads set last_at=now(), unread=0, admin_unread=admin_unread+1, closed=false where id=$1', [t.id]);
  rtPing('t:' + t.id, 'z:' + zone);
  return true;
}
app.post('/api/admin/support/:id/payreq', async (req, res) => {
  try { (await supPayReq(req.body?.zone, req.params.id, req.body?.pricingId, 'Gérant')) ? res.json({ ok: true }) : supNF(res); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/admin/support/:id/reply', async (req, res) => {
  try { (await SUP.reply(req.body?.zone, req.params.id, req.body?.body, 'Gérant')) ? res.json({ ok: true }) : supNF(res); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.patch('/api/admin/support/:id', async (req, res) => ((await SUP.close(req.body?.zone, req.params.id, req.body?.closed)) ? res.json({ ok: true }) : supNF(res)));
app.delete('/api/admin/support/:id', async (req, res) => {
  const { rowCount } = await db.query('delete from support_threads where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Conversation inconnue' });
});

// ---------------------------------------------------------------- MESSAGERIE D'ÉQUIPE (gérant ↔ revendeurs ↔ détaillants)
// Une conversation par revendeur et son responsable : le gérant (boss_id nul) ou son grossiste (boss_id).
// Chacun ne voit que SES conversations : le gérant celles où il est responsable, un revendeur les siennes et celles de ses détaillants.
// « who » : { zone, admin: true } pour le gérant, { zone, rs } pour un revendeur.
const TEAM = {
  who(req) { return req.rs ? { zone: req.rs.zone_id, rs: req.rs } : { zone: req.query.zone || req.body?.zone, admin: true }; },
  listKey(who) { return who.admin ? 'tl:a:' + who.zone : 'tl:r:' + who.rs.id; },
  ping(t) { rtPing('tm:' + t.id, 'tl:r:' + t.reseller_id, t.boss_id ? 'tl:r:' + t.boss_id : 'tl:a:' + t.zone_id); },
  // conversations prêtes pour chaque interlocuteur possible (créées au premier affichage)
  async ensure(who) {
    if (who.admin) {
      await db.query(`insert into team_threads(zone_id, reseller_id, boss_id) select zone_id, id, null from resellers where zone_id=$1 and active
        on conflict do nothing`, [who.zone]);
    } else {
      await db.query('insert into team_threads(zone_id, reseller_id, boss_id) values($1,$2,null) on conflict do nothing', [who.zone, who.rs.id]);
      if (who.rs.parent_id) await db.query('insert into team_threads(zone_id, reseller_id, boss_id) values($1,$2,$3) on conflict do nothing', [who.zone, who.rs.id, who.rs.parent_id]);
      await db.query(`insert into team_threads(zone_id, reseller_id, boss_id) select zone_id, id, $1 from resellers where parent_id=$1 and active
        on conflict do nothing`, [who.rs.id]);
    }
  },
  // la conversation, si elle appartient à « who », et de quel côté il est
  async thread(who, id) {
    if (!/^\d{1,15}$/.test(String(id))) return null;
    const { rows: [t] } = await db.query(`select t.*, r.name as r_name, r.phone as r_phone, r.balance as r_balance, r.parent_id as r_parent, b.name as b_name, b.phone as b_phone
        from team_threads t join resellers r on r.id=t.reseller_id left join resellers b on b.id=t.boss_id where t.id=$1`, [id]).catch(() => ({ rows: [] }));
    if (!t || t.zone_id !== who.zone) return null;
    if (who.admin) return t.boss_id == null ? { t, boss: true } : null;
    if (t.reseller_id === who.rs.id) return { t, boss: false };
    if (t.boss_id === who.rs.id) return { t, boss: true };
    return null;
  },
  async list(who) {
    await this.ensure(who);
    const cols = `t.id, t.last_at, t.r_unread, t.b_unread, t.reseller_id, t.boss_id, r.name as r_name, r.parent_id as r_parent, r.active as r_active, b.name as b_name,
      (select body from team_msgs m where m.thread_id=t.id order by m.id desc limit 1) as last_body,
      (select from_boss from team_msgs m where m.thread_id=t.id order by m.id desc limit 1) as last_boss`;
    const { rows } = who.admin
      ? await db.query(`select ${cols} from team_threads t join resellers r on r.id=t.reseller_id left join resellers b on b.id=t.boss_id
          where t.zone_id=$1 and t.boss_id is null order by t.last_at desc limit 300`, [who.zone])
      : await db.query(`select ${cols} from team_threads t join resellers r on r.id=t.reseller_id left join resellers b on b.id=t.boss_id
          where t.zone_id=$1 and (t.reseller_id=$2 or t.boss_id=$2) order by (t.reseller_id=$2) desc, t.last_at desc limit 300`, [who.zone, who.rs.id]);
    const list = rows.filter((t) => t.r_active || t.last_body).map((t) => {
      const boss = who.admin || t.boss_id === who.rs?.id;
      return {
        id: t.id, last_at: t.last_body ? t.last_at : null, last_body: t.last_body, last_mine: t.last_body ? t.last_boss === boss : false,
        unread: boss ? t.b_unread : t.r_unread,
        name: boss ? t.r_name : (t.boss_id ? t.b_name : 'Gérant'),
        role: boss ? (who.admin && t.r_parent ? 'détaillant' : who.admin ? 'revendeur' : 'mon détaillant') : (t.boss_id ? 'mon grossiste' : 'gérant de la zone'),
      };
    });
    return { list, unread: list.reduce((n, t) => n + (t.unread || 0), 0) };
  },
  async listWait(req, who) {
    const sig = async () => { const l = await this.list(who); return { l, s: l.list.map((t) => t.id + ':' + t.unread + ':' + (t.last_at || '')).join() }; };
    let x = await sig();
    if (req.query.st && req.query.st === x.s) { await rtWait(req, this.listKey(who), 25000); if (req.destroyed) return null; x = await sig(); }
    x.l.st = x.s; return x.l;
  },
  async get(who, id) {
    const a = await this.thread(who, id); if (!a) return null;
    const { t, boss } = a;
    const { rows } = await db.query('select id, from_boss, author, body, kind, created_at from team_msgs where thread_id=$1 order by id desc limit 300', [t.id]);
    const { rowCount: read } = await db.query(`update team_threads set ${boss ? 'b_unread' : 'r_unread'}=0 where id=$1 and ${boss ? 'b_unread' : 'r_unread'}>0`, [t.id]);
    if (read) this.ping(t);
    const msgs = rows.reverse().map((m) => ({ id: m.id, from_admin: m.from_boss === boss, author: m.author, body: m.body, kind: m.kind, code: null, created_at: m.created_at }));
    const peerName = boss ? t.r_name : (t.boss_id ? t.b_name : 'Gérant');
    const phone = String((boss ? t.r_phone : t.b_phone) || '').replace(/\D/g, '') || null;
    return {
      thread: { id: t.id, name: peerName, phone, created_at: t.created_at, closed: false, seen: !(boss ? t.r_unread : t.b_unread),
        role: boss ? (t.r_parent && who.admin ? 'détaillant' : 'revendeur') : (t.boss_id ? 'ton grossiste' : 'gérant de la zone'),
        boss, balance: boss ? t.r_balance : undefined },
      msgs, st: (rows[0]?.id || 0) + '.' + ((boss ? t.r_unread : t.b_unread) ? 0 : 1),
    };
  },
  async getWait(req, who, id) {
    let r = await this.get(who, id); if (!r) return null;
    if (req.query.st && req.query.st === r.st) { await rtWait(req, 'tm:' + r.thread.id, 25000); if (req.destroyed) return undefined; r = await this.get(who, id); }
    if (r) r.typing = false;
    return r;
  },
  // message dans une conversation (texte, annonce, crédit, demande de crédit)
  async post(t, fromBoss, author, text, kind = 'text') {
    const body = supText(text, 1000);
    if (!body) throw new Error('Écris ton message');
    await db.query(`update team_threads set last_at=now(), ${fromBoss ? 'r_unread=r_unread+1' : 'b_unread=b_unread+1'} where id=$1`, [t.id]);
    await db.query('insert into team_msgs(thread_id, from_boss, author, body, kind) values($1,$2,$3,$4,$5)', [t.id, fromBoss, author, body, kind]);
    this.ping(t);
  },
  async reply(who, id, text, kind = 'text') {
    const a = await this.thread(who, id); if (!a) return false;
    if (!['text', 'ask'].includes(kind)) kind = 'text';
    await this.post(a.t, a.boss, who.admin ? 'Gérant' : who.rs.name, text, kind);
    return true;
  },
  // trace automatique d'un mouvement de solde dans la conversation (visible des deux côtés)
  async note(zone, resellerId, bossId, text) {
    try {
      await db.query('insert into team_threads(zone_id, reseller_id, boss_id) values($1,$2,$3) on conflict do nothing', [zone, resellerId, bossId]);
      const { rows: [t] } = await db.query('select * from team_threads where reseller_id=$1 and coalesce(boss_id,0)=coalesce($2::int,0)', [resellerId, bossId]);
      if (t) await this.post(t, true, bossId ? null : 'Gérant', text, 'credit');
    } catch (e) { console.error('team note', e.message); }
  },
  // annonce à tous les revendeurs (gérant) ou à tous ses détaillants (grossiste)
  async announce(who, text) {
    const body = supText(text, 1000);
    if (!body) throw new Error('Écris ton annonce');
    await this.ensure(who);
    const { rows } = who.admin
      ? await db.query('select t.* from team_threads t join resellers r on r.id=t.reseller_id where t.zone_id=$1 and t.boss_id is null and r.active', [who.zone])
      : await db.query('select t.* from team_threads t join resellers r on r.id=t.reseller_id where t.boss_id=$1 and r.active', [who.rs.id]);
    for (const t of rows) await this.post(t, true, who.admin ? 'Gérant' : who.rs.name, body, 'annonce');
    return rows.length;
  },
};
const fmtF = (n) => Number(n).toLocaleString('fr-FR').replace(/ | /g, ' ') + ' F';
// Crédit du gérant à un revendeur (ou retrait), tracé dans l'historique et dans leur conversation
// via : comment l'argent a été remis (comptabilité) ; sans précision, deviné dans la note, sinon « à préciser »
async function adminCredit(r, amount, note, via) {
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 10_000_000) throw new Error('Montant invalide');
  const { rows: [b] } = await db.query('update resellers set balance=balance+$2 where id=$1 and ($2 > 0 or balance+$2 >= 0) returning balance', [r.id, amount]);   // un versement est toujours accepté, même s'il reste une dette
  if (!b) throw new Error('Le solde ne peut pas devenir négatif');
  await db.query(`insert into reseller_moves(reseller_id,kind,amount,balance_after,note,paid_via) values($1,$2,$3,$4,$5,$6)`,
    [r.id, amount > 0 ? 'credit' : 'retrait', amount, b.balance, String(note || '').slice(0, 120) || null, COMPTA.VIAS.includes(via) ? via : COMPTA.guessVia(note)]);
  TEAM.note(r.zone_id, r.id, null, (amount > 0 ? `Crédit envoyé : ${fmtF(amount)}` : `Crédit repris : ${fmtF(-amount)}`) + ` · nouveau solde ${fmtF(b.balance)}` + (note ? ` · ${String(note).slice(0, 120)}` : ''));
  return b.balance;
}
// Transfert de solde d'un grossiste à son détaillant (ou reprise)
async function subCredit(meId, subId, amount) {
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 10_000_000) throw new Error('Montant invalide');
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [me] } = await c.query('select id, zone_id, balance, name from resellers where id=$1 for update', [meId]);
    const { rows: [x] } = await c.query('select id, balance, name from resellers where id=$1 and parent_id=$2 for update', [subId, meId]);
    if (!x) throw new Error('Détaillant introuvable');
    if (amount > 0 && me.balance < amount) throw new Error(`Ton solde (${me.balance} F) ne suffit pas pour transférer ${amount} F.`);
    if (amount < 0 && x.balance < -amount) throw new Error(`Son solde n'est que de ${x.balance} F.`);
    const { rows: [a] } = await c.query('update resellers set balance=balance-$2 where id=$1 returning balance', [me.id, amount]);
    const { rows: [bb] } = await c.query('update resellers set balance=balance+$2 where id=$1 returning balance', [x.id, amount]);
    await c.query(`insert into reseller_moves(reseller_id,kind,amount,balance_after,note) values($1,$2,$3,$4,$5)`,
      [me.id, amount > 0 ? 'transfert' : 'reprise', -amount, a.balance, (amount > 0 ? 'vers ' : 'repris à ') + x.name]);
    await c.query(`insert into reseller_moves(reseller_id,kind,amount,balance_after,note,paid_via) values($1,$2,$3,$4,$5,'INTERNE')`,
      [x.id, amount > 0 ? 'credit' : 'retrait', amount, bb.balance, (amount > 0 ? 'de ' : 'repris par ') + me.name]);
    await c.query('commit');
    TEAM.note(me.zone_id, x.id, me.id, (amount > 0 ? `Crédit envoyé : ${fmtF(amount)}` : `Crédit repris : ${fmtF(-amount)}`) + ` · nouveau solde ${fmtF(bb.balance)}`);
    return { balance: a.balance, sub_balance: bb.balance };
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
const teamNF = (res) => res.status(404).json({ error: 'Conversation inconnue' });
for (const base of ['/api/admin/team', '/api/reseller/team']) {
  app.get(base, async (req, res) => {
    const who = TEAM.who(req); if (!UUID.test(String(who.zone || ''))) return res.status(400).json({ error: 'Zone inconnue' });
    const r = await TEAM.listWait(req, who); if (r) res.set('Cache-Control', 'no-store').json(r);
  });
  app.get(base + '/:id', async (req, res) => {
    const r = await TEAM.getWait(req, TEAM.who(req), req.params.id); if (r === undefined) return;
    r ? res.set('Cache-Control', 'no-store').json(r) : teamNF(res);
  });
  app.post(base + '/:id/reply', async (req, res) => {
    try { (await TEAM.reply(TEAM.who(req), req.params.id, req.body?.body, req.body?.kind)) ? res.json({ ok: true }) : teamNF(res); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.post(base + '/:id/typing', (req, res) => res.json({ ok: true }));
  // envoyer (ou reprendre) du crédit depuis la conversation : réservé au responsable
  app.post(base + '/:id/credit', async (req, res) => {
    try {
      const who = TEAM.who(req), a = await TEAM.thread(who, req.params.id);
      if (!a) return teamNF(res);
      if (!a.boss) throw new Error('Seul ton responsable peut envoyer du crédit. Utilise « Demander du crédit ».');
      const amount = Math.round(Number(req.body?.amount));
      if (who.admin) {
        const { rows: [r] } = await db.query('select * from resellers where id=$1', [a.t.reseller_id]);
        res.json({ balance: await adminCredit(r, amount, req.body?.note) });
      } else {
        if (!who.rs.perms?.subs) throw new Error("Le gérant ne t'a pas donné le droit de gérer des détaillants.");
        const r = await subCredit(who.rs.id, a.t.reseller_id, amount);
        res.json({ balance: r.sub_balance, my_balance: r.balance });
      }
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
}
app.post('/api/admin/team-announce', async (req, res) => {
  try { if (!UUID.test(String(req.body?.zone || ''))) throw new Error('Zone inconnue'); res.json({ sent: await TEAM.announce(TEAM.who(req), req.body?.body) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/reseller/team-announce', async (req, res) => {
  try {
    if (!req.rs.perms?.subs) throw new Error("Le gérant ne t'a pas donné le droit de gérer des détaillants.");
    res.json({ sent: await TEAM.announce(TEAM.who(req), req.body?.body) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Annonces aux clients (affichées dans Mon Wi-Fi jusqu'à leur fin)
app.get('/api/admin/news', async (req, res) => {
  if (!UUID.test(String(req.query.zone || ''))) return res.status(400).json({ error: 'Zone inconnue' });
  const { rows } = await db.query(`select id, body, created_at, ends_at, (active and ends_at > now()) as live from client_news
     where zone_id=$1 order by created_at desc limit 30`, [req.query.zone]);
  res.json(rows);
});
app.post('/api/admin/news', async (req, res) => {
  try {
    const zone = req.body?.zone; if (!UUID.test(String(zone || ''))) throw new Error('Zone inconnue');
    const body = supText(req.body?.body, 500); if (!body) throw new Error("Écris l'annonce");
    const days = Math.min(60, Math.max(1, Math.round(Number(req.body?.days) || 3)));
    const { rows: [n] } = await db.query(`insert into client_news(zone_id, body, ends_at) values($1,$2, now() + make_interval(days => $3)) returning id`, [zone, body, days]);
    res.json({ id: n.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/news/:id', async (req, res) => {
  const { rowCount } = await db.query('update client_news set active=false where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Annonce inconnue' });
});

// Sites : liste blanche (passe avec ou sans forfait) et liste noire (ne passe jamais)
app.get('/api/admin/sites', async (req, res) => {
  const zone = req.query.zone;
  const [{ rows: list }, { rows: [z] }] = await Promise.all([
    db.query('select id, host, kind, note, app, created_at from site_rules where zone_id=$1 order by kind, app nulls first, host', [zone]).catch(() => ({ rows: [] })),
    db.query('select sites_hash from zones where id=$1', [zone]).catch(() => ({ rows: [] })),
  ]);
  res.json({ list, applied: z ? (await sitesScript(zone)).hash === z.sites_hash : false });
});
app.post('/api/admin/sites', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const kind = b.kind === 'block' ? 'block' : 'allow';
    const hosts = [...new Set(String(b.host || '').split(/[\s,;]+/).map(normSite).filter(Boolean))];
    if (!hosts.length) throw new Error('Entre une adresse de site (ex. facebook.com)');
    if (hosts.length > 50) throw new Error('50 sites maximum à la fois');
    const bad = hosts.filter((h) => !SITE_RE.test(h) && !IP4_RE.test(h));
    if (bad.length) throw new Error('Adresse invalide : ' + bad.slice(0, 3).join(', ') + ' (ex. facebook.com ou 41.202.10.5)');
    const { rows: [{ n }] } = await db.query('select count(*)::int as n from site_rules where zone_id=$1', [z.id]);
    if (n + hosts.length > 300) throw new Error('300 sites maximum par zone');
    const { rows: other } = await db.query('select host from site_rules where zone_id=$1 and host = any($2) and kind<>$3', [z.id, hosts, kind]);
    if (other.length) throw new Error(`${other.map((o) => o.host).join(', ')} est déjà dans la liste ${kind === 'block' ? 'blanche' : 'noire'} : retire-le d'abord`);
    const note = String(b.note || '').trim().slice(0, 60) || null;
    // application : nom affiché du groupe d'adresses (Wave, Orange Money…)
    const appName = String(b.app || '').replace(/[^\p{L}\p{N} .&'+-]/gu, '').trim().slice(0, 30) || null;
    if (b.app !== undefined && b.app !== null && b.app !== '' && (!appName || appName.length < 2)) throw new Error("Nom de l'application : 2 caractères minimum");
    for (const h of hosts)
      await db.query(`insert into site_rules(zone_id,host,kind,note,app) values($1,$2,$3,$4,$5) on conflict (zone_id, host) do update set note=coalesce(excluded.note, site_rules.note), app=coalesce(excluded.app, site_rules.app)`, [z.id, h, kind, note, appName]);
    wake(z.id);
    res.json({ ok: true, added: hosts });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// retirer toute une application (toutes ses adresses)
app.delete('/api/admin/sites', async (req, res) => {
  const name = String(req.query.app || '');
  if (!name) return res.status(400).json({ error: 'Application manquante' });
  const { rowCount } = await db.query('delete from site_rules where zone_id=$1 and app=$2', [req.query.zone, name]).catch(() => ({ rowCount: 0 }));
  if (rowCount) wake(req.query.zone);
  rowCount ? res.json({ ok: true, removed: rowCount }) : res.status(404).json({ error: 'Application inconnue' });
});
app.delete('/api/admin/sites/:id', async (req, res) => {
  const { rowCount } = await db.query('delete from site_rules where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  if (rowCount) wake(req.query.zone);
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Site inconnu' });
});

// Débit par branche : { ether2: { label, down_m, up_m }, ... } en Mbit/s (vide = pas de plafond)
app.get('/api/admin/zones/:id/branches', async (req, res) => {
  const z = await zoneOr404(req, res); if (!z) return;
  res.json({ branches: z.branches || {}, applied: branchScript(z).hash === z.branches_hash });
});
app.put('/api/admin/zones/:id/branches', async (req, res) => {
  try {
    const z = await zoneOr404(req, res); if (!z) return;
    const out = {};
    for (const k of BRANCHES) {
      const v = req.body?.[k] || {};
      const mb = (x, what) => { if (x === '' || x == null) return null; const n = Math.round(Number(String(x).replace(',', '.')) * 1000);
        if (!Number.isFinite(n) || n < 256 || n > 10000000) throw new Error(`${what} : de 0,25 à 10 000 Mbit/s`); return n; };
      const e = { label: String(v.label || '').trim().slice(0, 60), down_k: mb(v.down_m, `${k} ↓`), up_k: mb(v.up_m, `${k} ↑`) };
      if (e.label || e.down_k || e.up_k) out[k] = e;
    }
    await db.query('update zones set branches=$2 where id=$1', [z.id, JSON.stringify(out)]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------------------------------------------------------------- CONSOMMATION DE DONNÉES (gérant)
// ?from=AAAA-MM-JJ&to=AAAA-MM-JJ (jours inclus, heure locale de la zone) [&step=hour|day|week|month] [&order=asc|desc] [&login=CODE]
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
app.get('/api/admin/usage', async (req, res) => {
  try {
    const { rows: [z] } = await db.query('select id, country from zones where id=$1', [req.query.zone]).catch(() => ({ rows: [] }));
    if (!z) return res.status(404).json({ error: 'Zone inconnue' });
    const tz = TIMEZONES[z.country] || 'Africa/Abidjan';
    const { rows: [{ today }] } = await db.query(`select to_char((now() at time zone '${tz}')::date, 'YYYY-MM-DD') as today`);
    const to = DAY_RE.test(req.query.to || '') ? req.query.to : today;
    const from = DAY_RE.test(req.query.from || '') ? req.query.from : to;
    const span = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    if (!(span >= 1 && span <= 1100)) throw new Error('Période invalide : du ' + from + ' au ' + to);
    let step = ['hour', 'day', 'week', 'month'].includes(req.query.step) ? req.query.step : span <= 2 ? 'hour' : span <= 62 ? 'day' : span <= 190 ? 'week' : 'month';
    if (step === 'hour' && span > 31) step = 'day';
    const login = req.query.login ? String(req.query.login).slice(0, 40) : null;
    const order = req.query.order === 'asc' ? 'asc' : 'desc';
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 500);
    const P = [z.id, from, to, login];
    const lf = 'and ($4::text is null or login=$4)';
    // série : par heure (table horaire) ou par jour / semaine / mois (table journalière)
    const series = step === 'hour'
      ? (await db.query(`select to_char(g, 'YYYY-MM-DD HH24') as t, coalesce(sum(u.dl),0)::bigint as dl, coalesce(sum(u.ul),0)::bigint as ul, count(distinct u.login)::int as users
           from generate_series(($2::date)::timestamp, ($3::date)::timestamp + interval '23 hours', interval '1 hour') g
           left join usage_hourly u on u.zone_id=$1 and (u.hour at time zone '${tz}') = g ${lf.replace('login', 'u.login')}
          where g <= (now() at time zone '${tz}') group by g order by g`, P)).rows
      : (await db.query(`select to_char(g, 'YYYY-MM-DD') as t, coalesce(sum(u.dl),0)::bigint as dl, coalesce(sum(u.ul),0)::bigint as ul, count(distinct u.login)::int as users
           from generate_series(date_trunc('${step}', $2::date), $3::date, interval '1 ${step}') g
           left join usage_daily u on u.zone_id=$1 and u.day between $2::date and $3::date and date_trunc('${step}', u.day) = g ${lf.replace('login', 'u.login')}
          group by g order by g`, P)).rows;
    const [{ rows: [tot] }, { rows: top }, { rows: lim }] = await Promise.all([
      db.query(`select coalesce(sum(dl),0)::bigint as dl, coalesce(sum(ul),0)::bigint as ul, count(distinct login)::int as users
                  from usage_daily where zone_id=$1 and day between $2::date and $3::date ${lf}`, P),
      // classement des clients (plus gros ou plus petits consommateurs)
      db.query(`select u.login, sum(u.dl)::bigint as dl, sum(u.ul)::bigint as ul, (sum(u.dl)+sum(u.ul))::bigint as total,
                  count(*)::int as days, max(u.day) as last_day, (array_agg(u.mac order by u.day desc))[1] as mac,
                  max(p.label) as label, max(a.name) as name, bool_or(a.id is not null) as account
                  from usage_daily u
                  left join tickets t on t.zone_id=u.zone_id and t.code=u.login left join pricings p on p.id=t.pricing_id
                  left join accounts a on a.zone_id=u.zone_id and a.login=u.login
                 where u.zone_id=$1 and u.day between $2::date and $3::date ${lf.replace('login', 'u.login')}
                 group by u.login order by total ${order}, u.login limit ${limit}`, P),
      db.query(`select id, login, down_k, up_k, expires_at from bw_limits where zone_id=$1 and ended_at is null and (expires_at is null or expires_at > now())`, [z.id]),
    ]);
    const n = (v) => Number(v) || 0;
    const lm = Object.fromEntries(lim.map((l) => [l.login, l]));
    res.json({ from, to, step, tz, order, login,
      total: { dl: n(tot.dl), ul: n(tot.ul), users: tot.users },
      series: series.map((r) => ({ t: r.t, dl: n(r.dl), ul: n(r.ul), users: r.users })),
      top: top.map((r) => ({ login: r.login, dl: n(r.dl), ul: n(r.ul), total: n(r.total), days: r.days, mac: r.mac,
        kind: /^T-/i.test(r.login) ? 'essai' : r.account ? 'compte' : 'code', label: r.label || r.name || null, limit: lm[r.login] || null })) });
  } catch (e) { console.error('admin/usage', e.message); res.status(400).json({ error: e.message.startsWith('Période') ? e.message : 'Requête invalide' }); }
});

// ---------------------------------------------------------------- BANDE PASSANTE (gérant)
app.get('/api/admin/bandwidth', async (req, res) => {
  try {
    const { rows: [z] } = await db.query('select * from zones where id=$1', [req.query.zone]).catch(() => ({ rows: [] }));
    if (!z) return res.status(404).json({ error: 'Zone inconnue' });
    const [{ rows: pricings }, { rows: limits }, { rows: [st] }] = await Promise.all([
      db.query('select id, label, active, rate_up_k, rate_down_k, shared_users, data_mb from pricings where zone_id=$1 and not promo and not archived order by sort, price', [z.id]),
      db.query(`select l.id, l.login, l.down_k, l.up_k, l.note, l.expires_at, l.created_at, coalesce(p.label, a.name) as label
                  from bw_limits l left join tickets t on t.zone_id=l.zone_id and t.code=l.login left join pricings p on p.id=t.pricing_id
                  left join accounts a on a.zone_id=l.zone_id and a.login=l.login
                 where l.zone_id=$1 and l.ended_at is null and (l.expires_at is null or l.expires_at > now()) order by l.id desc`, [z.id]),
      db.query('select sessions from router_status where zone_id=$1', [z.id]),
    ]);
    const live = (st?.sessions || []).map((x) => ({ user: x.user, mac: x.mac, dl: x.dl, ul: x.ul, up: x.up }));
    res.json({ total: { up_k: z.total_up_k, down_k: z.total_down_k }, trial: { min: z.trial_min || 0, rate_k: z.trial_rate_k || 1000 },
      branches: z.branches || {}, branches_applied: branchScript(z).hash === z.branches_hash,
      pricings, limits, limits_applied: (await bwScript(z.id)).hash === z.bw_hash || (!limits.length && !z.bw_hash), live });
  } catch (e) { console.error('admin/bandwidth', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});
app.post('/api/admin/bw-limits', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const login = String(b.login || '').trim();
    const { rows: [known] } = await db.query(`select 1 from tickets where zone_id=$1 and code=$2 union all select 1 from accounts where zone_id=$1 and login=$2 limit 1`, [z.id, login]);
    if (!known) throw new Error(/^T-/i.test(login) ? 'Essai gratuit : son débit se règle pour tous les essais (Bande passante › Essai gratuit)' : 'Code ou compte inconnu dans cette zone');
    const k = (v, w) => { const n = Math.round(Number(String(v ?? '').replace(',', '.')) * 1000); if (!Number.isFinite(n) || n < 64 || n > 1000000) throw new Error(`${w} : de 0,064 à 1 000 Mbit/s`); return n; };
    const down = k(b.down_m, 'Débit descendant'), up = b.up_m === '' || b.up_m == null ? down : k(b.up_m, 'Débit montant');
    const h = b.hours === '' || b.hours == null ? null : Number(String(b.hours).replace(',', '.'));
    if (h !== null && !(h > 0 && h <= 24 * 366)) throw new Error('Durée : en heures (vide = jusqu\'à ce que tu la retires)');
    await db.query("update bw_limits set ended_at=now() where zone_id=$1 and login=$2 and ended_at is null", [z.id, login]);   // une seule limite par client
    const { rows: [l] } = await db.query(`insert into bw_limits(zone_id,login,down_k,up_k,note,expires_at) values($1,$2,$3,$4,$5,
        case when $6::float is null then null else now() + $6::float * interval '1 hour' end) returning id`,
      [z.id, login, down, up, String(b.note || '').slice(0, 60) || null, h]);
    wake(z.id);
    res.json({ id: l.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/bw-limits/:id', async (req, res) => {
  const { rowCount } = await db.query('update bw_limits set ended_at=now() where id=$1 and zone_id=$2 and ended_at is null', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  if (rowCount) wake(String(req.query.zone));
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Limite inconnue ou déjà retirée' });
});

// ---------------------------------------------------------------- PUBLICITÉS (gérant)
const AD_IMG = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
function adFields(b, creating) {
  const o = {};
  if (creating || b.title !== undefined) { o.title = String(b.title || '').trim().slice(0, 60); if (o.title.length < 2) throw new Error('Titre : 2 caractères minimum'); }
  if (b.advertiser !== undefined) o.advertiser = String(b.advertiser || '').trim().slice(0, 60) || null;
  if (creating || b.image !== undefined) {
    if (!AD_IMG.test(b.image || '')) throw new Error('Image manquante ou invalide (PNG, JPEG ou WebP)');
    if (b.image.length > 200_000) throw new Error('Image trop lourde : 150 Ko maximum après réduction');
    o.image = b.image;
  }
  if (b.text !== undefined) o.text = String(b.text || '').trim().slice(0, 120) || null;
  if (creating || b.placement !== undefined) { if (!['banner', 'interstitial'].includes(b.placement || 'banner')) throw new Error('Emplacement inconnu'); o.placement = b.placement || 'banner'; }
  if (b.seconds !== undefined) { const n = Number(b.seconds); if (!Number.isInteger(n) || n < 3 || n > 30) throw new Error('Durée de la pub plein écran : 3 à 30 secondes'); o.seconds = n; }
  if (b.weight !== undefined) { const n = Number(b.weight); if (!Number.isInteger(n) || n < 1 || n > 10) throw new Error('Priorité : 1 à 10'); o.weight = n; }
  if (b.active !== undefined) o.active = Boolean(b.active);
  if (b.auto_close !== undefined) o.auto_close = Boolean(b.auto_close);
  if (creating || b.moment !== undefined) { const m = b.moment || (b.placement === 'interstitial' ? 'before' : 'both'); if (!['before', 'after', 'both'].includes(m)) throw new Error('Moment inconnu'); o.moment = m; }
  if (b.audience !== undefined) { if (!['all', 'trial', 'paid'].includes(b.audience)) throw new Error('Public inconnu'); o.audience = b.audience; }
  // où la diffuser : « both » (portail + Mon Wi-Fi), « portal » ou « app »
  if (b.channels !== undefined) {
    if (!['both', 'portal', 'app'].includes(b.channels)) throw new Error('Diffusion inconnue');
    o.on_portal = b.channels !== 'app'; o.on_app = b.channels !== 'portal';
  }
  if (b.app_own !== undefined) o.app_own = Boolean(b.app_own);
  if (b.app_seconds !== undefined) {
    if (b.app_seconds === null || b.app_seconds === '') o.app_seconds = null;
    else { const n = Number(b.app_seconds); if (!Number.isInteger(n) || n < 3 || n > 30) throw new Error('Durée dans Mon Wi-Fi : 3 à 30 secondes'); o.app_seconds = n; }
  }
  for (const k of ['starts_at', 'ends_at', 'app_starts_at', 'app_ends_at']) if (b[k] !== undefined) {
    if (!b[k]) o[k] = null;
    else { const d = new Date(b[k]); if (isNaN(d)) throw new Error('Date invalide'); o[k] = d; }
  }
  if (creating || b.link_kind !== undefined || b.link !== undefined) {
    const kind = b.link_kind || 'none';
    let v = String(b.link || '').trim();
    if (kind === 'url' && v && !/^[a-z]+:/i.test(v)) v = 'https://' + v;   // « jumia.ci » -> « https://jumia.ci »
    if (kind === 'none') { o.link_kind = 'none'; o.link = null; }
    else if (kind === 'tel' || kind === 'whatsapp') { const d = v.replace(/\D/g, ''); if (d.length < 8 || d.length > 15) throw new Error('Numéro de l\'annonceur invalide'); o.link_kind = kind; o.link = d; }
    else if (kind === 'url') { if (!/^https?:\/\/[^\s"'<>]{4,300}$/.test(v)) throw new Error('Lien : commence par https://'); o.link_kind = 'url'; o.link = v; }
    else throw new Error('Type de lien inconnu');
  }
  return o;
}
app.get('/api/admin/ads', async (req, res) => {
  const { rows } = await db.query(`select a.id, a.title, a.advertiser, a.image, a.text, a.link_kind, a.link, a.placement, a.seconds, a.weight,
       a.auto_close, coalesce(a.moment,'before') as moment, a.audience, a.video_v,
       (select size from ad_videos v where v.ad_id=a.id) as video_size,
       a.starts_at, a.ends_at, a.active, a.created_at, a.on_portal, a.on_app, a.app_own, a.app_starts_at, a.app_ends_at, a.app_seconds,
       (a.active and a.on_portal and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at > now())) as live_portal,
       (${APP_AD_LIVE.replace(/\b(active|on_app|app_own|app_starts_at|app_ends_at|starts_at|ends_at)\b/g, 'a.$1')}) as live_app,
       coalesce(sum(s.views) filter (where s.day > current_date - 30),0)::int as views_30, coalesce(sum(s.clicks) filter (where s.day > current_date - 30),0)::int as clicks_30,
       coalesce(sum(s.views),0)::int as views, coalesce(sum(s.clicks),0)::int as clicks,
       coalesce(sum(s.views) filter (where s.day = current_date),0)::int as views_today,
       false as live
     from ads a left join ad_stats s on s.ad_id=a.id where a.zone_id=$1 group by a.id order by a.active desc, a.id desc`, [req.query.zone]).catch(() => ({ rows: [] }));
  for (const a of rows) a.live = a.live_portal || a.live_app;
  res.json({ list: rows, max_live: MAX_LIVE_ADS });
});
app.post('/api/admin/ads', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const f = adFields(b, true), keys = Object.keys(f);
    const { rows: [a] } = await db.query(`insert into ads(zone_id,${keys.join(',')}) values($1,${keys.map((_, i) => '$' + (i + 2)).join(',')}) returning id`, [z.id, ...keys.map((k) => f[k])]);
    res.json({ id: a.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.patch('/api/admin/ads/:id', async (req, res) => {
  try {
    const f = adFields(req.body || {}, false), keys = Object.keys(f);
    if (!keys.length) return res.json({ ok: true });
    const { rowCount } = await db.query(`update ads set ${keys.map((k, i) => `${k}=$${i + 3}`).join(',')} where id=$1 and zone_id=$2`,
      [req.params.id, req.body.zone, ...keys.map((k) => f[k])]);
    rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Publicité inconnue' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/ads/:id', async (req, res) => {
  const { rowCount } = await db.query('delete from ads where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Publicité inconnue' });
});
// Vidéo d'une publicité (MP4 ou WebM, 10 Mo max), envoyée telle quelle (corps brut) après la création de la pub
const AD_VIDEO_MAX = 10 * 1048576;
function videoMime(buf) {
  if (buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp') return 'video/mp4';
  if (buf.length > 4 && buf.readUInt32BE(0) === 0x1A45DFA3) return 'video/webm';
  return null;
}
app.put('/api/admin/ads/:id/video', express.raw({ type: () => true, limit: AD_VIDEO_MAX + 1024 }), async (req, res) => {
  try {
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) throw new Error('Vidéo manquante');
    if (buf.length > AD_VIDEO_MAX) throw new Error('Vidéo trop lourde : 10 Mo maximum');
    const mime = videoMime(buf);
    if (!mime) throw new Error('Format non pris en charge : envoie une vidéo MP4 (ou WebM)');
    const { rows: [a] } = await db.query('select id from ads where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rows: [] }));
    if (!a) return res.status(404).json({ error: 'Publicité inconnue' });
    await db.query(`insert into ad_videos(ad_id, mime, data, size) values($1,$2,$3,$4)
       on conflict (ad_id) do update set mime=excluded.mime, data=excluded.data, size=excluded.size, created_at=now()`, [a.id, mime, buf, buf.length]);
    await db.query('update ads set video_v = coalesce(video_v, 0) + 1 where id=$1', [a.id]);
    videoCache.delete(a.id);
    res.json({ ok: true, size: buf.length });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/ads/:id/video', async (req, res) => {
  const { rowCount } = await db.query('update ads set video_v=null where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  if (!rowCount) return res.status(404).json({ error: 'Publicité inconnue' });
  await db.query('delete from ad_videos where ad_id=$1', [req.params.id]).catch(() => {});
  videoCache.delete(Number(req.params.id));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- PROMOS GRATUITES (gérant)
app.get('/api/admin/promos', async (req, res) => {
  const { rows } = await db.query(`select o.id, o.title, o.starts_at, o.ends_at, o.max_claims, o.repeat, o.active, o.created_at, o.shared, o.code, p.shared_users,
       (select t.status from tickets t where t.zone_id=o.zone_id and t.promo_id=o.id and t.code=o.code) as code_status,
       -- code partagé supprimé, suspendu ou expiré : la promo n'apparaît plus nulle part (portail, Mon Wi-Fi)
       (o.shared and not exists(select 1 from tickets t where t.zone_id=o.zone_id and t.code=o.code and t.promo_id=o.id and not t.retire
          and t.status in ('free','sold','pending_router','pushing') and not t.disabled and not t.expired)) as code_gone,
       p.uptime, p.validity_s, p.data_mb, p.rate_down_k, p.rate_up_k,
       (select count(*) from promo_claims c where c.promo_id=o.id)::int as claims,
       (select count(*) from promo_claims c where c.promo_id=o.id and c.day=current_date)::int as claims_today,
       (select count(*) from tickets t where t.promo_id=o.id and t.first_used_at is not null)::int as used,
       (o.active and (o.starts_at is null or o.starts_at <= now()) and (o.ends_at is null or o.ends_at > now())) as live
     from promos o join pricings p on p.id=o.pricing_id where o.zone_id=$1 and not o.pass order by o.active desc, o.id desc`, [req.query.zone]).catch(() => ({ rows: [] }));
  res.json(rows.map((o) => ({ ...o, desc: promoDesc(o), full: !!o.max_claims && o.claims >= o.max_claims })));
});
function promoFields(b, creating) {
  const o = {};
  if (creating || b.title !== undefined) {
    o.title = String(b.title || '').trim().slice(0, 40);
    if (o.title.length < 2 || /[$<>"]/.test(o.title)) throw new Error('Nom de la promo : 2 à 40 caractères');
  }
  for (const k of ['starts_at', 'ends_at']) if (b[k] !== undefined) {
    if (!b[k]) o[k] = null; else { const d = new Date(b[k]); if (isNaN(d)) throw new Error('Date invalide'); o[k] = d; }
  }
  if (b.max_claims !== undefined) {
    if (b.max_claims === null || b.max_claims === '') o.max_claims = null;
    else { const n = Number(b.max_claims); if (!Number.isInteger(n) || n < 1 || n > 100000) throw new Error('Nombre de bénéficiaires : 1 à 100 000 (vide = sans limite)'); o.max_claims = n; }
  }
  if (creating || b.repeat !== undefined) { const r = b.repeat || 'once'; if (!['once', 'daily'].includes(r)) throw new Error('Fréquence inconnue'); o.repeat = r; }
  if (b.active !== undefined) o.active = !!b.active;
  if (o.starts_at && o.ends_at && o.ends_at <= o.starts_at) throw new Error('La fin doit être après le début');
  return o;
}
// Nouvelle promo : crée son forfait caché (0 F, jamais en vente) qui porte la durée, le délai, le débit et le volume
app.post('/api/admin/promos', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const f = promoFields(b, true);
    const n = Number(b.duration), unit = b.unit;
    if (!Number.isInteger(n) || n < 1 || n > 365 || !['h', 'd'].includes(unit)) throw new Error('Durée : 1 à 365 heures ou jours');
    const uptime = n + unit;
    const validity = b.validity_h === undefined || b.validity_h === null || b.validity_h === '' ? durSec(uptime) : validityS(b.validity_h);
    if (validity < durSec(uptime)) throw new Error('Le délai pour l\'utiliser doit être au moins égal à sa durée');
    const down = Math.round(Number(b.rate_down_m || 2) * 1000), up = b.rate_up_m ? Math.round(Number(b.rate_up_m) * 1000) : down;
    if (!(down >= 64 && down <= 1000000 && up >= 64 && up <= 1000000)) throw new Error('Débit : 0,064 à 1000 Mbit/s');
    let data = null;
    if (b.mode !== 'shared' && b.data_mb !== undefined && b.data_mb !== null && b.data_mb !== '') {
      data = Number(b.data_mb); if (!Number.isInteger(data) || data < 50 || data > 1000000) throw new Error('Volume : 50 Mo à 1 000 Go');
    }
    // Code partagé : un seul code affiché sur le portail, N personnes connectées en même temps avec,
    // valable « durée » à partir du début de la promo (pas de compteur par personne, pas de volume commun)
    const shared = b.mode === 'shared';
    let users = 1, code = null;
    if (shared) {
      users = Number(b.users);
      if (!Number.isInteger(users) || users < 2 || users > 1000) throw new Error('Nombre de personnes en même temps : 2 à 1000');
      code = String(b.code || '').trim().toUpperCase();
      if (code && !/^[A-Z0-9]{4,8}$/.test(code)) throw new Error("Code : 4 à 8 lettres ou chiffres, sans espace");
      const start = f.starts_at || new Date(), end = new Date(start.getTime() + durSec(uptime) * 1000);
      // la promo dure exactement la validité du code : pour l'arrêter plus tôt, « Arrêter la promo »
      f.starts_at = start; f.ends_at = end;
      f.max_claims = null; f.repeat = 'once'; data = null;
    }
    const c = await db.connect();
    try {
      await c.query('begin');
      const { rows: [p] } = await c.query(`insert into pricings(zone_id,profile,label,price,uptime,sort,category,rate_up_k,rate_down_k,shared_users,validity_s,data_mb,active,promo)
         values($1,'tmp',$2,0,$3,999,'smartphone',$4,$5,$8,$6,$7,false,true) returning id`, [z.id, ('Promo · ' + f.title).slice(0, 30), uptime, up, down, shared ? durSec(uptime) : validity, data, users]);
      await c.query("update pricings set profile='F' || id where id=$1", [p.id]);
      const keys = Object.keys(f), ph = keys.map((_, i) => '$' + (i + 3)).join(',');
      const { rows: [o] } = await c.query('insert into promos(zone_id,pricing_id,' + keys.join(',') + ') values($1,$2,' + ph + ') returning id', [z.id, p.id, ...keys.map((k) => f[k])]);
      if (shared) {
        if (code) {
          const { rows: dup } = await c.query('select 1 from tickets where zone_id=$1 and code=$2 union all select 1 from accounts where zone_id=$1 and upper(login)=$2', [z.id, code]);
          if (dup.length) throw new Error('Ce code existe déjà dans la zone : choisis-en un autre (ou laisse vide)');
        }
        let made = null;
        for (let i = 0; i < 6 && !made; i++) {
          // first_used_at = début de la promo : le délai court pour tout le monde à partir de là
          const r = await c.query(`insert into tickets(zone_id,pricing_id,code,validity_s,promo_id,first_used_at) values($1,$2,$3,$4,$5,$6)
             on conflict do nothing returning code`, [z.id, p.id, code || newCode(), durSec(uptime), o.id, f.starts_at]);
          if (r.rowCount) made = r.rows[0].code; else if (code) throw new Error('Ce code existe déjà dans la zone : choisis-en un autre');
        }
        if (!made) throw new Error('Réessaie');
        await c.query('update promos set shared=true, code=$2 where id=$1', [o.id, made]);
      }
      await c.query('commit');
      if (shared) wake(z.id);
      res.json({ id: o.id });
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.patch('/api/admin/promos/:id', async (req, res) => {
  try {
    const b = req.body || {}, f = promoFields(b, false);
    const { rows: [ex] } = await db.query(`select o.id, o.shared, o.code, o.pricing_id, o.starts_at, o.ends_at, p.uptime
      from promos o join pricings p on p.id=o.pricing_id where o.id=$1 and o.zone_id=$2`, [req.params.id, b.zone]);
    if (!ex) return res.status(404).json({ error: 'Promo inconnue' });
    // Code partagé : un seul code et un forfait caché à lui -> tout se modifie (personnes, débit, durée, code),
    // le routeur applique les changements à sa prochaine synchro (profil, délai, nouveau code)
    if (ex.shared && ['users', 'rate_down_m', 'duration', 'code', 'starts_at', 'ends_at'].some((k) => b[k] !== undefined)) {
      const pset = {};
      if (b.users !== undefined && b.users !== '' && b.users !== null) {
        const u = Number(b.users); if (!Number.isInteger(u) || u < 2 || u > 1000) throw new Error('Nombre de personnes en même temps : 2 à 1000');
        pset.shared_users = u;
      }
      if (b.rate_down_m !== undefined && b.rate_down_m !== '' && b.rate_down_m !== null) {
        const d = Math.round(Number(b.rate_down_m) * 1000); if (!(d >= 64 && d <= 1000000)) throw new Error('Débit : 0,064 à 1000 Mbit/s');
        pset.rate_down_k = d; pset.rate_up_k = d;
      }
      let uptime = ex.uptime;
      if (b.duration !== undefined && b.duration !== '' && b.duration !== null) {
        const n = Number(b.duration); if (!Number.isInteger(n) || n < 1 || n > 365 || !['h', 'd'].includes(b.unit)) throw new Error('Durée : 1 à 365 heures ou jours');
        uptime = n + b.unit; pset.uptime = uptime; pset.validity_s = durSec(uptime);
      }
      const start = f.starts_at !== undefined ? (f.starts_at || new Date()) : (ex.starts_at || new Date()), end = new Date(start.getTime() + durSec(uptime) * 1000);
      f.starts_at = start; f.ends_at = end;   // la promo dure exactement la validité du code
      let code = b.code === undefined ? ex.code : String(b.code || '').trim().toUpperCase();
      if (!code) code = ex.code;
      if (!/^[A-Z0-9]{4,8}$/.test(code)) throw new Error('Code : 4 à 8 lettres ou chiffres, sans espace');
      const c = await db.connect();
      try {
        await c.query('begin');
        const pk = Object.keys(pset);
        if (pk.length) await c.query('update pricings set ' + pk.map((k, i) => k + '=$' + (i + 2)).join(',') + ' where id=$1', [ex.pricing_id, ...pk.map((k) => pset[k])]);
        if (code !== ex.code) {
          const { rows: dup } = await c.query('select 1 from tickets where zone_id=$1 and code=$2 union all select 1 from accounts where zone_id=$1 and upper(login)=$2', [b.zone, code]);
          if (dup.length) throw new Error('Ce code existe déjà dans la zone : choisis-en un autre');
          // l'ancien code est retiré du routeur, le nouveau y part à la prochaine synchro
          await c.query('update tickets set retire=true, disabled=true, flag_pending=false, flag_batch=null, purge_batch=null where zone_id=$1 and promo_id=$2 and code=$3', [b.zone, ex.id, ex.code]);
          await c.query(`insert into tickets(zone_id,pricing_id,code,validity_s,promo_id,first_used_at) values($1,$2,$3,$4,$5,$6)`,
            [b.zone, ex.pricing_id, code, durSec(uptime), ex.id, start]);
          f.code = code;
        } else {
          // même code : nouveau délai / nouveau début ; un code expiré redevient valable s'il est dans la nouvelle période
          await c.query(`update tickets set validity_s=$4, first_used_at=$5,
                 expired = case when expired and removed_at is null and $5::timestamptz + make_interval(secs => $4::int) > now() then false else expired end,
                 flag_pending = flag_pending or (expired and removed_at is null and $5::timestamptz + make_interval(secs => $4::int) > now()),
                 flag_batch = case when expired and removed_at is null and $5::timestamptz + make_interval(secs => $4::int) > now() then null else flag_batch end
               where zone_id=$1 and promo_id=$2 and code=$3 and not retire`, [b.zone, ex.id, code, durSec(uptime), start]);
        }
        const keys = Object.keys(f);
        await c.query('update promos set ' + keys.map((k, i) => k + '=$' + (i + 3)).join(',') + ' where id=$1 and zone_id=$2', [ex.id, b.zone, ...keys.map((k) => f[k])]);
        await c.query('commit');
      } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
      wake(b.zone);
      return res.json({ ok: true });
    }
    const keys = Object.keys(f);
    if (!keys.length) return res.json({ ok: true });
    const sets = keys.map((k, i) => k + '=$' + (i + 3)).join(',');
    const { rows: [o] } = await db.query('update promos set ' + sets + ' where id=$1 and zone_id=$2 returning id, zone_id, shared, code, active', [req.params.id, req.body.zone, ...keys.map((k) => f[k])]);
    if (!o) return res.status(404).json({ error: 'Promo inconnue' });
    if (o.shared && f.active !== undefined) {
      await db.query('update tickets set disabled=$3, flag_pending=true, flag_batch=null where zone_id=$1 and promo_id=$2 and code=$4 and not retire', [o.zone_id, o.id, !o.active, o.code]);
      wake(o.zone_id);
    }
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Supprimer une promo : les codes déjà donnés restent valables jusqu'à leur fin
app.delete('/api/admin/promos/:id', async (req, res) => {
  // code partagé : retiré du routeur (sinon il resterait affiché ailleurs et utilisable par tout le monde)
  const { rows: [sh] } = await db.query('select id, code from promos where id=$1 and zone_id=$2 and shared', [req.params.id, req.query.zone]).catch(() => ({ rows: [] }));
  if (sh) {
    await db.query("update tickets set retire=true, disabled=true, flag_pending=false, flag_batch=null, purge_batch=null where zone_id=$1 and promo_id=$2 and code=$3", [req.query.zone, sh.id, sh.code]).catch(() => {});
    wake(req.query.zone);
  }
  const { rowCount } = await db.query('delete from promos where id=$1 and zone_id=$2', [req.params.id, req.query.zone]).catch(() => ({ rowCount: 0 }));
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Promo inconnue' });
});

// ---------------------------------------------------------------- ÉDITEUR DU PORTAIL
app.get('/api/admin/zones/:id/portal', async (req, res) => {
  const z = await zoneOr404(req, res); if (!z) return;
  const { rows: offers } = await db.query('select label from pricings where zone_id=$1 and active order by sort, price', [z.id]);
  res.json({ portal: z.portal || {}, offers: offers.map((o) => o.label),
    deployed: z.portal_hash === portalHash(await withAds(z)), deployed_at: z.portal_at, last_sync_at: z.last_sync_at });
});
app.put('/api/admin/zones/:id/portal', async (req, res) => {
  try {
    const z = await zoneOr404(req, res); if (!z) return;
    const b = req.body || {}, p = {};
    const txt = (v, n, what) => { const s = String(v || '').replace(/[\u0000-\u001f]/g, ' ').trim(); if (s.length > n) throw new Error(`${what} : ${n} caractères maximum`); return s; };
    for (const k of ['color', 'accent']) if (b[k]) { if (!HEX.test(b[k])) throw new Error('Couleur invalide'); p[k] = b[k]; }
    p.tagline = txt(b.tagline, 60, 'Slogan');
    p.notice = txt(b.notice, 160, 'Message d\'annonce');
    p.best = txt(b.best, 30, 'Forfait mis en avant');
    if (b.logo) {
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.logo)) throw new Error('Logo : image PNG, JPEG ou WEBP');
      if (b.logo.length > 120000) throw new Error('Logo trop lourd (90 Ko maximum)');
      p.logo = b.logo;
    }
    Object.keys(p).forEach((k) => { if (p[k] === '') delete p[k]; });
    await db.query('update zones set portal=$2 where id=$1', [z.id, JSON.stringify(p)]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Aperçu : le portail tel que le client le verra (variables du routeur remplacées par des exemples)
app.post('/api/admin/zones/:id/portal/preview', async (req, res) => {
  const z = await zoneOr404(req, res); if (!z) return;
  const d = req.body?.draft && typeof req.body.draft === 'object' ? req.body.draft : null;
  const draft = d && { color: HEX.test(d.color || '') ? d.color : undefined, accent: HEX.test(d.accent || '') ? d.accent : undefined,
    tagline: String(d.tagline || '').slice(0, 60), notice: String(d.notice || '').slice(0, 160), best: String(d.best || '').slice(0, 30),
    logo: /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(d.logo || '') ? d.logo : undefined };
  res.type('text/html; charset=utf-8').send(await portalView(z, draft));
});
// Portail tel que le client le voit (variables du routeur vidées : les boutons ne connectent personne)
async function portalView(z, draft) {
  const za = await withAds(z);
  return portalPage(PUBLIC_URL, draft ? { ...za, portal: draft } : za)
    .replace(/\$\(if error\)[\s\S]*?\$\(endif\)/g, '')
    .replace(/\$\(link-login-only\)/g, '#').replace(/\$\([a-z-]+\)/g, '');
}
// Lien d'aperçu à durée courte (10 min) : WiFi Pro l'affiche dans un cadre (ses règles de sécurité bloquent un aperçu injecté)
const PV_KEY = crypto.randomBytes(32);
const pvSig = (zid, exp) => crypto.createHmac('sha256', PV_KEY).update(zid + '.' + exp).digest('hex').slice(0, 32);
app.post('/api/admin/zones/:id/portal/link', async (req, res) => {
  const z = await zoneOr404(req, res); if (!z) return;
  const exp = Math.floor(Date.now() / 1000) + 600;
  res.json({ url: `/portal-view/${z.id}?e=${exp}&s=${pvSig(z.id, exp)}` });
});
app.get('/portal-view/:id', async (req, res) => {
  const id = String(req.params.id), exp = Number(req.query.e) || 0, sig = String(req.query.s || '');
  const good = UUID.test(id) && exp > Date.now() / 1000 && sig.length === 32 && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(pvSig(id, exp)));
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'self'" });
  if (!good) return res.status(403).type('text/plain; charset=utf-8').send('Lien expiré : rouvre l\'aperçu depuis WiFi Pro.');
  const { rows: [z] } = await db.query('select * from zones where id=$1', [id]).catch(() => ({ rows: [] }));
  if (!z) return res.status(404).type('text/plain; charset=utf-8').send('Zone inconnue');
  res.type('text/html; charset=utf-8').send(await portalView(z, null));
});

// Rapport du soir : activer / heure (0-23, heure de Côte d'Ivoire = UTC) ; ou l'envoyer tout de suite
app.put('/api/admin/zones/:id/report', async (req, res) => {
  try {
    const z = await zoneOr404(req, res); if (!z) return;
    const hour = req.body.hour === undefined ? z.report_hour : Number(req.body.hour);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('Heure : de 0 à 23');
    // changer l'heure le jour même : le rapport du jour peut repartir à la nouvelle heure
    await db.query('update zones set report_enabled=$2, report_hour=$3, report_sent_on = case when $3 <> report_hour then null else report_sent_on end where id=$1',
      [z.id, req.body.enabled === undefined ? z.report_enabled : Boolean(req.body.enabled), hour]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/admin/zones/:id/report/send', async (req, res) => {
  const z = await zoneOr404(req, res); if (!z) return;
  const text = await buildReport(z.id);
  if (!(await channels(z.id)).telegram) return res.status(400).json({ error: 'Aucun Telegram pour cette zone : règle-le d\'abord ci-dessus.', preview: text });
  const r = await notify(text, z.id);
  r.sent.length ? res.json({ ok: true, preview: text }) : res.status(502).json({ error: 'Envoi impossible : ' + r.errors.join(', '), preview: text });
});

// Trouver tout seul l'Id : on lit le dernier message reçu par le bot (« Démarrer » ou n'importe quel texte)
app.post('/api/admin/zones/:id/telegram/detect', async (req, res) => {
  try {
    const z = await zoneOr404(req, res); if (!z) return;
    const tok = cleanTok(req.body?.token) || z.telegram_token;
    if (!tok) throw new Error('Enregistre d\'abord le jeton du bot.');
    const r = await fetch(`${TG_API}/bot${tok}/getUpdates?limit=50`, { signal: AbortSignal.timeout(15000) });
    if (r.status === 401 || r.status === 404) throw new Error('Jeton du bot refusé : recopie-le depuis @BotFather.');
    const d = await r.json().catch(() => ({}));
    const msgs = (d.result || []).map((u) => u.message || u.my_chat_member || u.edited_message).filter((m) => m && m.chat);
    const last = msgs[msgs.length - 1];
    if (!last) throw new Error('Aucun message reçu par le bot : ouvre TON bot dans Telegram, appuie sur « Démarrer » (ou écris « bonjour »), puis réessaie.');
    const chat = String(last.chat.id);
    const who = [last.chat.first_name, last.chat.last_name].filter(Boolean).join(' ') || last.chat.title || last.chat.username || '';
    await db.query('update zones set telegram_token=coalesce($2, telegram_token), telegram_chat_id=$3 where id=$1',
      [z.id, req.body?.token ? tok : null, chat]);
    res.json({ chat_id: chat, name: who });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Vente directe (client qui appelle, écrit sur WhatsApp ou paie en espèces) : le gérant encaisse lui-même,
// la plateforme donne un code disponible de CETTE zone et compte la vente dans les statistiques.
app.post('/api/admin/sell', async (req, res) => {
  try {
    const { zoneId, pricingId, method } = req.body || {};
    const sale = await adminSale(zoneId, pricingId, method, req.body.phone);
    if (sale.pid) codeToThread(sale.pid);
    res.json({ ...sale, pid: undefined });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
async function adminSale(zoneId, pricingId, method, phoneIn) {
  {
    if (!['ESPECES', 'MOMO_DIRECT'].includes(method)) throw new Error('Mode de paiement inconnu');
    const { rows: [z] } = await db.query('select id, dial_code from zones where id=$1', [zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const { rows: [p] } = await db.query('select * from pricings where id=$1 and zone_id=$2', [pricingId, z.id]);
    if (!p) throw new Error('Forfait inconnu');
    let phone = '';
    if (String(phoneIn || '').replace(/\D/g, '')) {
      phone = normalizePhone(phoneIn, z.dial_code);
      if (!phone) throw new Error('Numéro du client invalide');
    }
    const { rows: [pay] } = await db.query(
      `insert into payments(zone_id,pricing_id,pricing_label,amount,phone) values($1,$2,$3,$4,$5) returning id`,
      [z.id, p.id, p.label, p.price, phone]);
    const { rows: [r] } = await db.query('select assign_ticket($1,$2) as code', [pay.id, method]);
    if (!r.code) {   // plus de code disponible : on n'enregistre pas de vente
      await db.query('delete from payments where id=$1', [pay.id]);
      throw new Error(`Plus aucun code « ${p.label} » disponible. Attends la prochaine synchro du routeur (2 min).`);
    }
    return { code: r.code, label: p.label, price: p.price, pid: pay.id };
  }
}
// Vendre un forfait depuis la conversation d'un client : vente enregistrée, code envoyé dans sa conversation Mon Wi-Fi
app.post('/api/admin/support/:id/sell', async (req, res) => {
  try {
    const zone = req.body?.zone;
    const { rows: [t] } = await db.query('select id, phone from support_threads where id=$1 and zone_id=$2', [req.params.id, zone]).catch(() => ({ rows: [] }));
    if (!t) return supNF(res);
    const sale = await adminSale(zone, req.body?.pricingId, req.body?.method || 'ESPECES', t.phone);
    await SUP.sendCode(zone, { thread: t.id, code: sale.code }, 'Gérant', null);
    res.json({ ...sale, pid: undefined });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------------------------------------------------------------- CLIENTS MON WI-FI (comptes : numéro, nom, prénoms)
// Le gérant et les revendeurs autorisés (« Voir les numéros ») voient leurs clients et peuvent les appeler ou leur écrire.
db.query(`update clients c set zone_id = coalesce(
    (select t.zone_id from tickets t where t.client_id=c.id order by coalesce(t.first_used_at, t.sold_at, t.created_at) desc limit 1),
    (select min(id::text)::uuid from zones having count(*) = 1)) where c.zone_id is null`)
  .then((r) => r.rowCount && console.log('clients sans zone rattachés :', r.rowCount)).catch((e) => console.error('clients zone', e.message));
async function zoneClients(zone, q, all) {
  const term = String(q || '').trim().slice(0, 40), digits = term.replace(/\D/g, '');
  const { rows } = await db.query(`
    select c.id, c.phone, c.last_name, c.first_name, c.created_at, c.last_seen_at,
           count(t.id)::int as codes, count(t.id) filter (where not t.expired and not t.disabled and not t.retire and t.merged_into is null)::int as valid,
           max(coalesce(t.first_used_at, t.sold_at)) as last_code_at,
           (select coalesce(sum(u.dl + u.ul), 0) from usage_hourly u join tickets x on x.zone_id=u.zone_id and x.code=u.login
             where x.client_id=c.id and u.zone_id=$1 and u.hour > now() - interval '30 days')::float8 as data_30,
           (select case when a.expired or a.disabled then 0 else greatest(a.credit_s - a.used_s, 0) end from accounts a where a.zone_id=$1 and a.client_id=c.id)::float8 as acct_s
      from clients c left join tickets t on t.client_id=c.id and t.zone_id=$1
     where (c.zone_id=$1 or t.id is not null or ($4::boolean and c.zone_id is null))
       and ($2 = '' or c.last_name ilike '%' || $2 || '%' or c.first_name ilike '%' || $2 || '%' or ($3 <> '' and c.phone like '%' || $3 || '%'))
     group by c.id order by coalesce(c.last_seen_at, c.created_at) desc limit 300`, [zone, term, digits, !!all]);
  return rows;
}
async function clientCodes(zone, id) {
  const { rows } = await db.query(`select t.code, p.label, t.sold_at, t.first_used_at, t.last_used_at, t.expired, t.disabled, (t.merged_into is not null or t.redeemed_acct is not null) as merged,
      (select coalesce(sum(u.dl + u.ul), 0) from usage_hourly u where u.zone_id=t.zone_id and u.login=t.code)::float8 as data_b
     from tickets t join pricings p on p.id=t.pricing_id where t.client_id=$2 and t.zone_id=$1
     order by coalesce(t.first_used_at, t.sold_at, t.created_at) desc limit 50`, [zone, id]);
  return rows;
}
app.get('/api/admin/clients', async (req, res) => {
  if (!UUID.test(String(req.query.zone || ''))) return res.status(400).json({ error: 'Zone inconnue' });
  res.set('Cache-Control', 'no-store').json({ list: await zoneClients(req.query.zone, req.query.q, true) });
});
app.get('/api/admin/clients/:id', async (req, res) => {
  if (!UUID.test(String(req.query.zone || '')) || !/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Requête invalide' });
  res.json({ codes: await clientCodes(req.query.zone, req.params.id), client: await clientFull(req.params.id), account: await clientAcct(req.query.zone, req.params.id) });
});
// Fiche complète d'un compte client (gérant). Le code de verrouillage n'est jamais lisible : il est enregistré chiffré
// de façon irréversible. Le gérant peut en donner un nouveau (choisi par lui ou tiré au hasard).
async function clientFull(id) {
  const { rows: [c] } = await db.query(`select c.id, c.phone, c.last_name, c.first_name, c.zone_id, z.name as zone_name, c.created_at, c.last_seen_at,
      c.pin_fails, c.pin_lock_until, r.name as ref_seller,
      (select count(*)::int from client_ids i where i.client_id=c.id and i.expires_at > now()) as devices,
      (select max(seen_at) from client_ids i where i.client_id=c.id) as device_seen,
      (select count(*)::int from tickets t where t.client_id=c.id) as codes_all,
      (select count(*)::int from payments p where p.client_id=c.id and p.status='success') as buys,
      (select coalesce(sum(amount),0)::int from payments p where p.client_id=c.id and p.status='success') as spent
     from clients c left join zones z on z.id=c.zone_id left join resellers r on r.id=c.ref_rs where c.id=$1`, [id]).catch(() => ({ rows: [] }));
  return c || null;
}
app.patch('/api/admin/clients/:id', async (req, res) => {
  try {
    if (!/^\d+$/.test(req.params.id)) throw new Error('Requête invalide');
    const b = req.body || {}, set = [], val = [req.params.id];
    const add = (col, v) => { val.push(v); set.push(`${col}=$${val.length}`); };
    if (b.last_name !== undefined) { const v = cleanName(b.last_name); if (v.length < 2) throw new Error('Nom : 2 lettres minimum'); add('last_name', v); }
    if (b.first_name !== undefined) { const v = cleanName(b.first_name); if (v.length < 2) throw new Error('Prénom : 2 lettres minimum'); add('first_name', v); }
    if (b.zone_id !== undefined) { if (!UUID.test(String(b.zone_id))) throw new Error('Zone inconnue'); add('zone_id', b.zone_id); }
    if (b.phone !== undefined) {
      const { rows: [z] } = await db.query('select z.dial_code from clients c left join zones z on z.id=c.zone_id where c.id=$1', [req.params.id]);
      const tel = normalizePhone(b.phone, z?.dial_code || '225'); if (!tel) throw new Error('Numéro de téléphone invalide');
      const { rows: [o] } = await db.query('select id from clients where phone=$1 and id<>$2', [tel, req.params.id]);
      if (o) throw new Error('Ce numéro a déjà un autre compte client');
      add('phone', tel);
    }
    if (!set.length) throw new Error('Rien à modifier');
    const { rowCount } = await db.query(`update clients set ${set.join(', ')} where id=$1`, val);
    if (!rowCount) return res.status(404).json({ error: 'Client introuvable' });
    await followAcct(req.params.id).catch((e) => console.error('compte client', e.message));
    res.json({ ok: true, client: await clientFull(req.params.id) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Supprimer un compte : ses codes restent valables (ils ne sont plus rattachés à personne), ses téléphones sont déconnectés.
app.delete('/api/admin/clients/:id', async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Requête invalide' });
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query('update tickets set client_id=null where client_id=$1', [req.params.id]);
    await c.query('update support_threads set client_id=null where client_id=$1', [req.params.id]);
    // son compte rechargeable : effacé s'il n'a jamais servi, sinon gardé avec son crédit
    await c.query('delete from accounts a where a.client_id=$1 and a.credit_s=0 and a.used_s=0 and not a.sync_pending and not exists (select 1 from payments p where p.account_id=a.id)', [req.params.id]);
    await c.query('update accounts set client_id=null where client_id=$1', [req.params.id]);
    const { rowCount } = await c.query('delete from clients where id=$1', [req.params.id]);
    await c.query('commit');
    rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Client introuvable' });
  } catch (e) { await c.query('rollback').catch(() => {}); res.status(400).json({ error: e.message }); } finally { c.release(); }
});
// Déconnecter le compte de tous ses téléphones
app.post('/api/admin/clients/:id/logout', async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Requête invalide' });
  const { rowCount } = await db.query('delete from client_ids where client_id=$1', [req.params.id]);
  res.json({ ok: true, devices: rowCount });
});
// code de verrouillage oublié : le gérant en donne un nouveau (au téléphone), le client le change ensuite
app.post('/api/admin/clients/:id/pin', async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Requête invalide' });
  const pin = req.body?.pin ? String(req.body.pin) : String(crypto.randomInt(1000, 10000));
  if (!PIN_RE.test(pin)) return res.status(400).json({ error: 'Le code de verrouillage fait 4 chiffres' });
  const { rowCount } = await db.query('update clients set pin_hash=$2, pin_fails=0, pin_lock_until=null where id=$1', [req.params.id, pinHash(pin)]);
  if (!rowCount) return res.status(404).json({ error: 'Client introuvable' });
  await db.query('delete from client_ids where client_id=$1', [req.params.id]);
  res.json({ pin });
});

// ---------------------------------------------------------------- COMPTES CLIENTS (rechargeables)
const newPin = () => String(crypto.randomInt(100000, 1000000));   // mot de passe à 6 chiffres, facile à donner au téléphone
async function accountOr404(req, res) {
  const { rows: [a] } = await db.query('select * from accounts where id=$1 and zone_id=$2', [req.params.id, req.body?.zone || req.query.zone])
    .catch(() => ({ rows: [] }));
  if (!a) res.status(404).json({ error: 'Compte inconnu dans cette zone' });
  return a;
}
// Recharge par le gérant (espèces / Mobile Money reçu) : paiement enregistré + crédit ajouté
async function adminRecharge(zoneId, accountId, pricingId, method, phone) {
  if (!['ESPECES', 'MOMO_DIRECT'].includes(method)) throw new Error('Mode de paiement inconnu');
  const { rows: [p] } = await db.query('select * from pricings where id=$1 and zone_id=$2', [pricingId, zoneId]);
  if (!p) throw new Error('Forfait inconnu');
  const { rows: [pay] } = await db.query(
    `insert into payments(zone_id,pricing_id,pricing_label,amount,phone,account_id) values($1,$2,$3,$4,$5,$6) returning id`,
    [zoneId, p.id, 'Recharge ' + p.label, p.price, phone || '', accountId]);
  await creditPayment(pay.id, method);
  return p;
}

app.get('/api/admin/accounts', async (req, res) => {
  try {
    const zone = req.query.zone, q = String(req.query.q || '').trim().toLowerCase().slice(0, 40);
    const { rows } = await db.query(`
      select a.id, a.login, a.password, a.name, a.phone, a.profile, a.disabled, a.sync_pending, a.last_seen_at, a.created_at,
             a.expired, a.started_at, ${A_VALIDITY} as validity_s, a.validity_override_s, a.ext_s, a.ext_at, a.ext_mb,
             case when a.started_at is not null then ${A_DATA} else 0 end::float8 as data_b,
             (select p.ext_min_mb from pricings p where p.zone_id=a.zone_id and p.profile=a.profile limit 1) as ext_min_mb,
             (select p.ext_h from pricings p where p.zone_id=a.zone_id and p.profile=a.profile limit 1) as ext_h,
             case when a.started_at is not null then ${A_EXPIRES} end as expires_at,
             a.credit_s::bigint::float8 as credit_s, a.used_s::bigint::float8 as used_s,
             greatest(a.credit_s - a.used_s, 0)::float8 as remaining_s,
             (select p.label from pricings p where p.zone_id=a.zone_id and p.profile=a.profile limit 1) as plan,
             (select coalesce(sum(amount),0) from payments y where y.account_id=a.id and y.status='success')::int as spent
        from accounts a
       where a.zone_id=$1 and ($2 = '' or lower(a.login) like '%'||$2||'%' or lower(coalesce(a.name,'')) like '%'||$2||'%'
                               or coalesce(a.phone,'') like '%'||regexp_replace($2,'\\D','','g')||'%' and length(regexp_replace($2,'\\D','','g')) >= 4)
       order by (a.credit_s > a.used_s and not a.expired) desc, a.last_seen_at desc nulls last, a.created_at desc limit 1000`, [zone, q]);
    const { rows: [st] } = await db.query(
      "select sessions from router_status where zone_id=$1 and reported_at > now() - interval '10 minutes'", [zone]);
    const online = new Set((st?.sessions || []).map((s) => s.user));
    res.json(rows.map((r) => ({ ...r, online: online.has(r.login) })));
  } catch (e) { console.error('admin/accounts', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});

app.post('/api/admin/accounts', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id, dial_code from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const name = String(b.name || '').trim().slice(0, 60);
    if (name.length < 2) throw new Error('Nom du client : 2 caractères minimum');
    const phone = String(b.phone || '').replace(/\D/g, '') ? normalizePhone(b.phone, z.dial_code) : '';
    if (phone === null) throw new Error('Numéro du client invalide');
    // Identifiant : celui choisi, sinon le numéro local du client (ex. 0707840431)
    const login = String(b.login || '').trim().toLowerCase() || (phone ? phone.slice(z.dial_code.length) : '');
    if (!LOGIN_RE.test(login)) throw new Error('Identifiant : 3 à 20 caractères (minuscules, chiffres, . _ -)');
    const password = String(b.password || '').trim() || newPin();
    if (!NEW_PASS_RE.test(password)) throw new Error('Mot de passe : 6 à 20 lettres ou chiffres');
    const { rows: [clash] } = await db.query('select 1 from tickets where zone_id=$1 and code=$2', [z.id, login]);
    if (clash) throw new Error('Cet identifiant existe déjà comme code de ticket');
    const { rows: [a] } = await db.query(
      `insert into accounts(zone_id,login,password,name,phone) values($1,$2,$3,$4,$5)
       on conflict (zone_id, login) do nothing returning id`, [z.id, login, password, name, phone || null]);
    if (!a) throw new Error('Ce numéro a déjà un compte (créé tout seul avec Mon Wi-Fi) : cherche-le dans la liste et recharge-le');
    let plan = null;
    if (b.pricingId) plan = await adminRecharge(z.id, a.id, b.pricingId, b.method, phone);
    res.json({ id: a.id, login, password, plan: plan?.label || null });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.patch('/api/admin/accounts/:id', async (req, res) => {
  try {
    const a = await accountOr404(req, res); if (!a) return;
    const b = req.body, set = {};
    if (b.name !== undefined) { set.name = String(b.name).trim().slice(0, 60); if (set.name.length < 2) throw new Error('Nom : 2 caractères minimum'); }
    if (b.password !== undefined) { set.password = String(b.password).trim() || newPin(); if (!NEW_PASS_RE.test(set.password)) throw new Error('Mot de passe : 6 à 20 lettres ou chiffres'); }
    if (b.disabled !== undefined) set.disabled = Boolean(b.disabled);
    if (b.validity_h !== undefined) {   // délai propre à ce compte (vide = celui du dernier forfait acheté)
      set.validity_override_s = b.validity_h === null || b.validity_h === '' ? null : validityS(b.validity_h);
      const v = (set.validity_override_s ?? a.validity_s) + (a.ext_s || 0);
      // délai rallongé et pas encore dépassé : le compte expiré revit avec son crédit restant
      if (a.expired && a.started_at && v && new Date(a.started_at).getTime() + v * 1000 > Date.now()) set.expired = false;
    }
    const keys = Object.keys(set);
    if (!keys.length) return res.json({ ok: true });
    await db.query(`update accounts set ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')}, sync_pending=true, sync_batch=null where id=$1`,
      [a.id, ...keys.map((k) => set[k])]);
    res.json({ ok: true, password: set.password });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Prolonger le délai d'un compte à la main (heures) ; un compte expiré revit avec son crédit restant
app.post('/api/admin/accounts/:id/extend', async (req, res) => {
  try {
    const a = await accountOr404(req, res); if (!a) return;
    const h = Number(String(req.body.hours ?? '').replace(',', '.'));
    if (!Number.isFinite(h) || h < 0.25 || h > 8760) throw new Error('Prolongation : de 0,25 heure à 1 an (en heures)');
    const { rows: [r] } = await db.query(`
      update accounts a set ext_s = a.ext_s + $2, sync_pending=true, sync_batch=null,
             expired = case when a.started_at is null then a.expired else not (${A_EXPIRES} + make_interval(secs => $2) > now()) end
       where a.id=$1 returning a.expired, case when a.started_at is not null then ${A_EXPIRES} end as expires_at`, [a.id, Math.round(h * 3600)]);
    res.json({ ok: true, expired: r.expired, expires_at: r.expires_at });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/admin/accounts/:id/recharge', async (req, res) => {
  try {
    const a = await accountOr404(req, res); if (!a) return;
    const p = await adminRecharge(a.zone_id, a.id, req.body.pricingId, req.body.method, a.phone);
    const { rows: [n] } = await db.query('select greatest(credit_s-used_s,0)::float8 as remaining_s from accounts where id=$1', [a.id]);
    res.json({ plan: p.label, remaining_s: n.remaining_s });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/admin/accounts/:id/history', async (req, res) => {
  const a = await accountOr404(req, res); if (!a) return;
  const { rows } = await db.query(`select completed_at, pricing_label as label, amount, method, status from payments
     where account_id=$1 and status='success' order by completed_at desc limit 100`, [a.id]);
  res.json(rows);
});

// ---------------------------------------------------------------- REVENDEURS (gérant)
const newPass = () => String(crypto.randomInt(100000, 1000000));   // 6 chiffres
async function resellerOr404(req, res) {
  const { rows: [r] } = await db.query('select * from resellers where id=$1 and zone_id=$2', [req.params.id, req.body?.zone || req.query.zone])
    .catch(() => ({ rows: [] }));
  if (!r) res.status(404).json({ error: 'Revendeur inconnu dans cette zone' });
  return r;
}
const pct = (v) => { const n = Number(String(v).replace(',', '.')); if (!Number.isFinite(n) || n < 0 || n > 50) throw new Error('Commission : de 0 à 50 %'); return n; };

app.get('/api/admin/resellers', async (req, res) => {
  const { rows } = await db.query(`
    select r.id, r.name, r.phone, r.login, r.commission_pct::float8 as commission_pct, r.balance, r.active, r.last_seen_at, r.created_at, r.perms,
      r.parent_id, (select name from resellers x where x.id=r.parent_id) as parent_name,
      (select count(*) from resellers x where x.parent_id=r.id)::int as subs_count,
      r.is_manager, coalesce((select x.is_manager from resellers x where x.id=r.parent_id), false) as parent_manager,
      coalesce((select sum(m.amount) from reseller_moves m where m.reseller_id=r.id and m.kind='commission' and m.created_at > now()-interval '30 days'),0)::int as month_share,
      coalesce((select sum(m.amount) from reseller_moves m where m.reseller_id=r.id and m.kind='zone' and m.created_at > now()-interval '30 days'),0)::int as month_zone,
      coalesce((select sum(amount) from payments y where y.reseller_id=r.id and y.status='success' and y.completed_at::date=now()::date),0)::int as today,
      coalesce((select sum(amount) from payments y where y.reseller_id=r.id and y.status='success' and y.completed_at > now()-interval '30 days'),0)::int as month,
      coalesce((select sum(commission) from payments y where y.reseller_id=r.id and y.status='success' and y.completed_at > now()-interval '30 days'),0)::int as month_commission,
      (select count(*) from payments y where y.reseller_id=r.id and y.status='success' and y.completed_at > now()-interval '30 days')::int as month_sales
      from resellers r where r.zone_id=$1 order by r.is_manager desc, r.name`, [req.query.zone]).catch(() => ({ rows: [] }));
  // en arbre : gérant, puis chacun suivi de ses vendeurs
  const out = [], seen = new Set();
  const walk = (r, depth) => { if (seen.has(r.id)) return; seen.add(r.id); out.push({ ...r, depth, perms: rsPerms(r) }); rows.filter((x) => x.parent_id === r.id).forEach((x) => walk(x, depth + 1)); };
  rows.filter((r) => !r.parent_id || !rows.some((x) => x.id === r.parent_id)).forEach((r) => walk(r, 0));
  rows.forEach((r) => walk(r, 0));
  res.json(out);
});

app.post('/api/admin/resellers', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows: [z] } = await db.query('select id, dial_code from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const name = String(b.name || '').trim().slice(0, 60);
    if (name.length < 2) throw new Error('Nom : 2 caractères minimum');
    const phone = String(b.phone || '').replace(/\D/g, '') ? normalizePhone(b.phone, z.dial_code) : null;
    if (phone === null && String(b.phone || '').replace(/\D/g, '')) throw new Error('Numéro invalide');
    const login = String(b.login || '').trim().toLowerCase() || (phone ? 'r' + phone.slice(z.dial_code.length) : '');
    if (!LOGIN_RE.test(login)) throw new Error('Identifiant : 3 à 20 caractères (minuscules, chiffres, . _ -)');
    const password = String(b.password || '').trim() || newPass();
    if (password.length < 6) throw new Error('Mot de passe : 6 caractères minimum');
    const level = b.level || (b.grossiste ? 'grossiste' : 'revendeur');
    const com = pct(b.commission ?? 10), manager = level === 'gerant';
    const { rows: [mgr] } = await db.query('select id, name, commission_pct::float8 as pct from resellers where zone_id=$1 and is_manager', [z.id]);
    if (manager && mgr) throw new Error(`Cette zone a déjà un gérant : ${mgr.name}.`);
    const parentId = !manager && mgr && b.under !== 'owner' ? mgr.id : null;
    if (parentId && com > mgr.pct) throw new Error(`Sa commission ne peut pas dépasser celle du gérant (${mgr.pct} %).`);
    const perms = manager ? { subs: true, sell: true, recharge: true, create_accounts: true, stats: true, codes: true, suspend: true, phones: true }
      : level === 'grossiste' ? { subs: true, create_accounts: true, suspend: true } : {};
    const { rows: [r] } = await db.query(
      `insert into resellers(zone_id,name,phone,login,pass_hash,commission_pct,perms,is_manager,parent_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (login) do nothing returning id`, [z.id, name, phone, login, hashPw(password), com, JSON.stringify(perms), manager, parentId]);
    if (!r) throw new Error('Cet identifiant est déjà utilisé');
    res.json({ id: r.id, login, password });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.patch('/api/admin/resellers/:id', async (req, res) => {
  try {
    const r = await resellerOr404(req, res); if (!r) return;
    const b = req.body, set = {};
    let password;
    if (b.name !== undefined) { set.name = String(b.name).trim().slice(0, 60); if (set.name.length < 2) throw new Error('Nom trop court'); }
    const { rows: [par] } = r.parent_id ? await db.query('select id, name, is_manager, commission_pct::float8 as pct from resellers where id=$1', [r.parent_id]) : { rows: [] };
    if (b.commission !== undefined) {
      set.commission_pct = pct(b.commission);
      if (par && set.commission_pct > par.pct) throw new Error(`Sa commission ne peut pas dépasser celle de ${par.name} (${par.pct} %).`);
      const fl = await pctFloor(r.id);
      if (set.commission_pct < fl) throw new Error(`Sa commission ne peut pas être plus petite que celle de ses vendeurs (${fl} %).`);
    }
    if (b.active !== undefined) set.active = Boolean(b.active);
    if (b.perms !== undefined) {
      const np = { ...rsPerms(r), ...cleanPerms(b.perms || {}) };
      if (r.is_manager) np.subs = true;
      else if (par && !par.is_manager) np.subs = false;   // un détaillant ne peut pas avoir ses propres détaillants
      set.perms = JSON.stringify(np);
    }
    // Rattacher au gérant de la zone (ou le détacher) : seulement un vendeur de 1er niveau
    if (b.under !== undefined && !r.is_manager && (!par || par.is_manager)) {
      const { rows: [mgr] } = await db.query('select id, name, commission_pct::float8 as pct from resellers where zone_id=$1 and is_manager', [r.zone_id]);
      if (b.under === 'manager') {
        if (!mgr) throw new Error("Cette zone n'a pas de gérant.");
        if (Number(set.commission_pct ?? r.commission_pct) > mgr.pct) throw new Error(`Sa commission (${Number(r.commission_pct)} %) dépasse celle du gérant (${mgr.pct} %) : baisse-la d'abord.`);
        set.parent_id = mgr.id;
      } else set.parent_id = null;
    }
    if (b.password !== undefined) { password = String(b.password).trim() || newPass(); if (password.length < 6) throw new Error('Mot de passe : 6 caractères minimum'); set.pass_hash = hashPw(password); }
    const keys = Object.keys(set);
    if (keys.length) await db.query(`update resellers set ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} where id=$1`, [r.id, ...keys.map((k) => set[k])]);
    // suspendu ou nouveau mot de passe : ses sessions ouvertes sont fermées
    if (set.active === false || password) await db.query('delete from reseller_sessions where reseller_id=$1', [r.id]);
    res.json({ ok: true, password });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Créditer (ou corriger) le solde : le revendeur t'a donné de l'argent -> son solde augmente d'autant
app.post('/api/admin/resellers/:id/credit', async (req, res) => {
  try {
    const r = await resellerOr404(req, res); if (!r) return;
    res.json({ balance: await adminCredit(r, Math.round(Number(req.body.amount)), req.body.note, req.body.via) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Fiche complète d'un vendeur ou du gérant : identité, accès, gains et commissions par période, ventes par forfait,
// 30 derniers jours jour par jour. Gains = sa commission sur ses propres ventes + sa part sur les ventes de son équipe
// + (gérant) sa commission sur les ventes de la zone + les clients qu'il a apportés.
const PERM_TXT = { sell: 'Vendre des codes', recharge: 'Recharger des comptes clients', create_accounts: 'Créer des comptes clients', stats: 'Voir ses statistiques',
  codes: 'Voir ses codes vendus et leur état', suspend: 'Suspendre / réactiver ses codes', phones: 'Voir les numéros des clients', subs: 'Créer et gérer ses revendeurs',
  messages: 'Recevoir les messages des clients et y répondre', payments: 'Vérifier et valider les paiements Wave', purchases: 'Voir la liste des achats de la zone' };
app.get('/api/admin/resellers/:id/profile', async (req, res) => {
  try {
    const r = await resellerOr404(req, res); if (!r) return;
    const p = rsPerms(r);
    const [{ rows: [par] }, { rows: subs }, { rows: plans }, { rows: [dev] }] = await Promise.all([
      db.query('select id, name, is_manager from resellers where id=$1', [r.parent_id]),
      db.query('select id, name, active, commission_pct::float8 as pct from resellers where parent_id=$1 order by name', [r.id]),
      p.pricings ? db.query('select label from pricings where id = any($1::int[]) order by price', [p.pricings]) : Promise.resolve({ rows: [] }),
      db.query('select count(*)::int as n from reseller_sessions where reseller_id=$1 and expires_at > now()', [r.id]).catch(() => ({ rows: [{}] })),
    ]);
    // périodes : [clé, libellé, condition sur la date]
    const P = [['today', "Aujourd'hui", "d::date = now()::date"], ['yesterday', 'Hier', "d::date = now()::date - 1"], ['d7', '7 derniers jours', "d > now() - interval '7 days'"],
      ['month', 'Ce mois-ci', "d >= date_trunc('month', now())"], ['prev', 'Mois dernier', "d >= date_trunc('month', now()) - interval '1 month' and d < date_trunc('month', now())"],
      ['d30', '30 derniers jours', "d > now() - interval '30 days'"], ['all', 'Depuis le début', 'true']];
    const sel = (expr, col) => P.map(([k, , w]) => `coalesce(${expr} filter (where ${w.replace(/\bd\b/g, col)}), 0)::int as ${k}`).join(', ');
    const [{ rows: [cnt] }, { rows: [gross] }, { rows: [com] }, { rows: [team] }, { rows: [zone] }, { rows: [apport] }] = await Promise.all([
      db.query(`select ${sel('count(*)', 'completed_at')} from payments where reseller_id=$1 and status='success'`, [r.id]),
      db.query(`select ${sel('sum(amount)', 'completed_at')} from payments where reseller_id=$1 and status='success'`, [r.id]),
      db.query(`select ${sel('sum(commission)', 'completed_at')} from payments where reseller_id=$1 and status='success'`, [r.id]),
      db.query(`select ${sel('sum(amount)', 'created_at')} from reseller_moves where reseller_id=$1 and kind='commission'`, [r.id]),
      db.query(`select ${sel('sum(amount)', 'created_at')} from reseller_moves where reseller_id=$1 and kind='zone'`, [r.id]),
      db.query(`select ${sel('sum(amount)', 'created_at')} from reseller_moves where reseller_id=$1 and kind='apport'`, [r.id]),
    ]);
    const periods = P.map(([k, label]) => ({ key: k, label, sales: cnt[k], gross: gross[k], own: com[k], team: team[k], zone: zone[k], apport: apport[k],
      gains: com[k] + team[k] + zone[k] + apport[k] }));
    const [{ rows: daily }, { rows: byPlan }] = await Promise.all([
      db.query(`select to_char(g::date, 'YYYY-MM-DD') as day,
          coalesce((select sum(amount) from payments y where y.reseller_id=$1 and y.status='success' and y.completed_at::date = g::date), 0)::int as gross,
          (coalesce((select sum(commission) from payments y where y.reseller_id=$1 and y.status='success' and y.completed_at::date = g::date), 0)
           + coalesce((select sum(amount) from reseller_moves m where m.reseller_id=$1 and m.kind in ('commission','zone','apport') and m.created_at::date = g::date), 0))::int as gains
        from generate_series(now()::date - 29, now()::date, interval '1 day') g order by g`, [r.id]),
      db.query(`select pricing_label as label, count(*)::int as n, sum(amount)::int as gross, sum(commission)::int as own from payments
        where reseller_id=$1 and status='success' and completed_at > now() - interval '30 days' group by 1 order by 3 desc`, [r.id]),
    ]);
    const level = r.is_manager ? 'Gérant de la zone' : par && !par.is_manager ? 'Revendeur de ' + par.name : p.subs ? 'Grossiste' : 'Revendeur';
    res.json({
      id: r.id, name: r.name, phone: r.phone, login: r.login, active: r.active, is_manager: r.is_manager, level, parent: par ? par.name : null, parent_manager: !!par?.is_manager,
      commission_pct: Number(r.commission_pct), balance: r.balance, created_at: r.created_at, last_seen_at: r.last_seen_at, wave_number: r.wave_number || null, ref_code: r.ref_code || null,
      devices: dev?.n || 0, subs,
      access: Object.entries(PERM_TXT).map(([k, label]) => ({ key: k, label, on: r.is_manager ? true : !!p[k] })),
      limits: { pricings: p.pricings ? plans.map((x) => x.label) : null, daily_limit: p.daily_limit || 0, overdraft: p.overdraft || 0 },
      periods, daily, byPlan,
    });
  } catch (e) { console.error('reseller profile', e.message); res.status(400).json({ error: 'Fiche impossible : ' + e.message }); }
});
app.get('/api/admin/resellers/:id/moves', async (req, res) => {
  const r = await resellerOr404(req, res); if (!r) return;
  const { rows } = await db.query(`select * from (
      select m.created_at, m.kind, m.amount, m.balance_after, m.note, t.code, null::int as paid
        from reseller_moves m left join payments y on y.id=m.payment_id left join tickets t on t.id=y.ticket_id where m.reseller_id=$1
      union all   -- ventes payées par Wave par le vendeur : hors solde, mais visibles
      select coalesce(y.completed_at, y.created_at), 'wave', 0, null, y.pricing_label || ' · ' || y.amount || ' F', t.code, y.due
        from payments y left join tickets t on t.id=y.ticket_id where y.reseller_id=$1 and y.due is not null and y.status in ('success','paid_no_stock')
    ) x order by created_at desc limit 250`, [r.id]);
  res.json(rows);
});

// Re-tenter l'attribution d'un ticket à un client payé sans stock (quand le stock est revenu)
app.post('/api/admin/resolve/:id', async (req, res) => {
  try {
    const { rows: [r] } = await db.query('select assign_ticket($1, null) as code', [req.params.id]);
    if (!r.code) return res.status(409).json({ error: 'Toujours aucun ticket libre pour ce forfait' });
    res.json({ code: r.code });
  } catch { res.status(400).json({ error: 'Paiement invalide' }); }
});

// Vérifier chez CinetPay un paiement resté "pending"
app.post('/api/admin/recheck/:id', async (req, res) => {
  try { await finalize(req.params.id); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ error: e.message }); }
});

// Modifier un forfait : prix ou activation (le nom du profil MikroTik ne change pas)
// Forfaits : prix, vente, catégorie d'appareil, débit, nombre d'appareils.
// Le débit et les appareils sont appliqués par le routeur à sa prochaine synchro (2 min).
function pricingFields(b, creating) {
  const out = {};
  const int = (v, min, max, msg) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw new Error(msg); return n; };
  if (b.label !== undefined || creating) {
    const l = String(b.label || '').trim();
    if (l.length < 2 || l.length > 30 || /[$<>"]/.test(l)) throw new Error('Nom du forfait : 2 à 30 caractères');
    out.label = l;
  }
  if (b.price !== undefined || creating) out.price = int(b.price, 100, 1000000, 'Prix entier, minimum 100 F');
  if (b.active !== undefined) out.active = !!b.active;
  if (b.category !== undefined || creating) {
    if (!CATEGORIES.includes(b.category)) throw new Error('Catégorie inconnue');
    out.category = b.category;
  }
  if (b.rate_down_k !== undefined || creating) out.rate_down_k = int(b.rate_down_k, 64, 1000000, 'Débit descendant : 64 kbit/s minimum');
  if (b.rate_up_k !== undefined || creating) out.rate_up_k = int(b.rate_up_k, 64, 1000000, 'Débit montant : 64 kbit/s minimum');
  if (b.burst_down_k !== undefined) out.burst_down_k = b.burst_down_k === null || b.burst_down_k === '' || Number(b.burst_down_k) === 0 ? null
    : int(b.burst_down_k, 128, 1000000, 'Pointe de débit : 0,128 à 1 000 Mbit/s');
  if (out.burst_down_k && out.rate_down_k && out.burst_down_k <= out.rate_down_k) throw new Error('La pointe de débit doit être plus haute que le débit normal (ou vide)');
  if (b.shared_users !== undefined || creating) out.shared_users = int(b.shared_users, 1, 20, 'Appareils : 1 à 20');
  if (b.sort !== undefined) out.sort = int(b.sort, 0, 999, 'Ordre invalide');
  if (b.validity_h !== undefined && b.validity_h !== null && b.validity_h !== '') out.validity_s = validityS(b.validity_h);
  // Prolongation si peu de données (comptes clients) : vide = pas de prolongation
  if (b.ext_min_mb !== undefined) out.ext_min_mb = b.ext_min_mb === null || b.ext_min_mb === '' || Number(b.ext_min_mb) === 0 ? null : int(b.ext_min_mb, 1, 1000000, 'Prolongation : seuil de 1 Mo à 1 000 Go');
  if (b.ext_h !== undefined) out.ext_h = b.ext_h === null || b.ext_h === '' || Number(b.ext_h) === 0 ? null : int(b.ext_h, 1, 8760, 'Prolongation : de 1 heure à 1 an (en heures)');
  if ((out.ext_min_mb && b.ext_h !== undefined && !out.ext_h) || (out.ext_h && b.ext_min_mb !== undefined && !out.ext_min_mb))
    throw new Error('Prolongation : indique le seuil de données ET la durée de prolongation (ou aucun des deux)');
  // Volume (Mo) : fixé à la création, comme la durée (les codes déjà sur le routeur le portent)
  if (creating && b.data_mb !== undefined && b.data_mb !== null && b.data_mb !== '') out.data_mb = int(b.data_mb, 50, 1000000, 'Volume : 50 Mo à 1 000 Go');
  return out;
}
// Délai d'utilisation saisi en heures (0,25 h minimum, 2 ans maximum)
function validityS(h) {
  const s = Math.round(Number(h) * 3600);
  if (!Number.isFinite(s) || s < 900 || s > 2 * 365 * 86400) throw new Error('Délai d\'utilisation : de 0,25 h à 2 ans (en heures)');
  return s;
}

// Modifier un forfait (tous les champs, y compris durée et volume).
// Durée / volume changés : les codes JAMAIS utilisés (stock en ligne, papier, vendus pas encore connectés) prennent les
// nouvelles valeurs sur le routeur à la prochaine synchro ; un code déjà utilisé garde ce que le client a acheté.
app.patch('/api/admin/pricing/:id', async (req, res) => {
  const b = req.body || {};
  const c = await db.connect();
  try {
    const f = pricingFields(b, false);
    if (b.validity_h === '' || b.validity_h === null) delete f.validity_s;
    await c.query('begin');
    const { rows: [p] } = await c.query(`select * from pricings where id=$1 and not archived ${b.zone ? 'and zone_id=$2' : ''} for update`,
      b.zone ? [req.params.id, b.zone] : [req.params.id]);
    if (!p) throw Object.assign(new Error('Forfait inconnu'), { code404: true });
    if (b.duration !== undefined && b.duration !== null && b.duration !== '') {
      const n = Number(b.duration);
      if (!Number.isInteger(n) || n < 1 || n > 365 || !['h', 'd'].includes(b.unit)) throw new Error('Durée : 1 à 365 heures ou jours');
      if (`${n}${b.unit}` !== p.uptime) {
        if (p.promo) throw new Error('Forfait d\'une promo : change la durée dans « Promos gratuites »');
        f.uptime = `${n}${b.unit}`;
        // délai d'utilisation resté sur « durée du forfait » (ou plus court que la nouvelle durée) : il suit la durée
        if (f.validity_s === undefined && (!p.validity_s || p.validity_s === durSec(p.uptime) || p.validity_s < durSec(f.uptime))) f.validity_s = durSec(f.uptime);
      }
    }
    if (b.data_mb !== undefined) {
      const mb = b.data_mb === null || b.data_mb === '' || Number(b.data_mb) === 0 ? null : Number(b.data_mb);
      if (mb !== null && (!Number.isInteger(mb) || mb < 50 || mb > 1000000)) throw new Error('Volume : 50 Mo à 1 000 Go');
      if ((mb || null) !== (p.data_mb || null)) f.data_mb = mb;
    }
    if (f.validity_s !== undefined && f.validity_s < durSec(f.uptime || p.uptime))
      throw new Error('Le délai d\'utilisation ne peut pas être plus court que la durée du forfait');
    { const bd = f.burst_down_k !== undefined ? f.burst_down_k : p.burst_down_k, rd = f.rate_down_k || p.rate_down_k;
      if (bd && rd && bd <= rd) throw new Error('La pointe de débit doit être plus haute que le débit normal (ou vide)'); }
    const keys = Object.keys(f);
    let updated = 0, inUse = 0;
    if (keys.length) {
      await c.query(`update pricings set ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} where id=$1`, [p.id, ...keys.map((k) => f[k])]);
      if ('uptime' in f || 'data_mb' in f) {
        const r = await c.query(`update tickets set edit_pending=true, flag_pending=true, flag_batch=null
           where pricing_id=$1 and not retire and not expired and first_used_at is null and removed_at is null
             and status in ('free','sold','pushing')`, [p.id]);
        updated = r.rowCount;
      }
      // durée ALLONGÉE (ex. forfait « 5 jours » réglé par erreur sur 1 jour) : les codes déjà en cours en profitent aussi.
      // Une durée raccourcie ne touche jamais un code déjà commencé (le client a payé pour l'ancienne durée).
      if ('uptime' in f && durSec(f.uptime) > durSec(p.uptime)) {
        const r = await c.query(`update tickets set edit_pending=true, flag_pending=true, flag_batch=null
           where pricing_id=$1 and not retire and not expired and removed_at is null and first_used_at is not null
             and limit_s is null and merged_into is null`, [p.id]);
        inUse = r.rowCount;
      }
    }
    await c.query('commit');
    if ('price' in f) await fillPayLinks(p.zone_id);   // prix changé : le montant des liens de paiement suit
    if (keys.some((k) => ['uptime', 'data_mb', 'rate_down_k', 'rate_up_k', 'burst_down_k', 'shared_users'].includes(k))) wake(p.zone_id);
    res.json({ ok: true, changed: keys, tickets: updated, in_use: inUse });
  } catch (e) {
    await c.query('rollback').catch(() => {});
    res.status(e.code404 ? 404 : 400).json({ error: e.message });
  } finally { c.release(); }
});

// Supprimer un forfait : il quitte la vente et les listes ; ses codes en stock (en ligne, jamais vendus) sont retirés du routeur.
// Les codes déjà vendus et les tickets papier restent valables jusqu'à leur fin ; les ventes passées restent dans l'historique.
app.delete('/api/admin/pricing/:id', async (req, res) => {
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [p] } = await c.query('update pricings set archived=true, active=false where id=$1 and zone_id=$2 and not promo returning id', [req.params.id, req.query.zone]);
    if (!p) { await c.query('rollback'); return res.status(404).json({ error: 'Forfait inconnu' }); }
    const { rowCount } = await c.query(`update tickets set retire=true, disabled=true where pricing_id=$1 and channel='online'
       and status in ('pending_router','pushing','free') and first_used_at is null and not retire`, [p.id]);
    await c.query('commit');
    res.json({ ok: true, removed: rowCount });
  } catch (e) { await c.query('rollback').catch(() => {}); res.status(400).json({ error: e.message }); }
  finally { c.release(); }
});

// Ordre d'affichage (portail, Mon Wi-Fi, page d'achat) : monte ou descend un forfait d'un cran.
// Les forfaits de la zone sont renumérotés 1, 2, 3… dans l'ordre affiché, puis le forfait échange sa place avec son voisin.
app.post('/api/admin/pricing/:id/move', async (req, res) => {
  const b = req.body || {}, zone = b.zone || req.query.zone, dir = Number(b.dir);
  if (![-1, 1].includes(dir)) return res.status(400).json({ error: 'Sens invalide' });
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows } = await c.query(`select id from pricings where zone_id=$1 and not promo and not archived order by sort, price, id for update`, [zone]);
    const i = rows.findIndex((r) => String(r.id) === String(req.params.id));
    if (i < 0) { await c.query('rollback'); return res.status(404).json({ error: 'Forfait inconnu' }); }
    const j = i + dir;
    if (j >= 0 && j < rows.length) [rows[i], rows[j]] = [rows[j], rows[i]];
    await c.query(`update pricings p set sort=x.n from unnest($1::int[]) with ordinality as x(id, n) where p.id=x.id`, [rows.map((r) => r.id)]);
    await c.query('commit');
    res.json({ ok: true, order: rows.map((r) => r.id) });
  } catch (e) { await c.query('rollback').catch(() => {}); res.status(400).json({ error: e.message }); }
  finally { c.release(); }
});

// Nouveau forfait. La durée ne se modifie plus ensuite (les tickets déjà sur le routeur la portent) :
// pour une autre durée, crée un autre forfait et retire l'ancien de la vente.
app.post('/api/admin/pricing', async (req, res) => {
  try {
    const b = req.body || {};
    const f = pricingFields(b, true);
    const n = Number(b.duration), unit = b.unit;
    if (!Number.isInteger(n) || n < 1 || n > 365 || !['h', 'd'].includes(unit)) throw new Error('Durée : 1 à 365 heures ou jours');
    const { rows: [z] } = await db.query('select id from zones where id=$1', [b.zoneId]).catch(() => ({ rows: [] }));
    if (!z) throw new Error('Zone inconnue');
    const { rows: [{ m }] } = await db.query('select coalesce(max(sort),0)+1 as m from pricings where zone_id=$1', [z.id]);
    const { rows: [p] } = await db.query(
      `insert into pricings(zone_id,profile,label,price,uptime,sort,category,rate_up_k,rate_down_k,shared_users,validity_s,data_mb,ext_min_mb,ext_h,burst_down_k)
       values($1,'tmp',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
      [z.id, f.label, f.price, `${n}${unit}`, m, f.category, f.rate_up_k, f.rate_down_k, f.shared_users,
       f.validity_s || durSec(`${n}${unit}`), f.data_mb || null, f.ext_min_mb || null, f.ext_h || null, f.burst_down_k || null]);   // par défaut : délai = durée du forfait
    await db.query("update pricings set profile='F' || id where id=$1", [p.id]);   // profil MikroTik : F12, F13...
    await fillPayLinks(z.id);   // liens de paiement du nouveau forfait (Wave, Orange) faits tout seuls
    res.json({ id: p.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------------------------------------------------------------- TICKETS PAPIER
// Les tickets papier sont créés par le serveur, envoyés au routeur par la même synchro,
// mais ne sont JAMAIS vendus en ligne (channel='paper'). Tu les imprimes et tu les
// confies aux revendeurs (boutiques, kiosques) qui les vendent en espèces.
app.post('/api/admin/paper', async (req, res) => {
  const { zoneId, pricingId } = req.body || {};
  const qty = parseInt(req.body?.qty, 10);
  if (!(qty >= 1 && qty <= 400)) return res.status(400).json({ error: 'Quantité entre 1 et 400' });
  try {
    const { rows: [p] } = await db.query('select * from pricings where id=$1 and zone_id=$2', [pricingId, zoneId]);
    if (!p) return res.status(404).json({ error: 'Forfait inconnu' });
    // lot confié à un vendeur de la zone (vide = gardé par le gérant)
    const holder = await paperHolder(zoneId, req.body.resellerId);
    if (holder === false) return res.status(400).json({ error: 'Vendeur inconnu dans cette zone' });
    // Délai d'utilisation propre à ce lot (vide = celui du forfait)
    const v = req.body.validity_h === undefined || req.body.validity_h === null || req.body.validity_h === '' ? null : validityS(req.body.validity_h);
    const d = new Date();
    const lot = `${p.profile}-${d.toISOString().slice(2, 10).replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    let made = 0;
    for (let tries = 0; made < qty && tries < qty * 3; tries++) {
      const r = await db.query(
        `insert into tickets(zone_id,pricing_id,code,channel,lot,validity_s,holder_rs) values($1,$2,$3,'paper',$4,$5,$6) on conflict do nothing`,
        [zoneId, p.id, newCode(), lot, v, holder]);
      made += r.rowCount;
    }
    res.json({ lot, qty: made });
  } catch (e) {
    if (e.message.startsWith('Délai')) return res.status(400).json({ error: e.message });
    console.error('paper', e.message); res.status(400).json({ error: 'Requête invalide' });
  }
});

// vendeur à qui confier un lot : null = le gérant, false = inconnu dans cette zone
async function paperHolder(zoneId, rsId) {
  if (rsId === undefined || rsId === null || rsId === '') return null;
  const { rows: [r] } = await db.query('select id from resellers where id=$1 and zone_id=$2', [parseInt(rsId, 10) || 0, zoneId]);
  return r ? r.id : false;
}
// Lots papier : qui les a en main, combien sont déjà vendus (utilisés) et pour combien
const PAPER_LOTS = `
    select t.lot, p.label, p.price, min(t.created_at) as created_at, count(*)::int as qty,
           count(*) filter (where t.status in ('free','sold'))::int as on_router,
           count(*) filter (where t.first_used_at is not null)::int as used,
           count(*) filter (where t.disabled)::int as disabled,
           -- vendeur qui a les tickets encore en main (ceux déjà vendus restent comptés à celui qui les a vendus)
           case when count(*) filter (where t.first_used_at is null) > 0 then min(t.holder_rs) filter (where t.first_used_at is null) else min(t.holder_rs) end as holder_id,
           count(*) filter (where t.first_used_at is not null and t.holder_rs is not null)::int as used_rs
      from tickets t join pricings p on p.id=t.pricing_id
     where t.zone_id=$1 and t.channel='paper'`;
app.get('/api/admin/paper', async (req, res) => {
  const { rows } = await db.query(`${PAPER_LOTS}
     group by t.lot, p.label, p.price order by min(t.created_at) desc limit 100`, [req.query.zone])
    .catch(() => ({ rows: [] }));
  res.json(rows);
});
// Confier (ou reprendre) un lot : seuls les tickets pas encore utilisés changent de main ; les ventes déjà faites restent au vendeur d'origine
app.put('/api/admin/paper/:lot/holder', async (req, res) => {
  try {
    const zone = String(req.body?.zone || '');
    if (!UUID.test(zone)) return res.status(400).json({ error: 'Zone inconnue' });
    const holder = await paperHolder(zone, req.body?.resellerId);
    if (holder === false) return res.status(400).json({ error: 'Vendeur inconnu dans cette zone' });
    const { rowCount } = await db.query(`update tickets set holder_rs=$3 where zone_id=$1 and lot=$2 and channel='paper' and first_used_at is null`,
      [zone, req.params.lot, holder]);
    res.json({ moved: rowCount });
  } catch (e) { console.error('paper/holder', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});

app.get('/api/admin/paper/:lot', async (req, res) => {
  const { rows } = await db.query(`
    select t.code, t.status, p.label, p.price, z.name as zone, z.support_phone, z.ssid
      from tickets t join pricings p on p.id=t.pricing_id join zones z on z.id=t.zone_id
     where t.lot=$1 and t.channel='paper' order by t.id`, [req.params.lot]);
  if (!rows.length) return res.status(404).json({ error: 'Lot inconnu' });
  res.json({ lot: req.params.lot, zone: rows[0].zone, support: rows[0].support_phone, ssid: rows[0].ssid || rows[0].zone,
    label: rows[0].label, price: rows[0].price,
    on_router: rows.filter((r) => r.status === 'free' || r.status === 'sold').length,
    codes: rows.map((r) => r.code) });
});

// ---------------------------------------------------------------- CODES DE CONNEXION
// Liste de tous les codes d'une zone, avec recherche et filtre ; suspendre / réactiver.
const CODE_FILTERS = {
  all: 'true',
  available: "t.status='free' and t.channel='online' and not t.disabled",
  sold: "t.status='sold'",
  paper: "t.channel='paper'",
  waiting: "t.status in ('pending_router','pushing')",
  disabled: 't.disabled',
  used: 't.first_used_at is not null',
  expired: 't.expired',
};
app.post('/api/admin/tickets/share', async (req, res) => {
  const b = req.body || {};
  if (!UUID.test(String(b.zone || ''))) return res.status(400).json({ error: 'Zone manquante' });
  try {
    let id = Number(b.id);
    if (!id && b.code) id = (await db.query('select id from tickets where zone_id=$1 and code=$2 order by id desc limit 1', [b.zone, String(b.code).trim().toUpperCase()])).rows[0]?.id;
    res.json(await shareTicket(id, b.zone, b.phone, 'gérant', b.via || 'app'));
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.get('/api/admin/tickets', async (req, res) => {
  try {
    const where = CODE_FILTERS[req.query.filter] || 'true';
    const search = String(req.query.q || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);
    const phone = String(req.query.q || '').replace(/\D/g, '');
    const params = [req.query.zone];
    let extra = '';
    if (search || phone.length >= 4 || String(req.query.q || '').trim().length >= 2) {
      params.push(search ? search + '%' : '', phone.length >= 4 ? '%' + phone + '%' : '');   // code / lot, ou morceau du numéro
      const raw = String(req.query.q || '').trim().slice(0, 40).replace(/[%_\\]/g, '');   // ou morceau de la note
      params.push(raw.length >= 2 ? '%' + raw + '%' : '');
      extra = ` and ((length($2) > 0 and (t.code like $2 or t.lot ilike $2)) or (length($3) > 0 and pay.phone like $3) or (length($4) > 0 and t.note ilike $4))`;
    }
    const pid = parseInt(req.query.pricing, 10);
    if (pid) { params.push(pid); extra += ` and t.pricing_id=$${params.length}`; }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 1000);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const [{ rows }, { rows: [count] }, { rows: [st] }] = await Promise.all([
      db.query(`
        select t.id, t.code, t.status, t.channel, t.lot, t.promo_id, t.disabled, t.flag_pending, t.created_at, t.sold_at,
               t.first_used_at, t.last_used_at, t.expired, t.removed_at, t.validity_s as own_validity_s, t.note, t.pricing_id, t.edit_pending,
               coalesce(t.validity_s, p.validity_s) as validity_s, ${T_EXPIRES} as expires_at,
               p.label, p.price, p.uptime, pay.phone, t.limit_s, t.merged_at, m.code as merged_code, t.shared_phone, t.shared_at, t.shared_by, t.share_log,
               (select json_agg(json_build_object('code', c.code, 'label', cp.label, 'at', c.merged_at) order by c.merged_at)
                  from tickets c join pricings cp on cp.id=c.pricing_id where c.merged_into=t.id) as stacked
          from tickets t join pricings p on p.id=t.pricing_id left join payments pay on pay.id=t.payment_id left join tickets m on m.id=t.merged_into
         where t.zone_id=$1 and not t.retire and ${where}${extra}
         order by coalesce(t.sold_at, t.created_at) desc, t.id desc
         limit ${limit} offset ${offset}`, params),
      db.query(`
        select count(*)::int as total,
          count(*) filter (where ${CODE_FILTERS.available})::int as available,
          count(*) filter (where ${CODE_FILTERS.sold})::int as sold,
          count(*) filter (where ${CODE_FILTERS.paper})::int as paper,
          count(*) filter (where ${CODE_FILTERS.waiting})::int as waiting,
          count(*) filter (where t.disabled)::int as disabled,
          count(*) filter (where t.first_used_at is not null)::int as used,
          count(*) filter (where t.expired)::int as expired,
          count(*) filter (where ${where}${extra})::int as matching
          from tickets t left join payments pay on pay.id=t.payment_id where t.zone_id=$1 and not t.retire`, params),
      db.query('select sessions from router_status where zone_id=$1 and reported_at > now() - interval \'10 minutes\'', [req.query.zone]),
    ]);
    const online = new Set((st?.sessions || []).map((s) => s.user));
    res.json({ count, rows: rows.map((r) => ({ ...r, online: online.has(r.code) })) });
  } catch (e) { console.error('admin/tickets', e.message); res.status(400).json({ error: 'Requête invalide' }); }
});

// Modifier UN code : texte du code, forfait, délai d'utilisation, note du gérant.
// Le routeur applique à la prochaine synchro (quelques secondes) : ancien code renommé (le client connecté avec
// l'ancien code est coupé et doit taper le nouveau), nouveau forfait (débit, durée, volume) réappliqué.
app.patch('/api/admin/tickets/:id', async (req, res) => {
  const b = req.body || {}, id = parseInt(req.params.id, 10);
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [t] } = await c.query(`select t.*, p.promo from tickets t join pricings p on p.id=t.pricing_id
       where t.id=$1 and t.zone_id=$2 and not t.retire for update of t`, [id, b.zone]);
    if (!t) throw new Error('Code introuvable (supprimé ?)');
    const set = {};
    let routerEdit = false;
    if (b.code !== undefined && b.code !== null && String(b.code).trim() !== t.code) {
      if (t.promo_id) throw new Error('Code d\'une promo : change-le dans « Promos gratuites »');
      let code = String(b.code).trim().toUpperCase();
      if (code === 'AUTO') {
        for (let i = 0; i < 20 && (code === 'AUTO' || (await c.query('select 1 from tickets where zone_id=$1 and code=$2', [b.zone, code])).rowCount); i++) code = newCode();
      }
      if (!/^[A-Z0-9]{8,12}$/.test(code)) throw new Error('Code : 8 à 12 lettres ou chiffres, sans espace');
      const { rows: dup } = await c.query('select 1 from tickets where zone_id=$1 and code=$2 union all select 1 from accounts where zone_id=$1 and upper(login)=$2', [b.zone, code]);
      if (dup.length) throw new Error('Ce code existe déjà dans la zone : choisis-en un autre');
      set.code = code;
      if (t.status !== 'pending_router') { set.old_code = t.old_code || t.code; routerEdit = true; }
    }
    if (b.pricing_id !== undefined && b.pricing_id !== null && Number(b.pricing_id) !== t.pricing_id) {
      if (t.promo_id) throw new Error('Forfait d\'une promo : change-le dans « Promos gratuites »');
      const { rows: [p] } = await c.query('select id from pricings where id=$1 and zone_id=$2 and not coalesce(promo,false)', [Number(b.pricing_id), b.zone]);
      if (!p) throw new Error('Forfait inconnu dans cette zone');
      set.pricing_id = p.id;
      if (t.status !== 'pending_router') routerEdit = true;
    }
    if (b.note !== undefined) set.note = String(b.note || '').trim().slice(0, 120) || null;
    const keys = Object.keys(set);
    if (keys.length) await c.query(`update tickets set ${keys.map((k, i) => k + '=$' + (i + 2)).join(',')}${routerEdit ? ', edit_pending=true, flag_pending=true, flag_batch=null' : ''} where id=$1`,
      [id, ...keys.map((k) => set[k])]);
    // délai d'utilisation (vide = celui du forfait) : même règle que « Changer le délai »
    if (b.validity_h !== undefined) {
      const v = b.validity_h === null || b.validity_h === '' ? null : validityS(b.validity_h);
      const revive = `(t.expired and t.removed_at is null and t.first_used_at + make_interval(secs => coalesce($2::int, p.validity_s)) > now())`;
      await c.query(`update tickets t set validity_s=$2,
             expired = case when ${revive} then false else t.expired end,
             flag_pending = t.flag_pending or ${revive},
             flag_batch = case when ${revive} then null else t.flag_batch end
        from pricings p where p.id=t.pricing_id and t.id=$1`, [id, v]);
    }
    await c.query('commit');
    if (routerEdit) wake(b.zone);
    res.json({ ok: true, code: set.code || t.code, router: routerEdit });
  } catch (e) {
    await c.query('rollback').catch(() => {});
    res.status(400).json({ error: /duplicate|unique/i.test(e.message) ? 'Ce code existe déjà' : e.message });
  } finally { c.release(); }
});

// Changer le délai d'utilisation d'un ou plusieurs codes (validity_h vide = celui du forfait).
// Un code expiré dont le nouveau délai n'est pas encore dépassé est réactivé sur le routeur.
// Détacher un code ajouté à un autre (cumul) : il redevient un code à part, l'autre perd le temps et les données qu'il apportait
app.post('/api/admin/tickets/:id/unmerge', async (req, res) => {
  const id = parseInt(req.params.id, 10), zone = String(req.body?.zone || '');
  const c = await db.connect();
  try {
    await c.query('begin');
    const { rows: [t] } = await c.query(`select t.id, t.code, t.merged_into, coalesce(t.validity_s, p.validity_s) as validity_s, p.uptime, p.data_mb
        from tickets t join pricings p on p.id=t.pricing_id where t.id=$1 and t.zone_id=$2 and t.merged_into is not null for update of t`, [id, zone]);
    if (!t) throw new Error('Ce code n\'est ajouté à aucun autre');
    const { rows: [m] } = await c.query(`select t.id, t.code, t.limit_s, t.limit_mb, t.validity_s, p.uptime, p.data_mb, p.validity_s as p_validity
        from tickets t join pricings p on p.id=t.pricing_id where t.id=$1 for update of t`, [t.merged_into]);
    const base = durSec(m.uptime), addS = durSec(t.uptime);
    let limitS = m.limit_s > 0 ? m.limit_s - addS : null; if (limitS != null && limitS <= base) limitS = null;
    let limitMb = m.limit_mb != null && t.data_mb > 0 ? m.limit_mb - t.data_mb : m.limit_mb; if (limitMb != null && m.data_mb && limitMb <= m.data_mb) limitMb = null;
    let val = m.validity_s && t.validity_s ? m.validity_s - t.validity_s : m.validity_s; if (val != null && m.p_validity && val <= m.p_validity) val = null;
    await c.query('update tickets set limit_s=$2, limit_mb=$3, validity_s=$4, edit_pending=true, flag_pending=true, flag_batch=null where id=$1', [m.id, limitS, limitMb, val]);
    await c.query(`update tickets set merged_into=null, merged_at=null, disabled=false, flag_pending=true, flag_batch=null,
        note=case when note like 'Ajouté au code %' then 'Détaché du code ' || $2::text else note end where id=$1`, [t.id, m.code]);
    await c.query('commit');
    wake(zone);
    res.json({ ok: true, code: t.code, from: m.code });
  } catch (e) { await c.query('rollback').catch(() => {}); res.status(400).json({ error: e.message }); }
  finally { c.release(); }
});
app.post('/api/admin/tickets/validity', async (req, res) => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger).slice(0, 1000);
    if (!ids.length) throw new Error('Aucun code choisi');
    const v = req.body.validity_h === null || req.body.validity_h === '' || req.body.validity_h === undefined ? null : validityS(req.body.validity_h);
    const revive = `(t.expired and t.removed_at is null and t.first_used_at + make_interval(secs => coalesce($2::int, p.validity_s)) > now())`;
    const { rowCount } = await db.query(`
      update tickets t set validity_s=$2,
             expired = case when ${revive} then false else t.expired end,
             flag_pending = t.flag_pending or ${revive},
             flag_batch = case when ${revive} then null else t.flag_batch end
        from pricings p where p.id=t.pricing_id and t.id = any($1) and t.zone_id=$3`, [ids, v, req.body.zone]);
    res.json({ changed: rowCount });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Suspendre / réactiver un ou plusieurs codes (appliqué par le routeur à la prochaine synchro)
app.post('/api/admin/tickets/disable', async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger).slice(0, 1000);
  if (!ids.length) return res.status(400).json({ error: 'Aucun code choisi' });
  const disabled = !!req.body.disabled;
  const { rowCount } = await db.query(
    `update tickets set disabled=$2, flag_pending=true, flag_batch=null
      where id = any($1) and zone_id=$3 and disabled <> $2
        and ($2 or (merged_into is null and redeemed_acct is null))`, [ids, disabled, req.body.zone])   // un code ajouté à un autre (ou à un compte) ne sert plus jamais seul : son temps compterait deux fois
    .catch(() => ({ rowCount: 0 }));
  // Réactiver un code EXPIRÉ : il est remis à neuf (temps, données et délai repartent de zéro à la prochaine connexion).
  // S'il avait déjà été retiré du routeur (ménage après 24 h), il y est recréé.
  let renewed = 0;
  if (!disabled) {
    const r = await db.query(
      `update tickets set expired=false, first_used_at=null, last_used_at=null, disabled=false,
              reset_pending=true, flag_pending=true, flag_batch=null, removed_at=null, purge_batch=null
        where id = any($1) and zone_id=$2 and expired and merged_into is null and redeemed_acct is null`, [ids, req.body.zone]).catch(() => ({ rowCount: 0 }));
    renewed = r.rowCount;
  }
  res.json({ changed: rowCount + renewed, renewed });
});

// Supprimer des codes : ils quittent la liste et la vente, le routeur les efface (connexion en cours coupée).
// Les ventes déjà encaissées restent dans l'historique des ventes.
app.post('/api/admin/tickets/delete', async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger).slice(0, 1000);
  if (!ids.length) return res.status(400).json({ error: 'Aucun code choisi' });
  try {
    // jamais arrivés sur le routeur : rien à y effacer
    const a = await db.query(`update tickets set retire=true, disabled=true, flag_pending=false, removed_at=now()
       where id = any($1) and zone_id=$2 and not retire and status='pending_router'`, [ids, req.body.zone]);
    // sur le routeur : effacés à la prochaine synchro
    // (sauf le code partagé d'une promo pas encore finie : il est affiché sur le portail et dans Mon Wi-Fi)
    const b = await db.query(`update tickets set retire=true, disabled=true, flag_pending=false, flag_batch=null, purge_batch=null
       where id = any($1) and zone_id=$2 and not retire
         and not exists (select 1 from promos o where o.zone_id=tickets.zone_id and o.shared and o.code=tickets.code and o.active and (o.ends_at is null or o.ends_at > now()))`, [ids, req.body.zone]);
    if (b.rowCount) wake(req.body.zone);
    res.json({ deleted: a.rowCount + b.rowCount });
  } catch (e) { console.error('tickets/delete', e.message); res.status(400).json({ error: 'Suppression impossible' }); }
});

// Export comptable CSV (s'ouvre dans Excel)
COMPTA.register(app, { db, FEE, TIMEZONES, UUID, adminCredit });

app.get('/api/admin/export.csv', async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const { rows } = await db.query(`
    select to_char(completed_at,'YYYY-MM-DD HH24:MI') as date, pricing_label, amount, method, phone,
           (case when method in (${OFFLINE_SQL}) then 0 else round(amount * ${FEE}) end + commission + parent_commission + mgr_commission)::int as commission,
           (amount - commission - parent_commission - mgr_commission - case when method in (${OFFLINE_SQL}) then 0 else round(amount * ${FEE}) end)::int as net
      from payments where zone_id=$1 and status='success' and completed_at > now() - ($2::int * interval '1 day')
     order by completed_at`, [req.query.zone, days]).catch(() => ({ rows: [] }));
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ['date;forfait;montant;operateur;telephone;commission;net',
    ...rows.map((r) => [r.date, r.pricing_label, r.amount, r.method, r.phone, r.commission, r.net].map(esc).join(';'))];
  res.type('text/csv; charset=utf-8')
     .set('Content-Disposition', `attachment; filename="ventes-${days}j.csv"`)
     .send('﻿' + lines.join('\r\n'));
});

// comptes rechargeables manquants : au démarrage, puis toutes les 10 minutes (client dont la zone vient d'être connue…)
const acctSweep = () => ensureAccts().then((n) => n && console.log('comptes rechargeables créés :', n)).catch((e) => console.error('comptes clients', e.message));
migrated.then(() => { setTimeout(acctSweep, 3000); setInterval(acctSweep, 10 * 60_000).unref(); });
migrated.then(() => app.listen(PORT, () => {
  console.log(`Wi-Fi Zone en ligne sur le port ${PORT}`);
  console.log(`Alertes : WhatsApp ${process.env.ALERT_WHATSAPP && process.env.CALLMEBOT_APIKEY ? 'activé' : 'non configuré'}, Telegram réglé zone par zone dans le tableau de bord`);
  startMonitor();
  // forfaits créés avant cette règle : leurs liens de paiement manquants sont faits au démarrage
  db.query('select id from zones').then(({ rows }) => Promise.all(rows.map((z) => fillPayLinks(z.id)))).then((n) => { const t = n.reduce((a, b) => a + b, 0); if (t) console.log(`Liens de paiement ajoutés à ${t} forfait(s)`); }).catch(() => {});
}));
