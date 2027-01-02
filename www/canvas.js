// Global variables
let currentImage = null;
let vscodeApi = null; // Store VS Code API instance
let lastOperation = null; // Track last operation for undo/redo logic
const validCanvasFormats = new Set(['png', 'jpeg', 'webp']);
const CANVAS_OVERLAY_IMAGES_STORAGE_KEY = '.skia/overlay-images.txt';
let canvasOverlayImagesEnabled = false;
let canvasOverlayImagesReady = null;
let canvasImagePickupInProgress = false;
let canvasImagePickupRequested = false;
const completedLunaCaptureIds = new Set();

function getSelectedCanvasFormat() {
	const storedFormat = localStorage.getItem('ufo-canvas-selected-format');
	if (validCanvasFormats.has(storedFormat)) {
		return storedFormat;
	}

	localStorage.setItem('ufo-canvas-selected-format', 'png');
	return 'png';
}

function getExtensionForCanvasFormat(format = getSelectedCanvasFormat()) {
	switch (format) {
		case 'png':
			return '.png';
		case 'jpeg':
			return '.jpg';
		case 'webp':
		default:
			return '.webp';
	}
}

function getCanvasFormatFromFilename(filename) {
	if (!filename || typeof filename !== 'string') {
		return null;
	}

	const normalizedFilename = filename.toLowerCase();
	if (normalizedFilename.endsWith('.png')) {
		return 'png';
	}
	if (normalizedFilename.endsWith('.jpg') || normalizedFilename.endsWith('.jpeg')) {
		return 'jpeg';
	}
	if (normalizedFilename.endsWith('.webp')) {
		return 'webp';
	}

	return null;
}

function cropCanvas(canvas, box) {
	const context = canvas.getContext('2d');
	const width = Math.round(box.width);
	const height = Math.round(box.height);
	const pixels = context.getImageData(Math.round(box.x), Math.round(box.y), width, height);
	canvas.width = width;
	canvas.height = height;
	context.putImageData(pixels, 0, 0);
}

async function convertToPNG(canvas) {
	return canvas.toDataURL('image/png');
}

async function convertToJPEG(canvas, quality) {
	// JPEG has no alpha channel, so flatten transparency onto white first.
	const tempCanvas = document.createElement('canvas');
	const tempCtx = tempCanvas.getContext('2d');
	tempCanvas.width = canvas.width;
	tempCanvas.height = canvas.height;
	tempCtx.fillStyle = '#ffffff';
	tempCtx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);
	tempCtx.drawImage(canvas, 0, 0);
	return tempCanvas.toDataURL('image/jpeg', quality);
}

async function convertToWebP(canvas, quality, isLossless) {
	if (isLossless) {
		return canvas.toDataURL('image/webp', 1.0);
	}

	return canvas.toDataURL('image/webp', quality);
}

