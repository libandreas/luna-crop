package com.skia.ceres.imageeditor.jetbrains;

import com.intellij.ide.ui.LafManagerListener;
import com.intellij.ide.BrowserUtil;
import com.intellij.ide.plugins.PluginManagerCore;
import com.intellij.openapi.extensions.PluginId;
import com.google.gson.Gson;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.application.PathManager;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowFactory;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.content.Content;
import com.intellij.ui.content.ContentFactory;
import com.intellij.ui.jcef.JBCefApp;
import com.intellij.ui.jcef.JBCefBrowser;
import com.intellij.ui.jcef.JBCefJSQuery;
import org.cef.browser.CefBrowser;
import org.cef.browser.CefFrame;
import org.cef.handler.CefLifeSpanHandlerAdapter;
import org.cef.handler.CefLoadHandlerAdapter;
import org.jetbrains.annotations.NotNull;

import javax.swing.BorderFactory;
import javax.swing.JPanel;
import javax.swing.UIManager;
import java.awt.BorderLayout;
import java.awt.Color;
import java.io.IOException;
import java.io.InputStream;
import java.net.JarURLConnection;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;

public final class ImageEditorToolWindowFactory implements ToolWindowFactory {
    private static final Map<Project, JBCefBrowser> BROWSERS = Collections.synchronizedMap(new WeakHashMap<>());
    private static final Map<Project, Boolean> BROWSER_READY = Collections.synchronizedMap(new WeakHashMap<>());
    private static final Map<Project, List<String>> PENDING_MESSAGES = Collections.synchronizedMap(new WeakHashMap<>());

    @Override
    public void createToolWindowContent(@NotNull Project project, @NotNull ToolWindow toolWindow) {
        Content content;

        if (!JBCefApp.isSupported()) {
            content = createMessageContent("JCEF is not available in this JetBrains runtime.");
            toolWindow.getContentManager().addContent(content);
            return;
        }

        String url;
        try {
            url = resolveWebviewIndexUrl();
        } catch (IOException | URISyntaxException error) {
            content = createMessageContent("Cannot prepare Luna Image Editor webview assets: " + error.getMessage());
            toolWindow.getContentManager().addContent(content);
            return;
        }

        if (url == null) {
			content = createMessageContent("Cannot find www/index.html from the project root.");
            toolWindow.getContentManager().addContent(content);
            return;
        }

        ComputerFileSystemServer fileSystemServer;
        try {
            Path index = Path.of(new java.net.URI(url));
            fileSystemServer = new ComputerFileSystemServer(project, index.getParent().getParent());
            url = fileSystemServer.endpoint + "/app/www/index.jetbrains.html?ceresWindow=" + fileSystemServer.session;
        } catch (IOException | URISyntaxException error) {
            content = createMessageContent("Cannot start Luna Image Editor filesystem server: " + error.getMessage());
            toolWindow.getContentManager().addContent(content);
            return;
        }

        JBCefBrowser browser = new JBCefBrowser();
        JBCefJSQuery hostQuery = JBCefJSQuery.create(browser);
        ImageEditorWebviewBridge webviewBridge = new ImageEditorWebviewBridge(project, fileSystemServer);
        hostQuery.addHandler(request -> new JBCefJSQuery.Response(webviewBridge.handleRequest(request)));

        BROWSERS.put(project, browser);
        BROWSER_READY.put(project, false);
        project.getMessageBus()
            .connect(project)
            .subscribe(LafManagerListener.TOPIC, source -> installJetBrainsThemeBridge(browser));

        browser.getJBCefClient().addLifeSpanHandler(new CefLifeSpanHandlerAdapter() {
            @Override
            public boolean onBeforePopup(
                CefBrowser cefBrowser,
                CefFrame frame,
                String targetUrl,
                String targetFrameName
            ) {
                if (targetUrl.startsWith("https://") || targetUrl.startsWith("http://")) {
                    BrowserUtil.browse(targetUrl);
                    return true;
                }
                return false;
            }
        }, browser.getCefBrowser());

        browser.getJBCefClient().addLoadHandler(new CefLoadHandlerAdapter() {
            @Override
            public void onLoadEnd(CefBrowser cefBrowser, CefFrame frame, int httpStatusCode) {
                if (frame.isMain()) {
                    installJetBrainsThemeBridge(browser);
                    installJetBrainsHostBridge(browser, hostQuery);
                    synchronized (PENDING_MESSAGES) {
                        BROWSER_READY.put(project, true);
                        flushPendingMessages(project);
                        executePostMessage(browser, "{\"type\":\"canvas-startup-complete\"}");
                    }
                }
            }
        }, browser.getCefBrowser());
        browser.loadURL(url);

        content = ContentFactory.getInstance().createContent(browser.getComponent(), "", false);
        content.setDisposer(() -> {
            synchronized (PENDING_MESSAGES) {
                if (BROWSERS.remove(project, browser)) {
                    BROWSER_READY.remove(project);
                    PENDING_MESSAGES.remove(project);
                }
            }
            fileSystemServer.dispose();
            webviewBridge.dispose();
        });
        toolWindow.getContentManager().addContent(content);
    }

