// SANTÉ DU RÉSEAU : repérer ce qui va casser AVANT que les clients se plaignent.
// On ne regarde pas seulement l'état du moment, mais ce qui se répète ou se dégrade sur 7 à 14 jours :
// redémarrages, antennes qui coupent souvent, câbles qui s'abîment, connexion bientôt saturée…
// Chaque contrôle donne { key, area, level: ok|warn|bad|info, title, text, action, go, group? }.
// group = signe avant-coureur : il déclenche une alerte (une seule par groupe tant que le problème dure).
const DAY = 864e5;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
const names = (a) => a.slice(0, 4).join(', ') + (a.length > 4 ? ` et ${a.length - 4} autre(s)` : '');
const mins = (m) => (m < 60 ? `${Math.max(1, Math.round(m))} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} jours`);
const RANK = { bad: 3, warn: 2, info: 1, ok: 0 };

async function networkHealth(db, zoneId, now = Date.now()) {
  const q = (sql, p = [zoneId]) => db.query(sql, p).then((r) => r.rows);
  const [[z], [st], [load], alerts, eqs, diags, [busy], [peak]] = await Promise.all([
    q('select id, name, total_down_k, last_sync_at from zones where id=$1'),
    q('select reported_at, uptime_s, cpu, free_mem, total_mem, ntp, backup_at, wan from router_status where zone_id=$1'),
    q(`select round(avg(cpu))::int cpu, max(cpu)::int cpu_max, min(mem_free)::int mem, count(cpu)::int n from router_samples where zone_id=$1 and at > now() - interval '24 hours'`),
    q(`select kind, level, message, created_at, resolved_at from alerts where zone_id=$1 and (resolved_at is null or created_at > now() - interval '7 days') order by created_at`),
    q('select id, name, ip, up, location, down_since, last_check_at from equipments where zone_id=$1'),
    q(`select at, result from line_diags where zone_id=$1 and at > now() - interval '14 days' order by id desc limit 60`),
    q(`select max(k)::float8 k from (select sum(dl) * 8 / 3600 / 1000 k from usage_hourly where zone_id=$1 and hour > now() - interval '7 days' and hour < date_trunc('hour', now()) group by hour) x`),
    q(`select max(active) filter (where at > now() - interval '7 days')::int cur, max(active) filter (where at <= now() - interval '7 days' and at > now() - interval '14 days')::int prev from router_samples where zone_id=$1`),
  ]);
  if (!z) return null;
  const C = [], add = (c) => C.push(c);
  const since = (d) => now - new Date(d).getTime();
  const week = alerts.filter((a) => since(a.created_at) < 7 * DAY), of = (k) => week.filter((a) => a.kind === k), open = (k) => alerts.find((a) => a.kind === k && !a.resolved_at);
  const online = z.last_sync_at && since(z.last_sync_at) < 5 * 60000;

  // ---- routeur
  if (!z.last_sync_at) add({ key: 'router', area: 'Routeur', level: 'info', title: 'Routeur', text: 'Pas encore connecté au serveur.', go: 'router' });
  else if (!online) add({ key: 'router', area: 'Routeur', level: 'bad', title: 'Routeur hors ligne', text: `Aucune nouvelle depuis ${mins(since(z.last_sync_at) / 60000)}. Le reste des mesures date d'avant la coupure.`, action: 'Vérifie le courant du MikroTik, puis la connexion Internet (Starlink).', go: 'router' });
  else add({ key: 'router', area: 'Routeur', level: 'ok', title: 'Routeur en ligne', text: st?.uptime_s ? `En marche depuis ${mins(st.uptime_s / 60)}.` : 'Répond normalement.', go: 'router' });
  const rb = of('reboot').length;
  add(rb >= 2 ? { key: 'power', group: 'power', area: 'Routeur', level: rb >= 5 ? 'bad' : 'warn', title: 'Courant instable', text: `Le routeur a redémarré ${rb} fois en 7 jours.`, action: 'Branche le routeur et l’antenne Internet sur un onduleur, et vérifie la prise et l’adaptateur.', go: 'alerts' }
    : { key: 'power', area: 'Routeur', level: 'ok', title: 'Courant', text: rb ? '1 redémarrage en 7 jours.' : 'Aucun redémarrage en 7 jours.' });
  if (load?.n >= 30) add(load.cpu >= 70 ? { key: 'cpu', group: 'cpu', area: 'Routeur', level: load.cpu >= 88 ? 'bad' : 'warn', title: 'Routeur trop chargé', text: `Processeur à ${load.cpu} % en moyenne sur 24 h (maximum ${load.cpu_max} %).`, action: 'Redémarre-le à une heure calme. Si ça revient, il faut alléger ses règles ou prévoir un routeur plus puissant.', go: 'router' }
    : { key: 'cpu', area: 'Routeur', level: 'ok', title: 'Charge du routeur', text: `Processeur à ${load.cpu} % en moyenne sur 24 h (maximum ${load.cpu_max} %).` });
  const mem = st?.total_mem > 0 && st.free_mem != null ? Math.round(Number(st.free_mem) / Number(st.total_mem) * 100) : null;
  if (mem != null) add(mem < 15 ? { key: 'mem', group: 'mem', area: 'Routeur', level: mem < 7 ? 'bad' : 'warn', title: 'Mémoire du routeur presque pleine', text: `Il reste ${mem} % de mémoire libre : risque de blocage.`, action: 'Redémarre le routeur cette nuit, avant qu’il ne se bloque en pleine journée.', go: 'router' }
    : { key: 'mem', area: 'Routeur', level: 'ok', title: 'Mémoire du routeur', text: `${mem} % de mémoire libre.` });
  const bk = /^(\d{4}-\d{2}-\d{2})/.exec(st?.backup_at || '');
  if (bk) { const d = Math.floor((now - Date.parse(bk[1])) / DAY); add(d > 10 ? { key: 'backup', area: 'Routeur', level: 'warn', title: 'Sauvegarde ancienne', text: `La dernière sauvegarde du routeur a ${d} jours.`, action: 'Lance une sauvegarde : Accueil › Sauvegarde.', go: 'router' }
    : { key: 'backup', area: 'Routeur', level: 'ok', title: 'Sauvegarde', text: d <= 0 ? 'Faite aujourd’hui.' : `Faite il y a ${plural(d, 'jour')}.` }); }

  // ---- Internet
  const cuts = of('offline'), cutMin = cuts.reduce((s, a) => s + ((a.resolved_at ? new Date(a.resolved_at).getTime() : now) - new Date(a.created_at).getTime()) / 60000 + 5, 0), fo = of('failover').length;
  add(cuts.length >= 3 || fo >= 3 ? { key: 'cuts', group: 'internet', area: 'Internet', level: cuts.length >= 8 || cutMin > 600 ? 'bad' : 'warn', title: 'Coupures répétées', text: `${plural(cuts.length, 'coupure')} en 7 jours${cuts.length ? ` (${mins(cutMin)} au total)` : ''}${fo ? `, ${plural(fo, 'passage')} sur la 4G de secours` : ''}.`, action: 'Regarde dans l’application Starlink s’il y a des obstacles ou des câbles abîmés, et vérifie le courant.', go: 'alerts' }
    : { key: 'cuts', area: 'Internet', level: 'ok', title: 'Coupures', text: cuts.length ? `${plural(cuts.length, 'coupure')} en 7 jours (${mins(cutMin)} au total).` : 'Aucune coupure en 7 jours.' });
  const D = diags.map((d) => d.result), last = D[0], prev = D[1], fresh = diags[0] && since(diags[0].at) < DAY;
  if (last?.wan && fresh) { const w = last.wan, twice = w.level !== 'ok' && prev?.wan && prev.wan.level !== 'ok';
    add({ key: 'wan', ...(twice ? { group: 'internet' } : {}), area: 'Internet', level: w.level === 'ok' ? 'ok' : twice ? w.level : 'warn', title: 'Qualité d’Internet', text: `${w.loss ?? '—'} % de pertes · réponse en ${w.avg ?? '—'} ms.${twice ? ' Mauvais aux deux dernières mesures.' : ''}`, action: w.level === 'ok' ? undefined : 'La connexion Internet elle-même est mauvaise : redémarre Starlink, vérifie son emplacement, puis contacte le fournisseur.', go: 'linediag' }); }
  if (z.total_down_k > 0 && busy?.k) { const p = Math.round(busy.k / z.total_down_k * 100);
    add(p >= 70 ? { key: 'sat', group: 'sat', area: 'Internet', level: p >= 90 ? 'bad' : 'warn', title: 'Connexion bientôt saturée', text: `Pendant l’heure la plus chargée de la semaine, ${p} % du débit réglé pour la zone était utilisé.`, action: 'Baisse un peu le débit par client, ou augmente la connexion Internet avant de vendre plus de codes.', go: 'bw' }
      : { key: 'sat', area: 'Internet', level: 'ok', title: 'Place disponible', text: `${p} % du débit de la zone utilisé pendant l’heure la plus chargée de la semaine.`, go: 'bw' }); }
  if (peak?.cur && peak?.prev >= 5 && peak.cur >= peak.prev * 1.3) add({ key: 'growth', area: 'Internet', level: 'info', title: 'De plus en plus de clients', text: `Jusqu’à ${peak.cur} clients en même temps cette semaine, contre ${peak.prev} la semaine d’avant.`, action: 'Bonne nouvelle, mais prévois du débit et des antennes en plus.', go: 'visits' });

  // ---- antennes
  const seen = eqs.filter((e) => e.last_check_at), down = seen.filter((e) => e.up === false && e.down_since && since(e.down_since) > 4 * 60000);
  if (online) for (const e of down) add({ key: 'down:' + e.id, area: 'Antennes', level: 'bad', title: `${e.name} : hors service`, text: `Ne répond plus depuis ${mins(since(e.down_since) / 60000)}.${e.location ? ' Emplacement : ' + e.location + '.' : ''}`, action: 'Vérifie le courant et le câble de cette antenne : ses clients n’ont plus de Wi-Fi.', go: 'linediag' });
  const flap = [], slow = [];
  for (const e of eqs) {
    const n = of('eq:' + e.id).length;
    if (n >= 3) { flap.push(`${e.name} (${n} fois)`); add({ key: 'flap:' + e.id, group: 'flap', name: `${e.name} (${n} fois)`, area: 'Antennes', level: 'warn', title: `${e.name} : coupe souvent`, text: `${n} pannes en 7 jours. Elle risque de tomber pour de bon.`, action: 'Change la prise RJ45 ou le câble, et vérifie son alimentation (injecteur PoE).', go: 'aploc' }); }
    if (down.includes(e) || !fresh) continue;
    const H = D.map((r) => (r.equipments || []).find((x) => x.ip === e.ip)), [a, b] = H;
    if (!a || !b || a.avg == null || b.avg == null) continue;
    const base = median(H.slice(2).map((x) => x?.avg).filter((x) => x != null)), hist = H.slice(2).filter((x) => x?.avg != null).length;
    if (a.loss >= 1 && b.loss >= 1) { slow.push(e.name); add({ key: 'loss:' + e.id, group: 'line', name: e.name, area: 'Antennes', level: Math.min(a.loss, b.loss) >= 5 ? 'bad' : 'warn', title: `${e.name} : perd des données`, text: `${a.loss} % puis ${b.loss} % de pertes aux deux dernières mesures.`, action: 'Câble, prise ou liaison radio à revoir sur cette ligne.', go: 'linediag' }); }
    else if (hist >= 4 && a.avg >= 10 && b.avg >= 10 && a.avg >= base * 2.5 && b.avg >= base * 2.5) { slow.push(e.name); add({ key: 'slow:' + e.id, group: 'line', name: e.name, area: 'Antennes', level: 'warn', title: `${e.name} : ralentit`, text: `Répond en ${a.avg} ms, contre ${base} ms d’habitude.`, action: 'La ligne se dégrade : vérifie l’alignement, le câble et le nombre de clients.', go: 'linediag' }); }
  }
  if (seen.length && !down.length && !flap.length && !slow.length) add({ key: 'aps', area: 'Antennes', level: online ? 'ok' : 'info', title: 'Antennes', text: `${plural(seen.length, 'antenne')} surveillée${seen.length > 1 ? 's' : ''}, aucun signe de faiblesse.`, go: 'aploc' });
  const blind = eqs.filter((e) => !e.last_check_at);
  if (blind.length) add({ key: 'blind', area: 'Antennes', level: 'info', title: `${plural(blind.length, 'antenne')} pas surveillée${blind.length > 1 ? 's' : ''}`, text: `Le routeur ne peut pas les contrôler : ${names(blind.map((e) => e.name))}.`, action: 'Donne-leur une adresse automatique (DHCP) : elles seront surveillées toutes seules.', go: 'aploc' });

  // ---- câbles branchés sur le routeur
  if (fresh && last?.ports?.length) {
    let pb = 0;
    for (const p of last.ports) {
      if (p.level === 'off') continue;
      const H = D.slice(1).map((r) => (r.ports || []).find((x) => x.name === p.name)).filter(Boolean), best = Math.max(0, ...H.map((x) => x.rate || 0)), o = H[0];
      const err = p.fcs != null && o?.fcs != null ? (p.fcs >= o.fcs ? p.fcs - o.fcs : p.fcs) : 0;
      const c = p.rate === 10 || p.duplex === 'false' ? ['bad', p.verdict] : p.rate && best > p.rate ? ['warn', `Vitesse tombée de ${best} à ${p.rate} Mbit/s : un fil du câble est sans doute coupé.`]
        : err > 50 ? ['warn', `${err} erreurs de plus depuis la mesure précédente : le câble s’abîme.`] : p.level === 'warn' ? ['warn', p.verdict] : null;
      if (c) { pb++; add({ key: 'port:' + p.name, group: 'cable', name: p.name, area: 'Câbles', level: c[0], title: `Port ${p.name}`, text: c[1], action: 'Refais les prises RJ45 aux deux bouts ou change le câble.', go: 'linediag' }); }
    }
    if (!pb) add({ key: 'ports', area: 'Câbles', level: 'ok', title: 'Câbles du routeur', text: 'Vitesse normale, pas de nouvelles erreurs.', go: 'linediag' });
  }
  if (!fresh) add({ key: 'nodiag', area: 'Câbles', level: 'info', title: 'Lignes pas mesurées depuis 24 h', text: 'Les câbles et les liaisons vers les antennes n’ont pas été vérifiés récemment.', action: 'Appuie sur « Vérifier maintenant ».' });

  // ---- sécurité et ventes : ce que les alertes surveillent déjà
  for (const [k, title, action, go] of [['rogue_dhcp', 'Un autre appareil distribue des adresses', 'Trouve l’appareil et coupe son DHCP : ses clients passent sans code.', 'netdev'], ['ip_conflict', 'Conflit d’adresses', 'Ouvre « Tous les appareils » pour voir lesquels.', 'netdev'], ['wavebiz_down', 'Wave Business déconnecté', 'Reconnecte-le : les paiements ne sont plus validés tout seuls.', 'wave']]) {
    const a = open(k); if (a) add({ key: k, area: 'Sécurité et ventes', level: a.level === 'warn' ? 'warn' : 'bad', title, text: a.message, action, go });
  }
  const stock = alerts.filter((a) => /^stock:/.test(a.kind) && !a.resolved_at);
  if (stock.length) add({ key: 'stock', area: 'Sécurité et ventes', level: stock.some((a) => a.level === 'bad') ? 'bad' : 'warn', title: 'Codes en vente', text: stock.map((a) => a.message).join(' '), action: 'Vérifie que le routeur est en ligne : les codes se créent tout seuls.', go: 'plans' });
  if (!C.some((c) => c.area === 'Sécurité et ventes')) add({ key: 'safe', area: 'Sécurité et ventes', level: 'ok', title: 'Sécurité et ventes', text: 'Pas de conflit d’adresses, pas de faux routeur, codes disponibles.' });

  C.sort((a, b) => RANK[b.level] - RANK[a.level]);
  const bad = C.filter((c) => c.level === 'bad').length, warn = C.filter((c) => c.level === 'warn').length;
  // 7 derniers jours : incidents par jour
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(now - (6 - i) * DAY).toISOString().slice(0, 10), t = week.filter((a) => new Date(a.created_at).toISOString().slice(0, 10) === d);
    return { d, cuts: t.filter((a) => a.kind === 'offline' || a.kind === 'failover').length, aps: t.filter((a) => /^eq:/.test(a.kind)).length, reboots: t.filter((a) => a.kind === 'reboot').length }; });
  return { level: bad ? 'bad' : warn ? 'warn' : 'ok', bad, warn, checks: C, days, measured_at: diags[0]?.at || null };
}

// Signes avant-coureurs regroupés : une alerte par sujet (et pas une par antenne)
const HEALTH_GROUPS = ['power', 'cpu', 'mem', 'internet', 'sat', 'flap', 'line', 'cable'];
function healthWarnings(h) {
  const T = { flap: 'antenne(s) qui coupent souvent', line: 'ligne(s) d’antenne qui se dégradent', cable: 'câble(s) à vérifier sur le routeur' };
  return HEALTH_GROUPS.map((g) => { const c = h.checks.filter((x) => x.group === g); if (!c.length) return { g, msg: null };
    return { g, msg: `à prévoir avant la panne — ${T[g] ? `${T[g]} : ${names(c.map((x) => x.name))}.` : c.map((x) => `${x.title} : ${x.text}`).join(' ')} ${c[0].action || ''}`.trim() }; });
}
module.exports = { networkHealth, healthWarnings, HEALTH_GROUPS };