// Canvas functionality
document.addEventListener('DOMContentLoaded', async function () {
	// Guard against duplicate initialization if this script is ever executed twice.
	if (window.__ufoCanvasInitialized) {
		return;
	}
	window.__ufoCanvasInitialized = true;

	const TOOL_PREFS_KEY = '.skia/canvas-tool-preferences.txt';
	let toolPreferences = {};

	try {
		const storedToolPreferences = await getStorageData(TOOL_PREFS_KEY);
		toolPreferences = typeof storedToolPreferences === 'string'
			? JSON.parse(storedToolPreferences)
			: storedToolPreferences || {};
	} catch (error) {
		toolPreferences = {};
	}

	console.log(`[Canvas] ready | runtime=${typeof window.acquireVsCodeApi === 'function' ? 'vscode' : typeof chrome !== 'undefined' && chrome.runtime?.id ? 'chrome-extension' : 'browser'} | format=${getSelectedCanvasFormat()} | gpuAvailable=${Boolean(navigator.gpu)} | hardwareConcurrency=${navigator.hardwareConcurrency || 'unknown'} | deviceMemoryGb=${navigator.deviceMemory || 'unknown'}`);

	// TODO: symantiko edo na sinexiziem ono an einai anoixto to canvas

	// Setup constants
	const fileInput = document.getElementById('file-input');
	const imagePlaceholder = document.getElementById('image-placeholder');
	const placeholderContent = imagePlaceholder ? imagePlaceholder.querySelector('.placeholder-content') : null;
	const placeholderMessage = imagePlaceholder ? imagePlaceholder.querySelector('.placeholder-content p') : null;
	if (placeholderMessage) {
		placeholderMessage.dataset.defaultMessage = placeholderMessage.textContent.trim();
	}
	const imageCanvas = document.getElementById('image-canvas');
	const ctx = imageCanvas.getContext('2d');
	const activeAiOperations = new Set();
	let aiLoadingBorder = null;
	let aiLoadingFrame = null;

	function positionAiLoadingBorder() {
		aiLoadingBorder.style.left = '-1px';
		aiLoadingBorder.style.top = '-1px';
		aiLoadingBorder.style.width = `${imagePlaceholder.clientWidth + 2}px`;
		aiLoadingBorder.style.height = `${imagePlaceholder.clientHeight + 2}px`;
		aiLoadingFrame = requestAnimationFrame(positionAiLoadingBorder);
	}

	window.setCanvasAiLoading = function (operation, loading) {
		if (loading) activeAiOperations.add(operation);
		else activeAiOperations.delete(operation);
		if (activeAiOperations.size && !aiLoadingBorder) {
			aiLoadingBorder = document.createElement('div');
			aiLoadingBorder.className = 'canvas-ai-loading';
			aiLoadingBorder.setAttribute('aria-hidden', 'true');
			imagePlaceholder.appendChild(aiLoadingBorder);
			positionAiLoadingBorder();
		} else if (!activeAiOperations.size && aiLoadingBorder) {
			cancelAnimationFrame(aiLoadingFrame);
			aiLoadingFrame = null;
			aiLoadingBorder.remove();
			aiLoadingBorder = null;
		}
	};
	imageCanvas.addEventListener('contextmenu', (event) => {
		event.preventDefault();
	});
	const imageTools = document.getElementById('image-tools');
	const modelSelector = document.getElementById('model-selector');
	const promptSection = document.getElementById('prompt-section');
	const removeBackgroundBtn = document.getElementById('remove-background-btn');
	const backgroundColor = document.getElementById('background-color');
	const transparentBackground = document.getElementById('background-transparent');
	const upscaleBtn = document.getElementById('upscale-btn');
	const screenshotButton = document.getElementById('screenshot-btn');

	const modelSelectCanvas = document.getElementById('model-select-image-canvas');
	const filterMenuTrigger = document.getElementById('filter-menu-trigger');
	const socialResizeTrigger = document.getElementById('social-resize-trigger');
	const overlayImagesCheckbox = document.getElementById('overlay-images-checkbox');
	const socialResizePresets = {
		'square-image': { label: 'Square Image', width: 1080, height: 1080, fit: 'adaptive', maxCropLoss: 0.18 },
		'portrait-image': { label: 'Portrait Image', width: 1080, height: 1350, fit: 'adaptive', maxCropLoss: 0.15 },
		'vertical-image': { label: 'Vertical Image', width: 1080, height: 1920, fit: 'cover' },
		'four-three-image': { label: '4:3 Image', width: 1200, height: 900, fit: 'adaptive', maxCropLoss: 0.15 },
		'sixteen-nine-image': { label: '16:9 Image', width: 1920, height: 1080, fit: 'adaptive', maxCropLoss: 0.15 },
		'three-two-photo': { label: '3:2 Photo', width: 1800, height: 1200, fit: 'adaptive', maxCropLoss: 0.15 },
		'five-four-image': { label: '5:4 Image', width: 1500, height: 1200, fit: 'adaptive', maxCropLoss: 0.15 },
		'three-four-portrait': { label: '3:4 Portrait', width: 1200, height: 1600, fit: 'adaptive', maxCropLoss: 0.15 },
		'two-three-portrait': { label: '2:3 Portrait', width: 1200, height: 1800, fit: 'adaptive', maxCropLoss: 0.15 },
		'twenty-one-nine-ultrawide': { label: '21:9 Ultrawide', width: 2520, height: 1080, fit: 'adaptive', maxCropLoss: 0.15 },
		'panorama-two-one': { label: 'Panorama 2:1', width: 2000, height: 1000, fit: 'adaptive', maxCropLoss: 0.15 },
		'sixteen-ten-screen': { label: '16:10 Screen', width: 1920, height: 1200, fit: 'adaptive', maxCropLoss: 0.15 },
		'wide-banner-three-one': { label: '3:1 Wide Banner', width: 1800, height: 600, fit: 'cover' },
		'avatar': { label: 'Avatar', width: 512, height: 512, fit: 'cover' },
		'cover-photo': { label: 'Cover Photo', width: 1500, height: 500, fit: 'cover' },
		'banner': { label: 'Banner', width: 1600, height: 600, fit: 'cover' },
		'header-image': { label: 'Header Image', width: 1200, height: 400, fit: 'contain' },
		'hero-image': { label: 'Hero Image', width: 1920, height: 1080, fit: 'cover' },
		'desktop-wallpaper': { label: 'Desktop Wallpaper', width: 1920, height: 1080, fit: 'contain' },
		'open-graph-image': { label: 'Open Graph Image', width: 1200, height: 630, fit: 'adaptive', maxCropLoss: 0.12 },
		'thumbnail': { label: 'Thumbnail', width: 1280, height: 720, fit: 'cover' },
		'product-image': { label: 'Product Image', width: 1200, height: 1200, fit: 'contain' },
		'horizontal-logo': { label: 'Horizontal Logo', width: 1200, height: 300, fit: 'contain' },
		'a4-print': { label: 'A4 Print', width: 2480, height: 3508, fit: 'contain' },
		'a4-landscape': { label: 'A4 Landscape', width: 3508, height: 2480, fit: 'contain' },
		'favicon': { label: 'Favicon', width: 512, height: 512, fit: 'contain' }
	};

	let removeBackgroundInFlight = false;
	let upscaleWorker = null;
	let upscaleWorkerUrl = null;
	let upscaleWorkerUrlPromise = null;
	let upscaleWorkerReady = false;
	let upscaleInFlight = false;
	let upscaleRequestCounter = 0;
	let upscalePreviewState = null;
	let upscalePreviewProcessingEl = null;
	let upscalePreviewProcessingStyleEl = null;
	let upscalePreviewProcessingRect = null;
	let socialResizeOverlay = null;
	let socialResizePreviewUrl = null;
	let socialResizeEdgeColors = null;
	let cropOverlayMode = 'crop';

	async function initializeCanvasOverlayImagesSetting() {
		if (!overlayImagesCheckbox) {
			return;
		}

		try {
			const storedValue = typeof getStorageData === 'function'
				? await getStorageData(CANVAS_OVERLAY_IMAGES_STORAGE_KEY)
				: null;
			canvasOverlayImagesEnabled = String(storedValue ?? '1').trim() !== '0';
			overlayImagesCheckbox.checked = canvasOverlayImagesEnabled;
		} catch (error) {
			console.error('[Canvas] Failed to load overlay images setting:', error?.message || error);
		}

		overlayImagesCheckbox.addEventListener('change', async () => {
			canvasOverlayImagesEnabled = overlayImagesCheckbox.checked;

			try {
				if (typeof setStorageData === 'function') {
					await setStorageData(CANVAS_OVERLAY_IMAGES_STORAGE_KEY, canvasOverlayImagesEnabled ? '1' : '0');
				}
			} catch (error) {
				console.error('[Canvas] Failed to save overlay images setting:', error?.message || error);
				trigger_error(`Settings save failed: ${error?.message || String(error)}`);
			}
		});
	}

	canvasOverlayImagesReady = initializeCanvasOverlayImagesSetting();

		// History system for undo/redo
		let history = [];
		let historyIndex = -1;
		const maxHistorySize = 50;
		let activeToolHistoryAdapter = null;
		let historyRestoreInFlight = false;
		let historyRestoreToken = 0;

		function setActiveToolHistoryAdapter(adapter) {
			// Removed for simplicity: Undo now tracks completed canvas changes only.
			// Keep this assignment available in case tool-specific Undo is restored later.
			// activeToolHistoryAdapter = adapter;
			updateHistoryButtons();
		}

		function cloneCanvasDataUrl() {
			return imageCanvas.toDataURL();
		}

		function drawImageToCanvas(img) {
			imageCanvas.width = img.width;
			imageCanvas.height = img.height;
			ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
			ctx.drawImage(img, 0, 0);
			imageCanvas.style.display = 'block';
			hidePlaceholderContent();
		}

		function syncCurrentImageFromDataUrl(dataUrl, img = null) {
			const nextImage = img || new Image();
			if (!img) {
				nextImage.src = dataUrl;
			}

			currentImage = nextImage;
			window.ufoPaintCurrentImage = nextImage;
			originalImageData = dataUrl;
			return nextImage;
		}

		async function restoreCanvasFromDataUrl(dataUrl) {
			const img = await loadImageFromUrl(dataUrl);
			drawImageToCanvas(img);
			syncCurrentImageFromDataUrl(dataUrl, img);
			return img;
		}

		function getHistoryStateType(historyState) {
			return historyState?.type || 'canvas';
		}

		function createCanvasHistoryState() {
			return {
				type: 'canvas',
				imageData: ctx.getImageData(0, 0, imageCanvas.width, imageCanvas.height),
				width: imageCanvas.width,
				height: imageCanvas.height
			};
		}

		function cloneInsertLayerHistory(historySnapshots) {
			if (!Array.isArray(historySnapshots)) {
				return [];
			}

			return historySnapshots
				.filter(Boolean)
				.map((snapshot) => ({
					x: snapshot.x,
					y: snapshot.y,
					width: snapshot.width,
					height: snapshot.height,
					rotation: snapshot.rotation || 0,
					previewUrl: snapshot.previewUrl || '',
					aspectRatio: snapshot.aspectRatio || 1
				}));
		}

		function cloneDataUrlHistory(dataUrls, fallbackDataUrl = '') {
			const normalized = Array.isArray(dataUrls)
				? dataUrls.filter((entry) => typeof entry === 'string' && entry)
				: [];
			if (normalized.length > 0) {
				return [...normalized];
			}
			return fallbackDataUrl ? [fallbackDataUrl] : [];
		}

		function createMergeSessionHistoryState() {
			const floatingHistory = cloneInsertLayerHistory(insertLayerSessionHistory);
			const floatingIndex = Math.max(0, Math.min(insertLayerSessionIndex, floatingHistory.length - 1));
			return {
				type: 'merge-session',
				baseCanvasData: cloneCanvasDataUrl(),
				floatingHistory,
				floatingIndex
			};
		}

		function createBrushSessionHistoryState(sessionState) {
			const initialCanvasData = sessionState?.initialCanvasData || '';
			const strokeHistory = cloneDataUrlHistory(sessionState?.strokeHistory, initialCanvasData);
			const strokeIndex = Math.max(
				0,
				Math.min(
					typeof sessionState?.strokeIndex === 'number' ? sessionState.strokeIndex : strokeHistory.length - 1,
					Math.max(0, strokeHistory.length - 1)
				)
			);
			return {
				type: 'brush-session',
				initialCanvasData,
				strokeHistory,
				strokeIndex,
				prefs: {
					brushSize: sessionState?.prefs?.brushSize ?? 0.5,
					brushColor: sessionState?.prefs?.brushColor || '#ff0000'
				}
			};
		}

		function createArrowSessionHistoryState(sessionState) {
			const initialCanvasData = sessionState?.initialCanvasData || '';
			const strokeHistory = cloneDataUrlHistory(sessionState?.strokeHistory, initialCanvasData);
			const strokeIndex = Math.max(
				0,
				Math.min(
					typeof sessionState?.strokeIndex === 'number' ? sessionState.strokeIndex : strokeHistory.length - 1,
					Math.max(0, strokeHistory.length - 1)
				)
			);
			return {
				type: 'arrow-session',
				initialCanvasData,
				strokeHistory,
				strokeIndex,
				prefs: {
					arrowType: sessionState?.prefs?.arrowType || 'simple',
					arrowWidth: sessionState?.prefs?.arrowWidth ?? 0.5,
					arrowColor: sessionState?.prefs?.arrowColor || '#ff0000'
				}
			};
		}

		function createTextSessionHistoryState(sessionState) {
			return {
				type: 'text-session',
				baseCanvasData: sessionState?.baseCanvasData || '',
				text: sessionState?.text || '',
				x: typeof sessionState?.x === 'number' ? sessionState.x : 0,
				y: typeof sessionState?.y === 'number' ? sessionState.y : 0,
				prefs: {
					fontSize: parseInt(sessionState?.prefs?.fontSize, 10) || 24,
					textColor: sessionState?.prefs?.textColor || '#000000',
					outlineEnabled: !!sessionState?.prefs?.outlineEnabled,
					outlineColor: sessionState?.prefs?.outlineColor || '#ffffff',
					backgroundEnabled: !!sessionState?.prefs?.backgroundEnabled,
					backgroundColor: sessionState?.prefs?.backgroundColor || '#ffffff'
				}
			};
		}

		function shouldOverwriteCurrentHistoryState(type) {
			return historyIndex >= 0 && getHistoryStateType(history[historyIndex]) === type;
		}

		function serializeHistoryState(historyState) {
			if (!historyState) {
				return null;
			}

			const type = getHistoryStateType(historyState);
			if (type === 'merge-session') {
				const floatingHistory = cloneInsertLayerHistory(historyState.floatingHistory);
				return {
					type: 'merge-session',
					baseCanvasData: historyState.baseCanvasData || '',
					floatingHistory,
					floatingIndex: Math.max(
						0,
						Math.min(
							typeof historyState.floatingIndex === 'number' ? historyState.floatingIndex : floatingHistory.length - 1,
							Math.max(0, floatingHistory.length - 1)
						)
					)
					};
				}

			if (type === 'brush-session') {
				return createBrushSessionHistoryState(historyState);
			}

			if (type === 'arrow-session') {
				return createArrowSessionHistoryState(historyState);
			}

			if (type === 'text-session') {
				return createTextSessionHistoryState(historyState);
			}

			return {
				type: 'canvas',
				canvasData: historyState.imageData
					? imageDataToDataURL(historyState.imageData, historyState.width, historyState.height, 0.7)
					: (historyState.canvasData || null),
				width: historyState.width,
				height: historyState.height
			};
		}

		function deserializeHistoryState(historyState) {
			if (!historyState) {
				return Promise.resolve(null);
			}

			const type = getHistoryStateType(historyState);
			if (type === 'merge-session') {
				return Promise.resolve({
					type: 'merge-session',
					baseCanvasData: historyState.baseCanvasData || '',
					floatingHistory: cloneInsertLayerHistory(historyState.floatingHistory),
					floatingIndex: typeof historyState.floatingIndex === 'number' ? historyState.floatingIndex : 0
					});
				}

			if (type === 'brush-session') {
				return Promise.resolve(createBrushSessionHistoryState(historyState));
			}

			if (type === 'arrow-session') {
				return Promise.resolve(createArrowSessionHistoryState(historyState));
			}

			if (type === 'text-session') {
				return Promise.resolve(createTextSessionHistoryState(historyState));
			}

			return new Promise((resolve) => {
				if (historyState.canvasData) {
					const historyImg = new Image();
					historyImg.onload = function () {
						const tempCanvas = document.createElement('canvas');
						const tempCtx = tempCanvas.getContext('2d');
						tempCanvas.width = historyState.width;
						tempCanvas.height = historyState.height;
						tempCtx.drawImage(historyImg, 0, 0);
						const imageData = tempCtx.getImageData(0, 0, historyState.width, historyState.height);

						resolve({
							type: 'canvas',
							imageData,
							width: historyState.width,
							height: historyState.height
						});
					};
					historyImg.onerror = function () {
						resolve(null);
					};
					historyImg.src = historyState.canvasData;
				} else {
					resolve(null);
				}
			});
		}

		function commitHistoryState(historyState, { overwrite = false, persist = true } = {}) {
			if (!historyState) return;
			if (getHistoryStateType(historyState) !== 'canvas') {
				// Removed for simplicity: the main Undo history accepts completed canvas snapshots only.
				return;
			}

			if (historyIndex < history.length - 1) {
				history = history.slice(0, historyIndex + 1);
			}

			if (overwrite && historyIndex >= 0) {
				history[historyIndex] = historyState;
			} else {
				history.push(historyState);
				historyIndex++;
			}

			if (history.length > maxHistorySize) {
				history.shift();
				historyIndex--;
			}

			updateHistoryButtons();
			if (persist && window.saveStateToStorage) {
				window.saveStateToStorage();
			}
		}

		function dismissAllToolModesForHistoryRestore() {
			closeRotation?.();
			closeSocialResizeOverlay();
			window.eraserTool?.exit();
			window.objectDetectionTool?.exit();
			if (textMode) {
				exitTextMode();
			}
			if (cropMode) {
				exitCropMode();
			}
			if (resizeMode) {
				exitResizeMode();
			}
			if (colorToAlphaMode) {
				exitColorToAlphaMode();
			}
			if (brushMode) {
				exitBrushMode();
			}
			if (arrowMode) {
				exitArrowMode();
			}
			if (insertLayerMode) {
				exitInsertLayerMode();
			}
			if (isZoomed) {
				exitZoomMode();
			}
		}

		function restoreCanvasHistoryState(historyState) {
			const canvasState = historyState?.imageData
				? historyState
				: null;
			if (!canvasState) {
				throw new Error('Invalid canvas history state');
			}

			imageCanvas.width = canvasState.width;
			imageCanvas.height = canvasState.height;
			ctx.putImageData(canvasState.imageData, 0, 0);
			imageCanvas.style.display = 'block';
			hidePlaceholderContent();

			const snapshotDataUrl = imageDataToDataURL(canvasState.imageData, canvasState.width, canvasState.height, 0.8);
			syncCurrentImageFromDataUrl(snapshotDataUrl);
			lastOperation = null;
		}

		async function restoreBrushSessionHistoryState(historyState, restoreToken = null) {
			const sessionState = createBrushSessionHistoryState(historyState);
			if (!sessionState.initialCanvasData || sessionState.strokeHistory.length === 0) {
				throw new Error('Missing brush session history');
			}

			const currentStrokeData = sessionState.strokeHistory[sessionState.strokeIndex];
			if (!currentStrokeData) {
				throw new Error('Missing brush session snapshot');
			}

			await restoreCanvasFromDataUrl(currentStrokeData);
			if (restoreToken !== null && restoreToken !== historyRestoreToken) {
				return;
			}

			enableBrushMode(sessionState);
			lastOperation = null;
			updateHistoryButtons();
		}

		async function restoreArrowSessionHistoryState(historyState, restoreToken = null) {
			const sessionState = createArrowSessionHistoryState(historyState);
			if (!sessionState.initialCanvasData || sessionState.strokeHistory.length === 0) {
				throw new Error('Missing arrow session history');
			}

			const currentStrokeData = sessionState.strokeHistory[sessionState.strokeIndex];
			if (!currentStrokeData) {
				throw new Error('Missing arrow session snapshot');
			}

			await restoreCanvasFromDataUrl(currentStrokeData);
			if (restoreToken !== null && restoreToken !== historyRestoreToken) {
				return;
			}

			enableArrowMode(sessionState);
			lastOperation = null;
			updateHistoryButtons();
		}

		async function restoreTextSessionHistoryState(historyState, restoreToken = null) {
			const sessionState = createTextSessionHistoryState(historyState);
			if (!sessionState.baseCanvasData || !sessionState.text) {
				throw new Error('Missing text session history');
			}

			await restoreCanvasFromDataUrl(sessionState.baseCanvasData);
			if (restoreToken !== null && restoreToken !== historyRestoreToken) {
				return;
			}

			enableTextMode(sessionState);
			lastOperation = null;
			updateHistoryButtons();
		}

		async function restoreMergeSessionHistoryState(historyState, restoreToken = null) {
			const floatingHistory = cloneInsertLayerHistory(historyState?.floatingHistory);
			if (!historyState?.baseCanvasData || floatingHistory.length === 0) {
				throw new Error('Missing floating image history');
			}

			const normalizedIndex = Math.max(
				0,
				Math.min(
					typeof historyState.floatingIndex === 'number' ? historyState.floatingIndex : floatingHistory.length - 1,
					floatingHistory.length - 1
				)
			);
			const currentSnapshot = floatingHistory[normalizedIndex];
			if (!currentSnapshot?.previewUrl) {
				throw new Error('Missing floating image snapshot');
			}

			await restoreCanvasFromDataUrl(historyState.baseCanvasData);
			if (restoreToken !== null && restoreToken !== historyRestoreToken) {
				return;
			}

			const overlayImage = await loadImageFromUrl(currentSnapshot.previewUrl);
			if (restoreToken !== null && restoreToken !== historyRestoreToken) {
				return;
			}

			startInsertLayerSession(overlayImage);
			insertLayerSessionHistory = floatingHistory;
			insertLayerSessionIndex = normalizedIndex;
			restoreInsertLayerSnapshot(insertLayerSessionHistory[insertLayerSessionIndex]);
			lastOperation = null;
			updateHistoryButtons();
		}

		async function restoreHistoryState(historyState) {
			const restoreToken = ++historyRestoreToken;
			historyRestoreInFlight = true;
			updateHistoryButtons();

			try {
				dismissAllToolModesForHistoryRestore();
				const type = getHistoryStateType(historyState);
					if (type === 'merge-session') {
						await restoreMergeSessionHistoryState(historyState, restoreToken);
					} else if (type === 'brush-session') {
						await restoreBrushSessionHistoryState(historyState, restoreToken);
					} else if (type === 'arrow-session') {
						await restoreArrowSessionHistoryState(historyState, restoreToken);
					} else if (type === 'text-session') {
						await restoreTextSessionHistoryState(historyState, restoreToken);
					} else {
						restoreCanvasHistoryState(historyState);
					}
			} finally {
				if (restoreToken === historyRestoreToken) {
					historyRestoreInFlight = false;
					updateHistoryButtons();
				}
			}
		}

	// Save current state to localStorage
	window.saveStateToStorage = function () {
		if (!currentImage) return;

		const MAX_STORAGE_CHARS = 3.5 * 1024 * 1024;
		const saveMinimalSnapshot = (dataUrl, width, height) => {
			const minimalState = {
				imageMetadata: activeImageMetadata,
				filePath: canvasFile.path || null,
				canvasData: dataUrl,
				canvasWidth: width,
				canvasHeight: height,
				timestamp: Date.now()
			};
			const json = JSON.stringify(minimalState);
			if (json.length > MAX_STORAGE_CHARS) return false;
			localStorage.setItem('ufo-canvas-session', json);
			return true;
		};

		let lastError = null;
		try {
			// Always store session state as WebP to preserve transparency and keep size small
			const getCanvasDataURL = (quality = 0.8) => imageCanvas.toDataURL('image/webp', quality);

			// Limit history to last 10 states to avoid quota issues
			const maxStoredHistory = 10;
			const recentHistory = history
				.filter((historyState) => getHistoryStateType(historyState) === 'canvas')
				.slice(-maxStoredHistory);

			// Convert limited history to serializable format with reduced quality
			const serializedHistory = recentHistory
				.map((historyState) => serializeHistoryState(historyState))
				.filter(Boolean);

			const state = {
				imageMetadata: activeImageMetadata,
				filePath: canvasFile.path || null,
				canvasData: getCanvasDataURL(0.8),
				canvasWidth: imageCanvas.width,
				canvasHeight: imageCanvas.height,
				history: serializedHistory,
				historyIndex: Math.max(0, historyIndex - (history.length - recentHistory.length)),
				timestamp: Date.now()
			};

			const stateJson = JSON.stringify(state);
			if (stateJson.length <= MAX_STORAGE_CHARS) {
				localStorage.setItem('ufo-canvas-session', stateJson);
				return;
			}
		} catch (error) {
			lastError = error;
		}

		// Progressive compression without history so large images still fit in localStorage
		for (const quality of [0.6, 0.45, 0.3]) {
			try {
				if (saveMinimalSnapshot(imageCanvas.toDataURL('image/webp', quality), imageCanvas.width, imageCanvas.height)) {
					return;
				}
			} catch (error) {
				lastError = error;
			}
		}

		// Progressive downscale fallback for very dense images
		const maxSide = Math.max(imageCanvas.width, imageCanvas.height);
		for (const targetMax of [1600, 1280, 960]) {
			if (maxSide <= targetMax) continue;
			try {
				const scale = targetMax / maxSide;
				const width = Math.max(1, Math.round(imageCanvas.width * scale));
				const height = Math.max(1, Math.round(imageCanvas.height * scale));
				const tempCanvas = document.createElement('canvas');
				tempCanvas.width = width;
				tempCanvas.height = height;
				const tempCtx = tempCanvas.getContext('2d');
				tempCtx.imageSmoothingEnabled = true;
				tempCtx.imageSmoothingQuality = 'high';
				tempCtx.drawImage(imageCanvas, 0, 0, width, height);
				if (saveMinimalSnapshot(tempCanvas.toDataURL('image/webp', 0.6), width, height)) {
					return;
				}
			} catch (error) {
				lastError = error;
			}
		}

		if (lastError) {
			console.warn(`[Canvas] session-save-failed | error=${lastError.message}`);
		}
	}

	// Helper function to convert ImageData to DataURL with compression
	function imageDataToDataURL(imageData, width, height, quality = 0.8) {
		const tempCanvas = document.createElement('canvas');
		const tempCtx = tempCanvas.getContext('2d');
		tempCanvas.width = width;
		tempCanvas.height = height;
		tempCtx.putImageData(imageData, 0, 0);

		return tempCanvas.toDataURL('image/webp', quality);
	}

	// Only a startup with no incoming image may restore the previous canvas.
	let canRecoverSession = true;

	// Load state from localStorage
	function loadStateFromStorage() {
		if (!canRecoverSession || currentImage) return false;
		try {
			const savedState = localStorage.getItem('ufo-canvas-session');
			if (!savedState) {
				return false;
			}

			const state = JSON.parse(savedState);

			// Check if the saved state is recent (within 24 hours)
			const maxAge = 24 * 60 * 60 * 1000; // 24 hours in milliseconds
			if (Date.now() - state.timestamp > maxAge) {
				localStorage.removeItem('ufo-canvas-session');
				return false;
			}
			if (!state.canvasData) {
				localStorage.removeItem('ufo-canvas-session');
				return false;
			}

			// Restore canvas
			showLoadingPlaceholder('Recovering image, please wait...');
			const img = new Image();
			img.onload = function () {
				if (!canRecoverSession || currentImage) return;
				canRecoverSession = false;
				imageCanvas.width = state.canvasWidth;
				imageCanvas.height = state.canvasHeight;
				ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
				ctx.drawImage(img, 0, 0);

					// Store reference to current image
					currentImage = img;
					activeImageMetadata = state.imageMetadata || {};
					canvasFile = state.filePath ? { path: state.filePath } : {};
					saveFileButton.classList.toggle('missing-path', !canvasFile.path);
					document.getElementById('remove-metadata-button').disabled = false;
					window.ufoPaintCurrentImage = img;
					originalImageData = state.canvasData;
					lastOperation = null;

				// Restore history if available
				if (state.history && Array.isArray(state.history)) {
					const storedHistoryIndex = typeof state.historyIndex === 'number'
						? state.historyIndex
						: state.history.length - 1;
					const storedCanvasHistory = state.history.filter(
						(historyState) => getHistoryStateType(historyState) === 'canvas'
					);
					const restoredCanvasIndex = state.history
						.slice(0, storedHistoryIndex + 1)
						.filter((historyState) => getHistoryStateType(historyState) === 'canvas')
						.length - 1;
					const historyPromises = storedCanvasHistory.map((historyState) => deserializeHistoryState(historyState));

					Promise.all(historyPromises).then(restoredHistory => {
						if (currentImage !== img) return;
						history = restoredHistory.filter(h => h !== null);
						historyIndex = restoredCanvasIndex;
						historyIndex = Math.max(-1, Math.min(historyIndex, history.length - 1));

						// Removed for simplicity: do not reopen a saved tool session during history restore.
						// const activeHistoryStateType = getHistoryStateType(state.activeHistoryState);
						// if (state.activeHistoryState && activeHistoryStateType !== 'canvas') {
						// 	restoreHistoryState(state.activeHistoryState).catch((error) => {
						// 		console.error(`Failed to restore ${activeHistoryStateType} session from storage`, error);
						// 		updateHistoryButtons();
						// 	});
						// 	return;
						// }
						updateHistoryButtons();
					});
				} else {
					// Initialize history with current state if no history was saved
					history = [];
					historyIndex = -1;
					saveToHistory();
				}

				// Show canvas and hide placeholder
				imageCanvas.style.display = 'block';
				hidePlaceholderContent();
				if (location.protocol === 'chrome-extension:') {
					document.getElementById('move-image-btn').classList.add('move-hint-ready');
					trigger_correct_permanent('Image detected! You can now drag images directly from the sidebar onto your page without Save As. Try it by dragging the ↔️ Move button.', true);
				}

			};
			img.onerror = () => {
				if (canRecoverSession && !currentImage) showDefaultPlaceholder();
			};
			img.src = state.canvasData;

			return true;
		} catch (error) {
			localStorage.removeItem('ufo-canvas-session');
			return false;
		}
	}

	// Clear editing session (preserving API settings)
	function clearEditingSession() {
		canRecoverSession = false;
		activeImageMetadata = {};
		document.getElementById('remove-metadata-button').disabled = true;
		document.getElementById('move-image-btn').classList.remove('move-hint-ready');

		// Clear localStorage session data (but preserve API keys)
		localStorage.removeItem('ufo-canvas-session');

		// Clear stored filename
		canvasFile = {};
		saveFileButton.classList.add('missing-path');
		localStorage.removeItem('ufo-canvas-current-filename');
		localStorage.removeItem('ufo-canvas-save-basename');

		// Clear global variables
		currentImage = null;

		// Clear history
		history = [];
		historyIndex = -1;

		// Clear canvas
		const canvas = document.getElementById('image-canvas');
		const ctx = canvas.getContext('2d');
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		canvas.style.display = 'none';

		// Reset canvas dimensions
		canvas.width = 0;
		canvas.height = 0;

		// Show placeholder and hide canvas
		showDefaultPlaceholder();

		// Update history buttons
		updateHistoryButtons();

		// Exit any active tool modes
		exitAllToolModes();

	}

	let isFileDialogOpen = false;
	let fileDialogResetTimer = null;

	function setPlaceholderMessage(message) {
		if (placeholderMessage) {
			placeholderMessage.textContent = message;
		}
	}

	function showDefaultPlaceholder() {
		resetPlaceholderMessage();
		if (placeholderContent) {
			placeholderContent.style.display = 'block';
		}
		if (imagePlaceholder) {
			imagePlaceholder.classList.remove('is-loading');
		}
	}

	function showLoadingPlaceholder(message = 'Please wait...') {
		setPlaceholderMessage(message);
		if (placeholderContent && !currentImage) {
			placeholderContent.style.display = 'block';
		}
		if (imagePlaceholder) {
			imagePlaceholder.classList.add('is-loading');
		}
	}

	function hidePlaceholderContent() {
		resetPlaceholderMessage();
		if (placeholderContent) {
			placeholderContent.style.display = 'none';
		}
		if (imagePlaceholder) {
			imagePlaceholder.classList.remove('is-loading');
		}
	}

	function resetPlaceholderMessage() {
		if (placeholderMessage) {
			setPlaceholderMessage(placeholderMessage.dataset.defaultMessage);
		}
	}

	async function openFilePickerOnce() {
		if (isFileDialogOpen || !fileInput) return;
		isFileDialogOpen = true;
		showLoadingPlaceholder();
		if (!isVsCodeWebviewEnvironment() && !window.desktopPlatform) {
			fileInput.click();
			return;
		}
		try {
			const [handle] = await window.showOpenFilePicker({
				types: [{ description: 'Images', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.avif', '.tif', '.tiff', '.ico'] } }]
			});
			const file = await handle.getFile();
			if (!file.type.startsWith('image/')) throw new Error('Select an image file.');
			await handleFiles([file], 'selected', handle);
		} catch (error) {
			if (error.name !== 'AbortError') trigger_error(`Open failed: ${error.message}`);
			if (currentImage) hidePlaceholderContent();
			else showDefaultPlaceholder();
		} finally {
			isFileDialogOpen = false;
		}
	}

	document.getElementById('open-menu-button').addEventListener('click', openFilePickerOnce);

	// Dialog can close with or without a selected file; reset lock when window regains focus.
	window.addEventListener('focus', () => {
		if (!isFileDialogOpen || isVsCodeWebviewEnvironment() || window.desktopPlatform) return;
		clearTimeout(fileDialogResetTimer);
		fileDialogResetTimer = setTimeout(() => {
			if (!isFileDialogOpen) {
				return;
			}

			// If a file was picked, the change handler will continue the loading flow.
			if (fileInput?.files && fileInput.files.length > 0) {
				return;
			}

			isFileDialogOpen = false;
			if (!currentImage) {
				showDefaultPlaceholder();
			} else {
				hidePlaceholderContent();
			}
		}, 150);
	});

	fileInput.addEventListener('change', (e) => {
		clearTimeout(fileDialogResetTimer);
		isFileDialogOpen = false;
		if (e.target.files && e.target.files.length > 0) {
			showLoadingPlaceholder();
		} else if (!currentImage) {
			showDefaultPlaceholder();
		} else {
			hidePlaceholderContent();
		}
		handleFiles(e.target.files, 'selected');
		// Allow selecting the same file again and keep dialog state clean.
		e.target.value = '';
	});

	// Click on placeholder to open file dialog when no image is loaded
	imagePlaceholder.addEventListener('click', (e) => {
		// Only trigger file dialog if no image is currently loaded
		// and we're not clicking on a tool control or button
		if (!currentImage &&
			!e.target.closest('.history-controls') &&
			!e.target.closest('#crop-overlay-container') &&
			!e.target.closest('#text-controls') &&
			!e.target.closest('.tool-btn')) {
			openFilePickerOnce();
		}
	});

	// Document-level drop functionality with overlay
	let canvasMoveDragActive = false;
	const dropScreen = document.getElementById('drop-screen');
	const chatBody = document.querySelector('body');

	function isCanvasScreenVisible() {
		const canvasDiv = document.getElementById('canvasdiv');
		if (!canvasDiv) {
			return false;
		}

		const computedStyle = window.getComputedStyle(canvasDiv);
		return computedStyle.display !== 'none' &&
			computedStyle.visibility !== 'hidden' &&
			canvasDiv.getClientRects().length > 0;
	}

	if (dropScreen && chatBody) {
		// Show drop overlay during drag - only when canvas is visible
		chatBody.addEventListener('dragenter', (e) => {
			if (canvasMoveDragActive) return;
			// Only show drop screen if canvas screen is visible
			if (!isCanvasScreenVisible()) {
				return; // Let other handlers deal with it
			}
			e.preventDefault();
			e.stopPropagation();
			dropScreen.classList.add('on');
		});

		chatBody.addEventListener('dragover', (e) => {
			if (canvasMoveDragActive) return;
			// Only handle if canvas screen is visible
			if (!isCanvasScreenVisible()) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
		});

		// Hide drop overlay when leaving
		chatBody.addEventListener('dragleave', (e) => {
			if (canvasMoveDragActive) return;
			// Only handle if canvas screen is visible
			if (!isCanvasScreenVisible()) {
				return;
			}
			e.preventDefault();
			if (e.relatedTarget === null || !chatBody.contains(e.relatedTarget)) {
				dropScreen.classList.remove('on');
			}
		});

		// Handle drop on document
		chatBody.addEventListener('drop', (e) => {
			if (canvasMoveDragActive) return;
			// Only handle drop if canvas screen is visible
			if (!isCanvasScreenVisible()) {
				return;
			}

			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
			dropScreen.classList.remove('on');

			const files = e.dataTransfer?.files;
			if (files && files.length > 0) {
				if (window.desktopPlatform === 'windows' && e.isTrusted && window.chrome?.webview?.postMessageWithAdditionalObjects) {
					try {
						window.chrome.webview.postMessageWithAdditionalObjects('desktop-image-drop', [files[0]]);
						return;
					} catch (error) {
						console.error(`[Canvas] drop failed | code=${error.code} | error=${error.message}`);
						trigger_error(error.message);
					}
				}
				handleFiles(files);
			}
		});
	}

	// Paste functionality
	document.addEventListener('paste', (e) => {
		handlePaste(e);
	});

	function isEditablePasteTarget(target) {
		if (!target || !(target instanceof Element)) {
			return false;
		}

		return !!target.closest('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
	}

	// Handle paste event
	function handlePaste(e) {
		const clipboardData = e.clipboardData || window.clipboardData;
		if (!clipboardData) {
			return;
		}

		// While typing text on the canvas, let the browser handle normal text paste.
		if (isEditablePasteTarget(e.target)) {
			return;
		}

		const items = clipboardData.items;

		if (items) {
			for (let i = 0; i < items.length; i++) {
				const item = items[i];

				// Check if the item is an image
				if (item.type.startsWith('image/')) {
					const file = item.getAsFile();
					if (file) {
						e.preventDefault();
						handleFiles([file], 'pasted');
						return;
					}
				}
			}
		}

		// Also try to get files from clipboard (for files copied from file explorer)
		const files = clipboardData.files;
		if (files && files.length > 0) {
			const file = files[0];
			if (file.type.startsWith('image/')) {
				e.preventDefault();
				handleFiles([file], 'pasted');
				return;
			}
		}

		// No image payload to process; leave default paste behavior untouched.
	}

	// Handle file upload
	function handleFiles(files, source = 'dropped', fileHandle = null) {
		if (files.length > 0) {
			const file = files[0];
			if (file.type.startsWith('image/')) {
				canRecoverSession = false;
				showLoadingPlaceholder();
				// Show loading cursor
				document.body.style.cursor = 'wait';
				// Get extension from file MIME type
				const extension = getExtensionFromMimeType(file.type);
				const reader = new FileReader();
				return new Promise((resolve, reject) => {
					reader.onload = (e) => {
						// displayImage handles the overlay setting internally.
						displayImage(e.target.result, source, extension, file.name || null, false, null,
							fileHandle ? { handle: fileHandle, path: fileHandle._path } : {}).then(resolve, reject);
					};
					reader.onerror = () => {
						document.body.style.cursor = '';
						trigger_error(`Image load failed: ${reader.error?.message || 'File reading failed'}`);
						resolve(false);
						if (!currentImage) {
							showDefaultPlaceholder();
						} else {
							hidePlaceholderContent();
						}
					};
					reader.readAsDataURL(file);
				});
			} else {
				trigger_error('Please insert an image. Accepted formats: JPEG, PNG, GIF, WebP, BMP, SVG, TIFF, ICO, and AVIF.');
				if (!currentImage) {
					showDefaultPlaceholder();
				} else {
					hidePlaceholderContent();
				}
			}
		} else if (!currentImage) {
			showDefaultPlaceholder();
		} else {
			hidePlaceholderContent();
		}
	}

	// History management functions
	function saveToHistory(overwrite = false) {
		commitHistoryState(createCanvasHistoryState(), { overwrite });
	}

	// Make saveToHistory accessible globally for Chrome extension
	window.ufoPaintSaveToHistory = saveToHistory;

	// Functions to manage history controls visibility during tool use
	function hideHistoryControls() {
		const historyControls = document.querySelector('.history-controls');
		if (historyControls) {
			historyControls.style.opacity = '0';
			historyControls.style.pointerEvents = 'none';
			historyControls.style.zIndex = '-1';
		}
	}

	function showHistoryControls() {
		const historyControls = document.querySelector('.history-controls');
		if (historyControls && currentImage) {
			historyControls.style.opacity = '1';
			historyControls.style.pointerEvents = 'auto';
			historyControls.style.zIndex = '20';
		}
	}

		function updateHistoryButtons() {
			const undoBtn = document.getElementById('undo-btn');
			const redoBtn = document.getElementById('redo-btn');
			const historyControls = document.querySelector('.history-controls');

		// Show/hide history controls based on whether we have an image
		if (currentImage) {
			historyControls.classList.add('visible');
		} else {
			historyControls.classList.remove('visible');
		}

			// Match button behavior with shortcut behavior: prefer active tool history,
			// otherwise fall back to the main canvas history.
			// Removed for simplicity: temporary changes inside tools no longer affect Undo or Redo.
			// const canUndoInternally = !!(activeToolHistoryAdapter && activeToolHistoryAdapter.canUndo());
			// const canRedoInternally = !!(activeToolHistoryAdapter && activeToolHistoryAdapter.canRedo());
			const canUndoMain = historyIndex > 0;
			const canRedoMain = historyIndex < history.length - 1;

			if (upscaleInFlight || upscalePreviewState?.active || historyRestoreInFlight) {
				undoBtn.disabled = true;
				redoBtn.disabled = true;
				return;
			}

			undoBtn.disabled = !canUndoMain;
			redoBtn.disabled = !canRedoMain;
		}

		function getHistoryButton(action) {
			if (action === 'redo') {
				return document.getElementById('redo-btn');
			}

			return document.getElementById('undo-btn');
		}

		function clickHistoryButton(action) {
			const button = getHistoryButton(action);
			if (!button || button.disabled) {
				return false;
			}

			button.click();
			return true;
		}

		function isNativeTextUndoTarget(target) {
			if (!(target instanceof Element)) {
				return false;
			}

			if (currentTextElement && (target === currentTextElement || target.closest('.text-input-element') === currentTextElement)) {
				return false;
			}

			if (target.isContentEditable || target.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')) {
				return true;
			}

			const input = target.closest('input, textarea');
			if (!input) {
				return false;
			}

			if (input.tagName === 'TEXTAREA') {
				return true;
			}

			const inputType = (input.getAttribute('type') || 'text').toLowerCase();
			return ['text', 'search', 'url', 'tel', 'password', 'email'].includes(inputType);
		}

		function undo() {
			if (upscaleInFlight || upscalePreviewState?.active) {
				trigger_notice('Wait for Restore Detail to finish');
				return;
			}
			if (historyRestoreInFlight) {
				return;
			}
			// Removed for simplicity: Undo skips temporary tool state and restores canvas history directly.
			// if (activeToolHistoryAdapter && activeToolHistoryAdapter.canUndo()) {
			// 	activeToolHistoryAdapter.undo();
			// 	updateHistoryButtons();
			// 	return;
			// }

			if (historyIndex > 0) {
				lastOperation = null;
				historyIndex--;
				const state = history[historyIndex];
				restoreHistoryState(state)
					.then(() => {
						if (window.saveStateToStorage) {
							window.saveStateToStorage();
						}
					})
					.catch((error) => {
						console.error('Failed to undo history state', error);
						trigger_notice('Undo failed');
					});
			}
		}

		function redo() {
			if (upscaleInFlight || upscalePreviewState?.active) {
				trigger_notice('Wait for Restore Detail to finish');
				return;
			}
			if (historyRestoreInFlight) {
				return;
			}
			// Removed for simplicity: Redo skips temporary tool state and restores canvas history directly.
			// if (activeToolHistoryAdapter && activeToolHistoryAdapter.canRedo()) {
			// 	activeToolHistoryAdapter.redo();
			// 	updateHistoryButtons();
			// 	return;
			// }

			if (historyIndex < history.length - 1) {
				lastOperation = null;
				historyIndex++;
				const state = history[historyIndex];
				restoreHistoryState(state)
					.then(() => {
						if (window.saveStateToStorage) {
							window.saveStateToStorage();
						}
					})
					.catch((error) => {
						console.error('Failed to redo history state', error);
						trigger_notice('Redo failed');
					});
			}
		}

	// Track the source of the current image (pasted, dropped, selected, generated)
	let currentImageSource = 'generated';
	// Keep write access scoped to this image, never to a restored session or an overlay.
	let canvasFile = {};
	let originalImageData = null; // Store original image data for saving
	const insertLayerMinSize = 24;
	let insertLayerMode = false;
	const saveFileButton = document.getElementById('save-file-btn');
	saveFileButton.classList.add('missing-path');
	let insertLayerOverlay = null;
	let insertLayerImage = null;
	let insertLayerImagePreviewUrl = '';
	let insertLayerBox = { x: 0, y: 0, width: 0, height: 0 };
	let insertLayerAspectRatio = 1;
	let insertLayerRotation = 0;
	let activeInsertLayerHandle = null;
	let insertLayerDragStart = null;
	let insertLayerSessionHistory = [];
	let insertLayerSessionIndex = -1;
	let insertLayerRestoreToken = 0;
	let insertLayerKeydownHandler = null;
	let insertLayerResizeHandler = null;
	let detectedObjectCanvasBeforeCut = null;

	// Helper function to get file extension from MIME type
	function getExtensionFromMimeType(mimeType) {
		const mimeToExt = {
			'image/jpeg': '.jpg',
			'image/jpg': '.jpg',
			'image/png': '.png',
			'image/gif': '.gif',
			'image/webp': '.webp',
			'image/bmp': '.bmp',
			'image/svg+xml': '.svg',
			'image/tiff': '.tiff',
			'image/x-icon': '.ico',
			'image/avif': '.avif'
		};
		return mimeToExt[mimeType] || '.webp'; // Default to webp if unknown
	}

	// Helper function to extract extension from data URL
	function getExtensionFromDataURL(dataUrl) {
		if (!dataUrl || typeof dataUrl !== 'string') return '.webp';
		const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);/);
		if (match) {
			const format = match[1].toLowerCase();
			if (format === 'jpeg' || format === 'jpg') return '.jpg';
			if (format === 'png') return '.png';
			if (format === 'gif') return '.gif';
			if (format === 'webp') return '.webp';
			if (format === 'bmp') return '.bmp';
			if (format === 'svg+xml') return '.svg';
			if (format === 'avif') return '.avif';
			return '.' + format;
		}
		return '.webp'; // Default to webp
	}

	function getBaseNameFromPath(filePath) {
		if (!filePath || typeof filePath !== 'string') return null;
		const normalizedPath = filePath.replace(/\\/g, '/');
		const pathParts = normalizedPath.split('/').filter(Boolean);
		return pathParts.length > 0 ? pathParts[pathParts.length - 1] : null;
	}

	function getSaveAsFilename(defaultExt) {
		const storedBaseName = localStorage.getItem('ufo-canvas-save-basename');
		const fallbackBaseName = getBaseNameFromPath(localStorage.getItem('ufo-canvas-current-filename')) || 'download';
		const sourceName = storedBaseName || fallbackBaseName;
		const sourceParts = sourceName.split('.');
		if (sourceParts.length > 1) {
			sourceParts.pop();
		}
		const nameWithoutExt = sourceParts.join('.') || sourceName;
		return `${nameWithoutExt}.${defaultExt}`;
	}

	function generateImageFilename(source = 'generated', extension = '.webp', originalFilename = null) {
		const originalName = getBaseNameFromPath(originalFilename);
		const baseFilename = originalName || `image-${Date.now()}${extension}`;

		// Store the base filename and source in localStorage
		localStorage.setItem('ufo-canvas-current-filename', baseFilename);
		const saveBaseName = getBaseNameFromPath(baseFilename);
		if (saveBaseName) {
			localStorage.setItem('ufo-canvas-save-basename', saveBaseName);
		}
		localStorage.setItem('ufo-canvas-image-source', source);
		currentImageSource = source;
		return baseFilename;
	}

	function setInsertLayerUiLocked(isLocked) {
		saveFileButton.disabled = isLocked || saveFileButton.hasAttribute('aria-busy');
		filterMenuTrigger.classList.toggle('insert-layer-filter-active', isLocked);
		document.getElementById('remove-background-menu-button').classList.toggle('insert-layer-filter-active', isLocked);
		document.getElementById('upscale-menu-button').classList.toggle('insert-layer-filter-active', isLocked);
		document.querySelectorAll('.menu-format-option').forEach(option => { option.disabled = isLocked; });
		if (promptSection) {
			promptSection.querySelectorAll('.format-selection, button:not(#copy-btn):not(#save-btn):not(#save-file-btn)').forEach((element) => {
				element.classList.toggle('disabled', isLocked);
				element.setAttribute('aria-disabled', isLocked ? 'true' : 'false');
			});
		}

		if (modelSelector) {
			modelSelector.classList.toggle('insert-layer-filter-active', isLocked);
		}

		document.getElementById('copy-btn').classList.toggle('insert-layer-export-active', isLocked);
		document.getElementById('save-btn').classList.toggle('insert-layer-export-active', isLocked);

		if (removeBackgroundBtn) {
			removeBackgroundBtn.disabled = removeBackgroundInFlight;
		}

		if (upscaleBtn) {
			upscaleBtn.disabled = upscaleInFlight;
		}

		if (socialResizeTrigger) {
			socialResizeTrigger.disabled = isLocked;
			document.querySelectorAll('#resize-menu-options button').forEach(button => { button.disabled = isLocked; });
		}
	}

	function releaseInsertLayerPreviewUrl() {
		insertLayerImagePreviewUrl = '';
	}

	function setInsertLayerPreviewSource(previewSource, preferredPreviewUrl = '') {
		if (!previewSource) return;

		const imageEl = insertLayerOverlay?.querySelector('.insert-layer-image');
		let nextPreviewUrl = '';

		if (typeof previewSource === 'string') {
			nextPreviewUrl = previewSource;
		} else if (preferredPreviewUrl) {
			nextPreviewUrl = preferredPreviewUrl;
		} else if (typeof previewSource.toDataURL === 'function') {
			nextPreviewUrl = previewSource.toDataURL('image/png');
		} else {
			const sourceWidth = previewSource.naturalWidth || previewSource.videoWidth || previewSource.width;
			const sourceHeight = previewSource.naturalHeight || previewSource.videoHeight || previewSource.height;
			if (!sourceWidth || !sourceHeight) {
				return;
			}

			const previewCanvas = document.createElement('canvas');
			previewCanvas.width = sourceWidth;
			previewCanvas.height = sourceHeight;
			const previewCtx = previewCanvas.getContext('2d');
			previewCtx.clearRect(0, 0, sourceWidth, sourceHeight);
			previewCtx.drawImage(previewSource, 0, 0, sourceWidth, sourceHeight);
			nextPreviewUrl = previewCanvas.toDataURL('image/png');
		}

		insertLayerImage = previewSource;
		insertLayerImagePreviewUrl = nextPreviewUrl;

		if (imageEl) {
			imageEl.src = nextPreviewUrl;
		}
	}

	function setInsertLayerToolbarMode(isActive) {
		if (!imageTools) return;

		const existingMergeButton = imageTools.querySelector('#insert-layer-merge-btn');
		const existingDeleteButton = imageTools.querySelector('#insert-layer-delete-btn');
		Array.from(imageTools.children).forEach((child) => {
			if (child.id !== 'insert-layer-merge-btn' && child.id !== 'insert-layer-delete-btn') {
				child.classList.toggle('insert-layer-tool-hidden', isActive);
			}
		});

		imageTools.classList.toggle('insert-layer-mode', isActive);

		if (isActive) {
			if (!existingMergeButton) {
				const mergeBtn = document.createElement('button');
				mergeBtn.id = 'insert-layer-merge-btn';
				mergeBtn.className = 'tool-btn insert-layer-merge-btn';
				mergeBtn.textContent = 'Merge';
				mergeBtn.addEventListener('click', mergeInsertedLayerIntoCanvas);
				imageTools.appendChild(mergeBtn);
			}
			if (!existingDeleteButton) {
				const deleteBtn = document.createElement('button');
				deleteBtn.id = 'insert-layer-delete-btn';
				deleteBtn.className = 'tool-btn';
				deleteBtn.textContent = 'Delete';
				deleteBtn.addEventListener('click', deleteInsertedLayer);
				imageTools.querySelector('#insert-layer-merge-btn').after(deleteBtn);
			}
			return;
		}

		if (existingMergeButton) {
			existingMergeButton.remove();
		}
		if (existingDeleteButton) {
			existingDeleteButton.remove();
		}
	}

	function getInsertLayerCanvasOffsets() {
		const canvasRect = imageCanvas.getBoundingClientRect();
		const placeholderRect = imagePlaceholder.getBoundingClientRect();

		return {
			canvasRect,
			canvasOffsetX: (canvasRect.left - placeholderRect.left) / uiZoomFactor,
			canvasOffsetY: (canvasRect.top - placeholderRect.top) / uiZoomFactor
		};
	}

	function getInsertLayerPointerPosition(event) {
		if (!insertLayerOverlay) {
			return { x: 0, y: 0 };
		}

		const overlayRect = insertLayerOverlay.getBoundingClientRect();
		const scaleX = imageCanvas.width / overlayRect.width;
		const scaleY = imageCanvas.height / overlayRect.height;

		return {
			x: (event.clientX - overlayRect.left) * scaleX,
			y: (event.clientY - overlayRect.top) * scaleY
		};
	}

	function getInsertLayerLocalPointerPosition(event) {
		const point = getInsertLayerPointerPosition(event);
		if (!insertLayerRotation) {
			return point;
		}

		const centerX = insertLayerBox.x + (insertLayerBox.width / 2);
		const centerY = insertLayerBox.y + (insertLayerBox.height / 2);
		const angle = (-insertLayerRotation * Math.PI) / 180;
		const dx = point.x - centerX;
		const dy = point.y - centerY;

		return {
			x: centerX + (dx * Math.cos(angle)) - (dy * Math.sin(angle)),
			y: centerY + (dx * Math.sin(angle)) + (dy * Math.cos(angle))
		};
	}

	function updateInsertLayerDisplay() {
		if (!insertLayerMode || !insertLayerOverlay) return;

		const { canvasRect, canvasOffsetX, canvasOffsetY } = getInsertLayerCanvasOffsets();
		insertLayerOverlay.style.top = canvasOffsetY + 'px';
		insertLayerOverlay.style.left = canvasOffsetX + 'px';
		insertLayerOverlay.style.width = (canvasRect.width / uiZoomFactor) + 'px';
		insertLayerOverlay.style.height = (canvasRect.height / uiZoomFactor) + 'px';

		const overlayRect = insertLayerOverlay.getBoundingClientRect();
		const scaleX = overlayRect.width / uiZoomFactor / imageCanvas.width;
		const scaleY = overlayRect.height / uiZoomFactor / imageCanvas.height;
		const boxEl = insertLayerOverlay.querySelector('.insert-layer-box');
		const visualEl = insertLayerOverlay.querySelector('.insert-layer-visual');

		if (!boxEl) return;

		boxEl.style.left = (insertLayerBox.x * scaleX) + 'px';
		boxEl.style.top = (insertLayerBox.y * scaleY) + 'px';
		boxEl.style.width = (insertLayerBox.width * scaleX) + 'px';
		boxEl.style.height = (insertLayerBox.height * scaleY) + 'px';

		if (visualEl) {
			visualEl.style.transform = `rotate(${insertLayerRotation}deg)`;
		}
	}

	function normalizeInsertLayerBox(box) {
		if (!box) {
			return { x: 0, y: 0, width: 1, height: 1 };
		}

		const normalizedWidth = Math.max(1, Math.round(box.width));
		const normalizedHeight = Math.max(1, Math.round(box.height));

		return {
			x: Math.round(box.x),
			y: Math.round(box.y),
			width: normalizedWidth,
			height: normalizedHeight
		};
	}

	function createInsertLayerSnapshot() {
		return {
			...insertLayerBox,
			rotation: insertLayerRotation,
			previewUrl: insertLayerImagePreviewUrl || insertLayerImage?.src || '',
			aspectRatio: insertLayerAspectRatio
		};
	}

	function restoreInsertLayerSnapshot(state) {
		if (!state) return;

		insertLayerBox = {
			x: state.x,
			y: state.y,
			width: state.width,
			height: state.height
		};
		insertLayerRotation = state.rotation || 0;

		const applyRestoredDisplay = () => {
			if (state.aspectRatio) {
				insertLayerAspectRatio = state.aspectRatio;
			}
			updateInsertLayerDisplay();
			updateHistoryButtons();
		};

		const previewUrl = state.previewUrl || '';
		if (!previewUrl || previewUrl === insertLayerImagePreviewUrl) {
			applyRestoredDisplay();
			return;
		}

		const restoreToken = ++insertLayerRestoreToken;
		const restoredImage = new Image();
		restoredImage.onload = function () {
			if (!insertLayerMode || restoreToken !== insertLayerRestoreToken) {
				return;
			}

			setInsertLayerPreviewSource(restoredImage, previewUrl);
			applyRestoredDisplay();
		};
		restoredImage.onerror = function () {
			console.error('Failed to restore floating image history state');
			if (restoreToken === insertLayerRestoreToken) {
				applyRestoredDisplay();
			}
		};
		restoredImage.src = previewUrl;
	}

	function pushInsertLayerSnapshot() {
		if (!insertLayerMode) return;

		const snapshot = createInsertLayerSnapshot();
		const prev = insertLayerSessionHistory[insertLayerSessionIndex];
		const same =
			prev &&
			prev.x === snapshot.x &&
			prev.y === snapshot.y &&
			prev.width === snapshot.width &&
			prev.height === snapshot.height &&
			prev.rotation === snapshot.rotation &&
			prev.previewUrl === snapshot.previewUrl &&
			prev.aspectRatio === snapshot.aspectRatio;

		if (same) return;

		insertLayerSessionHistory = insertLayerSessionHistory.slice(0, insertLayerSessionIndex + 1);
		insertLayerSessionHistory.push(snapshot);
		insertLayerSessionIndex = insertLayerSessionHistory.length - 1;
		updateHistoryButtons();
	}

	function handleInsertLayerMouseMove(event) {
		if (!insertLayerMode || !activeInsertLayerHandle || !insertLayerDragStart) return;

		event.preventDefault();

		const start = insertLayerDragStart;

		if (activeInsertLayerHandle === 'move') {
			const point = getInsertLayerPointerPosition(event);
			insertLayerBox.x = start.boxX + (point.x - start.mouseX);
			insertLayerBox.y = start.boxY + (point.y - start.mouseY);
			updateInsertLayerDisplay();
			return;
		}

		if (activeInsertLayerHandle === 'rotate') {
			const point = getInsertLayerPointerPosition(event);
			const currentPointerAngle = Math.atan2(point.y - start.centerY, point.x - start.centerX);
			insertLayerRotation = start.startRotation + ((currentPointerAngle - start.pointerAngle) * 180 / Math.PI);
			updateInsertLayerDisplay();
			return;
		}

		if (['n', 's', 'e', 'w'].includes(activeInsertLayerHandle)) {
			const point = getInsertLayerPointerPosition(event);
			const angle = insertLayerRotation * Math.PI / 180;
			const cos = Math.cos(angle);
			const sin = Math.sin(angle);
			const dx = point.x - start.canvasMouseX;
			const dy = point.y - start.canvasMouseY;
			const horizontal = activeInsertLayerHandle === 'e' || activeInsertLayerHandle === 'w';
			const direction = activeInsertLayerHandle === 'e' || activeInsertLayerHandle === 's' ? 1 : -1;
			const distance = horizontal ? dx * cos + dy * sin : -dx * sin + dy * cos;
			const initialSize = horizontal ? start.boxWidth : start.boxHeight;
			const nextSize = Math.max(Math.min(insertLayerMinSize, initialSize), initialSize + direction * distance);
			const centerShift = direction * (nextSize - initialSize) / 2;
			const width = horizontal ? nextSize : start.boxWidth;
			const height = horizontal ? start.boxHeight : nextSize;
			insertLayerBox = {
				x: start.boxX + start.boxWidth / 2 + centerShift * (horizontal ? cos : -sin) - width / 2,
				y: start.boxY + start.boxHeight / 2 + centerShift * (horizontal ? sin : cos) - height / 2,
				width,
				height
			};
			insertLayerAspectRatio = width / height;
			updateInsertLayerDisplay();
			return;
		}

		const point = getInsertLayerLocalPointerPosition(event);

		const anchorX = start.anchorX;
		const anchorY = start.anchorY;
		const rawWidth = Math.abs(point.x - anchorX);
		const rawHeight = Math.abs(point.y - anchorY);
		const scaleFromWidth = rawWidth / start.boxWidth;
		const scaleFromHeight = rawHeight / start.boxHeight;
		const minWidth = Math.min(insertLayerMinSize, start.boxWidth);
		let nextWidth = start.boxWidth * Math.max(scaleFromWidth, scaleFromHeight);

		nextWidth = Math.max(minWidth, nextWidth);
		const nextHeight = nextWidth / insertLayerAspectRatio;

		if (activeInsertLayerHandle === 'se') {
			insertLayerBox.x = anchorX;
			insertLayerBox.y = anchorY;
		} else if (activeInsertLayerHandle === 'sw') {
			insertLayerBox.x = anchorX - nextWidth;
			insertLayerBox.y = anchorY;
		} else if (activeInsertLayerHandle === 'ne') {
			insertLayerBox.x = anchorX;
			insertLayerBox.y = anchorY - nextHeight;
		} else {
			insertLayerBox.x = anchorX - nextWidth;
			insertLayerBox.y = anchorY - nextHeight;
		}

		insertLayerBox.width = nextWidth;
		insertLayerBox.height = nextHeight;
		updateInsertLayerDisplay();
	}

	function handleInsertLayerMouseUp() {
		if (!insertLayerMode) return;
		insertLayerBox = normalizeInsertLayerBox(insertLayerBox);
		insertLayerAspectRatio = insertLayerBox.width / insertLayerBox.height;
		if (activeInsertLayerHandle === 'rotate') {
			insertLayerRotation = Math.round(insertLayerRotation * 10) / 10;
		}
		updateInsertLayerDisplay();
		// Removed for simplicity: floating-layer adjustments are not Undo steps.
		// pushInsertLayerSnapshot();
		activeInsertLayerHandle = null;
		insertLayerDragStart = null;
	}

	function createInsertLayerOverlay() {
		const { canvasRect, canvasOffsetX, canvasOffsetY } = getInsertLayerCanvasOffsets();
		insertLayerOverlay = document.createElement('div');
		insertLayerOverlay.id = 'insert-layer-overlay';
		insertLayerOverlay.style.top = canvasOffsetY + 'px';
		insertLayerOverlay.style.left = canvasOffsetX + 'px';
		insertLayerOverlay.style.width = (canvasRect.width / uiZoomFactor) + 'px';
		insertLayerOverlay.style.height = (canvasRect.height / uiZoomFactor) + 'px';

		const boxEl = document.createElement('div');
		boxEl.className = 'insert-layer-box';

		const visualEl = document.createElement('div');
		visualEl.className = 'insert-layer-visual';

		const imageEl = document.createElement('img');
		imageEl.className = 'insert-layer-image';
		imageEl.src = insertLayerImagePreviewUrl || insertLayerImage.src;
		imageEl.draggable = false;
		visualEl.appendChild(imageEl);

		[
			{ name: 'rotate', cursor: 'grab', style: 'top: -38px; left: 50%; transform: translateX(-50%);', label: '↻' },
			{ name: 'nw', cursor: 'nwse-resize', style: 'top: -7px; left: -7px;' },
			{ name: 'ne', cursor: 'nesw-resize', style: 'top: -7px; right: -7px;' },
			{ name: 'se', cursor: 'nwse-resize', style: 'bottom: -7px; right: -7px;' },
			{ name: 'sw', cursor: 'nesw-resize', style: 'bottom: -7px; left: -7px;' },
			{ name: 'n', cursor: 'ns-resize', style: 'top: -7px; left: 50%; transform: translateX(-50%);' },
			{ name: 's', cursor: 'ns-resize', style: 'bottom: -7px; left: 50%; transform: translateX(-50%);' },
			{ name: 'e', cursor: 'ew-resize', style: 'right: -7px; top: 50%; transform: translateY(-50%);' },
			{ name: 'w', cursor: 'ew-resize', style: 'left: -7px; top: 50%; transform: translateY(-50%);' }
		].forEach((handle) => {
			const handleEl = document.createElement('div');
			handleEl.className = handle.name === 'rotate'
				? 'insert-layer-handle insert-layer-rotate-handle'
				: 'insert-layer-handle';
			handleEl.dataset.handle = handle.name;
			handleEl.style.cursor = handle.cursor;
			handleEl.style.cssText += handle.style;
			if (handle.label) {
				handleEl.textContent = handle.label;
			}
			visualEl.appendChild(handleEl);
		});

		boxEl.appendChild(visualEl);

		visualEl.addEventListener('mousedown', (event) => {
			if (!insertLayerMode) return;
			if (event.button !== 0) return;

			event.preventDefault();
			event.stopPropagation();

			const handleEl = event.target.closest('.insert-layer-handle');
			activeInsertLayerHandle = handleEl ? handleEl.dataset.handle : 'move';

			if (activeInsertLayerHandle === 'rotate') {
				const point = getInsertLayerPointerPosition(event);
				const centerX = insertLayerBox.x + (insertLayerBox.width / 2);
				const centerY = insertLayerBox.y + (insertLayerBox.height / 2);
				insertLayerDragStart = {
					centerX,
					centerY,
					pointerAngle: Math.atan2(point.y - centerY, point.x - centerX),
					startRotation: insertLayerRotation
				};
				return;
			}

			const point = activeInsertLayerHandle === 'move'
				? getInsertLayerPointerPosition(event)
				: getInsertLayerLocalPointerPosition(event);

			const canvasPoint = getInsertLayerPointerPosition(event);
			insertLayerDragStart = {
				canvasMouseX: canvasPoint.x,
				canvasMouseY: canvasPoint.y,
				mouseX: point.x,
				mouseY: point.y,
				boxX: insertLayerBox.x,
				boxY: insertLayerBox.y,
				boxWidth: insertLayerBox.width,
				boxHeight: insertLayerBox.height,
				anchorX: handleEl
					? (handleEl.dataset.handle === 'nw' || handleEl.dataset.handle === 'sw'
						? insertLayerBox.x + insertLayerBox.width
						: insertLayerBox.x)
					: 0,
				anchorY: handleEl
					? (handleEl.dataset.handle === 'nw' || handleEl.dataset.handle === 'ne'
						? insertLayerBox.y + insertLayerBox.height
						: insertLayerBox.y)
					: 0
			};
		});

		insertLayerOverlay.appendChild(boxEl);
		imagePlaceholder.appendChild(insertLayerOverlay);

		document.addEventListener('mousemove', handleInsertLayerMouseMove);
		document.addEventListener('mouseup', handleInsertLayerMouseUp);

		insertLayerKeydownHandler = function (event) {
			if (event.key === 'Escape') {
				event.preventDefault();
				exitInsertLayerMode();
			} else if (event.key === 'Enter') {
				event.preventDefault();
				mergeInsertedLayerIntoCanvas();
			}
		};
		document.addEventListener('keydown', insertLayerKeydownHandler, true);

		insertLayerResizeHandler = () => {
			updateInsertLayerDisplay();
		};
		window.addEventListener('resize', insertLayerResizeHandler);

		updateInsertLayerDisplay();
	}

	function startInsertLayerSession(img, initialBox = null) {
		exitAllToolModes();

		insertLayerRestoreToken++;
		insertLayerMode = true;
		insertLayerImage = img;
		releaseInsertLayerPreviewUrl();
		insertLayerImagePreviewUrl = img.src;
		insertLayerAspectRatio = img.width > 0 && img.height > 0 ? img.width / img.height : 1;
		insertLayerRotation = 0;

		const { canvasRect } = getInsertLayerCanvasOffsets();
		const displayToCanvasScaleX = imageCanvas.width / (canvasRect.width / uiZoomFactor);
		const displayToCanvasScaleY = imageCanvas.height / (canvasRect.height / uiZoomFactor);
		const maxDisplayWidth = canvasRect.width / uiZoomFactor * 0.5;
		const maxDisplayHeight = canvasRect.height / uiZoomFactor * 0.5;
		const initialDisplayScale = Math.min(1, maxDisplayWidth / img.width, maxDisplayHeight / img.height);
		const displayWidth = img.width * initialDisplayScale;
		const displayHeight = img.height * initialDisplayScale;
		const width = displayWidth * displayToCanvasScaleX;
		const height = displayHeight * displayToCanvasScaleY;

		insertLayerBox = normalizeInsertLayerBox({
			x: (imageCanvas.width - width) / 2,
			y: (imageCanvas.height - height) / 2,
			width,
			height
		});
		if (initialBox) {
			insertLayerBox = normalizeInsertLayerBox(initialBox);
		}
		insertLayerSessionHistory = [createInsertLayerSnapshot()];
		insertLayerSessionIndex = 0;

		setActiveToolHistoryAdapter({
			canUndo: () => insertLayerSessionIndex > 0,
			canRedo: () => insertLayerSessionIndex < insertLayerSessionHistory.length - 1,
			undo: () => {
				if (insertLayerSessionIndex > 0) {
					insertLayerSessionIndex--;
					restoreInsertLayerSnapshot(insertLayerSessionHistory[insertLayerSessionIndex]);
				}
				updateHistoryButtons();
			},
			redo: () => {
				if (insertLayerSessionIndex < insertLayerSessionHistory.length - 1) {
					insertLayerSessionIndex++;
					restoreInsertLayerSnapshot(insertLayerSessionHistory[insertLayerSessionIndex]);
				}
				updateHistoryButtons();
			}
		});

		setInsertLayerUiLocked(true);
		setInsertLayerToolbarMode(true);
		hideHistoryControls();
		hidePlaceholderContent();
		imagePlaceholder.classList.add('insert-layer-active');
		imageCanvas.style.cursor = 'default';
		createInsertLayerOverlay();
		updateHistoryButtons();
	}

	function exitInsertLayerMode() {
		if (!insertLayerMode && !insertLayerOverlay) return;
		if (detectedObjectCanvasBeforeCut) {
			ctx.putImageData(detectedObjectCanvasBeforeCut, 0, 0);
			detectedObjectCanvasBeforeCut = null;
		}

		insertLayerRestoreToken++;
		insertLayerMode = false;
		activeInsertLayerHandle = null;
		insertLayerDragStart = null;
		insertLayerImage = null;
		releaseInsertLayerPreviewUrl();
		insertLayerAspectRatio = 1;
		insertLayerRotation = 0;
		insertLayerSessionHistory = [];
		insertLayerSessionIndex = -1;

		document.removeEventListener('mousemove', handleInsertLayerMouseMove);
		document.removeEventListener('mouseup', handleInsertLayerMouseUp);
		if (insertLayerKeydownHandler) {
			document.removeEventListener('keydown', insertLayerKeydownHandler, true);
			insertLayerKeydownHandler = null;
		}
		if (insertLayerResizeHandler) {
			window.removeEventListener('resize', insertLayerResizeHandler);
			insertLayerResizeHandler = null;
		}

		if (insertLayerOverlay) {
			insertLayerOverlay.remove();
			insertLayerOverlay = null;
		}

		imagePlaceholder.classList.remove('insert-layer-active');
		imageCanvas.style.cursor = '';
		setActiveToolHistoryAdapter(null);
		setInsertLayerToolbarMode(false);
		setInsertLayerUiLocked(false);

		if (!currentImage) {
			showDefaultPlaceholder();
		} else {
			hidePlaceholderContent();
			showHistoryControls();
		}

		updateHistoryButtons();
	}

	async function deleteInsertedLayer() {
		if (!insertLayerMode) return;
		if (removeBackgroundInFlight) {
			trigger_notice('Wait for Remove Background to finish');
			return;
		}
		if (upscaleInFlight) {
			trigger_notice('Wait for Restore Detail to finish');
			return;
		}

		if (!detectedObjectCanvasBeforeCut) {
			exitInsertLayerMode();
			return;
		}

		detectedObjectCanvasBeforeCut = null;
		lastOperation = null;
		const imageDataUrl = cloneCanvasDataUrl();
		const image = new Image();
		image.src = imageDataUrl;
		currentImage = image;
		originalImageData = imageDataUrl;
		window.ufoPaintCurrentImage = image;

		exitInsertLayerMode();
		saveToHistory();
	}

	async function mergeInsertedLayerIntoCanvas() {
		if (!insertLayerMode || !insertLayerImage) return;
		if (removeBackgroundInFlight) {
			trigger_notice('Wait for Remove Background to finish');
			return;
		}
		if (upscaleInFlight) {
			trigger_notice('Wait for Restore Detail to finish');
			return;
		}
		insertLayerBox = normalizeInsertLayerBox(insertLayerBox);
		updateInsertLayerDisplay();
		const isDetectedObject = !!detectedObjectCanvasBeforeCut;
		detectedObjectCanvasBeforeCut = null;

		lastOperation = null;
		// Removed for simplicity: do not save the temporary floating-image session in Undo history.
		// commitHistoryState(createMergeSessionHistoryState(), {
		// 	overwrite: shouldOverwriteCurrentHistoryState('merge-session'),
		// 	persist: false
		// });
		const centerX = insertLayerBox.x + (insertLayerBox.width / 2);
		const centerY = insertLayerBox.y + (insertLayerBox.height / 2);
		const angle = (insertLayerRotation * Math.PI) / 180;
		ctx.save();
		ctx.translate(centerX, centerY);
		ctx.rotate(angle);
		ctx.drawImage(
			insertLayerImage,
			-insertLayerBox.width / 2,
			-insertLayerBox.height / 2,
			insertLayerBox.width,
			insertLayerBox.height
		);
		ctx.restore();

		const mergedDataUrl = cloneCanvasDataUrl();
		const mergedImg = new Image();
		mergedImg.src = mergedDataUrl;
		currentImage = mergedImg;
		originalImageData = mergedDataUrl;
		window.ufoPaintCurrentImage = mergedImg;

		saveToHistory();
		exitInsertLayerMode();
		if (!isDetectedObject) await checkUserReviewPrompt();
	}

	// Display uploaded image
	// originalFilename parameter allows preserving the filename from chat images
	// Replaces the canvas by default. If overlay images are enabled, inserts over the current image.
	// @deprecated The fifth parameter, forceReplace, is ignored. Keep insertBox in the sixth position.
	async function displayImage(src, source = 'generated', extension = null, originalFilename = null, forceReplace = false, insertBox = null, file = {}) {
		canRecoverSession = false;
		lastOperation = null;
		showLoadingPlaceholder();
		// Show loading cursor while image loads
		document.body.style.cursor = 'wait';

		const img = new Image();
		img.src = src;
		let metadata = {};
		try {
			await img.decode();
			if (!(currentImage && source !== 'selected' && (canvasOverlayImagesEnabled || insertBox))) {
				const comma = src.indexOf(',');
				if (src.startsWith('data:') && src.slice(0, comma).endsWith(';base64')) {
					metadata = readImageMetadata(atob(src.slice(comma + 1)));
				} else {
					const response = await fetch(src);
					if (!response.ok) throw new Error(`Could not read the source image (HTTP ${response.status}).`);
					const buffer = new Uint8Array(await response.arrayBuffer());
					const chunks = [];
					for (let start = 0; start < buffer.length; start += 32768) {
						chunks.push(String.fromCharCode(...buffer.subarray(start, start + 32768)));
					}
					metadata = readImageMetadata(chunks.join(''));
				}
			}
		} catch (error) {
			console.error(`[Canvas] image-load-failed | source=${source} | filename=${originalFilename || 'generated'} | error=${error.name}: ${error.message}`);
			trigger_error(`Image load failed: ${error.message}`);
			document.body.style.cursor = '';
			if (!currentImage) {
				showDefaultPlaceholder();
			} else {
				hidePlaceholderContent();
			}
			return false;
		}

		if (currentImage && source !== 'selected' && (canvasOverlayImagesEnabled || insertBox)) {
			console.log(`[Canvas] image-load-complete | source=${source} | filename=${originalFilename || 'generated'} | width=${img.width} | height=${img.height} | mode=overlay`);
			hidePlaceholderContent();
			document.body.style.cursor = '';
			startInsertLayerSession(img, insertBox);
			if (source === 'object-detection') await checkUserReviewPrompt();
			return true;
		}

		if (currentImage) {
			clearEditingSession();
		}

		// Cap very large imported images so the canvas stays fast and fits localStorage recovery.
		const maxImportDimension = 2560;
		const maxSourceDimension = Math.max(img.width, img.height);
		const importScale = maxSourceDimension > maxImportDimension ? maxImportDimension / maxSourceDimension : 1;
		const targetWidth = Math.max(1, Math.round(img.width * importScale));
		const targetHeight = Math.max(1, Math.round(img.height * importScale));
		imageCanvas.width = targetWidth;
		imageCanvas.height = targetHeight;
		ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

		currentImage = img;
		originalImageData = src;
		activeImageMetadata = metadata;
		document.getElementById('remove-metadata-button').disabled = false;
		window.ufoPaintCurrentImage = img;

		// Preserve the imported filename independently of the selected export format.
		const imageExtension = originalFilename && (source === 'inserted-from-chat' || source === 'vscode')
			? (extension || getExtensionFromDataURL(src))
			: getExtensionForCanvasFormat();
		canvasFile = file;
		saveFileButton.classList.toggle('missing-path', !file.path);
		generateImageFilename(source, imageExtension, originalFilename);
		if (originalFilename) {
			localStorage.setItem('ufo-canvas-save-basename', getBaseNameFromPath(originalFilename));
		}

		history = [];
		historyIndex = -1;
		saveToHistory();
		imageCanvas.style.display = 'block';
		hidePlaceholderContent();
		document.body.style.cursor = '';
		console.log(`[Canvas] image-load-complete | source=${source} | filename=${localStorage.getItem('ufo-canvas-current-filename') || originalFilename || 'generated'} | width=${targetWidth} | height=${targetHeight} | mode=replace`);
		if (location.protocol === 'chrome-extension:') {
			document.getElementById('move-image-btn').classList.add('move-hint-ready');
			trigger_correct_permanent('Image detected! You can now drag images directly from the sidebar onto your page without Save As. Try it by dragging the ↔️ Move button.', true);
		}
		return true;
	}

	// Make displayImage accessible globally for Chrome extension
	window.ufoPaintDisplayImage = displayImage;

	// App-specific receiver for the shared camera.html / camera.js / camera.css component.
	window.onCameraPhoto = async ({ dataUrl }) => {
		const inserted = await displayImage(dataUrl, 'camera', '.jpg');
		if (!inserted) throw new Error('The photo could not be loaded into the editor.');
	};

	let cameraPopup = null;
	document.getElementById('camera-btn').addEventListener('click', () => {
		if (typeof window.acquireVsCodeApi === 'function' || window.isJetBrainsWebview) return;
		if (cameraPopup && !cameraPopup.closed) {
			cameraPopup.focus();
			return;
		}
		cameraPopup = window.open('camera.html', '_blank', 'popup,width=720,height=640');
		if (!cameraPopup) trigger_error('The camera popup was blocked. Allow popups and try again.');
	});

	window.ufoPaintApplyDetectedObjectInpainting = function (preparedObject, pixels, width, height) {
		if (!preparedObject || !pixels || width !== imageCanvas.width || height !== imageCanvas.height) {
			return false;
		}

		detectedObjectCanvasBeforeCut = ctx.getImageData(0, 0, imageCanvas.width, imageCanvas.height);
		const inpaintedPixels = new Uint8ClampedArray(preparedObject.originalPixels);
		for (let pixel = 0; pixel < preparedObject.mask.length; pixel++) {
			if (!preparedObject.mask[pixel]) continue;
			const offset = pixel * 4;
			inpaintedPixels[offset] = pixels[offset];
			inpaintedPixels[offset + 1] = pixels[offset + 1];
			inpaintedPixels[offset + 2] = pixels[offset + 2];
		}
		const inpaintedImage = new ImageData(inpaintedPixels, width, height);
		ctx.putImageData(inpaintedImage, 0, 0);
		const inpaintedDataUrl = imageCanvas.toDataURL('image/png');
		syncCurrentImageFromDataUrl(inpaintedDataUrl);
		originalImageData = inpaintedDataUrl;

		displayImage(
			preparedObject.objectDataUrl,
			'object-detection',
			'png',
			null,
			undefined,
			preparedObject.box
		);
		return true;
	};

	window.ufoPaintApplyErasing = function (selection, pixels, width, height) {
		if (width !== imageCanvas.width || height !== imageCanvas.height || pixels.length !== width * height * 4) return false;
		const currentPixels = ctx.getImageData(0, 0, width, height).data;
		// Discard results if another operation changed the image while the worker ran.
		if (currentPixels.some((value, index) => value !== selection.originalPixels[index])) return false;
		for (let pixel = 0; pixel < selection.mask.length; pixel++) {
			if (!selection.mask[pixel]) continue;
			const offset = pixel * 4;
			currentPixels[offset] = pixels[offset];
			currentPixels[offset + 1] = pixels[offset + 1];
			currentPixels[offset + 2] = pixels[offset + 2];
		}
		ctx.putImageData(new ImageData(currentPixels, width, height), 0, 0);
		syncCurrentImageFromDataUrl(imageCanvas.toDataURL('image/png'));
		saveToHistory();
		return true;
	};

	let ideImports = Promise.resolve();
	window.addEventListener('message', ({ data }) => {
		if (data?.type === 'canvas-startup-complete' && window.vscode) {
			loadStateFromStorage();
			return;
		}
		if (data?.type !== 'ODYSSEY_ADD_TO_CANVAS' || !data.imageData) return;
		canRecoverSession = false;
		ideImports = ideImports.then(async () => {
			await canvasOverlayImagesReady;
			showCanvasScreen();
			const projectFile = window.vscode && data.source === 'vscode' && data.filename;
			const originalPath = window.vscode && typeof data.originalPath === 'string'
				? data.originalPath : projectFile ? '/' + projectFile : null;
			await displayImage(data.imageData, data.source || 'vscode-file', null,
				String(data.filename || '').replace(/\\/g, '/').split('/').pop() || null,
				false, null, { path: originalPath });
		}).catch(error => {
			console.error(`[Canvas] import failed | filename=${data.filename} | code=${error.code} | error=${error.message}`);
			trigger_error(error.message);
		});
	});

	const hasFileLaunchQueue = 'launchQueue' in window && 'LaunchParams' in window && 'files' in LaunchParams.prototype;
	const launchUrl = new URL(location.href);
	const openingFile = hasFileLaunchQueue && launchUrl.searchParams.get('open-image') === '1';
	if (openingFile) {
		launchUrl.searchParams.delete('open-image');
		window.history.replaceState(window.history.state, '', launchUrl);
	}

	if (typeof window.desktopNextImage === 'function') {
		let importing = false;
		let notified = false;
		async function openDesktopImages() {
			notified = true;
			if (importing) return;
			importing = true;
			try {
				while (notified) {
					notified = false;
					for (;;) {
						const response = await window.desktopNextImage();
						if (response.status === 204) break;
						const dropped = response.headers.get('X-Image-Source') === 'dropped';
						if (dropped) dropScreen?.classList.remove('on');
						canRecoverSession = false;
						const filename = decodeURIComponent(response.headers.get('X-Image-Name') || '');
						if (!filename) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
						try {
							if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
							const image = await response.blob();
							showCanvasScreen();
							const path = decodeURIComponent(response.headers.get('X-Image-Path') || '');
							const handle = path ? new window.FileSystemFileHandle(getBaseNameFromPath(path), path) : null;
							await handleFiles([new File([image], filename, { type: image.type })], dropped ? 'dropped' : 'selected', handle);
						} catch (error) {
							const message = document.createElement('span');
							message.textContent = `${filename}: ${error.message}`;
							console.error(`[Desktop] ${message.textContent} | code=${error.code}`);
							trigger_error(message.innerHTML);
						}
					}
				}
			} catch (error) {
				console.error(`[Desktop] open image failed | code=${error.code} | error=${error.message}`);
				trigger_error(error.message);
			} finally {
				importing = false;
			}
		}
		window.addEventListener('desktop-images-available', () => {
			canRecoverSession = false;
			void openDesktopImages();
		});
		void openDesktopImages().then(loadStateFromStorage);
	} else if (window.vscode) {
		if (!window.isJetBrainsWebview) window.vscode.postMessage({ type: 'canvas-ready' });
	} else if (location.protocol === 'chrome-extension:') {
		void tryPickupPendingCanvasImage('startup').then(loadStateFromStorage);
	} else if (!openingFile) {
		loadStateFromStorage();
	}

	if (hasFileLaunchQueue) {
		launchQueue.setConsumer(async (launchParams) => {
			if (!launchParams.files?.length) {
				if (openingFile) loadStateFromStorage();
				return;
			}
			canRecoverSession = false;
			for (const fileHandle of launchParams.files || []) {
				try {
					const file = await fileHandle.getFile();
					showCanvasScreen();
					await handleFiles([file], 'selected');
				} catch (error) {
					console.error(`[Canvas] open failed | filename=${fileHandle.name} | code=${error.code} | error=${error.message}`);
					trigger_error(error.message);
				}
			}
		});
	}



	// New Draft button functionality
	const newDraftButton = document.getElementById('new-image-top-bar-button');
	if (newDraftButton) {
		newDraftButton.addEventListener('click', function (e) {
			e.preventDefault();
			closeSettingsPanelUI();
			clearEditingSession();
		});
	}

	// Tool button events
	if (typeof window.acquireVsCodeApi === 'function' || window.isJetBrainsWebview) {
		const batchButton = document.getElementById('batch-button');
		if (batchButton) {
			batchButton.removeAttribute('href');
			batchButton.removeAttribute('target');
			batchButton.addEventListener('click', event => {
				event.preventDefault();
				event.stopPropagation();
				trigger_notice(`Bulk Edit is available in the desktop app. <a href="${APP_MICROSOFT_STORE_URL}" target="_blank" rel="noopener">Get LunaCrop from the Microsoft Store</a>.`);
			});
		}
	}
	document.querySelectorAll('#nav [data-canvas-action]').forEach(button => {
		button.addEventListener('click', () => {
			closeMenuPanelUI();
			document.getElementById(button.dataset.canvasAction).click();
		});
	});

	document.getElementById('remove-metadata-button').addEventListener('click', () => {
		closeMenuPanelUI();
		if (!Object.keys(activeImageMetadata).length) {
			trigger_notice('No personal metadata to remove.');
			return;
		}
		activeImageMetadata = {};
		window.saveStateToStorage();
		prepareMoveImage();
		trigger_notice('Metadata removed.');
	});

	document.getElementById('crop-btn').addEventListener('click', () => {
		if (currentImage) {
			// Toggle: if already in crop mode, exit it
			if (cropMode && cropOverlayMode === 'crop') {
				exitCropMode();
			} else {
				// Exit all other tool modes
				exitAllToolModes();
				enableCropMode('crop');
			}
		}
	});

	document.getElementById('collapse-btn').addEventListener('click', () => {
		if (!currentImage) return;
		const closing = cropMode && cropOverlayMode === 'collapse';
		exitAllToolModes();
		if (!closing) {
			enableCropMode('collapse');
			trigger_notice('Please drag to select a strip. Confirm to remove the red area and close the gap.');
		}
	});

	document.getElementById('text-btn').addEventListener('click', () => {
		if (currentImage) {
			// Toggle: if already in text mode, exit it
			if (textMode) {
				exitTextMode();
			} else {
				// Exit all other tool modes
				exitAllToolModes();
				enableTextMode();
			}
		}
	});

	document.getElementById('resize-btn').addEventListener('click', () => {
		if (currentImage) {
			// Toggle: if already in resize mode, exit it
			if (resizeMode) {
				exitResizeMode();
			} else {
				// Exit all other tool modes first
				exitAllToolModes();
				// Note: Don't exit resize mode here as we're entering it
				resizeImage();
			}
		}
	});

	document.getElementById('color-to-alpha-btn').addEventListener('click', () => {
		if (currentImage) {
			// Toggle: if already in color to alpha mode, exit it
			if (colorToAlphaMode) {
				exitColorToAlphaMode();
			} else {
				// Exit all other tool modes first
				exitAllToolModes();
				colorToAlpha();
			}
		}
	});

	document.getElementById('brush-btn').addEventListener('click', () => {
		if (currentImage) {
			// Toggle: if already in brush mode, exit it
			if (brushMode) {
				exitBrushMode();
			} else {
				// Exit all other tool modes first
				exitAllToolModes();
				enableBrushMode();
			}
		}
	});

	document.getElementById('arrow-btn').addEventListener('click', () => {
		if (currentImage) {
			// Toggle: if already in arrow mode, exit it
			if (arrowMode) {
				exitArrowMode();
			} else {
				// Exit all other tool modes first
				exitAllToolModes();
				enableArrowMode();
			}
		}
	});

	document.getElementById('rotate-btn').addEventListener('click', async () => {
		if (closeRotation) {
			closeRotation();
			return;
		}
		if (currentImage) {
			// Exit all tool modes before applying transformation
			exitAllToolModes();
			rotateImage();
		}
	});

	document.getElementById('mirror-menu-button').addEventListener('click', () => {
		if (currentImage) {
			// Exit all tool modes before applying transformation
			exitAllToolModes();
			mirrorImage();
			closeMenuPanelUI();
		}
	});

	function createCanvasExportSource(format) {
		if (!insertLayerMode || !insertLayerImage) {
			exitAllToolModes();
			return imageCanvas;
		}

		if (removeBackgroundInFlight || upscaleInFlight) {
			throw new Error('Wait for image processing to finish');
		}

		const width = insertLayerBox.width;
		const height = insertLayerBox.height;
		const angle = insertLayerRotation * Math.PI / 180;
		const cos = Math.abs(Math.cos(angle));
		const sin = Math.abs(Math.sin(angle));
		const exportCanvas = document.createElement('canvas');
		exportCanvas.width = Math.max(1, Math.ceil(width * cos + height * sin - 1e-10));
		exportCanvas.height = Math.max(1, Math.ceil(width * sin + height * cos - 1e-10));
		const exportContext = exportCanvas.getContext('2d');
		if (format === 'jpeg') {
			exportContext.fillStyle = '#ffffff';
			exportContext.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
		}
		exportContext.translate(exportCanvas.width / 2, exportCanvas.height / 2);
		exportContext.rotate(angle);
		exportContext.drawImage(insertLayerImage, -width / 2, -height / 2, width, height);
		return exportCanvas;
	}

	async function saveCanvasAs(savedFormat) {
		if (currentImage) {
			try {
				if (window.desktopPlatform && !insertLayerMode) {
					await writeCanvasFile(canvasFile, false, savedFormat);
					return;
				}
				const imageCanvas = createCanvasExportSource(savedFormat);

				// Get format settings
				const savedSettings = localStorage.getItem('ufo-canvas-format-settings');
				let settings = {
					png: { compression: 6 },
					jpeg: { quality: 85 },
					webp: { quality: 80, lossless: true }
				};
				if (savedSettings) {
					try {
						settings = JSON.parse(savedSettings);
					} catch (e) { }
				}

				// Convert based on selected format
				let dataUrl;
				let defaultExt;
				let mimeType;
				switch (savedFormat) {
					case 'png':
						dataUrl = await convertToPNG(imageCanvas);
						defaultExt = 'png';
						mimeType = 'image/png';
						break;
					case 'jpeg':
						dataUrl = await convertToJPEG(imageCanvas, 0.85);
						defaultExt = 'jpg';
						mimeType = 'image/jpeg';
						break;
					case 'webp':
					default:
						dataUrl = await convertToWebP(imageCanvas, 0.8, false);
						defaultExt = 'webp';
						mimeType = 'image/webp';
				}

				dataUrl = withImageMetadata(dataUrl, imageCanvas.width, imageCanvas.height);
				const filename = getSaveAsFilename(defaultExt);
				const isVsCodeWebview = !!(window.vscode || typeof acquireVsCodeApi !== 'undefined');
				const isNativeDesktop = window.desktopPlatform === 'linux' || window.desktopPlatform === 'darwin';
				if (isVsCodeWebview || isNativeDesktop) {
					const host = isNativeDesktop ? window.desktopHost : (window.vscode || vscodeApi);
					if (!host) {
						throw new Error(isNativeDesktop ? 'Desktop host not available' : 'VS Code API not available');
					}

					const requestId = `save_as_${Date.now()}_${Math.random().toString(36).slice(2)}`;
					const saveResult = await new Promise((resolve, reject) => {
						const handleMessage = (event) => {
							const message = event.data;
							if (!message || message.type !== 'save-as-image-result' || !message.data || message.data.requestId !== requestId) {
								return;
							}

							window.removeEventListener('message', handleMessage);
							if (message.data.error) {
								reject(new Error(message.data.error));
								return;
							}
							resolve(message.data);
						};

						window.addEventListener('message', handleMessage);
						host.postMessage({
							type: 'save-as-image',
							requestId,
							filename,
							mimeType,
							base64Data: String(dataUrl).split(',')[1] || ''
						});
					});
					if (saveResult.cancelled) return;
					console.log(`[Canvas] export-complete | action=${isNativeDesktop ? 'desktop' : 'vscode'}-save-as | format=${savedFormat} | filename=${saveResult?.filename || filename} | dataUrlLength=${String(dataUrl || '').length}`);
					return;
				}

				// Download the file - download attribute is required for data URLs
				const link = document.createElement('a');
				link.href = dataUrl;
				link.download = filename;
				document.body.appendChild(link);
				link.click();
				document.body.removeChild(link);
				console.log(`[Canvas] export-complete | action=download | format=${savedFormat} | filename=${filename} | dataUrlLength=${String(dataUrl || '').length}`);
			} catch (error) {
				if (error.name === 'AbortError') return;
				console.error(`[Canvas] export-failed | action=download | reason=${error?.message || String(error)}`);
				trigger_error(`Download failed: ${error?.message || String(error)}`);
			}
		}
	}

	document.getElementById('save-btn').addEventListener('click', () => saveCanvasAs(getSelectedCanvasFormat()));

	saveFileButton.hidden = !isVsCodeWebviewEnvironment() && !['windows', 'linux', 'darwin'].includes(window.desktopPlatform);

	async function writeCanvasFile(target, temporary = false, saveAsFormat = null) {
		const format = temporary ? getSelectedCanvasFormat() : saveAsFormat || getCanvasFormatFromFilename(target.path);
		if (!format) throw new Error('Unsupported file format. Use Save As.');
		const name = getSaveAsFilename(getExtensionForCanvasFormat(format).slice(1));
		const canvas = createCanvasExportSource(format);
		const settings = JSON.parse(localStorage.getItem('ufo-canvas-format-settings') || '{}');
		const quality = format === 'jpeg' ? (settings.jpeg?.quality ?? 85) / 100
			: settings.webp?.lossless ? 1 : (settings.webp?.quality ?? 80) / 100;
		const mime = 'image/' + format;
		const width = canvas.width;
		const height = canvas.height;
		const metadata = activeImageMetadata;
		let output = canvas;
		if (format === 'jpeg') {
			output = document.createElement('canvas');
			output.width = width;
			output.height = height;
			const context = output.getContext('2d');
			context.fillStyle = '#fff';
			context.fillRect(0, 0, width, height);
			context.drawImage(canvas, 0, 0);
		}
		const blob = await new Promise(resolve => output.toBlob(resolve, mime, quality));
		if (!blob || blob.type !== mime) throw new Error(`Could not encode ${format}.`);
		const image = await withImageMetadataBlob(blob, width, height, metadata);
		if (canvasFile !== target) throw new Error('The active image changed.');

		let handle = target.handle;
		const root = window.persistentDirectoryHandle;
		if (temporary) {
			const folder = root || await window.showDirectoryPicker({ mode: 'readwrite' });
			const temp = await folder.getDirectoryHandle('.tmp', { create: true });
			handle = await temp.getFileHandle(name, { create: true });
		} else {
			if (!saveAsFormat && !handle && root && target.path && getCanvasFormatFromFilename(target.path) === format) {
				const base = root._path.replace(/\\/g, '/').replace(/\/$/, '') + '/';
				const path = target.path.replace(/\\/g, '/');
				if (path.startsWith(base)) {
					const parts = path.slice(base.length).split('/');
					const filename = parts.pop();
					let directory = root;
					for (const part of parts) directory = await directory.getDirectoryHandle(part);
					handle = await directory.getFileHandle(filename);
				}
			}
			if (!saveAsFormat && !handle && target.path && typeof window.createComputerFileHandle === 'function' && getCanvasFormatFromFilename(target.path) === format) {
				const candidate = window.createComputerFileHandle(getBaseNameFromPath(target.path) || name, target.path);
				if (await candidate.queryPermission() === 'granted') {
					handle = candidate;
				}
			}
			if (saveAsFormat) {
				const extensions = format === 'jpeg' ? ['.jpg', '.jpeg'] : ['.' + format];
				handle = await window.showSaveFilePicker({
					suggestedName: name,
					types: [{ description: format.toUpperCase(), accept: { [mime]: extensions } }]
				});
				if (getCanvasFormatFromFilename(handle.name) !== format) {
					throw new Error(`Choose a file ending in ${extensions.join(' or ')}.`);
				}
			}
			if (!handle) throw new Error('File path not found. Use Save As.');
			if (handle._path.toLowerCase().split(/[\\/]/).includes('.tmp')) throw new Error('Choose a save location outside .tmp.');
		}

		if (canvasFile !== target) throw new Error('The active image changed.');
		const writable = await handle.createWritable();
		try {
			await writable.write(image);
			await writable.close();
		} catch (error) {
			await writable.abort();
			throw error;
		}
		if (temporary) return '/.tmp/' + handle.name;
		if (canvasFile === target) {
			target.handle = handle;
			target.path = handle._path;
			saveFileButton.classList.remove('missing-path');
			localStorage.setItem('ufo-canvas-save-basename', handle.name);
		}
	}

	saveFileButton.addEventListener('click', async () => {
		if (saveFileButton.hidden || saveFileButton.disabled || insertLayerMode || moveButton.disabled) return;
		if (!canvasFile.path) return trigger_error('File path not found. Use Save As.');
		if (!currentImage) return trigger_error('No image to save');
		if (activeAiOperations.size || historyRestoreInFlight) return trigger_notice('Wait for image processing to finish.');
		const target = canvasFile;
		const icon = saveFileButton.querySelector('.btn-canvas-icon');
		const originalIcon = icon.textContent;
		saveFileButton.disabled = true;
		saveFileButton.setAttribute('aria-busy', 'true');
		saveFileButton.title = 'Saving…';
		icon.textContent = '⏳';
		try {
			await waitForNextCanvasPaint();
			if (target !== canvasFile || insertLayerMode) return;
			await writeCanvasFile(target);
			trigger_notice('Image saved.');
		} catch (error) {
			if (error.name === 'AbortError') return;
			console.error(`[Canvas] save failed | code=${error.code} | error=${error.message}`);
			trigger_error(`Save failed: ${error.message}`);
		} finally {
			icon.textContent = originalIcon;
			saveFileButton.title = 'Save';
			saveFileButton.removeAttribute('aria-busy');
			saveFileButton.disabled = insertLayerMode;
		}
	});

	document.querySelectorAll('.menu-format-option').forEach(option => {
		option.addEventListener('click', async () => {
			const menu = document.getElementById('save-as-menu-options');
			const buttons = menu.querySelectorAll('button');
			buttons.forEach(button => { button.disabled = true; });
			menu.setAttribute('aria-busy', 'true');
			try {
				await waitForNextCanvasPaint();
				await saveCanvasAs(option.dataset.format);
			} finally {
				buttons.forEach(button => { button.disabled = insertLayerMode; });
				menu.removeAttribute('aria-busy');
			}
		});
	});

	// Add copy functionality for copy button
	document.getElementById('copy-btn').addEventListener('click', async () => {
		if (currentImage) {
			try {
				// Check if Clipboard API is available
				if (!navigator.clipboard || !navigator.clipboard.write) {
					trigger_error('Clipboard API is not supported in this browser');
					return;
				}

				const savedFormat = insertLayerMode ? 'png' : getSelectedCanvasFormat();
				const imageCanvas = createCanvasExportSource(savedFormat);

				// Get format settings
				const savedSettings = localStorage.getItem('ufo-canvas-format-settings');
				let settings = {
					jpeg: { quality: 85 }
				};
				if (savedSettings) {
					try {
						settings = JSON.parse(savedSettings);
					} catch (e) { }
				}

				let blob;
				let mimeType = 'image/webp';
				let quality = 0.8;
				const canvasToBlob = (canvas, type, blobQuality) => {
					return new Promise((resolve, reject) => {
						canvas.toBlob((result) => {
							if (result) {
								resolve(withImageMetadataBlob(result, canvas.width, canvas.height));
								return;
							}

							reject(new Error(`Failed to convert canvas to ${type}`));
						}, type, blobQuality);
					});
				};

				if (savedFormat === 'png') {
					mimeType = 'image/png';
					quality = undefined;
					blob = await canvasToBlob(imageCanvas, mimeType, quality);
				} else if (savedFormat === 'jpeg') {
					mimeType = 'image/jpeg';
					quality = (settings.jpeg?.quality || 85) / 100;
					const tempCanvas = document.createElement('canvas');
					const tempCtx = tempCanvas.getContext('2d');
					tempCanvas.width = imageCanvas.width;
					tempCanvas.height = imageCanvas.height;
					tempCtx.fillStyle = '#ffffff';
					tempCtx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);
					tempCtx.drawImage(imageCanvas, 0, 0);
					blob = await canvasToBlob(tempCanvas, mimeType, quality);
				} else {
					mimeType = 'image/webp';
					quality = settings.webp?.lossless ? 1.0 : (settings.webp?.quality || 80) / 100;
					blob = await canvasToBlob(imageCanvas, mimeType, quality);
				}

				// Write to clipboard. Some environments (e.g. VS Code webview)
				// reject image/webp or image/jpeg writes, so retry as PNG.
				try {
					const clipboardItem = new ClipboardItem({ [mimeType]: blob });
					await navigator.clipboard.write([clipboardItem]);
				} catch (writeError) {
					if (mimeType !== 'image/png') {
						const pngBlob = await canvasToBlob(imageCanvas, 'image/png', undefined);
						const pngClipboardItem = new ClipboardItem({ 'image/png': pngBlob });
						await navigator.clipboard.write([pngClipboardItem]);
					} else {
						throw writeError;
					}
				}
				console.log(`[Canvas] export-complete | action=copy | format=${mimeType} | bytes=${blob?.size || 0}`);

				// Show visual feedback
				const copyBtn = document.getElementById('copy-btn');
				const copyIcon = copyBtn.querySelector('.btn-canvas-icon');
				const originalIcon = copyIcon.textContent;
				copyIcon.textContent = '✔️';
				copyBtn.disabled = true;

				// Revert after 600ms
				setTimeout(() => {
					copyIcon.textContent = originalIcon;
					copyBtn.disabled = false;
				}, 600);
			} catch (error) {
				console.error(`[Canvas] export-failed | action=copy | reason=${error?.message || String(error)}`);
				trigger_error(`Copy failed: ${error?.message || String(error)}`);
			}
		}
	});

	if (screenshotButton) {
		screenshotButton.addEventListener('click', async () => {
			if (isVsCodeWebviewEnvironment()) {
				trigger_notice('Screenshot is available only on the browser version.');
				return;
			}
			let displayStream = null;
			let captureKey;
			const video = document.createElement('video');
			screenshotButton.disabled = true;
			try {
				if (!window.chrome?.runtime?.id) throw new Error('Screen capture works on the browser extension.');
				displayStream = await navigator.mediaDevices.getDisplayMedia({
					video: true,
					audio: false
				});

				video.srcObject = displayStream;
				video.muted = true;
				video.playsInline = true;
				await video.play();

				const screenshotCanvas = document.createElement('canvas');
				screenshotCanvas.width = video.videoWidth;
				screenshotCanvas.height = video.videoHeight;
				const screenshotContext = screenshotCanvas.getContext('2d');
				screenshotContext.drawImage(video, 0, 0, screenshotCanvas.width, screenshotCanvas.height);
				const screenshotDataUrl = screenshotCanvas.toDataURL('image/png');

				video.pause();
				video.srcObject = null;
				displayStream.getTracks().forEach(track => track.stop());
				const browserWindow = await chrome.windows.getCurrent();
				captureKey = `luna-capture-${crypto.randomUUID()}`;
				await chrome.storage.session.set({ [captureKey]: { imageData: screenshotDataUrl, windowId: browserWindow.id } });
				await chrome.tabs.create({ windowId: browserWindow.id, url: chrome.runtime.getURL(`www/capture.html?capture=${captureKey}`) });
				captureKey = null;
				console.log(`[Canvas] screenshot-complete | width=${screenshotCanvas.width} | height=${screenshotCanvas.height}`);
			} catch (error) {
				const errorMessage = error?.message || String(error);
				console.error(`[Canvas] Screenshot capture failed: ${errorMessage}`);
				trigger_error(errorMessage
					.replaceAll('&', '&amp;')
					.replaceAll('<', '&lt;')
					.replaceAll('>', '&gt;'));
			} finally {
				displayStream?.getTracks().forEach((track) => track.stop());
				video.pause();
				video.srcObject = null;
				screenshotButton.disabled = false;
				if (captureKey) await chrome.storage.session.remove(captureKey);
			}
		});
	}

	const moveButton = document.getElementById('move-image-btn');
	const moveImage = document.getElementById('move-drag-image');
	const insertIntoVsCode = isVsCodeWebviewEnvironment();
	if (insertIntoVsCode) {
		moveButton.classList.add('insert-image-action');
		moveButton.querySelector('.btn-canvas-icon').textContent = '🏹';
		moveButton.querySelector('.btn-canvas-label').textContent = 'Insert';
		moveButton.setAttribute('aria-label', 'Insert image');
		moveButton.title = 'Insert image path at the cursor';
		moveImage.draggable = false;
		moveImage.style.display = 'none';
	}
	let moveImageDataUrl = '';
	let moveImageBytes = 0;
	let moveImageMime = '';

	function prepareMoveImage() {
		if (insertIntoVsCode) return;
		if (canvasMoveDragActive) return;
		try {
			if (!currentImage || activeAiOperations.size || historyRestoreInFlight) {
				moveImage.removeAttribute('src');
				moveImageDataUrl = '';
				return;
			}

			const format = getSelectedCanvasFormat();
			const settings = JSON.parse(localStorage.getItem('ufo-canvas-format-settings') || '{}');
			const exportCanvas = document.createElement('canvas');
			exportCanvas.width = imageCanvas.width;
			exportCanvas.height = imageCanvas.height;
			const exportContext = exportCanvas.getContext('2d');
			if (format === 'jpeg') {
				exportContext.fillStyle = '#ffffff';
				exportContext.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
			}
			exportContext.drawImage(imageCanvas, 0, 0);
			if (insertLayerMode && insertLayerImage) {
				exportContext.save();
				exportContext.translate(insertLayerBox.x + insertLayerBox.width / 2, insertLayerBox.y + insertLayerBox.height / 2);
				exportContext.rotate(insertLayerRotation * Math.PI / 180);
				exportContext.drawImage(insertLayerImage, -insertLayerBox.width / 2, -insertLayerBox.height / 2, insertLayerBox.width, insertLayerBox.height);
				exportContext.restore();
			}
			if (textMode && currentTextElement) finalizeText(exportContext);

			// Load the actual image before the browser starts its native image drag.
			const mimeType = `image/${format}`;
			const quality = format === 'jpeg'
				? (settings.jpeg?.quality ?? 85) / 100
				: settings.webp?.lossless ? 1 : (settings.webp?.quality ?? 80) / 100;
			const dataUrl = withImageMetadata(exportCanvas.toDataURL(mimeType, quality), exportCanvas.width, exportCanvas.height);
			if (!dataUrl.startsWith(`data:${mimeType};base64,`)) {
				throw new Error(`Could not export the image as ${format}.`);
			}
			if (dataUrl === moveImageDataUrl) return;
			moveImageDataUrl = dataUrl;
			moveImageBytes = atob(dataUrl.slice(dataUrl.indexOf(',') + 1)).length;
			moveImageMime = mimeType;
			// A destination page cannot load a blob URL owned by the extension.
			moveImage.src = dataUrl;
		} catch (error) {
			moveImage.removeAttribute('src');
			moveImageDataUrl = '';
			console.error(`[Canvas Move] prepare-failed | error=${error.message}`);
			trigger_error(`Move failed: ${error.message}`);
		}
	}

	moveButton.addEventListener('pointerenter', prepareMoveImage);
	moveButton.addEventListener('focus', prepareMoveImage);
	moveButton.addEventListener('pointerdown', prepareMoveImage);
	moveButton.addEventListener('click', async () => {
		if (insertIntoVsCode) {
			if (!currentImage) {
				trigger_error('No image to insert');
				return;
			}
			if (activeAiOperations.size || historyRestoreInFlight || saveFileButton.disabled) return;
			moveButton.disabled = true;
			try {
				const target = canvasFile;
				let path = target.path?.replace(/\\/g, '/');
				if (path) {
					const root = window.persistentDirectoryHandle?._path?.replace(/\\/g, '/').replace(/\/$/, '');
					if (root && path.startsWith(root + '/')) path = path.slice(root.length);
				} else {
					if (window.isJetBrainsWebview) return trigger_notice('Save the image before inserting its path.');
					path = await writeCanvasFile(target, true);
					if (target !== canvasFile) return;
				}
				window.vscode.postMessage({
					type: 'REPLACE_SELECTION_ON_PAGE',
					replacementText: path,
					source: 'canvas-insert',
					timestamp: Date.now()
				});
			} catch (error) {
				if (error.name === 'AbortError') return;
				console.error(`[Canvas] insert-failed | reason=${error?.message || String(error)}`);
				trigger_error(`Insert failed: ${error?.message || String(error)}`);
			} finally {
				moveButton.disabled = false;
			}
			return;
		}
		trigger_notice('Please drag the arrow to the main page to drop the image.');
	});
	moveImage.addEventListener('error', () => {
		console.error(`[Canvas Move] image-load-failed | mime=${moveImageMime} | bytes=${moveImageBytes}`);
		trigger_error('Move failed: the image could not be loaded.');
	});
	moveImage.addEventListener('dragstart', (event) => {
		if (!currentImage || activeAiOperations.size || historyRestoreInFlight || !moveImageDataUrl || !moveImage.complete || !moveImage.naturalWidth) {
			event.preventDefault();
			trigger_notice('Wait for the image to load, then drag again.');
			return;
		}
		// Keep the native image payload supplied by the browser.
		event.dataTransfer.effectAllowed = 'copy';
		event.dataTransfer.setDragImage(moveImage, 0, 0);
		canvasMoveDragActive = true;
		dropScreen.classList.remove('on');
		console.log(`[Canvas Move] drag-start | trusted=${event.isTrusted} | target=${event.target.id} | runtime=${location.protocol} | mime=${moveImageMime} | bytes=${moveImageBytes} | width=${moveImage.naturalWidth} | height=${moveImage.naturalHeight} | types=${Array.from(event.dataTransfer.types).join(',')} | items=${Array.from(event.dataTransfer.items, item => `${item.kind}:${item.type}`).join(',')} | files=${event.dataTransfer.files.length}`);
	});

	moveImage.addEventListener('dragend', (event) => {
		canvasMoveDragActive = false;
		dropScreen.classList.remove('on');
		console.log(`[Canvas Move] drag-end | trusted=${event.isTrusted} | dropEffect=${event.dataTransfer.dropEffect}`);
	});
	window.addEventListener('pagehide', () => {
		moveImageDataUrl = '';
		moveImage.removeAttribute('src');
	});

	// Close canvas button
	//document.getElementById('close-canvas-btn').addEventListener('click', () => {
	//	closeAllModalsAndResetButtons();
	//});

	// Undo/Redo button event listeners
	document.getElementById('undo-btn').addEventListener('click', undo);
	document.getElementById('redo-btn').addEventListener('click', redo);

		// Keyboard shortcuts for undo/redo
		document.addEventListener('keydown', (e) => {
			const normalizedKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';
			const isUndoShortcut = (normalizedKey === 'z' || e.code === 'KeyZ') && !e.shiftKey;
			const isRedoShortcut = normalizedKey === 'y' || e.code === 'KeyY' || (e.shiftKey && (normalizedKey === 'z' || e.code === 'KeyZ'));

			if (!isUndoShortcut && !isRedoShortcut) {
				return;
			}

			if (e.ctrlKey || e.metaKey) { // Ctrl on Windows/Linux, Cmd on Mac
				if (isNativeTextUndoTarget(e.target)) {
					return;
				}

				e.preventDefault();

				if (isUndoShortcut) {
					clickHistoryButton('undo');
				} else if (isRedoShortcut) {
					clickHistoryButton('redo');
				}
			}
		});

	function clamp255(value) {
		return Math.max(0, Math.min(255, Math.round(value)));
	}

	function convolveRgb(src, width, height, kernel, divisor = 1, bias = 0) {
		const dst = new Uint8ClampedArray(src.length);
		const kSize = Math.sqrt(kernel.length);
		const half = Math.floor(kSize / 2);

		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const outIndex = (y * width + x) * 4;
				for (let c = 0; c < 3; c++) {
					let acc = 0;
					for (let ky = -half; ky <= half; ky++) {
						for (let kx = -half; kx <= half; kx++) {
							const px = Math.max(0, Math.min(width - 1, x + kx));
							const py = Math.max(0, Math.min(height - 1, y + ky));
							const srcIndex = (py * width + px) * 4 + c;
							const kernelIndex = (ky + half) * kSize + (kx + half);
							acc += src[srcIndex] * kernel[kernelIndex];
						}
					}
					dst[outIndex + c] = clamp255(acc / divisor + bias);
				}
				dst[outIndex + 3] = src[outIndex + 3];
			}
		}

		return dst;
	}

	function lumaAt(buf, i) {
		return 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
	}

	function applyRgbTransform(data, transform) {
		for (let i = 0; i < data.length; i += 4) {
			const out = transform(data[i], data[i + 1], data[i + 2], i);
			data[i] = clamp255(out[0]);
			data[i + 1] = clamp255(out[1]);
			data[i + 2] = clamp255(out[2]);
		}
	}

	function blendFilteredIntoData(data, src, filtered, srcWeight, filteredWeight) {
		for (let i = 0; i < data.length; i += 4) {
			data[i] = clamp255(src[i] * srcWeight + filtered[i] * filteredWeight);
			data[i + 1] = clamp255(src[i + 1] * srcWeight + filtered[i + 1] * filteredWeight);
			data[i + 2] = clamp255(src[i + 2] * srcWeight + filtered[i + 2] * filteredWeight);
		}
	}

	function applyFilterToImageData(imageData, filterName) {
		const data = imageData.data;
		const width = imageData.width;
		const height = imageData.height;
		const src = new Uint8ClampedArray(data);

		switch (filterName) {
			case 'exposure':
			case 'exposure-plus':
			case 'exposure-minus': {
				const factor = filterName === 'exposure-minus' ? 0.87 : 1.15;
				applyRgbTransform(data, (r, g, b) => [r * factor, g * factor, b * factor]);
				break;
			}
			case 'brightness':
			case 'brightness-plus':
			case 'brightness-minus': {
				const offset = filterName === 'brightness-minus' ? -18 : 18;
				applyRgbTransform(data, (r, g, b) => [r + offset, g + offset, b + offset]);
				break;
			}
			case 'contrast':
			case 'contrast-plus':
			case 'contrast-minus': {
				const factor = filterName === 'contrast-minus' ? 0.85 : 1.18;
				applyRgbTransform(data, (r, g, b) => [
					(r - 128) * factor + 128,
					(g - 128) * factor + 128,
					(b - 128) * factor + 128
				]);
				break;
			}
			case 'grayscale': {
				applyRgbTransform(data, (r, g, b) => {
					const v = 0.2126 * r + 0.7152 * g + 0.0722 * b;
					return [v, v, v];
				});
				break;
			}
			case 'invert': {
				applyRgbTransform(data, (r, g, b) => [255 - r, 255 - g, 255 - b]);
				break;
			}
			case 'sepia': {
				applyRgbTransform(data, (r, g, b) => [
					0.393 * r + 0.769 * g + 0.189 * b,
					0.349 * r + 0.686 * g + 0.168 * b,
					0.272 * r + 0.534 * g + 0.131 * b
				]);
				break;
			}
			case 'temperature':
			case 'temperature-plus':
			case 'temperature-minus': {
				const warmShift = filterName === 'temperature-minus' ? -14 : 14;
				applyRgbTransform(data, (r, g, b) => [r + warmShift, g, b - warmShift]);
				break;
			}
			case 'tint':
			case 'tint-plus':
			case 'tint-minus': {
				const isMinus = filterName === 'tint-minus';
				applyRgbTransform(data, (r, g, b) => [
					r + (isMinus ? -8 : 8),
					g + (isMinus ? 10 : -10),
					b + (isMinus ? -8 : 8)
				]);
				break;
			}
			case 'highlights':
			case 'highlights-plus':
			case 'highlights-minus': {
				const isMinus = filterName === 'highlights-minus';
				for (let i = 0; i < data.length; i += 4) {
					const luma = lumaAt(data, i);
					if (luma > 170) {
						const t = (luma - 170) / 85;
						const strength = Math.max(0, Math.min(1, t));
						const scale = isMinus ? 1 + 0.18 * strength : 1 - 0.28 * strength;
						data[i] = clamp255(data[i] * scale);
						data[i + 1] = clamp255(data[i + 1] * scale);
						data[i + 2] = clamp255(data[i + 2] * scale);
					}
				}
				break;
			}
			case 'shadows':
			case 'shadows-plus':
			case 'shadows-minus': {
				const isMinus = filterName === 'shadows-minus';
				for (let i = 0; i < data.length; i += 4) {
					const luma = lumaAt(data, i);
					if (luma < 120) {
						const t = 1 - luma / 120;
						const strength = Math.max(0, Math.min(1, t));
						const lift = (isMinus ? -30 : 38) * strength;
						data[i] = clamp255(data[i] + lift);
						data[i + 1] = clamp255(data[i + 1] + lift);
						data[i + 2] = clamp255(data[i + 2] + lift);
					}
				}
				break;
			}
			case 'vibrance':
			case 'vibrance-plus':
			case 'vibrance-minus': {
				const isMinus = filterName === 'vibrance-minus';
				for (let i = 0; i < data.length; i += 4) {
					const r = data[i];
					const g = data[i + 1];
					const b = data[i + 2];
					const max = Math.max(r, g, b);
					const min = Math.min(r, g, b);
					const avg = (r + g + b) / 3;
					const saturation = (max - min) / 255;
					const amount = isMinus ? -0.35 : 0.45 * (1 - saturation);
					data[i] = clamp255(r + (r - avg) * amount);
					data[i + 1] = clamp255(g + (g - avg) * amount);
					data[i + 2] = clamp255(b + (b - avg) * amount);
				}
				break;
			}
			case 'sharpen':
			case 'sharpen-plus':
			case 'sharpen-minus': {
				const kernel = [0, -1, 0, -1, 5, -1, 0, -1, 0];
				const filtered = convolveRgb(src, width, height, kernel, 1, 0);
				if (filterName === 'sharpen-minus') {
					blendFilteredIntoData(data, src, filtered, 0.65, 0.35);
				} else {
					blendFilteredIntoData(data, src, filtered, 0.25, 0.75);
				}
				break;
			}
			case 'denoise':
			case 'denoise-plus':
			case 'denoise-minus': {
				const kernel = [1, 1, 1, 1, 2, 1, 1, 1, 1];
				const filtered = convolveRgb(src, width, height, kernel, 10, 0);
				for (let i = 0; i < data.length; i += 4) {
					if (filterName === 'denoise-minus') {
						data[i] = clamp255(src[i] + (src[i] - filtered[i]) * 0.35);
						data[i + 1] = clamp255(src[i + 1] + (src[i + 1] - filtered[i + 1]) * 0.35);
						data[i + 2] = clamp255(src[i + 2] + (src[i + 2] - filtered[i + 2]) * 0.35);
					} else {
						data[i] = filtered[i];
						data[i + 1] = filtered[i + 1];
						data[i + 2] = filtered[i + 2];
					}
				}
				break;
			}
			case 'clarity':
			case 'clarity-plus':
			case 'clarity-minus': {
				const blurKernel = [1, 1, 1, 1, 2, 1, 1, 1, 1];
				const blurred = convolveRgb(src, width, height, blurKernel, 10, 0);
				const isMinus = filterName === 'clarity-minus';
				for (let i = 0; i < data.length; i += 4) {
					const luma = lumaAt(src, i);
					const midtoneWeight = 1 - Math.abs(luma - 128) / 128;
					const amount = (isMinus ? -0.45 : 0.6) * Math.max(0, midtoneWeight);
					data[i] = clamp255(src[i] + (src[i] - blurred[i]) * amount);
					data[i + 1] = clamp255(src[i + 1] + (src[i + 1] - blurred[i + 1]) * amount);
					data[i + 2] = clamp255(src[i + 2] + (src[i + 2] - blurred[i + 2]) * amount);
				}
				break;
			}
			default:
				return false;
		}

		return true;
	}

	function exportInsertLayerPreviewToDataUrl() {
		if (!insertLayerImage) {
			return '';
		}

		const sourceWidth = insertLayerImage.naturalWidth || insertLayerImage.videoWidth || insertLayerImage.width;
		const sourceHeight = insertLayerImage.naturalHeight || insertLayerImage.videoHeight || insertLayerImage.height;
		if (!sourceWidth || !sourceHeight) {
			return '';
		}

		const exportCanvas = document.createElement('canvas');
		exportCanvas.width = sourceWidth;
		exportCanvas.height = sourceHeight;
		const exportCtx = exportCanvas.getContext('2d');
		exportCtx.clearRect(0, 0, sourceWidth, sourceHeight);
		exportCtx.drawImage(insertLayerImage, 0, 0, sourceWidth, sourceHeight);

		return exportCanvas.toDataURL('image/png');
	}

	function applyFilterToCanvas(filterName) {
		if (!currentImage) {
			trigger_error('Open an image to continue');
			return false;
		}

		const imageData = ctx.getImageData(0, 0, imageCanvas.width, imageCanvas.height);
		const applied = applyFilterToImageData(imageData, filterName);
		if (!applied) {
			return false;
		}

		ctx.putImageData(imageData, 0, 0);
		saveToHistory();
		updateHistoryButtons();
		if (currentImage && window.saveStateToStorage) {
			window.saveStateToStorage();
		}
		return true;
	}

	function applyFilterToInsertLayer(filterName) {
		if (!insertLayerMode || !insertLayerImage) {
			return false;
		}

		const sourceWidth = insertLayerImage.naturalWidth || insertLayerImage.videoWidth || insertLayerImage.width;
		const sourceHeight = insertLayerImage.naturalHeight || insertLayerImage.videoHeight || insertLayerImage.height;
		if (!sourceWidth || !sourceHeight) {
			return false;
		}

		const filterCanvas = document.createElement('canvas');
		filterCanvas.width = sourceWidth;
		filterCanvas.height = sourceHeight;
		const filterCtx = filterCanvas.getContext('2d');
		filterCtx.drawImage(insertLayerImage, 0, 0, sourceWidth, sourceHeight);

		const imageData = filterCtx.getImageData(0, 0, sourceWidth, sourceHeight);
		const applied = applyFilterToImageData(imageData, filterName);
		if (!applied) {
			return false;
		}

		filterCtx.putImageData(imageData, 0, 0);
		setInsertLayerPreviewSource(filterCanvas);
		// Removed for simplicity: floating-image processing is not saved as an intermediate Undo step.
		// pushInsertLayerSnapshot();
		return true;
	}

	function setRemoveBackgroundBusyState(isBusy, label) {
		window.setCanvasAiLoading('remove-background', isBusy);
		if (!removeBackgroundBtn) return;
		removeBackgroundInFlight = isBusy;
		removeBackgroundBtn.disabled = isBusy;
		backgroundColor.disabled = isBusy;
		transparentBackground.disabled = isBusy;
		removeBackgroundBtn.textContent = isBusy
			? `${label?.startsWith('Downloading') ? '⬇️' : '⏳'} ${label || 'Processing...'}`
			: '🌅 Remove background';
		const menuButton = document.getElementById('remove-background-menu-button');
		menuButton.disabled = isBusy;
		menuButton.textContent = isBusy ? removeBackgroundBtn.textContent : '🌅 Remove background (AI)';
	}

	function setUpscaleBusyState(isBusy, label) {
		window.setCanvasAiLoading('upscale', isBusy);
		if (!upscaleBtn) return;
		upscaleInFlight = isBusy;
		upscaleBtn.disabled = isBusy;
		upscaleBtn.textContent = isBusy
			? `${label?.startsWith('Downloading') ? '⬇️' : '⏳'} ${label || 'Processing...'}`
			: '🔍 Restore Details';
		const menuButton = document.getElementById('upscale-menu-button');
		menuButton.disabled = isBusy;
		menuButton.textContent = upscaleBtn.textContent;
		updateHistoryButtons();
	}

	function isVsCodeWebviewEnvironment() {
		return typeof window.acquireVsCodeApi === 'function' || !!window.vscode;
	}


	async function ensureUpscaleWorker() {
		if (upscaleWorker) {
			return upscaleWorker;
		}

		upscaleWorker = window.createLunaWorker('worker.xnv.5.min.js');
		upscaleWorker.addEventListener('error', function (event) {
			upscaleWorkerReady = false;
			console.error(`[upscale] worker-error | message=${event?.message || 'Unknown worker startup error'} | filename=${event?.filename || 'unknown'} | line=${event?.lineno || 'unknown'} | column=${event?.colno || 'unknown'}`);
		});
		return upscaleWorker;
	}

	function loadImageFromBlob(blob) {
		return new Promise((resolve, reject) => {
			const url = URL.createObjectURL(blob);
			const img = new Image();
			img.onload = function () {
				URL.revokeObjectURL(url);
				resolve(img);
			};
			img.onerror = function () {
				URL.revokeObjectURL(url);
				reject(new Error('Failed to load processed image'));
			};
			img.src = url;
		});
	}

	function loadImageFromUrl(url) {
		return new Promise((resolve, reject) => {
			const img = new Image();
			img.onload = function () {
				resolve(img);
			};
			img.onerror = function () {
				reject(new Error('Failed to load preview image'));
			};
			img.src = url;
		});
	}

	function ensureUpscalePreviewProcessingStyle() {
		if (upscalePreviewProcessingStyleEl || !document.head) {
			return;
		}

		upscalePreviewProcessingStyleEl = document.createElement('style');
		upscalePreviewProcessingStyleEl.textContent = `
			@keyframes luna-upscale-processing-blink {
				0%, 45% { opacity: 0.28; }
				50%, 95% { opacity: 0.68; }
				100% { opacity: 0.28; }
			}
		`;
		document.head.appendChild(upscalePreviewProcessingStyleEl);
	}

	function updateUpscaleProcessingOverlay(x, y, width, height) {
		if (!imagePlaceholder || !imageCanvas.width || !imageCanvas.height) {
			return;
		}

		ensureUpscalePreviewProcessingStyle();
		upscalePreviewProcessingRect = { x, y, width, height };

		const processingRect = upscalePreviewProcessingRect;
		if (!processingRect) {
			return;
		}

		const canvasRect = imageCanvas.getBoundingClientRect();
		const placeholderRect = imagePlaceholder.getBoundingClientRect();
		if (!canvasRect.width || !canvasRect.height || !placeholderRect.width || !placeholderRect.height) {
			return;
		}

		const scaleX = canvasRect.width / imageCanvas.width;
		const scaleY = canvasRect.height / imageCanvas.height;
		if (!upscalePreviewProcessingEl) {
			upscalePreviewProcessingEl = document.createElement('div');
			upscalePreviewProcessingEl.style.position = 'absolute';
			upscalePreviewProcessingEl.style.pointerEvents = 'none';
			upscalePreviewProcessingEl.style.borderRadius = '2px';
			upscalePreviewProcessingEl.style.background = 'rgba(220, 38, 38, 0.52)';
			upscalePreviewProcessingEl.style.boxShadow = '0 0 0 1px rgba(255, 245, 245, 0.28) inset';
			upscalePreviewProcessingEl.style.zIndex = '30';
			upscalePreviewProcessingEl.style.animation = 'luna-upscale-processing-blink 667ms ease-in-out infinite';
			imagePlaceholder.appendChild(upscalePreviewProcessingEl);
		}

		const leftPx = (canvasRect.left - placeholderRect.left) + (processingRect.x * scaleX);
		const topPx = (canvasRect.top - placeholderRect.top) + (processingRect.y * scaleY);
		const widthPx = Math.max(1, processingRect.width * scaleX);
		const heightPx = Math.max(1, processingRect.height * scaleY);

		upscalePreviewProcessingEl.style.left = `${(leftPx / placeholderRect.width) * 100}%`;
		upscalePreviewProcessingEl.style.top = `${(topPx / placeholderRect.height) * 100}%`;
		upscalePreviewProcessingEl.style.width = `${(widthPx / placeholderRect.width) * 100}%`;
		upscalePreviewProcessingEl.style.height = `${(heightPx / placeholderRect.height) * 100}%`;
	}

	function clearUpscaleProcessingOverlay() {
		upscalePreviewProcessingRect = null;
		if (upscalePreviewProcessingEl) {
			upscalePreviewProcessingEl.remove();
			upscalePreviewProcessingEl = null;
		}
	}

	function beginUpscalePreviewSession(requestId, options = {}) {
		if (insertLayerMode) {
			return;
		}

		upscalePreviewState = {
			requestId,
			active: true,
			initialized: false,
			originalDataUrl: cloneCanvasDataUrl(),
			originalWidth: imageCanvas.width,
			originalHeight: imageCanvas.height,
			originalImage: currentImage,
			previewCanvas: document.createElement('canvas'),
			previewCtx: null,
			finalWidth: null,
			finalHeight: null,
			totalTiles: 1,
			regionRect: options.regionRect ? { ...options.regionRect } : null,
			outputWidth: null,
			outputHeight: null
		};

		updateHistoryButtons();
	}

	function initializeUpscalePreviewSession(payload, requestId) {
		const state = upscalePreviewState;
		if (!state || state.requestId !== requestId || state.initialized) {
			return;
		}

		state.finalWidth = payload.finalWidth;
		state.finalHeight = payload.finalHeight;
		state.totalTiles = payload.total || 1;
		state.outputWidth = payload.finalWidth;
		state.outputHeight = payload.finalHeight;
		if (state.regionRect) {
			state.previewCanvas.width = state.originalWidth;
			state.previewCanvas.height = state.originalHeight;
		} else {
			state.previewCanvas.width = payload.finalWidth;
			state.previewCanvas.height = payload.finalHeight;
		}
		state.previewCtx = state.previewCanvas.getContext('2d');
		if (!state.previewCtx) {
			throw new Error('Preview canvas context is unavailable');
		}

		state.previewCtx.clearRect(0, 0, state.previewCanvas.width, state.previewCanvas.height);
		if (state.regionRect) {
			state.previewCtx.drawImage(imageCanvas, 0, 0, state.originalWidth, state.originalHeight);
		} else {
			state.previewCtx.drawImage(imageCanvas, 0, 0, payload.finalWidth, payload.finalHeight);
			imageCanvas.width = payload.finalWidth;
			imageCanvas.height = payload.finalHeight;
		}

		ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
		ctx.drawImage(state.previewCanvas, 0, 0);

		state.initialized = true;
		updateHistoryButtons();
	}

	function mapUpscalePreviewRect(state, x, y, width, height) {
		if (!state?.regionRect || !state.outputWidth || !state.outputHeight) {
			return { x, y, width, height };
		}

		const scaleX = state.regionRect.width / state.outputWidth;
		const scaleY = state.regionRect.height / state.outputHeight;
		return {
			x: state.regionRect.x + (x * scaleX),
			y: state.regionRect.y + (y * scaleY),
			width: width * scaleX,
			height: height * scaleY
		};
	}

	async function applyUpscalePreviewTile(payload, requestId) {
		const state = upscalePreviewState;
		if (!state || state.requestId !== requestId || !state.initialized || !state.previewCtx || !(payload.blob instanceof Blob)) {
			return;
		}

		const tileImage = await loadImageFromBlob(payload.blob);
		const previewRect = mapUpscalePreviewRect(state, payload.x, payload.y, payload.width, payload.height);
		state.previewCtx.drawImage(tileImage, previewRect.x, previewRect.y, previewRect.width, previewRect.height);
		ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
		ctx.drawImage(state.previewCanvas, 0, 0);
	}

	async function restoreUpscalePreviewSession(requestId) {
		const state = upscalePreviewState;
		if (!state || state.requestId !== requestId) {
			return;
		}

		try {
			const restoredImage = await loadImageFromUrl(state.originalDataUrl);
			imageCanvas.width = state.originalWidth;
			imageCanvas.height = state.originalHeight;
			ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
			ctx.drawImage(restoredImage, 0, 0, state.originalWidth, state.originalHeight);
			currentImage = state.originalImage;
			hidePlaceholderContent();
		} catch (error) {
			console.error(`[upscale #${requestId}] Failed to restore preview state`, error);
		}
	}

	function clearUpscalePreviewSession(requestId = null) {
		if (!upscalePreviewState) {
			return;
		}

		if (requestId != null && upscalePreviewState.requestId !== requestId) {
			return;
		}

		clearUpscaleProcessingOverlay();
		upscalePreviewState = null;
		updateHistoryButtons();
	}

	async function applyProcessedImageBlobToCanvas(blob, requestId = null) {
		const img = await loadImageFromBlob(blob);

		imageCanvas.width = img.width;
		imageCanvas.height = img.height;
		ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
		ctx.drawImage(img, 0, 0);
		currentImage = img;
		saveToHistory();

		imageCanvas.style.display = 'block';
		hidePlaceholderContent();

		updateHistoryButtons();
		if (window.saveStateToStorage) {
			window.saveStateToStorage();
		}
	}

	async function syncCurrentImageFromCanvas() {
		const img = await loadImageFromUrl(cloneCanvasDataUrl());
		currentImage = img;
		window.ufoPaintCurrentImage = img;
		return img;
	}

	async function applyProcessedImageBlobToCanvasRegion(blob, regionRect, requestId = null) {

		const img = await loadImageFromBlob(blob);
		ctx.drawImage(img, regionRect.x, regionRect.y, regionRect.width, regionRect.height);
		await syncCurrentImageFromCanvas();
		saveToHistory();

		imageCanvas.style.display = 'block';
		hidePlaceholderContent();
		updateHistoryButtons();
		if (window.saveStateToStorage) {
			window.saveStateToStorage();
		}
	}

	function exportCanvasRegionToDataUrl(regionRect) {
		const tempCanvas = document.createElement('canvas');
		tempCanvas.width = regionRect.width;
		tempCanvas.height = regionRect.height;
		const tempCtx = tempCanvas.getContext('2d');
		if (!tempCtx) {
			return '';
		}

		tempCtx.drawImage(
			imageCanvas,
			regionRect.x,
			regionRect.y,
			regionRect.width,
			regionRect.height,
			0,
			0,
			regionRect.width,
			regionRect.height
		);
		return tempCanvas.toDataURL('image/png');
	}

	function prepareRestoreDetailInput(source = imageCanvas) {
		const sourceWidth = source.naturalWidth || source.videoWidth || source.width;
		const sourceHeight = source.naturalHeight || source.videoHeight || source.height;
		const longestSide = Math.max(sourceWidth, sourceHeight);
		if (!sourceWidth || !sourceHeight || !longestSide) {
			return null;
		}

		if (longestSide <= 512 && source === imageCanvas) {
			return {
				imageDataUrl: imageCanvas.toDataURL('image/png'),
				width: sourceWidth,
				height: sourceHeight
			};
		}

		const scale = Math.min(1, 512 / longestSide);
		const width = Math.max(1, Math.round(sourceWidth * scale));
		const height = Math.max(1, Math.round(sourceHeight * scale));
		const inputCanvas = document.createElement('canvas');
		inputCanvas.width = width;
		inputCanvas.height = height;
		const inputCtx = inputCanvas.getContext('2d');
		if (!inputCtx) {
			return null;
		}

		inputCtx.imageSmoothingEnabled = true;
		inputCtx.imageSmoothingQuality = 'high';
		inputCtx.drawImage(source, 0, 0, width, height);
		return {
			imageDataUrl: inputCanvas.toDataURL('image/png'),
			width,
			height
		};
	}

	async function startUpscaleRun({
		requestId,
		imageDataUrl,
		targetWidth,
		targetHeight,
		targetKind,
		regionRect = null
	}) {
		console.log(`[upscale #${requestId}] start | target=${targetKind} | width=${targetWidth} | height=${targetHeight} | workerReady=${upscaleWorkerReady} | region=${regionRect ? `${regionRect.x},${regionRect.y},${regionRect.width},${regionRect.height}` : 'full'}`);
		const canvasStateBeforeUpscale = targetKind === 'floating-image'
			? null
			: createCanvasHistoryState();

		setUpscaleBusyState(true, upscaleWorkerReady ? 'Processing...' : 'Loading...');
		if (!imageDataUrl) {
			throw new Error('Failed to prepare image for upscale');
		}


		const resultBlob = await runUpscale(imageDataUrl, requestId, {
			regionRect
		});
		setUpscaleBusyState(true, 'Updating...');
		if (targetKind === 'floating-image') {
			await applyProcessedImageBlobToInsertLayer(resultBlob, requestId);
		} else if (regionRect) {
			commitHistoryState(canvasStateBeforeUpscale);
			await applyProcessedImageBlobToCanvasRegion(resultBlob, regionRect, requestId);
		} else {
			commitHistoryState(canvasStateBeforeUpscale);
			await applyProcessedImageBlobToCanvas(resultBlob, requestId);
		}
		clearUpscalePreviewSession(requestId);
		console.log(`[upscale #${requestId}] complete | target=${targetKind} | blobType=${resultBlob?.type || 'unknown'} | blobSize=${resultBlob?.size || 0}`);
	}

	async function applyProcessedImageBlobToInsertLayer(blob, requestId = null) {
		const img = await loadImageFromBlob(blob);

		setInsertLayerPreviewSource(img);
		insertLayerAspectRatio = insertLayerBox.width / insertLayerBox.height;
		updateInsertLayerDisplay();
		// Removed for simplicity: Restore Detail does not create floating-layer Undo steps.
		// pushInsertLayerSnapshot();
	}


	function runUpscale(imageDataUrl, requestId, options = {}) {
		return new Promise((resolve, reject) => {
			(async () => {
				const worker = await ensureUpscaleWorker();
				clearUpscaleProcessingOverlay();

				const handleMessage = function (event) {
					const payload = event.data || {};
					const payloadRequestId = typeof payload.requestId === 'number' ? payload.requestId : null;
					const isCurrentRequest = payloadRequestId === null || payloadRequestId === requestId;
					if (!isCurrentRequest) {
						return;
					}

					if (payload.type === 'log') {
						return;
					}

					if (payload.type === 'ready') {
						upscaleWorkerReady = true;
						console.log(`[upscale #${requestId}] worker-ready | device=${payload.device || 'unknown'} | dtype=${payload.dtype || 'unknown'} | adapter=${JSON.stringify(payload.adapterInfo || null)}`);
						return;
					}
					if (payload.type === 'memory-notice') {
						trigger_notice('The available memory may not be sufficient for this operation.');
						return;
					}

					if (payload.type === 'progress') {
						const percentage = payload.progress?.percentage;
						let label = 'Loading...';
						if (payload.progress?.status === 'downloading') {
							label = Number.isFinite(percentage) ? `Downloading ${Math.round(percentage)}%` : 'Downloading';
						}
						setUpscaleBusyState(true, label);
						return;
					}

					if (payload.type === 'tile-plan') {
						console.log(`[upscale #${requestId}] tile-plan | finalWidth=${payload.finalWidth || 'unknown'} | finalHeight=${payload.finalHeight || 'unknown'} | tilesX=${payload.tilesX || 'unknown'} | tilesY=${payload.tilesY || 'unknown'} | total=${payload.total || 'unknown'}`);
						return;
					}

					if (payload.type === 'tile-progress') {
						setUpscaleBusyState(true, 'Processing...');
						return;
					}

					if (payload.type === 'tile-preview') {
						return;
					}

					if (payload.type === 'loaded') {
						upscaleWorkerReady = true;
						setUpscaleBusyState(true, 'Processing...');
						console.log(`[upscale #${requestId}] model-loaded | device=${payload.device || 'unknown'} | dtype=${payload.dtype || 'unknown'} | adapter=${JSON.stringify(payload.adapterInfo || null)} | loadDurationMs=${payload.pipelineLoadDurationMs ?? 'unknown'}`);
						return;
					}

					if (payload.type === 'upscale-result') {
						cleanup();
						resolve(payload.blob);
						return;
					}

					if (payload.type === 'error') {
						console.error(`[upscale #${requestId}] worker-error | message=${payload.message || 'Upscale failed'} | device=${payload.device || 'unknown'} | model=${payload.model || 'unknown'} | task=${payload.task || 'unknown'}`);
						cleanup();
						worker.terminate();
						upscaleWorker = null;
						upscaleWorkerReady = false;
						reject(new Error(payload.message || 'Upscale failed'));
					}
				};

				const handleError = function (event) {
					cleanup();
					worker.terminate();
					upscaleWorker = null;
					upscaleWorkerReady = false;
					const message = event.message || 'Restore Details worker failed without an error message';
					const location = event.filename ? ` | ${event.filename}:${event.lineno}:${event.colno}` : '';
					reject(new Error(`${message}${location}`));
				};

				const cleanup = function () {
					worker.removeEventListener('message', handleMessage);
					worker.removeEventListener('error', handleError);
				};

				worker.addEventListener('message', handleMessage);
				worker.addEventListener('error', handleError);

				worker.postMessage({
					type: 'upscale',
					requestId,
					imageDataUrl,
					options: {}
				});
			})().catch((error) => {
				reject(error);
			});
		});
	}

	function waitForNextCanvasPaint() {
		return new Promise((resolve) => {
			requestAnimationFrame(() => {
				requestAnimationFrame(resolve);
			});
		});
	}

	function getSmartResizeBackground(sourceCanvas) {
		const sampleCanvas = document.createElement('canvas');
		const scale = Math.min(1, 96 / Math.max(sourceCanvas.width, sourceCanvas.height));
		sampleCanvas.width = Math.max(1, Math.round(sourceCanvas.width * scale));
		sampleCanvas.height = Math.max(1, Math.round(sourceCanvas.height * scale));
		const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
		sampleCtx.drawImage(sourceCanvas, 0, 0, sampleCanvas.width, sampleCanvas.height);
		const pixels = sampleCtx.getImageData(0, 0, sampleCanvas.width, sampleCanvas.height).data;
		const colors = new Map();
		let transparentSamples = 0;
		let totalSamples = 0;

		const addPixel = (x, y) => {
			const index = ((y * sampleCanvas.width) + x) * 4;
			const alpha = pixels[index + 3];
			totalSamples++;
			if (alpha < 128) {
				transparentSamples++;
				return;
			}

			const red = pixels[index];
			const green = pixels[index + 1];
			const blue = pixels[index + 2];
			const key = `${Math.floor(red / 32)},${Math.floor(green / 32)},${Math.floor(blue / 32)}`;
			const color = colors.get(key) || { count: 0, red: 0, green: 0, blue: 0 };
			color.count++;
			color.red += red;
			color.green += green;
			color.blue += blue;
			colors.set(key, color);
		};

		for (let x = 0; x < sampleCanvas.width; x++) {
			addPixel(x, 0);
			if (sampleCanvas.height > 1) addPixel(x, sampleCanvas.height - 1);
		}
		for (let y = 1; y < sampleCanvas.height - 1; y++) {
			addPixel(0, y);
			if (sampleCanvas.width > 1) addPixel(sampleCanvas.width - 1, y);
		}

		if (totalSamples > 0 && transparentSamples / totalSamples >= 0.35) {
			return 'rgba(0, 0, 0, 0)';
		}

		let dominantColor = null;
		for (const color of colors.values()) {
			if (!dominantColor || color.count > dominantColor.count) {
				dominantColor = color;
			}
		}

		if (!dominantColor) {
			return '#000000';
		}

		return `rgb(${Math.round(dominantColor.red / dominantColor.count)}, ${Math.round(dominantColor.green / dominantColor.count)}, ${Math.round(dominantColor.blue / dominantColor.count)})`;
	}

	function findSmartResizeFocus(sourceCanvas) {
		const sampleCanvas = document.createElement('canvas');
		const scale = Math.min(1, 64 / Math.max(sourceCanvas.width, sourceCanvas.height));
		sampleCanvas.width = Math.max(2, Math.round(sourceCanvas.width * scale));
		sampleCanvas.height = Math.max(2, Math.round(sourceCanvas.height * scale));
		const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
		sampleCtx.drawImage(sourceCanvas, 0, 0, sampleCanvas.width, sampleCanvas.height);
		const pixels = sampleCtx.getImageData(0, 0, sampleCanvas.width, sampleCanvas.height).data;
		let weightedX = 0;
		let weightedY = 0;
		let totalWeight = 0;

		const luminanceAt = (x, y) => {
			const index = ((y * sampleCanvas.width) + x) * 4;
			return (pixels[index] * 0.2126) + (pixels[index + 1] * 0.7152) + (pixels[index + 2] * 0.0722);
		};

		for (let y = 1; y < sampleCanvas.height - 1; y++) {
			for (let x = 1; x < sampleCanvas.width - 1; x++) {
				const horizontalEdge = Math.abs(luminanceAt(x + 1, y) - luminanceAt(x - 1, y));
				const verticalEdge = Math.abs(luminanceAt(x, y + 1) - luminanceAt(x, y - 1));
				const centerX = (x / (sampleCanvas.width - 1)) - 0.5;
				const centerY = (y / (sampleCanvas.height - 1)) - 0.5;
				const centerBias = Math.max(0.35, 1 - Math.sqrt((centerX * centerX) + (centerY * centerY)));
				const weight = (horizontalEdge + verticalEdge + 1) * centerBias;
				weightedX += x * weight;
				weightedY += y * weight;
				totalWeight += weight;
			}
		}

		if (!totalWeight) {
			return { x: 0.5, y: 0.5 };
		}

		return {
			x: (weightedX / totalWeight) / (sampleCanvas.width - 1),
			y: (weightedY / totalWeight) / (sampleCanvas.height - 1)
		};
	}

	async function applySocialResizePreset(preset, mode, position, backgroundColors, onUpdating) {
		const sourceCanvas = document.createElement('canvas');
		sourceCanvas.width = imageCanvas.width;
		sourceCanvas.height = imageCanvas.height;
		sourceCanvas.getContext('2d').drawImage(imageCanvas, 0, 0);

		const stateBeforeResize = createCanvasHistoryState();

		imageCanvas.width = preset.width;
		imageCanvas.height = preset.height;
		ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';

		if (mode === 'contain') {
			ctx.fillStyle = '#ffffff';
			ctx.fillRect(0, 0, imageCanvas.width, imageCanvas.height);
			const scale = Math.min(
				preset.width / sourceCanvas.width,
				preset.height / sourceCanvas.height
			);
			const drawWidth = Math.max(1, Math.round(sourceCanvas.width * scale));
			const drawHeight = Math.max(1, Math.round(sourceCanvas.height * scale));
			const remainingX = preset.width - drawWidth;
			const remainingY = preset.height - drawHeight;
			const drawX = position === 'left' ? 0 : position === 'right' ? remainingX : Math.round(remainingX / 2);
			const drawY = position === 'top' ? 0 : position === 'bottom' ? remainingY : Math.round(remainingY / 2);
			if (drawY > 0) {
				ctx.fillStyle = backgroundColors?.top || '#ffffff';
				ctx.fillRect(0, 0, preset.width, drawY);
			}
			if (drawY + drawHeight < preset.height) {
				ctx.fillStyle = backgroundColors?.bottom || '#ffffff';
				ctx.fillRect(0, drawY + drawHeight, preset.width, preset.height - drawY - drawHeight);
			}
			if (drawX > 0) {
				ctx.fillStyle = backgroundColors?.left || '#ffffff';
				ctx.fillRect(0, 0, drawX, preset.height);
			}
			if (drawX + drawWidth < preset.width) {
				ctx.fillStyle = backgroundColors?.right || '#ffffff';
				ctx.fillRect(drawX + drawWidth, 0, preset.width - drawX - drawWidth, preset.height);
			}
			ctx.drawImage(sourceCanvas, drawX, drawY, drawWidth, drawHeight);
		} else {
			const coverScale = Math.max(
				preset.width / sourceCanvas.width,
				preset.height / sourceCanvas.height
			);
			const cropWidth = preset.width / coverScale;
			const cropHeight = preset.height / coverScale;
			const remainingX = sourceCanvas.width - cropWidth;
			const remainingY = sourceCanvas.height - cropHeight;
			const cropX = position === 'left' ? 0 : position === 'right' ? remainingX : remainingX / 2;
			const cropY = position === 'top' ? 0 : position === 'bottom' ? remainingY : remainingY / 2;
			ctx.drawImage(
				sourceCanvas,
				cropX,
				cropY,
				cropWidth,
				cropHeight,
				0,
				0,
				preset.width,
				preset.height
			);
		}

		onUpdating();
		lastOperation = null;
		await syncCurrentImageFromCanvas();
		commitHistoryState(stateBeforeResize, { persist: false });
		saveToHistory();
		imageCanvas.style.display = 'block';
		hidePlaceholderContent();
	}

	function analyzeSocialResizeEdgeColors(previewCanvas) {
		const previewContext = previewCanvas.getContext('2d', { willReadFrequently: true });
		const pixels = previewContext.getImageData(0, 0, previewCanvas.width, previewCanvas.height).data;
		const bandWidth = Math.max(1, Math.round(previewCanvas.width * 0.12));
		const bandHeight = Math.max(1, Math.round(previewCanvas.height * 0.12));

		const findDominantColor = (startX, startY, endX, endY) => {
			const colorGroups = new Map();
			for (let y = startY; y < endY; y++) {
				for (let x = startX; x < endX; x++) {
					const index = ((y * previewCanvas.width) + x) * 4;
					if (pixels[index + 3] < 128) continue;
					const red = pixels[index];
					const green = pixels[index + 1];
					const blue = pixels[index + 2];
					const key = `${Math.floor(red / 32)},${Math.floor(green / 32)},${Math.floor(blue / 32)}`;
					const group = colorGroups.get(key) || { count: 0, red: 0, green: 0, blue: 0 };
					group.count++;
					group.red += red;
					group.green += green;
					group.blue += blue;
					colorGroups.set(key, group);
				}
			}

			let dominantGroup = null;
			for (const group of colorGroups.values()) {
				if (!dominantGroup || group.count > dominantGroup.count) {
					dominantGroup = group;
				}
			}
			if (!dominantGroup) return '#ffffff';
			return `rgb(${Math.round(dominantGroup.red / dominantGroup.count)}, ${Math.round(dominantGroup.green / dominantGroup.count)}, ${Math.round(dominantGroup.blue / dominantGroup.count)})`;
		};

		return {
			top: findDominantColor(0, 0, previewCanvas.width, bandHeight),
			bottom: findDominantColor(0, previewCanvas.height - bandHeight, previewCanvas.width, previewCanvas.height),
			left: findDominantColor(0, 0, bandWidth, previewCanvas.height),
			right: findDominantColor(previewCanvas.width - bandWidth, 0, previewCanvas.width, previewCanvas.height)
		};
	}

	function createSocialResizePreviewUrl() {
		if (socialResizePreviewUrl) {
			return Promise.resolve(socialResizePreviewUrl);
		}

		const previewCanvas = document.createElement('canvas');
		const scale = Math.min(1, 320 / Math.max(imageCanvas.width, imageCanvas.height));
		previewCanvas.width = Math.max(1, Math.round(imageCanvas.width * scale));
		previewCanvas.height = Math.max(1, Math.round(imageCanvas.height * scale));
		previewCanvas.getContext('2d').drawImage(imageCanvas, 0, 0, previewCanvas.width, previewCanvas.height);
		socialResizeEdgeColors = analyzeSocialResizeEdgeColors(previewCanvas);

		return new Promise((resolve, reject) => {
			previewCanvas.toBlob((blob) => {
				if (!blob) {
					reject(new Error('Could not create preview'));
					return;
				}
				socialResizePreviewUrl = URL.createObjectURL(blob);
				resolve(socialResizePreviewUrl);
			}, 'image/webp', 0.72);
		});
	}

	function getSocialResizePositions(preset, mode) {
		const sourceAspectRatio = imageCanvas.width / imageCanvas.height;
		const targetAspectRatio = preset.width / preset.height;
		if (Math.abs(sourceAspectRatio - targetAspectRatio) < 0.0001) {
			return [{ value: 'center', label: 'Center' }];
		}

		const horizontalPositions = [
			{ value: 'left', label: 'Left' },
			{ value: 'center', label: 'Center' },
			{ value: 'right', label: 'Right' }
		];
		const verticalPositions = [
			{ value: 'top', label: 'Top' },
			{ value: 'center', label: 'Center' },
			{ value: 'bottom', label: 'Bottom' }
		];

		if (mode === 'contain') {
			return sourceAspectRatio > targetAspectRatio ? verticalPositions : horizontalPositions;
		}
		return sourceAspectRatio > targetAspectRatio ? horizontalPositions : verticalPositions;
	}

	function createSocialResizePreviewOption(preset, mode, position, previewUrl) {
		const option = document.createElement('button');
		option.type = 'button';
		option.className = 'social-resize-preview-option';

		const visual = document.createElement('span');
		visual.className = `social-resize-preview-visual social-resize-preview-${mode}`;

		if (mode === 'contain') {
			visual.style.aspectRatio = `${preset.width} / ${preset.height}`;
			const sourceAspectRatio = imageCanvas.width / imageCanvas.height;
			const targetAspectRatio = preset.width / preset.height;
			let previewBackground;
			if (sourceAspectRatio > targetAspectRatio) {
				previewBackground = position.value === 'top'
					? socialResizeEdgeColors.bottom
					: position.value === 'bottom'
						? socialResizeEdgeColors.top
						: `linear-gradient(to bottom, ${socialResizeEdgeColors.top} 0 50%, ${socialResizeEdgeColors.bottom} 50% 100%)`;
			} else {
				previewBackground = position.value === 'left'
					? socialResizeEdgeColors.right
					: position.value === 'right'
						? socialResizeEdgeColors.left
						: `linear-gradient(to right, ${socialResizeEdgeColors.left} 0 50%, ${socialResizeEdgeColors.right} 50% 100%)`;
			}
			visual.style.background = previewBackground;
			const image = document.createElement('img');
			image.src = previewUrl;
			image.alt = '';
			image.style.background = previewBackground;
			image.style.objectPosition = position.value === 'left' ? 'left center'
				: position.value === 'right' ? 'right center'
					: position.value === 'top' ? 'center top'
						: position.value === 'bottom' ? 'center bottom'
							: 'center center';
			visual.appendChild(image);
		} else {
			visual.style.aspectRatio = `${imageCanvas.width} / ${imageCanvas.height}`;
			const image = document.createElement('img');
			image.src = previewUrl;
			image.alt = '';
			visual.appendChild(image);

			const sourceAspectRatio = imageCanvas.width / imageCanvas.height;
			const targetAspectRatio = preset.width / preset.height;
			let cropLeft = 0;
			let cropTop = 0;
			let cropWidth = 100;
			let cropHeight = 100;
			if (sourceAspectRatio > targetAspectRatio) {
				cropWidth = (targetAspectRatio / sourceAspectRatio) * 100;
				cropLeft = position.value === 'left' ? 0 : position.value === 'right' ? 100 - cropWidth : (100 - cropWidth) / 2;
			} else if (sourceAspectRatio < targetAspectRatio) {
				cropHeight = (sourceAspectRatio / targetAspectRatio) * 100;
				cropTop = position.value === 'top' ? 0 : position.value === 'bottom' ? 100 - cropHeight : (100 - cropHeight) / 2;
			}

			const cropFrame = document.createElement('span');
			cropFrame.className = 'social-resize-crop-frame';
			cropFrame.style.left = `${cropLeft}%`;
			cropFrame.style.top = `${cropTop}%`;
			cropFrame.style.width = `${cropWidth}%`;
			cropFrame.style.height = `${cropHeight}%`;

			const topMask = document.createElement('span');
			topMask.className = 'social-resize-crop-mask';
			topMask.style.inset = `0 0 ${100 - cropTop}% 0`;
			const bottomMask = document.createElement('span');
			bottomMask.className = 'social-resize-crop-mask';
			bottomMask.style.inset = `${cropTop + cropHeight}% 0 0 0`;
			const leftMask = document.createElement('span');
			leftMask.className = 'social-resize-crop-mask';
			leftMask.style.inset = `${cropTop}% ${100 - cropLeft}% ${100 - cropTop - cropHeight}% 0`;
			const rightMask = document.createElement('span');
			rightMask.className = 'social-resize-crop-mask';
			rightMask.style.inset = `${cropTop}% 0 ${100 - cropTop - cropHeight}% ${cropLeft + cropWidth}%`;
			visual.appendChild(topMask);
			visual.appendChild(bottomMask);
			visual.appendChild(leftMask);
			visual.appendChild(rightMask);
			visual.appendChild(cropFrame);
		}

		const label = document.createElement('span');
		label.className = 'social-resize-preview-label';
		label.textContent = position.label;
		option.appendChild(visual);
		option.appendChild(label);
        option.addEventListener('click', async () => {
            if (!await checkUserUsage()) {
                return;
            }

            const backgroundColors = { ...socialResizeEdgeColors };
            closeSocialResizeOverlay();
            await runSocialResizePreset(preset, mode, position.value, backgroundColors);
        });
		return option;
	}

	function fillSocialResizePresetOptions(container, preset, previewUrl) {
		container.replaceChildren();
		for (const mode of ['contain', 'cover']) {
			const group = document.createElement('div');
			group.className = 'social-resize-preview-group';

			const heading = document.createElement('span');
			heading.className = 'social-resize-preview-heading';
			heading.textContent = mode === 'contain' ? 'Contain' : 'Cover';
			group.appendChild(heading);

			const options = document.createElement('div');
			options.className = 'social-resize-preview-options';
			for (const position of getSocialResizePositions(preset, mode)) {
				options.appendChild(createSocialResizePreviewOption(preset, mode, position, previewUrl));
			}
			group.appendChild(options);
			container.appendChild(group);
		}
	}

	function updateSocialResizeOverlayPosition() {
		if (!socialResizeOverlay || !currentImage) return;
		socialResizeOverlay.style.left = '0';
		socialResizeOverlay.style.top = '0';
		socialResizeOverlay.style.width = '100%';
		socialResizeOverlay.style.height = '100%';
	}

	function handleSocialResizeOverlayKeydown(event) {
		if (event.key === 'Escape') {
			closeSocialResizeOverlay();
		}
	}

	function closeSocialResizeOverlay() {
		if (socialResizeOverlay) {
			socialResizeOverlay.remove();
			socialResizeOverlay = null;
		}
		if (socialResizePreviewUrl) {
			URL.revokeObjectURL(socialResizePreviewUrl);
			socialResizePreviewUrl = null;
		}
		socialResizeEdgeColors = null;
		document.removeEventListener('keydown', handleSocialResizeOverlayKeydown);
		showHistoryControls();
	}

	function setSocialResizeBusyState(status = null) {
		if (!socialResizeTrigger) return;
		socialResizeTrigger.firstChild.textContent = status ? `${status} ` : '↔️ Resize / Social Media ';
		socialResizeTrigger.disabled = !!status || insertLayerMode;
		document.querySelectorAll('#resize-menu-options button').forEach(button => {
			button.disabled = !!status || insertLayerMode;
		});
	}

	async function runSocialResizePreset(preset, mode, position, backgroundColors) {
		setSocialResizeBusyState('Resizing...');
		await waitForNextCanvasPaint();

		try {
			await applySocialResizePreset(preset, mode, position, backgroundColors, () => setSocialResizeBusyState('Updating...'));
			await checkUserReviewPrompt();
		} catch (error) {
			console.error(`[social resize] failed | reason=${error?.message || String(error)}`);
			trigger_notice(error.message || 'Resize failed');
		} finally {
			setSocialResizeBusyState();
		}
	}

	async function openSocialResizeOverlay(preset) {
		if (!currentImage || !imageCanvas.width || !imageCanvas.height) {
			trigger_notice('Load an image first');
			return;
		}
		if (removeBackgroundInFlight || upscaleInFlight || historyRestoreInFlight) {
			trigger_notice('Wait for image processing to finish');
			return;
		}

		exitAllToolModes();
		hideHistoryControls();
		const overlay = document.createElement('div');
		socialResizeOverlay = overlay;
		overlay.id = 'social-resize-overlay';

		const content = document.createElement('div');
		content.className = 'social-resize-content';
		const heading = document.createElement('h3');
		heading.textContent = `${preset.label} · ${preset.width} × ${preset.height}`;
		content.appendChild(heading);
		const options = document.createElement('section');
		options.className = 'social-resize-section';
		options.textContent = 'Loading preview…';
		content.appendChild(options);

		const controls = document.createElement('div');
		controls.className = 'social-resize-controls';
		const closeButton = document.createElement('button');
		closeButton.type = 'button';
		closeButton.textContent = '❌';
		closeButton.setAttribute('aria-label', 'Close resize preview');
		closeButton.addEventListener('click', closeSocialResizeOverlay);
		controls.appendChild(closeButton);

		overlay.append(content, controls);
		imagePlaceholder.style.position = 'relative';
		imagePlaceholder.appendChild(overlay);
		updateSocialResizeOverlayPosition();
		document.addEventListener('keydown', handleSocialResizeOverlayKeydown);
		setSocialResizeBusyState('Loading preview…');
		try {
			const previewUrl = await createSocialResizePreviewUrl();
			if (socialResizeOverlay !== overlay) {
				URL.revokeObjectURL(previewUrl);
				socialResizePreviewUrl = null;
				return;
			}
			fillSocialResizePresetOptions(options, preset, previewUrl);
		} catch (error) {
			closeSocialResizeOverlay();
			trigger_notice(error.message);
		} finally {
			setSocialResizeBusyState();
		}
	}

	const resizeMenuOptions = document.getElementById('resize-menu-options');
	for (const preset of Object.values(socialResizePresets)) {
		const button = document.createElement('button');
		button.type = 'button';
		button.textContent = preset.label;
		const dimensions = document.createElement('small');
		dimensions.textContent = `${preset.width} × ${preset.height}`;
		button.appendChild(dimensions);
		button.addEventListener('click', () => {
			closeMenuPanelUI();
			openSocialResizeOverlay(preset);
		});
		resizeMenuOptions.firstElementChild.appendChild(button);
	}
	socialResizeTrigger.addEventListener('click', () => {
		const expanded = socialResizeTrigger.getAttribute('aria-expanded') !== 'true';
		socialResizeTrigger.setAttribute('aria-expanded', String(expanded));
		resizeMenuOptions.classList.toggle('open', expanded);
		resizeMenuOptions.inert = !expanded;
	});

	filterMenuTrigger.addEventListener('click', () => {
		const expanded = filterMenuTrigger.getAttribute('aria-expanded') !== 'true';
		filterMenuTrigger.setAttribute('aria-expanded', String(expanded));
		modelSelectCanvas.classList.toggle('open', expanded);
		modelSelectCanvas.inert = !expanded;
	});

	modelSelectCanvas.addEventListener('click', async event => {
		const button = event.target.closest('button[data-filter]');
		if (!button || button.disabled) return;
		const buttons = modelSelectCanvas.querySelectorAll('button');
		buttons.forEach(option => { option.disabled = true; });
		modelSelectCanvas.setAttribute('aria-busy', 'true');
		try {
			await waitForNextCanvasPaint();
			const applied = insertLayerMode
				? applyFilterToInsertLayer(button.dataset.filter)
				: applyFilterToCanvas(button.dataset.filter);
			if (!applied) {
				trigger_notice('Filter is not available yet');
			} else {
				closeMenuPanelUI();
				if (!insertLayerMode) await checkUserReviewPrompt();
			}
		} finally {
			buttons.forEach(option => { option.disabled = false; });
			modelSelectCanvas.removeAttribute('aria-busy');
		}
	});

	if (removeBackgroundBtn) {
		function showBackgroundColor(color) {
			transparentBackground.hidden = !color;
			backgroundColor.value = color || '#808080';
			backgroundColor.parentElement.style.backgroundColor = color || 'transparent';
			backgroundColor.title = `Background: ${color || 'Transparent'}. Choose a color`;
		}

		showBackgroundColor(loadToolPreference('removeBackground').color);
		backgroundColor.addEventListener('change', () => {
			showBackgroundColor(backgroundColor.value);
			saveToolPreference('removeBackground', { color: backgroundColor.value });
		});
		transparentBackground.addEventListener('click', () => {
			showBackgroundColor(null);
			saveToolPreference('removeBackground', { color: null });
			backgroundColor.focus();
		});

		removeBackgroundBtn.addEventListener('click', async function () {
			if (typeof window.acquireVsCodeApi === 'function') {
				trigger_notice(`Remove Background is available in the desktop app. <a href="${APP_MICROSOFT_STORE_URL}" target="_blank" rel="noopener">Get LunaCrop from the Microsoft Store</a>.`);
				return;
			}
			if (removeBackgroundInFlight) {
				return;
			}
			if (upscaleInFlight) {
				trigger_notice('Wait for Restore Detail to finish');
				return;
			}

			if (!insertLayerMode && (!currentImage || imageCanvas.width === 0 || imageCanvas.height === 0)) {
				trigger_notice('Load an image first');
				return;
			}
			if (insertLayerMode && !insertLayerImage) {
				trigger_notice('Load an image first');
				return;
			}
			if (!await checkUserUsage()) {
				return;
			}

			const requestId = ++removeBackgroundRequestCounter;

			try {
				const targetWidth = insertLayerMode
					? (insertLayerImage.naturalWidth || insertLayerImage.videoWidth || insertLayerImage.width || 0)
					: imageCanvas.width;
				const targetHeight = insertLayerMode
					? (insertLayerImage.naturalHeight || insertLayerImage.videoHeight || insertLayerImage.height || 0)
					: imageCanvas.height;
				console.log(`[remove-bg #${requestId}] start | target=${insertLayerMode ? 'floating-image' : 'canvas'} | width=${targetWidth} | height=${targetHeight} | workerReady=${removeBackgroundWorkerReady}`);
				setRemoveBackgroundBusyState(true, removeBackgroundWorkerReady ? 'Processing...' : 'Loading...');
				const imageDataUrl = insertLayerMode
					? exportInsertLayerPreviewToDataUrl()
					: imageCanvas.toDataURL('image/png');
				if (!imageDataUrl) {
					throw new Error('Failed to prepare image for background removal');
				}
				const input = insertLayerMode ? await fetch(imageDataUrl).then(response => response.blob()) : imageCanvas;
				const color = loadToolPreference('removeBackground').color;
				const alreadyTransparent = await window.imageExceedsTransparencyThreshold(input);
				if (alreadyTransparent && !color) return;
				let resultBlob = alreadyTransparent ? null : await runRemoveBackground(
					imageDataUrl, requestId, label => setRemoveBackgroundBusyState(true, label)
				);
				setRemoveBackgroundBusyState(true, 'Updating...');
				if (color) {
					const foreground = await createImageBitmap(resultBlob || input);
					const output = document.createElement('canvas');
					try {
						output.width = foreground.width;
						output.height = foreground.height;
						const context = output.getContext('2d');
						context.drawImage(foreground, 0, 0);
						context.globalCompositeOperation = 'destination-over';
						context.fillStyle = color;
						context.fillRect(0, 0, output.width, output.height);
					} finally {
						foreground.close();
					}
					resultBlob = await new Promise(resolve => output.toBlob(resolve, 'image/png'));
					if (!resultBlob) throw new Error('Could not create the image with the selected background.');
				}
				if (insertLayerMode) {
					await applyProcessedImageBlobToInsertLayer(resultBlob, requestId);
				} else {
					await applyProcessedImageBlobToCanvas(resultBlob, requestId);
				}
				await checkUserReviewPrompt();
				console.log(`[remove-bg #${requestId}] complete | target=${insertLayerMode ? 'floating-image' : 'canvas'} | width=${targetWidth} | height=${targetHeight}`);
			} catch (error) {
				console.error(`[remove-bg #${requestId}] failed | stage=processing | reason=${error?.message || String(error)}`);
				trigger_error(`Remove Background: ${error?.message || String(error)}`);
			} finally {
				setRemoveBackgroundBusyState(false, 'Remove Background');
			}
		});
	}

	if (upscaleBtn) {
		upscaleBtn.addEventListener('click', async function () {
			if (typeof window.acquireVsCodeApi === 'function') {
				trigger_notice(`Restore Details is available in the desktop app. <a href="${APP_MICROSOFT_STORE_URL}" target="_blank" rel="noopener">Get LunaCrop from the Microsoft Store</a>.`);
				return;
			}
			if (upscaleInFlight) {
				return;
			}
			if (removeBackgroundInFlight) {
				trigger_notice('Wait for Remove Background to finish');
				return;
			}

			if (!insertLayerMode && (!currentImage || imageCanvas.width === 0 || imageCanvas.height === 0)) {
				trigger_notice('Load an image first');
				return;
			}
			if (insertLayerMode && !insertLayerImage) {
				trigger_notice('Load an image first');
				return;
			}
			if (!await checkUserUsage()) {
				return;
			}

			const targetKind = insertLayerMode ? 'floating-image' : 'canvas';
			if (targetKind === 'canvas') {
				exitAllToolModes();
			}
			const restoreInput = prepareRestoreDetailInput(targetKind === 'floating-image' ? insertLayerImage : imageCanvas);
			if (!restoreInput?.imageDataUrl) {
				trigger_notice('Failed to prepare image for Restore Detail');
				return;
			}

			const requestId = ++upscaleRequestCounter;
			try {
				await startUpscaleRun({
					requestId,
					imageDataUrl: restoreInput.imageDataUrl,
					targetWidth: restoreInput.width,
					targetHeight: restoreInput.height,
					targetKind
				});
				if (targetKind === 'canvas') {
					await checkUserReviewPrompt();
				}
			} catch (error) {
				console.error(`[upscale #${requestId}] failed | stage=processing | reason=${error?.message || String(error)}`);
				await restoreUpscalePreviewSession(requestId);
				clearUpscalePreviewSession(requestId);
				trigger_error(`Restore Details: ${error?.message || String(error)}`);
			} finally {
				clearUpscalePreviewSession(requestId);
				setUpscaleBusyState(false, 'Restore Detail');
			}
		});
	}

	window.addEventListener('resize', () => {
		updateSocialResizeOverlayPosition();
		updateInsertLayerDisplay();
		if (arrowPreviewCanvas) {
			const canvasRect = imageCanvas.getBoundingClientRect();
			const containerRect = imageCanvas.parentElement.getBoundingClientRect();
			arrowPreviewCanvas.style.top = ((canvasRect.top - containerRect.top) / uiZoomFactor) + 'px';
			arrowPreviewCanvas.style.left = ((canvasRect.left - containerRect.left) / uiZoomFactor) + 'px';
			arrowPreviewCanvas.style.width = (canvasRect.width / uiZoomFactor) + 'px';
			arrowPreviewCanvas.style.height = (canvasRect.height / uiZoomFactor) + 'px';
		}
		if (!upscalePreviewProcessingRect || !upscalePreviewProcessingEl) {
			return;
		}

		requestAnimationFrame(() => {
			if (!upscalePreviewProcessingRect) {
				return;
			}
			updateUpscaleProcessingOverlay(
				upscalePreviewProcessingRect.x,
				upscalePreviewProcessingRect.y,
				upscalePreviewProcessingRect.width,
				upscalePreviewProcessingRect.height
			);
		});
	});

	// Update canvas with generated image and save to history
	async function updateCanvasWithGeneratedImage(base64ImageContent) {
		return new Promise((resolve, reject) => {
			try {
				// Save current state to history before updating
				if (currentImage) {
					saveToHistory();
				}

				// Create image from base64
				const img = new Image();
				img.onload = function () {
					// Set canvas size to image size
					imageCanvas.width = img.width;
					imageCanvas.height = img.height;

					// Clear canvas and draw new image
					ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
					ctx.drawImage(img, 0, 0);

					// Update current image reference
					currentImage = img;

					// Generate and store filename for this AI-generated image
					// Only generate new filename if we don't have one or if this is the first image
					if (!localStorage.getItem('ufo-canvas-current-filename')) {
						generateImageFilename();
					}

					// Show canvas and hide placeholder
					imageCanvas.style.display = 'block';
					hidePlaceholderContent();

					// Save new state to history
					saveToHistory();

					// Save to storage
					saveStateToStorage();

					// Update undo/redo buttons
					updateHistoryButtons();

					resolve();
				};

				img.onerror = function () {
					reject(new Error('Failed to load generated image'));
				};

				// Set image source
				img.src = 'data:image/png;base64,' + base64ImageContent;
			} catch (error) {
				reject(error);
			}
		});
	}

	// Image editing functions
	let cropMode = false;
	let cropOverlay = null;
	let cropBox = { x: 0, y: 0, width: 0, height: 0 };
	let cropSessionHistory = [];
	let cropSessionIndex = -1;
	let cropAspectRatio = null; // null = free, or a number like 1, 1.5, 0.5, etc.
	let activeCropHandle = null;
	let cropDragStart = null;

	// Text editing variables
	let textMode = false;
	let textOverlay = null;
	let currentTextElement = null;
	let textIsDragging = false;
	let textDragStart = null;

	// Resize editing variables
	let resizeMode = false;
	let closeRotation = null;

	// Color to Alpha editing variables
	let colorToAlphaMode = false;

	// Brush tool variables
	let brushMode = false;
	let brushOverlay = null;
	let isDrawing = false;
	let lastX = 0;
	let lastY = 0;

	// Arrow tool variables
	let arrowMode = false;
	let arrowOverlay = null;
	let isDrawingArrow = false;
	let arrowStartX = 0;
	let arrowStartY = 0;
	let arrowPreviewCanvas = null;

	// Zoom functionality variables
	let zoomLevel = 1;
	let zoomPanX = 0;
	let zoomPanY = 0;
	let isZoomed = false;
	let originalCanvasSize = { width: 0, height: 0 };
	let zoomOriginX = 0;
	let zoomOriginY = 0;
	let preventZoomActivation = false; // Flag to prevent zoom activation after crop

	// Tool Preferences Management
	function saveToolPreference(toolName, preferences) {
		toolPreferences[toolName] = preferences;
		setStorageData(TOOL_PREFS_KEY, JSON.stringify(toolPreferences)).catch(() => {});
	}

	function loadToolPreference(toolName, defaults = {}) {
		return toolPreferences[toolName] || defaults;
	}

	window.canvasToolPreferences = { load: loadToolPreference, save: saveToolPreference };

	function saveCropSelectionPreference() {
		if (!imageCanvas.width || !imageCanvas.height) return;

		const toolName = cropOverlayMode === 'crop' ? 'crop' : cropOverlayMode;
		const preferences = loadToolPreference(toolName);
		saveToolPreference(toolName, {
			...preferences,
			selection: {
				x: cropBox.x / imageCanvas.width,
				y: cropBox.y / imageCanvas.height,
				width: cropBox.width / imageCanvas.width,
				height: cropBox.height / imageCanvas.height
			}
		});
	}

		// General function to exit all tool modes
		function exitAllToolModes() {
			closeRotation?.();
			closeSocialResizeOverlay();
			window.eraserTool?.exit();
			window.objectDetectionTool?.exit();
			if (textMode) {
				if (textOverlay?.cancelSession) {
					textOverlay.cancelSession();
				} else {
					exitTextMode();
				}
			}
		if (cropMode) {
			exitCropMode();
		}
		if (resizeMode) {
			exitResizeMode();
		}
		if (colorToAlphaMode) {
			exitColorToAlphaMode();
		}
		if (brushMode) {
			if (brushOverlay?.cancelSession) {
				brushOverlay.cancelSession();
			} else {
				exitBrushMode();
			}
		}
		if (arrowMode) {
			if (arrowOverlay?.cancelSession) {
				arrowOverlay.cancelSession();
			} else {
				exitArrowMode();
			}
		}
		if (insertLayerMode) {
			exitInsertLayerMode();
		}
		if (isZoomed) {
			exitZoomMode();
		}
	}

	window.exitAllCanvasToolModes = exitAllToolModes;

	function getActiveToolPrimaryActionButton() {
		if (closeRotation) return document.getElementById('rotate-apply');
		if (textMode) {
			return document.getElementById('finish-text');
		}
		if (cropMode) {
			return cropOverlay?.querySelector('.crop-apply-btn');
		}
		if (resizeMode) {
			return document.getElementById('resize-apply');
		}
		if (colorToAlphaMode) {
			return document.getElementById('color-to-alpha-apply');
		}
		if (brushMode) {
			return document.getElementById('brush-done');
		}
		if (arrowMode) {
			return document.getElementById('arrow-done');
		}

		return null;
	}

	function handleCanvasToolPrimaryActionKeydown(e) {
		if (e.key !== 'Enter' || e.isComposing) {
			return;
		}

		const actionButton = getActiveToolPrimaryActionButton();
		if (!actionButton || actionButton.disabled) {
			return;
		}

		e.preventDefault();
		e.stopPropagation();
		actionButton.click();
	}

	document.addEventListener('keydown', handleCanvasToolPrimaryActionKeydown, true);

	function enableCropMode(mode = 'crop') {
		lastOperation = null;
		cropMode = true;
		cropOverlayMode = mode;

		// Hide undo/redo controls during crop mode
		hideHistoryControls();

		if (cropOverlayMode === 'crop') {
			const cropPrefs = loadToolPreference('crop', { aspectRatio: null });
			cropAspectRatio = typeof cropPrefs.aspectRatio === 'number' ? cropPrefs.aspectRatio : null;
		} else {
			cropAspectRatio = null;
		}

		const toolName = cropOverlayMode === 'crop' ? 'crop' : cropOverlayMode;
		const savedSelection = loadToolPreference(toolName).selection;
		const hasSavedSelection = savedSelection &&
			savedSelection.x >= 0 && savedSelection.y >= 0 &&
			savedSelection.width > 0 && savedSelection.height > 0 &&
			savedSelection.x + savedSelection.width <= 1 &&
			savedSelection.y + savedSelection.height <= 1;

		cropBox = mode !== 'collapse' && hasSavedSelection
			? {
				x: savedSelection.x * imageCanvas.width,
				y: savedSelection.y * imageCanvas.height,
				width: savedSelection.width * imageCanvas.width,
				height: savedSelection.height * imageCanvas.height
			}
			: { x: 0, y: 0, width: imageCanvas.width, height: imageCanvas.height };
		cropSessionHistory = [{ ...cropBox }];
		cropSessionIndex = 0;
		setActiveToolHistoryAdapter({
			canUndo: () => cropSessionIndex > 0,
			canRedo: () => cropSessionIndex < cropSessionHistory.length - 1,
			undo: () => {
				if (cropSessionIndex > 0) {
					cropSessionIndex--;
					cropBox = { ...cropSessionHistory[cropSessionIndex] };
					updateCropBoxDisplay();
				}
				updateHistoryButtons();
			},
			redo: () => {
				if (cropSessionIndex < cropSessionHistory.length - 1) {
					cropSessionIndex++;
					cropBox = { ...cropSessionHistory[cropSessionIndex] };
					updateCropBoxDisplay();
				}
				updateHistoryButtons();
			}
		});

		// Create crop overlay with handles and controls
		createCropOverlay();
	}

	function pushCropSessionSnapshot() {
		if (!cropMode) return;
		const prev = cropSessionHistory[cropSessionIndex];
		const same =
			prev &&
			prev.x === cropBox.x &&
			prev.y === cropBox.y &&
			prev.width === cropBox.width &&
			prev.height === cropBox.height;
		if (same) return;

		cropSessionHistory = cropSessionHistory.slice(0, cropSessionIndex + 1);
		cropSessionHistory.push({ ...cropBox });
		cropSessionIndex = cropSessionHistory.length - 1;
		updateHistoryButtons();
	}

	function createCropOverlay() {
		// Get canvas position relative to placeholder
		const canvasRect = imageCanvas.getBoundingClientRect();
		const placeholderRect = imagePlaceholder.getBoundingClientRect();

		const canvasOffsetX = (canvasRect.left - placeholderRect.left) / uiZoomFactor;
		const canvasOffsetY = (canvasRect.top - placeholderRect.top) / uiZoomFactor;

		// Create main overlay container - positioned exactly over the canvas
		cropOverlay = document.createElement('div');
		cropOverlay.id = 'crop-overlay-container';
		cropOverlay.style.top = canvasOffsetY + 'px';
		cropOverlay.style.left = canvasOffsetX + 'px';
		cropOverlay.style.width = (canvasRect.width / uiZoomFactor) + 'px';
		cropOverlay.style.height = (canvasRect.height / uiZoomFactor) + 'px';

		// Create dark overlay (outside crop area)
		const darkOverlay = document.createElement('div');
		darkOverlay.id = 'crop-dark-overlay';

		// Create crop box
		const cropBoxEl = document.createElement('div');
		cropBoxEl.id = 'crop-box';

		// Create 8 resize handles (corners + sides)
		const handles = [
			{ name: 'nw', cursor: 'nw-resize', style: 'top: -6px; left: -6px;' },
			{ name: 'n', cursor: 'n-resize', style: 'top: -6px; left: 50%; transform: translateX(-50%);' },
			{ name: 'ne', cursor: 'ne-resize', style: 'top: -6px; right: -6px;' },
			{ name: 'e', cursor: 'e-resize', style: 'top: 50%; right: -6px; transform: translateY(-50%);' },
			{ name: 'se', cursor: 'se-resize', style: 'bottom: -6px; right: -6px;' },
			{ name: 's', cursor: 's-resize', style: 'bottom: -6px; left: 50%; transform: translateX(-50%);' },
			{ name: 'sw', cursor: 'sw-resize', style: 'bottom: -6px; left: -6px;' },
			{ name: 'w', cursor: 'w-resize', style: 'top: 50%; left: -6px; transform: translateY(-50%);' }
		];

		handles.forEach(handle => {
			if (cropOverlayMode === 'collapse' && handle.name.length !== 1) return;
			const handleEl = document.createElement('div');
			if (cropOverlayMode === 'collapse') {
				handleEl.tabIndex = 0;
				handleEl.title = { n: 'Top edge', s: 'Bottom edge', w: 'Left edge', e: 'Right edge' }[handle.name];
				handleEl.setAttribute('aria-label', handleEl.title);
			}
			handleEl.className = 'crop-handle';
			handleEl.dataset.handle = handle.name;
			handleEl.style.cursor = handle.cursor;
			handleEl.style.cssText += handle.style;
			cropBoxEl.appendChild(handleEl);
		});

		// Create dimensions display
		const dimensionsEl = document.createElement('div');
		dimensionsEl.id = 'crop-dimensions';
		cropBoxEl.appendChild(dimensionsEl);

		// Create controls
		const controlsEl = document.createElement('div');
		controlsEl.id = 'crop-controls';

		if (cropOverlayMode === 'crop') {
			const aspectRatios = [
				{ label: 'Free', value: null },
				{ label: '1:1', value: 1 },
				{ label: '4:3', value: 4 / 3 },
				{ label: '3:4', value: 3 / 4 },
				{ label: '16:9', value: 16 / 9 },
				{ label: '9:16', value: 9 / 16 },
				{ label: '21:9', value: 21 / 9 }
			];

			aspectRatios.forEach(ratio => {
				const btn = document.createElement('button');
				btn.textContent = ratio.label;
				btn.dataset.aspectValue = ratio.value;
				btn.classList.add('aspect-ratio-btn');
				if (ratio.value === cropAspectRatio) {
					btn.classList.add('active');
				}

				btn.onclick = () => {
					cropAspectRatio = ratio.value;
					// Update all aspect ratio buttons
					controlsEl.querySelectorAll('.aspect-ratio-btn').forEach((b) => {
						const btnValue = b.dataset.aspectValue === 'null' ? null : parseFloat(b.dataset.aspectValue);
						if (btnValue === cropAspectRatio) {
							b.classList.add('active');
						} else {
							b.classList.remove('active');
						}
					});

					// Adjust crop box to match new aspect ratio using EXPAND method
					// This expands to fit the new aspect ratio, never shrinks
					if (cropAspectRatio) {
						// Calculate center of current crop box
						const centerX = cropBox.x + cropBox.width / 2;
						const centerY = cropBox.y + cropBox.height / 2;

						const currentAspect = cropBox.width / cropBox.height;

						let newWidth, newHeight;

						// EXPAND method: expand the smaller dimension to match aspect ratio
						if (cropAspectRatio > currentAspect) {
							// New aspect is wider - expand WIDTH to match, keep height
							newHeight = cropBox.height;
							newWidth = newHeight * cropAspectRatio;
						} else {
							// New aspect is taller - expand HEIGHT to match, keep width
							newWidth = cropBox.width;
							newHeight = newWidth / cropAspectRatio;
						}

						// Check if the expanded size fits within canvas bounds
						// If not, scale down to fit while maintaining aspect ratio
						if (newWidth > imageCanvas.width) {
							newWidth = imageCanvas.width;
							newHeight = newWidth / cropAspectRatio;
						}
						if (newHeight > imageCanvas.height) {
							newHeight = imageCanvas.height;
							newWidth = newHeight * cropAspectRatio;
						}

						// Update crop box dimensions
						cropBox.width = newWidth;
						cropBox.height = newHeight;

						// Re-center the crop box
						cropBox.x = centerX - newWidth / 2;
						cropBox.y = centerY - newHeight / 2;

						// Keep within canvas bounds
						if (cropBox.x < 0) cropBox.x = 0;
						if (cropBox.y < 0) cropBox.y = 0;
						if (cropBox.x + cropBox.width > imageCanvas.width) {
							cropBox.x = imageCanvas.width - cropBox.width;
						}
						if (cropBox.y + cropBox.height > imageCanvas.height) {
							cropBox.y = imageCanvas.height - cropBox.height;
						}
					}

					updateCropBoxDisplay();
					// Removed for simplicity: crop-box adjustments are not Undo steps.
					// pushCropSessionSnapshot();
					saveCropSelectionPreference();
					saveToolPreference('crop', {
						...loadToolPreference('crop'),
						aspectRatio: cropAspectRatio
					});
				};
				controlsEl.appendChild(btn);
			});
		}

		// Add apply and cancel buttons
		const applyBtn = document.createElement('button');
		applyBtn.innerHTML = `
			<svg class="editor-icon" viewBox="0 0 24 24" aria-hidden="true">
				<path d="M4 12L9 17L20 6" />
			</svg>
		`;
		applyBtn.className = 'crop-apply-btn';
		applyBtn.onclick = async () => {
			if (cropOverlayMode === 'upscale') {
				await applyUpscaleSelection();
				return;
			}
			await applyCrop();
		};

		const cancelBtn = document.createElement('button');
		cancelBtn.innerHTML = `
			<svg class="editor-icon" viewBox="0 0 24 24" aria-hidden="true">
				<path d="M6 6L18 18M18 6L6 18" />
			</svg>
		`;
		cancelBtn.className = 'crop-cancel-btn';
		cancelBtn.onclick = exitCropMode;

		const actions = document.createElement('div');
		actions.className = 'crop-actions';
		cancelBtn.setAttribute('aria-label', 'Cancel');
		applyBtn.setAttribute('aria-label', 'Apply');
		actions.append(applyBtn, cancelBtn);
		controlsEl.appendChild(actions);
		cropBoxEl.appendChild(controlsEl);

		cropOverlay.appendChild(darkOverlay);
		cropOverlay.appendChild(cropBoxEl);

		imagePlaceholder.style.position = 'relative';
		imagePlaceholder.appendChild(cropOverlay);

		// Add event listeners
		if (cropOverlayMode === 'collapse') {
			cropOverlay.style.touchAction = 'none';
			cropOverlay.style.cursor = cropBoxEl.style.cursor = 'crosshair';
			cropBoxEl.style.background = 'rgb(220 38 38 / 12%)';
			let start = null;
			function moveStripEdge(edge, position) {
				const vertical = edge === 'w' || edge === 'e';
				const axis = vertical ? 'x' : 'y';
				const dimension = vertical ? 'width' : 'height';
				const limit = imageCanvas[dimension];
				if (limit < 2) return;
				const near = cropBox[axis];
				const far = near + cropBox[dimension];
				if (edge === 'w' || edge === 'n') {
					cropBox[axis] = Math.max(0, far - limit + 1, Math.min(far - 1, position));
					cropBox[dimension] = far - cropBox[axis];
				} else {
					cropBox[dimension] = Math.max(1, Math.min(limit - near, limit - 1, position - near));
				}
				updateCropBoxDisplay();
			}
			cropOverlay.addEventListener('keydown', event => {
				const edge = event.target.dataset.handle;
				if (!edge) return;
				const vertical = edge === 'w' || edge === 'e';
				const arrows = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
				if (!arrows.includes(event.key)) return;
				event.preventDefault();
				event.stopPropagation();
				const position = { w: cropBox.x, e: cropBox.x + cropBox.width, n: cropBox.y, s: cropBox.y + cropBox.height };
				moveStripEdge(edge, position[edge] + (event.key === arrows[0] ? -1 : 1));
			});
			cropOverlay.addEventListener('pointerdown', event => {
				if (start || event.button !== 0 || event.target.closest('#crop-controls')) return;
				event.preventDefault();
				const edge = event.target.dataset.handle;
				if (edge) event.target.focus({ preventScroll: true });
				start = { x: event.clientX, y: event.clientY, id: event.pointerId, edge };
				cropOverlay.setPointerCapture(event.pointerId);
			});
			cropOverlay.addEventListener('pointermove', event => {
				if (start?.id !== event.pointerId) return;
				const dx = event.clientX - start.x;
				const dy = event.clientY - start.y;
				if (Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
				const rect = imageCanvas.getBoundingClientRect();
				if (start.edge) {
					const vertical = start.edge === 'w' || start.edge === 'e';
					const position = vertical
						? (event.clientX - rect.left) * imageCanvas.width / rect.width
						: (event.clientY - rect.top) * imageCanvas.height / rect.height;
					moveStripEdge(start.edge, Math.round(position));
					return;
				}
				const vertical = Math.abs(dx) >= Math.abs(dy);
				const size = vertical ? imageCanvas.width : imageCanvas.height;
				if (size < 2) return;
				const scale = size / (vertical ? rect.width : rect.height);
				const origin = (vertical ? start.x - rect.left : start.y - rect.top) * scale;
				const end = origin + (vertical ? dx : dy) * scale;
				const first = Math.max(0, Math.min(size - 1, Math.round(Math.min(origin, end))));
				const length = Math.max(1, Math.min(size - first, size - 1, Math.round(Math.max(origin, end)) - first));
				cropBox = vertical
					? { x: first, y: 0, width: length, height: imageCanvas.height }
					: { x: 0, y: first, width: imageCanvas.width, height: length };
				updateCropBoxDisplay();
			});
			cropOverlay.addEventListener('lostpointercapture', () => { start = null; });
		} else {
			cropBoxEl.addEventListener('mousedown', handleCropMouseDown);
		}
		document.addEventListener('mousemove', handleCropMouseMove);
		document.addEventListener('mouseup', handleCropMouseUp);
		document.addEventListener('keydown', handleCropKeydown);
		window.addEventListener('resize', updateCropBoxDisplay);
		window.addEventListener('scroll', updateCropBoxDisplay, true);

		// Initial display update
		updateCropBoxDisplay();
	}

	function updateCropBoxDisplay() {
		const cropBoxEl = document.getElementById('crop-box');
		if (!cropBoxEl || !cropOverlay) return;

		const canvasRect = imageCanvas.getBoundingClientRect();
		const placeholderRect = imagePlaceholder.getBoundingClientRect();
		cropOverlay.style.left = ((canvasRect.left - placeholderRect.left) / uiZoomFactor) + 'px';
		cropOverlay.style.top = ((canvasRect.top - placeholderRect.top) / uiZoomFactor) + 'px';
		cropOverlay.style.width = (canvasRect.width / uiZoomFactor) + 'px';
		cropOverlay.style.height = (canvasRect.height / uiZoomFactor) + 'px';

		const overlayRect = cropOverlay.getBoundingClientRect();
		const scaleX = overlayRect.width / uiZoomFactor / imageCanvas.width;
		const scaleY = overlayRect.height / uiZoomFactor / imageCanvas.height;

		cropBoxEl.style.left = (cropBox.x * scaleX) + 'px';
		cropBoxEl.style.top = (cropBox.y * scaleY) + 'px';
		cropBoxEl.style.width = (cropBox.width * scaleX) + 'px';
		cropBoxEl.style.height = (cropBox.height * scaleY) + 'px';

		// Update dimensions display
		const dimensionsEl = document.getElementById('crop-dimensions');
		if (dimensionsEl) {
			dimensionsEl.textContent = cropOverlayMode === 'upscale'
				? 'Select area to upscale'
				: `${Math.round(cropBox.width)} × ${Math.round(cropBox.height)}px`;
		}

		const boxRect = cropBoxEl.getBoundingClientRect();
		const left = Math.max(0, placeholderRect.left) + 8;
		const right = Math.min(document.documentElement.clientWidth, placeholderRect.right) - 8;
		const top = Math.max(0, placeholderRect.top) + 8;
		const bottom = Math.min(document.documentElement.clientHeight, placeholderRect.bottom) - 8;
		const controlsEl = document.getElementById('crop-controls');
		if (cropOverlayMode === 'collapse') {
			const empty = cropBox.width === imageCanvas.width && cropBox.height === imageCanvas.height;
			for (const handle of cropBoxEl.querySelectorAll('.crop-handle')) {
				const side = handle.dataset.handle === 'w' || handle.dataset.handle === 'e';
				handle.hidden = !empty && side !== (cropBox.width < imageCanvas.width);
			}
			controlsEl.querySelector('.crop-apply-btn').disabled = empty;
			if (empty) dimensionsEl.textContent = 'Drag to select a strip';
		}
		controlsEl.style.maxWidth = (Math.max(0, right - left) / uiZoomFactor) + 'px';
		const controlsRect = controlsEl.getBoundingClientRect();
		const controlsLeft = Math.max(left, Math.min(boxRect.left + boxRect.width / 2 - controlsRect.width / 2, right - controlsRect.width));
		let controlsTop = boxRect.bottom + 10;
		if (controlsTop + controlsRect.height > bottom) {
			controlsTop = boxRect.top - controlsRect.height - 10;
		}
		controlsTop = Math.max(top, Math.min(controlsTop, bottom - controlsRect.height));
		controlsEl.style.left = ((controlsLeft - boxRect.left) / uiZoomFactor - cropBoxEl.clientLeft) + 'px';
		controlsEl.style.top = ((controlsTop - boxRect.top) / uiZoomFactor - cropBoxEl.clientTop) + 'px';

		const dimensionsRect = dimensionsEl.getBoundingClientRect();
		const dimensionsLeft = Math.max(left, Math.min(boxRect.left + boxRect.width / 2 - dimensionsRect.width / 2, right - dimensionsRect.width));
		let dimensionsTop = boxRect.top - dimensionsRect.height - 8;
		if (dimensionsTop < top || (dimensionsTop < controlsTop + controlsRect.height && dimensionsTop + dimensionsRect.height > controlsTop)) {
			dimensionsTop = boxRect.top + 8;
		}
		dimensionsEl.style.left = ((dimensionsLeft - boxRect.left) / uiZoomFactor - cropBoxEl.clientLeft) + 'px';
		dimensionsEl.style.top = ((Math.max(top, Math.min(dimensionsTop, bottom - dimensionsRect.height)) - boxRect.top) / uiZoomFactor - cropBoxEl.clientTop) + 'px';
	}

	function handleCropMouseDown(e) {
		e.stopPropagation();
		if (e.target.closest('#crop-controls')) return;
		e.preventDefault();

		if (e.target.classList.contains('crop-handle')) {
			activeCropHandle = e.target.dataset.handle;
		} else if (e.target.id === 'crop-box' || e.target.closest('#crop-box')) {
			activeCropHandle = 'move';
		}

		if (activeCropHandle) {
			const overlayRect = cropOverlay.getBoundingClientRect();
			const scaleX = imageCanvas.width / overlayRect.width;
			const scaleY = imageCanvas.height / overlayRect.height;

			cropDragStart = {
				mouseX: (e.clientX - overlayRect.left) * scaleX,
				mouseY: (e.clientY - overlayRect.top) * scaleY,
				boxX: cropBox.x,
				boxY: cropBox.y,
				boxWidth: cropBox.width,
				boxHeight: cropBox.height
			};
		}
	}

	function handleCropMouseMove(e) {
		if (!activeCropHandle || !cropDragStart) return;

		const overlayRect = cropOverlay.getBoundingClientRect();
		const scaleX = imageCanvas.width / overlayRect.width;
		const scaleY = imageCanvas.height / overlayRect.height;

		const mouseX = (e.clientX - overlayRect.left) * scaleX;
		const mouseY = (e.clientY - overlayRect.top) * scaleY;

		const dx = mouseX - cropDragStart.mouseX;
		const dy = mouseY - cropDragStart.mouseY;

		if (activeCropHandle === 'move') {
			// Move the entire crop box
			cropBox.x = Math.max(0, Math.min(imageCanvas.width - cropBox.width, cropDragStart.boxX + dx));
			cropBox.y = Math.max(0, Math.min(imageCanvas.height - cropBox.height, cropDragStart.boxY + dy));
		} else {
			// Resize based on handle
			let newX = cropBox.x;
			let newY = cropBox.y;
			let newWidth = cropBox.width;
			let newHeight = cropBox.height;

			// Handle horizontal changes
			if (activeCropHandle.includes('w')) {
				newX = Math.max(0, Math.min(cropDragStart.boxX + cropDragStart.boxWidth - 20, cropDragStart.boxX + dx));
				newWidth = cropDragStart.boxX + cropDragStart.boxWidth - newX;
			} else if (activeCropHandle.includes('e')) {
				newWidth = Math.max(20, Math.min(imageCanvas.width - cropDragStart.boxX, cropDragStart.boxWidth + dx));
			}

			// Handle vertical changes
			if (activeCropHandle.includes('n')) {
				newY = Math.max(0, Math.min(cropDragStart.boxY + cropDragStart.boxHeight - 20, cropDragStart.boxY + dy));
				newHeight = cropDragStart.boxY + cropDragStart.boxHeight - newY;
			} else if (activeCropHandle.includes('s')) {
				newHeight = Math.max(20, Math.min(imageCanvas.height - cropDragStart.boxY, cropDragStart.boxHeight + dy));
			}

			// Apply aspect ratio constraint if set
			if (cropAspectRatio) {
				// Determine which dimension to constrain based on handle
				if (activeCropHandle.includes('e') || activeCropHandle.includes('w')) {
					// Width changed, adjust height
					newHeight = newWidth / cropAspectRatio;
					// If height goes out of bounds, adjust width instead
					if (newY + newHeight > imageCanvas.height) {
						newHeight = imageCanvas.height - newY;
						newWidth = newHeight * cropAspectRatio;
					}
					if (activeCropHandle.includes('w')) {
						newX = cropDragStart.boxX + cropDragStart.boxWidth - newWidth;
					}
				} else if (activeCropHandle.includes('n') || activeCropHandle.includes('s')) {
					// Height changed, adjust width
					newWidth = newHeight * cropAspectRatio;
					// If width goes out of bounds, adjust height instead
					if (newX + newWidth > imageCanvas.width) {
						newWidth = imageCanvas.width - newX;
						newHeight = newWidth / cropAspectRatio;
					}
					if (activeCropHandle.includes('n')) {
						newY = cropDragStart.boxY + cropDragStart.boxHeight - newHeight;
					}
				}
			}

			cropBox.x = newX;
			cropBox.y = newY;
			cropBox.width = newWidth;
			cropBox.height = newHeight;
		}

		updateCropBoxDisplay();
	}

	function handleCropMouseUp(e) {
		if (cropOverlayMode === 'collapse') return;
		// Removed for simplicity: crop-box adjustments are not Undo steps.
		// pushCropSessionSnapshot();
		saveCropSelectionPreference();
		activeCropHandle = null;
		cropDragStart = null;
	}

	function handleCropKeydown(e) {
		if (e.key === 'Escape' && cropMode) {
			exitCropMode();
		} else if (e.key === 'Enter' && cropMode) {
			if (cropOverlayMode === 'upscale') {
				applyUpscaleSelection();
				return;
			}
			applyCrop();
		}
	}

	async function applyCrop() {
		if (cropOverlayMode === 'collapse') {
			const width = imageCanvas.width;
			const height = imageCanvas.height;
			const vertical = cropBox.width < width;
			if (!vertical && cropBox.height >= height) return;
			const source = ctx.getImageData(0, 0, width, height);
			if (vertical) {
				imageCanvas.width = width - cropBox.width;
				ctx.putImageData(source, 0, 0);
				const right = cropBox.x + cropBox.width;
				if (right < width) ctx.putImageData(source, -cropBox.width, 0, right, 0, width - right, height);
			} else {
				imageCanvas.height = height - cropBox.height;
				ctx.putImageData(source, 0, 0);
				const bottom = cropBox.y + cropBox.height;
				if (bottom < height) ctx.putImageData(source, 0, -cropBox.height, 0, bottom, width, height - bottom);
			}
			exitCropMode();
			saveToHistory();
			return;
		}
		cropCanvas(imageCanvas, cropBox);

		// Save to history
		saveToHistory();

		// Exit crop mode
		exitCropMode();
	}

	async function applyUpscaleSelection() {
		if (!cropMode || cropOverlayMode !== 'upscale' || upscaleInFlight || removeBackgroundInFlight) {
			return;
		}

		const regionRect = {
			x: Math.round(cropBox.x),
			y: Math.round(cropBox.y),
			width: Math.max(1, Math.round(cropBox.width)),
			height: Math.max(1, Math.round(cropBox.height))
		};

		const imageDataUrl = exportCanvasRegionToDataUrl(regionRect);
		exitCropMode();

		if (!imageDataUrl) {
			trigger_notice('Failed to prepare selected area for Restore Detail');
			return;
		}

		const requestId = ++upscaleRequestCounter;

		try {
			await startUpscaleRun({
				requestId,
				imageDataUrl,
				targetWidth: regionRect.width,
				targetHeight: regionRect.height,
				targetKind: 'canvas-region',
				regionRect
			});
			await checkUserReviewPrompt();
		} catch (error) {
			console.error(`[upscale #${requestId}] failed | stage=processing | reason=${error?.message || String(error)}`);
			await restoreUpscalePreviewSession(requestId);
			clearUpscalePreviewSession(requestId);
			trigger_error(`Restore Details: ${error?.message || String(error)}`);
		} finally {
			clearUpscalePreviewSession(requestId);
			setUpscaleBusyState(false, 'Restore Detail');
		}
	}

	function removeCropOverlay() {
		if (cropOverlay) {
			cropOverlay.remove();
			cropOverlay = null;
		}
	}

	function exitCropMode() {
		if (!cropMode) return;

		cropMode = false;
		cropOverlayMode = 'crop';
		setActiveToolHistoryAdapter(null);
		activeCropHandle = null;
		cropDragStart = null;
		cropAspectRatio = null;
		cropSessionHistory = [];
		cropSessionIndex = -1;

		// Remove event listeners
		document.removeEventListener('mousemove', handleCropMouseMove);
		document.removeEventListener('mouseup', handleCropMouseUp);
		document.removeEventListener('keydown', handleCropKeydown);
		window.removeEventListener('resize', updateCropBoxDisplay);
		window.removeEventListener('scroll', updateCropBoxDisplay, true);

		// Remove overlay
		removeCropOverlay();

		// Show undo/redo controls again
		showHistoryControls();

		// Prevent zoom activation for a short time
		preventZoomActivation = true;
		setTimeout(() => {
			preventZoomActivation = false;
		}, 300);
	}

		// Text tool functions
		function undoTextSessionStep() {
			if (!currentTextElement) {
				return;
			}

			currentTextElement.focus();
			const previousValue = currentTextElement.value;

			// If the live text box is already empty, the next undo should close it.
			if (!previousValue) {
				textOverlay?.cancelSession?.();
				return;
			}

			document.execCommand('undo');

			if (!currentTextElement) {
				return;
			}

			if (currentTextElement.value !== previousValue) {
				updateCurrentText();
				return;
			}

			// If browser input undo has nothing left to do, treat the final undo
			// the same way as Escape and close the text session.
			textOverlay?.cancelSession?.();
		}

			function enableTextMode(sessionState = null) {
			textMode = true;
			hideHistoryControls();
			imageCanvas.style.cursor = 'text';
			setActiveToolHistoryAdapter({
				canUndo: () => !!currentTextElement,
				canRedo: () => !!currentTextElement,
				undo: undoTextSessionStep,
				redo: () => {
					if (currentTextElement) {
						currentTextElement.focus();
						document.execCommand('redo');
					}
				}
			});

			createTextControls(sessionState);
			imageCanvas.addEventListener('click', placeTextOnImage);
			document.addEventListener('keydown', handleTextKeydown);

			if (sessionState?.text) {
				createTextInputElement({
					text: sessionState.text,
					x: sessionState.x,
					y: sessionState.y
				});
			}
		}

		function createTextControls(sessionState = null) {
			const prefs = sessionState?.prefs || loadToolPreference('text', {
				fontSize: 24,
				textColor: '#000000',
				outlineEnabled: true,
				outlineColor: '#ffffff',
				backgroundEnabled: false,
				backgroundColor: '#ffffff'
			});

			textOverlay = document.createElement('div');
			textOverlay.id = 'text-controls';
			textOverlay.sessionBaseCanvasData = sessionState?.baseCanvasData || cloneCanvasDataUrl();
			textOverlay.innerHTML = `
	            <label>Size:</label>
	            <input type="range" id="live-font-size" min="12" max="72" value="${prefs.fontSize}">
	            <span id="live-size-display">${prefs.fontSize}px</span>

	            <label>Color:</label>
	            <input type="color" id="live-text-color" value="${prefs.textColor}">
	            <span></span>

	            <label>Outline:</label>
	            <input type="checkbox" id="outline-enabled" ${prefs.outlineEnabled ? 'checked' : ''}>
	            <input type="color" id="live-outline-color" value="${prefs.outlineColor}">

	            <label>Background:</label>
	            <input type="checkbox" id="background-enabled" ${prefs.backgroundEnabled ? 'checked' : ''}>
	            <input type="color" id="live-background-color" value="${prefs.backgroundColor}">

	            <div class="dialog-actions">
	                <button id="finish-text">Done</button>
	                <button id="cancel-text">Cancel</button>
	            </div>
	        `;

			imagePlaceholder.style.position = 'relative';
			imagePlaceholder.appendChild(textOverlay);

			const fontSizeSlider = textOverlay.querySelector('#live-font-size');
			const sizeDisplay = textOverlay.querySelector('#live-size-display');
			const textColorInput = textOverlay.querySelector('#live-text-color');
			const outlineEnabledInput = textOverlay.querySelector('#outline-enabled');
			const outlineColorInput = textOverlay.querySelector('#live-outline-color');
			const backgroundEnabledInput = textOverlay.querySelector('#background-enabled');
			const backgroundColorInput = textOverlay.querySelector('#live-background-color');
			const finishBtn = textOverlay.querySelector('#finish-text');

			const getCurrentTextPrefs = () => ({
				fontSize: parseInt(fontSizeSlider.value, 10),
				textColor: textColorInput.value,
				outlineEnabled: outlineEnabledInput.checked,
				outlineColor: outlineColorInput.value,
				backgroundEnabled: backgroundEnabledInput.checked,
				backgroundColor: backgroundColorInput.value
			});

			const saveCurrentPrefs = () => {
				saveToolPreference('text', getCurrentTextPrefs());
			};

			const syncTextControlsState = () => {
				sizeDisplay.textContent = fontSizeSlider.value + 'px';
				outlineColorInput.disabled = !outlineEnabledInput.checked;
				outlineColorInput.style.opacity = outlineEnabledInput.checked ? '1' : '0.5';
				backgroundColorInput.disabled = !backgroundEnabledInput.checked;
			};

			const captureCurrentTextSession = () => {
				const textValue = currentTextElement?.value?.trim();
				if (!textValue) {
					return null;
				}

				return {
					baseCanvasData: textOverlay?.sessionBaseCanvasData || cloneCanvasDataUrl(),
					text: textValue,
					x: parseFloat(currentTextElement.style.left) || 0,
					y: parseFloat(currentTextElement.style.top) || 0,
					prefs: getCurrentTextPrefs()
				};
			};

			const cancelTextSession = () => {
				if (currentTextElement) {
					currentTextElement.remove();
					currentTextElement = null;
				}
				exitTextMode();
			};

			const commitTextSessionAndExit = async () => {
			const hasTextToApply = !!(currentTextElement && currentTextElement.value.trim());

				// Removed for simplicity: do not save editable text as an Undo history state.
				// const sessionSnapshot = captureCurrentTextSession();
				// if (sessionSnapshot) {
				// 	commitHistoryState(
				// 		createTextSessionHistoryState(sessionSnapshot),
				// 		{
				// 			overwrite: shouldOverwriteCurrentHistoryState('text-session'),
				// 			persist: false
				// 		}
				// 	);
				// }

				if (currentTextElement) {
					finalizeText();
				}
				exitTextMode();
			};

			textOverlay.cancelSession = cancelTextSession;
			textOverlay.querySelector('#cancel-text').onclick = cancelTextSession;
			textOverlay.doneSession = commitTextSessionAndExit;
			textOverlay.getSessionState = captureCurrentTextSession;

			fontSizeSlider.addEventListener('input', function () {
				syncTextControlsState();
				if (currentTextElement) {
					updateCurrentText();
				}
				saveCurrentPrefs();
			});

			textColorInput.addEventListener('input', function () {
				if (currentTextElement) {
					updateCurrentText();
				}
				saveCurrentPrefs();
			});

			outlineEnabledInput.addEventListener('change', function () {
				syncTextControlsState();
				if (currentTextElement) {
					updateCurrentText();
				}
				saveCurrentPrefs();
			});

			outlineColorInput.addEventListener('input', function () {
				if (currentTextElement) {
					updateCurrentText();
				}
				saveCurrentPrefs();
			});

			backgroundEnabledInput.addEventListener('change', function () {
				syncTextControlsState();
				if (currentTextElement) {
					updateCurrentText();
				}
				saveCurrentPrefs();
			});

			backgroundColorInput.addEventListener('input', function () {
				if (currentTextElement) {
					updateCurrentText();
				}
				saveCurrentPrefs();
			});

			finishBtn.addEventListener('click', async function () {
				await commitTextSessionAndExit();
			});

			syncTextControlsState();
		}

		function createTextInputElement({ x = 0, y = 0, text = '' } = {}) {
			if (currentTextElement) {
				currentTextElement.remove();
				currentTextElement = null;
			}

			currentTextElement = document.createElement('input');
			currentTextElement.type = 'text';
			currentTextElement.placeholder = 'Type here...';
			currentTextElement.className = 'text-input-element';
			currentTextElement.style.left = `${Math.round(x)}px`;
			currentTextElement.style.top = `${Math.round(y)}px`;
			currentTextElement.value = text;

			imagePlaceholder.appendChild(currentTextElement);
			updateCurrentText();
			currentTextElement.focus();
			if (text) {
				currentTextElement.setSelectionRange(text.length, text.length);
			}

			currentTextElement.addEventListener('input', function () {
				updateCurrentText();
			});

			currentTextElement.addEventListener('keydown', function (e) {
				const normalizedKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';
				const isUndoShortcut = (normalizedKey === 'z' || e.code === 'KeyZ') && !e.shiftKey;
				const isRedoShortcut = normalizedKey === 'y' || e.code === 'KeyY' || (e.shiftKey && (normalizedKey === 'z' || e.code === 'KeyZ'));

				if (e.ctrlKey || e.metaKey) {
					if (isUndoShortcut) {
						e.preventDefault();
						e.stopPropagation();
						clickHistoryButton('undo');
						return;
					}

					if (isRedoShortcut) {
						e.preventDefault();
						e.stopPropagation();
						clickHistoryButton('redo');
						return;
					}
				}

				if (e.key === 'Enter') {
					e.preventDefault();
					textOverlay?.doneSession?.();
				}
			});

			currentTextElement.addEventListener('mousedown', function (e) {
				if (e.target !== this) {
					return;
				}

				let isDragging = true;
				const rect = this.getBoundingClientRect();
				const placeholderRect = imagePlaceholder.getBoundingClientRect();
				const dragOffset = {
					x: e.clientX - rect.left,
					y: e.clientY - rect.top
				};

				e.preventDefault();

				const handleMouseMove = (moveEvent) => {
					if (!isDragging) {
						return;
					}
					const currentPlaceholderRect = imagePlaceholder.getBoundingClientRect();
					const newX = (moveEvent.clientX - currentPlaceholderRect.left - dragOffset.x) / uiZoomFactor;
					const newY = (moveEvent.clientY - currentPlaceholderRect.top - dragOffset.y) / uiZoomFactor;
					const maxX = imagePlaceholder.offsetWidth - this.offsetWidth;
					const maxY = imagePlaceholder.offsetHeight - this.offsetHeight;

					this.style.left = Math.max(0, Math.min(newX, maxX)) + 'px';
					this.style.top = Math.max(0, Math.min(newY, maxY)) + 'px';
				};

				const handleMouseUp = () => {
					isDragging = false;
					document.removeEventListener('mousemove', handleMouseMove);
					document.removeEventListener('mouseup', handleMouseUp);
					setTimeout(() => this.focus(), 10);
				};

				document.addEventListener('mousemove', handleMouseMove);
				document.addEventListener('mouseup', handleMouseUp);
			});
		}

		function placeTextOnImage(e) {
			if (!textMode) return;

			if (currentTextElement) {
				finalizeText();
				if (textOverlay) {
					textOverlay.sessionBaseCanvasData = cloneCanvasDataUrl();
				}
			}

			const placeholderRect = imagePlaceholder.getBoundingClientRect();
			const x = (e.clientX - placeholderRect.left) / uiZoomFactor;
			const y = (e.clientY - placeholderRect.top) / uiZoomFactor;

			createTextInputElement({ x, y });
		}

	function updateCurrentText() {
		if (!currentTextElement) return;

		const fontSize = document.getElementById('live-font-size').value;
		const color = document.getElementById('live-text-color').value;
		const outlineColor = document.getElementById('live-outline-color').value;
		const backgroundColor = document.getElementById('live-background-color').value;
		const outlineEnabled = document.getElementById('outline-enabled').checked;
		const backgroundEnabled = document.getElementById('background-enabled').checked;

		currentTextElement.style.fontSize = fontSize + 'px';
		currentTextElement.style.fontFamily = 'Arial, sans-serif';
		currentTextElement.style.fontWeight = '400';
		currentTextElement.style.lineHeight = '1';
		currentTextElement.style.color = color;

		// Apply background only if enabled
		if (backgroundEnabled) {
			currentTextElement.style.backgroundColor = backgroundColor;
		} else {
			currentTextElement.style.backgroundColor = 'transparent';
		}

		// Apply outline only if enabled
		if (outlineEnabled) {
			currentTextElement.style.textShadow = `1px 1px 0 ${outlineColor}, -1px -1px 0 ${outlineColor}, 1px -1px 0 ${outlineColor}, -1px 1px 0 ${outlineColor}`;
		} else {
			currentTextElement.style.textShadow = 'none';
		}

		const measureCanvas = document.createElement('canvas');
		const measureCtx = measureCanvas.getContext('2d');
		measureCtx.font = `400 ${fontSize}px Arial, sans-serif`;
		const measuredWidth = measureCtx.measureText(currentTextElement.value || currentTextElement.placeholder || '').width;
		const horizontalPadding = 16;
		const borderAllowance = 2;
		currentTextElement.style.width = Math.max(100, Math.ceil(measuredWidth + horizontalPadding + borderAllowance)) + 'px';
	}

		function finalizeText(exportContext = null) {
			const textContext = exportContext || ctx;
			if (!currentTextElement || !currentTextElement.value.trim()) {
				if (currentTextElement && !exportContext) {
					currentTextElement.remove();
					currentTextElement = null;
				}
				return false;
			}

		const text = currentTextElement.value.trim();
		const textElementRect = currentTextElement.getBoundingClientRect();
		const canvasRect = imageCanvas.getBoundingClientRect();
		const computedStyle = window.getComputedStyle(currentTextElement);

		// Calculate the scaling factor between canvas display size and actual canvas size
		const scaleX = imageCanvas.width / canvasRect.width;
		const scaleY = imageCanvas.height / canvasRect.height;

		const borderLeft = parseFloat(computedStyle.borderLeftWidth) || 0;
		const borderTop = parseFloat(computedStyle.borderTopWidth) || 0;
		const paddingLeft = parseFloat(computedStyle.paddingLeft) || 0;
		const paddingTop = parseFloat(computedStyle.paddingTop) || 0;
		const displayFontSize = parseFloat(computedStyle.fontSize) || parseInt(document.getElementById('live-font-size').value);
		const canvasFontScale = (scaleX + scaleY) / 2 * uiZoomFactor;
		const canvasFontSize = displayFontSize * canvasFontScale;
		const canvasX = Math.round((textElementRect.left - canvasRect.left + (borderLeft + paddingLeft) * uiZoomFactor) * scaleX);
		const canvasY = Math.round((textElementRect.top - canvasRect.top + (borderTop + paddingTop) * uiZoomFactor) * scaleY);
		const textVerticalOffset = Math.max(1, Math.round(scaleY * uiZoomFactor * 2));
		const finalCanvasY = canvasY + textVerticalOffset;
		const fontFamily = computedStyle.fontFamily || 'Arial, sans-serif';
		const fontWeight = computedStyle.fontWeight || '400';
		const color = document.getElementById('live-text-color').value;
		const outlineColor = document.getElementById('live-outline-color').value;
		const backgroundColor = document.getElementById('live-background-color').value;
		const outlineEnabled = document.getElementById('outline-enabled').checked;
		const backgroundEnabled = document.getElementById('background-enabled').checked;

		// Add text to canvas
		textContext.save();
		textContext.font = `${fontWeight} ${canvasFontSize}px ${fontFamily}`;
		textContext.textAlign = 'left';
		textContext.textBaseline = 'top';

		// Measure text for background rectangle
		const textMetrics = textContext.measureText(text);
		const textWidth = textMetrics.width;

		// Calculate text height more accurately using font metrics
		const textHeight = (textMetrics.actualBoundingBoxAscent || canvasFontSize * 0.8) +
			(textMetrics.actualBoundingBoxDescent || canvasFontSize * 0.2);

		// Draw background rectangle only if enabled
		if (backgroundEnabled) {
			textContext.fillStyle = backgroundColor;
			textContext.fillRect(canvasX - 4, finalCanvasY - 2, textWidth + 8, textHeight + 4);
		}

		// Add text outline first only if enabled
		if (outlineEnabled) {
			textContext.strokeStyle = outlineColor;
			textContext.lineWidth = Math.max(2, canvasFontSize / 15);
			textContext.strokeText(text, canvasX, finalCanvasY);
		}

		// Add text fill on top
		textContext.fillStyle = color;
		textContext.fillText(text, canvasX, finalCanvasY);

		textContext.restore();

		if (exportContext) return true;

		// Remove text input element
		currentTextElement.remove();
		currentTextElement = null;

			// Save to history
			saveToHistory();
			return true;
		}

		function handleTextKeydown(e) {
			if (e.key === 'Escape' && textMode) {
				textOverlay?.cancelSession?.();
			}
		}

		function removeTextControls() {
			const controls = document.getElementById('text-controls');
			if (controls) {
				controls.remove();
			}
			textOverlay = null;
		}

		function exitTextMode() {
			if (!textMode) return; // Already exited

		textMode = false;
		setActiveToolHistoryAdapter(null);
		imageCanvas.style.cursor = 'default';

		// Remove event listeners
		imageCanvas.removeEventListener('click', placeTextOnImage);
		document.removeEventListener('keydown', handleTextKeydown);

		// Remove controls and any active text input
		removeTextControls();
		if (currentTextElement) {
			currentTextElement.remove();
			currentTextElement = null;
		}

		showHistoryControls();
	}


	function resizeImage() {
		lastOperation = null;
		resizeMode = true;
		hideHistoryControls();
		createResizeOverlay();
	}

	function createResizeOverlay() {
		const resizeOverlay = document.createElement('div');
		resizeOverlay.id = 'resize-overlay';

		const aspectRatio = imageCanvas.width / imageCanvas.height;
		const resizePrefs = loadToolPreference('resize', {
			width: imageCanvas.width,
			height: imageCanvas.height,
			widthAuto: false,
			heightAuto: true
		});
		const normalizeResizeDimension = (value, fallback) => {
			const parsed = parseInt(value, 10);
			return parsed > 0 ? parsed : fallback;
		};
		let initialWidthAuto = !!resizePrefs.widthAuto;
		let initialHeightAuto = !!resizePrefs.heightAuto;
		if (initialWidthAuto && initialHeightAuto) {
			initialWidthAuto = false;
			initialHeightAuto = true;
		}
		let initialWidth = normalizeResizeDimension(resizePrefs.width, imageCanvas.width);
		let initialHeight = normalizeResizeDimension(resizePrefs.height, imageCanvas.height);
		if (initialWidthAuto) {
			initialWidth = Math.max(1, Math.round(initialHeight * aspectRatio));
		} else if (initialHeightAuto) {
			initialHeight = Math.max(1, Math.round(initialWidth / aspectRatio));
		}

		resizeOverlay.innerHTML = `
            <h3>Resize Image</h3>

            <label>Width:</label>
            <input type="number" id="resize-width" value="${initialWidth}" ${initialWidthAuto ? 'disabled' : ''}>
            <div class="checkbox-group">
                <input type="checkbox" id="width-auto" ${initialWidthAuto ? 'checked' : ''}>
                <label for="width-auto">Auto</label>
            </div>

            <label>Height:</label>
            <input type="number" id="resize-height" value="${initialHeight}" ${initialHeightAuto ? 'disabled' : ''}>
            <div class="checkbox-group">
                <input type="checkbox" id="height-auto" ${initialHeightAuto ? 'checked' : ''}>
                <label for="height-auto">Auto</label>
            </div>

            <div class="dialog-actions">
                <button id="resize-apply">Apply</button>
                <button id="resize-cancel">Cancel</button>
            </div>
        `;

		imagePlaceholder.style.position = 'relative';
		imagePlaceholder.appendChild(resizeOverlay);

		// Get elements
		const widthInput = resizeOverlay.querySelector('#resize-width');
		const heightInput = resizeOverlay.querySelector('#resize-height');
		const widthAuto = resizeOverlay.querySelector('#width-auto');
		const heightAuto = resizeOverlay.querySelector('#height-auto');
		const applyBtn = resizeOverlay.querySelector('#resize-apply');
		const cancelBtn = resizeOverlay.querySelector('#resize-cancel');
		let suppressResizeHistory = false;
		let resizeHistory = [];
		let resizeHistoryIndex = -1;


		widthInput.style.opacity = widthAuto.checked ? '0.5' : '1';
		heightInput.style.opacity = heightAuto.checked ? '0.5' : '1';

		const captureResizeState = () => ({
			width: widthInput.value,
			height: heightInput.value,
			widthAuto: widthAuto.checked,
			heightAuto: heightAuto.checked
		});

		const saveCurrentResizePrefs = () => {
			const state = captureResizeState();
			saveToolPreference('resize', {
				width: normalizeResizeDimension(state.width, imageCanvas.width),
				height: normalizeResizeDimension(state.height, imageCanvas.height),
				widthAuto: state.widthAuto,
				heightAuto: state.heightAuto
			});
		};

		const applyResizeState = (state) => {
			suppressResizeHistory = true;
			widthInput.value = state.width;
			heightInput.value = state.height;
			widthAuto.checked = state.widthAuto;
			heightAuto.checked = state.heightAuto;

			widthInput.disabled = widthAuto.checked;
			widthInput.style.opacity = widthAuto.checked ? '0.5' : '1';
			heightInput.disabled = heightAuto.checked;
			heightInput.style.opacity = heightAuto.checked ? '0.5' : '1';
			suppressResizeHistory = false;
		};

		const pushResizeState = () => {
			if (suppressResizeHistory) return;
			const state = captureResizeState();
			const prev = resizeHistory[resizeHistoryIndex];
			const same =
				prev &&
				prev.width === state.width &&
				prev.height === state.height &&
				prev.widthAuto === state.widthAuto &&
				prev.heightAuto === state.heightAuto;
			if (same) return;

			resizeHistory = resizeHistory.slice(0, resizeHistoryIndex + 1);
			resizeHistory.push(state);
			resizeHistoryIndex = resizeHistory.length - 1;
			saveCurrentResizePrefs();
			updateHistoryButtons();
		};

		resizeHistory = [captureResizeState()];
		resizeHistoryIndex = 0;
		setActiveToolHistoryAdapter({
			canUndo: () => resizeHistoryIndex > 0,
			canRedo: () => resizeHistoryIndex < resizeHistory.length - 1,
			undo: () => {
				if (resizeHistoryIndex > 0) {
					resizeHistoryIndex--;
					applyResizeState(resizeHistory[resizeHistoryIndex]);
				}
				updateHistoryButtons();
			},
			redo: () => {
				if (resizeHistoryIndex < resizeHistory.length - 1) {
					resizeHistoryIndex++;
					applyResizeState(resizeHistory[resizeHistoryIndex]);
				}
				updateHistoryButtons();
			}
		});

		// Auto checkbox handlers
		widthAuto.addEventListener('change', function () {
			if (this.checked) {
				widthInput.disabled = true;
				widthInput.style.opacity = '0.5';
				heightAuto.checked = false;
				heightInput.disabled = false;
				heightInput.style.opacity = '1';
				// Calculate width based on height
				const newWidth = Math.max(1, Math.round(heightInput.value * aspectRatio));
				widthInput.value = newWidth;
			} else {
				widthInput.disabled = false;
				widthInput.style.opacity = '1';
			}
			// Removed for simplicity: resize control changes are not Undo steps.
			// pushResizeState();
		});

		heightAuto.addEventListener('change', function () {
			if (this.checked) {
				heightInput.disabled = true;
				heightInput.style.opacity = '0.5';
				widthAuto.checked = false;
				widthInput.disabled = false;
				widthInput.style.opacity = '1';
				// Calculate height based on width
				const newHeight = Math.max(1, Math.round(widthInput.value / aspectRatio));
				heightInput.value = newHeight;
			} else {
				heightInput.disabled = false;
				heightInput.style.opacity = '1';
			}
			// Removed for simplicity: resize control changes are not Undo steps.
			// pushResizeState();
		});

		// Input change handlers for auto calculation
		widthInput.addEventListener('input', function () {
			if (heightAuto.checked) {
				const newHeight = Math.max(1, Math.round(this.value / aspectRatio));
				heightInput.value = newHeight;
			}
			// Removed for simplicity: resize control changes are not Undo steps.
			// pushResizeState();
		});

		heightInput.addEventListener('input', function () {
			if (widthAuto.checked) {
				const newWidth = Math.max(1, Math.round(this.value * aspectRatio));
				widthInput.value = newWidth;
			}
			// Removed for simplicity: resize control changes are not Undo steps.
			// pushResizeState();
		});

		// Apply resize
		applyBtn.addEventListener('click', async function () {
			const newWidth = parseInt(widthInput.value);
			const newHeight = parseInt(heightInput.value);

			if (newWidth > 0 && newHeight > 0) {
				saveCurrentResizePrefs();
				applyResize(newWidth, newHeight);
			}
			removeResizeOverlay();
			showHistoryControls();
		});

		// Cancel resize
		cancelBtn.addEventListener('click', function () {
			removeResizeOverlay();
			showHistoryControls();
		});

		// ESC key to cancel
		const handleKeydown = function (e) {
			if (e.key === 'Escape') {
				removeResizeOverlay();
				showHistoryControls();
				document.removeEventListener('keydown', handleKeydown);
			}
		};
		document.addEventListener('keydown', handleKeydown);

		const activeInput = widthAuto.checked ? heightInput : widthInput;
		activeInput.focus();
		activeInput.select();
	}

	function removeResizeOverlay() {
		const overlay = document.getElementById('resize-overlay');
		if (overlay) {
			overlay.remove();
		}
		resizeMode = false;
		setActiveToolHistoryAdapter(null);
	}

	function exitResizeMode() {
		if (!resizeMode) return; // Already exited

		resizeMode = false;
		removeResizeOverlay();

		showHistoryControls();
	}

	function colorToAlpha() {
		colorToAlphaMode = true;
		hideHistoryControls();
		createColorToAlphaOverlay();
	}

	function createColorToAlphaOverlay() {
		// Load preferences
		const prefs = loadToolPreference('colorToAlpha', {
			targetColor: '#ffffff',
			tolerance: 10,
			mode: 'color-to-alpha',
			replacementColor: '#000000'
		});

		// Helper function to save current preferences
		const saveCurrentPrefs = () => {
			const mode = colorToAlphaOverlay.querySelector('input[name="alpha-mode"]:checked').value;
			const tolerance = colorToAlphaOverlay.querySelector('#tolerance-slider').value;
			const targetColor = colorToAlphaOverlay.querySelector('#target-color').value;
			const replacementColor = colorToAlphaOverlay.querySelector('#replacement-color').value;

			saveToolPreference('colorToAlpha', {
				targetColor: targetColor,
				tolerance: parseInt(tolerance),
				mode: mode,
				replacementColor: replacementColor
			});
		};

		const colorToAlphaOverlay = document.createElement('div');
		colorToAlphaOverlay.id = 'color-to-alpha-overlay';

		colorToAlphaOverlay.innerHTML = `
            <h3>Color &amp; Background</h3>

            <label>Tolerance:</label>
            <input type="range" id="tolerance-slider" min="0" max="100" value="${prefs.tolerance}">
            <span id="tolerance-display">${prefs.tolerance}%</span>

            <label>Target Color:</label>
            <div class="color-picker-group">
                <input type="color" id="target-color" value="${prefs.targetColor}">
				<button id="color-dropper-btn">
					<svg class="editor-icon" viewBox="0 0 24 24" aria-hidden="true">
						<path d="M14 5L19 10M16.5 2.5L21.5 7.5L10.5 18.5H5.5V13.5L16.5 2.5ZM5.5 18.5L3 21" />
					</svg>
				</button>
            </div>

            <div class="mode-group">
                <div class="mode-options">
                    <div>
                        <input type="radio" id="color-to-alpha-mode" name="alpha-mode" value="color-to-alpha" ${prefs.mode === 'color-to-alpha' ? 'checked' : ''}>
                        <label for="color-to-alpha-mode">Make Transparent</label>
                    </div>
                    <div>
                        <input type="radio" id="replace-color-mode" name="alpha-mode" value="replace-color" ${prefs.mode === 'replace-color' ? 'checked' : ''}>
                        <label for="replace-color-mode">Replace with Color</label>
                        <input type="color" id="replacement-color" aria-label="Replacement Color" value="${prefs.replacementColor}">
                    </div>
                </div>
                <div class="mode-buttons">
                    <button id="color-to-alpha-apply">Apply</button>
                    <button id="color-to-alpha-cancel">Cancel</button>
                </div>
            </div>
        `;

		imagePlaceholder.style.position = 'relative';
		imagePlaceholder.appendChild(colorToAlphaOverlay);

		// Get elements
		const targetColorInput = colorToAlphaOverlay.querySelector('#target-color');
		const colorDropperBtn = colorToAlphaOverlay.querySelector('#color-dropper-btn');
		const toleranceSlider = colorToAlphaOverlay.querySelector('#tolerance-slider');
		const toleranceDisplay = colorToAlphaOverlay.querySelector('#tolerance-display');
		const colorToAlphaModeRadio = colorToAlphaOverlay.querySelector('#color-to-alpha-mode');
		const replaceColorModeRadio = colorToAlphaOverlay.querySelector('#replace-color-mode');
		const replacementColorInput = colorToAlphaOverlay.querySelector('#replacement-color');
		const applyBtn = colorToAlphaOverlay.querySelector('#color-to-alpha-apply');
		const cancelBtn = colorToAlphaOverlay.querySelector('#color-to-alpha-cancel');
		let suppressColorAlphaHistory = false;
		let colorAlphaHistory = [];
		let colorAlphaHistoryIndex = -1;

		const captureColorAlphaState = () => ({
			targetColor: targetColorInput.value,
			tolerance: toleranceSlider.value,
			mode: replaceColorModeRadio.checked ? 'replace-color' : 'color-to-alpha',
			replacementColor: replacementColorInput.value
		});

		const applyColorAlphaState = (state) => {
			suppressColorAlphaHistory = true;
			targetColorInput.value = state.targetColor;
			toleranceSlider.value = state.tolerance;
			toleranceDisplay.textContent = `${state.tolerance}%`;
			replacementColorInput.value = state.replacementColor;

			if (state.mode === 'replace-color') {
				replaceColorModeRadio.checked = true;
				colorToAlphaModeRadio.checked = false;
			} else {
				colorToAlphaModeRadio.checked = true;
				replaceColorModeRadio.checked = false;
			}
			suppressColorAlphaHistory = false;
		};

		const pushColorAlphaState = () => {
			if (suppressColorAlphaHistory) return;
			const state = captureColorAlphaState();
			const prev = colorAlphaHistory[colorAlphaHistoryIndex];
			const same =
				prev &&
				prev.targetColor === state.targetColor &&
				prev.tolerance === state.tolerance &&
				prev.mode === state.mode &&
				prev.replacementColor === state.replacementColor;
			if (same) return;

			colorAlphaHistory = colorAlphaHistory.slice(0, colorAlphaHistoryIndex + 1);
			colorAlphaHistory.push(state);
			colorAlphaHistoryIndex = colorAlphaHistory.length - 1;
			updateHistoryButtons();
		};

		colorAlphaHistory = [captureColorAlphaState()];
		colorAlphaHistoryIndex = 0;
		setActiveToolHistoryAdapter({
			canUndo: () => colorAlphaHistoryIndex > 0,
			canRedo: () => colorAlphaHistoryIndex < colorAlphaHistory.length - 1,
			undo: () => {
				if (colorAlphaHistoryIndex > 0) {
					colorAlphaHistoryIndex--;
					applyColorAlphaState(colorAlphaHistory[colorAlphaHistoryIndex]);
				}
				updateHistoryButtons();
			},
			redo: () => {
				if (colorAlphaHistoryIndex < colorAlphaHistory.length - 1) {
					colorAlphaHistoryIndex++;
					applyColorAlphaState(colorAlphaHistory[colorAlphaHistoryIndex]);
				}
				updateHistoryButtons();
			}
		});

		// Color dropper functionality
		let isColorDropperActive = false;

		colorDropperBtn.addEventListener('click', function () {
			isColorDropperActive = !isColorDropperActive;
			if (isColorDropperActive) {
				imageCanvas.classList.add('color-picker-active');
				colorDropperBtn.style.background = '#007bff';
				colorDropperBtn.style.color = 'white';

				// Prevent zoom activation
				preventZoomActivation = true;
			} else {
				imageCanvas.classList.remove('color-picker-active');
				colorDropperBtn.style.background = '';
				colorDropperBtn.style.color = '';

				// Re-enable zoom after a delay
				setTimeout(() => {
					preventZoomActivation = false;
				}, 300);
			}
		});

		// Canvas click handler for color picking
		const handleCanvasClick = function (e) {
			if (isColorDropperActive) {
				e.stopPropagation();
				e.preventDefault();

				const rect = imageCanvas.getBoundingClientRect();
				const scaleX = imageCanvas.width / rect.width;
				const scaleY = imageCanvas.height / rect.height;

				const x = Math.floor((e.clientX - rect.left) * scaleX);
				const y = Math.floor((e.clientY - rect.top) * scaleY);

				// Get pixel color
				const imageData = ctx.getImageData(x, y, 1, 1);
				const data = imageData.data;
				const r = data[0];
				const g = data[1];
				const b = data[2];

				// Convert to hex
				const hex = '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
				targetColorInput.value = hex;

				// Save preference
				saveCurrentPrefs();
				// Removed for simplicity: color-tool settings are not Undo steps.
				// pushColorAlphaState();

				// Deactivate dropper
				isColorDropperActive = false;
				imageCanvas.classList.remove('color-picker-active');
				colorDropperBtn.style.background = '';
				colorDropperBtn.style.color = '';

				// Re-enable zoom after a delay
				setTimeout(() => {
					preventZoomActivation = false;
				}, 300);
			}
		};

		imageCanvas.addEventListener('click', handleCanvasClick);

		// Tolerance slider handler
		toleranceSlider.addEventListener('input', function () {
			toleranceDisplay.textContent = this.value + '%';
			saveCurrentPrefs();
			// Removed for simplicity: color-tool settings are not Undo steps.
			// pushColorAlphaState();
		});

		// Target color change handler
		targetColorInput.addEventListener('input', function () {
			saveCurrentPrefs();
			// Removed for simplicity: color-tool settings are not Undo steps.
			// pushColorAlphaState();
		});

		// Replacement color change handler
		replacementColorInput.addEventListener('input', function () {
			saveCurrentPrefs();
			// Removed for simplicity: color-tool settings are not Undo steps.
			// pushColorAlphaState();
		});

		// Mode change handlers
		colorToAlphaModeRadio.addEventListener('change', function () {
			if (this.checked) {
				saveCurrentPrefs();
				// Removed for simplicity: color-tool settings are not Undo steps.
				// pushColorAlphaState();
			}
		});

		replaceColorModeRadio.addEventListener('change', function () {
			if (this.checked) {
				saveCurrentPrefs();
				// Removed for simplicity: color-tool settings are not Undo steps.
				// pushColorAlphaState();
			}
		});

		// Apply color to alpha
		applyBtn.addEventListener('click', async function () {
			const targetColor = targetColorInput.value;
			const tolerance = parseInt(toleranceSlider.value);
			const isReplaceMode = replaceColorModeRadio.checked;
			const replacementColor = isReplaceMode ? replacementColorInput.value : null;

			imageCanvas.removeEventListener('click', handleCanvasClick);
			applyColorToAlpha(targetColor, tolerance, replacementColor);
			exitColorToAlphaMode();
		});

		// Cancel
		cancelBtn.addEventListener('click', function () {
			imageCanvas.removeEventListener('click', handleCanvasClick);
			imageCanvas.classList.remove('color-picker-active');
			exitColorToAlphaMode();

			// Re-enable zoom
			preventZoomActivation = false;
		});

		// ESC key to cancel
		const handleKeydown = function (e) {
			if (e.key === 'Escape') {
				if (isColorDropperActive) {
					isColorDropperActive = false;
					imageCanvas.classList.remove('color-picker-active');
					colorDropperBtn.style.background = '';
					colorDropperBtn.style.color = '';

					// Re-enable zoom
					setTimeout(() => {
						preventZoomActivation = false;
					}, 300);
				} else {
					imageCanvas.removeEventListener('click', handleCanvasClick);
					imageCanvas.classList.remove('color-picker-active');
					exitColorToAlphaMode();
					document.removeEventListener('keydown', handleKeydown);

					// Re-enable zoom
					preventZoomActivation = false;
				}
			}
		};
		document.addEventListener('keydown', handleKeydown);

		// Focus on color input
		targetColorInput.focus();
	}

	function removeColorToAlphaOverlay() {
		const overlay = document.getElementById('color-to-alpha-overlay');
		if (overlay) {
			overlay.remove();
		}
		colorToAlphaMode = false;
		setActiveToolHistoryAdapter(null);
	}

	function exitColorToAlphaMode() {
		if (!colorToAlphaMode) return; // Already exited

		colorToAlphaMode = false;
		removeColorToAlphaOverlay();

		showHistoryControls();
	}

	function hexToRgb(hex) {
		const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
		return result ? {
			r: parseInt(result[1], 16),
			g: parseInt(result[2], 16),
			b: parseInt(result[3], 16)
		} : null;
	}

	function colorDistance(color1, color2) {
		const rDiff = color1.r - color2.r;
		const gDiff = color1.g - color2.g;
		const bDiff = color1.b - color2.b;
		return Math.sqrt(rDiff * rDiff + gDiff * gDiff + bDiff * bDiff);
	}

	function applyColorToAlpha(targetColorHex, tolerance, replacementColorHex = null) {
		const targetColor = hexToRgb(targetColorHex);
		if (!targetColor) {
			console.error('[Canvas] Invalid target color');
			return;
		}

		// Parse replacement color if provided
		let replacementColor = null;
		if (replacementColorHex) {
			replacementColor = hexToRgb(replacementColorHex);
			if (!replacementColor) {
				console.error('[Canvas] Invalid replacement color');
				return;
			}
		}

		// Get image data
		const imageData = ctx.getImageData(0, 0, imageCanvas.width, imageCanvas.height);
		const data = imageData.data;

		// Calculate tolerance threshold (0-441.67 is the max distance in RGB space)
		const maxDistance = Math.sqrt(255 * 255 * 3); // ~441.67
		const toleranceThreshold = (tolerance / 100) * maxDistance;

		let pixelsChanged = 0;

		// Process each pixel
		for (let i = 0; i < data.length; i += 4) {
			const pixelColor = {
				r: data[i],
				g: data[i + 1],
				b: data[i + 2]
			};

			// Check if pixel matches target color within tolerance
			const distance = colorDistance(pixelColor, targetColor);
			const shouldModify = distance <= toleranceThreshold;

			if (shouldModify) {
				if (replacementColor) {
					// Replace with new color
					data[i] = replacementColor.r;
					data[i + 1] = replacementColor.g;
					data[i + 2] = replacementColor.b;
					// Keep original alpha
				} else {
					// Make transparent
					data[i + 3] = 0; // Set alpha to 0 (transparent)
				}
				pixelsChanged++;
			}
		}

		// Apply the modified image data back to canvas
		ctx.putImageData(imageData, 0, 0);

		// Save to history
		saveToHistory();

		// Save to localStorage
		if (currentImage && window.saveStateToStorage) {
			window.saveStateToStorage();
		}

		const mode = replacementColor ? 'color replacement' : 'make transparent';
	}

	// Brush Tool Functions
		function enableBrushMode(sessionState = null) {
			if (!currentImage) return;
			brushMode = true;
			hideHistoryControls();
			createBrushOverlay(sessionState);
		}

		function createBrushOverlay(sessionState = null) {
			// Load preferences
			const prefs = sessionState?.prefs || loadToolPreference('brush', {
				brushSize: 0.5,
				brushColor: '#ff0000'
			});

			// Save initial canvas state before any brush strokes
			const initialCanvasState = sessionState?.initialCanvasData || imageCanvas.toDataURL();

			// Create brush stroke history for internal undo/redo
			let brushStrokeHistory = cloneDataUrlHistory(sessionState?.strokeHistory, initialCanvasState);
			let brushStrokeIndex = Math.max(
				0,
				Math.min(
					typeof sessionState?.strokeIndex === 'number' ? sessionState.strokeIndex : brushStrokeHistory.length - 1,
					Math.max(0, brushStrokeHistory.length - 1)
				)
			);

		// Helper function to save current preferences
		const saveCurrentPrefs = () => {
			saveToolPreference('brush', {
				brushSize: brushSizePercent,
				brushColor: brushColor
			});
		};

		brushOverlay = document.createElement('div');
		brushOverlay.id = 'brush-overlay';
		brushOverlay.innerHTML = `
			<h3>Brush Tool</h3>

			<label>Brush Size:</label>
			<input type="range" id="brush-size-slider" min="0.5" max="10" step="0.5" value="${prefs.brushSize}">
			<span id="brush-size-display">${prefs.brushSize}%</span>

			<label>Brush Color:</label>
			<div class="color-picker-group">
				<input type="color" id="brush-color" value="${prefs.brushColor}">
				<button id="brush-color-dropper-btn">
					<svg class="editor-icon" viewBox="0 0 24 24" aria-hidden="true">
						<path d="M14 5L19 10M16.5 2.5L21.5 7.5L10.5 18.5H5.5V13.5L16.5 2.5ZM5.5 18.5L3 21" />
					</svg>
				</button>
			</div>

			<div class="brush-buttons">
				<button id="brush-done">Done</button>
				<button id="brush-cancel">Cancel</button>
			</div>
		`;

		imagePlaceholder.appendChild(brushOverlay);

		// Get elements
		const brushSizeSlider = brushOverlay.querySelector('#brush-size-slider');
		const brushSizeDisplay = brushOverlay.querySelector('#brush-size-display');
		const brushColorInput = brushOverlay.querySelector('#brush-color');
		const brushColorDropperBtn = brushOverlay.querySelector('#brush-color-dropper-btn');
		const doneBtn = brushOverlay.querySelector('#brush-done');
		const cancelBtn = brushOverlay.querySelector('#brush-cancel');

		let brushSizePercent = parseFloat(brushSizeSlider.value);
		let brushColor = brushColorInput.value;

		// Color dropper functionality
		let isBrushColorDropperActive = false;

		brushColorDropperBtn.addEventListener('click', function () {
			isBrushColorDropperActive = !isBrushColorDropperActive;
			if (isBrushColorDropperActive) {
				imageCanvas.classList.add('color-picker-active');
				imageCanvas.classList.remove('brush-active');
				imageCanvas.style.cursor = 'crosshair';
				brushColorDropperBtn.style.background = '#007bff';
				brushColorDropperBtn.style.color = 'white';
			} else {
				imageCanvas.classList.remove('color-picker-active');
				imageCanvas.classList.add('brush-active');
				imageCanvas.style.cursor = 'crosshair';
				brushColorDropperBtn.style.background = '';
				brushColorDropperBtn.style.color = '';
			}
		});

		// Calculate actual brush size in pixels based on percentage of image diagonal
		const calculateBrushSize = () => {
			const diagonal = Math.sqrt(imageCanvas.width * imageCanvas.width + imageCanvas.height * imageCanvas.height);
			return (diagonal * brushSizePercent) / 100;
		};

		// Update brush size display
		brushSizeSlider.addEventListener('input', function () {
			brushSizePercent = parseFloat(this.value);
			brushSizeDisplay.textContent = brushSizePercent + '%';
			saveCurrentPrefs();
		});

		// Update brush color
		brushColorInput.addEventListener('input', function () {
			brushColor = this.value;
			saveCurrentPrefs();
		});

		// Prevent zoom activation and set canvas cursor
		preventZoomActivation = true;
		imageCanvas.style.cursor = 'crosshair';
		imageCanvas.classList.add('brush-active');

		// Function to save current brush state to stroke history
			const saveBrushStroke = () => {
				// Remove any redo states after current index
				brushStrokeHistory = brushStrokeHistory.slice(0, brushStrokeIndex + 1);

			// Add current state
			brushStrokeHistory.push(imageCanvas.toDataURL());
			brushStrokeIndex++;

			// Limit history size
				if (brushStrokeHistory.length > 50) {
					brushStrokeHistory.shift();
					brushStrokeIndex--;
				}

				updateHistoryButtons();
			};

		// Function to undo brush stroke
			const undoBrushStroke = () => {
				if (brushStrokeIndex > 0) {
				brushStrokeIndex--;
				const previousState = brushStrokeHistory[brushStrokeIndex];
				const img = new Image();
				img.onload = function () {
					imageCanvas.width = img.width;
					imageCanvas.height = img.height;
					ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
					ctx.drawImage(img, 0, 0);
					};
					img.src = previousState;
				}

				updateHistoryButtons();
			};

			// Function to redo brush stroke
			const redoBrushStroke = () => {
				if (brushStrokeIndex < brushStrokeHistory.length - 1) {
				brushStrokeIndex++;
				const nextState = brushStrokeHistory[brushStrokeIndex];
				const img = new Image();
				img.onload = function () {
					imageCanvas.width = img.width;
					imageCanvas.height = img.height;
					ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
					ctx.drawImage(img, 0, 0);
					};
					img.src = nextState;
				}

				updateHistoryButtons();
			};

			setActiveToolHistoryAdapter({
				canUndo: () => brushStrokeIndex > 0,
				canRedo: () => brushStrokeIndex < brushStrokeHistory.length - 1,
				undo: undoBrushStroke,
				redo: redoBrushStroke
			});

		// Mouse event handlers for drawing
		const handleMouseDown = function (e) {
			if (!brushMode) return;

			e.stopPropagation();
			e.preventDefault();

			// Handle color picking if dropper is active
			if (isBrushColorDropperActive) {
				const rect = imageCanvas.getBoundingClientRect();
				const scaleX = imageCanvas.width / rect.width;
				const scaleY = imageCanvas.height / rect.height;

				const x = Math.floor((e.clientX - rect.left) * scaleX);
				const y = Math.floor((e.clientY - rect.top) * scaleY);

				// Get pixel color
				const imageData = ctx.getImageData(x, y, 1, 1);
				const data = imageData.data;
				const r = data[0];
				const g = data[1];
				const b = data[2];

				// Convert to hex
				const hex = '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
				brushColorInput.value = hex;
				brushColor = hex;

				// Save preference
				saveCurrentPrefs();

				// Deactivate dropper
				isBrushColorDropperActive = false;
				imageCanvas.classList.remove('color-picker-active');
				imageCanvas.classList.add('brush-active');
				brushColorDropperBtn.style.background = '';
				brushColorDropperBtn.style.color = '';

				return;
			}

			isDrawing = true;
			const rect = imageCanvas.getBoundingClientRect();
			const scaleX = imageCanvas.width / rect.width;
			const scaleY = imageCanvas.height / rect.height;

			lastX = (e.clientX - rect.left) * scaleX;
			lastY = (e.clientY - rect.top) * scaleY;

			// Calculate actual brush size based on percentage
			const actualBrushSize = calculateBrushSize();

			// Draw a dot for single click
			ctx.beginPath();
			ctx.arc(lastX, lastY, actualBrushSize / 2, 0, Math.PI * 2);
			ctx.fillStyle = brushColor;
			ctx.fill();
		};

		const handleMouseMove = function (e) {
			if (!brushMode || !isDrawing) return;

			e.stopPropagation();
			e.preventDefault();

			const rect = imageCanvas.getBoundingClientRect();
			const scaleX = imageCanvas.width / rect.width;
			const scaleY = imageCanvas.height / rect.height;

			const currentX = (e.clientX - rect.left) * scaleX;
			const currentY = (e.clientY - rect.top) * scaleY;

			// Calculate actual brush size based on percentage
			const actualBrushSize = calculateBrushSize();

			// Draw line from last position to current position
			ctx.beginPath();
			ctx.moveTo(lastX, lastY);
			ctx.lineTo(currentX, currentY);
			ctx.strokeStyle = brushColor;
			ctx.lineWidth = actualBrushSize;
			ctx.lineCap = 'round';
			ctx.lineJoin = 'round';
			ctx.stroke();

			lastX = currentX;
			lastY = currentY;
		};

		const handleMouseUp = function () {
			if (isDrawing) {
				isDrawing = false;
				// Save the stroke to brush history
				// Removed for simplicity: individual brush strokes are not intermediate Undo steps.
				// saveBrushStroke();
			}
		};

		// Attach event listeners
		imageCanvas.addEventListener('mousedown', handleMouseDown);
		imageCanvas.addEventListener('mousemove', handleMouseMove);
		imageCanvas.addEventListener('mouseup', handleMouseUp);
		imageCanvas.addEventListener('mouseleave', handleMouseUp);

			// Store event handlers for cleanup
			brushOverlay.handleMouseDown = handleMouseDown;
			brushOverlay.handleMouseMove = handleMouseMove;
			brushOverlay.handleMouseUp = handleMouseUp;

			const cancelBrushSession = () => {
				lastOperation = null;
				const restorePromise = initialCanvasState
					? restoreCanvasFromDataUrl(initialCanvasState)
					: Promise.resolve();

				restorePromise
					.then(() => {
						if (currentImage && window.saveStateToStorage) {
							window.saveStateToStorage();
						}
					})
					.catch((error) => {
						console.error('Failed to restore canceled brush session', error);
					});

				exitBrushMode();
				showHistoryControls();
				};
				brushOverlay.cancelSession = cancelBrushSession;
				brushOverlay.getSessionState = () => ({
					initialCanvasData: initialCanvasState,
					strokeHistory: cloneDataUrlHistory(brushStrokeHistory, initialCanvasState),
					strokeIndex: brushStrokeIndex,
					prefs: {
						brushSize: brushSizePercent,
						brushColor: brushColor
					}
				});

				// Done button - save to main history
				doneBtn.addEventListener('click', async function () {
					// Removed for simplicity: do not save the editable brush session in Undo history.
					// commitHistoryState(
					// 	createBrushSessionHistoryState(brushOverlay.getSessionState()),
					// 	{
					// 		overwrite: shouldOverwriteCurrentHistoryState('brush-session'),
					// 		persist: false
					// 	}
					// );
					saveToHistory();

				if (currentImage && window.saveStateToStorage) {
				window.saveStateToStorage();
			}

			exitBrushMode();
			showHistoryControls();
		});

			// Cancel button - restore to initial state (before brush tool was opened)
			cancelBtn.addEventListener('click', function () {
				cancelBrushSession();
			});

			// Keyboard handler for brush ESC
			const handleKeydown = function (e) {
			// ESC key to cancel
			if (e.key === 'Escape') {
				// If dropper is active, just deactivate it
				if (isBrushColorDropperActive) {
					isBrushColorDropperActive = false;
					imageCanvas.classList.remove('color-picker-active');
					imageCanvas.classList.add('brush-active');
					brushColorDropperBtn.style.background = '';
					brushColorDropperBtn.style.color = '';
					return;
					}

					// Otherwise, restore to initial state and exit brush mode
					cancelBrushSession();
				}
			};

		document.addEventListener('keydown', handleKeydown, true); // Use capture phase
		brushOverlay.handleKeydown = handleKeydown;
	}

		function exitBrushMode() {
			brushMode = false;
			isDrawing = false;
			setActiveToolHistoryAdapter(null);

			if (brushOverlay) {
			// Remove event listeners
			if (brushOverlay.handleMouseDown) {
				imageCanvas.removeEventListener('mousedown', brushOverlay.handleMouseDown);
			}
			if (brushOverlay.handleMouseMove) {
				imageCanvas.removeEventListener('mousemove', brushOverlay.handleMouseMove);
			}
			if (brushOverlay.handleMouseUp) {
				imageCanvas.removeEventListener('mouseup', brushOverlay.handleMouseUp);
				imageCanvas.removeEventListener('mouseleave', brushOverlay.handleMouseUp);
			}
			if (brushOverlay.handleKeydown) {
				document.removeEventListener('keydown', brushOverlay.handleKeydown, true); // Remove with capture phase
			}

			brushOverlay.remove();
			brushOverlay = null;
		}

		imageCanvas.style.cursor = 'default';
		imageCanvas.classList.remove('brush-active');

		// Re-enable zoom after a delay
		setTimeout(() => {
			preventZoomActivation = false;
		}, 300);
	}

	// Arrow Tool Functions
		function enableArrowMode(sessionState = null) {
			arrowMode = true;
			hideHistoryControls();
			createArrowOverlay(sessionState);
		}

		function createArrowOverlay(sessionState = null) {
			// Load preferences
			const prefs = sessionState?.prefs || loadToolPreference('arrow', {
				arrowType: 'simple',
				arrowWidth: 0.5,
				arrowColor: '#ff0000'
			});

			// Save initial canvas state before any arrows
			const initialCanvasState = sessionState?.initialCanvasData || imageCanvas.toDataURL();

			// Create arrow stroke history for internal undo/redo
			let arrowStrokeHistory = cloneDataUrlHistory(sessionState?.strokeHistory, initialCanvasState);
			let arrowStrokeIndex = Math.max(
				0,
				Math.min(
					typeof sessionState?.strokeIndex === 'number' ? sessionState.strokeIndex : arrowStrokeHistory.length - 1,
					Math.max(0, arrowStrokeHistory.length - 1)
				)
			);

		// Helper function to save current preferences
		const saveCurrentPrefs = () => {
			saveToolPreference('arrow', {
				arrowType: arrowType,
				arrowWidth: arrowWidthPercent,
				arrowColor: arrowColor
			});
		};

		arrowOverlay = document.createElement('div');
		arrowOverlay.id = 'arrow-overlay';
		arrowOverlay.innerHTML = `
			<h3>Draw Arrow</h3>

			<label>Arrow Type:</label>
			<div class="arrow-type-buttons">
				<button class="arrow-type-btn ${prefs.arrowType === 'simple' ? 'active' : ''}" data-type="simple">
					<svg class="editor-icon" viewBox="0 0 24 24" aria-hidden="true">
						<path d="M4 12H20M14 6L20 12L14 18" />
					</svg>
				</button>
				<button class="arrow-type-btn ${prefs.arrowType === 'both' ? 'active' : ''}" data-type="both">
					<svg class="editor-icon" viewBox="0 0 24 24" aria-hidden="true">
						<path d="M4 12H20M10 6L4 12L10 18M14 6L20 12L14 18" />
					</svg>
				</button>
			</div>

			<label>Line Width:</label>
			<input type="range" id="arrow-width-slider" min="0.5" max="10" step="0.5" value="${prefs.arrowWidth}">
			<span id="arrow-width-display">${prefs.arrowWidth}%</span>

			<label>Arrow Color:</label>
			<div class="color-picker-group">
				<input type="color" id="arrow-color" value="${prefs.arrowColor}">
				<button id="arrow-color-dropper-btn">
					<svg class="editor-icon" viewBox="0 0 24 24" aria-hidden="true">
						<path d="M14 5L19 10M16.5 2.5L21.5 7.5L10.5 18.5H5.5V13.5L16.5 2.5ZM5.5 18.5L3 21" />
					</svg>
				</button>
			</div>

			<div class="arrow-buttons">
				<button id="arrow-done">Done</button>
				<button id="arrow-cancel">Cancel</button>
			</div>
		`;

		imagePlaceholder.appendChild(arrowOverlay);

		// Get elements
		const arrowTypeButtons = arrowOverlay.querySelectorAll('.arrow-type-btn');
		const arrowWidthSlider = arrowOverlay.querySelector('#arrow-width-slider');
		const arrowWidthDisplay = arrowOverlay.querySelector('#arrow-width-display');
		const arrowColorInput = arrowOverlay.querySelector('#arrow-color');
		const arrowColorDropperBtn = arrowOverlay.querySelector('#arrow-color-dropper-btn');
		const doneBtn = arrowOverlay.querySelector('#arrow-done');
		const cancelBtn = arrowOverlay.querySelector('#arrow-cancel');

		let arrowType = prefs.arrowType; // 'simple' or 'both'
		let arrowWidthPercent = parseFloat(arrowWidthSlider.value);
		let arrowColor = arrowColorInput.value;

		// Color dropper functionality
		let isArrowColorDropperActive = false;

		arrowColorDropperBtn.addEventListener('click', function () {
			isArrowColorDropperActive = !isArrowColorDropperActive;
			if (isArrowColorDropperActive) {
				imageCanvas.classList.add('color-picker-active');
				imageCanvas.classList.remove('arrow-active');
				imageCanvas.style.cursor = 'crosshair';
				arrowColorDropperBtn.style.background = '#007bff';
				arrowColorDropperBtn.style.color = 'white';
			} else {
				imageCanvas.classList.remove('color-picker-active');
				imageCanvas.classList.add('arrow-active');
				imageCanvas.style.cursor = 'crosshair';
				arrowColorDropperBtn.style.background = '';
				arrowColorDropperBtn.style.color = '';
			}
		});

		// Calculate actual arrow width in pixels based on percentage of image diagonal
		const calculateArrowWidth = () => {
			const diagonal = Math.sqrt(imageCanvas.width * imageCanvas.width + imageCanvas.height * imageCanvas.height);
			return (diagonal * arrowWidthPercent) / 100;
		};

		// Arrow type selection
		arrowTypeButtons.forEach(btn => {
			btn.addEventListener('click', function () {
				arrowTypeButtons.forEach(b => b.classList.remove('active'));
				this.classList.add('active');
				arrowType = this.getAttribute('data-type');
				saveCurrentPrefs();
			});
		});

		// Update arrow width display
		arrowWidthSlider.addEventListener('input', function () {
			arrowWidthPercent = parseFloat(this.value);
			arrowWidthDisplay.textContent = arrowWidthPercent + '%';
			saveCurrentPrefs();
		});

		// Update arrow color
		arrowColorInput.addEventListener('input', function () {
			arrowColor = this.value;
			saveCurrentPrefs();
		});

		// Function to save current arrow state to stroke history
			const saveArrowStroke = () => {
				// Remove any redo states after current index
				arrowStrokeHistory = arrowStrokeHistory.slice(0, arrowStrokeIndex + 1);

			// Add current state
			arrowStrokeHistory.push(imageCanvas.toDataURL());
			arrowStrokeIndex++;

			// Limit history size
				if (arrowStrokeHistory.length > 50) {
					arrowStrokeHistory.shift();
					arrowStrokeIndex--;
				}

				updateHistoryButtons();
			};

		// Function to undo arrow stroke
			const undoArrowStroke = () => {
				if (arrowStrokeIndex > 0) {
				arrowStrokeIndex--;
				const previousState = arrowStrokeHistory[arrowStrokeIndex];
				const img = new Image();
				img.onload = function () {
					imageCanvas.width = img.width;
					imageCanvas.height = img.height;
					ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
					ctx.drawImage(img, 0, 0);
					};
					img.src = previousState;
				}

				updateHistoryButtons();
			};

			// Function to redo arrow stroke
			const redoArrowStroke = () => {
				if (arrowStrokeIndex < arrowStrokeHistory.length - 1) {
				arrowStrokeIndex++;
				const nextState = arrowStrokeHistory[arrowStrokeIndex];
				const img = new Image();
				img.onload = function () {
					imageCanvas.width = img.width;
					imageCanvas.height = img.height;
					ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
					ctx.drawImage(img, 0, 0);
					};
					img.src = nextState;
				}

				updateHistoryButtons();
			};

			setActiveToolHistoryAdapter({
				canUndo: () => arrowStrokeIndex > 0,
				canRedo: () => arrowStrokeIndex < arrowStrokeHistory.length - 1,
				undo: undoArrowStroke,
				redo: redoArrowStroke
			});

		// Create preview canvas overlay
		const canvasRect = imageCanvas.getBoundingClientRect();
		const containerRect = imageCanvas.parentElement.getBoundingClientRect();

		arrowPreviewCanvas = document.createElement('canvas');
		arrowPreviewCanvas.id = 'arrow-preview-canvas';
		arrowPreviewCanvas.width = imageCanvas.width;
		arrowPreviewCanvas.height = imageCanvas.height;
		arrowPreviewCanvas.style.position = 'absolute';
		arrowPreviewCanvas.style.top = ((canvasRect.top - containerRect.top) / uiZoomFactor) + 'px';
		arrowPreviewCanvas.style.left = ((canvasRect.left - containerRect.left) / uiZoomFactor) + 'px';
		arrowPreviewCanvas.style.width = (canvasRect.width / uiZoomFactor) + 'px';
		arrowPreviewCanvas.style.height = (canvasRect.height / uiZoomFactor) + 'px';
		arrowPreviewCanvas.style.pointerEvents = 'none';
		arrowPreviewCanvas.style.zIndex = '1000';
		imageCanvas.parentElement.appendChild(arrowPreviewCanvas);

		const previewCtx = arrowPreviewCanvas.getContext('2d');

		// Prevent zoom activation and set canvas cursor
		preventZoomActivation = true;
		imageCanvas.style.cursor = 'crosshair';
		imageCanvas.classList.add('arrow-active');

		// Function to draw arrow
		function drawArrow(ctx, fromX, fromY, toX, toY, type, width, color) {
			const headLength = width * 4; // Arrow head length
			const angle = Math.atan2(toY - fromY, toX - fromX);

			ctx.strokeStyle = color;
			ctx.fillStyle = color;
			ctx.lineWidth = width;
			ctx.lineCap = 'round';
			ctx.lineJoin = 'round';

			// Draw main line
			ctx.beginPath();
			ctx.moveTo(fromX, fromY);
			ctx.lineTo(toX, toY);
			ctx.stroke();

			// Draw arrow head at cursor position (end point)
			ctx.beginPath();
			ctx.moveTo(toX, toY);
			ctx.lineTo(
				toX - headLength * Math.cos(angle - Math.PI / 6),
				toY - headLength * Math.sin(angle - Math.PI / 6)
			);
			ctx.lineTo(
				toX - headLength * Math.cos(angle + Math.PI / 6),
				toY - headLength * Math.sin(angle + Math.PI / 6)
			);
			ctx.closePath();
			ctx.fill();

			// Draw arrow head at start point if 'both' type
			if (type === 'both') {
				ctx.beginPath();
				ctx.moveTo(fromX, fromY);
				ctx.lineTo(
					fromX + headLength * Math.cos(angle - Math.PI / 6),
					fromY + headLength * Math.sin(angle - Math.PI / 6)
				);
				ctx.lineTo(
					fromX + headLength * Math.cos(angle + Math.PI / 6),
					fromY + headLength * Math.sin(angle + Math.PI / 6)
				);
				ctx.closePath();
				ctx.fill();
			}
		}

		// Mouse event handlers for drawing arrows
		const handleMouseDown = function (e) {
			if (!arrowMode) return;

			e.stopPropagation();
			e.preventDefault();

			// Handle color picking if dropper is active
			if (isArrowColorDropperActive) {
				const rect = imageCanvas.getBoundingClientRect();
				const scaleX = imageCanvas.width / rect.width;
				const scaleY = imageCanvas.height / rect.height;

				const x = Math.floor((e.clientX - rect.left) * scaleX);
				const y = Math.floor((e.clientY - rect.top) * scaleY);

				// Get pixel color
				const imageData = ctx.getImageData(x, y, 1, 1);
				const data = imageData.data;
				const r = data[0];
				const g = data[1];
				const b = data[2];

				// Convert to hex
				const hex = '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
				arrowColorInput.value = hex;
				arrowColor = hex;

				// Save preference
				saveCurrentPrefs();

				// Deactivate dropper
				isArrowColorDropperActive = false;
				imageCanvas.classList.remove('color-picker-active');
				imageCanvas.classList.add('arrow-active');
				arrowColorDropperBtn.style.background = '';
				arrowColorDropperBtn.style.color = '';

				return;
			}

			isDrawingArrow = true;
			const rect = imageCanvas.getBoundingClientRect();
			const scaleX = imageCanvas.width / rect.width;
			const scaleY = imageCanvas.height / rect.height;

			arrowStartX = (e.clientX - rect.left) * scaleX;
			arrowStartY = (e.clientY - rect.top) * scaleY;
		};

		const handleMouseMove = function (e) {
			if (!arrowMode || !isDrawingArrow) return;

			e.stopPropagation();
			e.preventDefault();

			const rect = imageCanvas.getBoundingClientRect();
			const scaleX = imageCanvas.width / rect.width;
			const scaleY = imageCanvas.height / rect.height;

			const currentX = (e.clientX - rect.left) * scaleX;
			const currentY = (e.clientY - rect.top) * scaleY;

			// Calculate actual arrow width based on percentage
			const actualArrowWidth = calculateArrowWidth();

			// Clear preview canvas
			previewCtx.clearRect(0, 0, arrowPreviewCanvas.width, arrowPreviewCanvas.height);

			// Draw preview arrow
			drawArrow(previewCtx, arrowStartX, arrowStartY, currentX, currentY, arrowType, actualArrowWidth, arrowColor);
		};

		const handleMouseUp = function (e) {
			if (!isDrawingArrow) return;

			e.stopPropagation();
			e.preventDefault();

			const rect = imageCanvas.getBoundingClientRect();
			const scaleX = imageCanvas.width / rect.width;
			const scaleY = imageCanvas.height / rect.height;

			const endX = (e.clientX - rect.left) * scaleX;
			const endY = (e.clientY - rect.top) * scaleY;

			// Calculate actual arrow width based on percentage
			const actualArrowWidth = calculateArrowWidth();

			// Draw final arrow on main canvas
			drawArrow(ctx, arrowStartX, arrowStartY, endX, endY, arrowType, actualArrowWidth, arrowColor);

			// Clear preview
			previewCtx.clearRect(0, 0, arrowPreviewCanvas.width, arrowPreviewCanvas.height);

			// Save the arrow to history
			// Removed for simplicity: individual arrows are not intermediate Undo steps.
			// saveArrowStroke();

			isDrawingArrow = false;
		};

		// Attach event listeners
		imageCanvas.addEventListener('mousedown', handleMouseDown);
		imageCanvas.addEventListener('mousemove', handleMouseMove);
		imageCanvas.addEventListener('mouseup', handleMouseUp);
		imageCanvas.addEventListener('mouseleave', handleMouseUp);

			// Store event handlers for cleanup
			arrowOverlay.handleMouseDown = handleMouseDown;
			arrowOverlay.handleMouseMove = handleMouseMove;
			arrowOverlay.handleMouseUp = handleMouseUp;

			const cancelArrowSession = () => {
				lastOperation = null;
				const restorePromise = initialCanvasState
					? restoreCanvasFromDataUrl(initialCanvasState)
					: Promise.resolve();

				restorePromise
					.then(() => {
						if (currentImage && window.saveStateToStorage) {
							window.saveStateToStorage();
						}
					})
					.catch((error) => {
						console.error('Failed to restore canceled arrow session', error);
					});

				exitArrowMode();
				showHistoryControls();
				};
				arrowOverlay.cancelSession = cancelArrowSession;
				arrowOverlay.getSessionState = () => ({
					initialCanvasData: initialCanvasState,
					strokeHistory: cloneDataUrlHistory(arrowStrokeHistory, initialCanvasState),
					strokeIndex: arrowStrokeIndex,
					prefs: {
						arrowType: arrowType,
						arrowWidth: arrowWidthPercent,
						arrowColor: arrowColor
					}
				});

				// Done button - save to main history
				doneBtn.addEventListener('click', async function () {
					// Removed for simplicity: do not save the editable arrow session in Undo history.
					// commitHistoryState(
					// 	createArrowSessionHistoryState(arrowOverlay.getSessionState()),
					// 	{
					// 		overwrite: shouldOverwriteCurrentHistoryState('arrow-session'),
					// 		persist: false
					// 	}
					// );
					saveToHistory();

				if (currentImage && window.saveStateToStorage) {
				window.saveStateToStorage();
			}

			exitArrowMode();
			showHistoryControls();
		});

			// Cancel button - restore to initial state (before arrow tool was opened)
			cancelBtn.addEventListener('click', function () {
				cancelArrowSession();
			});

			// Keyboard handler for arrow ESC
			const handleKeydown = function (e) {
			// ESC key to cancel
			if (e.key === 'Escape') {
				// If dropper is active, just deactivate it
				if (isArrowColorDropperActive) {
					isArrowColorDropperActive = false;
					imageCanvas.classList.remove('color-picker-active');
					imageCanvas.classList.add('arrow-active');
					arrowColorDropperBtn.style.background = '';
					arrowColorDropperBtn.style.color = '';
					return;
					}

					// Otherwise, restore to initial state and exit arrow mode
					cancelArrowSession();
				}
			};

		document.addEventListener('keydown', handleKeydown, true); // Use capture phase
		arrowOverlay.handleKeydown = handleKeydown;
	}

		function exitArrowMode() {
			arrowMode = false;
			isDrawingArrow = false;
			setActiveToolHistoryAdapter(null);

			if (arrowOverlay) {
			// Remove event listeners
			if (arrowOverlay.handleMouseDown) {
				imageCanvas.removeEventListener('mousedown', arrowOverlay.handleMouseDown);
			}
			if (arrowOverlay.handleMouseMove) {
				imageCanvas.removeEventListener('mousemove', arrowOverlay.handleMouseMove);
			}
			if (arrowOverlay.handleMouseUp) {
				imageCanvas.removeEventListener('mouseup', arrowOverlay.handleMouseUp);
				imageCanvas.removeEventListener('mouseleave', arrowOverlay.handleMouseUp);
			}
			if (arrowOverlay.handleKeydown) {
				document.removeEventListener('keydown', arrowOverlay.handleKeydown, true); // Remove with capture phase
			}

			arrowOverlay.remove();
			arrowOverlay = null;
		}

		// Remove preview canvas
		if (arrowPreviewCanvas) {
			arrowPreviewCanvas.remove();
			arrowPreviewCanvas = null;
		}

		imageCanvas.style.cursor = 'default';
		imageCanvas.classList.remove('arrow-active');

		// Re-enable zoom after a delay
		setTimeout(() => {
			preventZoomActivation = false;
		}, 300);
	}

	function applyResize(newWidth, newHeight) {
		const tempCanvas = document.createElement('canvas');
		const tempCtx = tempCanvas.getContext('2d');

		// Copy current canvas to temp canvas
		tempCanvas.width = imageCanvas.width;
		tempCanvas.height = imageCanvas.height;
		tempCtx.drawImage(imageCanvas, 0, 0);

		// Resize main canvas
		imageCanvas.width = newWidth;
		imageCanvas.height = newHeight;

		// Draw resized image
		ctx.drawImage(tempCanvas, 0, 0, imageCanvas.width, imageCanvas.height);

		// Save to history
		saveToHistory();
	}

	function rotateImage() {
		hideHistoryControls();
		const width = imageCanvas.width;
		const height = imageCanvas.height;
		const stage = document.createElement('div');
		stage.className = 'rotate-stage';
		stage.innerHTML = '<div class="rotate-frame" title="Drag to rotate"><canvas></canvas><span class="rotate-handle" aria-hidden="true">↻</span></div>';
		const frame = stage.firstElementChild;
		const preview = frame.querySelector('canvas');
		preview.width = width;
		preview.height = height;
		preview.getContext('2d').drawImage(imageCanvas, 0, 0);
		const toolbar = document.createElement('div');
		toolbar.id = 'rotate-overlay';
		toolbar.innerHTML = `<h3>Rotate Image</h3>
			<label for="rotation-angle">Rotation (°)</label>
			<input type="number" id="rotation-angle" value="0" step="any">
			<div class="dialog-actions">
				<button id="rotate-apply">Apply</button><button id="rotate-cancel">Cancel</button>
			</div>`;
		imagePlaceholder.append(stage, toolbar);
		const visibility = imageCanvas.style.visibility;
		imageCanvas.style.visibility = 'hidden';
		const input = toolbar.querySelector('input');
		const apply = toolbar.querySelector('#rotate-apply');
		const savedAngle = loadToolPreference('rotate', { angle: 0 }).angle;
		input.value = Number.isFinite(savedAngle) ? savedAngle : 0;
		let radians = 0;
		let rotatedWidth = width;
		let rotatedHeight = height;
		function updateRotation() {
			apply.disabled = !Number.isFinite(input.valueAsNumber);
			if (apply.disabled) return;
			radians = (input.valueAsNumber % 360) * Math.PI / 180;
			const cos = Math.abs(Math.cos(radians));
			const sin = Math.abs(Math.sin(radians));
			rotatedWidth = Math.ceil(width * cos + height * sin - 1e-9);
			rotatedHeight = Math.ceil(width * sin + height * cos - 1e-9);
			frame.style.transform = 'rotate(' + radians + 'rad)';
		}
		input.oninput = updateRotation;
		function fitRotationFrame() {
			frame.style.width = imageCanvas.offsetWidth + 'px';
			frame.style.height = imageCanvas.offsetHeight + 'px';
		}
		const observer = new ResizeObserver(fitRotationFrame);
		observer.observe(imageCanvas);
		let pointerId = null;
		let startX = 0;
		let startAngle = 0;
		frame.onpointerdown = event => {
			if (event.button !== 0 || pointerId !== null) return;
			event.preventDefault();
			pointerId = event.pointerId;
			startX = event.clientX;
			startAngle = radians * 180 / Math.PI;
			frame.setPointerCapture(pointerId);
		};
		frame.onpointermove = event => {
			if (pointerId !== event.pointerId) return;
			const angle = startAngle + (event.clientX - startX) / uiZoomFactor;
			input.value = Math.round(((((angle % 360) + 540) % 360) - 180) * 10) / 10;
			updateRotation();
		};
		frame.onlostpointercapture = () => { pointerId = null; };
		function handleEscape(event) {
			if (event.key === 'Escape') closeRotation();
		}
		document.addEventListener('keydown', handleEscape);
		closeRotation = () => {
			document.removeEventListener('keydown', handleEscape);
			observer.disconnect();
			stage.remove();
			toolbar.remove();
			imageCanvas.style.visibility = visibility;
			closeRotation = null;
			showHistoryControls();
		};
		toolbar.querySelector('#rotate-cancel').onclick = closeRotation;
		apply.onclick = async () => {
			if (apply.disabled) return;
			saveToolPreference('rotate', { angle: input.valueAsNumber });
			if (radians === 0) {
				closeRotation();
				return;
			}
			imageCanvas.width = rotatedWidth;
			imageCanvas.height = rotatedHeight;
			ctx.save();
			ctx.translate(rotatedWidth / 2, rotatedHeight / 2);
			ctx.rotate(radians);
			ctx.drawImage(preview, -width / 2, -height / 2);
			ctx.restore();
			lastOperation = null;
			closeRotation();
			saveToHistory();
		};
		fitRotationFrame();
		input.focus();
		input.select();
	}

	function mirrorImage() {
		hideHistoryControls();
		lastOperation = null;

		const tempCanvas = document.createElement('canvas');
		const tempCtx = tempCanvas.getContext('2d');

		// Copy current canvas to temp canvas
		tempCanvas.width = imageCanvas.width;
		tempCanvas.height = imageCanvas.height;
		tempCtx.drawImage(imageCanvas, 0, 0);

		// Clear main canvas and apply horizontal flip
		ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
		ctx.save();
		ctx.scale(-1, 1); // Horizontal flip
		ctx.drawImage(tempCanvas, -imageCanvas.width, 0);
		ctx.restore();

		// Save to history
		saveToHistory();

		showHistoryControls();
	}

	// Zoom functionality
	function toggleZoom(event) {
		if (!currentImage) return;

		if (zoomLevel === 1) {
			// Zoom to 200%
			zoomLevel = 2;
			isZoomed = true;

			// Calculate zoom origin based on click position
			const rect = imageCanvas.getBoundingClientRect();
			const clickX = event.clientX - rect.left;
			const clickY = event.clientY - rect.top;

			// Convert to canvas coordinates
			const canvasX = (clickX / rect.width) * imageCanvas.width;
			const canvasY = (clickY / rect.height) * imageCanvas.height;

			zoomOriginX = canvasX;
			zoomOriginY = canvasY;

			applyZoom();
		} else {
			// Reset to 100%
			exitZoomMode();
		}
	}

	function applyZoom() {
		if (zoomLevel === 1) {
			imageCanvas.style.transform = '';
			imageCanvas.style.transformOrigin = '';
			imageCanvas.style.cursor = 'zoom-in';
			return;
		}

		// Calculate transform origin as percentage
		const originXPercent = (zoomOriginX / imageCanvas.width) * 100;
		const originYPercent = (zoomOriginY / imageCanvas.height) * 100;

		imageCanvas.style.transformOrigin = `${originXPercent}% ${originYPercent}%`;
		imageCanvas.style.transform = `scale(${zoomLevel})`;
		imageCanvas.style.cursor = 'zoom-out';
	}

	function handleWheelZoom(event) {
		if (!currentImage || (!isZoomed && zoomLevel === 1)) return;

		event.preventDefault();

		// Calculate zoom change
		const delta = event.deltaY < 0 ? 0.1 : -0.1;
		const newZoomLevel = Math.max(1, Math.min(5, zoomLevel + delta));

		if (newZoomLevel !== zoomLevel) {
			// Update zoom origin to current cursor position
			const rect = imageCanvas.getBoundingClientRect();
			const mouseX = event.clientX - rect.left;
			const mouseY = event.clientY - rect.top;

			// Convert to canvas coordinates
			const canvasX = (mouseX / rect.width) * imageCanvas.width;
			const canvasY = (mouseY / rect.height) * imageCanvas.height;

			zoomOriginX = canvasX;
			zoomOriginY = canvasY;
			zoomLevel = newZoomLevel;

			if (zoomLevel === 1) {
				exitZoomMode();
			} else {
				isZoomed = true;
				applyZoom();
			}
		}
	}

	function handleTouchZoom(event) {
		if (!currentImage || event.touches.length !== 2) return;

		event.preventDefault();

		const touch1 = event.touches[0];
		const touch2 = event.touches[1];

		const currentDistance = Math.sqrt(
			Math.pow(touch2.clientX - touch1.clientX, 2) +
			Math.pow(touch2.clientY - touch1.clientY, 2)
		);

		if (this.lastTouchDistance && this.lastTouchDistance > 0) {
			const scaleChange = currentDistance / this.lastTouchDistance;
			const newZoomLevel = Math.max(1, Math.min(5, zoomLevel * scaleChange));

			if (newZoomLevel !== zoomLevel) {
				// Calculate center point of pinch
				const rect = imageCanvas.getBoundingClientRect();
				const centerX = ((touch1.clientX + touch2.clientX) / 2) - rect.left;
				const centerY = ((touch1.clientY + touch2.clientY) / 2) - rect.top;

				// Convert to canvas coordinates
				const canvasX = (centerX / rect.width) * imageCanvas.width;
				const canvasY = (centerY / rect.height) * imageCanvas.height;

				zoomOriginX = canvasX;
				zoomOriginY = canvasY;
				zoomLevel = newZoomLevel;

				if (zoomLevel === 1) {
					exitZoomMode();
				} else {
					isZoomed = true;
					applyZoom();
				}
			}
		}

		this.lastTouchDistance = currentDistance;
	}

	function exitZoomMode() {
		isZoomed = false;
		zoomLevel = 1;
		zoomPanX = 0;
		zoomPanY = 0;
		zoomOriginX = 0;
		zoomOriginY = 0;

		// Reset canvas transform
		imageCanvas.style.transform = '';
		imageCanvas.style.transformOrigin = '';
		imageCanvas.style.cursor = 'zoom-in';
	}

	// Add canvas click listener for zoom activation when no tools are active
	function addCanvasZoomListener() {
		imageCanvas.addEventListener('click', (e) => {
			// Only activate zoom if no tools are active, we have an image, and zoom isn't temporarily prevented
			if (!cropMode && !textMode && !resizeMode && !brushMode && !arrowMode && !colorToAlphaMode && !insertLayerMode && !window.objectDetectionTool?.isActive() && currentImage && !preventZoomActivation) {
				e.preventDefault();
				toggleZoom(e);
			}
		});

		// Add wheel zoom listener
		imageCanvas.addEventListener('wheel', handleWheelZoom, { passive: false });

		// Add touch zoom listeners
		imageCanvas.addEventListener('touchstart', (e) => {
			if (e.touches.length === 2) {
				this.lastTouchDistance = 0; // Reset for new gesture
			}
		});

		imageCanvas.addEventListener('touchmove', handleTouchZoom, { passive: false });

		imageCanvas.addEventListener('touchend', () => {
			this.lastTouchDistance = 0;
		});

		// Add hover effect when no tools are active
		imageCanvas.addEventListener('mouseenter', () => {
			if (!cropMode && !textMode && !resizeMode && !brushMode && !arrowMode && !colorToAlphaMode && !insertLayerMode && !window.objectDetectionTool?.isActive() && currentImage && !preventZoomActivation) {
				imageCanvas.style.cursor = zoomLevel === 1 ? 'zoom-in' : 'zoom-out';
			}
		});

		imageCanvas.addEventListener('mouseleave', () => {
			if (!cropMode && !textMode && !resizeMode && !brushMode && !arrowMode && !colorToAlphaMode && !insertLayerMode && !window.objectDetectionTool?.isActive()) {
				imageCanvas.style.cursor = 'default';
			}
		});
	}

	// Initialize zoom functionality
	addCanvasZoomListener();
});

