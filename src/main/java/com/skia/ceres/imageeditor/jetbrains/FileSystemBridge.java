package com.skia.ceres.imageeditor.jetbrains;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.intellij.openapi.project.Project;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Base64;
import java.util.Comparator;
import java.util.Locale;

final class FileSystemBridge {
    private static final Gson GSON = new Gson();

    private final Project project;
    private final String origin;

    private final java.util.Set<Path> approvedFiles = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private final java.util.Set<Path> approvedFolders = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private JsonObject folderPermission(JsonObject data) throws IOException {
        String operation = string(data, "operation");
        JsonObject response = new JsonObject();
        if (operation.equals("revokePermission")) {
            approvedFolders.remove(Path.of(string(data, "path")).toAbsolutePath().normalize());
            approvedFiles.remove(Path.of(string(data, "path")).toAbsolutePath().normalize());
            response.addProperty("permission", "prompt");
            return response;
        }
        if (operation.equals("queryPermission")) {
            try { ensureFolderAccess(Path.of(string(data, "path"))); response.addProperty("permission", "granted"); }
            catch (IOException denied) { response.addProperty("permission", "prompt"); }
            return response;
        }
        java.util.concurrent.atomic.AtomicReference<com.intellij.openapi.vfs.VirtualFile> chosen = new java.util.concurrent.atomic.AtomicReference<>();
        var descriptor = new com.intellij.openapi.fileChooser.FileChooserDescriptor(false, true, false, false, false, false);
        descriptor.setTitle("Grant folder access: " + origin);
        Runnable picker = () -> {
            // User-requested picker only; automatic project access must not steal focus.
            var frame = com.intellij.openapi.wm.WindowManager.getInstance().getFrame(project);
            if (frame != null) {
                frame.setExtendedState(frame.getExtendedState() & ~java.awt.Frame.ICONIFIED);
                frame.toFront();
                frame.requestFocus();
            }
            chosen.set(com.intellij.openapi.fileChooser.FileChooser.chooseFile(descriptor, project, null));
        };
        if (com.intellij.openapi.application.ApplicationManager.getApplication().isDispatchThread()) picker.run();
        else com.intellij.openapi.application.ApplicationManager.getApplication().invokeAndWait(picker);
        if (chosen.get() == null) { response.addProperty("error", "Folder selection cancelled"); response.addProperty("errorName", "AbortError"); return response; }
        Path selected = Path.of(chosen.get().getPath()).toRealPath();
        if (operation.equals("requestPermission") && !selected.equals(Path.of(string(data, "path")).toRealPath())) throw new IOException("Select the requested folder to restore access.");
        if (operation.equals("showDirectoryPicker") && !bool(data, "multiple")) approvedFolders.clear();
        approvedFolders.add(selected);
        response.addProperty("path", selected.toString());
        response.addProperty("name", chosen.get().getName());
        response.addProperty("permission", "granted");
        return response;
    }

    private void ensureFolderAccess(Path requested) throws IOException {
        Path absolute = requested.toAbsolutePath().normalize();
        Path existing = absolute;
        while (!Files.exists(existing)) {
            existing = existing.getParent();
            if (existing == null) throw new IOException("Path does not exist.");
        }
        Path target = existing.toRealPath().resolve(existing.relativize(absolute)).normalize();
        if (!approvedFiles.contains(target) && approvedFolders.stream().noneMatch(target::startsWith)) throw new IOException("Folder access has not been granted: " + requested);
    }


    FileSystemBridge(Project project, String origin) {
        this.project = project;
        this.origin = origin;
    }

    // IDE-only grant, deliberately absent from execute() and the public HTTP operations.
    // Keep this automatic access exclusive to VS Code/JetBrains hosts.
    JsonObject grantIdeProject(Path projectPath) throws IOException {
        Path selected = projectPath.toRealPath();
        if (!Files.isDirectory(selected)) throw new IOException("The IDE project is not a directory.");
        approvedFolders.clear();
        approvedFiles.clear();
        approvedFolders.add(selected);
        JsonObject result = new JsonObject();
        result.addProperty("path", selected.toString());
        result.addProperty("name", selected.getFileName() == null ? selected.toString() : selected.getFileName().toString());
        return result;
    }

