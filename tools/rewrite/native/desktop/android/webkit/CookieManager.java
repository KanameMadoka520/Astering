package android.webkit;

import java.util.HashMap;
import java.util.Map;
import okhttp3.Cookie;
import okhttp3.HttpUrl;

/** Deliberately small test adapter. Only serves the selected loopback origin. */
public final class CookieManager {
    private static final CookieManager INSTANCE = new CookieManager();
    private final Map<String, String> values = new HashMap<>();
    private String origin;
    public static CookieManager getInstance() { return INSTANCE; }
    public synchronized void login(String home, String value) {
        assert home.matches("https://127[.]0[.]0[.]1:[0-9]{1,5}");
        origin = home;
        values.clear();
        for (String version : new String[]{"v1", "v2"}) {
            values.put("/api/" + version + "/user/token/refresh", value);
        }
    }
    public synchronized String getCookie(String url) {
        assert url.startsWith(origin + "/");
        return values.get(url.substring(origin.length()));
    }
    public synchronized void setCookie(String url, String header, ValueCallback<Boolean> saved) {
        assert url.startsWith(origin + "/");
        var cookie = Cookie.parse(HttpUrl.get(url), header);
        assert cookie != null && cookie.hostOnly() && cookie.secure() && cookie.httpOnly();
        assert values.containsKey(cookie.path());
        values.put(cookie.path(), cookie.name() + "=" + cookie.value());
        saved.onReceiveValue(true);
    }
}
