package com.wavewifi.wifipro;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/* Après un redémarrage du téléphone (ou une mise à jour de l'application) : les alertes de vente reprennent. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        if (SalesAlertService.enabled(c)) SalesAlertService.start(c);
    }
}
