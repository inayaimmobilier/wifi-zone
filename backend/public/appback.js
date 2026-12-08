// Mon Wi-Fi (application Android) : bouton retour du téléphone.
// Sans ce gestionnaire, Android fait « page précédente », qui recharge l'ancienne page depuis
// internet : au moindre creux de réseau, l'écran « Pas de connexion » s'affiche et reste dans l'historique.
// Ici : on ferme la fenêtre ouverte, on revient à l'accueil, puis on met l'application en arrière-plan.
(function () {
  var C = window.Capacitor, A = C && C.Plugins && C.Plugins.App;
  if (!A || !A.addListener || !(C.isNativePlatform && C.isNativePlatform())) return;
  var home = /^\/client\/?(index\.html)?$/.test(location.pathname);
  if (!home) { try { if (!localStorage.getItem('mwApp') && !localStorage.getItem('mwToken')) return; } catch (e) { return; } }
  window.mwHome = function () { location.replace('/client/'); };
  A.addListener('backButton', function () {
    if (typeof window.mwBack === 'function' && window.mwBack()) return;   // fenêtre ou onglet fermé
    if (!home) { location.replace('/client/'); return; }                  // sous-page → accueil, sans recharger l'historique
    var out = function () { try { A.exitApp(); } catch (e) {} };
    try { var p = A.minimizeApp && A.minimizeApp(); if (p && p.catch) p.catch(out); else if (!p) out(); } catch (e) { out(); }
  });
})();
