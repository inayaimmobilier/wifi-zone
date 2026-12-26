/* Comptabilité : le même écran dans WiFi Pro et dans le tableau de bord. Compta.mount(élément, { get, post, wide }) */
(function () {
  const CSS = `.cpt{--ci:var(--ink,var(--txt));--ca:var(--brand2,var(--c1));color:var(--ci)}
.cpt h4{margin:22px 0 8px;font-size:15px;font-weight:700}.cpt .c{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;margin-bottom:10px}
.cpt .m{color:var(--muted);font-size:13px}.cpt p.m{margin:4px 0 10px}.cpt .chips{display:flex;gap:6px;overflow-x:auto;padding:2px 0 10px;scrollbar-width:none}
.cpt .chips button{flex:none;min-height:40px;padding:6px 14px;border-radius:99px;border:1px solid var(--line);background:var(--card);color:var(--ci);font-weight:600;font-size:14px;cursor:pointer}
.cpt .chips button.on{background:var(--ci);color:var(--card);border-color:var(--ci)}
.cpt .big{font-size:34px;line-height:1.1;font-weight:750;font-variant-numeric:tabular-nums}
.cpt .r{display:flex;align-items:center;gap:10px;padding:11px 0;border-top:1px solid var(--line)}.cpt .r:first-child{border-top:0}.cpt .r>div{flex:1;min-width:0}
.cpt .r b.v{white-space:nowrap;font-variant-numeric:tabular-nums}.cpt .r small{display:block;color:var(--muted);font-size:12.5px;overflow-wrap:anywhere}
.cpt button.r{width:100%;background:none;border-radius:0;color:inherit;text-align:left;font:inherit;font-weight:400;border-width:1px 0 0;border-style:solid;border-color:var(--line);cursor:pointer;white-space:normal}.cpt button.r:first-child{border-top:0}
.cpt .bar{height:6px;border-radius:3px;background:var(--line);margin-top:6px;overflow:hidden}.cpt .bar i{display:block;height:100%;background:var(--ca)}
.cpt .g{display:grid;gap:10px;grid-template-columns:1fr 1fr}.cpt.w .cols{display:grid;gap:0 22px;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));align-items:start}
.cpt .act{min-height:48px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--ci);font-weight:650;font-size:14.5px;cursor:pointer;white-space:normal;padding:8px}
.cpt .act.p{background:var(--ca);border-color:var(--ca);color:#fff}.cpt .act:disabled{opacity:.5}.cpt .lk{background:none;border:0;color:var(--ca);font-weight:650;padding:8px 0;min-height:40px;cursor:pointer;text-align:left;font-size:14px}
.cpt .c-in,.cpt .c-out{font-weight:700}.cpt .c-in{color:var(--ok)}.cpt .c-out{color:var(--bad)}.cpt .al{border-left:4px solid var(--warn)}.cpt .c-x{text-decoration:line-through;opacity:.55}
.cpt dialog{border:0;border-radius:14px;padding:18px;width:min(460px,94vw);max-height:88vh;overflow:auto;background:var(--card);color:var(--ci)}.cpt dialog::backdrop{background:rgba(0,0,0,.5)}
.cpt dialog h3{margin:0 0 6px;font-size:19px;letter-spacing:0;text-transform:none;color:var(--ci)}.cpt dialog label{display:block;font-weight:600;font-size:14px;margin-top:12px}
.cpt dialog input,.cpt dialog select{width:100%;min-height:46px;margin-top:4px;font-size:16px;border:1px solid var(--line);border-radius:9px;padding:8px 10px;background:var(--card);color:var(--ci)}
.cpt .c-err{color:var(--bad);font-weight:600;min-height:20px;margin:10px 0 0}`;
  const F = (n) => (Number(n) || 0).toLocaleString('fr-FR') + ' F', S = (n) => (n > 0 ? '+' : '') + F(n);
  const E = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const D = (d) => new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const OP = { WAVE: 'Wave', OM: 'Orange Money', MTN: 'MTN MoMo', MOOV: 'Moov Money' };
  const VIA = { ESPECES: 'en espèces', WAVE: 'par Wave / mobile money', DU: 'pas encore payé', GRATUIT: 'aucun argent remis', INTERNE: 'entre vendeurs' };
  const PL = { momo: 'Wave et mobile money', cash: 'Espèces' };
  const PER = [['today', "Aujourd'hui"], ['yesterday', 'Hier'], ['d7', '7 jours'], ['month', 'Ce mois-ci'], ['prev', 'Mois dernier'], ['all', 'Depuis le début'], ['custom', 'Dates…']];
  const FLOW = { online: 'Clients : paiements en ligne', sellwave: 'Vendeurs : codes payés par Wave', direct: 'Clients : mobile money direct', counter: 'Clients : espèces au comptoir', paper: 'Tickets papier vendus', recharge: 'Versements du gérant et des vendeurs',
    nostock: 'Achats payés sans code livré', apport: 'Argent ajouté par toi', correction: 'Écarts de comptage', transfert: 'Transferts Wave ↔ espèces', fee: 'Frais des opérateurs (estimés)', payout: 'Payé au gérant et aux vendeurs', depense: 'Dépenses', retrait: 'Retraits pour toi' };
  const row = (t, sub, v, w, cls = '') => `<div class="r"><div>${t}${sub ? `<small>${sub}</small>` : ''}${w != null ? `<div class="bar"><i style="width:${Math.max(0, Math.min(100, w))}%"></i></div>` : ''}</div><b class="v ${cls}">${v}</b></div>`;
  const css = () => { if (document.getElementById('cpt-css')) return; const s = document.createElement('style'); s.id = 'cpt-css'; s.textContent = CSS; document.head.appendChild(s); };
  let st = { p: 'month', from: '', to: '', t: 'tout', limit: 60 };

  async function mount(el, io) {
    css();
    const root = document.createElement('div'); root.className = 'cpt' + (io.wide ? ' w' : '');
    root.innerHTML = '<div class="chips" data-per></div><div data-dates hidden class="g" style="margin-bottom:10px"><label class="m">Du <input type="date" data-from></label><label class="m">Au <input type="date" data-to></label></div><div data-body><p class="m">Calcul…</p></div><dialog></dialog>';
    el.appendChild(root);
    const $ = (s) => root.querySelector(s), dlg = $('dialog'); let d = null, seq = 0;
    const qs = () => `p=${st.p}` + (st.p === 'custom' ? `&from=${st.from}&to=${st.to}` : '');
    const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
    const per = () => { $('[data-per]').innerHTML = PER.map(([k, l]) => `<button type="button" data-p="${k}" class="${st.p === k ? 'on' : ''}">${l}</button>`).join(''); $('[data-dates]').hidden = st.p !== 'custom'; };
    const pc = (n) => (d.total.gross ? Math.round(1000 * n / d.total.gross) / 10 : 0);
    const pt = (n) => String(pc(n)).replace('.', ',') + ' %';
    const mgr = () => d.people.find((x) => x.is_manager);

    async function load() {
      const my = ++seq;
      try { const r = await io.get('/compta?' + qs()); if (my !== seq || !root.isConnected) return; d = r; draw(); await journal(); }
      catch (e) { if (my === seq && e.message !== '401') $('[data-body]').innerHTML = `<div class="c al">${E(e.message)}</div><button class="act" data-again type="button" style="width:100%">Réessayer</button>`; }
    }
    function collectedRows() {
      const out = [], adm = d.collected.filter((x) => !['seller', 'sellwave'].includes(x.src)), sum = adm.reduce((s, x) => s + x.amount, 0);
      const nm = (x) => x.src === 'online' ? (OP[x.method] || 'Paiement en ligne') : { direct: 'mobile money direct', counter: 'espèces', paper: 'tickets papier' }[x.src];
      out.push(['Toi (administrateur)', adm.map((x) => `${nm(x)} ${F(x.amount)}`).join(' · ') || 'aucune vente', sum]);
      for (const p of d.people) if (p.collected) out.push([p.is_manager ? `${E(p.name)} (gérant)` : E(p.name), `${p.n} vente${p.n > 1 ? 's' : ''} encaissée${p.n > 1 ? 's' : ''} auprès des clients`, p.collected]);
      return out.map(([a, b, n]) => row(`<b>${a}</b>`, b, F(n), pc(n))).join('');
    }
    function stand(p) {   // qui doit à qui
      if (p.balance < 0) return `<span class="c-out">te doit ${F(-p.balance)}</span>`;
      return p.balance ? `<span>${F(p.balance)} chez toi</span>` : 'rien à régler';
    }
    function draw() {
      const s = d.share, m = mgr(), ins = d.flows.filter((x) => x.key !== 'transfert' && x.amount > 0), outs = d.flows.filter((x) => x.key !== 'transfert' && x.amount < 0);
      const grp = (a) => Object.entries(a.reduce((o, x) => { o[x.key] = (o[x.key] || 0) + x.amount; return o; }, {})).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
      const tin = ins.reduce((a, x) => a + x.amount, 0), tout = outs.reduce((a, x) => a + x.amount, 0), debt = d.people.reduce((a, p) => a + p.unpaid, 0);
      $('[data-body]').innerHTML = `
        ${d.todo.unknown ? `<div class="c al"><b>${d.todo.unknown} versement${d.todo.unknown > 1 ? 's' : ''} à préciser</b><div class="m">On ne sait pas si l'argent a été remis en espèces ou par Wave. En attendant, c'est compté en espèces.</div><button class="lk" data-t="versements" type="button">Les voir ›</button></div>` : ''}
        ${d.todo.nostock ? `<div class="c al"><b>${F(d.todo.nostock)} payés sans code livré</b><div class="m">Des clients ont payé mais n'ont pas reçu de code : à régler dans les achats.</div></div>` : ''}
        <div class="cols"><div>
          <h4>L'argent des ventes : à qui il revient</h4>
          <div class="c"><div class="m">Vendu sur la période · ${d.total.n} vente${d.total.n > 1 ? 's' : ''}</div><div class="big">${F(d.total.gross)}</div><div style="margin-top:8px">
            ${row('<b>Toi (administrateur)</b>', pt(s.admin) + ' · avant dépenses', F(s.admin), pc(s.admin))}
            ${m ? row(`<b>Commission du gérant</b>`, `${E(m.name)} · ${pt(s.manager)}${s.manager ? `<br>${F(m.own)} déjà gardés par lui en vendant · ${F(m.shares)} ajoutés à son solde` : ''}`, F(s.manager), pc(s.manager)) : ''}
            ${row('<b>Commissions des vendeurs</b>', pt(s.sellers), F(s.sellers), pc(s.sellers))}
            ${row('<b>Frais des opérateurs</b>', `estimés : ${d.fees.free ? `rien jusqu’à ${F(d.fees.free)} reçus par jour, puis sur ce qui dépasse : ` : ''}Wave ${String(d.fees.wave).replace('.', ',')} %, autres ${String(d.fees.other).replace('.', ',')} %`, F(s.fees), pc(s.fees))}
            ${s.other ? row('<b>Commissions pas encore réparties</b>', '', F(s.other), pc(s.other)) : ''}</div>
            <button class="lk" data-fees type="button">Régler les frais</button></div>
          <div class="c">${row('Ta part des ventes', '', F(s.admin))}${row('Dépenses', d.spend.map((x) => `${E(x.cat)} ${F(x.amount)}`).join(' · ') || 'aucune dépense notée', d.expenses ? F(-d.expenses) : F(0), null, d.expenses ? 'c-out' : '')}${row('<b>Ton bénéfice</b>', '', F(d.profit), null, d.profit < 0 ? 'c-out' : 'c-in')}</div>
          <h4>Qui a encaissé l'argent des clients</h4><div class="c">${collectedRows()}</div>
        </div><div>
          <h4>Ta caisse maintenant</h4>
          <div class="g">${['momo', 'cash'].map((k) => `<div class="c" style="margin:0"><div class="m">${PL[k]}</div><div style="font-size:22px;font-weight:750" class="${d.places[k] < 0 ? 'c-out' : ''}">${F(d.places[k])}</div><button class="lk" data-count="${k}" type="button">J'ai compté</button></div>`).join('')}</div>
          <p class="m" style="margin-top:8px">Calculé depuis la première vente enregistrée. Si tu as déjà dépensé ou retiré de l'argent, touche « J'ai compté » et écris le vrai montant : le calcul repart de là.</p>
          <div class="g"><button class="act p" data-do="depense" type="button">Noter une dépense</button><button class="act p" data-do="in" type="button">On m'a versé de l'argent</button><button class="act" data-do="out" type="button">J'ai payé une commission</button><button class="act" data-do="autre" type="button">Autre opération</button></div>
          <h4>Entrées et sorties de ta caisse</h4>
          <div class="c">${grp(ins).map(([k, n]) => row(FLOW[k] || k, '', S(n), null, 'c-in')).join('')}${row('<b>Total entré</b>', '', F(tin))}${grp(outs).map(([k, n]) => row(FLOW[k] || k, '', F(n), null, 'c-out')).join('')}${row('<b>Total sorti</b>', '', F(tout))}</div>
          <h4>Gérant et vendeurs</h4>
          ${debt ? `<p class="m">Recharges données à crédit, pas encore payées : <b class="c-out">${F(debt)}</b></p>` : ''}
          <div class="c">${d.people.map((p) => `<button class="r" type="button" data-who="${p.id}"><div><b>${E(p.name)}</b>${p.is_manager ? ' · gérant' : ''}<small>encaissé ${F(p.collected + p.team_in)} · gagné ${F(p.own + p.shares)}${p.unpaid ? ` · à crédit ${F(p.unpaid)}` : ''}</small></div><b class="v" style="font-size:13.5px">${stand(p)} ›</b></button>`).join('') || '<p class="m">Aucun vendeur.</p>'}</div>
          <p class="m">« Chez toi » : son solde. C'est de l'argent qu'il t'a avancé ou des commissions que tu lui dois ; il s'en sert pour vendre, ou tu le lui paies.</p>
        </div></div>
        <h4>Journal de l'argent</h4><div class="chips" data-jt></div><div class="c" data-j><p class="m">Chargement…</p></div>`;
    }
    // ---- journal
    let J = [];
    const who = (x) => x.who ? E(x.who) + (x.is_manager ? ' (gérant)' : '') : 'vendeur';
    function line(x) {
      if (x.type === 'vente') {
        const seller = ['seller', 'sellwave'].includes(x.kind), sh = (x.shares || []).reduce((a, y) => a + y.amount, 0);
        const how = { online: OP[x.via] || 'en ligne', direct: 'mobile money direct', counter: 'espèces', paper: 'ticket papier', seller: 'encaissé par lui', sellwave: 'encaissé par lui' }[x.kind];
        return { t: `Vente · ${E(x.label || 'forfait')}`, s: `Client → ${seller ? who(x) : 'toi'} · ${how}${x.status !== 'success' ? ' · <b class="c-out">sans code livré</b>' : ''}`, v: F(x.amount), c: '', admin: x.amount - x.fee - (seller ? x.own : 0) - sh, seller, sh };
      }
      if (x.type === 'versement') {
        const v = x.via ? VIA[x.via] : '<b class="c-out">à préciser</b>';
        if (x.via === 'INTERNE') return { t: 'Transfert dans l’équipe', s: `${who(x)} · ${E(x.label || '')}`, v: F(Math.abs(x.amount)), c: '' };
        const none = ['DU', 'GRATUIT'].includes(x.via);
        return x.amount > 0 ? { t: `Versement de ${who(x)}`, s: `${who(x)} → toi · ${v}${x.label ? ' · ' + E(x.label) : ''}`, v: none ? F(x.amount) : S(x.amount), c: none ? '' : 'c-in' }
          : { t: `Paiement à ${who(x)}`, s: `Toi → ${who(x)} · ${v}${x.label ? ' · ' + E(x.label) : ''}`, v: F(x.amount), c: none ? '' : 'c-out' };
      }
      const src = x.place === 'vendeur' ? `avancée par ${who(x)}` : PL[x.place], N = { depense: 'Dépense', apport: 'Argent ajouté', retrait: 'Retrait pour toi', correction: 'Écart de comptage', transfert: 'Transfert' };
      return { t: `${N[x.kind]}${x.label ? ' · ' + E(x.label) : ''}`, s: (x.kind === 'transfert' ? `${PL[x.place]} → ${PL[x.place2]}` : src) + (x.cancelled_at ? ' · annulée' : ''), v: x.kind === 'transfert' ? F(x.amount) : S(['depense', 'retrait'].includes(x.kind) ? -x.amount : x.amount), c: x.cancelled_at ? 'c-x' : x.kind === 'transfert' ? '' : ['depense', 'retrait'].includes(x.kind) || x.amount < 0 ? 'c-out' : 'c-in' };
    }
    async function journal() {
      const my = seq, tabs = [['tout', 'Tout'], ['ventes', 'Ventes'], ['versements', 'Versements'], ['depenses', 'Dépenses'], ['autres', 'Autres']];
      $('[data-jt]').innerHTML = tabs.map(([k, l]) => `<button type="button" data-t="${k}" class="${st.t === k ? 'on' : ''}">${l}</button>`).join('') + (io.wide ? '<button type="button" data-csv>Télécharger (Excel)</button>' : '');
      const r = await io.get(`/compta/journal?${qs()}&t=${st.t}&limit=${st.limit}`); if (my !== seq || !root.isConnected || !$('[data-j]')) return;
      J = r.rows;
      $('[data-j]').innerHTML = (J.map((x, i) => { const l = line(x); return `<button class="r" type="button" data-l="${i}"><div class="${l.c === 'c-x' ? 'c-x' : ''}">${l.t}<small>${D(x.ts)} · ${l.s}</small></div><b class="v ${l.c}">${l.v}</b></button>`; }).join('') || '<p class="m">Aucun mouvement sur cette période.</p>')
        + (r.more ? '<button class="lk" type="button" data-more>Voir plus</button>' : '');
    }
    // ---- fenêtres
    function open(html, on) {
      dlg.innerHTML = html + '<p class="c-err" data-e></p><div class="g" style="margin-top:6px"><button class="act" type="button" data-x>Fermer</button>' + (on ? '<button class="act p" type="button" data-ok>Enregistrer</button>' : '<span></span>') + '</div>';
      dlg.querySelector('[data-x]').onclick = () => dlg.close();
      if (on) dlg.querySelector('[data-ok]').onclick = async (ev) => {
        const v = {}; dlg.querySelectorAll('[name]').forEach((i) => { v[i.name] = i.value; }); ev.target.disabled = true; dlg.querySelector('[data-e]').textContent = '';
        try { await on(v); dlg.close(); await load(); } catch (e) { ev.target.disabled = false; dlg.querySelector('[data-e]').textContent = e.message; }
      };
      if (!dlg.open) dlg.showModal();
      dlg.scrollTop = 0;
    }
    const opt = (a) => a.map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
    const people = (sel) => d.people.map((p) => `<option value="${p.id}" ${String(sel) === String(p.id) ? 'selected' : ''}>${E(p.name)}${p.is_manager ? ' (gérant)' : ''} · solde ${F(p.balance)}</option>`).join('');
    const AMT = '<label>Montant (F)<input name="amount" type="number" inputmode="numeric" min="1" placeholder="Ex : 5000"></label>', NOTE = '<label>Note (facultatif)<input name="note" maxlength="100"></label>';
    const DATE = () => `<label>Date<input name="date" type="date" value="${today()}" max="${today()}"></label>`;
    function act(k, sel) {
      if (k === 'depense') {
        open(`<h3>Noter une dépense</h3>${AMT}<label>Pour quoi<select name="cat">${opt(d.cats.map((c) => [c, c]))}</select></label><label>Payée avec<select name="place"><option value="cash">Mes espèces</option><option value="momo">Mon Wave / mobile money</option>${d.people.length ? '<option value="vendeur">Avancée par le gérant ou un vendeur</option>' : ''}</select></label>
          <div data-w hidden><label>Qui a avancé l'argent<select name="who">${people(sel)}</select></label><p class="m">Le montant est ajouté à son solde : tu le lui rends ainsi.</p></div>${DATE()}${NOTE}`, (v) => io.post('/compta/entry', { ...v, kind: 'depense' }));
        dlg.querySelector('[name=place]').onchange = (e) => { dlg.querySelector('[data-w]').hidden = e.target.value !== 'vendeur'; };
      } else if (k === 'in' || k === 'out') {
        if (!d.people.length) return open('<h3>Aucun vendeur</h3><p class="m">Crée d\'abord un gérant ou un vendeur dans le menu Revendeurs.</p>');
        const i = k === 'in';
        open(`<h3>${i ? 'On m\'a versé de l\'argent' : 'J\'ai payé une commission'}</h3><p class="m">${i ? 'Son solde augmente du même montant.' : 'Son solde baisse du même montant : tu lui dois moins.'}</p><label>${i ? 'Qui a versé' : 'Qui as-tu payé'}<select name="who">${people(sel)}</select></label>${AMT}
          <label>Comment<select name="via">${opt([['ESPECES', 'En espèces'], ['WAVE', 'Par Wave / mobile money'], ...(i ? [['DU', 'Pas encore payé (à crédit)']] : []), ['GRATUIT', i ? 'Offert (aucun argent reçu)' : 'Simple correction (aucun argent remis)']])}</select></label>${NOTE}`, (v) => io.post('/compta/pay', { ...v, dir: k }));
      } else open(`<h3>Autre opération</h3><label>Quoi<select name="kind">${opt([['retrait', 'Je prends de l\'argent pour moi'], ['apport', 'J\'ajoute de l\'argent'], ['transfert', 'Je passe l\'argent de Wave aux espèces, ou l\'inverse']])}</select></label>${AMT}<label>Depuis / vers<select name="place">${opt([['cash', 'Espèces'], ['momo', 'Wave / mobile money']])}</select></label><p class="m">Pour un transfert : choisis d'où l'argent <b>part</b>.</p>${DATE()}${NOTE}`, (v) => io.post('/compta/entry', v));
    }
    function personSheet(p) {
      const l = (t, n, s) => (n ? row(t, s, F(n)) : '');
      open(`<h3>${E(p.name)}</h3><p class="m">${p.is_manager ? 'Gérant de la zone' : p.parent ? 'Vendeur de ' + E(p.parent) : 'Vendeur'} · commission ${String(p.pct).replace('.', ',')} %</p>
        <div class="c"><b>Argent qu'il a reçu</b>${l('Des clients', p.collected, p.n + ' vente(s)')}${l('De son équipe', p.team_in, 'recharges de ses vendeurs')}${l('De toi', p.paid_out)}${p.collected || p.team_in || p.paid_out ? '' : '<p class="m">Rien sur cette période.</p>'}</div>
        <div class="c"><b>Argent qu'il t'a versé</b>${l('Recharges de son solde', p.paid_in)}${l('Codes payés par Wave', p.wave_paid)}${l('Dépenses avancées pour toi', p.advanced)}${p.paid_in || p.wave_paid || p.advanced ? '' : '<p class="m">Rien sur cette période.</p>'}</div>
        <div class="c"><b>Ses commissions</b>${l('Sur ses ventes', p.own, 'déjà chez lui : tu ne les lui dois pas' + (p.own_wave ? ` (dont ${F(p.own_wave)} sur ses codes payés par Wave)` : ''))}${l('Sur les ventes de la zone', p.zone, 'ajoutées à son solde')}${l('Sur son équipe', p.team, 'ajoutées à son solde')}${l('Clients apportés', p.apport, 'ajoutées à son solde')}${row('<b>Total gagné</b>', '', F(p.own + p.shares))}</div>
        <div class="c"><b>Où vous en êtes aujourd'hui</b>${row('Son solde', p.balance < 0 ? 'il te doit cet argent' : 'son avance et ses commissions, chez toi', F(p.balance), null, p.balance < 0 ? 'c-out' : '')}${p.unpaid ? row('Recharges à crédit', 'il doit encore te les payer', F(p.unpaid), null, 'c-out') : ''}</div>
        <div class="g"><button class="act p" type="button" data-pi>Il m'a versé</button><button class="act p" type="button" data-po>Je l'ai payé</button></div>`);
      dlg.querySelector('[data-pi]').onclick = () => act('in', p.id); dlg.querySelector('[data-po]').onclick = () => act('out', p.id);
    }
    function detail(x) {
      const l = line(x);
      if (x.type === 'vente') {
        const parts = [...(x.own && l.seller ? [[who(x), 'sa commission, gardée en encaissant', x.own]] : []), ...(x.shares || []).map((y) => [E(y.name) + (y.mgr ? ' (gérant)' : ''), 'commission ajoutée à son solde', y.amount])];
        return open(`<h3>${l.t}</h3><p class="m">${D(x.ts)}${x.code ? ' · code ' + E(x.code) : ''}</p><p class="m">${l.s}</p><div class="c"><b>Où va l'argent</b>${row('Payé par le client', '', F(x.amount))}${parts.map(([a, b, n]) => row(a, b, F(n))).join('')}${x.fee ? row('Frais de l\'opérateur', 'estimés', F(x.fee)) : ''}${row('<b>Toi</b>', x.kind === 'seller' ? 'pris sur son solde' : x.kind === 'sellwave' ? `il t'a payé ${F(x.due)} par Wave` : '', F(l.admin), null, 'c-in')}</div>`);
      }
      if (x.type === 'versement') {
        if (x.via === 'INTERNE' || (x.label || '').startsWith('Surplus Wave')) return open(`<h3>${l.t}</h3><p class="m">${D(x.ts)} · ${l.s}</p><div class="big">${l.v}</div>`);
        const o = [['ESPECES', 'En espèces'], ['WAVE', 'Par Wave / mobile money'], ...(x.amount > 0 ? [['DU', 'Pas encore payé (à crédit)']] : []), ['GRATUIT', 'Aucun argent remis']];
        open(`<h3>${l.t}</h3><p class="m">${D(x.ts)}${x.label ? ' · ' + E(x.label) : ''}</p><div class="big">${F(Math.abs(x.amount))}</div><label>Comment l'argent a été remis<select name="via">${opt(o)}</select></label>`, (v) => io.post('/compta/move/' + x.move_id, v));
        if (x.via) dlg.querySelector('[name=via]').value = x.via; return;
      }
      open(`<h3>${l.t}</h3><p class="m">${D(x.ts)} · ${l.s}</p><div class="big">${l.v}</div>${x.cancelled_at ? '' : '<button class="lk c-out" type="button" data-cancel>Annuler cette opération (erreur de saisie)</button>'}`);
      const c = dlg.querySelector('[data-cancel]'); let armed = false;
      if (c) c.onclick = async () => { if (!armed) { armed = true; c.textContent = 'Toucher encore pour confirmer l\'annulation'; return; } c.disabled = true; try { await io.post(`/compta/entry/${x.id}/cancel`, {}); dlg.close(); await load(); } catch (e) { c.disabled = false; dlg.querySelector('[data-e]').textContent = e.message; } };
    }
    async function csv() {
      const r = await io.get(`/compta/journal?${qs()}&t=${st.t}&limit=5000`), q = (v) => { let s = String(v ?? '').replace(/<[^>]*>/g, ''); if (/^[=+@\t]/.test(s) || /^-(?!\d+$)/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
      const un = (s) => { const t = document.createElement('textarea'); t.innerHTML = s; return t.value; };
      const out = ['date;operation;detail;montant;frais;commissions;part_administrateur', ...r.rows.map((x) => { const l = line(x), sale = x.type === 'vente', a = ['depense', 'retrait'].includes(x.kind) && x.type === 'compta' ? -x.amount : x.amount;
        return [new Date(x.ts).toLocaleString('fr-FR').slice(0, 16), un(l.t), un(l.s.replace(/<[^>]*>/g, '')), a, sale ? x.fee : '', sale ? x.amount - x.fee - l.admin : '', sale ? l.admin : ''].map(q).join(';'); })];
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + out.join('\r\n')], { type: 'text/csv;charset=utf-8' })); a.download = `comptabilite-${st.p === 'custom' ? st.from + '_' + st.to : st.p}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    root.addEventListener('click', async (ev) => {
      const b = ev.target.closest('button'); if (!b || dlg.contains(b)) return; const s = b.dataset;
      try {
        if (s.p) { st.p = s.p; st.limit = 60; if (s.p === 'custom' && !st.from) { st.to = today(); st.from = st.to.slice(0, 8) + '01'; $('[data-from]').value = st.from; $('[data-to]').value = st.to; } per(); await load(); }
        else if (s.t) { const jump = !b.closest('[data-jt]'); st.t = s.t; st.limit = 60; if (jump) { st.p = 'all'; per(); await load(); $('[data-jt]').scrollIntoView({ behavior: 'smooth' }); } else await journal(); }
        else if ('more' in s) { st.limit += 100; await journal(); }
        else if ('csv' in s) await csv();
        else if ('again' in s) await load();
        else if (s.do) act(s.do);
        else if (s.who) personSheet(d.people.find((p) => String(p.id) === s.who));
        else if (s.l) detail(J[+s.l]);
        else if (s.count) open(`<h3>${PL[s.count]} : j'ai compté</h3><p class="m">Le calcul donne ${F(d.places[s.count])}. Écris ce que tu as vraiment : la différence est notée dans le journal.</p><label>Montant réel (F)<input name="real" type="number" inputmode="numeric" min="0"></label>${NOTE}`, (v) => io.post('/compta/count', { ...v, place: s.count }));
        else if ('fees' in s) open(`<h3>Frais des opérateurs</h3><p class="m">Ce que l'opérateur retient sur l'argent reçu. Regarde ton contrat ou un reçu Wave Business.</p><label>Sans frais jusqu'à (F reçus par jour)<input name="free" inputmode="numeric" value="${d.fees.free}"></label><p class="m">Au-delà, le pourcentage est pris seulement sur ce qui dépasse. Wave et les autres opérateurs sont comptés à part. Mets 0 si les frais commencent dès le premier franc.</p><label>Wave (%)<input name="wave" inputmode="decimal" value="${String(d.fees.wave).replace('.', ',')}"></label><label>Orange, MTN, Moov, en ligne (%)<input name="other" inputmode="decimal" value="${String(d.fees.other).replace('.', ',')}"></label>`, (v) => io.post('/compta/fees', v));
      } catch (e) { if (e.message !== '401') open(`<h3>Impossible</h3><p>${E(e.message)}</p>`); }
    });
    for (const k of ['from', 'to']) { $(`[data-${k}]`).value = st[k]; $(`[data-${k}]`).onchange = (e) => { st[k] = e.target.value; if (st.from && st.to) load(); }; }
    per(); await load();
  }

  // ---- Le gérant : sa propre comptabilité (consultation seule)
  async function mountMe(el, io) {
    css(); if (['depenses', 'autres'].includes(st.t)) st.t = 'tout';
    const root = document.createElement('div'); root.className = 'cpt';
    root.innerHTML = '<div class="chips" data-per></div><div data-dates hidden class="g" style="margin-bottom:10px"><label class="m">Du <input type="date" data-from></label><label class="m">Au <input type="date" data-to></label></div><div data-body><p class="m">Calcul…</p></div><h4>Journal de mon argent</h4><div class="chips" data-jt></div><div class="c" data-j><p class="m">Chargement…</p></div>';
    el.appendChild(root);
    const $ = (s) => root.querySelector(s); let seq = 0;
    const qs = () => `p=${st.p}` + (st.p === 'custom' ? `&from=${st.from}&to=${st.to}` : '');
    const chips = () => {
      $('[data-per]').innerHTML = PER.map(([k, l]) => `<button type="button" data-p="${k}" class="${st.p === k ? 'on' : ''}">${l}</button>`).join(''); $('[data-dates]').hidden = st.p !== 'custom';
      $('[data-jt]').innerHTML = [['tout', 'Tout'], ['ventes', 'Mes ventes'], ['commissions', 'Commissions ajoutées'], ['versements', 'Versements']].map(([k, l]) => `<button type="button" data-t="${k}" class="${st.t === k ? 'on' : ''}">${l}</button>`).join('');
    };
    const vt = (n) => `${n} vente${n > 1 ? 's' : ''}`;
    function draw(d) {
      const s = d.sales, bn = s.n - s.wave_n, bc = s.collected - s.wave_collected, bo = s.own - s.wave_own, w = (n) => (d.gains ? 100 * n / d.gains : 0);
      const sub = d.balance < 0 ? '<span class="c-out">Tu dois cet argent à l\'administrateur.</span>' : d.balance ? 'Cet argent est à toi, chez l\'administrateur : il sert à vendre des codes, ou il te le paie.' : 'Rien à régler.';
      $('[data-body]').innerHTML = `
        ${d.nostock ? `<div class="c al"><b>${F(d.nostock)} payés sans code reçu</b><div class="m">Tu as payé un code par Wave mais il n'a pas été livré : préviens l'administrateur.</div></div>` : ''}
        <h4>Ce que j'ai gagné</h4>
        <div class="c"><div class="m">Mes commissions sur la période</div><div class="big">${F(d.gains)}</div><div style="margin-top:8px">
          ${row('<b>Déjà chez moi</b>', `gardées sur mes ${vt(s.n)} : sur mon Wave ou en espèces`, F(d.kept), w(d.kept))}
          ${row('<b>Ajoutées à mon solde</b>', 'chez l\'administrateur', F(d.added), w(d.added))}</div></div>
        <div class="c"><b>D'où elles viennent</b>
          ${s.wave_n ? row('Mes codes payés par Wave', `${vt(s.wave_n)} · gardées`, F(s.wave_own)) : ''}${bn ? row('Mes codes payés avec mon solde', `${vt(bn)} · gardées`, F(bo)) : ''}
          ${d.zone.n ? row('Ventes de la zone', `${vt(d.zone.n)} en ligne, au comptoir ou en ticket · sur mon solde`, F(d.zone.amount)) : ''}${d.team.n ? row('Ventes de mon équipe', `${vt(d.team.n)} · sur mon solde`, F(d.team.amount)) : ''}${d.apport.n ? row('Clients apportés', `${vt(d.apport.n)} · sur mon solde`, F(d.apport.amount)) : ''}
          ${d.gains ? '' : '<p class="m">Aucune commission sur cette période.</p>'}</div>
        <h4>Mon solde aujourd'hui</h4>
        <div class="c"><div class="big ${d.balance < 0 ? 'c-out' : ''}">${F(d.balance)}</div><div class="m">${sub}</div>${d.unpaid ? row('Recharges à crédit', 'je dois encore les payer', F(d.unpaid), null, 'c-out') : ''}</div>
        <h4>L'argent passé entre mes mains</h4>
        <div class="c">${s.wave_n ? row('Reçu des clients', `${vt(s.wave_n)}, codes payés par Wave`, S(s.wave_collected), null, 'c-in') : ''}${bn ? row('Reçu des clients', `${vt(bn)}, codes payés avec mon solde`, S(bc), null, 'c-in') : ''}
          ${d.team_in ? row('Reçu de mon équipe', 'recharges de leur solde', S(d.team_in), null, d.team_in < 0 ? 'c-out' : 'c-in') : ''}${d.paid_out ? row('Reçu de l\'administrateur', 'commissions payées', S(d.paid_out), null, 'c-in') : ''}
          ${s.wave_paid ? row('Payé à l\'administrateur', 'codes payés par Wave', F(-s.wave_paid), null, 'c-out') : ''}${d.paid_in ? row('Versé à l\'administrateur', 'recharges de mon solde', F(-d.paid_in), null, 'c-out') : ''}${d.advanced ? row('Dépenses avancées', 'rendues sur mon solde', S(-d.advanced), null, d.advanced > 0 ? 'c-out' : 'c-in') : ''}
          ${row(d.hand < 0 ? '<b>Sorti de ma poche</b>' : '<b>Resté chez moi</b>', 'Wave et espèces ensemble, avant mes dépenses personnelles', F(Math.abs(d.hand)))}</div>
        <p class="m">Exemple : un client te donne 1 000 F, tu paies ${F(1000 - Math.round(10 * d.pct))} par Wave. Ta commission de ${F(Math.round(10 * d.pct))} est déjà chez toi : elle n'est pas ajoutée à ton solde.</p>`;
    }
    function line(x) {
      const n = E(x.label || '');
      if (x.kind === 'vente') return [`Ma vente · ${n || 'forfait'}`, `client ${F(x.amount)} · ${x.due != null ? `payé ${F(x.due)} par Wave` : `${F(x.amount - x.own)} pris sur mon solde`}${x.code ? ' · code ' + E(x.code) : ''}${x.status !== 'success' ? ' · <b class="c-out">sans code reçu</b>' : ' · commission gardée'}`, x.status === 'success' ? S(x.own) : F(-x.due), x.status === 'success' ? 'c-in' : 'c-out'];
      if (['zone', 'commission', 'apport'].includes(x.kind)) return [{ zone: 'Commission sur la zone', commission: 'Commission de mon équipe', apport: 'Client apporté' }[x.kind], `${n}${x.sale ? ' · vente de ' + F(x.sale) : ''} · ajoutée à mon solde`, S(x.amount), 'c-in'];
      if (['transfert', 'reprise'].includes(x.kind)) return [x.kind === 'transfert' ? 'Solde donné à mon équipe' : 'Solde repris à mon équipe', n, S(x.amount), ''];
      if (x.via === 'AVANCE') return [x.amount > 0 ? 'Dépense avancée' : 'Dépense annulée', n.replace(/^Dépense avancée (: )?/, '') + ' · sur mon solde', S(x.amount), ''];
      return [x.amount > 0 ? 'Recharge de mon solde' : 'Payé par l\'administrateur', [x.via ? VIA[x.via] : '', n].filter(Boolean).join(' · '), F(Math.abs(x.amount)), ''];
    }
    async function journal(my) {
      const r = await io.get(`/compta/journal?${qs()}&t=${st.t}&limit=${st.limit}`); if (my !== seq || !root.isConnected) return;
      $('[data-j]').innerHTML = (r.rows.map((x) => { const [t, s, v, c] = line(x); return row(t, `${D(x.ts)}${s ? ' · ' + s : ''}`, v, null, c); }).join('') || '<p class="m">Aucun mouvement sur cette période.</p>') + (r.more ? '<button class="lk" type="button" data-more>Voir plus</button>' : '');
    }
    async function load(only) {
      const my = ++seq; chips();
      try { if (!only) { const d = await io.get('/compta?' + qs()); if (my !== seq || !root.isConnected) return; draw(d); } await journal(my); }
      catch (e) { if (my === seq && e.message !== '401') { $('[data-body]').innerHTML = `<div class="c al">${E(e.message)}</div><button class="act" data-again type="button" style="width:100%">Réessayer</button>`; $('[data-j]').innerHTML = ''; } }
    }
    root.addEventListener('click', (ev) => {
      const b = ev.target.closest('button'); if (!b) return; const s = b.dataset;
      if (s.p) { st.p = s.p; st.limit = 60; if (s.p === 'custom' && !st.from) { st.to = new Date().toLocaleDateString('en-CA'); st.from = st.to.slice(0, 8) + '01'; $('[data-from]').value = st.from; $('[data-to]').value = st.to; } load(); }
      else if (s.t) { st.t = s.t; st.limit = 60; load(true); } else if ('more' in s) { st.limit += 100; load(true); } else if ('again' in s) load();
    });
    for (const k of ['from', 'to']) { $(`[data-${k}]`).value = st[k]; $(`[data-${k}]`).onchange = (e) => { st[k] = e.target.value; if (st.from && st.to) load(); }; }
    await load();
  }
  window.Compta = { mount, mountMe };
})();
