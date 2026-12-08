package com.wavewifi.wifipro;

import android.app.DownloadManager;
import android.content.Context;
import android.database.Cursor;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/* Progression du téléchargement de la mise à jour, lue par l'écran « Nouvelle version » (barre de progression). */
@CapacitorPlugin(name = "WZUpdate")
public class UpdatePlugin extends Plugin {
    static volatile long downloadId = -1;
    static volatile String lastState = "idle";
    // téléchargement fait par l'application elle-même (octets reçus, taille totale ; -1 = inconnu)
    static volatile long selfDone = -1, selfTotal = -1;

    @PluginMethod
    public void progress(PluginCall call) {
        JSObject r = new JSObject();
        r.put("state", lastState);
        long id = downloadId;
        if (id < 0 && selfDone >= 0) { r.put("done", selfDone); r.put("total", selfTotal); }
        if (id >= 0) {
            DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            try (Cursor q = dm.query(new DownloadManager.Query().setFilterById(id))) {
                if (q != null && q.moveToFirst()) {
                    int st = q.getInt(q.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                    r.put("done", q.getLong(q.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)));
                    r.put("total", q.getLong(q.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)));
                    r.put("state", st == DownloadManager.STATUS_SUCCESSFUL ? "done" : st == DownloadManager.STATUS_FAILED ? "failed"
                        : st == DownloadManager.STATUS_PAUSED ? "paused" : "running");
                }
            } catch (Exception ignored) {}
        }
        call.resolve(r);
    }
}
