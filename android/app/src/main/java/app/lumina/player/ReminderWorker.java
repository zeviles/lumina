package app.lumina.player;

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
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.Calendar;
import java.util.concurrent.TimeUnit;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * "Remind me" while Lumina is closed. The app hands over the list (setReminders, see src/lib/reminders.ts, whose rules
 * these are): one job at the next known hour, and one twice a day for titles without a date. Each asks AniList one
 * public question for all of them, so it takes a second or two.
 */
public class ReminderWorker extends Worker {
    static final String PREFS = "lumina_reminders";
    private static final String CHANNEL = "reminders";
    private static final String NEXT = "lumina-reminder-next";
    private static final String DAILY = "lumina-reminders";

    public ReminderWorker(@NonNull Context ctx, @NonNull WorkerParameters params) {
        super(ctx, params);
    }

    static void schedule(Context ctx) throws Exception {
        WorkManager wm = WorkManager.getInstance(ctx);
        JSONArray list = new JSONArray(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("list", "[]"));
        if (list.length() == 0) {
            wm.cancelUniqueWork(NEXT);
            wm.cancelUniqueWork(DAILY);
            return;
        }
        Constraints net = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        long now = System.currentTimeMillis();
        long next = Long.MAX_VALUE;
        for (int i = 0; i < list.length(); i++) {
            long due = list.getJSONObject(i).optLong("due", 0);
            if (due > now) next = Math.min(next, due);
        }
        if (next == Long.MAX_VALUE) wm.cancelUniqueWork(NEXT);
        else wm.enqueueUniqueWork(NEXT, ExistingWorkPolicy.REPLACE,
            new OneTimeWorkRequest.Builder(ReminderWorker.class).setConstraints(net).setInitialDelay(next - now + 90_000, TimeUnit.MILLISECONDS).build());
        wm.enqueueUniquePeriodicWork(DAILY, ExistingPeriodicWorkPolicy.KEEP,
            new PeriodicWorkRequest.Builder(ReminderWorker.class, 12, TimeUnit.HOURS)
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build())
                .setInitialDelay(6, TimeUnit.HOURS).build());
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        // The app is in front: it looks by itself and says so there.
        if (MainActivity.inFront) return Result.success();
        try {
            JSONArray list = new JSONArray(p.getString("list", "[]"));
            if (list.length() == 0) return Result.success();
            JSONArray ids = new JSONArray();
            for (int i = 0; i < Math.min(50, list.length()); i++) ids.put(list.getJSONObject(i).getInt("id"));
            JSONObject body = new JSONObject()
                .put("query", "query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids) { id status startDate { year month day } nextAiringEpisode { episode airingAt } } } }")
                .put("variables", new JSONObject().put("ids", ids));
            OkHttpClient http = new OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).callTimeout(45, TimeUnit.SECONDS).build();
            Request q = new Request.Builder().url("https://graphql.anilist.co").header("Accept", "application/json")
                .post(RequestBody.create(body.toString(), MediaType.parse("application/json"))).build();
            JSONArray rows;
            try (Response r = http.newCall(q).execute()) {
                if (!r.isSuccessful()) android.util.Log.w("LuminaReminders", "AniList answered " + r.code());
                if (!r.isSuccessful() || r.body() == null) return getRunAttemptCount() < 3 ? Result.retry() : Result.success();
                rows = new JSONObject(r.body().string()).getJSONObject("data").getJSONObject("Page").getJSONArray("media");
            }
            long now = System.currentTimeMillis();
            JSONArray said = new JSONArray(p.getString("said", "[]"));
            JSONArray keep = new JSONArray();
            for (int i = 0; i < list.length(); i++) {
                JSONObject t = list.getJSONObject(i);
                JSONObject m = null;
                for (int j = 0; j < rows.length(); j++) if (rows.getJSONObject(j).getInt("id") == t.getInt("id")) m = rows.getJSONObject(j);
                if (m == null || !look(ctx, t, m, now, said)) keep.put(t);
            }
            p.edit().putString("list", keep.toString()).putString("said", said.toString()).apply();
            schedule(ctx);
            return Result.success();
        } catch (Exception e) {
            android.util.Log.w("LuminaReminders", "The look failed", e);
            return getRunAttemptCount() < 3 ? Result.retry() : Result.success();
        }
    }

    /** Tells you if there is something to tell. True: that was the last of it. */
    private static boolean look(Context ctx, JSONObject t, JSONObject m, long now, JSONArray said) throws Exception {
        int id = t.getInt("id");
        String title = t.optString("title", "A title you follow");
        String status = m.optString("status", "");
        JSONObject ep = m.isNull("nextAiringEpisode") ? null : m.optJSONObject("nextAiringEpisode");
        long due = ep != null ? ep.optLong("airingAt") * 1000 : day(m.optJSONObject("startDate"));
        long was = t.optLong("due", 0);
        t.put("due", due > now ? due : 0);
        if ("CANCELLED".equals(status)) return post(ctx, id, title, "It was cancelled", said, id + ":out");
        if ("out".equals(t.optString("what"))) {
            if (!"NOT_YET_RELEASED".equals(status) || (due > 0 && due <= now)) return post(ctx, id, title, t.optBoolean("manga") ? "Out now. The first chapters can be read" : "Out now", said, id + ":out");
            if (was == 0 && due > now) post(ctx, id, title, "It has a date: " + java.text.DateFormat.getDateInstance(java.text.DateFormat.LONG).format(new java.util.Date(due)), said, id + ":date");
            return false;
        }
        int had = t.optInt("ep", 0);
        int next = ep == null ? 0 : ep.optInt("episode");
        boolean over = "FINISHED".equals(status);
        boolean passed = had > 0 && (next > 0 ? next > had : over || (was > 0 && was <= now));
        if (passed) post(ctx, id, title, over ? "The last episode is out" : next - 1 > had ? "Episodes " + had + " to " + (next - 1) + " are out" : "Episode " + had + " is out", said, id + ":" + had);
        t.put("ep", next > 0 ? next : passed ? 0 : had);
        return over;
    }

    private static long day(JSONObject d) {
        if (d == null || d.isNull("year") || d.isNull("month") || d.isNull("day")) return 0;
        Calendar c = Calendar.getInstance();
        c.clear();
        c.set(d.optInt("year"), d.optInt("month") - 1, d.optInt("day"), 9, 0);
        return c.getTimeInMillis();
    }

    /** Says it, unless it was said before (the app may hand over a list from before it knew). Always true. */
    private static boolean post(Context ctx, int id, String title, String text, JSONArray said, String key) throws Exception {
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONArray told = new JSONArray(p.getString("told", "[]"));
        for (int i = 0; i < told.length(); i++) if (key.equals(told.getString(i))) return true;
        told.put(key);
        while (told.length() > 300) told.remove(0);
        p.edit().putString("told", told.toString()).apply();
        said.put(key);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return true;
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null)
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra("lumina.open", "title:" + id);
        PendingIntent pi = PendingIntent.getActivity(ctx, 90_000_000 + id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(ctx, CHANNEL) : new Notification.Builder(ctx);
        b.setSmallIcon(ctx.getApplicationInfo().icon).setContentTitle(title).setContentText(text).setContentIntent(pi).setAutoCancel(true);
        try {
            nm.notify("remind", id, b.build());
        } catch (SecurityException e) {
            /* notifications turned off */
        }
        return true;
    }
}
