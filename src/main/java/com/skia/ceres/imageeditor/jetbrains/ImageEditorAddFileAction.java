package com.skia.ceres.imageeditor.jetbrains;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.CommonDataKeys;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.vfs.VfsUtilCore;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import org.jetbrains.annotations.NotNull;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Locale;
import java.util.Set;

public final class ImageEditorAddFileAction extends AnAction {
    private static final Gson GSON = new Gson();
    private static final String TOOL_WINDOW_ID = "Luna Image Editor";
    private static final Set<String> SUPPORTED_IMAGE_EXTENSIONS = Set.of(
        "jpg", "jpeg", "png", "webp", "gif", "bmp", "svg"
    );

    @Override
    public void update(@NotNull AnActionEvent event) {
        boolean imageSelected = isSupportedImage(event.getData(CommonDataKeys.VIRTUAL_FILE));
        event.getPresentation().setEnabled(imageSelected);
        event.getPresentation().setVisible(imageSelected);
    }

    @Override
    public void actionPerformed(@NotNull AnActionEvent event) {
        Project project = event.getProject();
        VirtualFile file = event.getData(CommonDataKeys.VIRTUAL_FILE);
        if (project == null || !isSupportedImage(file)) {
            return;
        }

        ToolWindow toolWindow = ToolWindowManager.getInstance(project).getToolWindow(TOOL_WINDOW_ID);
        if (toolWindow == null) {
            Messages.showWarningDialog(project, "Luna Image Editor is not available.", "Luna Image Editor");
            return;
        }

        sendImageToCanvas(project, file);
        toolWindow.show(null);
    }

    @Override
    public @NotNull ActionUpdateThread getActionUpdateThread() {
        return ActionUpdateThread.BGT;
    }

    private static boolean isSupportedImage(VirtualFile file) {
        if (file == null || file.isDirectory()) {
            return false;
        }

        String extension = file.getExtension();
        return extension != null && SUPPORTED_IMAGE_EXTENSIONS.contains(extension.toLowerCase(Locale.ROOT));
    }

    private static void sendImageToCanvas(Project project, VirtualFile file) {
        try {
            String mimeType = getImageMimeType(file);
            String imageDataUrl = "data:" + mimeType + ";base64,"
                + Base64.getEncoder().encodeToString(VfsUtilCore.loadBytes(file));

            // 2026-09-15: Use the shared canvas contract to preserve paths relative to the filesystem bridge's project root.
            // The existing webview recognizes "vscode" as the source for project files from either IDE host.
            String basePath = project.getBasePath();
            Path projectRoot = basePath == null || basePath.isBlank()
                ? null : Path.of(basePath).toAbsolutePath().normalize();
            Path imagePath = file.isInLocalFileSystem()
                ? Path.of(file.getPath()).toAbsolutePath().normalize() : null;
            boolean isProjectImage = projectRoot != null && imagePath != null && imagePath.startsWith(projectRoot);

            JsonObject message = new JsonObject();
            message.addProperty("type", "ODYSSEY_ADD_TO_CANVAS");
            message.addProperty("imageData", imageDataUrl);
            if (imagePath != null) message.addProperty("originalPath", imagePath.toString());
            message.addProperty("source", isProjectImage ? "vscode" : "jetbrains-file");
            message.addProperty("filename", isProjectImage
                ? projectRoot.relativize(imagePath).toString().replace('\\', '/') : file.getName());

            ImageEditorToolWindowFactory.sendCanvasImage(project, GSON.toJson(message));
        } catch (IOException error) {
            Messages.showErrorDialog(
                project,
                "Failed to insert image: " + error.getMessage(),
                "Luna Image Editor"
            );
        }
    }

    private static String getImageMimeType(VirtualFile file) {
        String extension = file.getExtension();
        if (extension == null) {
            return "application/octet-stream";
        }

        return switch (extension.toLowerCase(Locale.ROOT)) {
            case "jpg", "jpeg" -> "image/jpeg";
            case "png" -> "image/png";
            case "webp" -> "image/webp";
            case "gif" -> "image/gif";
            case "bmp" -> "image/bmp";
            case "svg" -> "image/svg+xml";
            default -> "application/octet-stream";
        };
    }
}
