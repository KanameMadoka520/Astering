package space.tcymc.astering;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

/** Use original Debug classes. Only the Android platform and private storage are simulated. */
public final class StorageCheck {
    private static final String OLD = SitePolicy.LEGACY_OUTBOX_ORIGIN;
    private static final String OTHER = "https://other.invalid";

    private static void firstRun(AsteringApplication app) {
        var servers = new ServerSettings(app);
        assert servers.selected() == null;
        app.getSharedPreferences("selected-server-v1", 0).edit().putString("origin", OLD).commit();
        assert new ServerSettings(app).selected() == null;
        app.getSharedPreferences("selected-server-v1", 0).edit().putString("origin", "http://insecure.invalid")
            .putBoolean("explicit_choice", true).commit();
        assert servers.selected() == null;
        assert servers.save(SitePolicy.parseServer("Other.Invalid:443/"));
        assert new ServerSettings(app).selected().origin.equals(OTHER);
        assert servers.save(null);
        assert new ServerSettings(app).selected() == null;
        System.out.println("PASS no default selection, legacy origin alone ignored, explicit HTTPS choice persisted and cleared");
    }

    private static void update(Path apk) throws Exception {
        assert BuildConfig.DEBUG && BuildConfig.APPLICATION_ID.equals("space.tcymc.astering");
        assert BuildConfig.VERSION_CODE == 78 && BuildConfig.VERSION_NAME.equals("2.7.1-aster.78");
        var digest = MessageDigest.getInstance("SHA-256");
        try (var stream = Files.newInputStream(apk)) {
            byte[] block = new byte[65536];
            int n;
            while ((n = stream.read(block)) != -1) digest.update(block, 0, n);
        }
        String hash = HexFormat.of().formatHex(digest.digest());
        String tag = "v" + BuildConfig.VERSION_NAME;
        String name = "astering-" + tag + "-android.apk";
        String url = "https://github.com/" + AndroidUpdatePolicy.REPOSITORY + "/releases/download/" + tag + "/" + name;
        var artifact = new JSONObject().put("name", name).put("state", "uploaded")
            .put("browser_download_url", url).put("size", Files.size(apk)).put("digest", "sha256:" + hash);
        var metadata = new JSONArray().put(new JSONObject().put("tag_name", tag).put("prerelease", false)
            .put("draft", false).put("assets", new JSONArray().put(artifact)));
        var match = AndroidUpdatePolicy.newest(metadata, 77);
        assert match.code() == 78 && match.sha256().equals(hash) && match.size() == Files.size(apk);
        assert AndroidUpdatePolicy.newest(metadata, 78) == null && AndroidUpdatePolicy.newest(metadata, 79) == null;
        artifact.put("browser_download_url", OTHER + "/" + name);
        assert AndroidUpdatePolicy.newest(metadata, 77) == null;
        System.out.println("PASS synthetic update metadata for actual Debug bytes, candidate code 78 only above 77");
    }

