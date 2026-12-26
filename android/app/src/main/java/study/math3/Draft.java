package study.math3;

import android.content.*;
import android.graphics.*;
import android.net.Uri;
import java.io.*;
import java.util.*;

/** Only the app's own converted copies are used. Originals remain in the gallery. */
final class Draft {
    private final Context context;
    private final SharedPreferences prefs;

    Draft(Context context, SharedPreferences prefs) {
        this.context = context;
        this.prefs = prefs;
    }

    List<String> names() {
        List<String> result = new ArrayList<>();
        for (String name : prefs.getString("pages", "").split(",")) {
            if (!name.isEmpty()) result.add(name);
        }
        return result;
    }

    File file(String name) {
        if (!name.matches("[a-f0-9-]{36}\\.jpg")) throw new IllegalArgumentException();
        return new File(context.getFilesDir(), name);
    }

    String kind() { return prefs.getString("kind", "problem"); }
    String note() { return prefs.getString("note", ""); }

    void edit(String kind, String note) {
        if ((!kind.equals("problem") && !kind.equals("book")) || note.length() > 300) return;
        if (!kind().equals(kind) || !note().equals(note)) {
            prefs.edit().putString("kind", kind).putString("note", note).remove("id").apply();
        }
    }

    private void save(List<String> names) throws IOException {
        if (!prefs.edit().putString("pages", String.join(",", names)).remove("id").commit())
            throw new IOException("无法保存草稿，请检查手机存储空间。");
    }

    void moveOrRemove(int index, int direction) throws IOException {
        List<String> pages = names();
        if (index < 0 || index >= pages.size()) return;
        if (direction == 0) {
            String removed = pages.remove(index);
            save(pages);
            file(removed).delete();
        } else if (Math.abs(direction) == 1 && index + direction >= 0 && index + direction < pages.size()) {
            Collections.swap(pages, index, index + direction);
            save(pages);
        }
    }

    private static Bitmap decode(ImageDecoder.Source source, int max) throws IOException {
        return ImageDecoder.decodeBitmap(source, (decoder, info, ignored) -> {
            int width = info.getSize().getWidth(), height = info.getSize().getHeight();
            double scale = Math.min(1d, (double) max / Math.max(width, height));
            decoder.setTargetSize(Math.max(1, (int) (width * scale)), Math.max(1, (int) (height * scale)));
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB));
        });
    }

    void add(Uri uri) throws IOException {
        ImageDecoder.Source src;
        if (uri == null) src = ImageDecoder.createSource(CameraProvider.output(context));
        else {
            if (!"content".equals(uri.getScheme())) throw new IOException("请选择相册图片。");
            src = ImageDecoder.createSource(context.getContentResolver(), uri);
        }
        addImage(src);
    }

    void addImage(ImageDecoder.Source src) throws IOException {
        List<String> pages = names();
        Bitmap bitmap = decode(src, 2800);
        String name = UUID.randomUUID() + ".jpg";
        File out = file(name);
        try {
            if (bitmap.hasAlpha()) {
                Bitmap flat = Bitmap.createBitmap(bitmap.getWidth(), bitmap.getHeight(), Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(flat);
                canvas.drawColor(Color.WHITE);
                canvas.drawBitmap(bitmap, 0, 0, null);
                bitmap.recycle();
                bitmap = flat;
            }
            for (int quality : new int[]{92, 83, 72}) {
                try (FileOutputStream stream = new FileOutputStream(out)) {
                    if (!bitmap.compress(Bitmap.CompressFormat.JPEG, quality, stream)) throw new IOException();
                }
                if (out.length() <= 4 * 1024 * 1024) {
                    pages.add(name);
                    save(pages);
                    return;
                }
            }
            throw new IOException("图片过大，请尝试裁剪后选择。");
        } finally {
            bitmap.recycle();
            if (!pages.contains(name)) out.delete();
        }
    }

    InputStream image(String name, boolean small) throws IOException {
        File source = file(name);
        if (!small) return new FileInputStream(source);
        Bitmap preview = decode(ImageDecoder.createSource(source), 440);
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            preview.compress(Bitmap.CompressFormat.JPEG, 85, bytes);
            return new ByteArrayInputStream(bytes.toByteArray());
        } finally { preview.recycle(); }
    }

    void send(Link link, String token, java.util.function.IntConsumer progress) throws Exception {
        List<File> files = new ArrayList<>();
        for (String name : names()) {
            File page = file(name);
            if (!page.isFile()) throw new IOException("有图片丢失，请移除后重新添加。");
            files.add(page);
        }
        if (files.isEmpty()) throw new IOException("请先添加图片。");
        String id = prefs.getString("id", null);
        if (id == null) {
            id = UUID.randomUUID().toString();
            if (!prefs.edit().putString("id", id).commit()) throw new IOException("无法保存草稿。");
        }
        link.upload(token, id, kind(), note(), files, progress);
        String receipt = (kind().equals("book") ? "课本" : "题目") + " · " + files.size() + " 页";
        if (!prefs.edit().putString("receipt", receipt).putLong("sent", System.currentTimeMillis())
                .remove("pages").remove("note").remove("id").commit())
            throw new IOException("电脑已收到，手机草稿清理失败。");
        for (File f : files) f.delete();
    }
}
