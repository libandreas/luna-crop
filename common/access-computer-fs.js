// Filesystem over HTTP. Loaded by the IDE host.
(() => {
const computerFsMode = document.currentScript.dataset.folderAccess || 'single';
const restoreDesktopFolders = document.currentScript.dataset.restoreFolders === 'true';
const nativeFetch = window.fetch.bind(window);
const endpoint = APP_HOST_ORIGIN;

async function computerFsFetch(url, options) {
 try {
  const response = await nativeFetch(url, options);
  const bytes = await response.arrayBuffer();
  return { response, bytes };
 } catch (error) {
  if (!['TypeError', 'TimeoutError', 'NetworkError'].includes(error.name)) throw error;
  let message = 'Connect your computer. Open the desktop app, then try again.';
  if (window.desktopUrl) {
   const download = document.createElement('a');
   download.href = window.desktopUrl;
   download.target = '_blank';
   download.rel = 'noopener noreferrer';
   download.textContent = 'Download Ceres';
   message += '<br>Not installed yet? ' + download.outerHTML;
  }
  console.error(`[Computer FS] connection-failed | endpoint=${endpoint} | error=${error.message}`);
  if (document.readyState !== 'complete') await new Promise(resolve => window.addEventListener('load', resolve, {once: true}));
  trigger_error(message);
  throw new DOMException(message, 'NetworkError');
 }
}

async function computerFsRequest(operation, data = {}) {
 const { response, bytes } = await computerFsFetch(endpoint + '/fs', {
  method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json'},
  body: JSON.stringify({operation, ...data}),
  signal: AbortSignal.timeout(operation.includes('Picker') || operation === 'requestPermission' ? 300000 : 60000)
 });
 if (!response.ok) {
  const error = JSON.parse(new TextDecoder().decode(bytes));
  throw new DOMException(error.error, error.errorName || 'OperationError');
 }
 if (operation === 'getFile') {
  return {bytes, type: response.headers.get('Content-Type'), lastModified: Number(response.headers.get('X-File-Last-Modified'))};
 }
 return JSON.parse(new TextDecoder().decode(bytes));
}

// Only skip inaccessible children during a scan. Root access checks must still fail.
window.skipDeniedScanEntry = function (path, error) {
 if (error.name !== 'NotAllowedError') return false;
 console.log(`[Computer FS] skipped | path=${path} | ${error.name}: ${error.message} | code=${error.code}`);
 return true;
};

class FileSystemDirectoryHandle {
 constructor(name, path) { this.kind = 'directory'; this.name = name; this._path = path; }
 async *entries() {
  const result = await computerFsRequest('entries', {path: this._path});
  for (const entry of result.entries) {
   yield [entry.name, entry.kind === 'directory' ? new FileSystemDirectoryHandle(entry.name, entry.path) : new FileSystemFileHandle(entry.name, entry.path, entry)];
  }
 }
 async *values() { for await (const [, handle] of this.entries()) yield handle; }
 async getDirectoryHandle(name, options = {}) {
  const result = await computerFsRequest('getDirectoryHandle', {path: this._path, name, create: options.create === true});
  return new FileSystemDirectoryHandle(name, result.path);
 }
 async getFileHandle(name, options = {}) {
  const result = await computerFsRequest('getFileHandle', {path: this._path, name, create: options.create === true});
  return new FileSystemFileHandle(name, result.path);
 }
 async removeEntry(name, options = {}) { await computerFsRequest('removeEntry', {path: this._path, name, recursive: options.recursive === true}); }
 async queryPermission() { return (await computerFsRequest('queryPermission', {path: this._path})).permission; }
 async requestPermission() { return (await computerFsRequest('requestPermission', {path: this._path})).permission; }
 async isSameEntry(other) { return this.kind === other?.kind && this._path === other._path; }
}
class FileSystemFileHandle {
 constructor(name, path, metadata) {
  this.kind = 'file'; this.name = name; this._path = path;
  this.size = metadata?.size;
  this.lastModified = metadata?.lastModified;
 }
 async getFile() {
  const result = await computerFsRequest('getFile', {path: this._path});
  return new File([result.bytes], this.name, {type: result.type, lastModified: result.lastModified});
 }
 async createWritable(options = {}) {
  return new FileSystemWritableFileStream(this._path, options.keepExistingData ? await this.getFile() : new Blob());
 }
 async queryPermission() { return (await computerFsRequest('queryPermission', {path: this._path})).permission; }
 async requestPermission() { return (await computerFsRequest('requestPermission', {path: this._path})).permission; }
 async isSameEntry(other) { return this.kind === other?.kind && this._path === other._path; }
}
class FileSystemWritableFileStream {
 constructor(path, content) { this._path = path; this._content = content; this._position = 0; this._closed = false; }
 async write(data) {
  if (this._closed) throw new DOMException('Writer is closed', 'InvalidStateError');
  if (data && typeof data === 'object' && !(data instanceof Blob) && !(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) {
   if (data.type === 'seek') return this.seek(data.position);
   if (data.type === 'truncate') return this.truncate(data.size);
   if (data.type !== 'write') throw new TypeError('Unsupported write operation');
   if (data.position !== undefined) await this.seek(data.position);
   data = data.data;
  }
  if (typeof data !== 'string' && !(data instanceof Blob) && !(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) throw new TypeError('Unsupported file data');
  const part = new Blob([data]);
  const padding = Math.max(0, this._position - this._content.size);
  this._content = new Blob([this._content.slice(0, this._position), new Uint8Array(padding), part, this._content.slice(this._position + part.size)]);
  this._position += part.size;
 }
 async seek(position) {
  if (this._closed) throw new DOMException('Writer is closed', 'InvalidStateError');
  if (!Number.isSafeInteger(position) || position < 0) throw new TypeError('Invalid write position');
  this._position = position;
 }
 async truncate(size) {
  if (this._closed) throw new DOMException('Writer is closed', 'InvalidStateError');
  if (!Number.isSafeInteger(size) || size < 0) throw new TypeError('Invalid file size');
  this._content = new Blob([this._content.slice(0, size), new Uint8Array(Math.max(0, size - this._content.size))]);
  this._position = Math.min(this._position, size);
 }
 async close() {
  if (this._closed) throw new DOMException('Writer is closed', 'InvalidStateError');
  this._closed = true;
  const { response, bytes } = await computerFsFetch(endpoint + '/fs/file?path=' + encodeURIComponent(this._path), {
   method: 'PUT', credentials: 'omit', headers: {'Content-Type': 'application/octet-stream'}, body: this._content, signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) { const error = JSON.parse(new TextDecoder().decode(bytes)); throw new DOMException(error.error, error.errorName || 'OperationError'); }
  this._content = new Blob();
 }
 async abort() { this._closed = true; this._content = new Blob(); }
}
window.FileSystemDirectoryHandle = FileSystemDirectoryHandle;
window.FileSystemFileHandle = FileSystemFileHandle;
window.FileSystemWritableFileStream = FileSystemWritableFileStream;
window.revealDesktopFile = path => computerFsRequest('revealFile', {path});
if (document.currentScript.dataset.viewer === 'true') return;
window.getDirectoryHandlesFromPath = async (path, name) => {
 const {entries, errors} = await computerFsRequest('getDirectoryHandleFromPath', {path, name});
 return {handles: entries.map(entry => new FileSystemDirectoryHandle(entry.name, entry.path)), errors};
};
window.showDirectoryPicker = async () => {
 const selected = await computerFsRequest('showDirectoryPicker', {multiple: computerFsMode === 'multiple'});
 return new FileSystemDirectoryHandle(selected.name, selected.path);
};
window.showOpenFilePicker = async (options = {}) => {
 const result = await computerFsRequest('showOpenFilePicker', {options});
 for (const message of result.errors || []) trigger_error(message);
 return result.files.map(file => new FileSystemFileHandle(file.name, file.path));
};
window.showSaveFilePicker = async (options = {}) => {
 const file = await computerFsRequest('showSaveFilePicker', {options});
 return new FileSystemFileHandle(file.name, file.path);
};
window.createComputerFileHandle = (name, path) => new FileSystemFileHandle(name, path);
async function saveDirectoryHandles() {
 localStorage.setItem(ACTIVE_DIRECTORY_HANDLE_KEY, JSON.stringify(window.accessDirectories.map(({id, handle, source}) => ({id, name: handle.name, path: handle._path, source}))));
 return true;
}
async function getSavedDirectoryHandle() {
 return JSON.parse(localStorage.getItem(ACTIVE_DIRECTORY_HANDLE_KEY) || '[]').map(item => ({id:item.id, source:item.source, handle:new FileSystemDirectoryHandle(item.name, item.path)}));
}
async function deleteSavedDirectoryHandle() { localStorage.removeItem(ACTIVE_DIRECTORY_HANDLE_KEY); return true; }
// Track picker state on window to avoid global name collisions with other scripts
window.accessDirectoryPickerActive = false;
window.persistentDirectoryPermissionGranted = false;
window.storedDirectoryHandle = null;
window.folderAccessNotice = null;
window.folderAccessPermissionCheckActive = false;
window.accessDirectories = [];
const MULTIPLE_FOLDER_ACCESS = computerFsMode === 'multiple';
let notifiedDirectoryHandle = null;

const FOLDER_ACCESS_DATABASE_NAME = 'ceres-folder-access';
const FOLDER_ACCESS_STORE_NAME = 'directory-handles';
const LEGACY_ACTIVE_DIRECTORY_HANDLE_KEY = 'active-project';
const FOLDER_ACCESS_NAMESPACE = String(window.folderAccessNamespace || window.location.pathname || 'default');
const ACTIVE_DIRECTORY_HANDLE_KEY = `computer-projects:${FOLDER_ACCESS_NAMESPACE}`;

async function activateDirectoryHandle(input, source, errors) {
	const handles = Array.isArray(input) ? input : [input];
	const added = [];
	let directoryHandle;
	for (const handle of handles) {
		try {
			await handle.values().next();
		} catch (error) {
			if (!source && !errors) throw error;
			if (errors) {
				if (!source || error.name !== 'NotFoundError') errors.push(`${handle._path}: ${error.name}: ${error.message}`);
			} else {
				trigger_error(`${error.name}: ${error.message}`);
			}
			if (!window.accessDirectories.some(item => item.handle._path === handle._path)) {
				await computerFsRequest('revokePermission', { path: handle._path }).catch(err => trigger_error(err.message));
			}
			continue;
		}
		let directory;
		if (MULTIPLE_FOLDER_ACCESS) {
			directory = window.accessDirectories.find(item => item.handle._path === handle._path);
		}
		if (!directory) {
			directory = { id: crypto.randomUUID() };
			window.accessDirectories.push(directory);
			added.push(directory);
		}
		directory.handle = handle;
		if (source) directory.source = source;
		directory.granted = true;
		if (!MULTIPLE_FOLDER_ACCESS) window.accessDirectories = [directory];
		directoryHandle = handle;
	}
	if (!directoryHandle) return false;
	let handleSaved;
	try {
		handleSaved = await saveDirectoryHandles();
	} catch (error) {
		// A failed local save must not leave new desktop folders granted
		// without a corresponding entry in the user's revoke list.
		if (MULTIPLE_FOLDER_ACCESS) {
			for (const item of added) {
				try {
					await computerFsRequest('revokePermission', { path: item.handle._path });
					window.accessDirectories = window.accessDirectories.filter(current => current !== item);
				} catch (revokeError) {
					trigger_error(`${revokeError.name}: ${revokeError.message}`);
				}
			}
			updateFolderAccessButton();
		}
		throw error;
	}
	window.persistentDirectoryHandle = directoryHandle;
	window.storedDirectoryHandle = directoryHandle;
	window.persistentDirectoryPermissionGranted = true;
	window.folderAccessNotice?.remove();
	window.folderAccessNotice = null;

	if (typeof recoverActiveChatSessionAfterFilesystemAccess === 'function') {
		await recoverActiveChatSessionAfterFilesystemAccess();
	}
	if (typeof reloadChatFromStorage === 'function') {
		await reloadChatFromStorage();
	}
	if (typeof reloadUserInputFromStorage === 'function') {
		await reloadUserInputFromStorage();
	}

	updateFolderAccessButton();
	notifyOtherWindowsOfFileSystemAccess(directoryHandle.name);
	document.dispatchEvent(new CustomEvent('chat-done-by-fs', {
		detail: { source: 'filesystem-access-granted' }
	}));

	return handleSaved;
}

async function restoreSavedDirectoryAccess() {
	const saved = await getSavedDirectoryHandle();
	window.accessDirectories = saved ? (Array.isArray(saved) ? saved : [{ id: crypto.randomUUID(), handle: saved }]) : [];
	const reduceToSingleFolder = !MULTIPLE_FOLDER_ACCESS && window.accessDirectories.length > 1;
	if (reduceToSingleFolder) window.accessDirectories = window.accessDirectories.slice(-1);
	for (const directory of window.accessDirectories) {
		directory.granted = false;
		try {
			if (await directory.handle.queryPermission() !== 'granted') continue;
			if (!restoreDesktopFolders) await directory.handle.values().next();
			directory.granted = true;
		} catch (error) {
			console.error(`[Folder Access] restore-failed | folder=${JSON.stringify(directory.handle.name)} | error=${error.message}`);
		}
	}
	if (saved && (!Array.isArray(saved) || reduceToSingleFolder)) await saveDirectoryHandles();
	updateFolderAccessButton();
	return window.accessDirectories.some(directory => directory.granted);
}

window.folderAccessRecoveryPromise = restoreDesktopFolders
	? restoreSavedDirectoryAccess().catch(error => {
		trigger_error(`${error.name}: ${error.message}`);
		return false;
	})
	: Promise.resolve(false);

function trigger_notice_for_access() {
	if (restoreDesktopFolders) return;
	if (document.readyState !== 'complete') return;
	const directory = window.accessDirectories.find(item => !item.granted);
	if (!directory || window.folderAccessNotice?.dataset.folderId === directory.id) return;
	window.folderAccessNotice?.remove();
	const notice = document.createElement('div');
	notice.className = 'erh-notification erh-warning trigger-warning';
	notice.dataset.folderId = directory.id;
	notice.innerHTML = '<span class="erh-message"><strong>Folder access could not be restored. Click <a href="#" style="text-decoration:underline">here</a> to continue access.</strong></span><span class="erh-close" title="Close">×</span>';
	notice.querySelector('a').addEventListener('click', event => {
		event.preventDefault();
		requestSavedDirectoryPermission(directory.id).catch(error => trigger_error(error));
	});
	notice.querySelector('.erh-close').addEventListener('click', () => notice.remove());
	window.folderAccessNotice = notice;
	document.body.prepend(notice);
}

async function requestSavedDirectoryPermission(folderId) {
	const directory = window.accessDirectories.find(item => item.id === folderId && !item.granted);
	const directoryHandle = directory?.handle;
	if (!directoryHandle || window.accessDirectoryPickerActive) return;

	window.accessDirectoryPickerActive = true;
	try {
		await directoryHandle.requestPermission();
	} catch (error) {
		directory.granted = false;
		console.error(`[Folder Access] Failed to request saved folder permission: ${error.name}: ${error.message}`);
		trigger_notice_for_access();
	} finally {
		window.accessDirectoryPickerActive = false;
		await refreshFolderAccessPermission();
		if (directory.granted) {
			const handlesSaved = await activateDirectoryHandle(directoryHandle);
			if (!handlesSaved) trigger_notice('Folder permissions could not be saved for the next visit.');
		}
	}
}

/**
 * Requests directory permission and stores the handle in IndexedDB without creating an attachment.
 */
async function handleFolderSelectionWithPermissions() {
	if (!window.showDirectoryPicker) {
		const message = 'Browser does not support File System Access API for folder access.';
		if (typeof trigger_error === 'function') trigger_error(message);
		else console.error(`[Folder Access] ${message}`);
		return;
	}

	// Prevent multiple simultaneous directory picker calls
	if (window.accessDirectoryPickerActive) {
		const message = 'Directory picker is already active. Please wait for the current operation to complete.';
		if (typeof trigger_error === 'function') trigger_error(message);
		else console.error(`[Folder Access] ${message}`);
		return;
	}

	window.accessDirectoryPickerActive = true;

	try {
		// Always show the directory picker to select a new folder
		console.log(`[Folder Access] picker-opening | userActivation=${navigator.userActivation?.isActive}`);
		const directoryHandle = await window.showDirectoryPicker();

		// Request permission for this specific directory
		const permissionStatus = await directoryHandle.queryPermission();
		console.log(`[Folder Access] picker-selected | folder=${JSON.stringify(directoryHandle.name)} | permission=${permissionStatus}`);
		if (permissionStatus !== 'granted') {
			if (await directoryHandle.requestPermission() !== 'granted') {
				const message = 'Folder access permission was denied. You can try again if you want to grant access.';
				trigger_notice(message);
				return;
			}
		}

		const handleSaved = await activateDirectoryHandle(directoryHandle);
		if (!handleSaved) {
			const message = 'Folder access was granted, but it could not be saved for the next visit.';
			trigger_notice(message);
		}

	} catch (err) {
		console.log(`[Folder Access] picker-ended | error=${err.name} | message=${err.message}`);
		if (err.name !== 'AbortError') {
			console.error(`[Folder Access] Failed to select folder: ${err.name}: ${err.message}`);
			if (err.name !== 'NetworkError') trigger_notice('Folder selection failed. Please click the folder button to try again.');
		}
	} finally {
		// Always reset the flag when the operation completes
		window.accessDirectoryPickerActive = false;
	}
}

// Notify other windows about filesystem access
function notifyOtherWindowsOfFileSystemAccess(folderName) {
	try {

		const message = {
			type: 'filesystem-access-granted',
			namespace: FOLDER_ACCESS_NAMESPACE,
			folderName: folderName,
			timestamp: Date.now(),
			source: 'main-chat-interface'
		};

		// Broadcast to all windows from same origin using BroadcastChannel
		if (typeof BroadcastChannel !== 'undefined') {
			const channel = new BroadcastChannel('filesystem-access');
			channel.postMessage(message);
			channel.close();
		}

	} catch (error) {
		console.error(`${error.message}`);
	}
}

/**
 * Lists all file paths within a given directory handle, up to a limit.
 * Uses multiple approaches to ensure files are found.
 * @param {FileSystemDirectoryHandle} directoryHandle - The handle to the directory.
 * @param {number} limit - The maximum number of file paths to return.
 * @returns {Promise<string[]>} A promise that resolves to an array of relative file paths.
 */
async function listAllFilesFromDirectoryHandle(directoryHandle, limit = 700) {

	const collectedItems = [];
	let itemCount = 0;

	try {
		for await (const entry of directoryHandle.values()) {
			if (itemCount >= limit) {
				break;
			}

			if (entry.kind === 'file') {
				if (!isSupportedFilesWhirlpool(entry)) continue;
				try {
					const fileDetails = await getFileDetails(entry);
					collectedItems.push(fileDetails);
					itemCount++;
				} catch (error) {
					console.error(`${error.message}`);
					collectedItems.push({ name: entry.name, kind: 'file', error: error.message });
					itemCount++;
				}
			} else if (entry.kind === 'directory') {
				collectedItems.push({ name: entry.name, kind: 'directory' });
				itemCount++;
			}
		}

		if (itemCount === 0) {
			// For consistency, return an array of objects, even for messages.
			// The message will be handled by createFolderAttachmentTag if the overall status is error.
			return [{
				name: `${directoryHandle.name} (directory is empty or access limited)`,
				kind: 'info' // Custom kind to differentiate from actual files/dirs
			}];
		}

		return collectedItems;

	} catch (error) {
		console.error(`${error.message}`); // Use console.error
		// Return an error message formatted as if it were a single item for consistency
		return [{ name: `${error.message}`, kind: 'error' }];
	}
}

/**
 * Performs a full recursive scan of a directory, skipping common third-party directories.
 * @param {FileSystemDirectoryHandle} directoryHandle - The directory to scan.
 * @param {number} limit - Maximum number of files to return.
 * @returns {Promise<string[]>} Array of file paths.
 */
async function fullDirectoryScan(directoryHandle, limit) {
	const allPaths = [];
	let count = 0;

	// Load excluded directories from hardcoded patterns
	const directoriesToSkip = typeof getExcludedDirectories === 'function' ? getExcludedDirectories() : [];

	async function collectPaths(currentHandle, pathPrefix) {
		if (count >= limit) return;

		try {
			for await (const entry of currentHandle.values()) {
				if (count >= limit) break;

				const entryPath = pathPrefix + entry.name;

				if (entry.kind === 'file') {
					if (!isSupportedFilesWhirlpool(entry)) continue;
					allPaths.push(entryPath);
					count++;
					if (count >= limit) break;
				} else if (entry.kind === 'directory') {

					// Skip directories that are in the exclusion list
					const dirName = entry.name.toLowerCase();
					if (directoriesToSkip.some(skipDir => dirName === skipDir.toLowerCase())) {
						continue;
					}

					await collectPaths(entry, entryPath + '/');
				}
			}
		} catch (error) {
			console.error(`${error.message}`);
		}
	}

	try {
		await collectPaths(directoryHandle, '');

		// If we still didn't find any files, return the directory name as a placeholder
		if (allPaths.length === 0) {
			return [`${directoryHandle.name}/`];
		}

		return allPaths;
	} catch (error) {
		console.error(`${error.message}`);
		return [`${directoryHandle.name}/`]; // Return directory name as fallback
	}
}

/**
 * Helper function to get EXIF data.
 * This is a placeholder assuming getExifDataJs is available globally or can be imported/defined.
 * For this example, we'll assume it's available.
 * async function getExifDataJs(file) { ... }
 */

/**
 * Gathers detailed information for a given file entry.
 * @param {FileSystemFileHandle} fileEntry - The file entry handle.
 * @returns {Promise<object>} A promise that resolves to an object with file details.
 */
async function getFileDetails(fileEntry) {
	const file = await fileEntry.getFile();
	const details = {
		name: file.name,
		kind: 'file',
		size: file.size,
		mimeType: file.type || 'unknown/unknown',
		path: fileEntry.name // Using entry name as path relative to the selected folder
	};

	try {
		if (details.mimeType.startsWith('image/')) {
			// Get dimensions
			const image = new Image();
			const objectURL = URL.createObjectURL(file);
			await new Promise((resolve, reject) => {
				image.onload = () => {
					details.dimensions = { width: image.width, height: image.height };
					URL.revokeObjectURL(objectURL);
					resolve();
				};
				image.onerror = () => {
					URL.revokeObjectURL(objectURL);
					reject(new Error('Could not load image to get dimensions.'));
				};
				image.src = objectURL;
			});

			// Get EXIF data
			if (typeof getExifDataJs === 'function') {
				try {
					details.exif = await getExifDataJs(file);
				} catch (exifError) {
					console.error(`${exifError.message}`);
					details.exif = 'Error reading EXIF data.';
				}
			} else {
				details.exif = 'EXIF.js library not available.';
			}
		} else if (details.mimeType.startsWith('text/') ||
			['application/json', 'application/xml', 'application/javascript', 'application/typescript'].includes(details.mimeType)) {
			// Get line count
			try {
				const textContent = await file.text();
				details.lineCount = textContent.split('\\n').length;
			} catch (textError) {
				console.error(`${textError.message}`);
				details.lineCount = 'Error reading file.';
			}
		}
	} catch (error) {
		console.error(`${error.message}`);
		details.error = error.message;
	}
	return details;
}

/**
 * Gathers detailed information for a given FileSystemFileEntry (from directory drop).
 * @param {FileSystemFileEntry} fileSystemFileEntry - The file entry.
 * @returns {Promise<object>} A promise that resolves to an object with file details.
 */
async function getFileDetailsFromEntry(fileSystemFileEntry) {
	return new Promise((resolve, reject) => {
		fileSystemFileEntry.file(async (file) => { // file is a File object
			const details = {
				name: file.name,
				kind: 'file',
				size: file.size,
				mimeType: file.type || 'unknown/unknown',
				// path: fileSystemFileEntry.fullPath, // fullPath might be available but not consistently used here
			};

			try {
				if (details.mimeType.startsWith('image/')) {
					const image = new Image();
					const objectURL = URL.createObjectURL(file);
					await new Promise((res, rej) => {
						image.onload = () => {
							details.dimensions = { width: image.width, height: image.height };
							URL.revokeObjectURL(objectURL);
							res();
						};
						image.onerror = () => {
							URL.revokeObjectURL(objectURL);
							rej(new Error('Could not load image to get dimensions.'));
						};
						image.src = objectURL;
					});

					if (typeof getExifDataJs === 'function') { // Assumes getExifDataJs is global
						try {
							details.exif = await getExifDataJs(file);
						} catch (exifError) {
							console.error('[Folder Access] Failed to extract EXIF metadata:', exifError);
							details.exif = 'Error reading EXIF data.';
						}
					} else {
						details.exif = 'EXIF.js library not available.';
					}
				} else if (details.mimeType.startsWith('text/') ||
					['application/json', 'application/xml', 'application/javascript', 'application/typescript'].includes(details.mimeType)) {
					try {
						const textContent = await file.text();
						details.lineCount = textContent.split('\\n').length;
					} catch (textError) {
						console.error('[Folder Access] Failed to extract text content:', textError);
						details.lineCount = 'Error reading file.';
					}
				}
				resolve(details);
			} catch (error) {
				console.error('[Folder Access] Failed while indexing entry:', error.message || error);
				details.error = error.message;
				resolve(details); // Resolve with error in details
			}
		}, (err) => {
			console.error(`${err.message}`);
			reject(err);
		});
	});
}

/**
 * Lists files and folders from a FileSystemDirectoryEntry (from directory drop).
 * @param {FileSystemDirectoryEntry} directoryEntry - The directory entry.
 * @param {number} limit - The maximum number of items to return.
 * @returns {Promise<Array<object>>} A promise that resolves to an array of item details.
 */
async function listFilesAndFoldersFromDirectoryEntry(directoryEntry, limit = 700) {
	const collectedItems = [];
	let itemCount = 0;

	return new Promise((resolve, reject) => {
		const reader = directoryEntry.createReader();
		const readEntriesRecursive = () => {
			reader.readEntries(async (entries) => {
				if (entries.length === 0) {
					if (itemCount === 0) { // If no entries were ever found
						collectedItems.push({
							name: `${directoryEntry.name} (directory is empty or access limited)`,
							kind: 'info'
						});
					}
					resolve(collectedItems);
					return;
				}

				for (const entry of entries) {
					if (itemCount >= limit) break;
					if (entry.isFile) {
						if (!isSupportedFilesWhirlpool(entry)) continue;
						try {
							const fileDetails = await getFileDetailsFromEntry(entry);
							collectedItems.push(fileDetails);
						} catch (error) {
							console.error(`${error.message}`);
							collectedItems.push({ name: entry.name, kind: 'file', error: error.message });
						}
					} else if (entry.isDirectory) {
						collectedItems.push({ name: entry.name, kind: 'directory' });
					}
					itemCount++;
					if (itemCount >= limit) break;
				}

				if (itemCount < limit && entries.length > 0) {
					readEntriesRecursive(); // Read more entries
				} else {
					if (itemCount === 0 && collectedItems.length === 0) { // Final check if still empty
						collectedItems.push({
							name: `${directoryEntry.name} (directory is empty or access limited)`,
							kind: 'info'
						});
					}
					resolve(collectedItems);
				}
			}, (error) => {
				console.error(`${error.message}`);
				// For consistency, return an error object in the array
				resolve([{ name: error.message, kind: 'error' }]);
			});
		};
		readEntriesRecursive();
	});
}

/**
 * Utility functions for managing folder access in localStorage
 */

/**
 * Get the saved folders and their current permission state.
 * @returns {Array} Array of folder access info objects
 */
function getFolderAccessList() {
	return window.accessDirectories.map(({ id, handle, granted }) => ({ id, name: handle.name, granted }));
}

/**
 * Forget one saved folder by its ID.
 */
async function removeFolderAccess(id) {
	try {
		const selected = window.accessDirectories.find(directory => directory.id === id);
		if (!selected) return false;
		const group = selected.source ? window.accessDirectories.filter(item => item.source === selected.source) : [selected];
		const removed = new Set();
		for (const item of group) {
			try {
				await computerFsRequest('revokePermission', { path: item.handle._path });
				removed.add(item.id);
			} catch (error) {
				trigger_error(`${error.name}: ${error.message}`);
			}
		}
		window.accessDirectories = window.accessDirectories.filter(directory => !removed.has(directory.id));
		if (!await saveDirectoryHandles()) trigger_notice('The folder removal could not be saved.');
		updateFolderAccessButton();
		notifyOtherWindowsOfFileSystemAccess('');
		return removed.size === group.length;
	} catch (error) {
		console.error(`[Folder Access] remove-failed | id=${id} | error=${error.message}`);
		return false;
	}
}

/**
 * Check if a folder has granted access
 * @param {string} id - ID of the folder to check
 * @returns {boolean} True if access is granted
 */
function hasFolderAccess(id) {
	return window.accessDirectories.some(directory => directory.id === id && directory.granted);
}

/**
 * Clear all folder access entries from localStorage
 */
async function clearAllFolderAccess() {
	try {
		for (const directory of window.accessDirectories) await computerFsRequest('revokePermission', { path: directory.handle._path });
		window.accessDirectories = [];
		localStorage.removeItem('folderAccessList');
		await deleteSavedDirectoryHandle();
		window.persistentDirectoryHandle = null;
		window.storedDirectoryHandle = null;
		window.persistentDirectoryPermissionGranted = false;
		if (typeof updateFolderAccessButton === 'function') {
			updateFolderAccessButton();
		}
		notifyOtherWindowsOfFileSystemAccess('');

		return true;
	} catch (error) {
		console.error('Error clearing folder access from localStorage');
		return false;
	}
}

/**
 * Display the current folder access list in console for debugging
 */
function showFolderAccessList() {
	const accessList = getFolderAccessList();
	console.log(`[Folder Access] folders=${JSON.stringify(accessList)}`);
	return accessList;
}

// Expose folder access management functions globally for console debugging
window.folderAccess = {
	list: showFolderAccessList,
	add: activateDirectoryHandle,
	remove: removeFolderAccess,
	clear: clearAllFolderAccess,
	has: hasFolderAccess
};

/**
 * Update filesystem notice visibility based on permission state
 */
function updateFilesystemNotice() {
	const filesystemNotice = document.getElementById('filesystem-notice');
	if (!filesystemNotice) return;

	const hasActivePermission = window.persistentDirectoryHandle && window.persistentDirectoryPermissionGranted === true;

	if (hasActivePermission) {
		// Hide filesystem notice when permission is granted
		filesystemNotice.style.display = 'none';
	} else {
		// Show filesystem notice when no permission
		filesystemNotice.style.display = 'block';
	}
}

/**
 * Update the folder access button state and filesystem notice visibility based on current folder access
 */
function updateFolderAccessButton() {
	window.persistentDirectoryHandle = window.accessDirectories.find(directory => directory.granted)?.handle || null;
	window.storedDirectoryHandle = window.accessDirectories[0]?.handle || null;
	window.persistentDirectoryPermissionGranted = Boolean(window.persistentDirectoryHandle);
	window.vscodeFileSystemReady = window.persistentDirectoryHandle ? Promise.resolve(window.persistentDirectoryHandle) : null;
	if (notifiedDirectoryHandle !== window.persistentDirectoryHandle) {
		const previousHandle = notifiedDirectoryHandle;
		notifiedDirectoryHandle = window.persistentDirectoryHandle;
		if (previousHandle) document.dispatchEvent(new CustomEvent('filesystem-access-revoked', {
			detail: { handle: previousHandle, folderName: previousHandle.name }
		}));
		if (notifiedDirectoryHandle) document.dispatchEvent(new CustomEvent('filesystem-access-granted', {
			detail: { handle: notifiedDirectoryHandle, folderName: notifiedDirectoryHandle.name }
		}));
	}
	document.dispatchEvent(new Event('project-access-state-changed'));
	if (!window.accessDirectories.some(directory => !directory.granted)) {
		window.folderAccessNotice?.remove();
		window.folderAccessNotice = null;
	} else {
		trigger_notice_for_access();
	}
	if (!window.storedDirectoryHandle) {
		window.folderAccessNotice?.remove();
		window.folderAccessNotice = null;
	}

	const folderButton = document.getElementById('send-attachment-folder');

	if (!folderButton) return;

	const hasActivePermission = window.persistentDirectoryHandle && window.persistentDirectoryPermissionGranted === true;

	if (hasActivePermission) {
		// Has folder access - update to "on" state
		folderButton.classList.remove('off');
		folderButton.classList.add('on');
		folderButton.title = `Folder access granted: ${window.persistentDirectoryHandle.name}`;
	} else {
		// No folder access - keep "off" state
		folderButton.classList.remove('on');
		folderButton.classList.add('off');
		folderButton.title = 'Grant folder access';
	}

	// Update filesystem notice when folder access changes.
	updateFilesystemNotice();
}

async function refreshFolderAccessPermission() {
	if (window.accessDirectoryPickerActive || window.folderAccessPermissionCheckActive) return false;
	window.folderAccessPermissionCheckActive = true;
	try {
		await window.folderAccessRecoveryPromise;
		for (const directory of window.accessDirectories) {
			try {
				directory.granted = await directory.handle.queryPermission() === 'granted';
				if (directory.granted) await directory.handle.values().next();
			} catch (error) {
				directory.granted = false;
				console.error(`[Folder Access] permission-check-failed | folder=${JSON.stringify(directory.handle.name)} | error=${error.message}`);
			}
		}
		return window.accessDirectories.some(directory => directory.granted);
	} finally {
		window.folderAccessPermissionCheckActive = false;
		updateFolderAccessButton();
	}
}

/**
 * Handle folder access button click with state management
 */
async function handleFolderAccessButtonClick(event) {
	event.preventDefault();
	await handleFolderSelectionWithPermissions();
	updateFolderAccessButton();
}

/**
 * Setup folder access button functionality
 */
function setupFolderAccessButtonManagement() {

	const folderButton = document.getElementById('send-attachment-folder');
	if (folderButton && folderButton.dataset.folderAccessBound !== 'true') {
		folderButton.addEventListener('click', handleFolderAccessButtonClick);
		folderButton.dataset.folderAccessBound = 'true';
	}
}

/**
 * Initialize folder access button state based on current permissions
 */
function initializeFolderAccessButton() {

	// Update the UI without contacting the host.
	updateFolderAccessButton();
}

// Initialize on document load
window.addEventListener("load", async function () {
	const computerAccessScreen = document.getElementById('computer-access-screen');
	if (computerAccessScreen) {
		const download = document.getElementById('computer-access-download');
		download.parentElement.parentElement.hidden = !window.desktopUrl;
		if (window.desktopUrl) download.href = window.desktopUrl;
		document.getElementById('close-computer-access-screen').addEventListener('click', () => {
			computerAccessScreen.style.display = 'none';
		});
		computerAccessScreen.addEventListener('keydown', event => {
			if (event.key === 'Escape') computerAccessScreen.style.display = 'none';
		});
	}


	await window.folderAccessRecoveryPromise;

	initializeFolderAccessButton();
	setupFolderAccessButtonManagement();
	setupFileSystemAccessMessageListener(); // Add message listener for filesystem access updates
	if (!window.persistentDirectoryPermissionGranted) trigger_notice_for_access();
});


// Setup message listener for filesystem access notifications
function setupFileSystemAccessMessageListener() {

	async function handleFilesystemAccessMessage(eventData, source) {
		if (!eventData || eventData.namespace !== FOLDER_ACCESS_NAMESPACE) return;

		// Handle filesystem access granted
		if (eventData.type === 'filesystem-access-granted') {
			const accessRestored = await restoreSavedDirectoryAccess();
			if (!accessRestored) {
				updateFolderAccessButton();
				trigger_notice_for_access();
				return;
			}

			// Update the folder access button state
			updateFolderAccessButton();

			// Dispatch filesystem-access-granted event for papaki.js and other components
			document.dispatchEvent(new CustomEvent('filesystem-access-granted', {
				detail: {
					folderName: eventData.folderName,
					handle: window.persistentDirectoryHandle,
					source: source
				}
			}));

			// Trigger chat-done-by-fs event with source information to update UI capabilities
			// Use a small delay to ensure all other updates are processed first
			setTimeout(() => {
				document.dispatchEvent(new CustomEvent('chat-done-by-fs', {
					detail: { source: `filesystem-access-${source}` }
				}));
			}, 100);
		}

	}

	// Listen for postMessage notifications from other same-origin pages
	window.addEventListener('message', function (event) {
		if (event.origin !== window.location.origin) {
			return;
		}
		handleFilesystemAccessMessage(event.data, 'postmessage');
	});

	// Listen for BroadcastChannel messages as well
	if (typeof BroadcastChannel !== 'undefined') {
		const channel = new BroadcastChannel('filesystem-access');
		channel.addEventListener('message', function (event) {
			handleFilesystemAccessMessage(event.data, 'broadcast');
		});
	}
}

// Update button state after any folder access changes
document.addEventListener('chat-done-by-fs', function () {
	updateFolderAccessButton();
	setupFolderAccessButtonManagement();
});

Object.assign(window, { activateDirectoryHandle, restoreSavedDirectoryAccess, trigger_notice_for_access, requestSavedDirectoryPermission, handleFolderSelectionWithPermissions, notifyOtherWindowsOfFileSystemAccess, listAllFilesFromDirectoryHandle, fullDirectoryScan, getFileDetails, getFileDetailsFromEntry, listFilesAndFoldersFromDirectoryEntry, getFolderAccessList, removeFolderAccess, hasFolderAccess, clearAllFolderAccess, showFolderAccessList, updateFilesystemNotice, updateFolderAccessButton, refreshFolderAccessPermission, handleFolderAccessButtonClick, setupFolderAccessButtonManagement, initializeFolderAccessButton, setupFileSystemAccessMessageListener });
window.vscodeFileSystemReady = null;
})();
