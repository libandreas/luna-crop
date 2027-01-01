const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const allowedOrigins = require('./common/access-computer-origins.json');
const { URL } = require('url');
const { execFile, spawn } = require('child_process');

const VIEW_ID = 'LunaCanvas';
const ADD_IMAGE_COMMAND = 'luna.addImageToCanvas';

function getImageMimeType(filePath) {
	const mimeTypes = {
		'.jpg': 'image/jpeg',
		'.jpeg': 'image/jpeg',
		'.png': 'image/png',
		'.webp': 'image/webp',
		'.gif': 'image/gif',
		'.bmp': 'image/bmp',
		'.tif': 'image/tiff',
		'.tiff': 'image/tiff',
		'.avif': 'image/avif',
		'.ico': 'image/x-icon',
		'.svg': 'image/svg+xml'
	};

	return mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function getWorkspaceCwd() {
	const workspaceFolders = vscode.workspace.workspaceFolders;
	return workspaceFolders && workspaceFolders.length > 0
		? workspaceFolders[0].uri.fsPath
		: process.cwd();
}

class HostStdioBridge {
	constructor(outputChannel) {
		this.outputChannel = outputChannel;
		this.processes = new Map();
		this.closedProcessIds = new Set();
	}

	quietProcessRecord(record) {
		if (!record || record.stopped) {
			return;
		}

		record.stopped = true;

		const child = record.child;
		if (!child) {
			return;
		}

		try {
			child.stdin?.end();
		} catch {
		}
	}

	stopProcessRecord(record) {
		if (!record) {
			return Promise.resolve();
		}

		this.closedProcessIds.add(record.id);
		this.quietProcessRecord(record);
		return this.terminateChildProcess(record.child);
	}

	postBridgeMessage(webviewView, type, data) {
		if (!webviewView || !webviewView.webview) {
			return;
		}

		try {
			const result = webviewView.webview.postMessage({ type, data });
			if (result && typeof result.then === 'function') {
				result.then((delivered) => {
					this.outputChannel.appendLine(`[Host stdio] postMessage type=${type} delivered=${delivered ? 'true' : 'false'}`);
				}).catch((error) => {
					this.outputChannel.appendLine(`[Host stdio] postMessage type=${type} failed: ${error.message}`);
				});
			}
		} catch (error) {
			this.outputChannel.appendLine(`[Host stdio] postMessage type=${type} threw: ${error.message}`);
		}
	}

	postClose(webviewView, id, code = null, signal = '') {
		if (!webviewView || !webviewView.webview || !id) {
			return;
		}

		this.outputChannel.appendLine(`[Host stdio] Posting close id=${id} code=${code === null ? 'null' : code} signal=${signal || ''}`);
		this.postBridgeMessage(webviewView, 'host-stdio-status', {
			id,
			state: signal === 'stop-requested' || signal === 'already-closed' ? 'stopped' : 'closed',
			code,
			signal
		});
		this.postBridgeMessage(webviewView, 'host-stdio-stop-ack', {
			id,
			code,
			signal
		});
		setTimeout(() => {
			this.postBridgeMessage(webviewView, 'host-stdio-close', {
				id,
				code,
				signal
			});
		}, 0);
	}

	async terminateChildProcess(child) {
		if (!child) {
			return;
		}

		const pid = Number(child.pid);
		if (!Number.isInteger(pid) || pid <= 0) {
			try {
				child.kill();
			} catch {
			}
			return;
		}

		if (process.platform === 'win32') {
			await new Promise((resolve) => {
				execFile('taskkill', ['/PID', String(pid), '/F', '/T'], { windowsHide: true }, () => {
					resolve();
				});
			});
			return;
		}

		try {
			process.kill(-pid, 'SIGTERM');
		} catch {
			try {
				child.kill('SIGTERM');
			} catch {
			}
		}
	}

	normalizeShellRuntimeHint(value) {
		const text = String(value || '').trim().toLowerCase();
		if (!text) {
			return '';
		}

		return text.replace(/^language-/, '');
	}

	resolveRequestedShellCommand(shellHint) {
		const normalizedHint = this.normalizeShellRuntimeHint(shellHint);
		if (!normalizedHint || normalizedHint === 'shell') {
			if (process.platform === 'win32') {
				return process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
			}

			return '/bin/sh';
		}

		return normalizedHint;
	}

	createSpawnOptions(commandLine, shellFamily) {
		const shellCommand = this.resolveRequestedShellCommand(shellFamily);
		const normalizedShellName = path.basename(String(shellCommand || '')).toLowerCase();
		const shellLabel = this.normalizeShellRuntimeHint(shellFamily) || normalizedShellName || 'default';
		const commonOptions = {
			cwd: getWorkspaceCwd(),
			env: process.env,
			stdio: ['pipe', 'pipe', 'pipe'],
			windowsHide: true
		};

		if (normalizedShellName === 'cmd' || normalizedShellName === 'cmd.exe') {
			const utf8CommandLine = `chcp 65001>nul & ${commandLine}`;
			return {
				command: shellCommand,
				args: ['/d', '/s', '/c', utf8CommandLine],
				options: {
					...commonOptions,
					windowsVerbatimArguments: true
				},
				shellLabel: 'cmd'
			};
		}

		if (
			normalizedShellName === 'powershell' ||
			normalizedShellName === 'powershell.exe' ||
			normalizedShellName === 'pwsh' ||
			normalizedShellName === 'pwsh.exe'
		) {
			const utf8PowerShellCommand = [
				'[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)',
				'[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
				'$OutputEncoding = [Console]::OutputEncoding',
				commandLine
			].join('; ');
			return {
				command: shellCommand,
				args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', utf8PowerShellCommand],
				options: commonOptions,
				shellLabel: 'powershell'
			};
		}

		return {
			command: shellCommand,
			args: ['-c', commandLine],
			options: commonOptions,
			shellLabel
		};
	}

	async start(webviewView, options = {}) {
		const id = String(options.id || '').trim();
		if (!id) {
			webviewView.webview.postMessage({
				type: 'host-stdio-error',
				data: {
					id,
					error: 'Missing host stdio stream id.'
				}
			});
			return;
		}

		if (this.processes.has(id)) {
			webviewView.webview.postMessage({
				type: 'host-stdio-error',
				data: {
					id,
					error: `Host stdio stream already exists: ${id}`
				}
			});
			return;
		}

		const commandLine = String(options.command || '').trim();
		if (!commandLine) {
			webviewView.webview.postMessage({
				type: 'host-stdio-error',
				data: {
					id,
					error: 'Host stdio command is empty.'
				}
			});
			return;
		}

		try {
			const displayCommand = commandLine;
			const spawnConfig = this.createSpawnOptions(commandLine, options.suggestedShell);
			this.outputChannel.appendLine(`[Host stdio] Starting id=${id} shell=${spawnConfig.shellLabel} command=${displayCommand}`);
			this.closedProcessIds.delete(id);

			const child = spawn(spawnConfig.command, spawnConfig.args, spawnConfig.options);
			const record = { id, child, stopped: false };

			this.processes.set(id, record);

			this.postBridgeMessage(webviewView, 'host-stdio-open', {
				id,
				command: displayCommand,
				pid: child.pid || null,
				cwd: getWorkspaceCwd()
			});

			child.stdout.on('data', (data) => {
				if (this.closedProcessIds.has(id) || record.stopped) {
					return;
				}
				this.postBridgeMessage(webviewView, 'host-stdio-stdout', {
					id,
					chunk: data.toString('utf8')
				});
			});

			child.stderr.on('data', (data) => {
				if (this.closedProcessIds.has(id) || record.stopped) {
					return;
				}
				this.postBridgeMessage(webviewView, 'host-stdio-stderr', {
					id,
					chunk: data.toString('utf8')
				});
			});

			child.on('error', (error) => {
				this.closedProcessIds.add(id);
				this.outputChannel.appendLine(`[Host stdio] Process error id=${id}: ${error.message}`);
				this.processes.delete(id);
				this.postBridgeMessage(webviewView, 'host-stdio-error', {
					id,
					error: error.message || 'Host stdio process error.'
				});
			});

			child.on('close', (code, signal) => {
				this.closedProcessIds.add(id);
				if (this.processes.get(id)?.child === child) {
					this.processes.delete(id);
				}
				this.outputChannel.appendLine(`[Host stdio] Closed id=${id} code=${code} signal=${signal || ''}`);
				this.postClose(webviewView, id, code, signal || '');
			});

			if (options.closeStdin === true) {
				child.stdin.end(String(options.stdin || ''), 'utf8');
			}
		} catch (error) {
			this.outputChannel.appendLine(`[Host stdio] Start failed id=${id}: ${error.message}`);
			this.postBridgeMessage(webviewView, 'host-stdio-error', {
				id,
				error: error.message || 'Failed to start host stdio process.'
			});
		}
	}

	write(message = {}) {
		const id = String(message?.data?.id || '').trim();
		const text = String(message?.data?.text || '');
		const shouldEnd = message?.data?.end === true;
		const record = this.processes.get(id);
		const child = record?.child;
		if (!child || child.killed || !child.stdin || child.stdin.destroyed) {
			this.outputChannel.appendLine(`[Host stdio] Ignored write for closed stream id=${id || '(none)'}`);
			return;
		}

		if (shouldEnd) {
			child.stdin.end(text, 'utf8');
		} else {
			child.stdin.write(text, 'utf8');
		}
	}

	stop(webviewView, message = {}) {
		const id = String(message?.data?.id || '').trim();
		this.outputChannel.appendLine(`[Host stdio] Stop request received id=${id || '(empty)'}`);

		const activeProcesses = Array.from(this.processes.entries());
		if (activeProcesses.length === 0) {
			this.outputChannel.appendLine('[Host stdio] Stop ignored, no active host stdio processes');
			return;
		}

		this.outputChannel.appendLine(`[Host stdio] Stopping all active host stdio processes count=${activeProcesses.length}`);
		this.processes.clear();

		for (const [activeId, record] of activeProcesses) {
			this.stopProcessRecord(record).catch((error) => {
				this.outputChannel.appendLine(`[Host stdio] Stop failed id=${activeId}: ${error.message}`);
			});
		}
	}

	dispose() {
		for (const record of this.processes.values()) {
			this.stopProcessRecord(record).catch(() => { });
		}
		this.processes.clear();
		this.closedProcessIds.clear();
	}
}

class ImageEditorViewProvider {
	constructor(context) {
		this.context = context;
		this.view = null;
		this.pendingCanvasImages = [];
		this.canvasReady = false;
		this.outputChannel = vscode.window.createOutputChannel('Luna Image Editor');
		// Native fetch handles HTTP requests directly; the old proxy is no longer needed.
		// this.fetchHandler = new FetchHandler(this.outputChannel);
		this.fileSystemServer = new ComputerFileSystemServer(this.outputChannel, context);
		this.fileSystemServerReady = this.fileSystemServer.start();
		this.fileSystemServerReady.catch(error => this.outputChannel.appendLine(`[Computer FS] startup failed: ${error.message}`));
		this.hostStdioBridge = new HostStdioBridge(this.outputChannel);
	}

	async resolveWebviewView(webviewView) {
		await this.fileSystemServerReady;
		this.view = webviewView;
		this.canvasReady = false;
		webviewView.onDidDispose(() => {
			if (this.view === webviewView) {
				this.view = null;
				this.canvasReady = false;
			}
		});
		webviewView.webview.options = {
			enableScripts: true,
			enableCommandUris: ['extension.open'],
			localResourceRoots: [vscode.Uri.file(this.context.extensionPath)]
		};
		webviewView.webview.onDidReceiveMessage(async (message) => {
			try {
				switch (message.type) {
					case 'canvas-ready':
						if (this.view !== webviewView) return;
						this.canvasReady = true;
						if (this.pendingCanvasImages.length) {
							await this.sendCanvasImages();
						} else {
							await webviewView.webview.postMessage({ type: 'canvas-startup-complete' });
						}
						break;
					case 'ide-project-access-request': {
						// VS Code and JetBrains only: the IDE's open project is already selected by the user.
						// Do not copy automatic project grants into a general-purpose or future application host.
						try {
							if (!/^vscode-webview:\/\/[a-z0-9-]+$/.test(message.origin)) {
								throw new Error('Invalid IDE webview origin.');
							}
							const activeUri = vscode.window.activeTextEditor?.document.uri;
							const folder = (activeUri && vscode.workspace.getWorkspaceFolder(activeUri))
								|| vscode.workspace.workspaceFolders?.[0];
							let directory = null;
							if (folder) {
								const projectPath = await this.fileSystemServer.canonical(folder.uri.fsPath);
								await this.fileSystemServer.grantProject(message.origin, projectPath);
								directory = { name: folder.name, path: projectPath };
							}
							await webviewView.webview.postMessage({
								type: 'ide-project-access-response', requestId: message.requestId, directory,
								serverReused: this.fileSystemServer.reused === true
							});
						} catch (error) {
							await webviewView.webview.postMessage({
								type: 'ide-project-access-response', requestId: message.requestId, error: error.message
							});
						}
						break;
					}
					case 'application-settings-request': {
						try {
							const { operation, setting, value } = message;
							if (typeof setting !== 'string' || !/^skia\..+\.(txt|cred)$/i.test(setting)) {
								throw new Error('Unsupported application setting.');
							}
							const configuration = vscode.workspace.getConfiguration();
							const stored = { ...(configuration.inspect('skia.storage')?.globalValue || {}) };
							if (operation === 'set') {
								if (typeof value !== 'string') throw new Error('Invalid application setting value.');
								stored[setting] = value;
								await configuration.update('skia.storage', stored, vscode.ConfigurationTarget.Global);
							} else if (operation === 'delete') {
								delete stored[setting];
								await configuration.update('skia.storage', stored, vscode.ConfigurationTarget.Global);
							} else if (operation !== 'get') {
								throw new Error('Unsupported application settings operation.');
							}
							webviewView.webview.postMessage({
								type: 'application-settings-response',
								requestId: message.requestId,
								value: stored[setting] ?? null
							});
						} catch (error) {
							webviewView.webview.postMessage({
								type: 'application-settings-response',
								requestId: message.requestId,
								error: error?.message || String(error)
							});
						}
						break;
					}
					case 'GET_EXTENSION_VERSION': {
						const packageData = this.context.extension.packageJSON;
						webviewView.webview.postMessage({
							type: 'EXTENSION_VERSION_RESPONSE',
							requestId: message.requestId,
							name: packageData.displayName || packageData.name,
							version: packageData.version
						});
						break;
					}
// 					case 'fetch-request':
// 						this.fetchHandler.handleFetchRequest(webviewView, message.data);
// 						break;
// 					case 'fetch-abort':
// 						this.fetchHandler.handleFetchAbort(message.data);
// 						break;
// 
					case 'host-stdio-start':
						this.handleHostStdioStart(webviewView, message);
						break;
					case 'host-stdio-write':
						this.handleHostStdioWrite(message);
						break;
					case 'host-stdio-stop':
						this.handleHostStdioStop(webviewView, message);
						break;
					case 'REPLACE_SELECTION_ON_PAGE':
						await this.handleInsertPathIntoEditor(webviewView, message);
						break;
					case 'save-as-image':
						await this.handleSaveAsImage(webviewView, message);
						break;
					case 'console': {
						const level = String(message.data?.level || 'log');
						const args = Array.isArray(message.data?.args) ? message.data.args : [];
						const logMessage = args.map((value) => typeof value === 'object' ? JSON.stringify(value) : String(value)).join(' ');
						this.outputChannel.appendLine(`[Webview ${level}] ${logMessage}`);
						break;
					}
				}
			} catch (error) {
				this.outputChannel.appendLine(`[Webview] ${error?.message || error}`);
			}
		}, undefined, this.context.subscriptions);
		webviewView.webview.html = this.getWebviewContent(webviewView.webview);
	}

	handleHostStdioStart(webviewView, message) {
		this.hostStdioBridge.start(webviewView, message?.data || {});
	}

	handleHostStdioWrite(message) {
		this.hostStdioBridge.write(message);
	}

	handleHostStdioStop(webviewView, message) {
		this.outputChannel.appendLine(`[Host stdio] Webview message host-stdio-stop id=${String(message?.data?.id || '').trim() || '(empty)'}`);
		this.hostStdioBridge.stop(webviewView, message);
	}

	async handleAddImageToCanvas(uri, selectedUris) {
		const imageUris = Array.isArray(selectedUris) && selectedUris.length > 0
			? selectedUris.filter((selectedUri) => selectedUri?.scheme === 'file')
			: (uri?.scheme === 'file' ? [uri] : []);

		if (imageUris.length === 0) {
			vscode.window.showWarningMessage('Select an image file first.');
			return;
		}

		const images = [];
		for (const imageUri of imageUris) {
			const mimeType = getImageMimeType(imageUri.fsPath);
			if (mimeType === 'application/octet-stream') {
				continue;
			}

			let fileData;
			try {
				fileData = await vscode.workspace.fs.readFile(imageUri);
			} catch (error) {
				vscode.window.showErrorMessage(`${imageUri.fsPath}: ${error.message} (${error.code || error.name})`);
				continue;
			}
			const imageDataUrl = `data:${mimeType};base64,${Buffer.from(fileData).toString('base64')}`;
			// 2026-09-15: Send the source and relative path expected by the canvas, using its filesystem root.
			const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
			const relativePath = workspaceFolder
				? path.relative(workspaceFolder.uri.fsPath, imageUri.fsPath)
				: null;
			const isWorkspaceImage = relativePath && relativePath !== '..' &&
				!relativePath.startsWith('..' + path.sep) && !path.isAbsolute(relativePath);
			images.push({
				type: 'ODYSSEY_ADD_TO_CANVAS',
				imageData: imageDataUrl,
				originalPath: imageUri.scheme === 'file' ? imageUri.fsPath : null,
				source: isWorkspaceImage ? 'vscode' : 'vscode-file',
				filename: isWorkspaceImage ? relativePath.replace(/\\/g, '/') : path.basename(imageUri.fsPath)
			});
		}
		if (!images.length) return;
		this.pendingCanvasImages.push(...images);
		try {
			await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
			if (this.canvasReady) await this.sendCanvasImages();
		} catch (error) {
			this.pendingCanvasImages = this.pendingCanvasImages.filter(image => !images.includes(image));
			throw error;
		}
	}

	async sendCanvasImages() {
		if (this.sendingCanvasImages) return;
		this.sendingCanvasImages = true;
		try {
			while (this.canvasReady && this.pendingCanvasImages.length) {
				const image = this.pendingCanvasImages.shift();
				try {
					if (!await this.view.webview.postMessage(image)) {
						throw new Error('The editor could not receive the image.');
					}
				} catch (error) {
					vscode.window.showErrorMessage(`${image.filename}: ${error.message} (${error.code || error.name})`);
				}
			}
		} finally {
			this.sendingCanvasImages = false;
		}
	}

	async handleInsertPathIntoEditor(webviewView, message) {
		const activeEditor = vscode.window.activeTextEditor;
		if (!activeEditor) {
			webviewView.webview.postMessage({
				type: 'REPLACEMENT_STATUS',
				message: 'No active editor found',
				success: false
			});
			return;
		}

		const replacementText = String(message.replacementText || '');
		const replaceRange = activeEditor.selection.isEmpty
			? new vscode.Range(activeEditor.selection.start, activeEditor.selection.start)
			: activeEditor.selection;
		const startOffset = activeEditor.document.offsetAt(replaceRange.start);
		const success = await activeEditor.edit((editBuilder) => {
			editBuilder.replace(replaceRange, replacementText);
		});

		if (success) {
			const endPosition = activeEditor.document.positionAt(startOffset + replacementText.length);
			activeEditor.selection = new vscode.Selection(endPosition, endPosition);
		}

		webviewView.webview.postMessage({
			type: 'REPLACEMENT_STATUS',
			message: success ? 'Image path inserted' : 'Failed to insert image path',
			success
		});
	}

	async handleSaveAsImage(webviewView, message) {
		const requestId = message.requestId;
		try {
			const filename = String(message.filename || 'image.png');
			const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
			const defaultUri = workspaceFolder ? vscode.Uri.joinPath(workspaceFolder.uri, filename) : undefined;
			const fileUri = await vscode.window.showSaveDialog({
				defaultUri,
				filters: { Images: ['png', 'jpg', 'jpeg', 'webp'] }
			});

			if (!fileUri) {
				throw new Error('Save cancelled');
			}

			await vscode.workspace.fs.writeFile(fileUri, Buffer.from(String(message.base64Data || ''), 'base64'));
			webviewView.webview.postMessage({
				type: 'save-as-image-result',
				data: { requestId, path: fileUri.fsPath, filename: path.basename(fileUri.fsPath) }
			});
		} catch (error) {
			webviewView.webview.postMessage({
				type: 'save-as-image-result',
				data: { requestId, error: error?.message || String(error) }
			});
		}
	}

	getWebviewContent(webview) {
		try {
			const webviewFolder = path.join(this.context.extensionPath, 'www');
			const htmlPath = path.join(webviewFolder, 'index.html');
			let html = fs.readFileSync(htmlPath, 'utf8');
			// The host installs its bridges before application scripts.
			html = html.replace('<head>', `<head>
<script src="../common/access-computer-vscode.js"></script>
<script defer src="../common/access-computer-fs.js" data-folder-access="single"></script>`);
			const extensionVersion = String(this.context.extension.packageJSON.version || '').trim();
			const bootstrap = `<script>window.APP_EXTENSION_VERSION=${JSON.stringify(extensionVersion)};<\/script>`;
			html = html.replace(/(src|href)="([^"]*)"/g, (match, attribute, resourcePath) => {
				if (/^(https?:|data:|#)/i.test(resourcePath)) {
					return match;
				}
				const resourceUri = webview.asWebviewUri(vscode.Uri.file(path.join(webviewFolder, resourcePath)));
				return `${attribute}="${resourceUri}"`;
			});
			return html.includes('</head>')
				? html.replace('</head>', () => `${bootstrap}\n</head>`)
				: `${bootstrap}\n${html}`;
		} catch (error) {
			console.error(`[Luna Image Editor] Failed to load webview: ${error?.message || error}`);
			return `<html><body>Failed to load Luna Image Editor: ${String(error?.message || error)}</body></html>`;
		}
	}

	dispose() {
		this.fileSystemServer.dispose();
		this.hostStdioBridge.dispose();
		this.outputChannel.dispose();
	}
}

