package space.tcymc.astering;

import java.util.function.IntFunction;
import java.util.function.Predicate;

/** Return the whole selection in picker order or cancel it. Never send a partial list. */
final class DocumentSelection {
    private DocumentSelection() {}

    static <T> T[] collect(T[] items, IntFunction<T> selected, Predicate<T> allowed) {
        if (items.length == 0) return null;
        try {
            for (int i = 0; i < items.length; i++) {
                if (Thread.currentThread().isInterrupted()) return null;
                T item = selected.apply(i);
                if (item == null || !allowed.test(item)) return null;
                items[i] = item;
            }
        } catch (RuntimeException unavailable) {
            // Access can be revoked while the picker returns to the activity.
            return null;
        }
        return Thread.currentThread().isInterrupted() ? null : items;
    }
}
