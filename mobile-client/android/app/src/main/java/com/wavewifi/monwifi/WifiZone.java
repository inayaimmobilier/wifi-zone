package com.wavewifi.monwifi;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/* Wi-Fi de la zone sans forfait : le Wi-Fi n'a pas internet, mais le routeur laisse passer notre serveur (walled garden).
   Android, lui, envoie alors l'application par les données mobiles (souvent sans crédit) : « Pas de connexion ».
   Ici : dès qu'un Wi-Fi sans internet répond à notre serveur, l'application passe par ce Wi-Fi.
   Quand le Wi-Fi a internet (forfait actif, box), ou quand il ne répond pas, Android choisit lui-même comme d'habitude. */
final class WifiZone {
    static final String HEALTH = "https://wifi-zone-production.up.railway.app/api/health";

    interface Listener { void onBound(); }

    private final ConnectivityManager cm;
    private final Listener listener;
    private final Map<Network, Boolean> validated = new HashMap<>();
    private Network bound = null;
    private ConnectivityManager.NetworkCallback cb;

    WifiZone(Context c, Listener l) {
        cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
        listener = l;
    }

    void start() {
        if (cm == null || cb != null) return;
        cb = new ConnectivityManager.NetworkCallback() {
            @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities caps) {
                boolean v = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                Boolean was = validated.put(n, v);
                if (was == null || was != v) check(n, v);
            }
            @Override public void onLost(Network n) {
                validated.remove(n);
                synchronized (WifiZone.this) { if (n.equals(bound)) { bound = null; cm.bindProcessToNetwork(null); } }
            }
        };
        try {
            cm.registerNetworkCallback(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), cb);
        } catch (Exception e) { cb = null; }
    }

    void stop() {
        try { if (cb != null) cm.unregisterNetworkCallback(cb); } catch (Exception ignored) {}
        cb = null;
    }

    private void check(Network n, boolean hasInternet) {
        new Thread(() -> {
            if (hasInternet) {   // Wi-Fi avec internet : routage normal d'Android
                synchronized (WifiZone.this) { if (bound != null) { bound = null; cm.bindProcessToNetwork(null); } }
                return;
            }
            boolean ok = false;
            for (int i = 0; i < 3 && !ok; i++) {
                try {
                    HttpURLConnection h = (HttpURLConnection) n.openConnection(new URL(HEALTH));
                    h.setConnectTimeout(6000); h.setReadTimeout(6000); h.setInstanceFollowRedirects(false);
                    ok = h.getResponseCode() == 200;
                    h.disconnect();
                } catch (Exception e) {
                    try { Thread.sleep(2000); } catch (InterruptedException ignored) { return; }
                }
            }
            if (!ok) return;
            synchronized (WifiZone.this) {
                if (n.equals(bound) || !validated.containsKey(n)) return;
                bound = n; cm.bindProcessToNetwork(n);
            }
            if (listener != null) listener.onBound();
        }).start();
    }
}
