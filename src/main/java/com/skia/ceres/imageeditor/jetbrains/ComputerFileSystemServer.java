package com.skia.ceres.imageeditor.jetbrains;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.intellij.openapi.project.Project;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.atomic.AtomicBoolean;

final class ComputerFileSystemServer {
    private static final Gson GSON = new Gson();
    private static final Map<String, ComputerFileSystemServer> HOSTS = new ConcurrentHashMap<>();
    private static HttpServer sharedServer;
    private static ExecutorService sharedExecutor;
    private static String serverToken;
    private static final Map<String, ComputerFileSystemServer> EXTERNAL_HOSTS = new ConcurrentHashMap<>();
    final String session = java.util.UUID.randomUUID().toString();
    final boolean reused;
    private boolean disposed;
    private final HttpServer server;
    private final Map<String, FileSystemBridge> clients = new ConcurrentHashMap<>();
    private final Set<String> origins;
    private final Path assets;
    private final Project project;
    private final AtomicBoolean pickerActive = new AtomicBoolean();
    final String endpoint;

    ComputerFileSystemServer(Project project, Path assets) throws IOException {
        this.project = project;
        this.assets = assets.toRealPath();
        origins = new HashSet<>(List.of(GSON.fromJson(Files.readString(assets.resolve("common/access-computer-origins.json")), String[].class)));
        synchronized (ComputerFileSystemServer.class) {
            reused = sharedServer != null;
            if (sharedServer == null) {
                sharedServer = HttpServer.create(new InetSocketAddress("127.0.0.1", 3211), 0);
                try {
                    Path folder = Path.of(System.getProperty("user.home"), ".ceres-hosts", "luna-image");
                    Files.createDirectories(folder);
                    Path tokenFile = folder.resolve("token");
                    byte[] secret = new byte[32];
                    new java.security.SecureRandom().nextBytes(secret);
                    serverToken = java.util.HexFormat.of().formatHex(secret);
                    if (Files.getFileStore(folder).supportsFileAttributeView("posix")) {
                        Files.setPosixFilePermissions(folder, java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
                        if (!Files.exists(tokenFile)) Files.createFile(tokenFile,
                            java.nio.file.attribute.PosixFilePermissions.asFileAttribute(java.nio.file.attribute.PosixFilePermissions.fromString("rw-------")));
                        Files.setPosixFilePermissions(tokenFile, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
                    }
                    Files.writeString(tokenFile, serverToken);
                } catch (IOException error) {
                    sharedServer.stop(0);
                    sharedServer = null;
                    throw error;
                }
                sharedExecutor = Executors.newCachedThreadPool();
                sharedServer.createContext("/", ComputerFileSystemServer::route);
                sharedServer.setExecutor(sharedExecutor);
                sharedServer.start();
            }
            server = sharedServer;
            endpoint = "http://127.0.0.1:" + server.getAddress().getPort();
            origins.add(endpoint);
            HOSTS.put(session, this);
        }
    }

    private static void route(HttpExchange exchange) throws IOException {
        if (exchange.getRequestURI().getPath().equals("/ceres-control")) {
            handleControl(exchange);
            return;
        }
        String session = exchange.getRequestHeaders().getFirst("X-Ceres-Window");
        if (session == null) {
            String referer = exchange.getRequestHeaders().getFirst("Referer");
            String query = exchange.getRequestURI().getRawQuery();
            if (query == null && referer != null) {
                try { query = java.net.URI.create(referer).getRawQuery(); } catch (IllegalArgumentException ignored) { }
            }
            if (query != null) for (String part : query.split("&")) {
                if (part.startsWith("ceresWindow=")) session = part.substring("ceresWindow=".length());
            }
        }
        ComputerFileSystemServer host = session == null ? null : HOSTS.get(session);
        // Static subresources may omit the page query from their referrer.
        if (host == null && session == null && exchange.getRequestMethod().equals("GET") && exchange.getRequestURI().getPath().startsWith("/app/")) {
            host = HOSTS.values().stream().findFirst().orElse(null);
        }
        // Preserve existing browser/extension clients, whose origins have their own grants.
        String origin = exchange.getRequestHeaders().getFirst("Origin");
        if (host == null && session == null && origin != null && !origin.equals("http://127.0.0.1:3211")) {
            host = EXTERNAL_HOSTS.computeIfAbsent(origin, key -> HOSTS.values().stream().findFirst().orElse(null));
        }
        if (host == null) { exchange.sendResponseHeaders(403, -1); exchange.close(); return; }
        host.handle(exchange);
    }

    private static void handleControl(HttpExchange exchange) throws IOException {
        try {
            String provided = exchange.getRequestHeaders().getFirst("X-Ceres-Server-Token");
            if (!exchange.getRequestMethod().equals("POST")
                || exchange.getRequestHeaders().getFirst("Origin") != null
                || !"127.0.0.1:3211".equals(exchange.getRequestHeaders().getFirst("Host"))
                || provided == null || serverToken == null
                || !java.security.MessageDigest.isEqual(provided.getBytes(StandardCharsets.UTF_8), serverToken.getBytes(StandardCharsets.UTF_8))) {
                exchange.sendResponseHeaders(403, -1);
                return;
            }
            byte[] bytes = exchange.getRequestBody().readNBytes(65537);
            if (bytes.length > 65536) throw new IOException("Request too large");
            JsonObject data = GSON.fromJson(new String(bytes, StandardCharsets.UTF_8), JsonObject.class);
            String operation = data.get("operation").getAsString();
            if (operation.equals("grantProject")) {
                String origin = data.get("origin").getAsString();
                if (!origin.matches("vscode-webview://[a-z0-9-]+")) throw new IOException("Invalid origin");
                ComputerFileSystemServer host = EXTERNAL_HOSTS.computeIfAbsent(origin,
                    key -> HOSTS.values().stream().findFirst().orElse(null));
                if (host == null) throw new IOException("The server is closing");
                FileSystemBridge bridge = host.clients.computeIfAbsent(origin, key -> new FileSystemBridge(host.project, key));
                bridge.grantIdeProject(Path.of(data.get("path").getAsString()));
            } else if (!operation.equals("identify")) {
                throw new IOException("Unknown operation");
            }
            JsonObject result = new JsonObject();
            result.addProperty("application", "luna-image");
            result.addProperty("protocol", 1);
            send(exchange, 200, "application/json", GSON.toJson(result).getBytes(StandardCharsets.UTF_8));
        } catch (Exception error) {
            send(exchange, 400, "text/plain; charset=utf-8",
                String.valueOf(error.getMessage()).getBytes(StandardCharsets.UTF_8));
        } finally {
            exchange.close();
        }
    }

    void dispose() {
        synchronized (ComputerFileSystemServer.class) {
            if (disposed) return;
            disposed = true;
            HOSTS.remove(session);
            EXTERNAL_HOSTS.entrySet().removeIf(entry -> entry.getValue() == this);
            if (HOSTS.isEmpty() && sharedServer != null) {
                sharedServer.stop(0);
                sharedExecutor.shutdownNow();
                sharedServer = null;
                sharedExecutor = null;
            }
        }
        clients.clear();
    }

    // The local JetBrains bridge grants its project here.
    // Other IDE windows use the authenticated control endpoint.
    JsonObject grantOpenIdeProject() throws IOException {
        java.util.concurrent.atomic.AtomicReference<Path> selected = new java.util.concurrent.atomic.AtomicReference<>();
        Runnable select = () -> com.intellij.openapi.application.ApplicationManager.getApplication().runReadAction(() -> {
            var files = com.intellij.openapi.fileEditor.FileEditorManager.getInstance(project).getSelectedFiles();
            var roots = com.intellij.openapi.roots.ProjectRootManager.getInstance(project);
            var root = files.length > 0 ? roots.getFileIndex().getContentRootForFile(files[0]) : null;
            if (root == null) {
                var contentRoots = roots.getContentRoots();
                if (contentRoots.length > 0) root = contentRoots[0];
            }
            if (root != null) selected.set(Path.of(root.getPath()));
            else if (project.getBasePath() != null) selected.set(Path.of(project.getBasePath()));
        });
        var application = com.intellij.openapi.application.ApplicationManager.getApplication();
        if (application.isDispatchThread()) select.run();
        else application.invokeAndWait(select);
        if (selected.get() == null) return null;
        FileSystemBridge bridge = clients.computeIfAbsent(endpoint, origin -> new FileSystemBridge(project, origin));
        return bridge.grantIdeProject(selected.get());
    }

    private void handle(HttpExchange exchange) throws IOException {
        boolean picker = false;
        try {
            String host = exchange.getRequestHeaders().getFirst("Host");
            if (!("127.0.0.1:" + server.getAddress().getPort()).equals(host)) { exchange.sendResponseHeaders(403, -1); return; }
            String path = exchange.getRequestURI().getPath();
            String method = exchange.getRequestMethod();
            exchange.getResponseHeaders().set("Cache-Control", "no-store");
            if (method.equals("GET") && path.startsWith("/app/")) {
                String relative = path.substring(5);
                if (!relative.matches("(?:www|common|wasm|transformers-wasm|models-v3|fontawesome|images|icons|styles|fonts)/.*|favicon[^/]*")) {
                    exchange.sendResponseHeaders(404, -1); return;
                }
                if (relative.equals("common/access-computer-origins.json") || relative.endsWith(".php")) { exchange.sendResponseHeaders(404, -1); return; }
                Path file = assets.resolve(relative).normalize().toRealPath();
                if (!file.startsWith(assets) || !Files.isRegularFile(file)) { exchange.sendResponseHeaders(404, -1); return; }
                byte[] content = Files.readAllBytes(file);
                send(exchange, 200, mimeType(file), content); return;
            }
            String origin = exchange.getRequestHeaders().getFirst("Origin");
            boolean extensionOrigin = origin != null && origin.matches("(?:chrome-extension://[a-p]{32}|vscode-webview://[a-z0-9-]+)");
            if (origin == null || (!extensionOrigin && !origins.contains(origin))) { exchange.sendResponseHeaders(403, -1); return; }
            exchange.getResponseHeaders().set("Access-Control-Allow-Origin", origin);
            exchange.getResponseHeaders().set("Vary", "Origin");
            exchange.getResponseHeaders().set("Access-Control-Expose-Headers", "X-File-Last-Modified");
            if (method.equals("OPTIONS")) {
                exchange.getResponseHeaders().set("Access-Control-Allow-Methods", "POST, PUT");
                exchange.getResponseHeaders().set("Access-Control-Allow-Headers", "Content-Type");
                exchange.sendResponseHeaders(204, -1); return;
            }
            FileSystemBridge bridge = clients.computeIfAbsent(origin, clientOrigin -> new FileSystemBridge(project, clientOrigin));
            if (method.equals("PUT") && path.equals("/fs/file")) {
                String query = exchange.getRequestURI().getRawQuery();
                if (query == null || !query.startsWith("path=")) throw new IOException("File path is required");
                Path file = bridge.permittedPath(URLDecoder.decode(query.substring(5), StandardCharsets.UTF_8));
                byte[] bytes = exchange.getRequestBody().readAllBytes();
                bridge.permittedPath(file.toString());
                Files.write(file, bytes);
                send(exchange, 200, "application/json", "{}".getBytes(StandardCharsets.UTF_8)); return;
            }
            if (!method.equals("POST") || !path.equals("/fs")) { exchange.sendResponseHeaders(404, -1); return; }
            byte[] command = exchange.getRequestBody().readNBytes(65537);
            if (command.length > 65536) throw new IOException("Filesystem command is too large");
            JsonObject data = GSON.fromJson(new String(command, StandardCharsets.UTF_8), JsonObject.class);
            String operation = data.get("operation").getAsString();
            if (operation.equals("getFile")) {
                Path file = bridge.permittedPath(data.get("path").getAsString());
                exchange.getResponseHeaders().set("X-File-Last-Modified", Long.toString(Files.getLastModifiedTime(file).toMillis()));
                send(exchange, 200, mimeType(file), Files.readAllBytes(file)); return;
            }
            if (operation.contains("Picker") || operation.equals("requestPermission")) {
                if (!pickerActive.compareAndSet(false, true)) throw new IOException("A picker is already open");
                picker = true;
            }
            JsonObject result = bridge.execute(data);
            send(exchange, result.has("error") ? 400 : 200, "application/json", GSON.toJson(result).getBytes(StandardCharsets.UTF_8));
        } catch (Exception error) {
            JsonObject result = new JsonObject();
            String name = error instanceof java.nio.file.NoSuchFileException ? "NotFoundError" :
                error.getMessage() != null && error.getMessage().startsWith("Folder access has not been granted") ? "NotAllowedError" : "OperationError";
            result.addProperty("errorName", name); result.addProperty("error", error.getMessage());
            send(exchange, name.equals("NotAllowedError") ? 403 : name.equals("NotFoundError") ? 404 : 400, "application/json", GSON.toJson(result).getBytes(StandardCharsets.UTF_8));
        } finally {
            if (picker) pickerActive.set(false);
            exchange.close();
        }
    }

    private static void send(HttpExchange exchange, int status, String type, byte[] bytes) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", type);
        exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
        if (bytes.length > 0) exchange.getResponseBody().write(bytes);
    }

    private static String mimeType(Path file) throws IOException {
        String name = file.getFileName().toString();
        if (name.endsWith(".js") || name.endsWith(".mjs")) return "text/javascript";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".html")) return "text/html; charset=utf-8";
        if (name.endsWith(".wasm")) return "application/wasm";
        String type = Files.probeContentType(file);
        return type == null ? "application/octet-stream" : type;
    }
}
