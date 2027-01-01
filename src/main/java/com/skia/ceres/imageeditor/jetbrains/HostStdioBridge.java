package com.skia.ceres.imageeditor.jetbrains;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.intellij.openapi.project.Project;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

final class HostStdioBridge {
    private static final Gson GSON = new Gson();

    private final Project project;
    private final Map<String, ProcessRecord> processes = new ConcurrentHashMap<>();
    private final Set<String> closedProcessIds = ConcurrentHashMap.newKeySet();

    HostStdioBridge(Project project) {
        this.project = project;
    }

    String handleStart(String requestJson) {
        try {
            JsonObject request = GSON.fromJson(requestJson, JsonObject.class);
            JsonObject data = object(request, "data");
            start(data);
        } catch (Exception error) {
            postError("", error.getMessage() == null ? "Failed to start host stdio process." : error.getMessage());
        }

        return GSON.toJson(emptyResponse());
    }

    String handleWrite(String requestJson) {
        try {
            JsonObject request = GSON.fromJson(requestJson, JsonObject.class);
            JsonObject data = object(request, "data");
            write(string(data, "id"), string(data, "text"), bool(data, "end"));
        } catch (Exception ignored) {
        }

        return GSON.toJson(emptyResponse());
    }

    String handleStop(String requestJson) {
        try {
            JsonObject request = GSON.fromJson(requestJson, JsonObject.class);
            JsonObject data = object(request, "data");
            stop(string(data, "id"));
        } catch (Exception ignored) {
        }

        return GSON.toJson(emptyResponse());
    }

    private void start(JsonObject data) throws IOException {
        String id = string(data, "id").trim();
        if (id.isEmpty()) {
            postError(id, "Missing host stdio stream id.");
            return;
        }

        if (processes.containsKey(id)) {
            postError(id, "Host stdio stream already exists: " + id);
            return;
        }

        String commandLine = string(data, "command").trim();
        if (commandLine.isEmpty()) {
            postError(id, "Host stdio command is empty.");
            return;
        }

        ProcessBuilder processBuilder;
        Process process;
        try {
            processBuilder = createProcessBuilder(commandLine, string(data, "suggestedShell"));
            process = processBuilder.start();
        } catch (IOException error) {
            postError(id, error.getMessage() == null ? "Failed to start host stdio process." : error.getMessage());
            return;
        }
        ProcessRecord record = new ProcessRecord(id, process);
        processes.put(id, record);
        closedProcessIds.remove(id);

        JsonObject openData = new JsonObject();
        openData.addProperty("id", id);
        openData.addProperty("command", commandLine);
        openData.addProperty("pid", process.pid());
        openData.addProperty("cwd", projectCwd());
        post("host-stdio-open", openData);

        Thread stdoutThread = startStreamThread(record, "host-stdio-stdout", process.getInputStream());
        Thread stderrThread = startStreamThread(record, "host-stdio-stderr", process.getErrorStream());

        if (bool(data, "closeStdin")) {
            try {
                write(id, string(data, "stdin"), true);
            } catch (IOException error) {
                processes.remove(id, record);
                record.stopped = true;
                destroyProcessTree(process);
                throw error;
            }
        }

        Thread closeThread = new Thread(
            () -> waitForClose(record, stdoutThread, stderrThread),
            "ceres-host-stdio-close-" + id
        );
        closeThread.setDaemon(true);
        closeThread.start();
    }

    private void write(String id, String text, boolean shouldEnd) throws IOException {
        ProcessRecord record = processes.get(id == null ? "" : id.trim());
        if (record == null || !record.process.isAlive()) {
            return;
        }

        OutputStream stdin = record.process.getOutputStream();
        stdin.write(text.getBytes(StandardCharsets.UTF_8));
        if (shouldEnd) {
            stdin.close();
        } else {
            stdin.flush();
        }
    }

    private void stop(String id) {
        List<ProcessRecord> activeRecords = new ArrayList<>(processes.values());
        processes.clear();

        for (ProcessRecord record : activeRecords) {
            closedProcessIds.add(record.id);
            record.stopped = true;
            try {
                record.process.getOutputStream().close();
            } catch (IOException ignored) {
            }

            destroyProcessTree(record.process);
            postClose(record.id, null, "stop-requested");
        }
    }

    void dispose() {
        List<ProcessRecord> activeRecords = new ArrayList<>(processes.values());
        processes.clear();

        for (ProcessRecord record : activeRecords) {
            closedProcessIds.add(record.id);
            record.stopped = true;
            try {
                record.process.getOutputStream().close();
            } catch (IOException ignored) {
            }
            destroyProcessTree(record.process);
        }
    }

