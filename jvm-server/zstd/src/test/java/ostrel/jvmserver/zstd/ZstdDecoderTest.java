package ostrel.jvmserver.zstd;

import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;

/** Dependency-free test runner: exits non-zero on any failure. Fixtures were made with the reference zstd tool. */
public final class ZstdDecoderTest {
    private static int failures = 0;

    public static void main(String[] args) throws Exception {
        roundTrip("empty", "empty");
        roundTrip("small", "small");
        roundTrip("text", "text");
        roundTrip("text-checksum", "text");   // frame with content checksum
        roundTrip("noise", "noise");          // incompressible: raw blocks
        roundTrip("multiframe", "multiframe"); // concatenated frames
        rejects("truncated");
        rejects("noise.raw");                 // not a zstd frame at all (bad magic)
        if (failures > 0) { System.err.println(failures + " failed"); System.exit(1); }
        System.out.println("all passed");
    }

    private static void roundTrip(String zst, String raw) throws Exception {
        String name = "decodes " + zst;
        try {
            byte[] got = ZstdDecoder.decode(read(zst.endsWith(".raw") ? zst : zst + ".zst"));
            byte[] want = read(raw + ".raw");
            check(name, Arrays.equals(got, want));
        } catch (Throwable t) { fail(name, t); }
    }

    private static void rejects(String file) {
        String name = "rejects " + file;
        try {
            ZstdDecoder.decode(read(file.contains(".") ? file : file + ".zst"));
            fail(name, new AssertionError("expected IOException"));
        } catch (IOException expected) {
            check(name, true);
        } catch (Throwable t) { fail(name, t); }
    }

    private static byte[] read(String f) throws IOException {
        try (InputStream in = ZstdDecoderTest.class.getResourceAsStream("/fixtures/" + f)) {
            if (in == null) throw new IOException("missing fixture " + f);
            return in.readAllBytes();
        }
    }

    private static void check(String name, boolean ok) {
        if (ok) System.out.println("ok   " + name); else fail(name, new AssertionError("mismatch"));
    }

    private static void fail(String name, Throwable t) { failures++; System.out.println("FAIL " + name + ": " + t); }
}