// Proxying fetch requests for the VS Code extension
// Legacy fetch proxy retained for reference. Native fetch now handles HTTP directly.
// class FetchHandler {
// 	constructor(outputChannel) {
// 		this.activeRequests = new Map();
// 		this.outputChannel = outputChannel;
// 	}
// 
// 	async handleFetchRequest(webviewView, requestData) {
// 		const { id, url, method, headers, userAgent, body } = requestData;
// 		const outputChannel = this.outputChannel; // Use the shared output channel
// 
// 		// Validate request data structure
// 		if (!id || !url) {
// 			outputChannel.appendLine(`[FetchProxy] Invalid request data: missing id or url`);
// 			webviewView.webview.postMessage({
// 				type: 'fetch-response',
// 				data: {
// 					id: id || 'unknown',
// 					error: 'Missing id or url'
// 				}
// 			});
// 			return;
// 		}
// 
// 		// Validate headers
// 		if (headers && typeof headers !== 'object') {
// 			outputChannel.appendLine(`[FetchProxy] Invalid headers type: ${typeof headers}`);
// 			webviewView.webview.postMessage({
// 				type: 'fetch-response',
// 				data: {
// 					id: id,
// 					error: 'Headers must be an object'
// 				}
// 			});
// 			return;
// 		}
// 
// 		try {
// 			outputChannel.appendLine(`[FetchProxy] Request ${id} - ${method}`);
// 			const requestContext = {
// 				req: null,
// 				res: null,
// 				abortRequested: false,
// 				headersSent: false,
// 				finished: false,
// 				webviewView
// 			};
// 
// 			const cleanupActiveRequest = () => {
// 				if (this.activeRequests.get(id) === requestContext) {
// 					this.activeRequests.delete(id);
// 				}
// 			};
// 
// 			const postFetchError = (errorMessage, options = {}) => {
// 				if (requestContext.finished) {
// 					return;
// 				}
// 
// 				const normalizedError = options.asAbort
// 					? 'aborted'
// 					: String(errorMessage || 'Unknown fetch error');
// 
// 				requestContext.finished = true;
// 				cleanupActiveRequest();
// 				webviewView.webview.postMessage({
// 					type: 'fetch-error',
// 					data: {
// 						id,
// 						error: normalizedError
// 					}
// 				});
// 			};
// 
// 			// Log POST body info for debugging
// 			if (method === 'POST' && body) {
// 				outputChannel.appendLine(`[FetchProxy] POST body length: ${body.length} bytes`);
// 				outputChannel.appendLine(`[FetchProxy] Content-Type: ${headers['Content-Type'] || headers['content-type'] || 'not set'}`);
// 			}
// 
// 			// Validate URL - this is critical
// 			let urlObj;
// 			try {
// 				urlObj = new URL(url);
// 				outputChannel.appendLine(`[FetchProxy] Parsed URL - ${urlObj.hostname}${urlObj.pathname}`);
// 				if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
// 					throw new Error(`Unsupported protocol: ${urlObj.protocol}`);
// 				}
// 			} catch (urlError) {
// 				console.error(`Extension: Invalid fetch URL: ${urlError.message}`);
// 				webviewView.webview.postMessage({
// 					type: 'fetch-response',
// 					data: { // @ts-ignore
// 						id: id,
// 						error: `${urlError.message}`
// 					}
// 				});
// 				return;
// 			}
// 
// 			const isHttps = urlObj.protocol === 'https:';
// 			const httpModule = isHttps ? https : http;
// 			// Process structured FormData if present
// 			let processedBody = body;
// 			let processedHeaders = { ...headers } || {};
// 
// 			// Handle base64-encoded bodies first
// 			if (body && headers['X-Body-Encoding'] === 'base64') {
// 				try {
// 					outputChannel.appendLine(`[FetchProxy] Decoding base64 body (${body.length} chars)`);
// 					processedBody = Buffer.from(body, 'base64').toString('binary');
// 					delete processedHeaders['X-Body-Encoding'];
// 					outputChannel.appendLine(`[FetchProxy] Base64 decoded to ${processedBody.length} bytes`);
// 				} catch (base64Error) {
// 					outputChannel.appendLine(`[FetchProxy] Error decoding base64 body: ${base64Error.message}`);
// 					// Continue with original body
// 				}
// 			}
// 
// 			if (body && headers['X-Original-Content-Type'] === 'multipart/form-data') {
// 				try {
// 					// Validate JSON before parsing
// 					if (typeof body !== 'string') {
// 						throw new Error('Body is not a string, cannot parse as JSON');
// 					}
// 
// 					// Try to parse JSON
// 					let formData;
// 					try {
// 						formData = JSON.parse(body);
// 					} catch (jsonError) {
// 						throw new Error(`Invalid JSON in body: ${jsonError.message}`);
// 					}
// 
// 					if (formData && formData.type === 'multipart-form-data' && Array.isArray(formData.entries)) {
// 						outputChannel.appendLine(`[FetchProxy] Reconstructing multipart/form-data with ${formData.entries.length} entries`);
// 
// 						// Log all entries for debugging
// 						formData.entries.forEach((entry, index) => {
// 							if (entry.type === 'file') {
// 								outputChannel.appendLine(`[FetchProxy] Entry ${index}: File ${entry.key}="${entry.name}" (${entry.size || 0} bytes, ${entry.mimeType || 'unknown'})`);
// 							} else {
// 								outputChannel.appendLine(`[FetchProxy] Entry ${index}: Field ${entry.key} (${String(entry.value || '').length} characters)`);
// 							}
// 						});
// 
// 						const boundary = `----formdata-proxy-${Date.now()}`;
// 						const bodyParts = [];
// 
// 						for (const entry of formData.entries) {
// 							if (!entry.key) {
// 								outputChannel.appendLine(`[FetchProxy] Warning: Entry missing key, skipping`);
// 								continue;
// 							}
// 
// 							// Start of boundary
// 							bodyParts.push(Buffer.from(`--${boundary}\r\n`));
// 
// 							if (entry.type === 'file') {
// 								// File entry headers
// 								bodyParts.push(Buffer.from(`Content-Disposition: form-data; name="${entry.key}"; filename="${entry.name || 'unnamed'}"\r\n`));
// 								bodyParts.push(Buffer.from(`Content-Type: ${entry.mimeType || 'application/octet-stream'}\r\n\r\n`));
// 
// 								// Convert base64 back to binary buffer
// 								try {
// 									const fileBuffer = Buffer.from(entry.data || '', 'base64');
// 									bodyParts.push(fileBuffer);
// 									bodyParts.push(Buffer.from('\r\n'));
// 									outputChannel.appendLine(`[FetchProxy] Added file: ${entry.name} (${entry.size || 0} bytes) - decoded to ${fileBuffer.length} bytes`);
// 								} catch (fileDecodeError) {
// 									outputChannel.appendLine(`[FetchProxy] Error decoding file data: ${fileDecodeError.message}`);
// 									bodyParts.push(Buffer.from(`[File decode error: ${entry.name}]\r\n`));
// 								}
// 							} else {
// 								// Text field headers and content
// 								bodyParts.push(Buffer.from(`Content-Disposition: form-data; name="${entry.key}"\r\n\r\n`));
// 								bodyParts.push(Buffer.from((entry.value || '') + '\r\n'));
// 							}
// 						}
// 
// 						// End boundary
// 						bodyParts.push(Buffer.from(`--${boundary}--\r\n`));
// 
// 						// Combine all parts into a single buffer
// 						processedBody = Buffer.concat(bodyParts);
// 						processedHeaders['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
// 						delete processedHeaders['X-Original-Content-Type'];
// 
// 						outputChannel.appendLine(`[FetchProxy] Multipart body length: ${processedBody.length} bytes`);
// 						outputChannel.appendLine(`[FetchProxy] Boundary: ${boundary}`);
// 						outputChannel.appendLine(`[FetchProxy] Content-Type: ${processedHeaders['Content-Type']}`);
// 					} else {
// 						throw new Error('Invalid FormData structure: missing type or entries');
// 					}
// 				} catch (parseError) {
// 					outputChannel.appendLine(`[FetchProxy] Error parsing structured FormData: ${parseError.message}`);
// 					outputChannel.appendLine(`[FetchProxy] Body length after parse failure: ${body.length} bytes`);
// 					// Continue with original body instead of failing
// 				}
// 			}
// 
// 			const options = {
// 				hostname: urlObj.hostname,
// 				port: urlObj.port || (isHttps ? 443 : 80),
// 				path: urlObj.pathname + urlObj.search,
// 				method: method || 'GET',
// 				headers: processedHeaders
// 			};
// 
// 			// Set Content-Length if body is present and not already set
// 			if (processedBody && !processedHeaders['Content-Length'] && !processedHeaders['content-length']) {
// 				// For Buffer, length is byte length. For string, use byteLength.
// 				const contentLength = Buffer.isBuffer(processedBody)
// 					? processedBody.length
// 					: Buffer.byteLength(processedBody, 'utf-8');
// 
// 				processedHeaders['Content-Length'] = contentLength.toString();
// 				outputChannel.appendLine(`[FetchProxy] Set Content-Length header: ${contentLength}`);
// 			}
// 
// 			// Forward the exact User-Agent reported by the active VS Code webview.
// 			if (userAgent) {
// 				delete options.headers['user-agent'];
// 				options.headers['User-Agent'] = userAgent;
// 				outputChannel.appendLine(`[FetchProxy] Forwarded the VS Code webview User-Agent`);
// 			}
// 
// 			// Debug: Log request details before making the request
// 			outputChannel.appendLine(`[FetchProxy] Final request details:`);
// 			outputChannel.appendLine(`[FetchProxy] - URL: ${options.hostname}:${options.port}${urlObj.pathname}`);
// 			outputChannel.appendLine(`[FetchProxy] - Method: ${options.method}`);
// 			outputChannel.appendLine(`[FetchProxy] - Header names: ${Object.keys(options.headers || {}).join(', ')}`);
// 			if (processedBody) {
// 				const bodyLength = Buffer.isBuffer(processedBody) ? processedBody.length : processedBody.length;
// 				const bodyType = Buffer.isBuffer(processedBody) ? 'Buffer' : typeof processedBody;
// 				outputChannel.appendLine(`[FetchProxy] - Body length: ${bodyLength} bytes`);
// 				outputChannel.appendLine(`[FetchProxy] - Body type: ${bodyType}`);
// 
// 				if (Buffer.isBuffer(processedBody)) {
// 					outputChannel.appendLine(`[FetchProxy] - Body is binary Buffer (no preview)`);
// 				}
// 			}
// 
// 			const req = httpModule.request(options, (res) => {
// 				requestContext.res = res;
// 				outputChannel.appendLine(`[FetchProxy] Response ${id} - Status: ${res.statusCode}`);
// 
// 				// Send response headers immediately
// 				requestContext.headersSent = true;
// 				webviewView.webview.postMessage({ // @ts-ignore
// 					type: 'fetch-response',
// 					data: {
// 						id: id,
// 						status: res.statusCode,
// 						statusText: res.statusMessage,
// 						headers: res.headers,
// 						// Include empty body placeholder - will be updated with fetch-response-body
// 						body: null
// 					}
// 				});
// 
// 				// Store the response body as binary data for images
// 				let responseBodyChunks = [];
// 				let isLikelyBinary = false;
// 
// 				// Check if this might be binary content (images, etc.)
// 				const contentType = res.headers['content-type'] || '';
// 				if (contentType.startsWith('image/') || contentType.includes('application/octet-stream')) {
// 					isLikelyBinary = true;
// 					outputChannel.appendLine(`[FetchProxy] Detected binary content type: ${contentType}`);
// 				}
// 
// 				// Handle streaming response
// 				res.on('data', (chunk) => {
// 					responseBodyChunks.push(chunk);
// 
// 					if (isLikelyBinary) {
// 						// For binary data, don't send chunks - wait for complete response
// 						// This prevents corruption of binary data
// 					} else {
// 						// For text data, send chunks as before
// 						webviewView.webview.postMessage({
// 							type: 'fetch-chunk',
// 							data: {
// 								id: id,
// 								chunk: chunk.toString('utf8')
// 							}
// 						});
// 					}
// 				});
// 
// 				res.on('end', () => {
// 					if (requestContext.finished) {
// 						return;
// 					}
// 
// 					const responseBuffer = Buffer.concat(responseBodyChunks);
// 					let responseBody;
// 
// 					if (isLikelyBinary) {
// 						// Convert binary data to base64 for safe transport
// 						responseBody = responseBuffer.toString('base64');
// 						outputChannel.appendLine(`[FetchProxy] Binary stream completed for ${id} (${responseBuffer.length} bytes, base64: ${responseBody.length} chars)`);
// 					} else {
// 						// Handle as text
// 						responseBody = responseBuffer.toString('utf8');
// 						outputChannel.appendLine(`[FetchProxy] Text stream completed for ${id} (${responseBody.length} bytes)`);
// 					}
// 
// 					// Update the response with the full body
// 					webviewView.webview.postMessage({
// 						type: 'fetch-response-body',
// 						data: {
// 							id: id,
// 							body: responseBody,
// 							isBase64: isLikelyBinary // Flag to indicate base64 encoding
// 						}
// 					});
// 
// 					// Signal stream completion
// 					webviewView.webview.postMessage({
// 						type: 'fetch-chunk',
// 						data: {
// 							id: id,
// 							done: true
// 						}
// 					});
// 					requestContext.finished = true;
// 					cleanupActiveRequest();
// 				});
// 
// 				res.on('error', (error) => {
// 					outputChannel.appendLine(`[FetchProxy] Response error for ${id}: ${error.message}`);
// 					postFetchError(error.message, { asAbort: requestContext.abortRequested || error.message === 'aborted' });
// 				});
// 
// 				res.on('aborted', () => {
// 					outputChannel.appendLine(`[FetchProxy] Response aborted for ${id}`);
// 					postFetchError('aborted', { asAbort: true });
// 				});
// 
// 				res.on('close', () => {
// 					if (!requestContext.finished && !res.complete) {
// 						outputChannel.appendLine(`[FetchProxy] Response closed before completion for ${id}`);
// 						postFetchError(requestContext.abortRequested ? 'aborted' : 'Response closed before completion', {
// 							asAbort: requestContext.abortRequested
// 						});
// 					}
// 				});
// 			});
// 
// 			req.on('error', (error) => {
// 				outputChannel.appendLine(`[FetchProxy] Request error for ${id}: ${error.message}`);
// 				postFetchError(error.message, { asAbort: requestContext.abortRequested || error.message === 'aborted' });
// 			});
// 			// Store request for potential abort
// 			requestContext.req = req;
// 			this.activeRequests.set(id, requestContext);
// 
// 			// Send body if present
// 			if (processedBody) {
// 				// Determine the appropriate encoding based on content type
// 				const contentType = processedHeaders['Content-Type'] || processedHeaders['content-type'] || '';
// 
// 				if (Buffer.isBuffer(processedBody)) {
// 					// If it's already a Buffer (like our multipart data), write it directly
// 					req.write(processedBody);
// 					outputChannel.appendLine(`[FetchProxy] Wrote Buffer body (${processedBody.length} bytes)`);
// 				} else if (contentType.includes('multipart/form-data')) {
// 					// For multipart data that's still a string, convert to Buffer
// 					const bodyBuffer = Buffer.from(processedBody, 'binary');
// 					req.write(bodyBuffer);
// 					outputChannel.appendLine(`[FetchProxy] Wrote multipart body (${bodyBuffer.length} bytes as Buffer)`);
// 				} else if (contentType.includes('application/json') || contentType.includes('application/x-www-form-urlencoded') || contentType.includes('text/')) {
// 					// For JSON and form data, use utf8 encoding
// 					req.write(processedBody, 'utf8');
// 					outputChannel.appendLine(`[FetchProxy] Wrote text body (${processedBody.length} bytes, utf8 encoding)`);
// 				} else {
// 					// For other content types, use binary encoding
// 					req.write(processedBody, 'binary');
// 					outputChannel.appendLine(`[FetchProxy] Wrote binary body (${processedBody.length} bytes, binary encoding)`);
// 				}
// 			}
// 
// 			req.end();
// 
// 		} catch (error) {
// 			outputChannel.appendLine(`[FetchProxy] Error handling fetch ${id}: ${error.message}`);
// 			outputChannel.appendLine(`[FetchProxy] Error stack: ${error.stack}`);
// 			webviewView.webview.postMessage({
// 				type: 'fetch-response',
// 				data: {
// 					id: id,
// 					error: `Extension error: ${error.message}`
// 				}
// 			});
// 		}
// 	}
// 
// 	handleFetchAbort(requestData) {
// 		const { id } = requestData;
// 		const outputChannel = this.outputChannel; // Use the shared output channel
// 		const requestContext = this.activeRequests.get(id);
// 
// 		if (requestContext?.req) {
// 			outputChannel.appendLine(`[FetchProxy] Aborting request ${id}`);
// 			requestContext.abortRequested = true;
// 			if (requestContext.res && typeof requestContext.res.destroy === 'function') {
// 				requestContext.res.destroy(new Error('aborted'));
// 			}
// 			requestContext.req.destroy(new Error('aborted')); // Use destroy to immediately stop the request
// 		}
// 	}
// }
// 
// 
class ComputerFileSystemServer {
 constructor(output, context) {
  this.output = output;
  this.grants = new Map();
  this.pickerActive = false;
  this.endpoint = 'http://127.0.0.1:3211';
  this.tokenPath = path.join(require('os').homedir(), '.ceres-hosts', 'luna-image', 'token');
  this.reused = false;
  this.server = http.createServer((request, response) => { void this.handle(request, response); });
 }
 async start() {
  try { await new Promise((resolve, reject) => {
   this.server.once('error', reject);
   this.server.listen(3211, '127.0.0.1', resolve);
  }); } catch (error) {
   if (error.code !== 'EADDRINUSE') throw error;
   // The owner may still be writing its token after binding the port.
   let lastError;
   for (let attempt = 0; attempt < 20; attempt++) {
    try {
     this.token = await fs.promises.readFile(this.tokenPath, 'utf8');
     const status = await this.control({ operation: 'identify' });
     if (status.application !== 'luna-image' || status.protocol !== 1) throw new Error('Incompatible server on port 3211');
     this.reused = true;
     this.output.appendLine(`[Computer FS] reusing | endpoint=${this.endpoint}`);
     return;
    } catch (failure) { lastError = failure; }
    await new Promise(resolve => setTimeout(resolve, 100));
   }
   throw lastError;
  }
  try {
   this.token = require('crypto').randomBytes(32).toString('hex');
   await fs.promises.mkdir(path.dirname(this.tokenPath), { recursive: true, mode: 0o700 });
   await fs.promises.writeFile(this.tokenPath, this.token, { mode: 0o600 });
  } catch (error) { this.server.close(); throw error; }
  this.endpoint = `http://127.0.0.1:${this.server.address().port}`;
  this.output.appendLine(`[Computer FS] listening | endpoint=${this.endpoint}`);
 }
 control(data) {
  return new Promise((resolve, reject) => {
   const request = http.request(this.endpoint + '/ceres-control', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ceres-Server-Token': this.token },
   }, response => {
    let body = '';
    response.setEncoding('utf8');
    response.on('data', chunk => { body += chunk; if (body.length > 65536) response.destroy(new Error('Oversized server response')); });
    response.on('error', reject);
    response.on('end', () => {
     try {
      if (response.statusCode !== 200) throw new Error(body || `HTTP ${response.statusCode}`);
      resolve(JSON.parse(body));
     } catch (error) { reject(error); }
    });
   });
   request.setTimeout(1500, () => request.destroy(new Error('Luna server timed out')));
   request.on('error', reject);
   request.end(JSON.stringify(data));
  });
 }
 async grantProject(origin, projectPath) {
  if (this.reused) await this.control({ operation: 'grantProject', origin, path: projectPath });
  else this.grants.set(origin, [{ path: projectPath, kind: 'directory' }]);
 }
 dispose() {
  if (this.server.listening) { this.server.closeAllConnections(); this.server.close(); }
  this.grants.clear();
 }


 async canonical(filePath) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new TypeError('An absolute path is required');
  let existing = path.resolve(filePath);
  const tail = [];
  while (true) {
   try { return path.join(await fs.promises.realpath(existing), ...tail); }
   catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(existing);
    if (parent === existing) throw error;
    tail.unshift(path.basename(existing)); existing = parent;
   }
  }
 }
 async requireAccess(origin, filePath) {
  const target = await this.canonical(filePath);
  const permitted = (this.grants.get(origin) || []).some(grant => {
   const relative = path.relative(grant.path, target);
   return relative === '' || (grant.kind === 'directory' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
  });
  if (!permitted) throw new DOMException('Folder access has not been granted', 'NotAllowedError');
  return target;
 }
 async picker(origin, data) {
  if (this.pickerActive) throw new DOMException('A picker is already open', 'InvalidStateError');
  this.pickerActive = true;
  try {
   // User-requested picker only; automatic IDE project grants never activate the window.
   await vscode.commands.executeCommand('workbench.action.focusWindow');
   const options = data.options || {};
   const filters = {};
   for (const type of options.types || []) {
    filters[type.description || 'Files'] = Object.values(type.accept || {}).flat().map(extension => extension.replace(/^\./, ''));
   }
   const directory = ['showDirectoryPicker', 'requestPermission'].includes(data.operation);
   let selected;
   if (data.operation === 'showSaveFilePicker') {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    const defaultUri = root && options.suggestedName ? vscode.Uri.joinPath(root, path.basename(options.suggestedName)) : undefined;
    const uri = await vscode.window.showSaveDialog({ defaultUri, filters, title: `Save file: ${origin}` });
    selected = uri ? [uri] : [];
   } else {
    selected = await vscode.window.showOpenDialog({ canSelectFolders: directory, canSelectFiles: !directory, canSelectMany: !directory && options.multiple === true, filters: directory ? undefined : filters, title: `${directory ? 'Grant folder access' : 'Open files'}: ${origin}` });
   }
   if (!selected?.length) throw new DOMException('Selection cancelled', 'AbortError');
   const files = [];
   for (const uri of selected) files.push({name: path.basename(uri.fsPath), path: await this.canonical(uri.fsPath)});
   if (data.operation === 'requestPermission' && files[0].path !== await this.canonical(data.path)) throw new DOMException('Select the requested folder', 'NotAllowedError');
   let grants = this.grants.get(origin) || [];
   if (directory && data.operation === 'showDirectoryPicker' && !data.multiple) grants = [];
   for (const file of files) {
    if (!grants.some(grant => grant.path === file.path)) grants.push({path: file.path, kind: directory ? 'directory' : 'file'});
   }
   this.grants.set(origin, grants);
   return data.operation === 'showOpenFilePicker' ? {files} : {...files[0], permission: 'granted'};
  } finally { this.pickerActive = false; }
 }
 async handle(request, response) {
  if (request.url === '/ceres-control') {
   const provided = request.headers['x-ceres-server-token'];
   if (request.method !== 'POST' || request.headers.origin || request.headers.host !== '127.0.0.1:3211' ||
       !this.token || typeof provided !== 'string' || !/^[a-f0-9]{64}$/.test(provided) || provided.length !== this.token.length ||
       !require('crypto').timingSafeEqual(Buffer.from(provided), Buffer.from(this.token))) {
    response.writeHead(403); response.end(); return;
   }
   try {
    let body = '';
    for await (const chunk of request) { body += chunk; if (Buffer.byteLength(body) > 65536) throw new Error('Request too large'); }
    const data = JSON.parse(body);
    if (data.operation === 'grantProject') {
     if (typeof data.origin !== 'string' || !/^vscode-webview:\/\/[a-z0-9-]+$/.test(data.origin)) throw new Error('Invalid origin');
     const projectPath = await this.canonical(data.path);
     this.grants.set(data.origin, [{ path: projectPath, kind: 'directory' }]);
    } else if (data.operation !== 'identify') throw new Error('Unknown operation');
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ application: 'luna-image', protocol: 1 }));
   } catch (error) { response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end(error.message); }
   return;
  }
  const origin = request.headers.origin;
  const extensionOrigin = typeof origin === 'string' && /^(?:chrome-extension:\/\/[a-p]{32}|vscode-webview:\/\/[a-z0-9-]+)$/.test(origin);
  if (!extensionOrigin && !allowedOrigins.includes(origin)) { response.writeHead(403); response.end(); return; }
  if (request.headers.host !== `127.0.0.1:${this.server.address().port}`) { response.writeHead(403); response.end(); return; }
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Vary', 'Origin');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Access-Control-Expose-Headers', 'X-File-Last-Modified');
  if (request.method === 'OPTIONS') {
   response.setHeader('Access-Control-Allow-Methods', 'POST, PUT');
   response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
   response.writeHead(204); response.end(); return;
  }
  try {
   const url = new URL(request.url, this.endpoint);
   if (!((request.method === 'POST' && url.pathname === '/fs') || (request.method === 'PUT' && url.pathname === '/fs/file'))) {
    response.writeHead(404); response.end(); return;
   }
   let writePath;
   if (request.method === 'PUT') writePath = await this.requireAccess(origin, url.searchParams.get('path'));
   const parts = [];
   let size = 0;
   for await (const part of request) {
    size += part.length;
    if (request.method === 'POST' && size > 65536) throw new TypeError('Filesystem command is too large');
    parts.push(part);
   }
   const body = Buffer.concat(parts);
   let result = {};
   if (writePath) {
    await this.requireAccess(origin, writePath);
    await vscode.workspace.fs.writeFile(vscode.Uri.file(writePath), body);
   } else {
    const data = JSON.parse(body.toString('utf8'));
    const operation = data.operation;
    if (['showDirectoryPicker', 'showOpenFilePicker', 'showSaveFilePicker', 'requestPermission'].includes(operation)) result = await this.picker(origin, data);
    else if (operation === 'queryPermission') {
     try { await this.requireAccess(origin, data.path); result = {permission: 'granted'}; }
     catch (error) { if (error.name !== 'NotAllowedError') throw error; result = {permission: 'prompt'}; }
    } else if (operation === 'revokePermission') {
     const target = await this.canonical(data.path);
     this.grants.set(origin, (this.grants.get(origin) || []).filter(grant => grant.path !== target));
     result = {permission: 'prompt'};
    } else {
     let target = await this.requireAccess(origin, data.path);
     if (['getDirectoryHandle', 'getFileHandle', 'removeEntry'].includes(operation)) {
      if (typeof data.name !== 'string' || !data.name || /[\\/]/.test(data.name) || ['.', '..'].includes(data.name)) throw new TypeError('A single entry name is required');
      target = await this.requireAccess(origin, path.join(target, data.name));
     }
     const uri = vscode.Uri.file(target);
     switch (operation) {
      case 'entries': {
       const entries = await vscode.workspace.fs.readDirectory(uri);
       result = {entries: entries.map(([name, type]) => ({name, kind: type & vscode.FileType.Directory ? 'directory' : 'file', path: path.join(target, name)}))};
       break;
      }
      case 'getDirectoryHandle':
      case 'getFileHandle': {
       const directory = operation === 'getDirectoryHandle';
       let stat;
       try { stat = await vscode.workspace.fs.stat(uri); }
       catch (error) {
        if (error.code !== 'FileNotFound' || !data.create) throw error;
        if (directory) await vscode.workspace.fs.createDirectory(uri);
        else await vscode.workspace.fs.writeFile(uri, new Uint8Array());
        stat = await vscode.workspace.fs.stat(uri);
       }
       if (!(stat.type & (directory ? vscode.FileType.Directory : vscode.FileType.File))) throw new DOMException('Entry has a different type', 'TypeMismatchError');
       result = {path: target}; break;
      }
      case 'getFile': {
       const stat = await vscode.workspace.fs.stat(uri);
       const bytes = await vscode.workspace.fs.readFile(uri);
       response.setHeader('Content-Type', this.mimeType(target));
       response.setHeader('X-File-Last-Modified', String(stat.mtime));
       response.end(Buffer.from(bytes)); return;
      }
      case 'removeEntry': await vscode.workspace.fs.delete(uri, {recursive: data.recursive === true, useTrash: false}); break;
      default: throw new TypeError('Unknown filesystem operation: ' + operation);
     }
    }
   }
   response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(result));
  } catch (error) {
   const name = error.code === 'FileNotFound' || error.code === 'ENOENT' ? 'NotFoundError' : error.name;
   this.output.appendLine(`[Computer FS] failed | origin=${origin} | error=${name}: ${error.message}`);
   response.writeHead(name === 'NotAllowedError' ? 403 : name === 'NotFoundError' ? 404 : 400, {'Content-Type': 'application/json'});
   response.end(JSON.stringify({errorName: name, error: error.message}));
  }
 }
 mimeType(filePath) {
  const types = {'.txt':'text/plain', '.md':'text/markdown', '.json':'application/json', '.js':'text/javascript', '.html':'text/html', '.css':'text/css', '.pdf':'application/pdf'};
  return types[path.extname(filePath).toLowerCase()] || getImageMimeType(filePath);
 }
}