    JsonObject execute(JsonObject data) throws IOException {
        return switch (string(data, "operation")) {
            case "showDirectoryPicker", "queryPermission", "requestPermission", "revokePermission" -> folderPermission(data);
            case "entries" -> entries(data);
            case "getDirectoryHandle" -> getDirectoryHandle(data);
            case "getFileHandle" -> getFileHandle(data);
            case "removeEntry" -> removeEntry(data);
            // Removed checkWrite because it is no longer needed.
            case "showOpenFilePicker", "showSaveFilePicker" -> filePicker(data);
            default -> throw new IOException("Unsupported filesystem operation: " + string(data, "operation"));
        };
    }

    Path permittedPath(String value) throws IOException { return resolvePath(value); }

    private JsonObject filePicker(JsonObject data) throws IOException {
        JsonObject options = object(data, "options");
        java.util.concurrent.atomic.AtomicReference<JsonObject> result = new java.util.concurrent.atomic.AtomicReference<>();
        Runnable picker = () -> {
            // User-requested picker only; automatic project access must not steal focus.
            var frame = com.intellij.openapi.wm.WindowManager.getInstance().getFrame(project);
            if (frame != null) {
                frame.setExtendedState(frame.getExtendedState() & ~java.awt.Frame.ICONIFIED);
                frame.toFront();
                frame.requestFocus();
            }
            JsonArray selected = new JsonArray();
            if (string(data, "operation").equals("showSaveFilePicker")) {
                var dialog = com.intellij.openapi.fileChooser.FileChooserFactory.getInstance().createSaveFileDialog(
                    new com.intellij.openapi.fileChooser.FileSaverDescriptor("Save file: " + origin, ""), project);
                var saved = dialog.save((com.intellij.openapi.vfs.VirtualFile) null, string(options, "suggestedName"));
                if (saved != null) {
                    Path file = saved.getFile().toPath().toAbsolutePath().normalize();
                    approvedFiles.add(file);
                    JsonObject item = new JsonObject(); item.addProperty("name", file.getFileName().toString()); item.addProperty("path", file.toString());
                    result.set(item);
                }
            } else {
                var descriptor = new com.intellij.openapi.fileChooser.FileChooserDescriptor(true, false, false, false, false, bool(options, "multiple"));
                descriptor.setTitle("Open files: " + origin);
                var files = com.intellij.openapi.fileChooser.FileChooser.chooseFiles(descriptor, project, null);
                for (var file : files) {
                    Path target = Path.of(file.getPath()).toAbsolutePath().normalize();
                    approvedFiles.add(target);
                    JsonObject item = new JsonObject(); item.addProperty("name", file.getName()); item.addProperty("path", target.toString()); selected.add(item);
                }
                if (!selected.isEmpty()) { JsonObject response = new JsonObject(); response.add("files", selected); result.set(response); }
            }
        };
        com.intellij.openapi.application.ApplicationManager.getApplication().invokeAndWait(picker);
        if (result.get() == null) { JsonObject error = error("Selection cancelled"); error.addProperty("errorName", "AbortError"); return error; }
        return result.get();
    }

    private JsonObject entries(JsonObject data) throws IOException {
        Path directory = resolvePath(string(data, "path"));
        JsonArray entries = new JsonArray();
        try (var stream = Files.list(directory)) {
            stream.sorted().forEach(path -> {
                JsonObject entry = new JsonObject();
                entry.addProperty("name", path.getFileName().toString());
                entry.addProperty("path", path.toString());
                entry.addProperty("kind", Files.isDirectory(path) ? "directory" : "file");
                entries.add(entry);
            });
        }

        JsonObject response = new JsonObject();
        response.add("entries", entries);
        return response;
    }

    private JsonObject getDirectoryHandle(JsonObject data) throws IOException {
        Path parent = resolvePath(string(data, "path"));
        Path directory = resolveChild(parent, string(data, "name"));
        boolean create = bool(data, "create");

        BasicFileAttributes attributes;
        try {
            attributes = Files.readAttributes(directory, BasicFileAttributes.class);
        } catch (NoSuchFileException error) {
            if (!create) throw error;
            ensureInsideProject(directory);
            Files.createDirectories(directory);
            attributes = Files.readAttributes(directory, BasicFileAttributes.class);
        }

        if (!attributes.isDirectory()) {
            throw new IOException("Not a directory: " + directory);
        }

        JsonObject response = new JsonObject();
        response.addProperty("path", directory.toString());
        return response;
    }