async function tryPickupPendingCanvasImage(reason = 'startup') {
	if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
	canvasImagePickupRequested = true;
	if (canvasImagePickupInProgress || typeof window.ufoPaintDisplayImage !== 'function') return;
	canvasImagePickupInProgress = true;
	let capture;

	try {
		await canvasOverlayImagesReady;
		while (canvasImagePickupRequested) {
			canvasImagePickupRequested = false;
			const stored = await chrome.storage.local.get('pendingCanvasImage');
			capture = stored.pendingCanvasImage;
			if (!capture) continue;
			const browserWindow = await chrome.windows.getCurrent();
			if (capture.windowId !== browserWindow.id) continue;

			if (!capture.requestId || !completedLunaCaptureIds.has(capture.requestId)) {
				if (typeof window.showCanvasScreen === 'function') {
					window.showCanvasScreen();
				} else {
					document.getElementById('canvasdiv').style.display = 'block';
				}
				const inserted = await window.ufoPaintDisplayImage(capture.imageData, 'web-page');
				if (!inserted) throw new Error('The captured image could not be loaded.');
				if (capture.requestId) {
					completedLunaCaptureIds.add(capture.requestId);
				}
				console.log(`[Luna Capture] inserted | requestId=${capture.requestId || 'legacy'} | trigger=${reason}`);
			}
			const latest = await chrome.storage.local.get('pendingCanvasImage');
			if (latest.pendingCanvasImage?.requestId === capture.requestId &&
				latest.pendingCanvasImage?.imageData === capture.imageData) {
				await chrome.storage.local.remove('pendingCanvasImage');
			}
			await chrome.runtime.sendMessage({ type: 'LUNA_CAPTURE_RESULT', requestId: capture.requestId, success: true });
		}
		return { success: true };
	} catch (error) {
		const errorMessage = error?.message || String(error) || 'The image could not be inserted and no error details were provided.';
		console.error(`[Luna Capture] insertion failed | trigger=${reason} | error=${errorMessage}`);
		if (capture?.requestId) await chrome.runtime.sendMessage({ type: 'LUNA_CAPTURE_RESULT', requestId: capture.requestId, success: false, error: errorMessage });
		trigger_error(`Image insertion failed: ${errorMessage}`);
		return { success: false, error: errorMessage };
	} finally {
		canvasImagePickupInProgress = false;
	}
}

