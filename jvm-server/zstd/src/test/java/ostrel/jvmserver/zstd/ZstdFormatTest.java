package ostrel.jvmserver.zstd;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Random;
import java.util.TreeSet;

/** Format coverage beyond the basics: levels, block types, frame variants, hostile input. Fixtures: tools/make-fixtures.sh. */
public final class ZstdFormatTest {
    private static int failures = 0;

    interface T { void run() throws Exception; }

    public static void main(String[] args) throws Exception {
        for (String name : fixtureNames()) {
            if (name.startsWith("long27") || name.startsWith("needs") || name.startsWith("skippable")) continue;
            String raw = name.substring(0, name.indexOf('-'));
            test("decodes " + name, () -> eq(read("more/" + raw + ".raw"), ZstdDecoder.decode(read("more/" + name + ".zst"))));
        }
        test("skips a leading skippable frame", () ->
            eq("hello ostrel\n".getBytes(StandardCharsets.UTF_8), ZstdDecoder.decode(read("more/skippable-first.zst"))));
        test("refuses a frame that needs a dictionary", () -> refuses("more/needs-dict.zst"));
        test("refuses a window larger than the limit", () -> refuses("more/long27.zst"));
        test("a corrupted frame is an IOException or valid output, never another error, never a hang", ZstdFormatTest::fuzz);
        test("every truncation of a frame is an IOException", ZstdFormatTest::truncations);
        test("the decoder references no sun.misc, JNI or reflection", ZstdFormatTest::noUnsafeCode);
        if (failures > 0) { System.err.println(failures + " failed"); System.exit(1); }
        System.out.println("all passed");
    }

    private static void refuses(String f) throws Exception {
        try { ZstdDecoder.decode(read(f)); throw new AssertionError("expected IOException"); }
        catch (IOException expected) {}
    }

    private static void fuzz() throws Exception {
        Random r = new Random(42);
        for (String name : new String[] {"json-l3", "json-l19", "mixed-l1", "big-l19", "json-nosize"}) {
            byte[] good = read("more/" + name + ".zst");
            for (int i = 0; i < 150; i++) {
                byte[] bad = good.clone();
                for (int k = 0, n = 1 + r.nextInt(3); k < n; k++) bad[r.nextInt(bad.length)] ^= (byte) (1 + r.nextInt(255));
                long t0 = System.nanoTime();
                try { ZstdDecoder.decode(bad, 1 << 20); } catch (IOException expected) {}
                catch (Throwable t) { throw new AssertionError(name + " iteration " + i + ": " + t, t); }
                if ((System.nanoTime() - t0) / 1_000_000 > 3000) throw new AssertionError(name + " iteration " + i + " too slow");
            }
        }
    }

    private static void truncations() throws Exception {
        byte[] good = read("more/mixed-l3.zst");
        for (int len = 0; len < good.length; len += Math.max(1, good.length / 400)) {
            byte[] cut = Arrays.copyOf(good, len);
            try { ZstdDecoder.decode(cut); throw new AssertionError("accepted a frame cut at " + len); }
            catch (IOException expected) {}
        }
    }

    private static void noUnsafeCode() throws Exception {
        File dir = new File(ZstdDecoder.class.getProtectionDomain().getCodeSource().getLocation().toURI());
        File pkg = new File(dir, "ostrel/jvmserver/zstd");
        File[] classes = pkg.listFiles((d, n) -> n.endsWith(".class") && !n.contains("Test"));
        if (classes == null || classes.length == 0) throw new AssertionError("no classes found in " + pkg);
        for (File c : classes) {
            String text = new String(Files.readAllBytes(c.toPath()), StandardCharsets.ISO_8859_1);
            for (String bad : new String[] {"sun/misc", "jdk/internal", "io/airlift", "java/lang/reflect", "java/lang/invoke", "loadLibrary"})
                if (text.contains(bad)) throw new AssertionError(c.getName() + " mentions " + bad);
        }
    }

    private static TreeSet<String> fixtureNames() throws URISyntaxException {
        File[] files = new File(ZstdFormatTest.class.getResource("/fixtures/more/").toURI()).listFiles((d, n) -> n.endsWith(".zst"));
        TreeSet<String> names = new TreeSet<>();
        for (File f : files) names.add(f.getName().replaceAll("\\.zst$", ""));
        return names;
    }

    private static byte[] read(String f) throws IOException {
        try (InputStream in = ZstdFormatTest.class.getResourceAsStream("/fixtures/" + f)) {
            if (in == null) throw new IOException("missing fixture " + f);
            return in.readAllBytes();
        }
    }

    private static void eq(byte[] want, byte[] got) { if (!Arrays.equals(want, got)) throw new AssertionError("output differs (" + want.length + " vs " + got.length + " bytes)"); }

    private static void test(String name, T t) {
        try { t.run(); System.out.println("ok   " + name); }
        catch (Throwable e) { failures++; System.out.println("FAIL " + name + ": " + e); }
    }
}
