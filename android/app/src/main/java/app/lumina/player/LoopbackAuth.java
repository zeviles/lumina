package app.lumina.player;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;

/**
 * One-shot HTTP server on 127.0.0.1:47561 that receives the AniList OAuth redirect from the system browser.
 * The token arrives in the URL fragment, so /callback serves a page that forwards it to /token.
 */
final class LoopbackAuth {
    static final int PORT = 47561;

    interface Result { void done(String token, String error); }

    private ServerSocket server;
    private volatile boolean finished;

    private static String page(String title, String body, String script) {
        return "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
            + "<title>" + title + "</title><style>body{background:#09080f;color:#f3effa;font:17px system-ui;display:grid;place-items:center;"
            + "min-height:100vh;margin:0;padding:24px;box-sizing:border-box}div{text-align:center;max-width:420px}h1{color:#bb86fc;font-size:22px}"
            + "a{display:inline-block;margin-top:14px;padding:12px 22px;border-radius:14px;background:#8e24aa;color:#fff;text-decoration:none}</style>"
            + "<div><h1>" + title + "</h1><p>" + body + "</p></div><script>" + script + "</script>";
    }

    synchronized void start(Result result) throws IOException {
        stop();
        finished = false;
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), PORT));
        final ServerSocket ss = server;
        Thread t = new Thread(() -> {
            while (!ss.isClosed() && !finished) {
                try (Socket s = ss.accept()) {
                    s.setSoTimeout(15000);
                    BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
                    String line = in.readLine();
                    if (line == null) continue;
                    String[] parts = line.split(" ");
                    String target = parts.length > 1 ? parts[1] : "/";
                    URI uri = URI.create("http://127.0.0.1" + target);
                    String html;
                    int code = 200;
                    String token = null, error = null;
                    if ("/callback".equals(uri.getPath())) {
                        html = page("Finishing login…", "One moment.",
                            "var p=new URLSearchParams(location.hash.slice(1));new URLSearchParams(location.search).forEach(function(v,k){p.set(k,v)});"
                                + "location.replace('/token?'+p.toString());");
                    } else if ("/token".equals(uri.getPath())) {
                        String q = uri.getRawQuery() == null ? "" : uri.getRawQuery();
                        for (String kv : q.split("&")) {
                            int i = kv.indexOf('=');
                            if (i < 0) continue;
                            String k = URLDecoder.decode(kv.substring(0, i), "UTF-8");
                            String v = URLDecoder.decode(kv.substring(i + 1), "UTF-8");
                            if (k.equals("access_token")) token = v;
                            if (k.equals("error_description") || (k.equals("error") && error == null)) error = v;
                        }
                        html = token != null
                            ? page("Logged in to Lumina", "You can go back to the app now.",
                                "setTimeout(function(){location.href='lumina://auth/done'},300)") .replace("</p></div>", "</p><a href='lumina://auth/done'>Return to Lumina</a></div>")
                            : page("Login failed", error == null ? "AniList did not return a token." : error.replaceAll("[<>&]", ""), "");
                    } else {
                        code = 404;
                        html = "Not found";
                    }
                    byte[] body = html.getBytes(StandardCharsets.UTF_8);
                    OutputStream out = s.getOutputStream();
                    out.write(("HTTP/1.1 " + code + " OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: "
                        + body.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                    out.write(body);
                    out.flush();
                    if (token != null || error != null) {
                        finished = true;
                        result.done(token, token != null ? null : (error == null ? "Login failed" : error));
                    }
                } catch (IOException | RuntimeException ignored) { /* a request that makes no sense must not end the login */ }
            }
            try { ss.close(); } catch (IOException ignored) { }
        }, "lumina-auth");
        t.setDaemon(true);
        t.start();
    }

    synchronized void stop() {
        finished = true;
        if (server != null) {
            try { server.close(); } catch (IOException ignored) { }
            server = null;
        }
    }
}
