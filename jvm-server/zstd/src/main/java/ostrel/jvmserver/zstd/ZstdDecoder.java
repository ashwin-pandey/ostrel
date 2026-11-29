package ostrel.jvmserver.zstd;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Pure-Java Zstandard frame decoder (J3.4). Replaces the native JNI decoder that cannot load on iOS. */
public final class ZstdDecoder {
    /** Default cap on decoded size, against decompression bombs. */
    public static final long DEFAULT_MAX_OUTPUT = 64L << 20;

    private ZstdDecoder() {}

    public static byte[] decode(byte[] compressed) throws IOException {
        return decode(compressed, DEFAULT_MAX_OUTPUT);
    }

    /** Decodes one or more concatenated Zstandard frames. Throws IOException on malformed or truncated input,
     *  or when the output would exceed maxOutput bytes. */
    public static byte[] decode(byte[] compressed, long maxOutput) throws IOException {
        throw new UnsupportedOperationException("not implemented");
    }
}
