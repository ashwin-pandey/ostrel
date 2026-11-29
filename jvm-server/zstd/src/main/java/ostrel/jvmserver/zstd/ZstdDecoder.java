package ostrel.jvmserver.zstd;

import java.io.IOException;

/** Pure-Java Zstandard frame decoder (J3.4). Replaces the native JNI decoder that cannot load on iOS. */
public final class ZstdDecoder {
    private ZstdDecoder() {}

    /** Decodes one or more concatenated Zstandard frames. Throws IOException on malformed or truncated input. */
    public static byte[] decode(byte[] compressed) throws IOException {
        throw new UnsupportedOperationException("not implemented");
    }
}
