# =====================================================================
#  06 - SECURITE + CHARGE (300 a 400 clients en meme temps)
#  A coller dans Winbox > New Terminal, AVEC « Safe Mode » active
#  (bouton Safe Mode en haut a gauche de Winbox). Si tu perds la main,
#  le routeur annule tout tout seul. Quand tout va bien : re-clique Safe Mode.
#  Aucun mot de passe dans ce fichier. On peut le relancer sans danger.
# =====================================================================

# ---------- 1. Plage 10.10.0.2 -> .49 : fin du passage gratuit par adresse IP ----------
# Avant : toute machine qui se mettait une IP fixe entre .2 et .49 avait internet sans code.
# Maintenant : seul l'equipement qui est REELLEMENT a cette adresse (son adresse MAC) passe,
# et seulement avec cette adresse (MAC + IP ensemble).
:foreach b in=[/ip hotspot ip-binding find where comment="Equipement reseau"] do={
  :local ip [/ip hotspot ip-binding get $b address]
  :do { /ping $ip count=1 interval=200ms } on-error={}
  :local mac ""
  :do { :set mac [/ip arp get [find address=$ip] mac-address] } on-error={}
  :if ([:len $mac] > 0) do={
    :if ([:len [/ip hotspot ip-binding find where mac-address=$mac address=$ip]] = 0) do={
      /ip hotspot ip-binding add mac-address=$mac address=$ip type=bypassed comment=("Equipement " . $ip)
      :put ("garde : " . $ip . " = " . $mac)
    }
  }
  /ip hotspot ip-binding remove $b
}
:put "Plage IP gratuite fermee. Verifie la liste ci-dessus : chaque ligne doit etre un point d'acces / antenne."

# ---------- 2. Anti tunnel DNS (internet gratuit cache dans le DNS) ----------
# Un telephone normal fait quelques requetes DNS par seconde ; un tunnel en fait des centaines.
:if ([:len [/ip firewall raw find comment="wz-dns-limit"]] = 0) do={
  :do {
    /ip firewall raw add chain=prerouting in-interface=HOTSPOT protocol=udp dst-port=53 dst-limit=30,120,src-address/1m action=accept comment="wz-dns-limit"
    /ip firewall raw add chain=prerouting in-interface=HOTSPOT protocol=udp dst-port=53 action=drop comment="wz-dns-drop"
  } on-error={ :put "Anti tunnel DNS : non applique (envoie-moi ce message)" }
}

# ---------- 3. Clients isoles entre eux sur le Wi-Fi du routeur ----------
:do { /interface wifi set [find] datapath.client-isolation=yes } on-error={}
:do { /interface wireless set [find] default-forwarding=no } on-error={}
# Sur chaque TP-Link : active « AP Isolation » / « Isolation des clients » dans le Wi-Fi.

# ---------- 4. IPv6 coupe (le portail ne controle que l'IPv4) ----------
:do { /ipv6 settings set disable-ipv6=yes } on-error={}

# ---------- 5. Walled garden : WhatsApp ne passe plus sans code ----------
# (le bouton WhatsApp du portail active d'abord l'essai gratuit : il n'en a plus besoin)
/ip hotspot walled-garden ip remove [find where dst-host="wa.me"]
/ip hotspot walled-garden ip remove [find where dst-host="api.whatsapp.com"]

# ---------- 6. Winbox / API / SSH : seulement depuis TON PC ----------
# Le PC connecte en ce moment a Winbox (par adresse IP) est ajoute a la liste « wz-admin »
# et son adresse est figee (bail DHCP statique). Les clients du Wi-Fi ne voient plus ces ports.
# Secours : Winbox par adresse MAC marche toujours depuis un cable branche au routeur.
{
  :local nadm 0
  :foreach u in=[/user active find where via="winbox"] do={
    :local a [:tostr [/user active get $u address]]
    :if ([:typeof [:toip $a]] = "ip") do={
      :if ([:len [/ip firewall address-list find list=wz-admin address=$a]] = 0) do={ /ip firewall address-list add list=wz-admin address=$a comment="PC du gerant" }
      :do { /ip dhcp-server lease make-static [/ip dhcp-server lease find address=$a dynamic=yes] } on-error={}
      :set nadm ($nadm + 1)
    }
  }
  :do {
    :foreach w in=[/interface wireguard find] do={
      :foreach x in=[/ip address find interface=[/interface wireguard get $w name]] do={
        :local ad [/ip address get $x address]
        :local net ([:tostr [/ip address get $x network]] . [:pick $ad [:find $ad "/"] [:len $ad]])
        :if ([:len [/ip firewall address-list find list=wz-admin address=$net]] = 0) do={ /ip firewall address-list add list=wz-admin address=$net comment="VPN WireGuard" }
      }
    }
  } on-error={}
  :if ($nadm > 0) do={
    :if ([:len [/ip firewall filter find comment="wz-admin-only"]] = 0) do={
      /ip firewall filter add chain=input protocol=tcp dst-port=8291,8728,8729,2222,22,21,23 src-address-list=!wz-admin action=drop comment="wz-admin-only"
    }
    :put "Winbox/API/SSH : reserves au PC du gerant (+ VPN)."
  } else={
    :put "ATTENTION : connecte-toi a Winbox par ADRESSE IP (pas par MAC) puis relance ce fichier pour proteger Winbox."
  }
}

# ---------- 7. Charge : 300 a 400 clients ----------
# DNS : plus de requetes en parallele, cache plus grand
/ip dns set max-concurrent-queries=1000 max-concurrent-tcp-sessions=50 cache-size=16384KiB
# Suivi des connexions : on libere plus vite les connexions mortes (moins de memoire, moins de CPU)
/ip firewall connection tracking set tcp-established-timeout=1h udp-stream-timeout=2m
# Files PCQ : assez de place pour 400 clients (evite les coupures quand tout le monde telecharge)
:do { /queue type set [find name=pcq-down] pcq-limit=100KiB pcq-total-limit=16000KiB } on-error={}
:do { /queue type set [find name=pcq-up] pcq-limit=100KiB pcq-total-limit=8000KiB } on-error={}
# Le portail : un client inactif 5 min libere sa place
:do { /ip hotspot set [find] idle-timeout=5m keepalive-timeout=4m } on-error={}

:log info "06-securite-et-charge : applique"
:put "Termine. Si tout marche (portail, paiement, Winbox) : clique Safe Mode pour valider."
