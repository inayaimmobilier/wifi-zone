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

/* Mise à jour de l'application, sans quitter l'application :
   1) le fichier est téléchargé par Android (depuis le serveur de la zone, autorisé même sans forfait) ;
   2) dès qu'il est arrivé, l'écran « Installer » d'Android s'ouvre tout seul (Android impose de confirmer).
   La première fois, Android demande d'autoriser l'application à installer ses mises à jour : on ouvre ce réglage,
   puis l'installation reprend au retour dans l'application. */
public class MainActivity extends BridgeActivity {
    private long pendingId = -1;
    // Wi-Fi de la zone sans forfait : l'application passe par ce Wi-Fi (le serveur y est autorisé), pas par les données mobiles
    private WifiZone wifiZone;
    private static final String START = "https://wifi-zone-production.up.railway.app/client/";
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
        super.onCreate(savedInstanceState);
        wifiZone = new WifiZone(this, () -> runOnUiThread(() -> {
            try {   // l'écran « Pas de connexion » était affiché : on recharge l'application tout de suite
                android.webkit.WebView w = getBridge().getWebView(); String u = w.getUrl();
                if (u == null || u.contains("erreur.html") || u.startsWith("about:")) w.loadUrl(START);
            } catch (Exception ignored) {}
        }));
        wifiZone.start();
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
                    // dans le dossier de l'application : aucune autorisation de stockage, remplacé à chaque mise à jour
                    File f = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "mise-a-jour.apk");
                    if (f.exists()) f.delete();
                    r.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, "mise-a-jour.apk");
                    r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE);
                    pendingId = dm.enqueue(r);
                    UpdatePlugin.downloadId = pendingId; UpdatePlugin.lastState = "running";
                    Toast.makeText(this, "Téléchargement de la mise à jour… L'installation s'ouvrira toute seule.", Toast.LENGTH_LONG).show();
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

    @Override
    public void onResume() {
        super.onResume();
        // retour du réglage « installer des applications » : l'installation reprend
        if (pendingApk != null && (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls())) {
            File f = pendingApk; pendingApk = null; openInstaller(f);
        }
    }

    @Override
    public void onDestroy() {
        try { unregisterReceiver(done); } catch (Exception ignored) {}
        if (wifiZone != null) wifiZone.stop();
        super.onDestroy();
    }
}
