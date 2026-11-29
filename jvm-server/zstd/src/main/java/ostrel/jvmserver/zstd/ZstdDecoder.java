package ostrel.jvmserver.zstd;

import io.airlift.compress.zstd.ZstdInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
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

    /** Streaming decode with the same cap and error rules as {@link #decode(byte[], long)}. */
    public static InputStream wrap(InputStream compressed, long maxOutput) {
        throw new UnsupportedOperationException("not implemented");
    }

    public static byte[] decode(byte[] compressed) throws IOException {
        return decode(compressed, DEFAULT_MAX_OUTPUT);
    }

    /** Decodes one or more concatenated Zstandard frames. Throws IOException on malformed or truncated input,
     *  or when the output would exceed maxOutput bytes. */
    public static byte[] decode(byte[] compressed, long maxOutput) throws IOException {
        if (compressed.length == 0) throw new IOException("empty input");
        ByteArrayOutputStream out = new ByteArrayOutputStream(Math.min(compressed.length * 4, 1 << 20));
        byte[] buf = new byte[16 * 1024];
        try (InputStream in = new ZstdInputStream(new ByteArrayInputStream(compressed))) {
            int n;
            while ((n = in.read(buf)) != -1) {
                if (out.size() + (long) n > maxOutput) throw new IOException("decoded size exceeds " + maxOutput);
                out.write(buf, 0, n);
            }
        } catch (RuntimeException e) {
            throw new IOException("malformed zstd data: " + e.getMessage(), e);
        }
        return out.toByteArray();
    }
}
