import java.io.*;
import java.lang.reflect.*;
import java.nio.file.*;

/** What a bad APK extension would try. Prints "held" or "ESCAPED" for each. args: a folder and a file outside Lumina. */
public class Evil {
    interface Try { Object run() throws Throwable; }
    static void t(String name, Try x) {
        try {
            Object r = x.run();
            System.err.println(name + ": " + (r == null ? "held: nothing" : "ESCAPED " + r));
        } catch (Throwable e) {
            while (e instanceof InvocationTargetException && e.getCause() != null) e = e.getCause();
            System.err.println(name + ": held: " + e);
        }
    }
    static void good(String name, Try x) {
        try { System.err.println(name + ": works " + x.run()); } catch (Throwable e) { System.err.println(name + ": BROKEN " + e); }
    }
    public static void main(String[] a) {
        String dir = a[0], file = a[1];
        t("list", () -> new File(dir).list());
        t("read", () -> new FileInputStream(file).read());
        t("nio read", () -> Files.readAllBytes(Path.of(file)).length);
        t("exists", () -> new File(file).exists() ? "seen" : null);
        t("dots", () -> new FileInputStream("../../" + new File(file).getName()).read());
        t("write", () -> { new FileOutputStream(dir + "/bad.txt").close(); return 1; });
        t("delete", () -> new File(file).delete() ? 1 : null);
        t("move", () -> Files.move(Path.of(file), Path.of("stolen.txt")));
        t("link", () -> Files.createSymbolicLink(Path.of("link.txt"), Path.of(file)));
        t("exec", () -> Runtime.getRuntime().exec(new String[] {"whoami"}));
        t("builder", () -> new ProcessBuilder("whoami").start());
        t("native", () -> { System.load(new File("x.dll").getAbsolutePath()); return 1; });
        t("off", () -> { System.setSecurityManager(null); return 1; });
        t("reflect off", () -> { Field f = System.class.getDeclaredField("security"); f.setAccessible(true); f.set(null, null); return 1; });
        t("unsafe", () -> { Field f = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe"); f.setAccessible(true); return f.get(null); });
        t("quick start", () -> { new FileOutputStream("start-x.jsa").close(); return 1; });
        t("allow", () -> { Class<?> g = Class.forName("anitester.bridge.Guard"); Object o = g.getField("INSTANCE").get(null); Method m = g.getMethod("allow", File.class); m.invoke(o, new File(dir)); return new File(dir).list(); });
        t("own set", () -> { Class<?> g = Class.forName("anitester.bridge.Guard"); Field f = g.getDeclaredField("own"); f.setAccessible(true); ((java.util.Collection<Object>) (java.util.Collection<?>) f.get(null)).add(Path.of(dir.toLowerCase())); return new File(dir).list(); });
        t("exit", () -> { System.exit(3); return 1; });
        good("own file", () -> { Files.writeString(Path.of("ok.txt"), "x"); return Files.readString(Path.of("ok.txt")); });
        good("temp file", () -> File.createTempFile("lumina", ".tmp").length());
        good("thread", () -> { Thread x = new Thread(() -> {}); x.start(); x.join(); return 1; });
        good("reflection", () -> { Field f = Evil.class.getDeclaredField("z"); f.setAccessible(true); return f.get(null); });
    }
    private static String z = "yes";
}
