package com.wavewifi.wifipro;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/* Alertes de vente (gérant) : l'écran de l'application active / coupe le service qui sonne à chaque vente. */
@CapacitorPlugin(name = "WZAlerts")
public class AlertsPlugin extends Plugin {
    @PluginMethod
    public void enable(PluginCall call) {
        String t = call.getString("token");
        if (t == null || t.isEmpty()) { call.reject("clé manquante"); return; }
        Context c = getContext();
        c.getSharedPreferences(SalesAlertService.PREFS, 0).edit().putString("token", t).remove("since").apply();
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            ActivityCompat.requestPermissions(getActivity(), new String[]{Manifest.permission.POST_NOTIFICATIONS}, 71);
        SalesAlertService.start(c);
        call.resolve(status(c));
    }

    @PluginMethod
    public void disable(PluginCall call) {
        Context c = getContext();
        c.getSharedPreferences(SalesAlertService.PREFS, 0).edit().clear().apply();
        c.stopService(new Intent(c, SalesAlertService.class));
        call.resolve(status(c));
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context c = getContext();
        if (SalesAlertService.enabled(c)) SalesAlertService.start(c);   // relancé si Android l'a arrêté
        call.resolve(status(c));
    }

    private JSObject status(Context c) {
        JSObject r = new JSObject();
        r.put("enabled", SalesAlertService.enabled(c));
        r.put("notifications", Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED);
        return r;
    }
}
