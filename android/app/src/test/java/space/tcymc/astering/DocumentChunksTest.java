package space.tcymc.astering;

import static org.junit.Assert.*;
import java.util.Base64;
import org.junit.Test;

public final class DocumentChunksTest {
    @Test public void acceptsOnlyContiguousChunksAndRequiresTheDeclaredLength() {
        int chunk = DocumentChunks.CHUNK_BYTES;
        DocumentChunks stream = new DocumentChunks(chunk + 2);
        byte[] first = new byte[chunk];
        first[chunk - 1] = 126;
        String encoded = Base64.getEncoder().encodeToString(first);
        assertThrows(IllegalArgumentException.class, () -> stream.next(1, encoded));
        assertThrows(IllegalArgumentException.class, () -> stream.next(0, "AAAA"));
        assertThrows(IllegalArgumentException.class, () -> stream.next(0, "A".repeat(encoded.length() + 1)));
        assertArrayEquals(first, stream.next(0, encoded));
        assertEquals(0, stream.written());
        stream.acknowledge(first.length);
        assertFalse(stream.complete());
        assertThrows(IllegalArgumentException.class, () -> stream.next(0, encoded));
        assertThrows(IllegalArgumentException.class, () -> stream.next(chunk, "AA=="));
        assertArrayEquals(new byte[] {1, 2}, stream.next(chunk, "AQI="));
        stream.acknowledge(2);
        assertTrue(stream.complete());
        assertThrows(IllegalArgumentException.class, () -> stream.next(chunk + 2, "AA=="));
        assertTrue(new DocumentChunks(0).complete());
        assertThrows(IllegalArgumentException.class, () -> new DocumentChunks(DocumentChunks.MAX_BYTES + 1));
    }

    @Test public void suggestedNamesArePlainNamesNotPathsOrControlSequences() {
        assertTrue(DocumentChunks.safeName("现场照片 原件.zip"));
        assertTrue(DocumentChunks.safeName("paper (2026).pdf"));
        for (String bad : new String[] {"", " ", ".", "..", "p/q", "p\\q", "p\nq", "x\u202eexe.zip",
                "x\u2066exe.zip", "a".repeat(256)}) {
            assertFalse(bad, DocumentChunks.safeName(bad));
        }
    }
}
