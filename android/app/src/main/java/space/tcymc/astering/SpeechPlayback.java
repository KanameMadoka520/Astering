package space.tcymc.astering;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import java.util.Locale;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

// Owned by the foreground activity. One short chunk in flight, no queue or
// text persisted across page, microphone, user or server changes.
final class SpeechPlayback {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AudioAttributes attributes = new AudioAttributes.Builder()
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .build();
    private TextToSpeech engine;
    private AudioManager manager;
    private AudioFocusRequest focus;
    private long focusEpoch;
    private final Runnable yieldFocus = this::releaseFocus;
    private boolean ready;
    private long epoch;
    private String utterance;
    private Consumer<String> callback;
    private Runnable pending;
    private final Runnable timeout = () -> closeWith("speech_unavailable");

    // Chunks of one answer share focus. If a call, another player or a
    // different assistant takes over, never restart an old answer by itself.
    private boolean requestFocus(Context context) {
        main.removeCallbacks(yieldFocus);
        if (focus != null) return true;
        manager = context.getApplicationContext().getSystemService(AudioManager.class);
        if (manager == null) return false;
        long owner = ++focusEpoch;
        AudioFocusRequest request = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attributes)
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener(change -> {
                if (change < 0 && focus != null && owner == focusEpoch) close();
            }, main)
            .build();
        if (manager.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false;
        focus = request;
        return true;
    }

    private void releaseFocus() {
        main.removeCallbacks(yieldFocus);
        AudioFocusRequest prior = focus;
        focus = null;
        if (manager != null && prior != null) {
            try { manager.abandonAudioFocusRequest(prior); } catch (RuntimeException ignored) {}
        }
        manager = null;
    }

    void speak(Context context, String text, String language, BooleanSupplier valid, Consumer<String> reply) {
        Locale requested = Locale.forLanguageTag(language);
        if (text.isEmpty() || text.length() > 200 || language.length() > 35 || requested.getLanguage().isEmpty()) {
            reply.accept("invalid_request");
            return;
        }
        if (callback != null) close();
        callback = reply;
        pending = () -> {
            pending = null;
            if (!valid.getAsBoolean()) {
                closeWith("session_changed");
                return;
            }
            try {
                Voice voice = localVoice(requested);
                if (voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS) {
                    closeWith("speech_unavailable");
                    return;
                }
                Voice selected = engine.getVoice();
                if (selected == null || !selected.getName().equals(voice.getName()) || selected.isNetworkConnectionRequired()) {
                    closeWith("speech_unavailable");
                    return;
                }
                if (!requestFocus(context)) {
                    closeWith("cancelled");
                    return;
                }
                main.removeCallbacks(timeout);
                main.postDelayed(timeout, 85000);
                utterance = java.util.UUID.randomUUID().toString();
                if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, utterance) != TextToSpeech.SUCCESS) {
                    closeWith("speech_unavailable");
                }
            } catch (RuntimeException error) {
                closeWith("speech_unavailable");
            }
        };
        if (ready) {
            pending.run();
            return;
        }
        main.postDelayed(timeout, 6000);
        long owner = ++epoch;
        try {
            engine = new TextToSpeech(context.getApplicationContext(), status ->
                main.post(() -> initialized(owner, status)));
        } catch (RuntimeException error) {
            closeWith("speech_unavailable");
        }
    }

    private void initialized(long owner, int status) {
        if (epoch != owner || pending == null) return;
        if (status != TextToSpeech.SUCCESS || engine == null) {
            closeWith("speech_unavailable");
            return;
        }
        try {
            if (engine.setAudioAttributes(attributes) != TextToSpeech.SUCCESS ||
                engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) {}
                    @Override public void onDone(String id) { finished(id, null); }
                    @Override public void onError(String id) { finished(id, "speech_unavailable"); }
                    @Override public void onStop(String id, boolean interrupted) { finished(id, "cancelled"); }
                }) != TextToSpeech.SUCCESS) {
                closeWith("speech_unavailable");
                return;
            }
        } catch (RuntimeException error) {
            closeWith("speech_unavailable");
            return;
        }
        ready = true;
        pending.run();
    }

    private void finished(String id, String error) {
        main.post(() -> {
            if (utterance == null || !utterance.equals(id)) return;
            if (error != null) closeWith(error);
            else {
                main.postDelayed(yieldFocus, 180);
                resolve(null);
            }
        });
    }

    private Voice localVoice(Locale requested) {
        Set<Voice> voices = engine.getVoices();
        if (voices == null) return null;
        Voice best = null;
        int score = -1;
        for (Voice v : voices) {
            if (v.isNetworkConnectionRequired() || v.getLocale() == null ||
                !requested.getLanguage().equals(v.getLocale().getLanguage()) ||
                (v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))) continue;
            int rank = v.getQuality() + (requested.getCountry().equals(v.getLocale().getCountry()) ? 1000 : 0);
            if (rank > score) {
                best = v;
                score = rank;
            }
        }
        return best;
    }

    private void resolve(String error) {
        main.removeCallbacks(timeout);
        Consumer<String> previous = callback;
        utterance = null;
        callback = null;
        pending = null;
        if (previous != null) previous.accept(error);
    }

    void close() {
        closeWith("cancelled");
    }

    private void closeWith(String error) {
        epoch++;
        ready = false;
        if (engine != null) {
            try { engine.stop(); } catch (RuntimeException ignored) {}
            try { engine.shutdown(); } catch (RuntimeException ignored) {}
            engine = null;
        }
        releaseFocus();
        resolve(error);
    }
}
