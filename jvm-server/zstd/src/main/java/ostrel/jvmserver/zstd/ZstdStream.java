package ostrel.jvmserver.zstd;

import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;

/**
 * Streaming Zstandard decoder (RFC 8878) in plain Java: no native code, no sun.misc, no reflection. Memory is
 * bounded by the frame's window (at most {@link #MAX_WINDOW}) plus a few blocks. Dictionaries are not supported
 * (frames that need one are refused). Any malformed input surfaces as IOException.
 */
final class ZstdStream extends InputStream {
    /** Largest window we are willing to allocate. */
    static final int MAX_WINDOW = 16 << 20;
    private static final int MAX_BLOCK = 128 << 10;
    private static final int MAGIC = 0xFD2FB528;
    private static final int SKIP_MAGIC_MASK = 0xFFFFFFF0;
    private static final int SKIP_MAGIC = 0x184D2A50;

    // ---- constant tables (RFC 8878 section 3.1.1.3.2) ----
    private static final short[] LL_DEFAULT = {4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1};
    private static final short[] ML_DEFAULT = {1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1};
    private static final short[] OF_DEFAULT = {1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1};
    private static final int[] LL_BASE = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 40, 48, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536};
    private static final int[] LL_BITS = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
    private static final int[] ML_BASE = {3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 37, 39, 41, 43, 47, 51, 59, 67, 83, 99, 131, 259, 515, 1027, 2051, 4099, 8195, 16387, 32771, 65539};
    private static final int[] ML_BITS = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
    private static final Fse LL_PREDEFINED = Fse.build(LL_DEFAULT, 6, LL_DEFAULT.length);
    private static final Fse ML_PREDEFINED = Fse.build(ML_DEFAULT, 6, ML_DEFAULT.length);
    private static final Fse OF_PREDEFINED = Fse.build(OF_DEFAULT, 5, OF_DEFAULT.length);

    private final InputStream in;
    private int frames = 0;
    private boolean inFrame = false;
    private boolean ended = false;

    // output window: [0, pos) holds history and decoded bytes; [rd, pos) is not yet read by the caller
    private byte[] buf = new byte[0];
    private int pos = 0;
    private int rd = 0;

    // per-frame state
    private long windowSize;
    private int blockMax;
    private int bufCap;
    private long contentSize; // -1 when unknown
    private long produced;
    private boolean checksum;
    private final Xxh64 hash = new Xxh64();
    private int hashedUpTo; // buf index up to which bytes were fed to the hash
    private final int[] rep = new int[3];
    private Huffman huff;
    private Fse prevLl, prevOf, prevMl;

    ZstdStream(InputStream in) { this.in = in; }

    // ------------------------------------------------------------------ InputStream

    @Override public int read() throws IOException {
        byte[] one = new byte[1];
        return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
    }

    @Override public int read(byte[] b, int off, int len) throws IOException {
        if (len == 0) return 0;
        while (rd == pos) {
            if (ended) return -1;
            step();
        }
        int n = Math.min(len, pos - rd);
        System.arraycopy(buf, rd, b, off, n);
        rd += n;
        return n;
    }

    @Override public int available() { return pos - rd; }

    @Override public void close() throws IOException { in.close(); }

    // ------------------------------------------------------------------ frames and blocks

    private void step() throws IOException {
        try {
            if (!inFrame) { startFrame(); } else { block(); }
        } catch (IndexOutOfBoundsException | NegativeArraySizeException | ArithmeticException | IllegalStateException e) {
            throw bad("corrupt data");
        }
    }

    private void startFrame() throws IOException {
        byte[] m = new byte[4];
        int first = in.read();
        if (first < 0) {
            if (frames == 0) throw bad("no zstd frame");
            ended = true;
            return;
        }
        m[0] = (byte) first;
        readFully(m, 1, 3);
        int magic = le32(m, 0);
        if ((magic & SKIP_MAGIC_MASK) == SKIP_MAGIC) {
            readFully(m, 0, 4);
            long size = le32(m, 0) & 0xFFFFFFFFL;
            skipFully(size);
            frames++;
            return;
        }
        if (magic != MAGIC) throw bad("not a zstd frame");
        int desc = readByte();
        if ((desc & 0x08) != 0) throw bad("reserved bit set");
        int fcsFlag = desc >> 6;
        boolean single = (desc & 0x20) != 0;
        checksum = (desc & 0x04) != 0;
        int dictBytes = new int[] {0, 1, 2, 4}[desc & 3];
        long win = 0;
        if (!single) {
            int wd = readByte();
            long base = 1L << (10 + (wd >> 3));
            win = base + (base >> 3) * (wd & 7);
        }
        if (dictBytes > 0) {
            long id = 0;
            for (int i = 0; i < dictBytes; i++) id |= (long) readByte() << (8 * i);
            if (id != 0) throw bad("frame needs a dictionary");
        }
        int fcsBytes = fcsFlag == 0 ? (single ? 1 : 0) : (1 << fcsFlag);
        contentSize = -1;
        if (fcsBytes > 0) {
            long v = 0;
            for (int i = 0; i < fcsBytes; i++) v |= (long) readByte() << (8 * i);
            if (fcsBytes == 2) v += 256;
            if (v < 0) throw bad("content size too large");
            contentSize = v;
        }
        if (single) win = contentSize;
        if (win > MAX_WINDOW || win < 0) throw bad("window too large");
        if (win < 1) win = 1;
        windowSize = win;
        blockMax = (int) Math.min(win, MAX_BLOCK);
        bufCap = (int) Math.min((long) MAX_WINDOW + 4 * MAX_BLOCK, win + 4L * MAX_BLOCK);
        produced = 0;
        if (checksum) { hash.reset(); hashedUpTo = pos; }
        rep[0] = 1; rep[1] = 4; rep[2] = 8;
        huff = null; prevLl = prevOf = prevMl = null;
        inFrame = true;
    }

    private void block() throws IOException {
        byte[] h = new byte[3];
        readFully(h, 0, 3);
        int bh = (h[0] & 0xff) | (h[1] & 0xff) << 8 | (h[2] & 0xff) << 16;
        boolean last = (bh & 1) != 0;
        int type = (bh >> 1) & 3;
        int size = bh >>> 3;
        if (type == 3) throw bad("reserved block type");
        if (type == 2 ? size > MAX_BLOCK : size > blockMax) throw bad("block too large");
        if (contentSize >= 0 && produced > contentSize) throw bad("more data than the content size");
        makeRoom(blockMax);
        int start = pos;
        if (type == 0) {
            readFully(buf, pos, size);
            pos += size;
        } else if (type == 1) {
            int b = readByte();
            Arrays.fill(buf, pos, pos + size, (byte) b);
            pos += size;
        } else {
            byte[] data = new byte[size];
            readFully(data, 0, size);
            compressed(data, size);
        }
        produced += pos - start;
        if (contentSize >= 0 && produced > contentSize) throw bad("more data than the content size");
        if (checksum) hashNew();
        if (last) {
            if (contentSize >= 0 && produced != contentSize) throw bad("content size mismatch");
            if (checksum) {
                byte[] c = new byte[4];
                readFully(c, 0, 4);
                if (le32(c, 0) != (int) hash.digest()) throw bad("checksum mismatch");
            }
            inFrame = false;
            frames++;
        }
    }

    private void hashNew() {
        hash.update(buf, hashedUpTo, pos - hashedUpTo);
        hashedUpTo = pos;
    }

    /** Makes sure at least {@code need} bytes can be appended, growing the buffer or sliding the window. */
    private void makeRoom(int need) throws IOException {
        if (pos + need <= buf.length) return;
        if (checksum) hashNew();
        if (buf.length < bufCap) {
            int n = (int) Math.min((long) bufCap, Math.max((long) buf.length * 2, (long) pos + need));
            n = Math.max(n, Math.min(bufCap, 1 << 16));
            if (n >= pos + need) { buf = Arrays.copyOf(buf, n); return; }
        }
        int keepFrom = (int) Math.max(0, Math.min((long) rd, pos - windowSize));
        int keep = pos - keepFrom;
        System.arraycopy(buf, keepFrom, buf, 0, keep);
        pos = keep; rd -= keepFrom; hashedUpTo = Math.max(0, hashedUpTo - keepFrom);
        if (pos + need > buf.length) throw bad("window buffer overflow");
    }

    // ------------------------------------------------------------------ compressed block

    private byte[] lits = new byte[MAX_BLOCK];

    private void compressed(byte[] d, int size) throws IOException {
        int p = 0;
        // ---- literals section
        int b0 = d[0] & 0xff;
        int ltype = b0 & 3;
        int fmt = (b0 >> 2) & 3;
        int litSize;
        if (ltype <= 1) {
            if (fmt == 0 || fmt == 2) { litSize = b0 >> 3; p = 1; }
            else if (fmt == 1) { need(size, 2); litSize = ((b0 | (d[1] & 0xff) << 8) >> 4); p = 2; }
            else { need(size, 3); litSize = ((b0 | (d[1] & 0xff) << 8 | (d[2] & 0xff) << 16) >> 4); p = 3; }
            if (litSize > blockMax) throw bad("literals too large");
            if (ltype == 0) {
                need(size, p + litSize);
                System.arraycopy(d, p, lits, 0, litSize);
                p += litSize;
            } else {
                need(size, p + 1);
                Arrays.fill(lits, 0, litSize, d[p]);
                p += 1;
            }
        } else {
            int regen, comp, streams, hdr;
            if (fmt <= 1) {
                need(size, 3);
                long v = (b0 | (d[1] & 0xff) << 8 | (d[2] & 0xff) << 16);
                regen = (int) ((v >> 4) & 0x3FF); comp = (int) ((v >> 14) & 0x3FF);
                streams = fmt == 0 ? 1 : 4; hdr = 3;
            } else if (fmt == 2) {
                need(size, 4);
                long v = (b0 | (d[1] & 0xff) << 8 | (d[2] & 0xff) << 16 | (long) (d[3] & 0xff) << 24);
                regen = (int) ((v >> 4) & 0x3FFF); comp = (int) ((v >> 18) & 0x3FFF);
                streams = 4; hdr = 4;
            } else {
                need(size, 5);
                long v = (b0 | (d[1] & 0xff) << 8 | (d[2] & 0xff) << 16 | (long) (d[3] & 0xff) << 24 | (long) (d[4] & 0xff) << 32);
                regen = (int) ((v >> 4) & 0x3FFFF); comp = (int) ((v >> 22) & 0x3FFFF);
                streams = 4; hdr = 5;
            }
            if (regen > blockMax) throw bad("literals too large");
            need(size, hdr + comp);
            litSize = regen;
            int litEnd = hdr + comp;
            int q = hdr;
            if (ltype == 2) {
                int[] used = new int[1];
                huff = Huffman.read(d, q, litEnd, used);
                q += used[0];
            } else if (huff == null) {
                throw bad("treeless literals without a table");
            }
            huffDecode(d, q, litEnd, streams, regen);
            p = litEnd;
        }
        // ---- sequences section
        int numSeq;
        need(size, p + 1);
        int s0 = d[p++] & 0xff;
        if (s0 == 0) {
            numSeq = 0;
        } else if (s0 < 128) {
            numSeq = s0;
        } else if (s0 < 255) {
            need(size, p + 1);
            numSeq = ((s0 - 128) << 8) + (d[p++] & 0xff);
        } else {
            need(size, p + 2);
            numSeq = (d[p] & 0xff) + ((d[p + 1] & 0xff) << 8) + 0x7F00;
            p += 2;
        }
        if (numSeq == 0) {
            if (p != size) throw bad("trailing bytes in block");
            appendLiterals(0, litSize);
            return;
        }
        need(size, p + 1);
        int modes = d[p++] & 0xff;
        if ((modes & 3) != 0) throw bad("reserved sequence bits");
        int[] cur = {p};
        Fse ll = table(modes >> 6, d, cur, size, 9, 35, LL_PREDEFINED, prevLl);
        Fse of = table((modes >> 4) & 3, d, cur, size, 8, 31, OF_PREDEFINED, prevOf);
        Fse ml = table((modes >> 2) & 3, d, cur, size, 9, 52, ML_PREDEFINED, prevMl);
        prevLl = ll; prevOf = of; prevMl = ml;
        p = cur[0];
        executeSequences(d, p, size, numSeq, ll, of, ml, litSize);
    }

    private Fse table(int mode, byte[] d, int[] cur, int size, int maxLog, int maxSym, Fse predefined, Fse prev) throws IOException {
        switch (mode) {
            case 0: return predefined;
            case 1: {
                need(size, cur[0] + 1);
                int sym = d[cur[0]++] & 0xff;
                if (sym > maxSym) throw bad("bad symbol");
                return Fse.rle(sym);
            }
            case 2: {
                int[] used = new int[1];
                Fse t = Fse.read(d, cur[0], size, maxLog, maxSym, used);
                cur[0] += used[0];
                return t;
            }
            default:
                if (prev == null) throw bad("repeat table without a previous one");
                return prev;
        }
    }

    private static void need(int size, int upTo) throws IOException {
        if (upTo > size) throw bad("block too short");
    }

    private void appendLiterals(int from, int to) {
        System.arraycopy(lits, from, buf, pos, to - from);
        pos += to - from;
    }

    private void executeSequences(byte[] d, int start, int end, int numSeq, Fse ll, Fse of, Fse ml, int litSize) throws IOException {
        BackBits bits = new BackBits(d, start, end);
        int sLl = bits.read(ll.log), sOf = bits.read(of.log), sMl = bits.read(ml.log);
        int litPos = 0;
        int blockStart = pos;
        long limit = (long) blockStart + blockMax;
        for (int i = 0; i < numSeq; i++) {
            int ofCode = of.symbol[sOf] & 0xff, mlCode = ml.symbol[sMl] & 0xff, llCode = ll.symbol[sLl] & 0xff;
            if (ofCode > 31) throw bad("bad offset code");
            long ofValue = (1L << ofCode) + bits.readLong(ofCode);
            int matchLen = ML_BASE[mlCode] + bits.read(ML_BITS[mlCode]);
            int litLen = LL_BASE[llCode] + bits.read(LL_BITS[llCode]);
            long offset;
            if (ofValue > 3) {
                offset = ofValue - 3;
                rep[2] = rep[1]; rep[1] = rep[0]; rep[0] = (int) offset;
            } else {
                int idx = (int) ofValue - 1 + (litLen == 0 ? 1 : 0);
                if (idx == 0) {
                    offset = rep[0];
                } else {
                    offset = idx == 3 ? rep[0] - 1 : rep[idx];
                    if (offset <= 0) throw bad("bad repeat offset");
                    if (idx >= 2) rep[2] = rep[1];
                    rep[1] = rep[0];
                    rep[0] = (int) offset;
                }
            }
            if (litLen > litSize - litPos) throw bad("literal length overruns literals");
            if (pos + (long) litLen + matchLen > limit) throw bad("block output too large");
            System.arraycopy(lits, litPos, buf, pos, litLen);
            pos += litLen; litPos += litLen;
            long history = Math.min((long) pos, windowSize);
            if (offset > history || offset > pos) throw bad("offset beyond the window");
            copyMatch((int) offset, matchLen);
            if (i < numSeq - 1) {
                sLl = ll.base[sLl] + bits.read(ll.nb[sLl]);
                sMl = ml.base[sMl] + bits.read(ml.nb[sMl]);
                sOf = of.base[sOf] + bits.read(of.nb[sOf]);
            }
        }
        if (!bits.exhausted()) throw bad("sequence bitstream not fully consumed");
        if (pos + (long) (litSize - litPos) > limit) throw bad("block output too large");
        appendLiterals(litPos, litSize);
    }

    private void copyMatch(int offset, int len) {
        int src = pos - offset;
        if (offset >= len) {
            System.arraycopy(buf, src, buf, pos, len);
        } else {
            for (int i = 0; i < len; i++) buf[pos + i] = buf[src + i];
        }
        pos += len;
    }

    // ------------------------------------------------------------------ Huffman literals

    private void huffDecode(byte[] d, int start, int end, int streams, int regen) throws IOException {
        if (streams == 1) {
            huff.decode(d, start, end, lits, 0, regen);
            return;
        }
        if (end - start < 6) throw bad("missing jump table");
        int s1 = (d[start] & 0xff) | (d[start + 1] & 0xff) << 8;
        int s2 = (d[start + 2] & 0xff) | (d[start + 3] & 0xff) << 8;
        int s3 = (d[start + 4] & 0xff) | (d[start + 5] & 0xff) << 8;
        int a = start + 6, b = a + s1, c = b + s2, e = c + s3;
        if (e > end) throw bad("stream sizes overrun");
        int seg = (regen + 3) / 4;
        if (seg * 3 > regen) throw bad("literals too short for four streams");
        huff.decode(d, a, b, lits, 0, seg);
        huff.decode(d, b, c, lits, seg, seg);
        huff.decode(d, c, e, lits, 2 * seg, seg);
        huff.decode(d, e, end, lits, 3 * seg, regen - 3 * seg);
    }

    // ------------------------------------------------------------------ input helpers

    private int readByte() throws IOException {
        int b = in.read();
        if (b < 0) throw bad("truncated input");
        return b;
    }

    private void readFully(byte[] b, int off, int len) throws IOException {
        while (len > 0) {
            int n = in.read(b, off, len);
            if (n < 0) throw bad("truncated input");
            off += n; len -= n;
        }
    }

    private void skipFully(long n) throws IOException {
        byte[] sink = new byte[4096];
        while (n > 0) {
            int r = in.read(sink, 0, (int) Math.min(sink.length, n));
            if (r < 0) throw bad("truncated input");
            n -= r;
        }
    }

    private static int le32(byte[] b, int o) {
        return (b[o] & 0xff) | (b[o + 1] & 0xff) << 8 | (b[o + 2] & 0xff) << 16 | (b[o + 3] & 0xff) << 24;
    }

    static IOException bad(String m) { return new IOException("malformed zstd data: " + m); }

    // ------------------------------------------------------------------ bit readers

    /** Reads a backward bitstream: the last byte holds a marker bit; bits are consumed from the top down. */
    static final class BackBits {
        private final byte[] b;
        private final int start;
        private long bitPos; // bits still unread, counted from `start`
        private boolean overrun = false;

        BackBits(byte[] b, int start, int end) throws IOException {
            if (end <= start) throw bad("empty bitstream");
            int last = b[end - 1] & 0xff;
            if (last == 0) throw bad("bitstream without end marker");
            this.b = b; this.start = start;
            this.bitPos = (long) (end - 1 - start) * 8 + (31 - Integer.numberOfLeadingZeros(last));
        }

        int read(int n) throws IOException { return n == 0 ? 0 : (int) readLong(n); }

        long readLong(int n) throws IOException {
            if (n == 0) return 0;
            long v = peek(n);
            bitPos -= n;
            if (bitPos < 0) { overrun = true; throw bad("bitstream overrun"); }
            return v;
        }

        /** Peeks n (<= 32) bits; bits below the stream start read as zero. */
        long peek(int n) {
            long lo = bitPos - n;
            if (lo >= 0) return get(lo, n);
            return get(0, (int) bitPos) << (int) -lo;
        }

        void skip(int n) throws IOException {
            bitPos -= n;
            if (bitPos < 0) { overrun = true; throw bad("bitstream overrun"); }
        }

        long remaining() { return bitPos; }

        boolean exhausted() { return bitPos == 0 && !overrun; }

        private long get(long lo, int n) {
            if (n <= 0) return 0;
            int q = start + (int) (lo >> 3);
            int sh = (int) (lo & 7);
            long x = 0;
            int bytes = (sh + n + 7) >> 3;
            for (int i = 0; i < bytes; i++) x |= (long) (b[q + i] & 0xff) << (8 * i);
            return (x >>> sh) & ((1L << n) - 1);
        }
    }

    /** Forward little-endian bit reader for FSE table headers. */
    private static final class FwdBits {
        private final byte[] b;
        private final int end;
        private final int start;
        private long bitPos = 0;

        FwdBits(byte[] b, int start, int end) { this.b = b; this.start = start; this.end = end; }

        int read(int n) throws IOException {
            long v = 0;
            for (int i = 0; i < n; i++) {
                long p = bitPos + i;
                int q = start + (int) (p >> 3);
                if (q >= end) throw bad("table description overruns");
                v |= (long) ((b[q] >> (p & 7)) & 1) << i;
            }
            bitPos += n;
            return (int) v;
        }

        int bytesUsed() { return (int) ((bitPos + 7) >> 3); }
    }

    // ------------------------------------------------------------------ FSE

    static final class Fse {
        int log;
        byte[] symbol;
        int[] base;
        int[] nb;

        static Fse rle(int sym) {
            Fse t = new Fse();
            t.log = 0; t.symbol = new byte[] {(byte) sym}; t.base = new int[1]; t.nb = new int[1];
            return t;
        }

        /** Reads a normalized-count header and builds the decoding table. */
        static Fse read(byte[] d, int off, int end, int maxLog, int maxSym, int[] used) throws IOException {
            FwdBits r = new FwdBits(d, off, end);
            int log = 5 + r.read(4);
            if (log > maxLog) throw bad("table accuracy too high");
            short[] norm = new short[maxSym + 2];
            int remaining = (1 << log) + 1;
            int threshold = 1 << log;
            int nbBits = log + 1;
            int sym = 0;
            boolean prevZero = false;
            while (remaining > 1 && sym <= maxSym) {
                if (prevZero) {
                    int n;
                    do {
                        n = r.read(2);
                        sym += n;
                        if (sym > maxSym + 1) throw bad("too many symbols");
                    } while (n == 3);
                    prevZero = false;
                    continue;
                }
                int max = (2 * threshold - 1) - remaining;
                int v = r.read(nbBits - 1);
                int count;
                if (v < max) {
                    count = v;
                } else {
                    v |= r.read(1) << (nbBits - 1);
                    count = v & (2 * threshold - 1);
                    if (count >= threshold) count -= max;
                }
                count--;
                remaining -= count < 0 ? -count : count;
                if (remaining < 1) throw bad("bad table counts");
                norm[sym++] = (short) count;
                prevZero = count == 0;
                while (remaining < threshold) { nbBits--; threshold >>= 1; }
            }
            if (remaining != 1) throw bad("table counts do not add up");
            used[0] = r.bytesUsed();
            return build(norm, log, sym);
        }

        static Fse build(short[] norm, int log, int numSym) throws IllegalStateException {
            int size = 1 << log;
            Fse t = new Fse();
            t.log = log; t.symbol = new byte[size]; t.base = new int[size]; t.nb = new int[size];
            int[] next = new int[numSym];
            int high = size - 1;
            for (int s = 0; s < numSym; s++) {
                if (norm[s] == -1) { t.symbol[high--] = (byte) s; next[s] = 1; } else { next[s] = norm[s]; }
            }
            int step = (size >> 1) + (size >> 3) + 3, mask = size - 1, p = 0;
            for (int s = 0; s < numSym; s++) {
                for (int i = 0; i < norm[s]; i++) {
                    t.symbol[p] = (byte) s;
                    p = (p + step) & mask;
                    while (p > high) p = (p + step) & mask;
                }
            }
            if (p != 0) throw new IllegalStateException("bad table");
            for (int u = 0; u < size; u++) {
                int s = t.symbol[u] & 0xff;
                int ns = next[s]++;
                int bits = log - (31 - Integer.numberOfLeadingZeros(ns));
                t.nb[u] = bits;
                t.base[u] = (ns << bits) - size;
            }
            return t;
        }
    }

    // ------------------------------------------------------------------ Huffman

    static final class Huffman {
        int maxBits;
        byte[] sym;
        byte[] bits;

        static Huffman read(byte[] d, int off, int end, int[] used) throws IOException {
            if (off >= end) throw bad("missing Huffman table");
            int hb = d[off] & 0xff;
            int[] w = new int[256];
            int n;
            int consumed;
            if (hb >= 128) {
                n = hb - 127;
                int bytes = (n + 1) / 2;
                if (off + 1 + bytes > end) throw bad("Huffman weights overrun");
                for (int i = 0; i < n; i++) {
                    int v = d[off + 1 + i / 2] & 0xff;
                    w[i] = (i & 1) == 0 ? v >> 4 : v & 15;
                }
                consumed = 1 + bytes;
            } else {
                int csize = hb;
                if (csize == 0 || off + 1 + csize > end) throw bad("Huffman table size");
                int[] u = new int[1];
                Fse t = Fse.read(d, off + 1, off + 1 + csize, 6, 12, u);
                BackBits r = new BackBits(d, off + 1 + u[0], off + 1 + csize);
                int s1 = r.read(t.log), s2 = r.read(t.log);
                n = 0;
                while (true) {
                    if (n >= 255) throw bad("too many Huffman weights");
                    w[n++] = t.symbol[s1] & 0xff;
                    if (r.remaining() < t.nb[s1]) { w[n++] = t.symbol[s2] & 0xff; break; }
                    s1 = t.base[s1] + r.read(t.nb[s1]);
                    if (n >= 255) throw bad("too many Huffman weights");
                    w[n++] = t.symbol[s2] & 0xff;
                    if (r.remaining() < t.nb[s2]) { w[n++] = t.symbol[s1] & 0xff; break; }
                    s2 = t.base[s2] + r.read(t.nb[s2]);
                }
                consumed = 1 + csize;
            }
            long sum = 0;
            for (int i = 0; i < n; i++) {
                if (w[i] > 11) throw bad("Huffman weight too large");
                if (w[i] > 0) sum += 1L << (w[i] - 1);
            }
            if (sum == 0) throw bad("empty Huffman table");
            int maxBits = 64 - Long.numberOfLeadingZeros(sum);
            if (maxBits > 11) throw bad("Huffman code too long");
            long rest = (1L << maxBits) - sum;
            if (rest == 0 || (rest & (rest - 1)) != 0) throw bad("Huffman weights do not complete the code");
            w[n] = 64 - Long.numberOfLeadingZeros(rest);
            n++;
            Huffman h = new Huffman();
            h.maxBits = maxBits;
            int size = 1 << maxBits;
            h.sym = new byte[size];
            h.bits = new byte[size];
            int p = 0;
            for (int weight = 1; weight <= maxBits; weight++) {
                int span = 1 << (weight - 1);
                for (int s = 0; s < n; s++) {
                    if (w[s] != weight) continue;
                    for (int i = 0; i < span; i++) { h.sym[p + i] = (byte) s; h.bits[p + i] = (byte) (maxBits + 1 - weight); }
                    p += span;
                }
            }
            if (p != size) throw bad("Huffman table incomplete");
            used[0] = consumed;
            return h;
        }

        void decode(byte[] d, int start, int end, byte[] out, int outOff, int count) throws IOException {
            BackBits r = new BackBits(d, start, end);
            for (int i = 0; i < count; i++) {
                int e = (int) r.peek(maxBits);
                out[outOff + i] = sym[e];
                r.skip(bits[e]);
            }
            if (!r.exhausted()) throw bad("Huffman stream not fully consumed");
        }
    }

    // ------------------------------------------------------------------ XXH64

    static final class Xxh64 {
        private static final long P1 = 0x9E3779B185EBCA87L, P2 = 0xC2B2AE3D27D4EB4FL, P3 = 0x165667B19E3779F9L,
            P4 = 0x85EBCA77C2B2AE63L, P5 = 0x27D4EB2F165667C5L;
        private long v1, v2, v3, v4, total;
        private final byte[] mem = new byte[32];
        private int memSize;

        void reset() {
            v1 = P1 + P2; v2 = P2; v3 = 0; v4 = -P1; total = 0; memSize = 0;
        }

        void update(byte[] b, int off, int len) {
            total += len;
            if (memSize + len < 32) { System.arraycopy(b, off, mem, memSize, len); memSize += len; return; }
            int end = off + len;
            if (memSize > 0) {
                int fill = 32 - memSize;
                System.arraycopy(b, off, mem, memSize, fill);
                stripe(mem, 0);
                off += fill; memSize = 0;
            }
            while (off + 32 <= end) { stripe(b, off); off += 32; }
            if (off < end) { System.arraycopy(b, off, mem, 0, end - off); memSize = end - off; }
        }

        private void stripe(byte[] b, int o) {
            v1 = round(v1, le64(b, o)); v2 = round(v2, le64(b, o + 8));
            v3 = round(v3, le64(b, o + 16)); v4 = round(v4, le64(b, o + 24));
        }

        long digest() {
            long h;
            if (total >= 32) {
                h = Long.rotateLeft(v1, 1) + Long.rotateLeft(v2, 7) + Long.rotateLeft(v3, 12) + Long.rotateLeft(v4, 18);
                h = merge(h, v1); h = merge(h, v2); h = merge(h, v3); h = merge(h, v4);
            } else {
                h = v3 + P5;
            }
            h += total;
            int o = 0;
            while (o + 8 <= memSize) { h ^= round(0, le64(mem, o)); h = Long.rotateLeft(h, 27) * P1 + P4; o += 8; }
            if (o + 4 <= memSize) { h ^= (le32(mem, o) & 0xFFFFFFFFL) * P1; h = Long.rotateLeft(h, 23) * P2 + P3; o += 4; }
            while (o < memSize) { h ^= (mem[o] & 0xffL) * P5; h = Long.rotateLeft(h, 11) * P1; o++; }
            h ^= h >>> 33; h *= P2; h ^= h >>> 29; h *= P3; h ^= h >>> 32;
            return h;
        }

        private static long round(long acc, long in) { return Long.rotateLeft(acc + in * P2, 31) * P1; }
        private static long merge(long h, long v) { return (h ^ round(0, v)) * P1 + P4; }
        private static long le64(byte[] b, int o) { return (le32(b, o) & 0xFFFFFFFFL) | (long) le32(b, o + 4) << 32; }
    }
}
