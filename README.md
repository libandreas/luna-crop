# Private Offline AI Image Editor & Background Remover

Crop, resize, convert, and remove backgrounds offline with local AI. Zero uploads, completely private on your device.

Generate transparent images, annotate screenshots with text and arrows, and prepare PNG, JPG and WebP assets for websites, components and documentation. WebP export is free.

![Image editor inside Visual Studio Code](https://plugins.jetbrains.com/files/33049/screenshot_e500b9ea-d441-4c82-8520-c7f2a3957d8c)

## Privacy & Offline AI

- **Zero uploads:** Your images stay on your machine at every step.
- **Local AI processing:** Background removal, object cleanup, and detail restoration run offline on your device.
- **No accounts or API keys:** Use all editing tools locally without external cloud services.

## Open an Image

Use **Add to Luna Image Editor** from the project file or active editor menu, drag or paste an image, or use the file picker inside the editor. In VS Code, you can also open the Command Palette with `Ctrl+Shift+P` and run **Add to Luna Image Editor**. In JetBrains IDEs, use **Find Action** to run the same action.

## Image Editing in the Sidebar

Keep everyday image work alongside your code:

- Crop screenshots and resize images to the dimensions your project needs
- Convert image formats and compress files for smaller project assets
- Rotate and mirror
- Image upscaling
- Text labels
- Brush and arrow drawing
- Overlay and image merging
- Color-to-alpha transparency
- Filters and image effects
- Resize images for social media, Open Graph previews, websites, and project assets
- Text extraction from images
- Full undo and redo history for the current editing session

## Move and Remove Objects with AI

Detect, move, or erase objects with local AI. Luna generates the area underneath, so you can clean up or rearrange your image without managing layers or opening another application.

## Remove Background

Remove backgrounds from logos and portraits with local AI. Prepare transparent images for websites, components, and project assets directly inside your IDE.

## Detail Restoration

Restore details in old, compressed, or low-resolution images, logos, and graphics with local AI. Improve blurry or pixelated images for websites and social media.

## Automatic Saving

Changes are saved automatically back to the original image file. Undo remains available during the current editing session. Duplicate the image before editing when you need to preserve the original file separately.

## Convert and Compress Images

- Import PNG, JPEG, WebP, GIF, BMP and SVG images.
- Convert PNG to JPG, JPG to PNG, or export as WebP for free.
- Compress images for smaller project assets.
- Copy an edited image to the clipboard.
- Save a copy with a different filename or format.
- Insert its project path into the active source file.

## Resize Images for Social Media and the Web

Add more space or crop images to the dimensions you need for banners, product images and social posts.

Luna includes ready-made sizes for Instagram, Facebook, X, LinkedIn, YouTube, Google Ads, website banners, thumbnails, article images, product images, email headers, and Open Graph images.

Use the Open Graph preset to prepare `og:image` assets for link previews, then save the result directly into your project.

## Source-Code Workflow

The editor is designed for image assets used in HTML, CSS, JavaScript, JSX, components, documentation, and extension projects. Open an asset from your project's file tree, edit it in the sidebar, and insert its project path into the active source file.

## Commands

- **Add to Luna Image Editor** (`luna.addImageToCanvas`): Opens the selected image in the Luna Image Editor sidebar.

---

## Luna Crop MCP Server

Luna Crop includes a local MCP server so AI coding assistants and MCP clients can edit images directly on your machine, without running a heavy image-generation model locally or burning tokens on cloud image-gen APIs.

- **Fast local image edits without image-gen overhead:** Perform targeted edits like cropping, local AI background removal, and object cleanup without the cost, token usage, or latency of generative image models.
- **Built for batch workflows:** Process many images together quickly, whereas running batch image edits through generative image models would be slow and very expensive in tokens and API costs.
- **Offline and private:** Runs locally through the Luna Crop desktop app with no uploads or external API keys.
- **Background execution:** Starts automatically in the background when called by an MCP client.

### Connect to Your MCP Client

1. Install and launch the **Luna Crop** desktop app.
2. Detected assistants (ChatGPT, OpenCode, Claude Code, Antigravity, Grok Build, VS Code) are configured automatically. You can view or disconnect any of them at any time in **Settings → AI assistants**.

For manual stdio setup in any MCP client, register the Luna Crop executable with the `--mcp` argument:

```sh
# Claude Code
claude mcp add --transport stdio luna-crop -- /path/to/luna-crop --mcp

# ChatGPT (Codex)
codex mcp add luna-crop -- /path/to/luna-crop --mcp
```

For other clients, configure a local stdio server with command `/path/to/luna-crop` and arguments `["--mcp"]`.

---

## Bug Reports and Issues
https://ceres-assistant.com/web/contact.php

## Troubleshoot Page
https://ceres-assistant.com/web/troubleshoot-luna.php


## Website

https://libandreas.github.io/luna-crop/
