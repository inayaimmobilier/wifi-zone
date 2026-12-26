package com.wavewifi.monwifi;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.webkit.URLUtil;
import android.widget.Toast;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

/* Mise à jour de l'application, sans quitter l'application :
   1) le fichier est téléchargé par Android (depuis le serveur de la zone, autorisé même sans forfait) ;
   2) dès qu'il est arrivé, l'écran « Installer » d'Android s'ouvre tout seul (Android impose de confirmer).
   La première fois, Android demande d'autoriser l'application à installer ses mises à jour : on ouvre ce réglage,
   puis l'installation reprend au retour dans l'application. */
public class MainActivity extends BridgeActivity {
    private long pendingId = -1;
    // Wi-Fi de la zone sans forfait : l'application passe par ce Wi-Fi (le serveur y est autorisé), pas par les données mobiles
    private WifiZone wifiZone;
    private static final String START = "https://smartconnection.app/client/";
    private File pendingApk = null;     // téléchargé, en attente de l'autorisation « installer des applications »

    private final BroadcastReceiver done = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            long id = i.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
            if (id != pendingId) return;
            pendingId = -1;
            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            try (Cursor q = dm.query(new DownloadManager.Query().setFilterById(id))) {
                if (q == null || !q.moveToFirst()
                        || q.getInt(q.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) != DownloadManager.STATUS_SUCCESSFUL) {
                    Toast.makeText(MainActivity.this, "Téléchargement interrompu : réessaie.", Toast.LENGTH_LONG).show();
                    return;
                }
            } catch (Exception e) { return; }
            UpdatePlugin.lastState = "installing";
            install(new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "mise-a-jour.apk"));
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(UpdatePlugin.class);   // barre de progression de la mise à jour
        registerPlugin(HotspotPlugin.class);  // « Me connecter au Wi-Fi » par le Wi-Fi, même sans internet
        super.onCreate(savedInstanceState);
        // Android 15 affiche l'application sous la barre d'état et sous les boutons du téléphone (« bord à bord ») :
        // on garde ces zones hors de l'application, peintes aux couleurs de l'en-tête (haut) et du menu (bas).
        android.view.View root = findViewById(android.R.id.content);
        int top = 0xFF0E5A49, bot = 0xFF16150F;
        root.setBackground(new android.graphics.drawable.GradientDrawable(android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] { top, top, top, top, top, bot, bot, bot, bot, bot }));   // le milieu est caché par la page
        final int bars = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime();
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets b = insets.getInsets(bars);
            v.setPadding(b.left, b.top, b.right, b.bottom);
            // déjà gardées hors de l'application : la page ne doit pas les compter une deuxième fois
            return new WindowInsetsCompat.Builder(insets).setInsets(WindowInsetsCompat.Type.systemBars(), Insets.NONE)
                .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.NONE).setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE).build();
        });
        wifiZone = WifiZone.get(this);
        wifiZone.setListener(() -> runOnUiThread(() -> {
            try {   // l'écran « Pas de connexion » était affiché : on recharge l'application tout de suite
                android.webkit.WebView w = getBridge().getWebView(); String u = w.getUrl();
                if (u == null || u.contains("erreur.html") || u.startsWith("about:")) w.loadUrl(START);
            } catch (Exception ignored) {}
        }));
        wifiZone.start();
        getBridge().getWebView().addJavascriptInterface(new NetDiag(), "WZNet");
        openLink(getIntent());
        // vidéos publicitaires : le son est actif d'office, sans attendre que le client touche l'écran
        try { getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false); } catch (Exception ignored) {}
        ContextCompat.registerReceiver(this, done, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), ContextCompat.RECEIVER_EXPORTED);
        getBridge().getWebView().setDownloadListener((url, userAgent, contentDisposition, mimeType, length) -> {
            try {
                String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
                boolean apk = name.toLowerCase().endsWith(".apk") || "application/vnd.android.package-archive".equals(mimeType);
                DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
                r.setMimeType(mimeType);
                r.addRequestHeader("User-Agent", userAgent);
                r.setTitle(getString(R.string.app_name) + (apk ? " : mise à jour" : ""));
                DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                if (apk) {
                    selfDownload(url, userAgent);
                } else {
                    r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                    dm.enqueue(r);
                    Toast.makeText(this, "Téléchargement de " + name + "…", Toast.LENGTH_LONG).show();
                }
            } catch (Exception e) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) {}
            }
        });
    }

    /* Mise à jour téléchargée par l'application elle-même : elle passe par le même réseau que l'application,
       donc par le Wi-Fi de la zone même sans forfait. (Le gestionnaire de téléchargements d'Android, lui,
       attendait un réseau avec internet : « En attente du réseau… » sans fin.) Reprise après une coupure. */
    private void selfDownload(String url, String ua) {
        if (UpdatePlugin.downloadId < 0 && UpdatePlugin.selfDone >= 0 && ("running".equals(UpdatePlugin.lastState) || "paused".equals(UpdatePlugin.lastState))) return;
        UpdatePlugin.downloadId = -1; pendingId = -1;
        UpdatePlugin.selfDone = 0; UpdatePlugin.selfTotal = -1; UpdatePlugin.lastState = "running";
        Toast.makeText(this, "Téléchargement de la mise à jour… L'installation s'ouvrira toute seule.", Toast.LENGTH_LONG).show();
        final File f = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "mise-a-jour.apk");
        new Thread(() -> {
            if (f.exists()) f.delete();
            long done = 0, total = -1; boolean ok = false;
            for (int attempt = 0; attempt < 40 && !ok; attempt++) {
                java.net.HttpURLConnection h = null;
                try {
                    h = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                    h.setConnectTimeout(15000); h.setReadTimeout(30000);
                    if (ua != null) h.setRequestProperty("User-Agent", ua);
                    if (done > 0) h.setRequestProperty("Range", "bytes=" + done + "-");
                    int code = h.getResponseCode();
                    if (code == 200 && done > 0) { done = 0; }                       // reprise refusée : on recommence
                    else if (code != 200 && code != 206) throw new java.io.IOException("HTTP " + code);
                    long len = h.getContentLengthLong();
                    if (len > 0) total = done + len;
                    UpdatePlugin.selfTotal = total; UpdatePlugin.selfDone = done; UpdatePlugin.lastState = "running";
                    try (java.io.InputStream in = h.getInputStream(); java.io.FileOutputStream out = new java.io.FileOutputStream(f, done > 0)) {
                        byte[] b = new byte[65536]; int n;
                        while ((n = in.read(b)) > 0) { out.write(b, 0, n); done += n; UpdatePlugin.selfDone = done; }
                    }
                    ok = total < 0 ? done > 0 : done >= total;
                } catch (Exception e) {
                    UpdatePlugin.lastState = "paused";                              // « En attente du réseau… », nouvel essai
                    try { Thread.sleep(4000); } catch (InterruptedException ie) { return; }
                } finally { if (h != null) h.disconnect(); }
            }
            if (!ok) {
                UpdatePlugin.lastState = "failed";
                runOnUiThread(() -> Toast.makeText(this, "Téléchargement interrompu : réessaie.", Toast.LENGTH_LONG).show());
                return;
            }
            UpdatePlugin.lastState = "installing";
            runOnUiThread(() -> install(f));
        }).start();
    }

    private void install(File f) {
        if (!f.exists()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
            pendingApk = f;
            Toast.makeText(this, "Autorise « " + getString(R.string.app_name) + " » à installer ses mises à jour, puis reviens ici.", Toast.LENGTH_LONG).show();
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            } catch (Exception e) { pendingApk = null; openInstaller(f); }
            return;
        }
        openInstaller(f);
    }

    private void openInstaller(File f) {
        try {
            Uri u = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", f);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(u, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Exception e) {
            Toast.makeText(this, "Ouvre le fichier téléchargé pour installer la mise à jour.", Toast.LENGTH_LONG).show();
        }
    }

    // lien « Suivre mon code dans Mon Wi-Fi » : l'application s'ouvre sur cette adresse (zone et code), le reste est fait par la page
    private void openLink(Intent i) {
        try {
            Uri u = i == null ? null : i.getData();
            if (u == null || !"https".equals(u.getScheme()) || !("smartconnection.app".equals(u.getHost()) || "wifi-zone-production.up.railway.app".equals(u.getHost()))
                    || u.getPath() == null || !u.getPath().startsWith("/client")) return;
            final String url = u.toString();
            getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(url));
        } catch (Exception ignored) {}
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        openLink(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (wifiZone != null) wifiZone.setVisible(true);
        // retour du réglage « installer des applications » : l'installation reprend
        if (pendingApk != null && (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls())) {
            File f = pendingApk; pendingApk = null; openInstaller(f);
        }
    }

    /* Écran « Pas de connexion » (page locale, sans les fonctions Capacitor) : il demande la vraie cause, la réponse
       arrive dans sa fonction netDiag(). Aucune réponse à une autre page. */
    private class NetDiag {
        @android.webkit.JavascriptInterface
        public void ask() {
            new Thread(() -> {
                WifiZone.Diag d = wifiZone.diag();
                String js = "window.netDiag&&netDiag({server:" + d.server + ",wifi:" + d.wifi + ",wifiNet:" + d.wifiNet
                    + ",mobile:" + d.mobile + ",mobileNet:" + d.mobileNet + "})";
                runOnUiThread(() -> {
                    try {
                        android.webkit.WebView w = getBridge().getWebView(); String u = w.getUrl();
                        if (u != null && u.contains("erreur.html")) w.evaluateJavascript(js, null);
                    } catch (Exception ignored) {}
                });
            }).start();
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        if (wifiZone != null) wifiZone.setVisible(false);
    }

    @Override
    public void onDestroy() {
        try { unregisterReceiver(done); } catch (Exception ignored) {}
        if (wifiZone != null) { wifiZone.setListener(null); wifiZone.setVisible(false); }
        super.onDestroy();
    }
}
