package space.tcymc.astering;

import android.content.Intent;
import org.json.JSONObject;

/** The destination approved when starting a recording, reused for every reconnection. */
final class RecordingTarget {
    private static final String VERSION = "connection_version";
    final String engine;
    private final String connection;
    private final String version;

    private RecordingTarget(String engine, String connection, String version) {
        if ((!engine.equals("online") && !engine.equals("local")) || connection.length() > 80
            || !version.isEmpty() && (!engine.equals("online") || !version.matches("[0-9a-f]{64}"))) {
            throw new IllegalArgumentException("invalid_request");
        }
        this.engine = engine;
        this.connection = connection;
        this.version = version;
    }

    static RecordingTarget fromBridge(JSONObject command) {
        return new RecordingTarget(command.optString("engine", "online"), command.optString("connection_id"),
            command.optString(VERSION));
    }

    static RecordingTarget fromIntent(Intent intent) {
        String engine = intent.getStringExtra("engine");
        String connection = intent.getStringExtra("connection_id");
        String version = intent.getStringExtra(VERSION);
        return new RecordingTarget(engine == null ? "online" : engine, connection == null ? "" : connection,
            version == null ? "" : version);
    }

    void putExtras(Intent intent) {
        intent.putExtra("engine", engine);
        intent.putExtra("connection_id", connection);
        if (!version.isEmpty()) intent.putExtra(VERSION, version);
    }

    JSONObject start(String token, long noteID, String language, long offset, String recordingID,
        String startedAt, long recordingOffset, String timezone, boolean appendToArticle) {
        if (!engine.equals("online")) throw new IllegalStateException("local_recording");
        return AsteringApplication.object("action", "start", "token", token, "note_id", noteID,
            "connection_id", connection, VERSION, version.isEmpty() ? null : version, "language", language,
            "offset_ms", offset, "recording_id", recordingID, "recording_started_at", startedAt,
            "recording_offset_ms", recordingOffset, "timezone", timezone, "append_to_article", appendToArticle);
    }
}