// Chrome Extension Connection Management
// Listen for messages from service worker about Chrome extension connections
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
	chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
		// Handle INSERT_IMAGE_TO_PAINT message from service worker
		if (message.type === 'INSERT_IMAGE_TO_PAINT') {

			// Debug log
			try {
				if (message.imageData && message.imageData.src) {
					// displayImage now handles reference case internally
					if (typeof window.ufoPaintDisplayImage === 'function') {
						window.ufoPaintDisplayImage(message.imageData.src, 'selected');
						sendResponse({ success: true, message: 'Image processed' });
					} else {
						sendResponse({ success: false, error: 'Display function not available' });
					}
				} else {
					sendResponse({ success: false, error: 'Invalid image data' });
				}
			} catch (error) {
				sendResponse({ success: false, error: error.message });
			}
			return true; // Async response
		}

		// Handle NEW_CANVAS_IMAGE notification from service worker
		if (message.type === 'NEW_CANVAS_IMAGE') {
			tryPickupPendingCanvasImage('notification');

			sendResponse({ success: true });
			return true; // Async response
		}

		// Handle NEW_SELECTION_INSERT notification from service worker (close canvas)
		if (message.type === 'NEW_SELECTION_INSERT') {

			// Check if message has closeCanvas flag
			chrome.storage.local.get(['.skia/pending-selection-insert.mem'], function (result) {
				if (result['.skia/pending-selection-insert.mem'] && result['.skia/pending-selection-insert.mem'].closeCanvas) {
					const canvasDiv = document.getElementById('canvasdiv');
					if (canvasDiv && canvasDiv.style.display === 'block') {
						canvasDiv.style.display = 'none';
					}
				}
			});

			sendResponse({ success: true });
			return true;
		}

		// Handle NEW_IMAGE_INSERT notification from service worker (close canvas)
		if (message.type === 'NEW_IMAGE_INSERT') {

			// Check if message has closeCanvas flag
			chrome.storage.local.get(['.skia/pending-image-insert.mem'], function (result) {
				if (result['.skia/pending-image-insert.mem'] && result['.skia/pending-image-insert.mem'].closeCanvas) {
					const canvasDiv = document.getElementById('canvasdiv');
					if (canvasDiv && canvasDiv.style.display === 'block') {
						canvasDiv.style.display = 'none';
					}
				}
			});

			sendResponse({ success: true });
			return true;
		}

		// Return false for unhandled messages to avoid async response error
		return false;
	});
}

