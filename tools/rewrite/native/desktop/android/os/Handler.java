package android.os;

public final class Handler {
    public Handler(Looper ignored) {}
    public boolean post(Runnable action) { action.run(); return true; }
}
