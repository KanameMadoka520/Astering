package space.tcymc.astering;

import java.util.Base64;

/** Validate a single acknowledged stream without retaining earlier chunks. */
final class DocumentChunks {
    static final int CHUNK_BYTES = 12 * 1024;
    static final long MAX_BYTES = 512L * 1024 * 1024;
    private static final int MAX_ENCODED = 4 * (CHUNK_BYTES / 3);
    final long size;
    private long written;

    DocumentChunks(long size) {
        if (size < 0 || size > MAX_BYTES) throw new IllegalArgumentException("native_file_limit");
        this.size = size;
    }

    long written() { return written; }

    byte[] next(long offset, String encoded) {
        if (offset != written || written >= size || encoded.isEmpty() || encoded.length() > MAX_ENCODED)
            throw new IllegalArgumentException("invalid_request");
        byte[] bytes = Base64.getDecoder().decode(encoded);
        if (bytes.length == 0 || bytes.length != Math.min(CHUNK_BYTES, size - written))
            throw new IllegalArgumentException("invalid_request");
        return bytes;
    }

    void acknowledge(int count) {
        if (count < 1 || count > CHUNK_BYTES || count > size - written)
            throw new IllegalArgumentException("invalid_request");
        written += count;
    }

    boolean complete() { return written == size; }

    static boolean safeName(String name) {
        if (name.trim().isEmpty() || name.equals(".") || name.equals("..") || name.codePointCount(0, name.length()) > 255)
            return false;
        return name.codePoints().noneMatch(value -> value == '/' || value == '\\' || Character.isISOControl(value)
            || value >= 0x202a && value <= 0x202e || value >= 0x2066 && value <= 0x2069);
    }
}
