package android.app;

public class Application extends android.content.Context {
    public void onCreate() { throw new AssertionError("No Android lifecycle on a desktop JVM"); }
}