// Pick up pending images when the sidebar becomes visible, as in Ceres.
if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
	document.addEventListener('visibilitychange', () => {
		if (!document.hidden) {
			tryPickupPendingCanvasImage('visible');
		}
	});
}

// // Function to insert image to main page via Chrome extension
// async function insertImageToMainPage(options = {}) {
	// const insertRequestId = options.insertRequestId || `canvas-${Date.now()}`;
	// try {
		// // Check if Chrome extension APIs are available
		// if (typeof chrome === 'undefined' || !chrome.runtime) {
			// console.error(`[CanvasInsert #${insertRequestId}] chrome runtime unavailable`);
			// trigger_error('Insert failed: Browser connection is unavailable.');
			// return;
		// }
//
		// // Get current canvas
		// const canvas = document.getElementById('image-canvas');
		// if (!canvas) {
			// console.error(`[CanvasInsert #${insertRequestId}] Canvas not found for image insertion`);
			// trigger_error('Insert failed: Canvas not found.');
			// return;
		// }
//
		// const savedFormat = getSelectedCanvasFormat();
		// console.log(`[CanvasInsert #${insertRequestId}] export-start | width=${canvas.width} | height=${canvas.height} | format=${savedFormat}`);
		// const savedSettings = localStorage.getItem('ufo-canvas-format-settings');
		// let settings = {
			// jpeg: { quality: 85 },
			// webp: { quality: 80, lossless: true }
		// };
		// if (savedSettings) {
			// try {
				// settings = JSON.parse(savedSettings);
			// } catch (e) { }
		// }
