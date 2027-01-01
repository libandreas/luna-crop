// Legacy GET-only proxy. Native fetch handles HTTP directly, so this bridge is no longer needed.
// package com.skia.ceres.imageeditor.jetbrains;
// 
// import com.google.gson.Gson;
// import com.google.gson.JsonElement;
// import com.google.gson.JsonObject;
// import com.intellij.openapi.project.Project;
// 
// import java.net.URI;
// import java.net.http.HttpClient;
// import java.net.http.HttpRequest;
// import java.net.http.HttpResponse;
// import java.nio.charset.StandardCharsets;
// import java.util.Base64;
// import java.util.Locale;
// import java.util.Map;
// import java.util.concurrent.CompletableFuture;
// import java.util.concurrent.ConcurrentHashMap;
// 
// final class FetchBridge {
//     private static final Gson GSON = new Gson();
// 
//     private final Project project;
//     private final HttpClient httpClient;
//     private final Map<String, CompletableFuture<HttpResponse<byte[]>>> activeRequests = new ConcurrentHashMap<>();
// 
//     FetchBridge(Project project) {
//         this.project = project;
//         httpClient = HttpClient.newBuilder()
//             .followRedirects(HttpClient.Redirect.NORMAL)
//             .build();
//     }
// 
//     String handleRequest(String requestJson) {
//         String requestId = "";
//         try {
//             JsonObject request = GSON.fromJson(requestJson, JsonObject.class);
//             JsonObject data = object(request, "data");
//             requestId = string(data, "id");
//             URI uri = URI.create(string(data, "url"));
//             String userAgent = string(data, "userAgent");
// 
//             if (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme())) {
//                 throw new IllegalArgumentException("Only HTTP and HTTPS URLs are supported.");
//             }
//             if (!"GET".equalsIgnoreCase(string(data, "method"))) {
//                 throw new IllegalArgumentException("The JetBrains fetch bridge only supports GET requests.");
//             }
// 
//             HttpRequest.Builder requestBuilder = HttpRequest.newBuilder(uri).GET();
//             for (Map.Entry<String, JsonElement> header : object(data, "headers").entrySet()) {
//                 if (!"user-agent".equalsIgnoreCase(header.getKey())) {
//                     requestBuilder.header(header.getKey(), header.getValue().getAsString());
//                 }
//             }
//             requestBuilder.header("User-Agent", (userAgent + " (JetBrains; JCEF; Image Editor)").trim());
//             HttpRequest httpRequest = requestBuilder.build();
//             String finalRequestId = requestId;
//             CompletableFuture<HttpResponse<byte[]>> pendingRequest = httpClient.sendAsync(httpRequest, HttpResponse.BodyHandlers.ofByteArray());
//             activeRequests.put(requestId, pendingRequest);
//             pendingRequest.whenComplete((response, error) -> {
//                 activeRequests.remove(finalRequestId, pendingRequest);
//                 if (error != null) {
//                     postError(finalRequestId, pendingRequest.isCancelled() ? "aborted" : error.getMessage());
//                     return;
//                 }
//                 postResponse(finalRequestId, response);
//             });
//         } catch (Exception error) {
//             postError(requestId, error.getMessage());
//         }
//         return GSON.toJson(emptyResponse());
//     }
// 
//     String handleAbort(String requestJson) {
//         JsonObject request = GSON.fromJson(requestJson, JsonObject.class);
//         CompletableFuture<HttpResponse<byte[]>> pendingRequest = activeRequests.remove(string(object(request, "data"), "id"));
//         if (pendingRequest != null) {
//             pendingRequest.cancel(true);
//         }
//         return GSON.toJson(emptyResponse());
//     }
// 
//     private void postResponse(String requestId, HttpResponse<byte[]> response) {
//         JsonObject responseHeaders = new JsonObject();
//         response.headers().map().forEach((name, values) ->
//             responseHeaders.addProperty(name, String.join(", ", values))
//         );
// 
//         JsonObject responseData = new JsonObject();
//         responseData.addProperty("id", requestId);
//         responseData.addProperty("status", response.statusCode());
//         responseData.addProperty("statusText", "");
//         responseData.add("headers", responseHeaders);
// 
//         String contentType = response.headers().firstValue("content-type").orElse("");
//         boolean isBinary = isBinaryContent(contentType);
//         responseData.addProperty("body", isBinary
//             ? Base64.getEncoder().encodeToString(response.body())
//             : new String(response.body(), StandardCharsets.UTF_8));
//         responseData.addProperty("isBase64", isBinary);
// 
//         JsonObject responseMessage = new JsonObject();
//         responseMessage.addProperty("type", "fetch-response");
//         responseMessage.add("data", responseData);
//         post(responseMessage);
//     }
// 
//     private void postError(String requestId, String error) {
//         JsonObject data = new JsonObject();
//         data.addProperty("id", requestId);
//         data.addProperty("error", error == null || error.isBlank() ? "Fetch request failed." : error);
// 
//         JsonObject message = new JsonObject();
//         message.addProperty("type", "fetch-error");
//         message.add("data", data);
//         post(message);
//     }
// 
//     private void post(JsonObject message) {
//         ImageEditorToolWindowFactory.postMessage(project, GSON.toJson(message));
//     }
// 
//     private static boolean isBinaryContent(String contentType) {
//         if (contentType == null || contentType.isBlank()) {
//             return false;
//         }
//         String normalized = contentType.toLowerCase(Locale.ROOT);
//         return !(normalized.startsWith("text/")
//             || normalized.contains("json")
//             || normalized.contains("javascript")
//             || normalized.contains("xml")
//             || normalized.contains("x-www-form-urlencoded"));
//     }
// 
//     private static JsonObject object(JsonObject object, String key) {
//         JsonElement element = object == null ? null : object.get(key);
//         return element != null && element.isJsonObject() ? element.getAsJsonObject() : new JsonObject();
//     }
// 
//     private static String string(JsonObject object, String key) {
//         JsonElement element = object == null ? null : object.get(key);
//         return element == null || element.isJsonNull() ? "" : element.getAsString();
//     }
// 
//     private static JsonObject emptyResponse() {
//         JsonObject response = new JsonObject();
//         response.addProperty("type", "host-response");
//         return response;
//     }
// }
// 