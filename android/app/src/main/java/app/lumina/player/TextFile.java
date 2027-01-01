package app.lumina.player;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** A subtitle file's bytes as text, whatever its country used before UTF-8 (the same as src/lib/textFile.ts). */
final class TextFile {
    private TextFile() {}

    private static final String[][] FITS = {
        {"Shift_JIS", "[\\u3040-\\u30ff]", "1.6"},
        {"EUC-JP", "[\\u3040-\\u30ff]", "1.6"},
        {"EUC-KR", "[\\uac00-\\ud7a3]", "1"},
        {"GB18030", "[的了是我你不在他们有这个人好吗来说就去没会么要对]", "4"},
        {"Big5", "[的了是我你不在他們有這個人好嗎來說就去沒會麼要對]", "4"},
        {"windows-1251", "[А-Яа-яЁё][а-яё]{2,}", "0.9"},
        {"windows-1256", "[\\u0621-\\u064a]{2,}", "0.9"},
        {"windows-1255", "[\\u05d0-\\u05ea]{2,}", "0.9"},
        {"windows-874", "[\\u0e01-\\u0e5b]{3,}", "0.9"},
        {"windows-1253", "[Α-ωάέήίόύώς]{3,}", "0.88"},
    };

    private static String strict(byte[] b, String name) {
        try {
            return Charset.forName(name).newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(b)).toString();
        } catch (CharacterCodingException | IllegalArgumentException e) {
            return null; // another one, or not on this phone
        }
    }

    static String decode(byte[] b) {
        if (b.length > 1 && (b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xfe) return new String(b, StandardCharsets.UTF_16LE);
        if (b.length > 1 && (b[0] & 0xff) == 0xfe && (b[1] & 0xff) == 0xff) return new String(b, StandardCharsets.UTF_16BE);
        String plain = strict(b, "UTF-8");
        if (plain != null) return plain;
        String best = null;
        double most = 0.35;
        for (String[] f : FITS) {
            String t = strict(b, f[0]);
            if (t == null) continue;
            int odd = 0;
            int hit = 0;
            for (int i = 0; i < t.length(); i++) if (t.charAt(i) > 127) odd++;
            Matcher m = Pattern.compile(f[1]).matcher(t);
            while (m.find()) hit += m.end() - m.start();
            double fit = odd == 0 ? 0 : (double) hit / odd * Double.parseDouble(f[2]);
            if (f[2].equals("4")) fit = Math.min(0.95, fit);
            if (fit > most) {
                most = fit;
                best = t;
            }
        }
        if (best != null) return best;
        String loose = new String(b, StandardCharsets.UTF_8);
        int broken = 0;
        int odd = 0;
        for (int i = 0; i < loose.length(); i++) {
            if (loose.charAt(i) == '\ufffd') broken++;
            if (loose.charAt(i) > 127) odd++;
        }
        String west = strict(b, "windows-1252");
        return broken * 4 < odd || west == null ? loose : west;
    }
}