//
		// let base64Image;
		// let defaultExt;
		// switch (savedFormat) {
			// case 'png':
				// base64Image = await convertToPNG(canvas);
				// defaultExt = 'png';
				// break;
			// case 'jpeg':
				// base64Image = await convertToJPEG(canvas, (settings.jpeg?.quality || 85) / 100);
				// defaultExt = 'jpg';
				// break;
			// case 'webp':
			// default:
				// base64Image = await convertToWebP(canvas, (settings.webp?.quality || 80) / 100, !!settings.webp?.lossless);
				// defaultExt = 'webp';
				// break;
		// }
//
		// // Create HTML img tag for contenteditable elements
		// const imageHtml = `<img src="${base64Image}" alt="">`;
//
		// // Get stored filename from localStorage or generate default
		// const storedFilename = localStorage.getItem('ufo-canvas-current-filename');
		// const filename = storedFilename || getDefaultGeneratedFilename(savedFormat);
		// const rootFilename = filename.startsWith('/') ? filename : '/' + filename;
//
		// // Send message using the same format as addReplaceButtonsOnImage in tab-inner.js
		// console.log(`[CanvasInsert #${insertRequestId}] sending | type=REPLACE_SELECTION_ON_PAGE | source=sidebar-image | filename=${rootFilename} | format=${savedFormat} | mime=${base64Image.slice(5, base64Image.indexOf(';'))} | dataLength=${base64Image.length}`);
		// chrome.runtime.sendMessage({
			// type: 'REPLACE_SELECTION_ON_PAGE',
			// replacementText: base64Image, // Fallback plain text (base64 data URL)
			// replacementHtml: imageHtml, // HTML content for contenteditable
			// imageDataUrl: base64Image,
			// imageAlt: '',
			// imageFilename: rootFilename,
			// insertRequestId,
			// source: 'sidebar-image',
			// timestamp: Date.now()
		// }, async (response) => {
			// console.log(`[CanvasInsert #${insertRequestId}] response | received=${!!response} | success=${!!response?.success} | elementType=${response?.elementType || 'unknown'} | error=${response?.error || ''} | runtimeError=${chrome.runtime.lastError?.message || ''}`);
			// if (chrome.runtime.lastError) {
				// console.error(`[CanvasInsert #${insertRequestId}] runtime-error | message=${chrome.runtime.lastError.message}`);
				// trigger_error(`Insert failed: ${chrome.runtime.lastError.message}`);
			// } else if (response && response.success) {
				// console.log(`[Canvas] insert-complete | requestId=${insertRequestId} | target=web-page | format=${savedFormat} | filename=${rootFilename} | elementType=${response.elementType || 'unknown'} | dataPrefix=${String(base64Image || '').slice(0, 60)} | dataLength=${String(base64Image || '').length}`);
				// await checkUserReviewPrompt();
			// } else {
				// const errorMsg = response && response.error ? response.error : 'Unknown error';
				// console.error(`[CanvasInsert #${insertRequestId}] page insert rejected | message=${errorMsg} | response=${JSON.stringify(response || null)}`);
				// trigger_error(`Insert failed: ${errorMsg}`);
			// }
		// });
