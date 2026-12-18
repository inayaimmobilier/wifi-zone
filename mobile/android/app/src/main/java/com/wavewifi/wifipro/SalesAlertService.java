package com.wavewifi.wifipro;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.ToneGenerator;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import org.json.JSONArray;
import org.json.JSONObject;

/* Alertes de vente du gérant : application ouverte OU fermée.
   Service de premier plan (petite notification permanente « Alertes de vente actives ») qui lit toutes les 15 s
   le flux des ventes du serveur avec une clé propre au téléphone (lecture seule), et sonne + vibre à chaque vente
   ou à chaque client qui attend son ticket. Redémarre tout seul après un redémarrage du téléphone. */
public class SalesAlertService extends Service {
    static final String PREFS = "wz_alerts", CH_SALES = "wz_ventes_v1", CH_RUN = "wz_veille", CH_URGENT = "wz_urgence_v1";
    private static final long DISTRESS_MS = 30_000;   // son de détresse : 30 s, volume « alarme » au maximum
    private static final String FEED = "https://smartconnection.app/api/alerts/feed";
    private static final long EVERY = 15_000;
    private HandlerThread thread;
    private Handler h;
    private int nid = 2000;

    static void start(Context c) {
        Intent i = new Intent(c, SalesAlertService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
        } catch (Exception ignored) {}
    }
    static boolean enabled(Context c) { return c.getSharedPreferences(PREFS, 0).getString("token", null) != null; }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        channels(this);
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new NotificationCompat.Builder(this, CH_RUN)
            .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("Alertes de vente actives")
            .setContentText("Le téléphone sonne à chaque vente, même application fermée.")
            .setOngoing(true).setContentIntent(pi).setPriority(NotificationCompat.PRIORITY_MIN).build();
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(1, n);
        } catch (Exception e) { stopSelf(); return; }
        thread = new HandlerThread("wz-alertes"); thread.start();
        h = new Handler(thread.getLooper());
        h.post(this::tick);
    }

    @Override public int onStartCommand(Intent i, int f, int id) {
        if (!enabled(this)) { stopSelf(); return START_NOT_STICKY; }
        return START_STICKY;
    }

    @Override public void onDestroy() {
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }

    static void channels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel s = new NotificationChannel(CH_SALES, "Ventes et paiements", NotificationManager.IMPORTANCE_HIGH);
        s.setDescription("Sonne à chaque vente et quand un client attend son ticket");
        Uri snd = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        s.setSound(snd, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        s.enableVibration(true); s.setVibrationPattern(new long[]{0, 400, 150, 400, 150, 400});
        s.enableLights(true);
        nm.createNotificationChannel(s);
        // Urgences (Wave Business déconnecté…) : alarme, passe même en mode « Ne pas déranger » si Android le permet.
        // Le son est joué par le service lui-même (sirène de détresse sur le volume « alarme ») : pas de son de canal.
        NotificationChannel u = new NotificationChannel(CH_URGENT, "Urgences", NotificationManager.IMPORTANCE_HIGH);
        u.setDescription("Sirène de détresse : Wave Business déconnecté, paiements bloqués");
        u.setSound(null, null);
        u.enableVibration(true); u.setVibrationPattern(new long[]{0, 1000, 300, 1000, 300, 1000, 300, 1000, 300, 1000});
        u.enableLights(true); u.setBypassDnd(true); u.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(u);
        NotificationChannel r = new NotificationChannel(CH_RUN, "Veille des alertes", NotificationManager.IMPORTANCE_MIN);
        r.setShowBadge(false);
        nm.createNotificationChannel(r);
    }

    private void tick() {
        SharedPreferences p = getSharedPreferences(PREFS, 0);
        String token = p.getString("token", null);
        if (token == null) { stopSelf(); return; }
        try {
            String since = p.getString("since", "");
            URL u = new URL(FEED + "?t=" + URLEncoder.encode(token, "UTF-8") + "&since=" + URLEncoder.encode(since, "UTF-8"));
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            c.setConnectTimeout(10000); c.setReadTimeout(10000);
            int code = c.getResponseCode();
            if (code == 401) { p.edit().remove("token").apply(); stopSelf(); return; }   // alertes désactivées sur le serveur
            if (code == 200) {
                StringBuilder sb = new StringBuilder();
                try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), "UTF-8"))) {
                    String l; while ((l = r.readLine()) != null) sb.append(l);
                }
                JSONObject d = new JSONObject(sb.toString());
                JSONArray ev = d.optJSONArray("events");
                if (ev != null) for (int i = 0; i < ev.length(); i++) notifyEvent(ev.getJSONObject(i));
                p.edit().putString("since", d.optString("now", since)).apply();
            }
            c.disconnect();
        } catch (Exception ignored) {}
        if (h != null) h.postDelayed(this::tick, EVERY);
    }

    private void notifyEvent(JSONObject e) {
        if (e.optBoolean("urgent", false)) { notifyUrgent(e); return; }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new NotificationCompat.Builder(this, CH_SALES)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(e.optString("title", "Nouvelle vente"))
            .setContentText(e.optString("body", ""))
            .setStyle(new NotificationCompat.BigTextStyle().bigText(e.optString("body", "")))
            .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setDefaults(NotificationCompat.DEFAULT_ALL).setAutoCancel(true).setContentIntent(pi).build();
        try { ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(nid++, n); } catch (Exception ignored) {}
        if (nid > 2900) nid = 2000;
    }

    // Alerte d'urgence : notification « alarme » + sirène de détresse 30 s au volume d'alarme maximum (volume remis ensuite)
    private void notifyUrgent(JSONObject e) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new NotificationCompat.Builder(this, CH_URGENT)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(e.optString("title", "Urgence"))
            .setContentText(e.optString("body", ""))
            .setStyle(new NotificationCompat.BigTextStyle().bigText(e.optString("body", "")))
            .setPriority(NotificationCompat.PRIORITY_MAX).setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setVibrate(new long[]{0, 1000, 300, 1000, 300, 1000, 300, 1000, 300, 1000})
            .setAutoCancel(true).setContentIntent(pi).build();
        try { ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(1500, n); } catch (Exception ignored) {}
        distress();
    }

    private void distress() {
        final AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        int old = -1;
        try { old = am.getStreamVolume(AudioManager.STREAM_ALARM); am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0); } catch (Exception ignored) {}
        final int back = old;
        Runnable restore = () -> { try { if (back >= 0) am.setStreamVolume(AudioManager.STREAM_ALARM, back, 0); } catch (Exception ignored) {} };
        try {
            final ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_ALARM, ToneGenerator.MAX_VOLUME);
            tg.startTone(ToneGenerator.TONE_CDMA_EMERGENCY_RINGBACK);
            h.postDelayed(() -> { try { tg.stopTone(); tg.release(); } catch (Exception ignored) {} restore.run(); }, DISTRESS_MS);
        } catch (Exception ex) {
            // pas de générateur de tonalité : sonnerie d'alarme du téléphone
            try {
                final Ringtone rt = RingtoneManager.getRingtone(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM));
                if (Build.VERSION.SDK_INT >= 21) rt.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build());
                rt.play();
                h.postDelayed(() -> { try { rt.stop(); } catch (Exception ignored) {} restore.run(); }, DISTRESS_MS);
            } catch (Exception ignored) { restore.run(); }
        }
    }
}
