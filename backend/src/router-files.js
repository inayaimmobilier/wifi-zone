// Fichiers à installer sur le MikroTik d'une zone, générés depuis le tableau de bord.
const fs = require('fs');
const path = require('path');

// Script de synchronisation (même contenu que mikrotik/02-sync-tickets.rsc, adresse déjà remplie)
function syncScript(syncUrl, zoneName) {
  return `# =====================================================================
#  SYNCHRO DES TICKETS — zone « ${zoneName.replace(/[\r\n]/g, ' ')} »
#  Fichier généré par le tableau de bord. Il contient le jeton SECRET du
#  routeur : importe-le, puis supprime-le de Files. Ne le partage pas.
#    /import file-name=sync-zone.rsc
#    /file remove [find name="sync-zone.rsc"]
# =====================================================================

:global SYNCURL "${syncUrl}"

:do { /certificate settings set builtin-trust-anchors=trusted } on-error={}
:do { /system scheduler remove [find name=sync-tickets] } on-error={}
:do { /system script remove [find name=sync-tickets] } on-error={}

/system script add name=sync-tickets comment=$SYNCURL policy=ftp,read,write,test,policy source={
  :local url [/system script get [find name="sync-tickets"] comment]
  :local ok true
  :do { /file remove [find name="sync.rsc"] } on-error={}
  :onerror err in={
    /tool fetch url=$url mode=https check-certificate=yes dst-path=sync.rsc output=file
  } do={
    :set ok false
    :log warning ("sync-tickets : telechargement impossible : " . $err)
  }
  :if ($ok) do={
    :delay 1s
    :if ([:len [/file find name="sync.rsc"]] > 0) do={
      :onerror err in={ /import file-name=sync.rsc verbose=no } do={
        :log warning ("sync-tickets : import impossible : " . $err)
      }
      :do { /file remove [find name="sync.rsc"] } on-error={}
    }
  }
}

/system scheduler add name=sync-tickets interval=2m on-event=sync-tickets start-time=startup policy=ftp,read,write,test,policy
/system script run sync-tickets
:log info "sync-tickets installe. Verifie : /ip hotspot user print count-only"
`;
}

// Portail captif (hotspot/login.html) personnalisé pour une zone
const TEMPLATE = path.join(__dirname, '..', 'portal', 'login.html');
function portalPage(site, zone) {
  const cfg = {
    site, zone: zone.id, name: zone.name, locality: zone.locality || '',
    phone: zone.support_phone || '', dial: zone.dial_code || '225',
  };
  // JSON sûr dans une balise <script> et sans « $( » (syntaxe réservée du hotspot MikroTik)
  const json = JSON.stringify(cfg).replace(/</g, '\\u003c').replace(/\$/g, '\\u0024');
  return fs.readFileSync(TEMPLATE, 'utf8').replace('/*__CONFIG__*/null', json);
}

module.exports = { syncScript, portalPage };
