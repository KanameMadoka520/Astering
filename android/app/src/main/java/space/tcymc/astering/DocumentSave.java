package space.tcymc.astering;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.Process;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructPollfd;
import android.text.format.Formatter;
import android.widget.Toast;
import java.io.IOException;
import java.io.FileDescriptor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;
import java.util.function.IntSupplier;
import org.json.JSONObject;

/** One local document chosen through Android's Storage Access Framework. */
final class DocumentSave implements AutoCloseable {
    interface Reply {
        void post(JSONObject result, String error);
    }

    private static final long WAIT_FOR_PICKER = 180000;
    private static final long WAIT_FOR_CHUNK = 35000;
    private final Activity host;
    private final ContentResolver resolver;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor(
        action -> new Thread(action, "astering-save-document"));
    private Transfer current;
    private long nextPrompt;

    DocumentSave(Activity host) {
        this.host = host;
        resolver = host.getContentResolver();
    }

    void start(JSONObject input, BooleanSupplier alive, BooleanSupplier foreground, IntSupplier requestCode,
               Reply reply) throws Exception {
        if (!alive.getAsBoolean() || !foreground.getAsBoolean()) {
            reply.post(null, "foreground_required");
            return;
        }
        long now = SystemClock.elapsedRealtime();
        if (current != null || now < nextPrompt) {
            reply.post(null, "native_busy");
            return;
        }
        String id = input.getString("transfer_id");
        String name = input.getString("name");
        if (input.length() != 5 || !id.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
            || !DocumentChunks.safeName(name)) {
            reply.post(null, "invalid_request");
            return;
        }
        long size = integer(input, "size");
        if (size < 0 || size > DocumentChunks.MAX_BYTES) {
            reply.post(null, "native_file_limit");
            return;
        }
        nextPrompt = now + 1500;
        Transfer transfer = new Transfer(id, size, alive, reply);
        current = transfer;
        transfer.confirm = new AlertDialog.Builder(host)
            .setTitle(R.string.save_document_title)
            .setMessage(host.getString(R.string.save_document_confirm, name, Formatter.formatFileSize(host, size)))
            .setNegativeButton(R.string.cancel, (dialog, button) -> cancel(transfer, "cancelled"))
            .setPositiveButton(R.string.save_document_location, (dialog, button) -> {
                transfer.confirm = null;
                if (!valid(transfer) || !foreground.getAsBoolean()) {
                    cancel(transfer, "session_changed");
                    return;
                }
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/octet-stream")
                    .putExtra(Intent.EXTRA_TITLE, name)
                    .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                try {
                    transfer.request = requestCode.getAsInt();
                    host.startActivityForResult(intent, transfer.request);
                } catch (RuntimeException unavailable) {
                    transfer.request = -1;
                    cancel(transfer, "native_save_unavailable");
                }
            })
            .setOnCancelListener(dialog -> cancel(transfer, "cancelled"))
            .show();
        timeout(transfer, WAIT_FOR_PICKER);
    }

    boolean result(int code, int result, Intent data) {
        Transfer transfer = current;
        if (transfer == null || transfer.request != code) return false;
        transfer.request = -1;
        Uri uri = result == Activity.RESULT_OK && data != null ? data.getData() : null;
        if (uri == null) {
            if (transfer.cancelled) clear(transfer);
            else cancel(transfer, "cancelled");
            return true;
        }
        if (!writableDocument(uri, data)) {
            if (transfer.cancelled) clear(transfer);
            else cancel(transfer, "native_save_permission");
            return true;
        }
        transfer.uri = uri;
        if (!valid(transfer)) {
            if (transfer.cancelled) discard(transfer);
            else cancel(transfer, "session_changed");
            return true;
        }
        enqueue(transfer, () -> {
            ParcelFileDescriptor output = resolver.openFileDescriptor(uri, "wt", transfer.opening);
            if (output == null) throw new IOException("Missing document");
            transfer.sink = output;
            try {
                FileDescriptor fd = output.getFileDescriptor();
                if (!OsConstants.S_ISREG(Os.fstat(fd).st_mode)) {
                    // A provider can return a pipe instead of a regular file. Only
                    // accept it when this Android version can make writes cancellable.
                    if (Build.VERSION.SDK_INT < 30) throw new IOException("Non-regular document");
                    int flags = Os.fcntlInt(fd, OsConstants.F_GETFL, 0);
                    Os.fcntlInt(fd, OsConstants.F_SETFL, flags | OsConstants.O_NONBLOCK);
                }
            } catch (ErrnoException error) {
                throw new IOException(error);
            }
        }, () -> {
            transfer.ready = true;
            transfer.started.post(receipt(0), null);
        }, transfer.started);
        return true;
    }

