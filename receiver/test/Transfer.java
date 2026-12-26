package study.math3;

import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.File;
import java.util.*;
import java.util.List;
import javax.imageio.ImageIO;
import javax.net.ssl.SSLException;

class Transfer {
    public static void main(String[] args) throws Exception {
        for (String invalid : List.of("127.0.0.1", "8.8.8.8", "example.org", "192.168.1.999")) {
            try {
                new Link(invalid, "", Link.PORT);
                throw new AssertionError("Non-LAN address accepted");
            } catch (java.io.IOException expected) { }
        }
        Link pc = Link.inspect(args[0], Integer.parseInt(args[1]));
        if (!pc.pin.equals(args[2])) throw new AssertionError("Wrong identity");
        try {
            new Link(pc.ip, "0".repeat(64), pc.port).pair(args[3]);
            throw new AssertionError("Wrong certificate accepted");
        } catch (SSLException expected) { }
        try {
            pc.pair("000000");
            throw new AssertionError("Wrong code accepted");
        } catch (Link.Failure e) { if (e.status != 401) throw e; }
        String token = pc.pair(args[3]);
        if (!pc.ready(token)) throw new AssertionError("Not connected");
        if (args.length > 5) {
            largeBatch(pc, token, new File(args[4]));
            return;
        }
        try {
            pc.pair(args[3]);
            throw new AssertionError("Pairing code reused");
        } catch (Link.Failure e) { if (e.status != 401) throw e; }
        File first = new File(args[4], "first.jpg"), second = new File(args[4], "second.jpg");
        BufferedImage page = new BufferedImage(320, 240, BufferedImage.TYPE_INT_RGB);
        Graphics g = page.getGraphics();
        g.setColor(Color.WHITE);
        g.fillRect(0, 0, 320, 240);
        g.setColor(Color.BLUE);
        g.drawString("1. x + 2 = 4", 20, 50);
        ImageIO.write(page, "jpg", first);
        g.drawString("2. y = x + 3", 20, 100);
        ImageIO.write(page, "jpg", second);
        g.dispose();
        List<File> pages = List.of(first, second);
        String id = UUID.randomUUID().toString();
        String note = "第二页怎么推导？";
        String name = pc.upload(token, id, "book", note, pages);
        if (!name.equals(pc.upload(token, id, "book", note, pages))) throw new AssertionError("Retry");
        try {
            pc.upload(token, id, "book", "changed", pages);
            throw new AssertionError("Duplicate overwrote data");
        } catch (Link.Failure e) { if (e.status != 409) throw e; }
    }

    private static void largeBatch(Link pc, String token, File root) throws Exception {
        File large = new File(root, "large.jpg");
        BufferedImage image = new BufferedImage(1600, 1200, BufferedImage.TYPE_INT_RGB);
        Random noise = new Random(42);
        int[] pixels = ((java.awt.image.DataBufferInt) image.getRaster().getDataBuffer()).getData();
        for (int i = 0; i < pixels.length; i++) pixels[i] = noise.nextInt();
        ImageIO.write(image, "jpg", large);
        List<File> pages = new ArrayList<>(Collections.nCopies(40, large));
        pages.set(0, new File(root, "first.jpg"));
        pages.set(39, new File(root, "second.jpg"));
        if (large.length() * 38 <= 32L * 1024 * 1024) throw new AssertionError("Fixture too small");
        String id = UUID.randomUUID().toString();
        try {
            pc.upload(token, id, "book", "连续拍摄", pages, sent -> {
                throw new java.util.concurrent.CancellationException();
            });
            throw new AssertionError("Expected multiple requests");
        } catch (java.util.concurrent.CancellationException expected) { }
        if (new File(root, "inbox").list().length != 1) throw new AssertionError("Partial batch published");
        List<Integer> progress = new ArrayList<>();
        String batch = pc.upload(token, id, "book", "连续拍摄", pages, progress::add);
        if (progress.isEmpty() || progress.get(0) <= 0) throw new AssertionError("No progress");
        if (!batch.equals(pc.upload(token, id, "book", "连续拍摄", pages))) throw new AssertionError("Duplicate");
    }
}