    private ProcessBuilder createProcessBuilder(String commandLine, String shellHint) throws IOException {
        String shell = normalizeShellHint(shellHint);
        List<String> command;

        if (isWindows()) {
            if ("powershell".equals(shell) || "pwsh".equals(shell)) {
                String executable = "pwsh".equals(shell) ? "pwsh.exe" : "powershell.exe";
                String wrappedCommand = String.join("; ",
                    "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
                    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
                    "$OutputEncoding = [Console]::OutputEncoding",
                    commandLine
                );
                command = List.of(executable, "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", wrappedCommand);
            } else {
                String comSpec = System.getenv("ComSpec");
                String cmd = comSpec == null || comSpec.isBlank() ? "cmd.exe" : comSpec;
                command = List.of(cmd, "/d", "/s", "/c", "chcp 65001>nul & " + commandLine);
            }
        } else {
            String executable = shell.isEmpty() || "shell".equals(shell) ? "/bin/sh" : shell;
            command = List.of(executable, "-c", commandLine);
        }

        ProcessBuilder builder = new ProcessBuilder(command);
        builder.directory(Path.of(projectCwd()).toFile());
        return builder;
    }

    private Thread startStreamThread(ProcessRecord record, String messageType, java.io.InputStream inputStream) {
        Thread thread = new Thread(() -> {
            byte[] buffer = new byte[8192];
            try (inputStream) {
                int read;
                while ((read = inputStream.read(buffer)) != -1) {
                    if (record.stopped || closedProcessIds.contains(record.id)) {
                        return;
                    }

                    JsonObject data = new JsonObject();
                    data.addProperty("id", record.id);
                    data.addProperty("chunk", new String(buffer, 0, read, StandardCharsets.UTF_8));
                    post(messageType, data);
                }
            } catch (IOException ignored) {
            }
        }, "ceres-" + messageType + "-" + record.id);
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    private void waitForClose(ProcessRecord record, Thread stdoutThread, Thread stderrThread) {
        int exitCode;
        try {
            exitCode = record.process.waitFor();
            stdoutThread.join();
            stderrThread.join();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            return;
        }

        processes.remove(record.id, record);
        if (closedProcessIds.add(record.id)) {
            postClose(record.id, exitCode, "");
        }
    }

    private void postClose(String id, Integer code, String signal) {
        JsonObject status = new JsonObject();
        status.addProperty("id", id);
        status.addProperty("state", "stop-requested".equals(signal) ? "stopped" : "closed");
        if (code == null) {
            status.add("code", null);
        } else {
            status.addProperty("code", code);
        }
        status.addProperty("signal", signal == null ? "" : signal);
        post("host-stdio-status", status);

        JsonObject close = new JsonObject();
        close.addProperty("id", id);
        if (code == null) {
            close.add("code", null);
        } else {
            close.addProperty("code", code);
        }
        close.addProperty("signal", signal == null ? "" : signal);
        post("host-stdio-stop-ack", close);
        post("host-stdio-close", close);
    }

    private void postError(String id, String message) {
        JsonObject data = new JsonObject();
        data.addProperty("id", id == null ? "" : id);
        data.addProperty("error", message);
        post("host-stdio-error", data);
    }

    private void post(String type, JsonObject data) {
        JsonObject message = new JsonObject();
        message.addProperty("type", type);
        message.add("data", data);
        ImageEditorToolWindowFactory.postMessage(project, GSON.toJson(message));
    }

    private String projectCwd() throws IOException {
        String basePath = project.getBasePath();
        if (basePath == null || basePath.isBlank()) {
            throw new IOException("No workspace folder open.");
        }
        return Path.of(basePath).toAbsolutePath().normalize().toString();
    }

    private static void destroyProcessTree(Process process) {
        ProcessHandle handle = process.toHandle();
        handle.descendants().forEach(child -> {
            try {
                child.destroyForcibly();
            } catch (Exception ignored) {
            }
        });
        try {
            handle.destroyForcibly();
        } catch (Exception ignored) {
        }
    }

    private static String normalizeShellHint(String value) {
        return String.valueOf(value == null ? "" : value)
            .trim()
            .toLowerCase(Locale.ROOT)
            .replaceFirst("^language-", "")
            .replaceFirst("\\.exe$", "");
    }

    private static boolean isWindows() {
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
    }

    private static JsonObject emptyResponse() {
        JsonObject response = new JsonObject();
        response.addProperty("type", "host-response");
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

    private static final class ProcessRecord {
        private final String id;
        private final Process process;
        private volatile boolean stopped;

        private ProcessRecord(String id, Process process) {
            this.id = id;
            this.process = process;
        }
    }
}
