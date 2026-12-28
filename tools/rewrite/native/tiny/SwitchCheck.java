package space.tcymc.astering;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.ExecutorService;

/** No real weights or network traffic. Uses Debug model management and verification. */
public final class SwitchCheck {
    private static void idle(OfflineModels manager) throws Exception {
        var deadline = System.nanoTime() + 5_000_000_000L;
        while (!"idle".equals(manager.snapshot().getString("phase"))) {
            if (System.nanoTime() > deadline) throw new AssertionError("model store timeout");
            Thread.sleep(5);
        }
    }

    private static void close(OfflineModels manager) throws Exception {
        var worker = OfflineModels.class.getDeclaredField("worker");
        worker.setAccessible(true);
        ((ExecutorService) worker.get(manager)).shutdownNow();
    }

    public static void main(String[] args) throws Exception {
        for (var type : new Class<?>[]{OfflineModels.class, OfflineModelDownload.class}) {
            assert type.getProtectionDomain().getCodeSource().getLocation().getPath().contains("bundleDebugClassesToRuntimeJar");
        }
        var app = new AsteringApplication();
        var base = app.getNoBackupFilesDir().toPath().resolve("offline-models");
        for (var model : OfflineModelCatalog.all()) {
            var file = Files.createDirectories(base.resolve(model.id)).resolve("sample.bin");
            var contents = model.sample.clone();
            if (model.id.equals("bad")) contents[0] ^= 1;
            Files.write(file, contents);
        }
        var preferences = app.getSharedPreferences("offline-models", 0);
        preferences.edit().putString("selected", "bad").commit();
        var first = new OfflineModels(app);
        try {
            idle(first);
            assert !first.hasSelected() && first.acquire() == null;
            assert preferences.getString("selected", "").isEmpty();
            assert "model_not_ready".equals(first.select("bad"));
            assert first.select("one") == null;
            var lease = first.acquire();
            assert lease.model.id.equals("one") && Files.isRegularFile(Path.of(lease.path("sample.bin")));
            assert "already_recording".equals(first.select("two"));
            assert "already_recording".equals(first.remove("one"));
            lease.close();
            lease.close();
            assert first.select("two") == null;
            assert first.selected().id.equals("two");
        } finally {
            close(first);
        }
        var second = new OfflineModels(app);
        try {
            idle(second);
            assert second.selected().id.equals("two");
            assert second.remove("two") == null;
            idle(second);
            assert !Files.exists(base.resolve("two")) && Files.exists(base.resolve("one/sample.bin"));
            assert !second.hasSelected() && preferences.getString("selected", "").isEmpty();
            assert "model_not_ready".equals(second.select("two"));
            assert second.select("one") == null;
        } finally {
            close(second);
        }
        System.out.println("PASS tiny assets, checksum rejection, active lease, switch, reopen and delete without fallback");
    }
}
