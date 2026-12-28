package app.lumina.player;

import android.app.Application;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * New episodes and chapters while Lumina is closed: every few hours (on any network, battery permitting) asks
 * the sources of the titles you follow for their lists and posts a notification for anything new. The list of
 * titles and what you've already seen come from the app (setWatchList); only Aniyomi/Mihon extensions, which
 * run natively, can be asked without the app open.
 */
public class NewEpisodesWorker extends Worker {
    static final String PREFS = "lumina_watch";
    private static final String CHANNEL = "new_units";
    private static final String WORK = "lumina-new-episodes";
    /** Between a title and its news: nothing a title can contain. */
    private static final String SPLIT = "\u0001";

    public NewEpisodesWorker(@NonNull Context ctx, @NonNull WorkerParameters params) {
        super(ctx, params);
    }

    /** Starts (or keeps) the periodic check; stops it when there is nothing to follow. */
    static void schedule(Context ctx, boolean on) {
        WorkManager wm = WorkManager.getInstance(ctx);
        if (!on) {
            wm.cancelUniqueWork(WORK);
            return;
        }
        Constraints c = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build();
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(NewEpisodesWorker.class, 3, TimeUnit.HOURS, 30, TimeUnit.MINUTES)
            .setConstraints(c)
            .setInitialDelay(1, TimeUnit.HOURS)
            .build();
        wm.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, req);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        // The app is in front: it checks by itself and shows the news there.
        if (MainActivity.inFront) return Result.success();
        try {
            app.lumina.apkhost.ApkHost.init((Application) ctx);
            JSONArray list = new JSONArray(p.getString("list", "[]"));
            JSONObject seen = new JSONObject(p.getString("seen", "{}"));
            List<String> news = new ArrayList<>();
            for (int i = 0; i < list.length() && !isStopped(); i++) {
                JSONObject t = list.getJSONObject(i);
                String key = t.getString("key");
                boolean manga = "manga".equals(t.optString("kind"));
                JSONObject req = new JSONObject();
                req.put("op", "call");
                req.put("id", t.getString("id"));
                if (t.has("lang")) req.put("lang", t.getString("lang"));
                req.put("method", manga ? "getChapters" : "getEpisodes");
                req.put("args", new JSONArray().put(t.getString("itemId")));
                JSONObject r;
                try {
                    r = new JSONObject(app.lumina.apkhost.ApkHost.handle(req.toString()));
                } catch (Exception e) {
                    continue;
                }
                if (!r.optBoolean("ok")) continue;
                JSONArray units = r.optJSONArray("result");
                if (units == null || units.length() == 0) continue;
                double latest = 0;
                for (int j = 0; j < units.length(); j++) latest = Math.max(latest, units.getJSONObject(j).optDouble("number", 0));
                int count = units.length();
                // Compared with what the app last saw and with what was already announced here.
                int knownCount = Math.max(t.optInt("count", 0), seen.optJSONObject(key) != null ? seen.getJSONObject(key).optInt("count", 0) : 0);
                double knownLatest = Math.max(t.optDouble("latest", 0), seen.optJSONObject(key) != null ? seen.getJSONObject(key).optDouble("latest", 0) : 0);
                if (t.optInt("count", 0) == 0) {
                    // Never checked in the app: just remember where it is.
                    seen.put(key, new JSONObject().put("count", count).put("latest", latest));
                    continue;
                }
                if (count > knownCount || Math.floor(latest) > Math.floor(knownLatest)) {
                    String unit = manga ? "Chapter" : "Episode";
                    String n = latest == Math.floor(latest) ? String.valueOf((long) latest) : String.valueOf(latest);
                    news.add(t.optString("title", "A title you follow") + SPLIT + unit + " " + n + " is out");
                }
                seen.put(key, new JSONObject().put("count", Math.max(count, knownCount)).put("latest", Math.max(latest, knownLatest)));
            }
            p.edit().putString("seen", seen.toString()).apply();
            if (!news.isEmpty()) post(ctx, news);
            return Result.success();
        } catch (Exception e) {
            return Result.retry();
        }
    }

    private static void post(Context ctx, List<String> news) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "New episodes and chapters", NotificationManager.IMPORTANCE_DEFAULT));
        }
        Intent open = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra("lumina.open", "updates");
        PendingIntent pi = PendingIntent.getActivity(ctx, 7, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String title;
        String text;
        if (news.size() == 1) {
            String[] parts = news.get(0).split(SPLIT, 2);
            title = parts[0];
            text = parts[1];
        } else {
            title = news.size() + " titles have something new";
            StringBuilder b = new StringBuilder();
            for (String s : news) {
                if (b.length() > 0) b.append('\n');
                b.append(s.replace(SPLIT, ": "));
            }
            text = b.toString();
        }
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(ctx, CHANNEL) : new Notification.Builder(ctx);
        b.setSmallIcon(ctx.getApplicationInfo().icon)
            .setContentTitle(title)
            .setContentText(text.split("\n")[0])
            .setStyle(new Notification.BigTextStyle().bigText(text))
            .setContentIntent(pi)
            .setAutoCancel(true);
        try {
            nm.notify(7301, b.build());
        } catch (SecurityException e) {
            /* notifications turned off */
        }
    }
}