    static void sendCanvasImage(Project project, String messageObject) {
        synchronized (PENDING_MESSAGES) {
            if (!postMessage(project, messageObject)) {
                // The action can run before the tool window creates its browser.
                PENDING_MESSAGES.computeIfAbsent(project, ignored -> new ArrayList<>()).add(messageObject);
            }
        }
    }

    public static boolean postMessage(Project project, String messageObject) {
        JBCefBrowser browser = BROWSERS.get(project);
        if (browser == null) {
            return false;
        }

        if (!Boolean.TRUE.equals(BROWSER_READY.get(project))) {
            PENDING_MESSAGES.computeIfAbsent(project, ignored -> new ArrayList<>()).add(messageObject);
            return true;
        }

        executePostMessage(browser, messageObject);
        return true;
    }

    private static void flushPendingMessages(Project project) {
        JBCefBrowser browser = BROWSERS.get(project);
        List<String> messages = PENDING_MESSAGES.remove(project);
        if (browser == null || messages == null) {
            return;
        }

        for (String message : messages) {
            executePostMessage(browser, message);
        }
    }

    private static void executePostMessage(JBCefBrowser browser, String messageObject) {
        browser.getCefBrowser().executeJavaScript(
            "window.postMessage(" + messageObject + ", '*');",
            browser.getCefBrowser().getURL(),
            0
        );
    }

    private static void installJetBrainsThemeBridge(JBCefBrowser browser) {
        Color editorBackground = colorOrFallback(
            UIManager.getColor("EditorPane.background"),
            UIManager.getColor("Panel.background")
        );
        Color editorForeground = colorOrFallback(
            UIManager.getColor("EditorPane.foreground"),
            UIManager.getColor("Label.foreground")
        );
        Color inputBackground = colorOrFallback(
            UIManager.getColor("TextField.background"),
            editorBackground
        );
        Color inputForeground = colorOrFallback(
            UIManager.getColor("TextField.foreground"),
            editorForeground
        );
        Color borderColor = colorOrFallback(
            UIManager.getColor("Component.borderColor"),
            UIManager.getColor("Separator.foreground")
        );
        Color selectionBackground = colorOrFallback(
            UIManager.getColor("TextField.selectionBackground"),
            UIManager.getColor("List.selectionBackground")
        );
        Color selectionForeground = colorOrFallback(
            UIManager.getColor("TextField.selectionForeground"),
            UIManager.getColor("List.selectionForeground")
        );

        String themeKind = isDark(editorBackground) ? "vscode-dark" : "vscode-light";
        String script = """
            (function() {
                const root = document.documentElement;
                const body = document.body;
                root.style.setProperty('--vscode-foreground', '%s');
                root.style.setProperty('--vscode-sideBar-background', '%s');
                root.style.setProperty('--vscode-editor-background', '%s');
                root.style.setProperty('--vscode-editor-foreground', '%s');
                root.style.setProperty('--vscode-panel-background', '%s');
                root.style.setProperty('--vscode-panel-foreground', '%s');
                root.style.setProperty('--vscode-input-background', '%s');
                root.style.setProperty('--vscode-input-foreground', '%s');
                root.style.setProperty('--vscode-input-border', '%s');
                root.style.setProperty('--vscode-focusBorder', '%s');
                root.style.setProperty('--vscode-list-activeSelectionBackground', '%s');
                root.style.setProperty('--vscode-list-activeSelectionForeground', '%s');
                root.dataset.vscodeThemeKind = '%s';
                if (body) {
                    body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast');
                    body.classList.add('%s');
                }
            })();
            """.formatted(
            toCssColor(colorOrFallback(UIManager.getColor("Label.foreground"), editorForeground)),
            toCssColor(colorOrFallback(UIManager.getColor("ToolWindow.background"), editorBackground)),
            toCssColor(editorBackground),
            toCssColor(editorForeground),
            toCssColor(editorBackground),
            toCssColor(editorForeground),
            toCssColor(inputBackground),
            toCssColor(inputForeground),
            toCssColor(borderColor),
            toCssColor(selectionBackground),
            toCssColor(selectionBackground),
            toCssColor(selectionForeground),
            themeKind,
            themeKind
        );

        browser.getCefBrowser().executeJavaScript(
            script,
            browser.getCefBrowser().getURL(),
            0
        );
    }

    private static Color colorOrFallback(Color color, Color fallback) {
        if (color != null) {
            return color;
        }
        if (fallback != null) {
            return fallback;
        }
        return Color.WHITE;
    }

    private static boolean isDark(Color color) {
        double luminance = (0.2126 * color.getRed() + 0.7152 * color.getGreen() + 0.0722 * color.getBlue()) / 255;
        return luminance < 0.5;
    }

