package space.tcymc.astering;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public final class RecordingTargetTest {
    private static final String VERSION = "connection_version";

    private JSONObject frame(RecordingTarget target) {
        return target.start("synthetic-token", 9, "auto", 420000, "synthetic-recording",
            "2026-03-19T10:00:00Z", 419000, "UTC", true);
    }

    @Test public void keepsTheApprovedVersionAcrossReconnects() throws Exception {
        String chosen = "ab".repeat(32);
        var target = RecordingTarget.fromBridge(new JSONObject().put("connection_id", "chosen").put(VERSION, chosen));
        var first = frame(target);
        var reconnect = target.start("new-synthetic-token", 9, "auto", 840000, "synthetic-recording",
            "2026-03-19T10:00:00Z", 839000, "UTC", true);
        assertTrue(chosen.equals(first.getString(VERSION)) && chosen.equals(reconnect.getString(VERSION)));
        assertEquals("chosen", reconnect.getString("connection_id"));
        assertEquals("synthetic-recording", reconnect.getString("recording_id"));
        assertEquals(839000, reconnect.getLong("recording_offset_ms"));
    }

    @Test public void legacyStartOmitsTheOptionalField() throws Exception {
        var input = new JSONObject().put("connection_id", "chosen");
        assertFalse(frame(RecordingTarget.fromBridge(input)).has(VERSION));
        assertFalse(frame(RecordingTarget.fromBridge(input.put(VERSION, ""))).has(VERSION));
    }

    @Test public void localSelectionCannotCreateAnOnlineFrame() throws Exception {
        var input = new JSONObject().put("engine", "local");
        var local = RecordingTarget.fromBridge(input);
        assertThrows(IllegalStateException.class, () -> frame(local));
        input.put(VERSION, "00".repeat(32));
        assertThrows(IllegalArgumentException.class, () -> RecordingTarget.fromBridge(input));
    }

    @Test public void rejectsMalformedVersions() throws Exception {
        var input = new JSONObject().put("connection_id", "chosen");
        for (String invalid : new String[]{"abc", "g".repeat(64), "0".repeat(65)}) {
            input.put(VERSION, invalid);
            assertThrows(IllegalArgumentException.class, () -> RecordingTarget.fromBridge(input));
        }
    }
}