//
	// } catch (error) {
		// console.error(`[CanvasInsert #${insertRequestId}] error | message=${error?.message || String(error)} | stack=${error?.stack || 'none'}`);
		// trigger_error(`Insert failed: ${error?.message || String(error)}`);
	// }
// }

function showCanvasScreen() {
	if (typeof showLastOpenedScreen === 'function') {
		showLastOpenedScreen('canvas');
	}
}

window.showCanvasScreen = showCanvasScreen;

// Canvas toggle functionality
window.addEventListener("load", function () {
	const canvasButton = document.getElementById('canvas-button');
	const canvasDiv = document.getElementById('canvasdiv');
	const fileInput = document.getElementById('file-input');

	// if (canvasButton && canvasDiv) {
	// 	canvasButton.addEventListener('click', function (e) {
	// 		e.preventDefault();

	// 		// Toggle canvas div visibility
	// 		if (canvasDiv.style.display === 'block') {
	// 			// closeAllModalsAndResetButtons();
	// 			// Save canvas screen state to localStorage
	// 			localStorage.setItem('ufo-canvas-screen-visible', 'false');
	// 		} else {
	// 			showCanvasScreen();
	// 			// Canvas opens without prompting for file - user can drag/drop or paste images
	// 		}
	// 	});
	// }
});

