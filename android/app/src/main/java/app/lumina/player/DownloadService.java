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
    private static boolean running = false;

    static void update(Context ctx, int active) {
        Context app = ctx.getApplicationContext();
        if (active > 0) {
            if (!running) {
                Intent i = new Intent(app, DownloadService.class).putExtra("count", active);
                try {
                    if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(i); else app.startService(i);
                    running = true;
                } catch (Exception ignored) { /* not allowed right now: downloads continue while the app is open */ }
            } else {
                NotificationManager nm = (NotificationManager) app.getSystemService(NOTIFICATION_SERVICE);
                nm.notify(NOTIF_ID, build(app, active));
            }
        } else if (running) {
            app.stopService(new Intent(app, DownloadService.class));
            running = false;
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
            .setContentText(count == 1 ? "Downloading 1 episode" : "Downloading " + count + " episodes")
            .setOngoing(true)
            .setContentIntent(pi)
            .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        int count = intent != null ? intent.getIntExtra("count", 1) : 1;
        Notification n = build(this, count);
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(NOTIF_ID, n);
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
