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

    /** The #EXT-X-STREAM-INF line of a variant. */
    private static String variantLine(String text, String base, String variant) throws Exception {
        String[] lines = text.split("\r?\n");
        for (int i = 0; i < lines.length; i++) {
            if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
            int j = i + 1;
            while (j < lines.length && (lines[j].trim().isEmpty() || lines[j].trim().startsWith("#"))) j++;
            if (j < lines.length && resolve(base, lines[j].trim()).equals(variant)) return lines[i];
        }
        return "";
    }
    private static String find(String re, String s) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(re).matcher(s);
        return m.find() ? m.group(1) : null;
    }
    static String variantSize(String text, String base, String variant) throws Exception {
        String s = variant == null ? null : find("RESOLUTION=(\\d+x\\d+)", variantLine(text, base, variant));
        return s == null ? "" : s;
    }

    /** The sound that goes with a variant when it has its own playlist: the language asked for, else the default. Null when it's in the video. */
    static String soundOf(String text, String base, String variant, String audio) throws Exception {
        String group = find("AUDIO=\"([^\"]+)\"", variantLine(text, base, variant));
        if (group == null) return null;
        java.util.regex.Pattern want = java.util.regex.Pattern.compile(
            "dub".equals(audio) ? "LANGUAGE=\"en|NAME=\"[^\"]*(eng|dub)" : "LANGUAGE=\"(ja|jp)|NAME=\"[^\"]*(jap|jpn|\u65e5\u672c)", java.util.regex.Pattern.CASE_INSENSITIVE);
        String first = null, def = null, wanted = null;
        for (String l : text.split("\r?\n")) {
            if (!l.startsWith("#EXT-X-MEDIA:") || !l.contains("TYPE=AUDIO") || !l.contains("GROUP-ID=\"" + group + "\"")) continue;
            if (first == null) first = l;
            if (def == null && l.contains("DEFAULT=YES")) def = l;
            if (wanted == null && audio != null && !audio.isEmpty() && want.matcher(l).find()) wanted = l;
        }
        String pick = wanted != null ? wanted : def != null ? def : first;
        String uri = pick == null ? null : find("URI=\"([^\"]+)\"", pick);
        return uri == null ? null : resolve(base, uri);
    }

    /** A small main playlist for a saved episode whose sound is a separate playlist. */
    static String withSound(String text, String base, String variant) throws Exception {
        String line = variantLine(text, base, variant).replaceAll("AUDIO=\"[^\"]*\"", "AUDIO=\"a\"").replaceAll(",(SUBTITLES|CLOSED-CAPTIONS|VIDEO)=(\"[^\"]*\"|NONE)", "");
        return "#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,AUTOSELECT=YES,URI=\"sound.m3u8\"\n" + line + "\nvideo.m3u8\n";
    }

    /** A main playlist for a picture whose sound is a playlist of its own (src/lib/soundTracks.ts), or null. */
    static String withSoundTracks(org.json.JSONObject stream) {
        org.json.JSONArray tracks = stream.optJSONArray("audioTracks");
        if (tracks == null) return null;
        StringBuilder out = new StringBuilder("#EXTM3U\n#EXT-X-VERSION:6\n");
        int n = 0;
        for (int i = 0; i < tracks.length(); i++) {
            org.json.JSONObject t = tracks.optJSONObject(i);
            String url = t == null ? "" : t.optString("url");
            if (!url.matches("(?i)^https?:.*") || url.matches("(?i).*\\.(m4a|aac|mp3|mp4|opus|ogg|flac)([?#].*)?$")) continue;
            String label = t.optString("label").replaceAll("[\"\\r\\n]", "").trim(), lang = t.optString("lang").replaceAll("[\"\\r\\n]", "").trim();
            out.append("#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"").append(label.isEmpty() ? "Audio " + (n + 1) : label).append("\",")
                .append(lang.isEmpty() ? "" : "LANGUAGE=\"" + lang + "\",").append("DEFAULT=").append(n++ == 0 ? "YES" : "NO").append(",AUTOSELECT=YES,URI=\"").append(url).append("\"\n");
        }
        if (n == 0) return null;
        return out.append("#EXT-X-STREAM-INF:BANDWIDTH=2500000,AUDIO=\"a\"\n").append(stream.optString("url")).append("\n").toString();
    }

    /** One file of a subtitle playlist: where it begins and how long it is. */
    static final class SubPiece {
        final String url; final double start, secs; String text = "";
        SubPiece(String url, double start, double secs) { this.url = url; this.start = start; this.secs = secs; }
    }
    static boolean isPlaylist(String text) { return text.replaceFirst("^\uFEFF", "").trim().startsWith("#EXTM3U"); }

    static java.util.List<SubPiece> subPieces(String text, String base) throws Exception {
        java.util.List<SubPiece> out = new java.util.ArrayList<>();
        double start = 0, secs = 0;
        for (String raw : text.split("\r?\n")) {
            String line = raw.trim();
            if (line.startsWith("#EXTINF:")) {
                try { secs = Double.parseDouble(line.substring(8).split(",")[0].trim()); } catch (NumberFormatException e) { secs = 0; }
            } else if (!line.isEmpty() && !line.startsWith("#")) {
                out.add(new SubPiece(new java.net.URL(new java.net.URL(base), line).toString(), start, secs));
                start += secs;
                secs = 0;
            }
        }
        return out;
    }
    private static double seconds(String t) {
        double s = 0;
        for (String p : t.replace(',', '.').split(":")) {
            double v = 0;
            try { v = Double.parseDouble(p); } catch (NumberFormatException ignored) { }
            s = s * 60 + v;
        }
        return s;
    }
    private static String stamp(double s) {
        long ms = Math.max(0, Math.round(s * 1000));
        return String.format(java.util.Locale.ROOT, "%02d:%02d:%02d.%03d", ms / 3600000, ms / 60000 % 60, ms / 1000 % 60, ms % 1000);
    }
    /** The pieces of a subtitle playlist as one WebVTT file (joinVtt in src/lib/subPlaylist.ts, keep both the same). */
    static String joinVtt(java.util.List<SubPiece> pieces) {
        java.util.regex.Pattern cueLine = java.util.regex.Pattern.compile("([\\d:.,]+)\\s*-->\\s*([\\d:.,]+)(.*)");
        java.util.List<java.util.List<Object[]>> all = new java.util.ArrayList<>();
        java.util.List<Double> clocks = new java.util.ArrayList<>();
        boolean mapped = !pieces.isEmpty(), moving = false, ownTime = false;
        for (SubPiece p : pieces) {
            String text = p.text.replaceFirst("^\uFEFF", "").replace("\r", "");
            java.util.regex.Matcher map = java.util.regex.Pattern.compile("X-TIMESTAMP-MAP=([^\n]*)").matcher(text);
            String m = map.find() ? map.group(1) : "";
            java.util.regex.Matcher ticks = java.util.regex.Pattern.compile("MPEGTS:(\\d+)").matcher(m);
            java.util.regex.Matcher local = java.util.regex.Pattern.compile("LOCAL:([\\d:.]+)").matcher(m);
            Double clock = ticks.find() && local.find() ? Double.valueOf(Double.parseDouble(ticks.group(1)) / 90000 - seconds(local.group(1))) : null;
            clocks.add(clock);
            if (clock == null) mapped = false;
            java.util.List<Object[]> cues = new java.util.ArrayList<>();
            boolean within = true;
            for (String block : text.split("\n{2,}")) {
                String[] lines = block.split("\n", -1);
                for (int i = 0; i < lines.length; i++) {
                    if (!lines[i].contains("-->")) continue;
                    java.util.regex.Matcher c = cueLine.matcher(lines[i]);
                    if (c.find()) {
                        double to = seconds(c.group(2));
                        if (to > p.secs + 1) within = false;
                        cues.add(new Object[] {seconds(c.group(1)), to, c.group(3), String.join("\n", java.util.Arrays.copyOfRange(lines, i + 1, lines.length))});
                    }
                    break;
                }
            }
            if (!cues.isEmpty() && p.start > p.secs + 2 && within) ownTime = true;
            all.add(cues);
        }
        if (mapped) for (Double c : clocks) if (Math.abs(c - clocks.get(0)) > 0.5) moving = true;
        java.util.LinkedHashSet<String> out = new java.util.LinkedHashSet<>();
        for (int i = 0; i < all.size(); i++) {
            double by = moving ? clocks.get(i) - clocks.get(0) : ownTime ? pieces.get(i).start : 0;
            for (Object[] c : all.get(i)) {
                if (((String) c[3]).trim().isEmpty()) continue;
                out.add(stamp((Double) c[0] + by) + " --> " + stamp((Double) c[1] + by) + c[2] + "\n" + c[3]);
            }
        }
        return "WEBVTT\n\n" + String.join("\n\n", out) + "\n";
    }

    static String srtToVtt(String srt) {
        String body = srt.replace("\r", "").replaceFirst("^\uFEFF", "")
            .replaceAll("(\\d\\d:\\d\\d:\\d\\d),(\\d\\d\\d)", "$1.$2");
        return "WEBVTT\n\n" + body;
    }

    /** ASS "h:mm:ss.cc" to "hh:mm:ss.mmm". */
    private static String assTime(String t) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(\\d+):(\\d\\d):(\\d\\d)[.,](\\d+)").matcher(t.trim());
        if (!m.find()) return "00:00:00.000";
        String h = m.group(1).length() < 2 ? "0" + m.group(1) : m.group(1);
        String ms = (m.group(4) + "000").substring(0, 3);
        return h + ":" + m.group(2) + ":" + m.group(3) + "." + ms;
    }

    /**
     * Any subtitle file a source gives (WebVTT, SRT, ASS / SSA) as WebVTT, like the player reads them (subToVtt in
     * electron/hls.ts, keep both the same). ASS saved as "SRT with a WebVTT header" left downloads without subtitles.
     */
    static String subToVtt(String raw) {
        String text = raw.replaceFirst("^﻿", "").replace("\r", "");
        if (text.trim().startsWith("WEBVTT")) return text;
        boolean ass = java.util.regex.Pattern.compile("^\\[Script Info\\]", java.util.regex.Pattern.MULTILINE | java.util.regex.Pattern.CASE_INSENSITIVE).matcher(text).find()
            || java.util.regex.Pattern.compile("^Dialogue:", java.util.regex.Pattern.MULTILINE).matcher(text).find();
        if (!ass) return srtToVtt(text);
        int events = text.toLowerCase().indexOf("[events]");
        java.util.regex.Matcher fm = java.util.regex.Pattern.compile("^Format:\\s*(.*)$", java.util.regex.Pattern.MULTILINE).matcher(text.substring(Math.max(0, events)));
        java.util.List<String> format = new java.util.ArrayList<>();
        if (fm.find()) for (String f : fm.group(1).split(",")) format.add(f.trim().toLowerCase());
        else for (String f : new String[] {"layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"}) format.add(f);
        int iS = format.indexOf("start"), iE = format.indexOf("end"), iT = format.indexOf("text");
        if (iS < 0 || iE < 0 || iT < 0) return srtToVtt(text);
        StringBuilder out = new StringBuilder("WEBVTT\n\n");
        for (String line : text.split("\n")) {
            if (!line.startsWith("Dialogue:")) continue;
            String[] parts = line.substring(9).split(",", -1);
            if (parts.length <= iT) continue;
            StringBuilder rawBody = new StringBuilder(parts[iT]);
            for (int k = iT + 1; k < parts.length; k++) rawBody.append(',').append(parts[k]);
            String b = rawBody.toString();
            if (b.matches("(?s).*\\{[^}]*\\\\p[1-9].*")) continue; // drawings for on-screen signs, not words
            String body = b.replaceAll("\\{[^}]*\\}", "").replaceAll("(?i)\\\\N", "\n").replace("\\h", " ").replaceAll("\n\\s*\n", "\n").trim(); // an empty line would end the cue
            if (!body.isEmpty()) out.append(assTime(parts[iS])).append(" --> ").append(assTime(parts[iE])).append('\n').append(body).append("\n\n");
        }
        // The file itself goes along, packed: the player draws its signs and menus where they belong (src/lib/subCues.ts).
        try {
            java.io.ByteArrayOutputStream packed = new java.io.ByteArrayOutputStream();
            try (java.util.zip.GZIPOutputStream z = new java.util.zip.GZIPOutputStream(packed)) {
                z.write(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            out.append("NOTE lumina-ass\n").append(android.util.Base64.encodeToString(packed.toByteArray(), android.util.Base64.NO_WRAP)).append('\n');
        } catch (java.io.IOException ignored) { /* the plain lines are enough */ }
        return out.toString();
    }
}
