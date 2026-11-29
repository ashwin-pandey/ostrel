package ostrel.jvmserver.zstd;

import io.airlift.compress.zstd.ZstdInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Pure-Java Zstandard frame decoder (J3.4), a thin guard around aircompressor (Apache-2.0). Replaces the native
 * JNI decoder that cannot load on iOS. Malformed input and oversized output surface as IOException.
 */
public final class ZstdDecoder {
    /** Default cap on decoded size, against decompression bombs. */
    public static final long DEFAULT_MAX_OUTPUT = 64L << 20;

    private ZstdDecoder() {}

    /** Streaming decode of one or more concatenated frames. Reads throw IOException on malformed or truncated
     *  input, or once more than maxOutput bytes have been produced. Closing it closes {@code compressed}. */
    public static InputStream wrap(InputStream compressed, long maxOutput) {
        return new Guarded(new ZstdInputStream(compressed), maxOutput);
    }

    public static byte[] decode(byte[] compressed) throws IOException {
        return decode(compressed, DEFAULT_MAX_OUTPUT);
    }

    /** Decodes one or more concatenated Zstandard frames. Throws IOException on malformed or truncated input,
     *  or when the output would exceed maxOutput bytes. */
    public static byte[] decode(byte[] compressed, long maxOutput) throws IOException {
        if (compressed.length == 0) throw new IOException("empty input");
        ByteArrayOutputStream out = new ByteArrayOutputStream(Math.min(compressed.length * 4, 1 << 20));
        try (InputStream in = wrap(new ByteArrayInputStream(compressed), maxOutput)) {
            in.transferTo(out);
        }
        return out.toByteArray();
    }

    /** Converts the library's unchecked errors to IOException and enforces the output cap. */
    private static final class Guarded extends FilterInputStream {
        private final long max;
        private long produced = 0;

        Guarded(InputStream in, long max) {
            super(in);
            this.max = max;
        }

        @Override public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n == -1 ? -1 : one[0] & 0xff;
        }

        @Override public int read(byte[] b, int off, int len) throws IOException {
            int n;
            try {
                n = in.read(b, off, len);
            } catch (RuntimeException e) {
                throw new IOException("malformed zstd data: " + e.getMessage(), e);
            }
            if (n > 0) {
                produced += n;
                if (produced > max) throw new IOException("decoded size exceeds " + max);
            }
            return n;
        }

        @Override public long skip(long n) throws IOException {
            byte[] sink = new byte[(int) Math.min(n, 8192)];
            long done = 0;
            while (done < n) {
                int r = read(sink, 0, (int) Math.min(sink.length, n - done));
                if (r < 0) break;
                done += r;
            }
            return done;
        }

        @Override public boolean markSupported() { return false; }
    }
}
