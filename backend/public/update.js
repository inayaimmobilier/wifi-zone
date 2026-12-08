/* Mises à jour des applications Android (WiFi Pro, Mon Wi-Fi).
   Les écrans viennent toujours du serveur : ils sont à jour à chaque ouverture, sans rien installer.
   Seule la « coquille » Android (APK) demande une installation : au démarrage (et au retour dans l'application),
   on compare sa version à /versions.json et on propose « Mettre à jour » (Android impose de confirmer l'installation).
   Usage : <script src="/update.js" data-app="monwifi"></script> */
(function () {
  'use strict';
  var me = document.currentScript, APP = me && me.getAttribute('data-app');
  var cap = window.Capacitor, plug = cap && cap.Plugins && cap.Plugins.App;
  if (!APP || !plug || !plug.getInfo || !(cap.getPlatform && cap.getPlatform() === 'android')) return;
  var busy = false, KEY = 'upd-later:' + APP;
  function check() {
    if (busy) return; busy = true;
    Promise.all([plug.getInfo(), fetch('/versions.json', { cache: 'no-store' }).then(function (r) { return r.json(); })])
      .then(function (x) {
        var info = x[0], v = x[1] && x[1][APP], have = parseInt(info.build, 10) || 0;
        if (!v || have >= v.code) return;
        var later = parseInt(localStorage.getItem(KEY + ':' + v.code) || '0', 10);
        if (!v.force && Date.now() - later < 20 * 3600e3) return;   // « Plus tard » : on redemande le lendemain
        show(v, have);
      }).catch(function () {}).then(function () { busy = false; });
  }
  function show(v, have) {
    if (document.getElementById('wz-upd')) return;
    // ai : l'application télécharge puis ouvre elle-même l'écran « Installer » ; dl : elle télécharge (notification) ;
    // plus ancienne : elle ne sait que passer la main au navigateur, qui prend le fichier sur le routeur de la zone
    // (le navigateur n'a pas accès au serveur sans forfait, le routeur si).
    var mode = have >= (v.ai || 1e9) ? 'ai' : have >= (v.dl || 1e9) ? 'dl' : 'lan';
    var url = mode === 'lan' ? v.lan : location.origin + v.apk + '?v=' + v.code;
    var file = APP === 'monwifi' ? 'Mon Wi-Fi' : 'WiFi Pro';
    var hint = mode === 'ai' ? 'Touche « Mettre à jour » : la mise à jour se télécharge, puis Android te demande de confirmer l’installation. Tes données restent.'
      : mode === 'dl' ? 'Touche « Mettre à jour », puis ouvre la notification de téléchargement et touche <b>Installer</b>. Tes données restent.'
      : 'Reste connecté au Wi-Fi de la zone et touche « Mettre à jour ». Ouvre ensuite le fichier téléchargé et touche <b>Installer</b>. C’est la dernière fois : les prochaines mises à jour s’installeront depuis l’application.';
    var after = mode === 'ai' ? '⬇ Téléchargement en cours… L’écran d’installation va s’ouvrir. Si Android le demande, autorise « ' + file + ' » à installer ses mises à jour, puis reviens ici.'
      : mode === 'dl' ? '⬇ Téléchargement lancé : ouvre la notification « ' + file + ' », puis touche <b>Installer</b>.'
      : '⬇ Ouvre le fichier téléchargé (notification ou dossier Téléchargements), puis touche <b>Installer</b>. Si le navigateur avertit que le fichier peut être dangereux, touche « Télécharger quand même » : c’est la mise à jour officielle.';
    var bg = document.createElement('div');
    bg.id = 'wz-upd';
    bg.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.5);display:flex;align-items:flex-end;justify-content:center;font-family:system-ui,-apple-system,Roboto,sans-serif';
    bg.innerHTML = '<div style="background:#fff;color:#14211c;width:100%;max-width:520px;border-radius:24px 24px 0 0;padding:22px 20px calc(env(safe-area-inset-bottom) + 20px);box-shadow:0 -10px 40px rgba(0,0,0,.25)">' +
      '<div style="width:56px;height:56px;border-radius:18px;background:linear-gradient(135deg,#18876C,#0E5A49);display:grid;place-items:center;color:#fff;font-size:28px;margin:0 auto 12px">⬆</div>' +
      '<h3 style="margin:0 0 6px;text-align:center;font-size:20px">Nouvelle version ' + esc(v.name) + '</h3>' +
      '<p style="margin:0 0 6px;text-align:center;color:#5b655f;font-size:14.5px;line-height:1.45">' + esc(v.notes || 'Une mise à jour de l’application est disponible.') + '</p>' +
      '<p id="wz-upd-h" style="margin:0 0 14px;text-align:center;color:#5b655f;font-size:13px;line-height:1.45">' + hint + '</p>' +
      '<div id="wz-upd-bar" style="display:none;margin:0 0 14px"><div style="height:10px;border-radius:99px;background:#E3EEEA;overflow:hidden"><div id="wz-upd-fill" style="height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#18876C,#0E5A49);transition:width .3s"></div></div>' +
        '<div id="wz-upd-pct" style="display:flex;justify-content:space-between;font-size:12.5px;color:#5b655f;margin-top:6px;font-weight:600"><span id="wz-upd-l">Préparation…</span><span id="wz-upd-r"></span></div></div>' +
      '<style>@keyframes wzind{0%{margin-left:-40%}100%{margin-left:100%}}</style>' +
      '<a id="wz-upd-go" href="' + esc(url) + '" style="display:block;text-align:center;text-decoration:none;background:#126B57;color:#fff;font-weight:800;font-size:17px;padding:15px;border-radius:14px">Mettre à jour</a>' +
      (mode === 'lan' && v.ext ? '<a id="wz-upd-ext" href="' + esc(v.ext) + '" style="display:block;text-align:center;margin-top:10px;color:#126B57;font-weight:700;font-size:13.5px;text-decoration:none">Pas sur le Wi-Fi de la zone ? Télécharger avec tes données mobiles</a>' : '') +
      (v.force ? '' : '<button id="wz-upd-no" type="button" style="display:block;width:100%;margin-top:8px;background:none;border:0;color:#5b655f;font-weight:700;font-size:15px;padding:12px">Plus tard</button>') +
      '</div>';
    document.body.appendChild(bg);
    var go = document.getElementById('wz-upd-go');
    go.onclick = function () {
      document.getElementById('wz-upd-h').innerHTML = after;
      progress(mode, go, v);
    };
    var no = document.getElementById('wz-upd-no');
    if (no) no.onclick = function () { try { localStorage.setItem(KEY + ':' + v.code, String(Date.now())); } catch (e) {} bg.remove(); };
  }
  // Barre de progression : vraie progression quand l'application sait la donner (1.3 et plus), sinon barre animée
  function progress(mode, go, v) {
    var bar = document.getElementById('wz-upd-bar'), fill = document.getElementById('wz-upd-fill'),
      l = document.getElementById('wz-upd-l'), r = document.getElementById('wz-upd-r'), P = cap.Plugins && cap.Plugins.WZUpdate;
    bar.style.display = 'block';
    go.style.opacity = '.55'; go.style.pointerEvents = 'none'; go.textContent = 'Téléchargement…';
    function indet(txt) { fill.style.width = '40%'; fill.style.animation = 'wzind 1.3s linear infinite'; l.textContent = txt; r.textContent = ''; }
    function again() { go.style.opacity = ''; go.style.pointerEvents = ''; go.textContent = 'Réessayer'; }
    if (mode !== 'ai' || !P || !P.progress) {
      // ancienne application : elle ne sait pas suivre le téléchargement (c'est Android qui le fait, dans la notification)
      indet(mode === 'lan' ? 'Téléchargement dans le navigateur…' : 'Téléchargement en cours…');
      setTimeout(function () {
        fill.style.animation = ''; fill.style.width = '100%'; l.textContent = 'Fichier envoyé au téléchargement'; r.textContent = '';
        var h = document.getElementById('wz-upd-h');
        h.innerHTML = '<b>Ensuite :</b> descends la barre de notifications et touche <b>« ' + (APP === 'monwifi' ? 'MonWiFi' : 'WiFiPro') + '.apk »</b>, puis <b>Installer</b>.<br>' +
          'Pas de notification ? Ouvre l’application <b>Fichiers</b> → <b>Téléchargements</b> et touche le fichier <b>le plus récent</b>.' +
          (v && v.ext ? '<br><a id="wz-upd-ext2" href="' + esc(v.ext) + '" style="display:inline-block;margin-top:8px;color:#126B57;font-weight:800;text-decoration:none">Ça ne marche pas ? Télécharger avec le navigateur</a>' : '');
        again(); go.textContent = 'Télécharger à nouveau';
      }, 12000);
      return;
    }
    var mo = function (b) { return (b / 1048576).toFixed(1).replace('.', ',') + ' Mo'; }, t0 = Date.now();
    (function tick() {
      P.progress().then(function (x) {
        if (x.state === 'failed') { fill.style.width = '0'; l.textContent = 'Téléchargement interrompu : vérifie le Wi-Fi.'; again(); return; }
        if (x.state === 'done' || x.state === 'installing') {
          fill.style.animation = ''; fill.style.width = '100%'; l.textContent = 'Téléchargé ✓ ouverture de l’installation…'; r.textContent = '100 %';
          setTimeout(again, 8000); go.textContent = 'Réinstaller'; return;
        }
        if (x.total > 0) {
          var p = Math.min(100, Math.round(x.done * 100 / x.total));
          fill.style.animation = ''; fill.style.width = p + '%'; l.textContent = mo(x.done) + ' / ' + mo(x.total); r.textContent = p + ' %';
        } else indet(x.state === 'paused' ? 'En attente du réseau…' : 'Démarrage du téléchargement…');
        if (Date.now() - t0 < 15 * 60e3) setTimeout(tick, 350);
      }).catch(function () { indet('Téléchargement en cours…'); });
    })();
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check); else check();
  document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
})();
