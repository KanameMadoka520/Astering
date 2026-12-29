package space.tcymc.astering;

import static space.tcymc.astering.AsteringApplication.object;

import android.content.Intent;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;
import okhttp3.Cookie;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONArray;
import org.json.JSONObject;

/** JVM harness for the original app's package-private classes. Never uses Android device state. */
public final class DeviceClient {
    private final String origin;
    private final OkHttpClient http;
    private static final String TITLE = "仅限本机实验";
    private static final String IMPORT = "/segments/import";
    private static final long ELAPSED = 800_000L;
    private static final int BOOT = 5;

    private DeviceClient(String origin, Path certificate) throws Exception {
        if (!origin.matches("https://127\\.0\\.0\\.1:[0-9]{1,5}") || SitePolicy.parseServer(origin) == null)
            throw new IllegalArgumentException("loopback HTTPS only");
        this.origin = origin;
        KeyStore local = KeyStore.getInstance(KeyStore.getDefaultType());
        local.load(null, null);
        try (InputStream stream = Files.newInputStream(certificate)) {
            local.setCertificateEntry("test", CertificateFactory.getInstance("X.509").generateCertificate(stream));
        }
        TrustManagerFactory trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trust.init(local);
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, trust.getTrustManagers(), null);
        http = new OkHttpClient.Builder()
            .proxy(java.net.Proxy.NO_PROXY)
            .sslSocketFactory(tls.getSocketFactory(), (X509TrustManager) trust.getTrustManagers()[0])
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .callTimeout(10, TimeUnit.SECONDS).build();
    }

    private Request.Builder request(String path) {
        return new Request.Builder().url(origin + "/api/v2" + path).header("Origin", origin)
            .header("Accept", "application/json").header("Cache-Control", "no-store");
    }

    private RequestBody json(JSONObject data) {
        return RequestBody.create(data.toString(), MediaType.get("application/json"));
    }

    private JSONObject exchange(String path, String token, JSONObject body, int expected) throws Exception {
        Request.Builder outbound = request(path);
        if (token != null) outbound.header("Authorization", "Bearer " + token);
        if (body != null) outbound.post(json(body));
        try (Response response = http.newCall(outbound.build()).execute()) {
            assert response.code() == expected : path + " got " + response.code();
            if (expected >= 400) return null;
            byte[] data = response.body().bytes();
            assert data.length <= 262144;
            return new JSONObject(new String(data, StandardCharsets.UTF_8));
        }
    }

    private record Login(String token, String cookie, long uid) {}

    private Login login(Request req, long uid) throws Exception {
        try (Response response = http.newCall(req).execute()) {
            assert response.code() == 200 : "login/refresh " + response.code();
            String token = new JSONObject(response.body().string()).getString("token");
            assert SessionIdentity.parse(token).userID == uid;
            var pair = NativeSession.refreshCookies(origin, response.headers("Set-Cookie"));
            assert pair.size() == 2;
            var refreshUrl = HttpUrl.get(SitePolicy.parseServer(origin).refreshURL());
            Cookie first = Cookie.parse(refreshUrl, pair.get(0));
            Cookie second = Cookie.parse(refreshUrl, pair.get(1));
            assert first.matches(refreshUrl) != second.matches(refreshUrl);
            assert first.value().equals(second.value());
            return new Login(token, SitePolicy.REFRESH_COOKIE + "=" + first.value(), uid);
        }
    }

    private Login register() throws Exception {
        var user = "test-" + UUID.randomUUID().toString().substring(0, 12);
        var password = UUID.randomUUID().toString();
        var body = object("username", user, "password", password, "email", user + "@example.test");
        long uid = exchange("/register", null, body, 201).getLong("id");
        return login(request("/login").post(json(object("username", user, "password", password))).build(), uid);
    }

    private Login refresh(Login before) throws Exception {
        var req = request("/user/token/refresh").header("Cookie", before.cookie)
            .post(RequestBody.create(new byte[0], null)).build();
        var next = login(req, before.uid);
        assert !next.cookie.equals(before.cookie);
        try (Response denied = http.newCall(req).execute()) {
            assert denied.code() == 401 : "stale cookie " + denied.code();
        }
        assert exchange("/user", next.token, null, 200).getLong("id") == before.uid;
        return next;
    }

    private Login session(Login one, Login two, long note) throws Exception {
        SessionFence fence = new SessionFence();
        fence.bindServer(origin);
        assert fence.set(one.token);
        var before = fence.ticket();
        assert !fence.verified(before) && fence.markVerified(before);
        var lease = new RecordingLease(before, note, UUID.randomUUID().toString());
        var next = refresh(one);
        assert !fence.set(next.token) && fence.verified(fence.ticket());
        assert lease.matches(fence.ticket(), note) && !lease.matches(fence.ticket(), note + 1);
        assert lease.notificationMatches(lease.generation, note);
        assert !lease.notificationMatches(UUID.randomUUID().toString(), note);
        assert fence.set(two.token) && !fence.current(before) && !fence.markVerified(before);
        assert !lease.matches(fence.ticket(), note) && !fence.verified(fence.ticket());
        fence.clear();
        assert fence.ticket() == null && fence.set(next.token);
        assert !lease.matches(fence.ticket(), note);
        var priorSite = fence.ticket();
        fence.bindServer("https://localhost.invalid"); // Policy only. No request goes to this origin.
        assert !fence.current(priorSite) && fence.ticket() == null;
        System.out.println("PASS JVM TLS host-only refresh pair, stale replay, SID, user, origin and recording generation");
        return next;
    }

    private void segments(Login owner, Login peer, long note) throws Exception {
        String path = "/notes/" + note;
        String id = UUID.randomUUID().toString();
        Instant started = Instant.now().minusSeconds(10_000);
        long offset = 8_420_000L;
        var payload = object("note_id", note, "client_id", id, "text", TITLE,
            "start_ms", offset + 500, "end_ms", offset + 1500, "timing_estimated", true,
            "recording_id", UUID.randomUUID().toString(), "recording_started_at", started.toString(),
            "recording_offset_ms", offset, "captured_at", started.plusMillis(offset).toString(),
            "timezone", "Asia/Shanghai", "append_to_article", true);
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        byte[] encrypted = OutboxCipher.encrypt(key, origin, owner.uid, id,
            payload.toString().getBytes(StandardCharsets.UTF_8));
        byte[] clear = OutboxCipher.decrypt(key, origin, owner.uid, id, encrypted);
        var recovered = new JSONObject(new String(clear, StandardCharsets.UTF_8));
        exchange(path + IMPORT, peer.token, recovered, 404);
        var first = exchange(path + IMPORT, owner.token, recovered, 201).getJSONObject("segment");
        var retry = exchange(path + IMPORT, owner.token, recovered, 201).getJSONObject("segment");
        assert first.getLong("id") == retry.getLong("id");
        assert first.getLong("note_id") == note && first.getString("client_id").equals(id);
        // The server rebases a new recording on the note's actual previous duration (zero).
        assert first.getLong("start_ms") == offset && first.getLong("end_ms") == offset + 1000;
        assert first.getLong("recording_offset_ms") == offset;
        assert Instant.parse(first.getString("captured_at")).toEpochMilli() == started.toEpochMilli() + offset;
        assert exchange(path + "/segments", owner.token, null, 200).getJSONArray("items").length() == 1;
        String text = exchange(path, owner.token, null, 200).getString("content");
        assert text.indexOf(TITLE) >= 0 && text.indexOf(TITLE) == text.lastIndexOf(TITLE);
        System.out.println("PASS JVM outbox ciphertext, 8420s offset, other owner denied, replay keeps one receipt and article");
    }

    private void live(Login login, long note, String version, String expected) throws Exception {
        var command = object("engine", "online", "connection_id", "synthetic-unconfigured",
            "connection_version", version);
        var intent = new Intent();
        RecordingTarget.fromBridge(command).putExtras(intent);
        assert java.util.Objects.equals(intent.getStringExtra("connection_version"), version);
        var target = RecordingTarget.fromIntent(intent);
        var frame = target.start(login.token, note, "auto", 420000, UUID.randomUUID().toString(),
            Instant.now().minusSeconds(430).toString(), 420000, "UTC", false);
        assert frame.getString("connection_id").equals("synthetic-unconfigured");
        assert frame.has("connection_version") == (version != null);
        assert version == null || version.equals(frame.getString("connection_version"));
        var result = new CompletableFuture<String>();
        var request = new Request.Builder().url(SitePolicy.parseServer(origin).liveURL())
            .header("Origin", origin).build();
        WebSocket socket = http.newWebSocket(request, new WebSocketListener() {
            @Override public void onOpen(WebSocket ws, Response response) {
                ws.send(frame.toString());
            }
            @Override public void onMessage(WebSocket ws, String text) {
                JSONObject event = new JSONObject(text);
                result.complete("error".equals(event.optString("type")) ? event.optString("code") : "unexpected");
            }
            @Override public void onFailure(WebSocket ws, Throwable failure, Response response) {
                result.complete("transport");
            }
        });
        try {
            assert result.get(12, TimeUnit.SECONDS).equals(expected) : "WSS response " + result.getNow("unknown");
        } finally {
            socket.cancel();
        }
    }

    private void alarms(NotificationGrant grant, JSONObject value) throws Exception {
        var data = NotificationSnapshot.parse(value, grant.userID, true);
        assert data.remindersComplete && data.reminders.size() == 3 : "reminders " + data.reminders.size();
        var redacted = NotificationSnapshot.parse(value, grant.userID, false);
        assert redacted.reminders.stream().noneMatch(r -> !r.title.isEmpty());
        var state = new NotificationState(grant, true);
        assert !state.apply(data, System.currentTimeMillis(), ELAPSED, BOOT);
        assert state.valid(ELAPSED, BOOT) && !state.valid(ELAPSED, BOOT + 1);
        assert state.takeDue(ELAPSED, BOOT).isEmpty();
        long first = state.nextAlarm(ELAPSED, BOOT);
        assert first > ELAPSED && state.takeDue(first, BOOT + 1).isEmpty();
        assert state.takeDue(first - 1, BOOT).isEmpty();
        var due = state.takeDue(first, BOOT);
        assert due.size() == 1 && due.get(0).source.equals("start") && TITLE.equals(due.get(0).title);
        state.hidePreviews();
        String serialized = state.json().toString();
        assert !serialized.contains(TITLE);
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        var saved = NotificationCipher.encrypt(key, serialized.getBytes(StandardCharsets.UTF_8));
        var json = new String(NotificationCipher.decrypt(key, saved), StandardCharsets.UTF_8);
        var resumed = NotificationState.restore(new JSONObject(json));
        assert !resumed.preview && resumed.takeDue(first, BOOT).isEmpty();
        long second = resumed.nextAlarm(first, BOOT);
        var alarms = resumed.takeDue(second, BOOT);
        assert alarms.size() == 1 && alarms.get(0).source.equals("explicit") && alarms.get(0).title.isEmpty();
        long third = resumed.nextAlarm(second, BOOT);
        assert third > second;
        assert resumed.valid(third + 3600_001, BOOT);
        assert resumed.takeDue(third + 3600_001, BOOT).isEmpty();
        assert !resumed.valid(ELAPSED + 86_400_000, BOOT);
        System.out.println("PASS JVM start/due and explicit alarms, boot invalidation, encrypted restore, late wake and redaction");
    }

    private void rejected(NotificationApi api, NotificationGrant old) throws Exception {
        try {
            api.snapshot(old);
            throw new AssertionError("old notification token still active");
        } catch (NotificationApi.Failure denied) {
            assert denied.code.equals("authentication");
        }
    }

    private void notifications(Login one, Login two) throws Exception {
        long project = exchange("/projects", one.token, object("title", TITLE), 201).getLong("id");
        String tasks = "/projects/" + project + "/tasks";
        Instant now = Instant.now();
        exchange(tasks, one.token, object("title", TITLE, "start_date", now.plusSeconds(1800).toString(),
            "due_date", now.plusSeconds(7200).toString()), 201);
        var explicit = object("relative_to", "due_date", "relative_period", -600);
        exchange(tasks, one.token, object("title", TITLE, "due_date", now.plusSeconds(3600).toString(),
            "reminders", new JSONArray().put(explicit)), 201);
        String device = UUID.randomUUID().toString();
        NotificationApi api = new NotificationApi(http);
        var grant = NotificationGrant.issued(origin, one.uid, api.issue(origin, one.token, device, "测试一"));
        exchange("/notes", grant.token, null, 401);
        var peer = NotificationGrant.issued(origin, two.uid, api.issue(origin, two.token, device, "测试二"));
        var other = api.snapshot(peer);
        assert !other.toString().contains(TITLE);
        assert NotificationSnapshot.parse(other, two.uid, false).reminders.isEmpty();
        alarms(grant, api.snapshot(grant));
        var renewed = NotificationGrant.issued(origin, one.uid, api.issue(origin, one.token, device, "更新"));
        rejected(api, grant);
        assert NotificationSnapshot.parse(api.snapshot(renewed), one.uid, false).reminders.size() == 3;
        api.revoke(renewed, one.token);
        rejected(api, renewed);
        assert NotificationSnapshot.parse(api.snapshot(peer), two.uid, false).reminders.isEmpty();
        api.revoke(peer, two.token);
        rejected(api, peer);
        System.out.println("PASS JVM NotificationApi, scoped grant, same-installation account isolation, rotation and revoke");
    }

    public static void main(String[] args) throws Exception {
        if (!DeviceClient.class.desiredAssertionStatus()) throw new IllegalStateException("enable assertions");
        var test = new DeviceClient(args[0], Path.of(args[1]));
        try {
            var one = test.register();
            var two = test.register();
            long note = test.exchange("/notes", one.token, object("title", TITLE), 201).getLong("id");
            var next = test.session(one, two, note);
            test.live(next, note, null, "connection");
            System.out.println("PASS JVM legacy WSS 420s resume omits the optional version and reaches connection authorization");
            String selected = "af".repeat(32);
            test.live(next, note, selected, "connection");
            test.live(two, note, selected, "note_unavailable");
            System.out.println("PASS production Java carries the version through bridge, Intent and TLS first frame; other account denied");
            test.segments(next, two, note);
            test.notifications(next, two);
        } finally {
            test.http.dispatcher().executorService().shutdownNow();
            test.http.connectionPool().evictAll();
        }
    }
}