function activate(context) {
	const provider = new ImageEditorViewProvider(context);
	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
			webviewOptions: { retainContextWhenHidden: true }
		}),
		vscode.commands.registerCommand(ADD_IMAGE_COMMAND, (uri, selectedUris) => provider.handleAddImageToCanvas(uri, selectedUris)),
		provider
	);

	// Reload once after installation so the contributed sidebar view binds cleanly.
	const firstInstallReloadKey = 'luna.firstInstallReloadCompleted';
	const firstInstallReloadCompleted = context.globalState.get(firstInstallReloadKey) === true;
	provider.outputChannel.appendLine(`[FirstInstallReload] completed=${firstInstallReloadCompleted}`);
	if (!firstInstallReloadCompleted) {
		context.globalState.update(firstInstallReloadKey, true).then(() => {
			provider.outputChannel.appendLine('[FirstInstallReload] Installation marker saved, reloading window...');
			return vscode.commands.executeCommand('workbench.action.reloadWindow');
		}).then(() => {
			provider.outputChannel.appendLine('[FirstInstallReload] Reload command completed');
		}).catch((error) => {
			provider.outputChannel.appendLine(`[FirstInstallReload] Reload failed: ${error.message}`);
		});
	} else {
		provider.outputChannel.appendLine('[FirstInstallReload] Reload skipped because the first installation was already handled');
	}
}

function deactivate() {}

module.exports = { activate, deactivate };
