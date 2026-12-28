package space.tcymc.astering;

import static space.tcymc.astering.AsteringApplication.object;

import android.webkit.CookieManager;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.json.JSONObject;

/** Drive the original session refresh, account switch and async outbox against two local HTTPS sites. */
public final class SessionCheck {
    private final AsteringApplication app = new AsteringApplication();
    private final TranscriptOutbox files = new TranscriptOutbox(app);
    private final CookieManager cookies = CookieManager.getInstance();

    private SessionCheck() {
        app.servers = new ServerSettings(app);
        assert app.servers.selected() == null && app.site == null;
        app.session = new NativeSession(app);
        app.models = new OfflineModels(app);
        app.offline = new OfflineTranscripts(app);
    }

    private static void waitFor(BooleanSupplier condition) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(12);
        while (!condition.getAsBoolean()) {
            if (System.nanoTime() > deadline) throw new AssertionError("Native callback timeout");
            Thread.sleep(25);
        }
    }

    private static JSONObject run(Consumer<OfflineTranscripts.Callback> operation, String expected) throws Exception {
        var result = new CompletableFuture<JSONObject>();
        operation.accept((value, error) -> {
            if (java.util.Objects.equals(error, expected)) result.complete(value);
            else result.completeExceptionally(new AssertionError("Unexpected callback " + error));
        });
        return result.get(6, TimeUnit.SECONDS);
    }

    private SessionFence.Ticket connect(JSONObject user) throws Exception {
        String origin = user.getString("origin");
        long uid = user.getLong("id");
        var site = SitePolicy.parseServer(origin);
        assert site != null && origin.matches("https://127[.]0[.]0[.]1:[0-9]{1,5}");
        if (app.site == null || !app.site.origin.equals(origin)) {
            assert app.servers.save(null);
            var change = app.beginServerChange(site);
            assert app.site == null && app.session.ticket() == null;
            app.completeServerChange(change, true);
            assert app.servers.selected().origin.equals(origin);
        }
        String original = user.getString("cookie");
        cookies.login(origin, original);
        app.session.accept(user.getString("token"));
        waitFor(() -> app.session.verified(app.session.ticket()));
        var owner = app.session.ticket();
        assert owner.origin.equals(origin) && owner.owner.userID == uid;
        var refresh = cookies.getCookie(site.refreshURL());
        assert !refresh.equals(original) && refresh.equals(cookies.getCookie(origin + "/api/v1/user/token/refresh"));
        return owner;
    }

    private void save(SessionFence.Ticket owner, JSONObject record) throws Exception {
        var started = Instant.now().minusSeconds(10);
        var payload = object("note_id", record.getLong("note"), "client_id", record.getString("client_id"),
            "text", record.getString("text"), "start_ms", 0, "end_ms", 1000, "timing_estimated", true,
            "recording_id", UUID.randomUUID().toString(), "recording_started_at", started.toString(),
            "recording_offset_ms", 0, "captured_at", started.toString(), "timezone", "UTC", "append_to_article", true);
        assert run(callback -> app.offline.save(owner, payload, callback), null) == payload;
    }

    private void empty() throws Exception {
        var page = run(callback -> app.offline.list(0, 0, 50, "", callback), null);
        assert page.getJSONArray("entries").length() == 0;
        var status = page.getJSONObject("status");
        assert status.getBoolean("ready") && status.getInt("legacy_pending_count") == 0;
        assert status.getInt("pending_count") == 0 && !status.getBoolean("audio_persisted");
    }

    private void exercise(JSONObject fixture) throws Exception {
        var first = fixture.getJSONObject("first");
        var second = fixture.getJSONObject("second");
        assert first.getLong("id") == second.getLong("id") && first.getLong("note") == second.getLong("note");
        assert !first.getString("origin").equals(second.getString("origin"));
        assert run(cb -> app.offline.list(0, 0, 50, "", cb), "authentication") == null;
        for (var user : new JSONObject[]{first, second}) {
            MemoryStore.seed("astering-transcript-v2-" + SitePolicy.scopeID(user.getString("origin")) + "-" + user.getLong("id"));
        }
        // A genuine old-format row for the same numeric user remains private on both new origins.
        var oldId = UUID.randomUUID().toString();
        long userId = first.getLong("id");
        var key = MemoryStore.seed("astering-transcript-" + userId);
        var old = object("client_id", oldId, "text", "older sample", "note_id", first.getLong("note"));
        var encoded = OutboxCipher.encrypt(key, userId, oldId, old.toString().getBytes(StandardCharsets.UTF_8));
        var legacy = app.getNoBackupFilesDir().toPath().resolve("transcript-outbox/user-" + userId);
        var oldFile = Files.createDirectories(legacy).resolve(oldId + ".bin");
        Files.write(oldFile, encoded);
        var original = connect(first);
        empty();
        var uid = original.owner.userID;
        var peer = connect(fixture.getJSONObject("peer"));
        assert !app.session.current(original) && peer.owner.userID != uid;
        // A final local segment callback from the previous account reaches disk after the switch.
        save(original, first);
        assert files.pending(original.origin, uid).size() == 1;
        empty();
        assert run(app.offline::clear, null).getInt("pending_count") == 0;
        assert files.pending(original.origin, uid).size() == 1;
        // A delayed token from tab A must not become verified with tab B's current cookie.
        app.session.accept(first.getString("token"));
        waitFor(() -> app.session.ticket() == null);
        assert run(cb -> app.offline.list(0, 0, 50, "", cb), "authentication") == null;
        assert files.pending(original.origin, uid).size() == 1;
        System.out.println("PASS stale account token and current peer cookie cannot verify or open pending text");
        var remote = connect(second);
        assert !app.session.current(peer) && !app.session.current(original);
        assert run(cb -> app.offline.migrateLegacy(remote, cb), "authentication") == null;
        empty();
        save(remote, second);
        waitFor(() -> files.pending(remote.origin, uid).isEmpty());
        empty();
        assert files.pending(original.origin, uid).size() == 1;
        System.out.println("PASS NativeSession HTTPS rotation and switched user cannot list or clear the previous account's recording");
        var resumed = connect(fixture.getJSONObject("returning"));
        assert !app.session.current(original) && !app.session.current(remote);
        waitFor(() -> files.pending(resumed.origin, uid).isEmpty());
        empty();
        assert app.servers.save(null);
        var failed = app.beginServerChange(SitePolicy.parseServer(remote.origin));
        app.completeServerChange(failed, false);
        app.completeServerChange(failed, true);
        assert app.site == null && app.servers.selected() == null && app.session.ticket() == null;
        assert run(cb -> app.offline.list(0, 0, 50, "", cb), "authentication") == null;
        assert java.util.Arrays.equals(Files.readAllBytes(oldFile), encoded);
        System.out.println("PASS OfflineTranscripts distinct origin queues with matching IDs, failed cleanup and late success stay signed out");
    }

    public static void main(String[] args) {
        // The app owns process-lifetime worker threads. End this disposable JVM explicitly.
        try {
            for (var type : new Class<?>[]{NativeSession.class, OfflineTranscripts.class, OfflineModelCatalog.class}) {
                assert type.getProtectionDomain().getCodeSource().getLocation().getPath().contains("bundleDebugClassesToRuntimeJar");
            }
            MemoryStore.enable();
            var fixture = new JSONObject(new String(System.in.readAllBytes(), StandardCharsets.UTF_8));
            new SessionCheck().exercise(fixture);
        } catch (Throwable failure) {
            failure.printStackTrace();
            System.exit(1);
        }
        System.exit(0);
    }
}
