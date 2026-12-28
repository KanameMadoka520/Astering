package android.util;

import java.io.*;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

/** Private desktop scratch files only. Does not simulate Android crash durability. */
public final class AtomicFile {
    private final File original, stage;
    public AtomicFile(File file) {
        original = file;
        stage = new File(file.getParentFile(), file.getName() + ".stage");
    }
    public File getBaseFile() { return original; }
    public FileInputStream openRead() throws IOException { return new FileInputStream(original); }
    public FileOutputStream startWrite() throws IOException { return new FileOutputStream(stage); }
    public void finishWrite(FileOutputStream stream) throws IOException {
        stream.close();
        Files.move(stage.toPath(), original.toPath(), StandardCopyOption.ATOMIC_MOVE);
    }
    public void failWrite(FileOutputStream stream) throws IOException { stream.close(); stage.delete(); }
    public void delete() { original.delete(); stage.delete(); }
}
