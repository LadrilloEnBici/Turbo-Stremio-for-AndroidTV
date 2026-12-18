package com.stremioturbo.unlocker;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.widget.Toast;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Lightweight background watchdog that keeps Stremio's internal server from
 * silently resetting btMaxConnections / speed limits back to Default (2.5 MB/s)
 * after startup or resume. Stops automatically after prolonged inactivity to
 * keep RAM free on 1.5-2 GB Android TV devices.
 */
public class TurboGuardService extends Service {

    public static final String ACTION_START = "com.stremioturbo.unlocker.START_GUARD";
    public static final String ACTION_STOP = "com.stremioturbo.unlocker.STOP_GUARD";
    private static final String CHANNEL_ID = "stremio_turbo_guard";
    private static final int NOTIF_ID = 11470;
    private static final long CHECK_INTERVAL_MS = 8000L;
    private static final long MAX_OFFLINE_MS = 20L * 60L * 1000L; // auto-stop after 20 min with Stremio closed

    public static volatile boolean isRunning = false;
    public static volatile int reapplyCount = 0;

    private final AtomicBoolean workerActive = new AtomicBoolean(false);
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Thread workerThread;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopGuard();
            return START_NOT_STICKY;
        }

        startAsForeground();
        isRunning = true;

        if (workerActive.compareAndSet(false, true)) {
            workerThread = new Thread(this::guardLoop, "StremioTurboGuard");
            workerThread.setDaemon(true);
            workerThread.start();
        }
        return START_STICKY;
    }

    private void startAsForeground() {
        try {
            Notification.Builder builder;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm != null) {
                    NotificationChannel ch = new NotificationChannel(
                            CHANNEL_ID,
                            "Stremio Turbo Guardian",
                            NotificationManager.IMPORTANCE_MIN
                    );
                    ch.setShowBadge(false);
                    nm.createNotificationChannel(ch);
                }
                builder = new Notification.Builder(this, CHANNEL_ID);
            } else {
                builder = new Notification.Builder(this);
            }

            Notification notif = builder
                    .setContentTitle("Stremio Turbo activo")
                    .setContentText("Manteniendo perfil P2P optimizado sin cortes")
                    .setSmallIcon(R.drawable.ic_launcher)
                    .setOngoing(true)
                    .build();

            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID, notif);
            }
        } catch (Throwable ignored) {
            // Fallback gracefully if foreground restrictions trigger
        }
    }

    private void guardLoop() {
        long lastSeenOnlineMs = System.currentTimeMillis();
        boolean notifiedFirstApply = false;

        while (workerActive.get()) {
            try {
                SharedPreferences prefs = getSharedPreferences(MainActivity.PREFS_NAME, MODE_PRIVATE);
                int targetConns = prefs.getInt("targetConns", 90);
                long targetSoft = prefs.getLong("targetSoftBytes", 12L * 1048576L);
                long targetHard = prefs.getLong("targetHardBytes", 60L * 1048576L);
                int targetMinPeers = prefs.getInt("targetMinPeers", 8);
                int targetHandshake = prefs.getInt("targetHandshakeMs", 12000);
                int targetRequest = prefs.getInt("targetRequestMs", 3000);
                long targetCache = prefs.getLong("targetCacheBytes", 2L * 1073741824L);
                String label = prefs.getString("activeLabel", "XGIMI / 2GB RAM Optimo");

                try {
                    StremioApiClient.SettingsSnapshot cur =
                            StremioApiClient.fetchSettings(StremioApiClient.DEFAULT_BASE_URL);
                    lastSeenOnlineMs = System.currentTimeMillis();

                    if (!cur.matchesTarget(targetConns, targetSoft, targetHard)) {
                        StremioApiClient.SettingsSnapshot verified = StremioApiClient.applySettings(
                                StremioApiClient.DEFAULT_BASE_URL,
                                targetConns,
                                targetSoft,
                                targetHard,
                                targetMinPeers,
                                targetHandshake,
                                targetRequest,
                                targetCache
                        );
                        reapplyCount++;
                        if (!notifiedFirstApply) {
                            notifiedFirstApply = true;
                            final String msg = "⚡ Stremio Turbo (" + label + "): "
                                    + verified.btMaxConnections + " hilos • tope " + verified.hardLimitMBpsStr();
                            mainHandler.post(() -> Toast.makeText(getApplicationContext(), msg, Toast.LENGTH_LONG).show());
                        }
                    } else if (!notifiedFirstApply) {
                        notifiedFirstApply = true;
                    }
                } catch (Exception offline) {
                    // Server closed or booting
                    if (System.currentTimeMillis() - lastSeenOnlineMs > MAX_OFFLINE_MS) {
                        stopGuard();
                        return;
                    }
                }

                Thread.sleep(notifiedFirstApply ? CHECK_INTERVAL_MS : 1500L);
            } catch (InterruptedException ie) {
                break;
            }
        }
    }

    private void stopGuard() {
        workerActive.set(false);
        isRunning = false;
        if (workerThread != null) {
            workerThread.interrupt();
        }
        try {
            stopForeground(true);
        } catch (Throwable ignored) {}
        stopSelf();
    }

    @Override
    public void onDestroy() {
        workerActive.set(false);
        isRunning = false;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
