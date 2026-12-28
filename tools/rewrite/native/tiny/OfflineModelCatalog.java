package space.tcymc.astering;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;

/** Data fixture only, loaded in a second desktop JVM after inspecting the real APK.
 * The scanner and Download.verified still verify every asset's length and hash.
 * Nothing calls download, resolves this URL or invokes speech recognition. */
final class OfflineModelCatalog {
    static final class Model {
        final String id;
        final List<OfflineModelDownload.Asset> assets;
        final byte[] sample;

        Model(String id) {
            this.id = id;
            sample = ("synthetic " + id).getBytes(StandardCharsets.UTF_8);
            String url = "https://huggingface.co/example/fixture/resolve/" + "a".repeat(40) + "/sample.bin";
            try {
                var digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(sample));
                assets = List.of(new OfflineModelDownload.Asset("sample.bin", url, sample.length, digest));
            } catch (Exception problem) {
                throw new AssertionError(problem);
            }
        }
        long bytes() { return sample.length; }
    }

    private static final List<Model> ROWS = List.of(new Model("one"), new Model("two"), new Model("bad"));
    static List<Model> all() { return ROWS; }
    static Model get(String id) { return ROWS.stream().filter(m -> m.id.equals(id)).findFirst().orElse(null); }
}
