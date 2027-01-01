package com.skia.ceres.imageeditor.jetbrains;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.command.WriteCommandAction;
import com.intellij.openapi.editor.CaretModel;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.editor.SelectionModel;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.project.Project;

import java.util.concurrent.atomic.AtomicReference;

final class EditorBridge {
    private static final Gson GSON = new Gson();

    private final Project project;

    EditorBridge(Project project) {
        this.project = project;
    }

    String handleReplaceSelection(String requestJson) {
        try {
            JsonObject request = GSON.fromJson(requestJson, JsonObject.class);
            return GSON.toJson(replaceSelection(string(request, "replacementText")));
        } catch (Exception error) {
            return GSON.toJson(replacementStatus(
                error.getMessage() == null ? "Image path insertion failed." : error.getMessage(),
                false
            ));
        }
    }

    private JsonObject replaceSelection(String replacementText) {
        AtomicReference<JsonObject> result = new AtomicReference<>();
        Runnable replacement = () -> {
            Editor editor = FileEditorManager.getInstance(project).getSelectedTextEditor();
            if (editor == null) {
                result.set(replacementStatus("No active editor found", false));
                return;
            }

            Document document = editor.getDocument();
            SelectionModel selectionModel = editor.getSelectionModel();
            CaretModel caretModel = editor.getCaretModel();
            int startOffset = selectionModel.hasSelection() ? selectionModel.getSelectionStart() : caretModel.getOffset();
            int endOffset = selectionModel.hasSelection() ? selectionModel.getSelectionEnd() : caretModel.getOffset();

            WriteCommandAction.runWriteCommandAction(project, () -> {
                document.replaceString(startOffset, endOffset, replacementText);
                caretModel.moveToOffset(startOffset + replacementText.length());
                selectionModel.removeSelection();
            });

            result.set(replacementStatus("Image path inserted", true));
        };

        if (ApplicationManager.getApplication().isDispatchThread()) {
            replacement.run();
        } else {
            ApplicationManager.getApplication().invokeAndWait(replacement);
        }

        return result.get();
    }

    private static JsonObject replacementStatus(String message, boolean success) {
        JsonObject response = new JsonObject();
        response.addProperty("type", "REPLACEMENT_STATUS");
        response.addProperty("message", message);
        response.addProperty("success", success);
        return response;
    }

    private static String string(JsonObject object, String key) {
        JsonElement element = object == null ? null : object.get(key);
        return element == null || element.isJsonNull() ? "" : element.getAsString();
    }
}
