package android.os;

public final class Looper {
    // Test callbacks run synchronously. No Android event loop is started.
    private static final Looper MAIN = new Looper();
    public static Looper getMainLooper() { return MAIN; }
    public static Looper myLooper() { return MAIN; }
}
