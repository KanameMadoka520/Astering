package space.tcymc.astering;

import static org.junit.Assert.*;

import org.junit.Test;

public final class DocumentSelectionTest {
    @Test public void moreThanOneHundredItemsKeepTheirOrder() {
        for (int count : new int[]{1, 100, 101, 257}) {
            String[] result = DocumentSelection.collect(new String[count], i -> "photo-" + i, value -> true);
            assertNotNull(result);
            assertEquals(count, result.length);
            for (int i = 0; i < count; i++) assertEquals("photo-" + i, result[i]);
        }
    }

    @Test public void lateDenialOrMissingUriNeverReturnsAPrefix() {
        assertNull(DocumentSelection.collect(new Integer[0], i -> i, i -> true));
        assertNull(DocumentSelection.collect(new Integer[103], i -> i, i -> i != 101));
        assertNull(DocumentSelection.collect(new Integer[103], i -> i == 102 ? null : i, i -> true));
        assertNull(DocumentSelection.collect(new Integer[103], i -> i, i -> {
            if (i == 102) throw new SecurityException();
            return true;
        }));
    }

    @Test public void cancellationStopsReadingAndSuppressesCompletedSelection() {
        try {
            assertNull(DocumentSelection.collect(new Integer[103], i -> {
                if (i == 5) Thread.currentThread().interrupt();
                if (i > 5) fail("continued reading after cancellation");
                return i;
            }, i -> true));
            assertTrue(Thread.interrupted());
            assertNull(DocumentSelection.collect(new Integer[1], i -> i, i -> {
                Thread.currentThread().interrupt();
                return true;
            }));
        } finally {
            Thread.interrupted();
        }
    }
}
