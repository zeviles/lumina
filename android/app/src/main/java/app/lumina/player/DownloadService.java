package app.lumina.player;

import android.app.*;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** Foreground service that keeps downloads running while Lumina is in the background. */
public class DownloadService extends Service {
    private static final String CHANNEL = "downloads";
    private static final int NOTIF_ID = 4201;
    /** Asked for, and really there (Android wants to see the notification before it may be stopped again). */
    private static boolean running = false, up = false;
    private static int wanted = 0;

    static synchronized void update(Context ctx, int active) {
        Context app = ctx.getApplicationContext();
        wanted = active;
        if (active > 0) {
            if (!running) {
                Intent i = new Intent(app, DownloadService.class);
                try {
                    if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(i); else app.startService(i);
                    running = true;
                } catch (Exception ignored) { /* not allowed right now: downloads continue while the app is open */ }
            } else if (up) {
                NotificationManager nm = (NotificationManager) app.getSystemService(NOTIFICATION_SERVICE);
                nm.notify(NOTIF_ID, build(app, active));
            }
        } else if (running && up) {
            app.stopService(new Intent(app, DownloadService.class));
            running = up = false;
        }
    }

    private static Notification build(Context ctx, int count) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW));
        }
        Intent open = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(ctx, CHANNEL) : new Notification.Builder(ctx);
        return b.setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("Lumina")
            .setContentText(count == 1 ? "1 download is running" : count + " downloads are running")
            .setOngoing(true)
            .setContentIntent(pi)
            .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        synchronized (DownloadService.class) {
            Notification n = build(this, Math.max(1, wanted));
            try {
                if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                else startForeground(NOTIF_ID, n);
                running = up = true;
            } catch (Exception e) {
                // Android says no (its time for today is used up): downloads go on as long as the app is open.
                running = up = false;
                stopSelf();
                return START_NOT_STICKY;
            }
            // Done before it had even begun. Stopping it from outside at that moment made Android close the app.
            if (wanted == 0) {
                running = up = false;
                stopSelf();
            }
        }
        return START_NOT_STICKY;
    }

    /** Android 15 and up: six hours a day at most. Not stopping then counts as a crash. */
    @Override
    public void onTimeout(int startId, int type) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        synchronized (DownloadService.class) { running = up = false; }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