    void write(JSONObject input, Reply reply) throws Exception {
        Transfer transfer = target(input, reply, 5);
        if (transfer == null) return;
        byte[] bytes;
        try {
            bytes = transfer.chunks.next(integer(input, "offset"), input.getString("data"));
        } catch (IllegalArgumentException invalid) {
            reply.post(null, "invalid_request");
            return;
        }
        enqueue(transfer, () -> writeChunk(transfer, bytes), () -> {
            transfer.chunks.acknowledge(bytes.length);
            reply.post(receipt(transfer.chunks.written()), null);
        }, reply);
    }

    void finish(JSONObject input, Reply reply) throws Exception {
        Transfer transfer = target(input, reply, 3);
        if (transfer == null) return;
        if (!transfer.chunks.complete()) {
            reply.post(null, "invalid_request");
            return;
        }
        enqueue(transfer, () -> {
            transfer.sink.close();
            transfer.sink = null;
        }, () -> {
            clear(transfer);
            reply.post(receipt(transfer.chunks.written()), null);
            Toast.makeText(host, R.string.save_document_done, Toast.LENGTH_SHORT).show();
        }, reply);
    }

    void cancel(JSONObject input, Reply reply) throws Exception {
        if (input.length() != 3) {
            reply.post(null, "invalid_request");
            return;
        }
        Transfer transfer = current;
        if (transfer != null && transfer.id.equals(input.getString("transfer_id"))) cancel(transfer, "cancelled");
        reply.post(receipt(0), null);
    }

    void revoke() {
        if (current != null) cancel(current, "session_changed");
    }

    void navigationChanged() {
        if (current != null && !current.alive.getAsBoolean()) revoke();
    }

    void stopped() {
        if (current != null && current.request == -1) cancel(current, "cancelled");
    }

    private Transfer target(JSONObject input, Reply reply, int fields) throws Exception {
        Transfer transfer = current;
        if (input.length() != fields || transfer == null || !transfer.id.equals(input.getString("transfer_id"))) {
            reply.post(null, "invalid_request");
        } else if (!valid(transfer)) {
            cancel(transfer, "session_changed");
            reply.post(null, "session_changed");
        } else if (!transfer.ready || transfer.inFlight) {
            reply.post(null, "native_busy");
        } else return transfer;
        return null;
    }

    private boolean valid(Transfer transfer) {
        return current == transfer && !transfer.cancelled && transfer.alive.getAsBoolean();
    }

