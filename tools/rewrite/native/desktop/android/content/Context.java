package android.content;

import java.io.File;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;

/** Per-process preference double for Android-independent storage checks. */
public class Context {
    private final Map<String, SharedPreferences> files = new HashMap<>();
    public File getNoBackupFilesDir() { return new File(System.getProperty("user.dir")); }
    public String getString(int resource) { return "test resource"; }
    public SharedPreferences getSharedPreferences(String name, int mode) {
        assert mode == 0;
        return files.computeIfAbsent(name, ignored -> prefs(new HashMap<>()));
    }

    private static SharedPreferences prefs(Map<String, Object> input) {
        return (SharedPreferences) Proxy.newProxyInstance(Context.class.getClassLoader(),
            new Class<?>[]{SharedPreferences.class}, (proxy, method, args) -> switch (method.getName()) {
                case "getString", "getBoolean" -> input.getOrDefault(args[0], args[1]);
                case "edit" -> edit(input);
                default -> throw new AssertionError(method.getName());
            });
    }

    private static SharedPreferences.Editor edit(Map<String, Object> target) {
        var updates = new HashMap<>(target);
        return (SharedPreferences.Editor) Proxy.newProxyInstance(Context.class.getClassLoader(),
            new Class<?>[]{SharedPreferences.Editor.class}, (proxy, method, args) -> {
                switch (method.getName()) {
                    case "putBoolean", "putString" -> updates.put((String) args[0], args[1]);
                    case "clear" -> updates.clear();
                    case "remove" -> updates.remove(args[0]);
                    case "apply", "commit" -> {
                        target.clear();
                        target.putAll(updates);
                        return true;
                    }
                    default -> throw new AssertionError(method.getName());
                }
                return proxy;
            });
    }
}
