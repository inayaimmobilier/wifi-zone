// Comptabilité d'une zone : d'où vient l'argent, qui l'a encaissé, à qui il revient, où il est maintenant.
// Trois sources : les ventes (payments), le compte de chaque vendeur (reseller_moves) et les opérations saisies à la
// main (acc_moves : dépenses, apports, retraits…). Un seul principe : rien n'est compté deux fois.
//  - Vente en ligne, comptoir, ticket papier du propriétaire : l'argent arrive chez l'administrateur.
//  - Vente d'un vendeur (ou du gérant) : c'est LUI qui encaisse le prix ; il a payé (prix − commission) à l'administrateur,
//    par son solde (rechargé avant) ou directement par Wave (« due »).
//  - Commission d'une vente en ligne ou d'une vente de l'équipe : créditée sur le solde de celui qui la gagne.
const OFF = "('PAPIER','ESPECES','MOMO_DIRECT','REVENDEUR')";
const VIAS = ['ESPECES', 'WAVE', 'DU', 'GRATUIT'];   // recharge payée en espèces, par mobile money, pas encore payée, offerte (ou simple correction)
const CATS = ['Internet', 'Électricité', 'Matériel', 'Transport', 'Salaire', 'Loyer', 'Entretien', 'Publicité', 'Autre'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const MIGRATIONS = [
  'alter table reseller_moves add column if not exists paid_via text',
  'alter table reseller_moves add column if not exists paid_at timestamptz',
  "alter table zones add column if not exists acc_fees jsonb not null default '{}'::jsonb",
  `create table if not exists acc_moves (
     id bigserial primary key, zone_id uuid not null references zones(id) on delete cascade,
     at timestamptz not null default now(), kind text not null, amount integer not null, place text not null, place2 text,
     cat text, note text, reseller_id integer, move_id bigint, created_at timestamptz not null default now(), cancelled_at timestamptz)`,
  'create index if not exists acc_moves_z on acc_moves(zone_id, at desc)',
  'create index if not exists reseller_moves_at on reseller_moves(created_at)',
  'create index if not exists reseller_moves_pay on reseller_moves(payment_id) where payment_id is not null',
  // anciens mouvements : transferts entre vendeurs (même transaction = même heure exacte), surplus Wave, note « espèces » ou « Wave »
  `update reseller_moves m set paid_via='INTERNE' where paid_via is null and kind in ('credit','retrait') and payment_id is null
     and exists (select 1 from reseller_moves o where o.created_at=m.created_at and o.kind in ('transfert','reprise') and o.amount=-m.amount and o.reseller_id<>m.reseller_id)`,
  `update reseller_moves set paid_via=case when payment_id is not null or note ~* 'wave|mobile|orange|momo' then 'WAVE' else 'ESPECES' end
    where paid_via is null and kind in ('credit','retrait') and (payment_id is not null or note ~* 'wave|mobile|orange|momo|esp[eèé]ce|cash|liquide')`,
];

function guessVia(note) {
  if (/wave|mobile|orange|momo/i.test(note || '')) return 'WAVE';
  return /esp[eèé]ce|cash|liquide/i.test(note || '') ? 'ESPECES' : null;
}

// Frais des opérateurs, paiement par paiement ($1 = la zone) : rien tant que l'argent reçu dans la journée (heure de la zone)
// ne dépasse pas la franchise, puis le pourcentage sur ce qui dépasse. Wave et les autres opérateurs sont comptés à part.
// La différence de deux cumuls arrondis fait tomber le total du jour juste, au franc près.
const FREE = 20000;
const feesSql = (FEE, TIMEZONES) => {
  const pct = (k) => `least(20, greatest(0, coalesce((z.acc_fees->>'${k}')::numeric, ${FEE * 100})))`;
  return `(select id, (round(greatest(0, cum - free) * pct / 100.0) - round(greatest(0, cum - amt - free) * pct / 100.0))::int as fee from (
      select y.id, coalesce(y.due, y.amount) as amt, case when y.method='WAVE' then ${pct('wave')} else ${pct('other')} end as pct,
             greatest(0, coalesce((z.acc_fees->>'free')::numeric, ${FREE})) as free,
             sum(coalesce(y.due, y.amount)) over (partition by (coalesce(y.completed_at, y.created_at) at time zone (case z.country ${Object.entries(TIMEZONES).map(([c, t]) => `when '${c}' then '${t}'`).join(' ')} else 'Africa/Abidjan' end))::date,
               coalesce(y.method,'')='WAVE' order by coalesce(y.completed_at, y.created_at), y.id rows unbounded preceding) as cum
        from payments y join zones z on z.id=y.zone_id
       where y.zone_id=$1 and y.status in ('success','paid_no_stock') and y.amount > 0 and coalesce(y.method,'') not in ${OFF}) d)`;
};

function register(app, { db, FEE, TIMEZONES, UUID, adminCredit }) {
  const FEES = feesSql(FEE, TIMEZONES);
  const bad = (m) => Object.assign(new Error(m), { user: true });
  const wrap = (fn) => async (req, res) => {
    try {
      const id = String((req.method === 'GET' ? req.query.zone : req.body?.zone) || '');
      if (!UUID.test(id)) throw bad('Zone inconnue');
      const { rows: [z] } = await db.query('select id, country, acc_fees from zones where id=$1', [id]);
      if (!z) throw bad('Zone inconnue');
      const pct = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(20, Math.max(0, Number(v))) : FEE * 100);
      const ctx = { id: z.id, tz: TIMEZONES[z.country] || 'Africa/Abidjan', fees: { wave: pct(z.acc_fees?.wave), other: pct(z.acc_fees?.other), free: Number.isFinite(z.acc_fees?.free) ? z.acc_fees.free : FREE } };
      res.set('Cache-Control', 'no-store').json(await fn(req, ctx));
    } catch (e) {
      if (!e.user) console.error('compta', e.message);
      res.status(400).json({ error: e.user ? e.message : 'Calcul impossible : réessaie dans un instant.' });
    }
  };
  // Ventes payées (et achats payés restés sans code), heure de la zone ; src = par où l'argent est entré
  const PAY = (z) => `pay as (
    select y.id, coalesce(y.completed_at, y.created_at) as ts, y.status, y.amount, y.due, coalesce(y.method,'') as method, y.reseller_id, y.ref_rs, y.ticket_id, y.phone,
           y.pricing_label as label, coalesce(y.commission,0) as own, coalesce(y.parent_commission,0) as pc, coalesce(y.mgr_commission,0) as mc,
           case when y.reseller_id is not null and y.due is not null then 'sellwave' when y.reseller_id is not null then 'seller'
                when y.method='PAPIER' then 'paper' when y.method='MOMO_DIRECT' then 'direct' when y.method in ('ESPECES','REVENDEUR') then 'counter' else 'online' end as src,
           coalesce(f.fee, 0) as fee
      from payments y left join ${FEES} f on f.id=y.id where y.zone_id=$1 and y.status in ('success','paid_no_stock') and y.amount > 0)`;
  // Entrées et sorties de la caisse de l'administrateur : place = momo (Wave, Orange…) ou cash (espèces)
  const CASH = `cash as (
      select ts, 'momo' as place, case when status<>'success' then 'nostock' else src end as key, coalesce(due, amount) as amt from pay where src in ('online','sellwave','direct')
      union all select ts, 'cash', src, amount from pay where src in ('counter','paper') and status='success'
      union all select ts, 'momo', 'fee', -fee from pay where fee > 0
      union all select coalesce(m.paid_at, m.created_at), case when m.paid_via='WAVE' then 'momo' else 'cash' end, case when m.amount > 0 then 'recharge' else 'payout' end, m.amount
        from reseller_moves m join resellers r on r.id=m.reseller_id
       where r.zone_id=$1 and m.kind in ('credit','retrait') and coalesce(m.paid_via,'ESPECES') in ('ESPECES','WAVE')
      union all select at, place, kind, case when kind in ('depense','retrait','transfert') then -amount else amount end from acc_moves where zone_id=$1 and cancelled_at is null and place in ('momo','cash')
      union all select at, place2, kind, amount from acc_moves where zone_id=$1 and cancelled_at is null and kind='transfert')`;
  // Période : bornes en dates locales de la zone
  function period(q, z, col = 'ts') {
    const loc = `(${col} at time zone '${z.tz}')::date`, now = `(now() at time zone '${z.tz}')::date`;
    if (q.p === 'custom') {
      if (!DAY.test(q.from || '') || !DAY.test(q.to || '')) throw bad('Choisis deux dates.');
      if (Number.isNaN(Date.parse(q.from)) || Number.isNaN(Date.parse(q.to)) || q.from > q.to) throw bad('La date de début doit être avant la date de fin.');
      return `${loc} between '${q.from}' and '${q.to}'`;
    }
    return { today: `${loc} = ${now}`, yesterday: `${loc} = ${now} - 1`, d7: `${loc} > ${now} - 7`, month: `${loc} >= date_trunc('month', ${now})::date`,
      prev: `${loc} >= (date_trunc('month', ${now}) - interval '1 month')::date and ${loc} < date_trunc('month', ${now})::date`, all: 'true' }[q.p || 'month'] || 'true';
  }
  const q = (sql, params) => db.query(sql, params).then((r) => r.rows);
  const places = async (z) => Object.fromEntries((await q(`with ${PAY(z)}, ${CASH} select place, sum(amt)::int as n from cash group by 1`, [z.id])).map((x) => [x.place, x.n]));

  app.get('/api/admin/compta', wrap(async (req, z) => {
    const W = period(req.query, z), Wm = period(req.query, z, 'coalesce(m.paid_at, m.created_at)'), Wa = period(req.query, z, 'at');
    const [collected, [tot], flows, place, people, spend, [todo]] = await Promise.all([
      // qui a encaissé l'argent des clients
      q(`with ${PAY(z)} select src, case when src='online' then method end as method, case when src in ('seller','sellwave') then reseller_id end as rid, count(*)::int as n, sum(amount)::int as amount
           from pay where status='success' and ${W} group by 1,2,3 order by 5 desc`, [z.id]),
      q(`with ${PAY(z)} select count(*)::int as n, coalesce(sum(amount),0)::int as gross, coalesce(sum(fee),0)::int as fees, coalesce(sum(own+pc+mc),0)::int as commissions from pay where status='success' and ${W}`, [z.id]),
      q(`with ${PAY(z)}, ${CASH} select key, place, sum(amt)::int as amount, count(*)::int as n from cash where ${W} group by 1,2 order by 3 desc`, [z.id]),
      places(z),
      // chaque personne : ce qu'elle a encaissé, gagné, versé, reçu ; son solde actuel dit qui doit à qui
      q(`with ${PAY(z)}, s as (select reseller_id as rid, count(*)::int as n, sum(amount)::int as collected, sum(own)::int as own, sum(own) filter (where due is not null)::int as own_wave, sum(due)::int as wave_paid from pay where status='success' and reseller_id is not null and ${W} group by 1),
          e as (select m.reseller_id as rid, sum(m.amount)::int as shares, sum(m.amount) filter (where m.kind='zone')::int as zone, sum(m.amount) filter (where m.kind='commission')::int as team, sum(m.amount) filter (where m.kind='apport')::int as apport
                  from reseller_moves m join pay on pay.id=m.payment_id where m.kind in ('commission','zone','apport') and ${W.replace(/\bts\b/g, 'pay.ts')} group by 1),
          v as (select m.reseller_id as rid,
                  sum(m.amount) filter (where m.kind='credit' and coalesce(m.paid_via,'ESPECES') in ('ESPECES','WAVE'))::int as paid_in,
                  -sum(m.amount) filter (where m.kind='retrait' and coalesce(m.paid_via,'ESPECES') in ('ESPECES','WAVE'))::int as paid_out,
                  -sum(m.amount) filter (where m.kind in ('transfert','reprise'))::int as team_in,
                  sum(m.amount) filter (where m.paid_via='AVANCE')::int as advanced
                  from reseller_moves m join resellers r on r.id=m.reseller_id where r.zone_id=$1 and ${Wm} group by 1),
          d as (select m.reseller_id as rid, sum(m.amount)::int as unpaid from reseller_moves m join resellers r on r.id=m.reseller_id where r.zone_id=$1 and m.kind='credit' and m.paid_via='DU' group by 1)
         select r.id, r.name, r.phone, r.is_manager, r.active, r.commission_pct::float8 as pct, r.balance, (select name from resellers b where b.id=r.parent_id) as parent,
                coalesce(s.n,0) as n, coalesce(s.collected,0) as collected, coalesce(s.own,0) as own, coalesce(s.own_wave,0) as own_wave, coalesce(s.wave_paid,0) as wave_paid, coalesce(e.shares,0) as shares, coalesce(e.zone,0) as zone, coalesce(e.team,0) as team, coalesce(e.apport,0) as apport,
                coalesce(v.paid_in,0) as paid_in, coalesce(v.paid_out,0) as paid_out, coalesce(v.team_in,0) as team_in, coalesce(v.advanced,0) as advanced, coalesce(d.unpaid,0) as unpaid
           from resellers r left join s on s.rid=r.id left join e on e.rid=r.id left join v on v.rid=r.id left join d on d.rid=r.id
          where r.zone_id=$1 order by r.is_manager desc, coalesce(s.collected,0) desc, r.name`, [z.id]),
      q(`select coalesce(cat,'Autre') as cat, sum(amount)::int as amount, count(*)::int as n from acc_moves where zone_id=$1 and kind='depense' and cancelled_at is null and ${Wa} group by 1 order by 2 desc`, [z.id]),
      q(`select (select count(*) from reseller_moves m join resellers r on r.id=m.reseller_id where r.zone_id=$1 and m.kind in ('credit','retrait') and m.paid_via is null)::int as unknown,
                (select coalesce(sum(coalesce(due,amount)),0) from payments where zone_id=$1 and status='paid_no_stock')::int as nostock`, [z.id]),
    ]);
    const byRole = { manager: 0, sellers: 0 };
    for (const x of people) byRole[x.is_manager ? 'manager' : 'sellers'] += x.own + x.shares;
    const expenses = spend.reduce((s, x) => s + x.amount, 0);
    // part jamais versée (vendeur supprimé, partage en attente) : montrée à part pour que le total tombe juste
    const lost = tot.commissions - byRole.manager - byRole.sellers;
    return {
      total: { n: tot.n, gross: tot.gross }, share: { admin: tot.gross - tot.fees - tot.commissions, manager: byRole.manager, sellers: byRole.sellers, fees: tot.fees, other: lost },
      expenses, spend, profit: tot.gross - tot.fees - tot.commissions - expenses, collected, flows, places: { momo: place.momo || 0, cash: place.cash || 0 }, people, todo, fees: z.fees, cats: CATS,
    };
  }));

  // Le journal : chaque mouvement d'argent, de qui vers qui
  app.get('/api/admin/compta/journal', wrap(async (req, z) => {
    const t = ['ventes', 'versements', 'depenses', 'autres'].includes(req.query.t) ? req.query.t : 'tout', rid = parseInt(req.query.who, 10) || null;
    const lim = Math.min(5000, Math.max(1, parseInt(req.query.limit, 10) || 60)), W = period(req.query, z);
    const rows = await q(`with ${PAY(z)}, j as (
        select ts, 'vente' as type, id::text as id, src as kind, amount, fee, own, label, method as via, reseller_id as rid, ref_rs, due, status, null::text as place, null::text as place2, null::timestamptz as cancelled_at,
               (select code from tickets k where k.id=pay.ticket_id) as code, null::bigint as move_id
          from pay where ${['tout', 'ventes'].includes(t)}
        union all
        select coalesce(m.paid_at, m.created_at), 'versement', m.id::text, m.kind, m.amount, 0, 0, m.note, m.paid_via, m.reseller_id, null, null, null, null, null, null, null, m.id
          from reseller_moves m join resellers r on r.id=m.reseller_id where r.zone_id=$1 and m.kind in ('credit','retrait') and coalesce(m.paid_via,'')<>'AVANCE' and ${['tout', 'versements'].includes(t)}
        union all
        select at, 'compta', id::text, kind, amount, 0, 0, concat_ws(' · ', cat, note), null, reseller_id, null, null, null, place, place2, cancelled_at, null, null
          from acc_moves where zone_id=$1 and (${t === 'tout'} or (kind='depense') = ${t === 'depenses'}) and ${['tout', 'depenses', 'autres'].includes(t)})
      select j.*, r.name as who, r.is_manager, case when type='vente' then (select json_agg(json_build_object('name', rr.name, 'amount', m.amount, 'mgr', rr.is_manager))
               from reseller_moves m join resellers rr on rr.id=m.reseller_id where m.payment_id::text=j.id and m.kind in ('commission','zone','apport')) end as shares
        from j left join resellers r on r.id=j.rid
       where ${W} and ($2::int is null or j.rid=$2 or (type='vente' and exists (select 1 from reseller_moves m where m.payment_id::text=j.id and m.reseller_id=$2)))
       order by ts desc limit $3`, [z.id, rid, lim + 1]);
    return { rows: rows.slice(0, lim), more: rows.length > lim };
  }));

  const money = (v) => { const n = Math.round(Number(v)); if (!Number.isFinite(n) || n <= 0 || n > 50_000_000) throw bad('Écris un montant valide.'); return n; };
  const PLACE = (v) => { if (!['momo', 'cash'].includes(v)) throw bad('Choisis d’où vient l’argent.'); return v; };
  const person = async (id, z) => { const [r] = await q('select * from resellers where id=$1 and zone_id=$2', [parseInt(id, 10) || 0, z.id]); if (!r) throw bad('Choisis une personne.'); return r; };
  const text = (v) => String(v || '').trim().slice(0, 120) || null;

  // Opération saisie : dépense, apport, retrait personnel, transfert entre Wave et espèces
  app.post('/api/admin/compta/entry', wrap(async (req, z) => {
    const b = req.body, amount = money(b.amount), kind = String(b.kind);
    if (!['depense', 'apport', 'retrait', 'transfert'].includes(kind)) throw bad('Opération inconnue');
    if (b.date && (!DAY.test(b.date) || Number.isNaN(Date.parse(b.date)) || Date.parse(b.date) > Date.now() + 864e5)) throw bad('Date invalide');
    const cat = kind === 'depense' ? (CATS.includes(b.cat) ? b.cat : 'Autre') : null, byRs = kind === 'depense' && b.place === 'vendeur';
    const r = byRs ? await person(b.who, z) : null, place = byRs ? 'vendeur' : PLACE(b.place), place2 = kind === 'transfert' ? (place === 'momo' ? 'cash' : 'momo') : null;
    const c = await db.connect();
    try {
      await c.query('begin');
      let move = null;
      // dépense avancée par le gérant ou un vendeur : elle lui est rendue sur son solde
      if (r) {
        const { rows: [bal] } = await c.query('update resellers set balance=balance+$2 where id=$1 returning balance', [r.id, amount]);
        ({ rows: [move] } = await c.query("insert into reseller_moves(reseller_id,kind,amount,balance_after,note,paid_via) values($1,'credit',$2,$3,$4,'AVANCE') returning id", [r.id, amount, bal.balance, `Dépense avancée : ${cat}${b.note ? ' · ' + text(b.note) : ''}`.slice(0, 120)]));
      }
      // date choisie aujourd'hui (ou aucune) : l'heure exacte ; un autre jour : midi, heure de la zone
      const { rows: [x] } = await c.query(`insert into acc_moves(zone_id,at,kind,amount,place,place2,cat,note,reseller_id,move_id)
         values($1, case when $2::date is null or $2::date=(now() at time zone '${z.tz}')::date then now() else ($2::date + time '12:00') at time zone '${z.tz}' end, $3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [z.id, b.date || null, kind, amount, place, place2, cat, text(b.note), r?.id || null, move?.id || null]);
      await c.query('commit');
      return { ok: true, id: x.id };
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  }));
  // Erreur de saisie : l'opération reste visible, barrée, et ne compte plus
  app.post('/api/admin/compta/entry/:id/cancel', wrap(async (req, z) => {
    const c = await db.connect();
    try {
      await c.query('begin');
      const { rows: [x] } = await c.query('update acc_moves set cancelled_at=now() where id=$1 and zone_id=$2 and cancelled_at is null returning *', [parseInt(req.params.id, 10) || 0, z.id]);
      if (!x) throw bad('Opération introuvable ou déjà annulée');
      if (x.move_id) {
        const { rows: [bal] } = await c.query('update resellers set balance=balance-$2 where id=$1 returning balance', [x.reseller_id, x.amount]);
        await c.query("insert into reseller_moves(reseller_id,kind,amount,balance_after,note,paid_via) values($1,'retrait',$2,$3,'Dépense avancée annulée','AVANCE')", [x.reseller_id, -x.amount, bal.balance]);
      }
      await c.query('commit');
      return { ok: true };
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  }));
  // Argent échangé avec le gérant ou un vendeur : il verse (son solde monte) ou il est payé (son solde baisse)
  app.post('/api/admin/compta/pay', wrap(async (req, z) => {
    const b = req.body, r = await person(b.who, z), amount = money(b.amount), out = b.dir === 'out';
    if (!['in', 'out'].includes(b.dir)) throw bad('Opération inconnue');
    if (!VIAS.includes(b.via) || (out && b.via === 'DU')) throw bad('Choisis comment l’argent a été remis.');
    if (out && r.balance < amount) throw bad(`Son solde est de ${r.balance} F : tu ne peux pas lui payer plus.`);
    return { balance: await adminCredit(r, out ? -amount : amount, text(b.note), b.via).catch((e) => { throw bad(e.message); }) };
  }));
  // Préciser comment une recharge ou un retrait a été payé (ou marquer une recharge à crédit comme payée)
  app.post('/api/admin/compta/move/:id', wrap(async (req, z) => {
    if (!VIAS.includes(req.body.via)) throw bad('Choisis comment l’argent a été remis.');
    const { rowCount } = await db.query(`update reseller_moves m set paid_at=case when m.paid_via='DU' and $3<>'DU' then now() when $3='DU' then null else m.paid_at end, paid_via=$3
        from resellers r where r.id=m.reseller_id and r.zone_id=$2 and m.id=$1 and m.kind in ('credit','retrait') and m.payment_id is null
          and coalesce(m.paid_via,'') not in ('INTERNE','AVANCE') and not (m.kind='retrait' and $3='DU')`, [parseInt(req.params.id, 10) || 0, z.id, req.body.via]);
    if (!rowCount) throw bad('Ce mouvement ne peut pas être modifié');
    return { ok: true };
  }));
  // L'administrateur a compté son argent : l'écart est noté, le montant affiché redevient le vrai
  app.post('/api/admin/compta/count', wrap(async (req, z) => {
    const place = PLACE(req.body.place), real = Math.round(Number(req.body.real));
    if (req.body.real === '' || req.body.real == null || !Number.isFinite(real) || real < 0 || real > 500_000_000) throw bad('Écris le montant que tu as compté.');
    const diff = real - ((await places(z))[place] || 0);
    if (diff) await db.query("insert into acc_moves(zone_id,kind,amount,place,note) values($1,'correction',$2,$3,$4)", [z.id, diff, place, text(req.body.note) || 'Montant compté']);
    return { ok: true, diff };
  }));
  app.post('/api/admin/compta/fees', wrap(async (req, z) => {
    const n = (v) => { const x = Number(String(v ?? '').replace(',', '.')); if (v === '' || v == null || !Number.isFinite(x) || x < 0 || x > 20) throw bad('Frais : de 0 à 20 %'); return x; };
    const s = req.body.free, free = s === undefined ? z.fees.free : Math.round(Number(String(s ?? '').replace(/\s/g, '')));
    if (s === '' || s === null || !Number.isFinite(free) || free < 0 || free > 50_000_000) throw bad('Écris le montant sans frais par jour (0 si l’opérateur prend des frais dès le premier franc).');
    await db.query('update zones set acc_fees=$2 where id=$1', [z.id, JSON.stringify({ wave: n(req.body.wave), other: n(req.body.other), free })]);
    return { ok: true };
  }));

  // ---- La comptabilité du gérant : SON argent seulement (jamais la caisse, les dépenses ou le bénéfice de l'administrateur).
  // Vente faite par lui : le client lui donne le prix, il paie (prix − commission) ; sa commission reste donc déjà chez lui.
  // Vente en ligne, au comptoir ou de son équipe : sa commission est ajoutée à son solde, chez l'administrateur.
  const mine = (fn) => async (req, res) => {
    if (!req.rs?.is_manager) return res.status(403).json({ error: 'Cette page est réservée au gérant de la zone.' });
    try { res.set('Cache-Control', 'no-store').json(await fn(req, { id: req.rs.zone_id, tz: TIMEZONES[req.rs.country] || 'Africa/Abidjan' }, req.rs.id)); }
    catch (e) { if (!e.user) console.error('compta gérant', e.message); res.status(400).json({ error: e.user ? e.message : 'Calcul impossible : réessaie dans un instant.' }); }
  };
  const MY_TS = 'coalesce(y.completed_at, y.created_at)', MV_TS = 'coalesce(m.paid_at, m.created_at)';
  app.get('/api/reseller/compta', mine(async (req, z, me) => {
    const Ws = period(req.query, z, MY_TS), Wm = period(req.query, z, MV_TS);
    const [[s], gains, [v], [now]] = await Promise.all([
      q(`select count(*)::int as n, coalesce(sum(y.amount),0)::int as collected, coalesce(sum(y.commission),0)::int as own,
                count(y.due)::int as wave_n, coalesce(sum(y.amount) filter (where y.due is not null),0)::int as wave_collected, coalesce(sum(y.due),0)::int as wave_paid, coalesce(sum(y.commission) filter (where y.due is not null),0)::int as wave_own
           from payments y where y.reseller_id=$1 and y.status='success' and y.amount > 0 and ${Ws}`, [me]),
      q(`select m.kind, count(*)::int as n, sum(m.amount)::int as amount from reseller_moves m join payments y on y.id=m.payment_id
          where m.reseller_id=$1 and m.kind in ('zone','commission','apport') and y.status in ('success','paid_no_stock') and y.amount > 0 and ${Ws} group by 1`, [me]),
      q(`select coalesce(sum(m.amount) filter (where m.kind='credit' and coalesce(m.paid_via,'ESPECES') in ('ESPECES','WAVE')),0)::int as paid_in,
                coalesce(-sum(m.amount) filter (where m.kind='retrait' and coalesce(m.paid_via,'ESPECES') in ('ESPECES','WAVE')),0)::int as paid_out,
                coalesce(-sum(m.amount) filter (where m.kind in ('transfert','reprise')),0)::int as team_in,
                coalesce(sum(m.amount) filter (where m.paid_via='AVANCE'),0)::int as advanced
           from reseller_moves m where m.reseller_id=$1 and ${Wm}`, [me]),
      q(`select r.balance, r.commission_pct::float8 as pct, coalesce((select sum(m.amount) from reseller_moves m where m.reseller_id=r.id and m.kind='credit' and m.paid_via='DU'),0)::int as unpaid,
                coalesce((select sum(due) from payments y where y.reseller_id=r.id and y.status='paid_no_stock'),0)::int as nostock from resellers r where r.id=$1`, [me]),
    ]);
    const g = (k) => gains.find((x) => x.kind === k) || { n: 0, amount: 0 }, zone = g('zone'), team = g('commission'), apport = g('apport');
    const added = zone.amount + team.amount + apport.amount;
    return { sales: s, zone, team, apport, kept: s.own, added, gains: s.own + added, ...v,
      hand: s.collected + v.team_in + v.paid_out - s.wave_paid - v.paid_in - v.advanced, balance: now.balance, pct: now.pct, unpaid: now.unpaid, nostock: now.nostock };
  }));
  app.get('/api/reseller/compta/journal', mine(async (req, z, me) => {
    const t = ['ventes', 'commissions', 'versements'].includes(req.query.t) ? req.query.t : 'tout', lim = Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 60));
    const kinds = { tout: "'zone','commission','apport','credit','retrait','transfert','reprise'", commissions: "'zone','commission','apport'", versements: "'credit','retrait','transfert','reprise'" }[t] || "''";
    const rows = await q(`with j as (
        select ${MY_TS} as ts, 'vente' as kind, y.amount, y.commission as own, y.due, y.pricing_label as label, null::text as via, y.status, null::int as sale, (select code from tickets k where k.id=y.ticket_id) as code
          from payments y where y.reseller_id=$1 and y.status in ('success','paid_no_stock') and y.amount > 0 and ${['tout', 'ventes'].includes(t)}
        union all
        select ${MV_TS}, m.kind, m.amount, 0, null, m.note, m.paid_via, null, y.amount, null
          from reseller_moves m left join payments y on y.id=m.payment_id where m.reseller_id=$1 and m.kind in (${kinds}))
      select * from j where ${period(req.query, z)} order by ts desc limit $2`, [me, lim + 1]);
    return { rows: rows.slice(0, lim), more: rows.length > lim };
  }));
}
module.exports = { register, MIGRATIONS, guessVia, VIAS, feesSql };