    private boolean writableDocument(Uri uri, Intent output) {
        try {
            return ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())
                && (output.getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0
                && DocumentsContract.isDocumentUri(host, uri)
                && host.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (RuntimeException invalid) {
            return false;
        }
    }

    private void timeout(Transfer transfer, long millis) {
        main.removeCallbacks(transfer.expire);
        main.postDelayed(transfer.expire, millis);
    }

    private void clear(Transfer transfer) {
        main.removeCallbacks(transfer.expire);
        if (current == transfer) current = null;
    }

    private void cancel(Transfer transfer, String reason) {
        if (current != transfer || transfer.cancelled) return;
        transfer.cancelled = true;
        main.removeCallbacks(transfer.expire);
        transfer.opening.cancel();
        if (transfer.confirm != null) {
            transfer.confirm.dismiss();
            transfer.confirm = null;
        }
        if (!transfer.ready) transfer.started.post(null, reason);
        if (transfer.request != -1) {
            try {
                host.finishActivity(transfer.request);
            } catch (RuntimeException ignored) {
                // A late picker result remains bound to this cancelled request.
            }
            return;
        }
        if (transfer.uri != null) discard(transfer);
        else clear(transfer);
    }

    private void discard(Transfer transfer) {
        worker.execute(() -> {
            try {
                if (transfer.sink != null) transfer.sink.closeWithError("save incomplete");
            } catch (IOException | RuntimeException ignored) {
                // Continue with cleanup of the newly created document.
            }
            transfer.sink = null;
            boolean cleared = false;
            try {
                cleared = DocumentsContract.deleteDocument(resolver, transfer.uri);
            } catch (IOException | RuntimeException ignored) {
                // The selected provider can decline deletion.
            }
            boolean clean = cleared;
            main.post(() -> {
                clear(transfer);
                if (!clean && !host.isDestroyed())
                    Toast.makeText(host, R.string.save_document_partial, Toast.LENGTH_LONG).show();
            });
        });
    }

    private void enqueue(Transfer transfer, Write action, Runnable success, Reply reply) {
        transfer.inFlight = true;
        timeout(transfer, WAIT_FOR_CHUNK);
        worker.execute(() -> {
            boolean written = false;
            if (!transfer.cancelled) {
                try {
                    action.run();
                    written = true;
                } catch (IOException | RuntimeException ignored) {
                    // Report one stable category, without a provider path or message.
                }
            }
            boolean saved = written;
            main.post(() -> {
                transfer.inFlight = false;
                if (!valid(transfer)) {
                    cancel(transfer, "session_changed");
                    if (transfer.ready) reply.post(null, "session_changed");
                    return;
                }
                if (!saved) {
                    cancel(transfer, "native_save_failed");
                    if (transfer.ready) reply.post(null, "native_save_failed");
                    return;
                }
                timeout(transfer, WAIT_FOR_CHUNK);
                success.run();
            });
        });
    }

    private static void writeChunk(Transfer transfer, byte[] bytes) throws IOException {
        FileDescriptor fd = transfer.sink.getFileDescriptor();
        StructPollfd writable = new StructPollfd();
        writable.fd = fd;
        writable.events = (short) OsConstants.POLLOUT;
        StructPollfd[] descriptors = { writable };
        long expires = SystemClock.elapsedRealtime() + WAIT_FOR_CHUNK - 1000;
        int offset = 0;
        try {
            while (offset < bytes.length) {
                if (transfer.cancelled || SystemClock.elapsedRealtime() >= expires)
                    throw new IOException("Document write ended");
                try {
                    int count = Os.write(fd, bytes, offset, bytes.length - offset);
                    if (count < 1) throw new IOException("Empty document write");
                    offset += count;
                } catch (ErrnoException error) {
                    if (error.errno != OsConstants.EAGAIN) throw error;
                    Os.poll(descriptors, 200);
                }
            }
        } catch (ErrnoException error) {
            throw new IOException(error);
        }
    }

    private static long integer(JSONObject input, String field) throws Exception {
        if (!(input.get(field) instanceof Number number) || number.doubleValue() != number.longValue())
            throw new IllegalArgumentException("invalid_request");
        return number.longValue();
    }

    private static JSONObject receipt(long bytes) {
        return AsteringApplication.object("written", bytes);
    }

    @Override public void close() {
        revoke();
        worker.shutdown();
    }

    private interface Write {
        void run() throws IOException;
    }

    private final class Transfer {
        final String id;
        final DocumentChunks chunks;
        final BooleanSupplier alive;
        final Reply started;
        final Runnable expire = () -> cancel(this, "native_timeout");
        final CancellationSignal opening = new CancellationSignal();
        int request = -1;
        boolean ready;
        boolean inFlight;
        volatile boolean cancelled;
        AlertDialog confirm;
        Uri uri;
        // Only the single writer thread can open, use or close the descriptor.
        ParcelFileDescriptor sink;

        Transfer(String id, long size, BooleanSupplier alive, Reply started) {
            this.id = id;
            chunks = new DocumentChunks(size);
            this.alive = alive;
            this.started = started;
        }
    }
}
