package study.math3;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.List;
import java.util.UUID;
import javax.net.ssl.*;

/** Protocol shared by the Android app and the desktop integration test. */
final class Link {
    static final int PORT = 43821;
    final String ip, pin;
    final int port;

    Link(String ip, String pin, int port) throws IOException {
        if (!ip.matches("(0|[1-9]\\d{0,2})(\\.(0|[1-9]\\d{0,2})){3}")) {
            throw new IOException("请输入电脑窗口显示的局域网 IPv4 地址。");
        }
        String[] parts = ip.split("\\.");
        byte[] address = new byte[4];
        for (int i = 0; i < parts.length; i++) {
            int value = Integer.parseInt(parts[i]);
            if (value > 255) throw new IOException("电脑地址中每一段都不能超过 255。");
            address[i] = (byte) value;
        }
        if (!InetAddress.getByAddress(address).isSiteLocalAddress()) {
            throw new IOException("请输入电脑窗口显示的局域网 IPv4 地址。");
        }
        this.ip = ip;
        this.pin = pin;
        this.port = port;
    }

    static Link discover() throws IOException {
        byte[] query = "MATH3_DISCOVER_1".getBytes(StandardCharsets.US_ASCII);
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setBroadcast(true);
            socket.setSoTimeout(1300);
            for (int attempt = 0; attempt < 2; attempt++) {
                socket.send(new DatagramPacket(query, query.length, InetAddress.getByName("255.255.255.255"), PORT));
                DatagramPacket result = new DatagramPacket(new byte[160], 160);
                try {
                    socket.receive(result);
                    String[] parts = new String(result.getData(), 0, result.getLength(), StandardCharsets.US_ASCII).split(" ");
                    if (parts.length == 3 && parts[0].equals("MATH3_1") && parts[2].matches("[0-9A-F]{64}")
                            && result.getAddress().getHostAddress().equals(parts[1])) {
                        return new Link(parts[1], parts[2], PORT);
                    }
                } catch (SocketTimeoutException ignored) { }
            }
        }
        throw new IOException("没找到电脑。请启动接收端，或输入电脑地址。");
    }

    private static String fingerprint(java.security.cert.Certificate cert) throws GeneralSecurityException {
        byte[] bytes = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
        StringBuilder hex = new StringBuilder();
        for (byte b : bytes) hex.append(String.format(java.util.Locale.ROOT, "%02X", b & 255));
        return hex.toString();
    }

    private static final class Pinned implements X509TrustManager {
        final String expected;
        String observed;

        Pinned(String expected) { this.expected = expected; }
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            if (chain == null || chain.length == 0) throw new CertificateException("No certificate");
            try {
                observed = fingerprint(chain[0]);
            } catch (GeneralSecurityException e) {
                throw new CertificateException(e);
            }
            if (!observed.equals(expected)) throw new CertificateException("Fingerprint mismatch");
            chain[0].checkValidity();
        }
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException("No client certificates");
        }
        public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    }

    private static SSLSocketFactory sockets(Pinned trust) throws GeneralSecurityException {
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[]{ trust }, null);
        return context.getSocketFactory();
    }

    // Manual address lookup reads only the public certificate. No code or image is sent.
    static Link inspect(String ip, int port) throws Exception {
        Link target = new Link(ip, "", port);
        Pinned probe = new Pinned("");
        try (SSLSocket socket = (SSLSocket) sockets(probe).createSocket()) {
            socket.connect(new InetSocketAddress(target.ip, port), 3500);
            socket.setSoTimeout(4000);
            socket.startHandshake();
        } catch (SSLException e) {
            if (probe.observed != null) return new Link(ip, probe.observed, port);
            throw e;
        }
        throw new SSLException("Missing certificate");
    }

    private HttpsURLConnection open(String route, String token) throws Exception {
        URL url = new URL("https", ip, port, "/v1/" + route);
        HttpsURLConnection c = (HttpsURLConnection) url.openConnection(Proxy.NO_PROXY);
        c.setSSLSocketFactory(sockets(new Pinned(pin)));
        c.setHostnameVerifier((host, session) -> {
            try {
                return ip.equals(host) && pin.equals(fingerprint(session.getPeerCertificates()[0]));
            } catch (GeneralSecurityException | SSLPeerUnverifiedException e) { return false; }
        });
        c.setConnectTimeout(4500);
        c.setReadTimeout(route.equals("batches") ? 30000 : 5000);
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("Connection", "close");
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        return c;
    }

    static final class Failure extends IOException {
        final int status;
        Failure(int status, String message) { super(message); this.status = status; }
    }

    private String result(HttpsURLConnection c, boolean pairing) throws IOException {
        int status = c.getResponseCode();
        if (status != 200) {
            String message;
            switch (status) {
                case 401: message = pairing ? "配对码有误，请核对电脑上的最新配对码。" : "配对已过期，请重新连接。"; break;
                case 409: message = "接收进度或内容不一致，请核对收件箱后重试。"; break;
                case 404: message = "请关闭电脑上的旧接收端，重新双击 Start.cmd。"; break;
                case 413: message = "图片过大，请重新选择。"; break;
                case 422: message = "图片格式异常，请重新拍摄。"; break;
                case 429: message = "配对尝试过多，请稍等一分钟再试。"; break;
                default: message = "电脑未能接收，请检查接收窗口后重试。";
            }
            throw new Failure(status, message);
        }
        try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            String response = r.readLine();
            if (response == null) throw new EOFException();
            return response;
        }
    }

    String pair(String code) throws Exception {
        if (!code.matches("[0-9]{6}")) throw new IOException("请输入 6 位配对码。");
        HttpsURLConnection c = open("pair", null);
        try {
            c.setRequestMethod("POST");
            c.setRequestProperty("X-Math3-Code", code);
            String token = result(c, true);
            if (!token.matches("[a-f0-9]{64}")) throw new IOException("无效的配对响应。");
            return token;
        } finally { c.disconnect(); }
    }

    boolean ready(String token) throws Exception {
        HttpsURLConnection c = open("status", token);
        try { return result(c, false).equals("ready"); }
        finally { c.disconnect(); }
    }

    private static byte[] field(String boundary, String name, String value) {
        return ("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + name + "\"\r\n\r\n"
                + value + "\r\n").getBytes(StandardCharsets.UTF_8);
    }

    String upload(String token, String id, String kind, String note, List<File> pages) throws Exception {
        return upload(token, id, kind, note, pages, ignored -> {});
    }

    String upload(String token, String id, String kind, String note, List<File> pages,
                  java.util.function.IntConsumer progress) throws Exception {
        if (pages.isEmpty()) throw new IOException("请先添加图片。");
        int offset = 0;
        while (offset < pages.size()) {
            int end = offset;
            long size = 0;
            // Leave room for multipart fields under the receiver's per-request limit.
            while (end < pages.size()) {
                long next = pages.get(end).length() + 256;
                if (end > offset && size + next > 24L * 1024 * 1024) break;
                size += next;
                end++;
            }
            String reply = uploadPart(token, id, kind, note, pages.subList(offset, end), offset, pages.size());
            if (end == pages.size()) {
                if (!reply.endsWith("_" + id)) throw new IOException("没有收到确认，请重试。");
                return reply;
            }
            if (!reply.equals("next " + end)) throw new IOException("接收进度不一致，请重试。");
            progress.accept(end);
            offset = end;
        }
        throw new IOException("没有收到确认，请重试。");
    }

    private String uploadPart(String token, String id, String kind, String note, List<File> pages,
                              int offset, int total) throws Exception {
        String boundary = "Math3" + UUID.randomUUID();
        byte[] idPart = field(boundary, "id", id), kindPart = field(boundary, "kind", kind);
        byte[] notePart = field(boundary, "note", note);
        byte[] header = ("--" + boundary + "\r\nContent-Disposition: form-data; name=\"page\"; filename=\"page.jpg\""
                + "\r\nContent-Type: image/jpeg\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
        byte[] end = ("--" + boundary + "--\r\n").getBytes(StandardCharsets.US_ASCII);
        long bytes = 0;
        for (File page : pages) bytes += page.length();
        long length = bytes + idPart.length + kindPart.length + notePart.length + end.length
                + (long) pages.size() * (header.length + 2);
        HttpsURLConnection c = open("batches/parts", token);
        try {
            c.setRequestProperty("X-Math3-Offset", Integer.toString(offset));
            c.setRequestProperty("X-Math3-Total", Integer.toString(total));
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
            c.setFixedLengthStreamingMode(length);
            try (OutputStream out = new BufferedOutputStream(c.getOutputStream())) {
                out.write(idPart);
                out.write(kindPart);
                out.write(notePart);
                byte[] buffer = new byte[65536];
                for (File page : pages) {
                    out.write(header);
                    try (InputStream in = new FileInputStream(page)) {
                        int n;
                        while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                    }
                    out.write('\r');
                    out.write('\n');
                }
                out.write(end);
            }
            return result(c, false);
        } finally { c.disconnect(); }
    }
}
