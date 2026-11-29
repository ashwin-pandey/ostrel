package okhttp3.zstd;

import java.io.InputStream;
import okhttp3.CompressionInterceptor.DecompressionAlgorithm;
import okio.BufferedSource;
import okio.Okio;
import okio.Source;
import ostrel.jvmserver.zstd.ZstdDecoder;

/**
 * Drop-in for the native-backed {@code okhttp3.zstd.Zstd}: same class name and {@code INSTANCE} field, so extension
 * bytecode linked against the original works, but decoding is pure Java (the native library cannot load on iOS).
 */
public final class Zstd implements DecompressionAlgorithm {
    public static final Zstd INSTANCE = new Zstd();

    private Zstd() {}

    @Override public String getEncoding() {
        return "zstd";
    }

    @Override public Source decompress(BufferedSource compressedSource) {
        InputStream decoded = ZstdDecoder.wrap(compressedSource.inputStream(), ZstdDecoder.DEFAULT_MAX_OUTPUT);
        return Okio.source(decoded);
    }
}