    private static void migrate(AsteringApplication app) throws Exception {
        var box = new TranscriptOutbox(app);
        String id = UUID.randomUUID().toString();
        var payload = new JSONObject().put("client_id", id).put("text", "offline sample").put("note_id", 59);
        var file = new File(app.getNoBackupFilesDir(), "transcript-outbox/user-41/" + id + ".bin");
        Files.createDirectories(file.getParentFile().toPath());
        var previous = MemoryStore.seed("astering-transcript-41");
        var initial = OutboxCipher.encrypt(previous, 41, id, payload.toString().getBytes(StandardCharsets.UTF_8));
        Files.write(file.toPath(), initial);
        assert box.legacyStatus(OTHER, 41).getInt("pending_count") == 0;
        assert box.legacyStatus(OLD, 42).getInt("pending_count") == 0;
        assert box.legacyStatus(OLD, 41).getInt("pending_count") == 1;
        for (String origin : new String[]{OTHER, OLD + ".invalid", OLD + ":8443"}) {
            try { box.migrateLegacy(origin, 41, () -> true); throw new AssertionError(); }
            catch (IllegalArgumentException ex) { assert "server_required".equals(ex.getMessage()); }
            assert box.pending(origin, 41).isEmpty();
        }
        box.migrateLegacy(OLD, 42, () -> true);
        assert box.pending(OLD, 42).isEmpty();
        try { box.migrateLegacy(OLD, 41, () -> false); throw new AssertionError(); }
        catch (IllegalStateException ex) { assert "session_changed".equals(ex.getMessage()); }
        assert box.pending(OLD, 41).isEmpty();
        assert java.util.Arrays.equals(initial, Files.readAllBytes(file.toPath()));
        MemoryStore.seed("astering-transcript-v2-" + SitePolicy.scopeID(OLD) + "-41");
        var confirmations = new AtomicInteger();
        try { box.migrateLegacy(OLD, 41, () -> confirmations.getAndIncrement() == 0); throw new AssertionError(); }
        catch (IllegalStateException ex) { assert "session_changed".equals(ex.getMessage()); }
        assert file.isFile() && box.pending(OLD, 41).size() == 1;
        box.migrateLegacy(OLD, 41, () -> true);
        assert !file.exists() && box.pending(OLD, 41).size() == 1;
        var migrated = box.pending(OLD, 41).get(0);
        assert Files.readAllBytes(migrated.toPath())[0] == 2;
        assert box.read(OLD, 41, migrated).getString("text").equals("offline sample");
        for (int user : new int[]{41, 42}) {
            String origin = user == 41 ? OTHER : OLD;
            try { box.read(origin, user, migrated); throw new AssertionError(); }
            catch (IOException ex) { assert "local_storage".equals(ex.getMessage()); }
            box.remove(origin, user, migrated);
            box.clear(origin, user);
            assert migrated.isFile();
        }
        box.clear(OLD, 41);
        assert !migrated.exists();
        System.out.println("PASS v65 outbox requires exact origin and account, interrupt and retry retained one scoped segment");
    }

    private static NotificationState grant(String origin, int id) {
        return new NotificationState(new NotificationGrant(origin, id, 100 + id, UUID.randomUUID().toString(),
            System.currentTimeMillis() + 60_000, UUID.randomUUID().toString()), false);
    }

    private static void notifications(AsteringApplication app) throws Exception {
        MemoryStore.seed("astering-device-notifications-v1");
        var store = new NotificationStore(app);
        var first = grant("https://first.invalid", 41);
        var second = grant(OTHER, 42);
        var file = new File(app.getNoBackupFilesDir(), "device-notifications-v1.bin");
        assert store.read() == null;
        store.activate(first);
        var prior = Files.readAllBytes(file.toPath());
        assert !new String(prior, StandardCharsets.ISO_8859_1).contains(first.grant.token);
        assert new NotificationStore(app).read().grant.generation.equals(first.grant.generation);
        store.activate(second);
        try { store.write(first); throw new AssertionError(); }
        catch (IOException ex) { assert "local_storage".equals(ex.getMessage()); }
        var fresh = new NotificationStore(app).read();
        assert fresh.grant.userID == 42 && fresh.grant.origin.equals(OTHER);
        Files.write(file.toPath(), prior);
        assert store.read() == null;
        store.write(second);
        var copy = Files.readAllBytes(file.toPath());
        store.clear();
        assert !file.exists();
        Files.write(file.toPath(), copy);
        assert new NotificationStore(app).read() == null;
        System.out.println("PASS notification generation rejects late writes, previous account and stale file after clear");
    }

    public static void main(String[] args) throws Exception {
        for (var type : new Class<?>[]{ServerSettings.class, TranscriptOutbox.class, OutboxCipher.class,
                  NotificationStore.class, NotificationGrant.class, AsteringApplication.class}) {
            assert type.getProtectionDomain().getCodeSource().getLocation().getPath().contains("bundleDebugClassesToRuntimeJar");
        }
        MemoryStore.enable();
        update(Path.of(args[0]));
        var app = new AsteringApplication();
        firstRun(app);
        migrate(app);
        notifications(app);
    }
}
