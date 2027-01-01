document.addEventListener('DOMContentLoaded', function () {
	const moveObjectsBtn = document.getElementById('move-objects-btn');
	const imagePlaceholder = document.getElementById('image-placeholder');
	const imageCanvas = document.getElementById('image-canvas');
	if (!imageCanvas) return;
	const ctx = imageCanvas.getContext('2d');

	// Move Objects and Erase share mask preparation and mechanical filling.
	window.ufoPaintPrepareDetectedObject = function (mask, maskWidth, maskHeight, maskCount, maskIndex) {
		if (!mask || !maskWidth || !maskHeight || !maskCount || !currentImage) {
			return null;
		}

		const canvasWidth = imageCanvas.width;
		const canvasHeight = imageCanvas.height;
		const canvasPixels = ctx.getImageData(0, 0, canvasWidth, canvasHeight);
		const objectCanvas = document.createElement('canvas');
		objectCanvas.width = canvasWidth;
		objectCanvas.height = canvasHeight;
		const objectContext = objectCanvas.getContext('2d');
		const objectPixels = objectContext.createImageData(canvasWidth, canvasHeight);
		const selectedPixels = new Uint8Array(canvasWidth * canvasHeight);
		let left = canvasWidth;
		let top = canvasHeight;
		let right = -1;
		let bottom = -1;

		for (let y = 0; y < canvasHeight; y++) {
			const maskY = Math.min(maskHeight - 1, Math.floor(y * maskHeight / canvasHeight));
			for (let x = 0; x < canvasWidth; x++) {
				const maskX = Math.min(maskWidth - 1, Math.floor(x * maskWidth / canvasWidth));
				const maskOffset = maskCount * (maskY * maskWidth + maskX) + maskIndex;
				if (mask[maskOffset] !== 1) {
					continue;
				}

				const pixelOffset = (y * canvasWidth + x) * 4;
				objectPixels.data[pixelOffset] = canvasPixels.data[pixelOffset];
				objectPixels.data[pixelOffset + 1] = canvasPixels.data[pixelOffset + 1];
				objectPixels.data[pixelOffset + 2] = canvasPixels.data[pixelOffset + 2];
				objectPixels.data[pixelOffset + 3] = canvasPixels.data[pixelOffset + 3];
				selectedPixels[y * canvasWidth + x] = 1;
				left = Math.min(left, x);
				top = Math.min(top, y);
				right = Math.max(right, x);
				bottom = Math.max(bottom, y);
			}
		}

		if (right < left || bottom < top) {
			return null;
		}

		objectContext.putImageData(objectPixels, 0, 0);
		const width = right - left + 1;
		const height = bottom - top + 1;
		const croppedCanvas = document.createElement('canvas');
		croppedCanvas.width = width;
		croppedCanvas.height = height;
		croppedCanvas.getContext('2d').drawImage(objectCanvas, left, top, width, height, 0, 0, width, height);

		const maskPadding = Math.max(3, Math.min(12, Math.round(Math.min(width, height) * 0.015)));
		const inpaintMask = new Uint8Array(selectedPixels.length);
		for (let y = 0; y < canvasHeight; y++) {
			for (let x = 0; x < canvasWidth; x++) {
				if (selectedPixels[y * canvasWidth + x] !== 1) continue;
				for (let offsetY = -maskPadding; offsetY <= maskPadding; offsetY++) {
					for (let offsetX = -maskPadding; offsetX <= maskPadding; offsetX++) {
						if (offsetX * offsetX + offsetY * offsetY > maskPadding * maskPadding) continue;
						const maskX = x + offsetX;
						const maskY = y + offsetY;
						if (maskX < 0 || maskX >= canvasWidth || maskY < 0 || maskY >= canvasHeight) continue;
						inpaintMask[maskY * canvasWidth + maskX] = 1;
					}
				}
			}
		}

		return {
			imageDataUrl: imageCanvas.toDataURL('image/png'),
			originalPixels: canvasPixels.data,
			objectDataUrl: croppedCanvas.toDataURL('image/png'),
			box: { x: left, y: top, width, height },
			mask: inpaintMask,
			maskWidth: canvasWidth,
			maskHeight: canvasHeight
		};
	};

	window.ufoPaintCreateMechanicalInpainting = function (preparedObject) {
		const { mask, maskWidth: width, maskHeight: height, originalPixels, box } = preparedObject;
		const pixels = new Uint8ClampedArray(originalPixels);
		const samples = [
			{ x: box.x + box.width / 2, y: box.y - 1 },
			{ x: box.x + box.width / 2, y: box.y + box.height },
			{ x: box.x - 1, y: box.y + box.height / 2 },
			{ x: box.x + box.width, y: box.y + box.height / 2 }
		];
		for (const sample of samples) {
			let nearestDistance = Infinity;
			let nearestPixel = -1;
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const index = y * width + x;
					if (mask[index] || originalPixels[index * 4 + 3] === 0) continue;
					const distance = (x - sample.x) ** 2 + (y - sample.y) ** 2;
					if (distance < nearestDistance) {
						nearestDistance = distance;
						nearestPixel = index;
					}
				}
			}
			// A selection covering the entire image has no surrounding background to sample.
			if (nearestPixel < 0) nearestPixel = Math.min(width * height - 1,
				Math.max(0, Math.floor(sample.y)) * width + Math.max(0, Math.floor(sample.x)));
			sample.x = nearestPixel % width;
			sample.y = Math.floor(nearestPixel / width);
			sample.color = originalPixels.slice(nearestPixel * 4, nearestPixel * 4 + 3);
		}

		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const index = y * width + x;
				if (!mask[index]) continue;
				let totalWeight = 0;
				const color = [0, 0, 0];
				for (const sample of samples) {
					const weight = 1 / Math.max(1, (x - sample.x) ** 2 + (y - sample.y) ** 2);
					totalWeight += weight;
					for (let channel = 0; channel < 3; channel++) color[channel] += sample.color[channel] * weight;
				}
				for (let channel = 0; channel < 3; channel++) pixels[index * 4 + channel] = Math.round(color[channel] / totalWeight);
			}
		}
		return pixels;
	};

	if (!moveObjectsBtn || !imagePlaceholder) return;

	let active = false;
	let encoded = false;
	let decoding = false;
	let pendingPoints = null;
	let pointerFrame = null;
	let requestCounter = 0;
	let sessionId = 0;
	let modelLoaded = false;
	let worker = null;
	let overlay = null;
	let latestMask = null;
	let extracting = false;
	let inpaintingWorker = null;
	let inpaintingRequestCounter = 0;
	let activeInpaintingRequestId = null;
	let preparedObject = null;
	let maskAnimationFrame = null;

	function setButtonState(icon, label, state = '') {
		const iconElement = moveObjectsBtn.querySelector('.btn-canvas-icon');
		const labelElement = moveObjectsBtn.querySelector('.btn-canvas-label');
		if (iconElement) {
			iconElement.textContent = icon;
		}
		if (labelElement) {
			labelElement.textContent = label;
		}
		moveObjectsBtn.setAttribute('aria-label', label);
		moveObjectsBtn.classList.toggle('object-detection-cancel', state === 'cancel');
		moveObjectsBtn.classList.toggle('object-detection-moving', state === 'moving');
	}

	function createOverlay() {
		if (overlay) {
			return overlay;
		}

		overlay = document.createElement('canvas');
		overlay.id = 'object-detection-overlay';
		overlay.classList.add('object-detection-loading');
		overlay.addEventListener('pointermove', handlePointerMove);
		overlay.addEventListener('pointerleave', clearMask);
		overlay.addEventListener('pointerdown', handlePointerDown);
		overlay.addEventListener('contextmenu', function (event) {
			event.preventDefault();
		});
		imagePlaceholder.appendChild(overlay);
		syncOverlayPosition();
		return overlay;
	}

	function syncOverlayPosition() {
		if (!overlay || !active) {
			return;
		}

		const canvasRect = imageCanvas.getBoundingClientRect();
		const placeholderRect = imagePlaceholder.getBoundingClientRect();
		overlay.style.left = `${(canvasRect.left - placeholderRect.left) / uiZoomFactor}px`;
		overlay.style.top = `${(canvasRect.top - placeholderRect.top) / uiZoomFactor}px`;
		overlay.style.width = `${canvasRect.width / uiZoomFactor}px`;
		overlay.style.height = `${canvasRect.height / uiZoomFactor}px`;
	}

	function clearMask() {
		if (extracting) return;
		pendingPoints = null;
		latestMask = null;
		if (overlay) {
			overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
		}
	}

	function getNormalizedPoint(event) {
		const rect = overlay.getBoundingClientRect();
		return [
			Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
			Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
		];
	}

	function handlePointerDown(event) {
		if (!active || !encoded || event.button !== 0 || !latestMask || extracting) {
			return;
		}

		event.preventDefault();
		extracting = true;
		const selection = latestMask;
		preparedObject = window.ufoPaintPrepareDetectedObject?.(
			selection.mask,
			selection.width,
			selection.height,
			selection.maskCount,
			selection.maskIndex
		);
		if (!preparedObject) {
			extracting = false;
			if (typeof trigger_notice === 'function') trigger_notice('No object was detected');
			return;
		}

		activeInpaintingRequestId = ++inpaintingRequestCounter;
		window.setCanvasAiLoading('object-detection', true);
		pendingPoints = null;
		decoding = false;
		overlay.style.cursor = 'wait';
		overlay.style.pointerEvents = 'auto';
		moveObjectsBtn.disabled = true;
		setButtonState('⏳', 'Processing');
		startMaskAnimation();
		try {
		ensureInpaintingWorker().postMessage({
			type: 'inpaint',
			requestId: activeInpaintingRequestId,
			imageDataUrl: preparedObject.imageDataUrl,
			mask: preparedObject.mask,
			maskWidth: preparedObject.maskWidth,
			maskHeight: preparedObject.maskHeight
		});
		} catch (error) {
			applyMechanicalInpainting(error?.message || String(error));
		}
	}

	function startMaskAnimation() {
		const selectedMask = document.createElement('canvas');
		selectedMask.width = overlay.width;
		selectedMask.height = overlay.height;
		selectedMask.getContext('2d').drawImage(overlay, 0, 0);
		const context = overlay.getContext('2d');
		const startedAt = performance.now();
		function animate(now) {
			if (!extracting || !overlay) return;
			const phase = (now - startedAt) * Math.PI * 2 / 1000;
			const width = overlay.width;
			const height = overlay.height;
			context.clearRect(0, 0, width, height);
			context.drawImage(selectedMask, 0, 0);
			context.globalCompositeOperation = 'source-in';
			const glow = context.createRadialGradient(
				width * (0.5 + Math.cos(phase) * 0.3),
				height * (0.5 + Math.sin(phase) * 0.3), 0,
				width / 2, height / 2, Math.max(width, height) * 0.8
			);
			glow.addColorStop(0, 'rgba(170, 225, 255, 1)');
			glow.addColorStop(0.45, 'rgba(65, 155, 255, 0.85)');
			glow.addColorStop(1, 'rgba(35, 95, 245, 0.55)');
			context.fillStyle = glow;
			context.fillRect(0, 0, width, height);
			context.globalCompositeOperation = 'source-over';
			maskAnimationFrame = requestAnimationFrame(animate);
		}
		maskAnimationFrame = requestAnimationFrame(animate);
	}

	function handlePointerMove(event) {
		if (!active || !encoded || extracting) {
			return;
		}

		pendingPoints = [{
			position: getNormalizedPoint(event),
			label: 1
		}];
		if (pointerFrame !== null) {
			return;
		}

		pointerFrame = requestAnimationFrame(function () {
			pointerFrame = null;
			requestDecode();
		});
	}

	function applyMechanicalInpainting(message) {
		if (!active || !preparedObject) return;
		console.warn(`[Inpainting] mechanical fill | reason=${message || 'Unknown error'}`);
		trigger_warning(`Inpainting: ${message || 'Unknown worker error'}`);
		const completedObject = preparedObject;
		const pixels = window.ufoPaintCreateMechanicalInpainting(completedObject);
		exit();
		window.ufoPaintApplyDetectedObjectInpainting(
			completedObject, pixels, completedObject.maskWidth, completedObject.maskHeight
		);
	}

	function ensureInpaintingWorker() {
		if (inpaintingWorker) return inpaintingWorker;

		inpaintingWorker = window.createLunaWorker('worker.xnv.7.min.js');
		inpaintingWorker.addEventListener('message', function (event) {
			const message = event.data || {};
			if (!active || activeInpaintingRequestId === null || message.requestId !== activeInpaintingRequestId) return;
			if (message.type === 'memory-notice') {
				trigger_notice('The available memory may not be sufficient for this operation.');
				return;
			}

			if (message.type === 'progress') {
				if (message.action === 'downloading') {
					setButtonState('⏳', Number.isFinite(message.progress) ? `Downloading ${Math.round(message.progress)}%` : 'Downloading');
				} else {
					setButtonState('⏳', 'Loading...');
				}
				return;
			}

			if (message.type === 'processing') {
				setButtonState('⏳', 'Processing');
				return;
			}

			if (message.type === 'result') {
				if (!message.pixels || message.pixels.length !== preparedObject.maskWidth * preparedObject.maskHeight * 4 ||
					message.width !== preparedObject.maskWidth || message.height !== preparedObject.maskHeight) {
					applyMechanicalInpainting('Invalid model output');
					return;
				}
				const completedObject = preparedObject;
				activeInpaintingRequestId = null;
				exit();
				const applied = window.ufoPaintApplyDetectedObjectInpainting?.(
					completedObject,
					message.pixels,
					message.width,
					message.height
				);
				if (!applied && typeof trigger_notice === 'function') trigger_notice('Inpainting could not be applied');
				return;
			}

			if (message.type === 'error') applyMechanicalInpainting(message.message);
		});
		inpaintingWorker.addEventListener('error', function (event) {
			inpaintingWorker.terminate();
			inpaintingWorker = null;
			if (activeInpaintingRequestId !== null) {
				const location = event.filename ? ` | ${event.filename}:${event.lineno}:${event.colno}` : '';
				applyMechanicalInpainting(`${event.message || 'Inpainting worker failed without an error message'}${location}`);
			}
		});
		return inpaintingWorker;
	}

	function requestDecode() {
		if (!active || !encoded || extracting || decoding || !pendingPoints) {
			return;
		}

		const points = pendingPoints;
		pendingPoints = null;
		decoding = true;
		try {
			worker.postMessage({
				type: 'decode',
				requestId: ++requestCounter,
				sessionId,
				points
			});
		} catch (error) {
			worker?.terminate();
			worker = null;
			modelLoaded = false;
			exit();
			console.error(`[Segmentation] decode failed | reason=${error?.message || String(error)}`);
			trigger_error(`Segmentation: ${error?.message || String(error)}`);
		}
	}

	function drawMask(message) {
		if (!overlay || !active || extracting || message.sessionId !== sessionId) {
			return;
		}

		if (overlay.width !== message.width || overlay.height !== message.height) {
			overlay.width = message.width;
			overlay.height = message.height;
		}

		const scores = message.scores;
		let bestMaskIndex = 0;
		for (let index = 1; index < scores.length; index++) {
			if (scores[index] > scores[bestMaskIndex]) {
				bestMaskIndex = index;
			}
		}

		const context = overlay.getContext('2d');
		const imageData = context.createImageData(message.width, message.height);
		const pixels = imageData.data;
		const maskCount = scores.length;
		latestMask = {
			mask: message.mask,
			width: message.width,
			height: message.height,
			maskCount,
			maskIndex: bestMaskIndex
		};
		for (let pixelIndex = 0; pixelIndex < message.width * message.height; pixelIndex++) {
			if (message.mask[maskCount * pixelIndex + bestMaskIndex] !== 1) {
				continue;
			}

			const offset = pixelIndex * 4;
			pixels[offset] = 50;
			pixels[offset + 1] = 120;
			pixels[offset + 2] = 255;
			pixels[offset + 3] = 120;
		}

		context.putImageData(imageData, 0, 0);
	}

	function ensureWorker() {
		if (worker) {
			return worker;
		}

		worker = window.createLunaWorker('worker.xnv.6.min.js');
		worker.addEventListener('message', function (event) {
			const message = event.data || {};
			if (message.sessionId !== undefined && message.sessionId !== sessionId) {
				return;
			}
			if (message.type === 'memory-notice') {
				trigger_notice('The available memory may not be sufficient for this operation.');
				return;
			}

			if (message.type === 'progress') {
				let label = 'Loading...';
				if (message.action === 'downloading') {
					label = Number.isFinite(message.progress) ? `Downloading ${Math.round(message.progress)}%` : 'Downloading';
				}
				setButtonState('⏳', label);
				return;
			}

			if (message.type === 'processing') {
				setButtonState('⏳', 'Processing');
				return;
			}

			if (message.type === 'encoded') {
				modelLoaded = true;
				encoded = true;
				window.setCanvasAiLoading('object-detection', false);
				overlay?.classList.remove('object-detection-loading');
				setButtonState('✋', 'Select', 'cancel');
				trigger_notice('Please hover to select an object from the image. Then click to lift it.');
				return;
			}

			if (message.type === 'decode-result') {
				drawMask(message);
				decoding = false;
				requestDecode();
				return;
			}

			if (message.type === 'error') {
				decoding = false;
				worker.terminate();
				worker = null;
				modelLoaded = false;
				exit();
				setButtonState('🛸', 'Lift');
				console.error(`[Move Objects] failed | reason=${message.message || 'Unknown error'} | device=${message.device || 'unknown'}`);
				trigger_error(`Segmentation: ${message.message || 'Worker failed without an error message'}`);
			}
		});
		worker.addEventListener('error', function (event) {
			console.error(`[Move Objects] worker failed | reason=${event.message || 'Unknown worker error'}`);
			worker.terminate();
			modelLoaded = false;
			worker = null;
			exit();
			const location = event.filename ? ` | ${event.filename}:${event.lineno}:${event.colno}` : '';
			trigger_error(`Segmentation: ${event.message || 'Worker failed without an error message'}${location}`);
		});
		return worker;
	}

	async function activate() {
		if (!currentImage || !imageCanvas.width || !imageCanvas.height) {
			trigger_notice('Load an image first');
			return;
		}
		if (!await checkUserUsage()) {
			return;
		}

		window.exitAllCanvasToolModes?.();
		active = true;
		window.setCanvasAiLoading('object-detection', true);
		encoded = false;
		decoding = false;
		pendingPoints = null;
		latestMask = null;
		activeInpaintingRequestId = null;
		preparedObject = null;
		extracting = false;
		sessionId++;
		setButtonState('⏳', modelLoaded ? 'Processing' : 'Loading...');
		try {
			createOverlay();
			ensureWorker().postMessage({
				type: 'encode',
				sessionId,
				imageDataUrl: imageCanvas.toDataURL('image/png')
			});
		} catch (error) {
			worker?.terminate();
			worker = null;
			modelLoaded = false;
			exit();
			console.error(`[Move Objects] failed | reason=${error.message || String(error)}`);
			trigger_error(`Lift: ${error?.message || String(error)}`);
		}
	}

	function exit() {
		if (!active) {
			return;
		}

		active = false;
		window.setCanvasAiLoading('object-detection', false);
		if (activeInpaintingRequestId !== null) {
			inpaintingWorker?.terminate();
			inpaintingWorker = null;
		}
		activeInpaintingRequestId = null;
		preparedObject = null;
		extracting = false;
		if (maskAnimationFrame !== null) {
			cancelAnimationFrame(maskAnimationFrame);
			maskAnimationFrame = null;
		}
		encoded = false;
		decoding = false;
		pendingPoints = null;
		latestMask = null;
		sessionId++;
		if (pointerFrame !== null) {
			cancelAnimationFrame(pointerFrame);
			pointerFrame = null;
		}
		worker?.postMessage({ type: 'reset', sessionId });
		overlay?.remove();
		overlay = null;
		moveObjectsBtn.disabled = false;
		setButtonState('🛸', 'Lift');
	}

	moveObjectsBtn.addEventListener('click', function () {
		if (typeof window.acquireVsCodeApi === 'function') {
			trigger_notice(`Lift Objects is available in the desktop app. <a href="${APP_MICROSOFT_STORE_URL}" target="_blank" rel="noopener">Get LunaCrop from the Microsoft Store</a>.`);
			return;
		}
		if (active) {
			exit();
			return;
		}
		activate();
	});
	document.addEventListener('keydown', function (event) {
		if (event.key === 'Escape' && active) {
			event.preventDefault();
			exit();
		}
	});
	window.addEventListener('resize', syncOverlayPosition);

	window.objectDetectionTool = {
		exit,
		isActive: function () {
			return active;
		}
	};
});
