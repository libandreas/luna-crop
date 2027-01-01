package com.skia.ceres.imageeditor.jetbrains;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.intellij.ide.plugins.IdeaPluginDescriptor;
import com.intellij.ide.plugins.PluginManagerCore;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.extensions.PluginId;
import com.intellij.openapi.fileChooser.FileChooserFactory;
import com.intellij.openapi.fileChooser.FileSaverDescriptor;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFileWrapper;

import java.io.IOException;
import java.nio.file.Files;
import java.util.Base64;
import java.util.concurrent.atomic.AtomicReference;

final class ImageEditorWebviewBridge {
    private static final Gson GSON = new Gson();

    private final Project project;
    private final ComputerFileSystemServer fileSystemServer;
    private final EditorBridge editorBridge;
    private final HostStdioBridge hostStdioBridge;
//     private final FetchBridge fetchBridge;

    ImageEditorWebviewBridge(Project project, ComputerFileSystemServer fileSystemServer) {
        this.fileSystemServer = fileSystemServer;
        this.project = project;
        editorBridge = new EditorBridge(project);
        hostStdioBridge = new HostStdioBridge(project);
//         fetchBridge = new FetchBridge(project);
    }

    String handleRequest(String requestJson) {
        try {
            JsonObject request = GSON.fromJson(requestJson, JsonObject.class);
            return switch (string(request, "type")) {
                case "GET_EXTENSION_VERSION" -> extensionVersionResponse(request);
                case "ide-project-access-request" -> projectAccessResponse(request);
                case "application-settings-request" -> applicationSettingsResponse(request);
                case "REPLACE_SELECTION_ON_PAGE" -> editorBridge.handleReplaceSelection(requestJson);
                case "save-as-image" -> saveImage(request);
                case "host-stdio-start" -> hostStdioBridge.handleStart(requestJson);
                case "host-stdio-write" -> hostStdioBridge.handleWrite(requestJson);
                case "host-stdio-stop" -> hostStdioBridge.handleStop(requestJson);
//                 case "fetch-request" -> fetchBridge.handleRequest(requestJson);
//                 case "fetch-abort" -> fetchBridge.handleAbort(requestJson);
                default -> unsupportedMessage(request);
            };
        } catch (Exception error) {
            return GSON.toJson(hostError(error.getMessage() == null ? "Host message failed." : error.getMessage()));
        }
    }

    private String projectAccessResponse(JsonObject request) {
        // VS Code and JetBrains only. Never port automatic IDE project grants to a generic host.
        JsonObject response = new JsonObject();
        response.addProperty("type", "ide-project-access-response");
        response.add("requestId", request.get("requestId"));
        try {
            if (!fileSystemServer.endpoint.equals(string(request, "origin"))) {
                throw new IOException("Invalid IDE webview origin.");
            }
            response.add("directory", fileSystemServer.grantOpenIdeProject());
            response.addProperty("serverReused", fileSystemServer.reused);
        } catch (Exception error) {
            response.addProperty("error", error.getMessage());
        }
        return GSON.toJson(response);
    }

    // Match the VS Code request/response contract used by storage-adapter.js through access-computer-vscode.js.
    private static String applicationSettingsResponse(JsonObject request) {
        JsonObject response = new JsonObject();
        response.addProperty("type", "application-settings-response");
        response.add("requestId", request.get("requestId"));
        try {
            String setting = string(request, "setting");
            if (!setting.matches("(?i)^skia\\..+\\.(txt|cred)$")) {
                throw new IllegalArgumentException("Unsupported application setting.");
            }
            ApplicationSettingsService settings = ApplicationManager.getApplication()
                .getService(ApplicationSettingsService.class);
            switch (string(request, "operation")) {
                case "get" -> { }
                case "set" -> {
                    JsonElement value = request.get("value");
                    if (value == null || !value.isJsonPrimitive() ||
                        !value.getAsJsonPrimitive().isString()) {
                        throw new IllegalArgumentException("Invalid application setting value.");
                    }
                    settings.set(setting, value.getAsString());
                }
                case "delete" -> settings.remove(setting);
                default -> throw new IllegalArgumentException("Unsupported application settings operation.");
            }
            String value = settings.get(setting);
            if (value == null) response.add("value", JsonNull.INSTANCE);
            else response.addProperty("value", value);
        } catch (Exception error) {
            response.addProperty("error", error.getMessage() == null ? "Application settings request failed." : error.getMessage());
        }
        return GSON.toJson(response);
    }

    void dispose() {
        hostStdioBridge.dispose();
    }

    private static String extensionVersionResponse(JsonObject request) {
        IdeaPluginDescriptor plugin = PluginManagerCore.getPlugin(PluginId.getId("luna-image-editor"));

        JsonObject response = new JsonObject();
        response.addProperty("type", "EXTENSION_VERSION_RESPONSE");
        response.addProperty("requestId", string(request, "requestId"));
        response.addProperty("name", plugin.getName());
        response.addProperty("version", plugin.getVersion());
        response.add("storageSettings", GSON.toJsonTree(ApplicationSettingsService.KEYS));
        return GSON.toJson(response);
    }

    private String saveImage(JsonObject request) {
        String requestId = string(request, "requestId");
        try {
            String filename = string(request, "filename");
            if (filename.isBlank()) {
                filename = "image.png";
            }

            String finalFilename = filename;
            AtomicReference<VirtualFileWrapper> selectedFile = new AtomicReference<>();
            Runnable showDialog = () -> {
                FileSaverDescriptor descriptor = new FileSaverDescriptor(
                    "Save Image",
                    "Save the edited image",
                    "png", "jpg", "jpeg", "webp"
                );
                selectedFile.set(
                    FileChooserFactory.getInstance()
                        .createSaveFileDialog(descriptor, project)
                        .save(project.getBaseDir(), finalFilename)
                );
            };

            if (ApplicationManager.getApplication().isDispatchThread()) {
                showDialog.run();
            } else {
                ApplicationManager.getApplication().invokeAndWait(showDialog);
            }

            VirtualFileWrapper fileWrapper = selectedFile.get();
            if (fileWrapper == null) {
                throw new IllegalStateException("Save cancelled");
            }

            Files.write(
                fileWrapper.getFile().toPath(),
                Base64.getDecoder().decode(string(request, "base64Data"))
            );

            JsonObject data = new JsonObject();
            data.addProperty("requestId", requestId);
            data.addProperty("path", fileWrapper.getFile().getAbsolutePath());
            data.addProperty("filename", fileWrapper.getFile().getName());

            JsonObject response = new JsonObject();
            response.addProperty("type", "save-as-image-result");
            response.add("data", data);
            return GSON.toJson(response);
        } catch (Exception error) {
            JsonObject data = new JsonObject();
            data.addProperty("requestId", requestId);
            data.addProperty("error", error.getMessage() == null ? "Could not save image." : error.getMessage());

            JsonObject response = new JsonObject();
            response.addProperty("type", "save-as-image-result");
            response.add("data", data);
            return GSON.toJson(response);
        }
    }

    private static String unsupportedMessage(JsonObject request) {
        JsonObject data = object(request, "data");
        JsonObject response = hostError("Unsupported host message type: " + string(request, "type"));
        response.getAsJsonObject("data").addProperty("id", string(data, "id"));
        return GSON.toJson(response);
    }

    private static JsonObject hostError(String message) {
        JsonObject data = new JsonObject();
        data.addProperty("error", message);

        JsonObject response = new JsonObject();
        response.addProperty("type", "fs-response");
        response.add("data", data);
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
}
