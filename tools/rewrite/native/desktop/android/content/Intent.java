package android.content;

import java.util.HashMap;
import java.util.Map;

/** JVM substitute for the Android framework's string-extra container. */
public final class Intent {
    private final Map<String, String> extras = new HashMap<>();

    public Intent putExtra(String name, String value) {
        extras.put(name, value);
        return this;
    }

    public String getStringExtra(String name) { return extras.get(name); }
}