    private static String toCssColor(Color color) {
        return String.format("#%02x%02x%02x", color.getRed(), color.getGreen(), color.getBlue());
    }

    private static void installJetBrainsHostBridge(JBCefBrowser browser, JBCefJSQuery query) {
        String bridgeScript = """
            window.jbhost = {
                postMessage: function(message) {
                    %s
                }
            };
            """.formatted(query.inject(
            "JSON.stringify(message)",
            "function(response) { window.postMessage(JSON.parse(response), '*'); }",
            "function(error_code, error_message) { window.postMessage({type:'fs-response',data:{id:message && message.data ? message.data.id : '',error:error_message || 'JetBrains host request failed.'}}, '*'); }"
        ));

        browser.getCefBrowser().executeJavaScript(
            bridgeScript,
            browser.getCefBrowser().getURL(),
            0
        );
    }

    private static String resolveWebviewIndexUrl() throws IOException, URISyntaxException {
        String configuredRoot = System.getProperty("ceres.imageeditor.webview.assets.root");
        if (configuredRoot != null && !configuredRoot.isBlank()) {
            Path configuredAssetRoot = Path.of(configuredRoot).toAbsolutePath().normalize();
			Path configuredIndex = configuredAssetRoot.resolve("www").resolve("index.html");
            if (Files.isRegularFile(configuredIndex)) {
                return prepareJetBrainsWebviewIndex(configuredAssetRoot).toUri().toString();
            }
        }

		URL resource = ImageEditorToolWindowFactory.class.getResource("/webview/www/index.html");
        if (resource == null) {
            return null;
        }

        if ("file".equals(resource.getProtocol())) {
            Path resourceIndex = Path.of(resource.toURI()).toAbsolutePath().normalize();
            return prepareJetBrainsWebviewIndex(resourceIndex.getParent().getParent()).toUri().toString();
        }

        Path extractedRoot = extractBundledWebview(resource);
		Path extractedIndex = extractedRoot.resolve("www").resolve("index.html");
        return Files.isRegularFile(extractedIndex) ? prepareJetBrainsWebviewIndex(extractedRoot).toUri().toString() : null;
    }

    private static Path prepareJetBrainsWebviewIndex(Path assetRoot) throws IOException {
        Path webviewRoot = assetRoot.toAbsolutePath().normalize();
		Path indexPath = webviewRoot.resolve("www").resolve("index.html");
        Path patchedIndexPath = webviewRoot.resolve("www").resolve("index.jetbrains.html");

        String html = Files.readString(indexPath, StandardCharsets.UTF_8);
        // The host installs its bridges before application scripts.
        String pluginVersion = PluginManagerCore.getPlugin(PluginId.getId("luna-image-editor")).getVersion();
        html = html.replace("<head>", "<head>\n"
            + "<script>window.APP_EXTENSION_VERSION=" + new Gson().toJson(pluginVersion) + ";</script>\n"
            + "<script src=\"../common/access-computer-vscode.js\"></script>\n"
            + "<script defer src=\"../common/access-computer-fs.js\" data-folder-access=\"single\"></script>");
        Files.writeString(patchedIndexPath, html, StandardCharsets.UTF_8);
        return patchedIndexPath;
    }

    private static Path extractBundledWebview(URL webviewResource) throws IOException, URISyntaxException {
        Path targetRoot = Path.of(PathManager.getSystemPath(), "ceres-image-editor", "webview-assets");
        Files.createDirectories(targetRoot);

        if (!"jar".equals(webviewResource.getProtocol())) {
            throw new IOException("Unsupported bundled resource protocol: " + webviewResource.getProtocol());
        }

        JarURLConnection connection = (JarURLConnection) webviewResource.openConnection();
        Path jarPath = Path.of(connection.getJarFileURL().toURI()).toAbsolutePath().normalize();

        try (JarFile jarFile = new JarFile(jarPath.toFile())) {
            var entries = jarFile.entries();
            while (entries.hasMoreElements()) {
                JarEntry entry = entries.nextElement();
                String name = entry.getName();
                if (entry.isDirectory() || !name.startsWith("webview/")) {
                    continue;
                }

                Path target = targetRoot.resolve(name.substring("webview/".length())).normalize();
                if (!target.startsWith(targetRoot)) {
                    continue;
                }

                Files.createDirectories(target.getParent());
                try (InputStream input = jarFile.getInputStream(entry)) {
                    Files.copy(input, target, StandardCopyOption.REPLACE_EXISTING);
                }
            }
        }

        return targetRoot;
    }

    private static Content createMessageContent(String message) {
        JPanel panel = new JPanel(new BorderLayout());
        panel.setBorder(BorderFactory.createEmptyBorder(12, 12, 12, 12));
        panel.add(new JBLabel(message), BorderLayout.NORTH);
        return ContentFactory.getInstance().createContent(panel, "", false);
    }
}
