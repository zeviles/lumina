package app.lumina.player;

import java.net.URL;

/** HLS playlist helpers (same logic as electron/hls.ts). */
final class Hls {
    interface Mapper { String map(String absUrl, String kind) throws Exception; }

    static String resolve(String base, String ref) throws Exception {
        return new URL(new URL(base), ref).toString();
    }

    static String rewrite(String text, String base, Mapper mapper) throws Exception {
        StringBuilder out = new StringBuilder();
        for (String line : text.split("\r?\n", -1)) {
            String t = line.trim();
            if (t.isEmpty()) { out.append(line).append('\n'); continue; }
            if (t.startsWith("#")) {
                String kind = t.startsWith("#EXT-X-KEY") ? "key" : t.startsWith("#EXT-X-MAP") ? "init" : "media";
                StringBuilder sb = new StringBuilder();
                java.util.regex.Matcher m = java.util.regex.Pattern.compile("URI=\"([^\"]+)\"").matcher(line);
                int last = 0;
                while (m.find()) {
                    sb.append(line, last, m.start());
                    sb.append("URI=\"").append(mapper.map(resolve(base, m.group(1)), kind)).append('"');
                    last = m.end();
                }
                sb.append(line.substring(last));
                out.append(sb).append('\n');
            } else {
                out.append(mapper.map(resolve(base, t), "seg")).append('\n');
            }
        }
        return out.toString();
    }

    /** Highest-bandwidth variant no taller than maxHeight (0 = any; the smallest if all are taller), or null for a media playlist. */
    static String bestVariant(String text, String base, int maxHeight) throws Exception {
        if (!text.contains("#EXT-X-STREAM-INF")) return null;
        String[] lines = text.split("\r?\n");
        long bestBw = -1, bestOver = Long.MAX_VALUE; String best = null;
        for (int i = 0; i < lines.length; i++) {
            if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("BANDWIDTH=(\\d+)").matcher(lines[i]);
            long bw = m.find() ? Long.parseLong(m.group(1)) : 0;
            int j = i + 1;
            while (j < lines.length && (lines[j].trim().isEmpty() || lines[j].trim().startsWith("#"))) j++;
            if (j >= lines.length) continue;
            java.util.regex.Matcher r = java.util.regex.Pattern.compile("RESOLUTION=(\\d+)x(\\d+)").matcher(lines[i]);
            long height = r.find() ? Math.max(Long.parseLong(r.group(2)), Math.round(Long.parseLong(r.group(1)) * 9 / 16.0)) : 0;
            long over = maxHeight > 0 && height > maxHeight * 1.05 ? height : 0;
            if (over < bestOver || (over == bestOver && bw > bestBw)) { bestOver = over; bestBw = bw; best = lines[j].trim(); }
        }
        return best == null ? null : resolve(base, best);
    }

    static String srtToVtt(String srt) {
        String body = srt.replace("\r", "").replaceFirst("^\uFEFF", "")
            .replaceAll("(\\d\\d:\\d\\d:\\d\\d),(\\d\\d\\d)", "$1.$2");
        return "WEBVTT\n\n" + body;
    }
}
