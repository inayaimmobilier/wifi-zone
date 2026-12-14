package com.wavewifi.monwifi;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/* « Me connecter au Wi-Fi » : la connexion au routeur (http://10.10.0.1/login?username=…&password=…) est faite
   par l'application, EN PASSANT PAR LE WI-FI. Sans forfait, le Wi-Fi n'a pas internet : Android envoie alors le
   navigateur par les données mobiles, qui ne joignent pas le routeur (page blanche, « site inaccessible »). */
@CapacitorPlugin(name = "WZHotspot")
public class HotspotPlugin extends Plugin {

    @PluginMethod
    public void login(PluginCall call) {
        final String url = call.getString("url", "");
        if (!url.matches("^http://10\\.10\\.0\\.1/login\\?.*")) { call.reject("adresse"); return; }
        new Thread(() -> {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            Network wifi = null;
            try {
                for (Network n : cm.getAllNetworks()) {
                    NetworkCapabilities c = cm.getNetworkCapabilities(n);
                    if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) { wifi = n; break; }
                }
            } catch (Exception ignored) {}
            JSObject r = new JSObject();
            if (wifi == null) { r.put("state", "nowifi"); call.resolve(r); return; }
            String body = null, why = null; int code = 0; String next = url;
            for (int hop = 0; hop < 3 && next != null; hop++) {
                HttpURLConnection h = null;
                try {
                    h = (HttpURLConnection) wifi.openConnection(new URL(next));
                    h.setConnectTimeout(8000); h.setReadTimeout(10000); h.setInstanceFollowRedirects(false);
                    code = h.getResponseCode();
                    String loc = h.getHeaderField("Location");
                    if (code >= 300 && code < 400 && loc != null && loc.startsWith("http://10.10.0.1/")) { next = loc; continue; }
                    next = null;
                    InputStream in = code >= 400 ? h.getErrorStream() : h.getInputStream();
                    if (in != null) {
                        ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] b = new byte[8192]; int k;
                        while ((k = in.read(b)) > 0 && out.size() < 300_000) out.write(b, 0, k);
                        body = out.toString("UTF-8");
                    }
                } catch (Exception e) {
                    next = null; body = null; why = e.getClass().getSimpleName() + ": " + e.getMessage();
                } finally { if (h != null) h.disconnect(); }
            }
            if (body == null) { r.put("state", "unreachable"); if (why != null) r.put("error", why); call.resolve(r); return; }
            // connecté, ou déjà connecté (le routeur renvoie alors la page « Mon accès Wi-Fi »)
            if (body.contains("<title>Connecté</title>") || body.contains("Vous êtes connecté") || body.contains("<title>Mon accès Wi-Fi</title>")) {
                r.put("state", "ok");
                try { cm.reportNetworkConnectivity(wifi, true); } catch (Exception ignored) {}   // Android revérifie : internet passe par le Wi-Fi
            } else {
                r.put("state", "refused");
                Matcher m = Pattern.compile("data-raw=\"([^\"]*)\"").matcher(body);
                if (m.find()) r.put("error", m.group(1));
            }
            call.resolve(r);
        }).start();
    }
}