// Add canvas buttons on images - send image to canvas application
function addCanvasButtonsOnImage() {

	setTimeout(() => {
		const images = document.querySelectorAll('#chat-container img');
		images.forEach(img => {

			// Skip start screen images and images rendered inside quoted/code/read-file content
			if (
				img.closest('#start-container') ||
				img.closest('blockquote') ||
				img.closest('pre') ||
				img.closest('code') ||
				img.closest('.read-file-output') ||
				img.parentElement.querySelector('.canvas-button')
			) {
				return;
			}

			const button = document.createElement('button');
			button.innerText = '🎨';
			button.className = 'canvas-button';
			button.addEventListener('click', (event) => {
				event.stopPropagation();
				event.preventDefault();

				// Get image source directly from src attribute (base64 or URL)
				let imageSrc = img.src;
				const imageAlt = img.alt || '';

				// Try to find the filename from the element above the image
				// Format after markdown render: <p><strong><code>/images/filename.webp</code></strong></p>
				// followed by: <p><img alt="prompt" src="..."></p>
				let originalFilename = null;
				const imgParent = img.parentElement;
				if (imgParent) {
					const previousElement = imgParent.previousElementSibling;
					if (previousElement) {
						// Look for <code> inside <strong> inside the previous element
						const codeElement = previousElement.querySelector('strong > code') || previousElement.querySelector('code');
						if (codeElement && codeElement.textContent) {
							originalFilename = codeElement.textContent.trim();
						}
					}
				}

				// Helper function to get extension from filename
				function getExtensionFromFilename(fname) {
					const lastDot = fname.lastIndexOf('.');
					return lastDot > 0 ? fname.substring(lastDot + 1).toLowerCase() : 'webp';
				}

				// Get extension from original filename or default to webp
				const extension = originalFilename ? getExtensionFromFilename(originalFilename) : 'webp';

				// Send to canvas application with original filename preserved
				// Using 'inserted-from-chat' source to indicate image was inserted from chat
				// This source uses the original filename if available
				if (imageSrc.startsWith('data:image/')) {
					// It's a base64 data URL - use directly
					if (typeof window.ufoPaintDisplayImage === 'function') {
						// Pass originalFilename as 4th parameter to preserve the original name
						window.ufoPaintDisplayImage(imageSrc, 'inserted-from-chat', extension, originalFilename);
						showCanvasScreen();
					} else {
						console.error('[Canvas] Canvas application not available');
						trigger_error('Image editor failed: Canvas is unavailable.');
					}
				} else {
					// It's a URL - fetch and convert to data URL first
					fetch(imageSrc)
						.then(response => {
							if (!response.ok) {
								throw new Error('Failed to fetch image: ' + response.statusText);
							}
							return response.blob();
						})
						.then(blob => {
							return new Promise((resolve, reject) => {
								const reader = new FileReader();
								reader.onload = () => resolve(reader.result);
								reader.onerror = reject;
								reader.readAsDataURL(blob);
							});
						})
						.then(dataUrl => {
							// Convert to data URL and send to canvas with original filename
							if (typeof window.ufoPaintDisplayImage === 'function') {
								// Pass originalFilename as 4th parameter to preserve the original name
								window.ufoPaintDisplayImage(dataUrl, 'inserted-from-chat', extension, originalFilename);
								showCanvasScreen();
							} else {
								console.error('[Canvas] Canvas application not available');
							}
						})
						.catch(err => {
							console.error('[Canvas] Failed to open canvas app:', err.message);
							trigger_error(`Image editor failed: ${err?.message || String(err)}`);
						});
				}
			});

			// Position button on the image
			img.parentElement.classList.add('tab-inner-relative');
			img.parentElement.appendChild(button);
		});
	}, 500); // Delay to ensure content is fully rendered
}

// When DOM is loaded, stop the interval and set up the observer
window.addEventListener("load", () => {
	addCanvasButtonsOnImage();
});
document.addEventListener('chat-done', () => {
	addCanvasButtonsOnImage();
});

// Restore canvas screen state on page load
// window.addEventListener("load", function () {
// 	const canvasScreenVisible = localStorage.getItem('ufo-canvas-screen-visible');
// 	if (canvasScreenVisible === 'true') {
// 		showCanvasScreen();
// 	}
// });

// Auto-save format selection
document.addEventListener('DOMContentLoaded', function () {
	const formatOptions = document.querySelectorAll('.format-option');
	const saveAsTrigger = document.getElementById('save-as-menu-trigger');
	const saveAsOptions = document.getElementById('save-as-menu-options');
	saveAsTrigger.addEventListener('click', () => {
		const expanded = saveAsTrigger.getAttribute('aria-expanded') !== 'true';
		saveAsTrigger.setAttribute('aria-expanded', String(expanded));
		saveAsOptions.classList.toggle('open', expanded);
		saveAsOptions.inert = !expanded;
	});
	const rangeInputs = document.querySelectorAll('input[type="range"]');
	const checkboxes = document.querySelectorAll('input[type="checkbox"]');

	// Load saved format
	const savedFormat = getSelectedCanvasFormat();
	formatOptions.forEach(opt => {
		if (opt.matches('button')) opt.setAttribute('aria-pressed', String(opt.dataset.format === savedFormat));
		if (opt.dataset.format === savedFormat) {
			opt.classList.add('selected');
		} else {
			opt.classList.remove('selected');
		}
	});

	// Show/hide format settings
	const updateFormatSettings = (format) => {
		document.querySelectorAll('.setting-group').forEach(group => {
			group.style.display = 'none';
		});
		const activeGroup = document.querySelector(`.${format}-settings`);
		if (activeGroup) {
			activeGroup.style.display = 'block';
		}
	};
	updateFormatSettings(savedFormat);

	// Changing format only updates the export preference.
	formatOptions.forEach(option => {
		option.addEventListener('click', function () {
			const format = this.dataset.format;
			formatOptions.forEach(opt => {
				const selected = opt.dataset.format === format;
				opt.classList.toggle('selected', selected);
				if (opt.matches('button')) opt.setAttribute('aria-pressed', String(selected));
			});
			localStorage.setItem('ufo-canvas-selected-format', format);
			updateFormatSettings(format);
		});
	});

	// Auto-save range inputs
	rangeInputs.forEach(input => {
		input.addEventListener('input', function () {
			// No settings to save anymore
		});
	});

	// Auto-save checkboxes
	checkboxes.forEach(checkbox => {
		checkbox.addEventListener('change', function () {
			// No settings to save anymore
		});
	});

	// Load saved settings
	const savedSettings = localStorage.getItem('ufo-canvas-format-settings');
	if (savedSettings) {
		try {
			const settings = JSON.parse(savedSettings);
			// No settings to load anymore
		} catch (e) {
			throw new Error('Error loading format settings: ' + e);
		}
	}
});