    private JsonObject getFileHandle(JsonObject data) throws IOException {
        Path parent = resolvePath(string(data, "path"));
        Path file = resolveChild(parent, string(data, "name"));
        boolean create = bool(data, "create");

        BasicFileAttributes attributes;
        try {
            attributes = Files.readAttributes(file, BasicFileAttributes.class);
        } catch (NoSuchFileException error) {
            if (!create) throw error;
            ensureInsideProject(file);
            Files.createDirectories(file.getParent());
            Files.createFile(file);
            attributes = Files.readAttributes(file, BasicFileAttributes.class);
        }

        if (!attributes.isRegularFile()) {
            throw new IOException("Not a regular file: " + file);
        }

        JsonObject response = new JsonObject();
        response.addProperty("path", file.toString());
        return response;
    }

    private JsonObject removeEntry(JsonObject data) throws IOException {
        Path parent = resolvePath(string(data, "path"));
        ensureInsideProject(parent);
        Path target = resolveChild(parent, string(data, "name"));
        ensureInsideProject(target);
        boolean recursive = bool(data, "recursive");

        BasicFileAttributes attributes = Files.readAttributes(target, BasicFileAttributes.class);
        if (attributes.isDirectory() && recursive) {
            try (var stream = Files.walk(target)) {
                for (Path path : stream.sorted(Comparator.reverseOrder()).toList()) {
                    Files.deleteIfExists(path);
                }
            }
        } else {
            Files.delete(target);
        }

        JsonObject response = new JsonObject();
        response.addProperty("success", true);
        return response;
    }

    private Path projectRoot() throws IOException { throw new IOException("Select a folder first."); }
    private Path resolvePath(String value) throws IOException {
        if (value == null || value.isBlank()) throw new IOException("No folder selected.");
        Path target=Path.of(value).toAbsolutePath().normalize();
        ensureFolderAccess(target);
        return target;
    }
    private Path resolveInsideProject(String value) throws IOException { return resolvePath(value); }
    private Path resolveChild(Path parent, String name) throws IOException {
        if (name == null || name.isBlank()) throw new IOException("Missing path name.");
        if (name.equals(".") || name.equals("..") || name.contains("/") || name.contains("\\")) throw new IOException("A single entry name is required.");
        Path target=parent.resolve(name).toAbsolutePath().normalize();
        ensureFolderAccess(target);
        return target;
    }
    private void ensureInsideProject(Path target) throws IOException { ensureFolderAccess(target); }

    private static JsonObject wrap(JsonObject data) {
        JsonObject wrapped = new JsonObject();
        wrapped.addProperty("type", "fs-response");
        wrapped.add("data", data);
        return wrapped;
    }

    private static JsonObject error(String message) {
        JsonObject response = new JsonObject();
        response.addProperty("error", message);
        return response;
    }

    private static JsonObject object(JsonObject object, String key) {
        JsonElement element = object == null ? null : object.get(key);
        return element != null && element.isJsonObject() ? element.getAsJsonObject() : new JsonObject();
    }

    private static String string(JsonObject object, String key) {
        JsonElement element = object == null ? null : object.get(key);
        return element == null || element.isJsonNull() ? "" : element.getAsString();
    }

    private static boolean bool(JsonObject object, String key) {
        JsonElement element = object == null ? null : object.get(key);
        return element != null && !element.isJsonNull() && element.getAsBoolean();
    }

    private static long longValue(JsonObject object, String key) {
        JsonElement element = object == null ? null : object.get(key);
        return element == null || element.isJsonNull() ? 0L : element.getAsLong();
    }

    private static JsonObject emptyResponse() {
        JsonObject response = new JsonObject();
        response.addProperty("type", "host-response");
        return response;
    }

    private static boolean isTextFile(Path file, byte[] bytes) {
        String mimeType = mimeType(file);
        if (mimeType.startsWith("text/") || mimeType.contains("json") || mimeType.contains("xml")) {
            return true;
        }

        int limit = Math.min(bytes.length, 4096);
        for (int index = 0; index < limit; index++) {
            if (bytes[index] == 0) {
                return false;
            }
        }
        return true;
    }

    private static String mimeType(Path file) {
        try {
            String detected = Files.probeContentType(file);
            if (detected != null && !detected.isBlank()) {
                return detected;
            }
        } catch (IOException ignored) {
        }

        String name = file.getFileName().toString().toLowerCase(Locale.ROOT);
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
        if (name.endsWith(".gif")) return "image/gif";
        if (name.endsWith(".webp")) return "image/webp";
        if (name.endsWith(".svg")) return "image/svg+xml";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".js")) return "text/javascript";
        return "application/octet-stream";
    }
}
