package com.skia.ceres.imageeditor.jetbrains;

import com.intellij.openapi.components.PersistentStateComponent;
import com.intellij.openapi.components.RoamingType;
import com.intellij.openapi.components.SettingsCategory;
import com.intellij.openapi.components.Storage;
import org.jetbrains.annotations.NotNull;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@com.intellij.openapi.components.State(
    name = "LunaImageEditorApplicationSettings",
    storages = @Storage(value = "luna-image-editor.xml", roamingType = RoamingType.DEFAULT),
    category = SettingsCategory.TOOLS
)
public final class ApplicationSettingsService implements PersistentStateComponent<ApplicationSettingsService.State> {
    // Keep this advertised list aligned with package.json. Storage accepts new TXT/CRED keys dynamically.
    static final List<String> KEYS = List.of(
        "skia.check-usage.txt",
        "skia.active.txt",
        "skia.license-check.txt",
        "skia.last-seen-sidebar-version.txt",
        "skia.last-seen-version.txt",
        "skia.last-seen-news-notification.txt",
        "skia.canvas-tool-preferences.txt",
        "skia.license.txt",
        "skia.overlay-images.txt"
    );

    public static final class State {
        public Map<String, String> values = new LinkedHashMap<>();
    }

    private State state = new State();

    @Override
    public synchronized @NotNull State getState() {
        State snapshot = new State();
        snapshot.values.putAll(state.values);
        return snapshot;
    }

    @Override
    public synchronized void loadState(@NotNull State savedState) {
        State replacement = new State();
        replacement.values.putAll(savedState.values);
        state = replacement;
    }

    synchronized String get(String key) {
        return state.values.get(key);
    }

    synchronized void set(String key, String value) {
        state.values.put(key, value);
    }

    synchronized void remove(String key) {
        state.values.remove(key);
    }
}
