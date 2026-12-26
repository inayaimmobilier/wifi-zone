package com.wavewifi.wifipro;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/* Wi-Fi de la zone sans forfait : le Wi-Fi n'a pas internet, mais le routeur laisse passer notre serveur (walled garden).
   Android, lui, envoie alors l'application par les données mobiles (souvent sans crédit) : « Pas de connexion ».
   Ici : dès qu'un Wi-Fi sans internet répond à notre serveur, l'application passe par ce Wi-Fi.
   Quand le Wi-Fi a internet (forfait actif, box), ou quand il ne répond pas, Android choisit lui-même comme d'habitude.
   Tant qu'un Wi-Fi sans internet est là, on réessaie sans abandonner ; et si le serveur ne répond plus par ce Wi-Fi,
   on rend la main à Android. Un seul exemplaire pour toute l'application : il reste actif quand l'écran est fermé
   (alertes de vente), pour ne jamais rester accroché à un Wi-Fi disparu. */
final class WifiZone {
    static final String HEALTH = "https://smartconnection.app/api/health";
    private static final String INTERNET = "https://www.gstatic.com/generate_204";

    interface Listener { void onBound(); }

    private static WifiZone one;
    static synchronized WifiZone get(Context c) { if (one == null) one = new WifiZone(c.getApplicationContext()); return one; }

    private final ConnectivityManager cm;
    private volatile Listener listener;
    private volatile boolean visible = false;
    private final Map<Network, Boolean> wifis = new ConcurrentHashMap<>();   // Wi-Fi -> a internet (selon Android)
    private Network bound = null;
    private int misses = 0;
    private ConnectivityManager.NetworkCallback cb;
    private final Object tick = new Object();

    private WifiZone(Context c) { cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE); }

    void setListener(Listener l) { listener = l; }
    void setVisible(boolean v) { visible = v; if (v) wake(); }
    private void wake() { synchronized (tick) { tick.notifyAll(); } }

    synchronized void start() {
        if (cm == null || cb != null) return;
        cb = new ConnectivityManager.NetworkCallback() {
            @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities caps) {
                boolean v = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                Boolean was = wifis.put(n, v);
                if (v) release(n);   // Wi-Fi avec internet : routage normal d'Android
                if (was == null || was != v) wake();
            }
            @Override public void onLost(Network n) { wifis.remove(n); release(n); }
        };
        try {
            cm.registerNetworkCallback(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), cb);
        } catch (Exception e) { cb = null; return; }
        Thread t = new Thread(this::watch, "wifi-zone"); t.setDaemon(true); t.start();
    }

    private void watch() {
        while (true) {
            try {
                Network b; synchronized (this) { b = bound; }
                if (b != null) {   // toujours joignable par ce Wi-Fi ? 3 échecs de suite : Android reprend la main
                    if (answers(b, HEALTH, 200)) misses = 0;
                    else if (++misses >= 3) release(b);
                } else tryWifi();
            } catch (Exception ignored) {}
            boolean idle; synchronized (this) { idle = bound == null && !wifis.containsValue(Boolean.FALSE); }
            long ms = idle ? 10 * 60_000L : !visible ? 2 * 60_000L : misses > 0 ? 3000L : bound != null ? 30_000L : 5000L;
            synchronized (tick) { try { tick.wait(ms); } catch (InterruptedException e) { return; } }
        }
    }

    /* Un Wi-Fi sans internet répond-il à notre serveur ? Si oui, l'application passe par lui. */
    private boolean tryWifi() {
        for (Map.Entry<Network, Boolean> e : wifis.entrySet()) {
            Network n = e.getKey();
            if (e.getValue() || !answers(n, HEALTH, 200)) continue;
            synchronized (this) {
                if (n.equals(bound)) return true;
                if (!Boolean.FALSE.equals(wifis.get(n))) continue;   // perdu, ou internet revenu entre-temps
                bound = n; misses = 0; cm.bindProcessToNetwork(n);
                android.util.Log.i("WifiZone", "par le Wi-Fi de la zone");
            }
            Listener l = listener; if (l != null) l.onBound();
            return true;
        }
        return false;
    }

    private synchronized void release(Network n) {
        if (n.equals(bound)) { bound = null; misses = 0; cm.bindProcessToNetwork(null); android.util.Log.i("WifiZone", "chemin normal"); }
    }

    /* n = null : par le chemin que l'application utilise en ce moment */
    private static boolean answers(Network n, String url, int want) {
        HttpURLConnection h = null;
        try {
            URL u = new URL(url);
            h = (HttpURLConnection) (n == null ? u.openConnection() : n.openConnection(u));
            h.setConnectTimeout(5000); h.setReadTimeout(5000); h.setInstanceFollowRedirects(false); h.setUseCaches(false);
            return h.getResponseCode() == want;
        } catch (Exception e) { return false; }
        finally { if (h != null) h.disconnect(); }
    }

    static final class Diag { boolean server, wifi, wifiNet, mobile, mobileNet; }

    /* Pourquoi l'application ne se connecte pas : appelé par l'écran « Pas de connexion » (jamais sur le fil principal) */
    Diag diag() {
        Diag d = new Diag();
        if (cm == null) return d;
        d.server = answers(null, HEALTH, 200);
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities c = cm.getNetworkCapabilities(n);
            if (c == null || c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) continue;
            boolean w = c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI), m = c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
            if (!w && !m) continue;
            boolean net = d.server || answers(n, INTERNET, 204);
            if (w) { d.wifi = true; d.wifiNet |= net; } else { d.mobile = true; d.mobileNet |= net; }
        }
        if (!d.server) wake();   // un Wi-Fi sans internet : nouvel essai tout de suite
        return d;
    }
}
