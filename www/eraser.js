document.addEventListener('DOMContentLoaded', function () {
	const button = document.getElementById('erase-btn');
	const canvas = document.getElementById('image-canvas');
	const placeholder = document.getElementById('image-placeholder');
	const container = document.getElementById('container-canvas');
	const imageTools = document.getElementById('image-tools');
	const modelSelector = document.getElementById('model-selector');
	let active = false;
	let processing = false;
	let overlay = null;
	let cursor = null;
	let controls = null;
	let applyButton = null;
	let sizeInput = null;
	let maskCanvas = null;
	let pointerId = null;
	let previousPoint = null;
	let brushSize = 40;
	let worker = null;
	let requestCounter = 0;
	let activeRequestId = null;
	let selection = null;
	let animationFrame = null;
	const resizeObserver = new ResizeObserver(syncOverlayPosition);

	function syncOverlayPosition() {
		if (!active) return;
		const rect = canvas.getBoundingClientRect();
		const parent = placeholder.getBoundingClientRect();
		overlay.style.left = `${rect.left - parent.left - placeholder.clientLeft}px`;
		overlay.style.top = `${rect.top - parent.top - placeholder.clientTop}px`;
		overlay.style.width = `${rect.width}px`;
		overlay.style.height = `${rect.height}px`;
		const containerRect = container.getBoundingClientRect();
		const toolsRect = imageTools.getBoundingClientRect();
		const modelRect = modelSelector.getBoundingClientRect();
		controls.style.left = `${toolsRect.left - containerRect.left - container.clientLeft}px`;
		controls.style.top = `${toolsRect.top - containerRect.top - container.clientTop}px`;
		controls.style.width = `${toolsRect.width}px`;
		controls.style.height = `${modelRect.bottom - toolsRect.top}px`;
		cursor.hidden = true;
	}

	function drawPointer(event) {
		if (processing || (pointerId !== null && event.pointerId !== pointerId)) return;
		const rect = overlay.getBoundingClientRect();
		const parent = placeholder.getBoundingClientRect();
		cursor.hidden = false;
		cursor.style.left = `${event.clientX - parent.left - placeholder.clientLeft}px`;
		cursor.style.top = `${event.clientY - parent.top - placeholder.clientTop}px`;
		cursor.style.width = `${brushSize}px`;
		cursor.style.height = `${brushSize}px`;
		if (pointerId === null) return;
		const point = {
			x: (event.clientX - rect.left) * canvas.width / rect.width,
			y: (event.clientY - rect.top) * canvas.height / rect.height
		};
		const context = maskCanvas.getContext('2d');
		const diameter = brushSize * canvas.width / rect.width;
		context.strokeStyle = '#3278ff';
		context.fillStyle = '#3278ff';
		context.lineWidth = diameter;
		context.lineCap = 'round';
		context.lineJoin = 'round';
		context.beginPath();
		if (previousPoint) {
			context.moveTo(previousPoint.x, previousPoint.y);
			context.lineTo(point.x, point.y);
			context.stroke();
		} else {
			context.arc(point.x, point.y, diameter / 2, 0, Math.PI * 2);
			context.fill();
		}
		previousPoint = point;
		const preview = overlay.getContext('2d');
		preview.clearRect(0, 0, overlay.width, overlay.height);
		preview.globalAlpha = 120 / 255;
		preview.drawImage(maskCanvas, 0, 0);
		preview.globalAlpha = 1;
		applyButton.disabled = false;
	}

	function animateMask(now) {
		if (!processing) return;
		const context = overlay.getContext('2d');
		const width = overlay.width;
		const height = overlay.height;
		const phase = now * Math.PI * 2 / 1000;
		context.clearRect(0, 0, width, height);
		context.drawImage(maskCanvas, 0, 0);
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
		animationFrame = requestAnimationFrame(animateMask);
	}

	function complete(pixels, width, height) {
		const completedSelection = selection;
		activeRequestId = null;
		exit();
		if (!window.ufoPaintApplyErasing(completedSelection, pixels, width, height)) {
			trigger_notice('The image changed. Please select the area again.');
			return false;
		}
		return true;
	}

	function applyMechanicalInpainting(reason) {
		if (!active || !selection) return;
		worker?.terminate();
		worker = null;
		console.warn(`[Erase] mechanical fill | reason=${reason || 'Unknown error'}`);
		trigger_warning(`Inpainting: ${reason || 'Unknown worker error'}`);
		complete(window.ufoPaintCreateMechanicalInpainting(selection), selection.maskWidth, selection.maskHeight);
	}

	function ensureWorker() {
		if (worker) return worker;
		worker = window.createLunaWorker('worker.xnv.7.min.js');
		worker.addEventListener('message', async function (event) {
			const message = event.data;
			if (!active || activeRequestId === null || message.requestId !== activeRequestId) return;
			if (message.type === 'memory-notice') {
				trigger_notice('The available memory may not be sufficient for this operation.');
				return;
			}
			if (message.type === 'progress') {
				let label = 'Loading...';
				if (message.action === 'downloading') {
					label = Number.isFinite(message.progress) ? `Downloading ${Math.round(message.progress)}%` : 'Downloading';
				}
				applyButton.querySelector('.btn-canvas-label').textContent = label;
			} else if (message.type === 'processing') {
				applyButton.querySelector('.btn-canvas-label').textContent = 'Processing';
			} else if (message.type === 'result') {
				if (!message.pixels || message.pixels.length !== selection.maskWidth * selection.maskHeight * 4 ||
					message.width !== selection.maskWidth || message.height !== selection.maskHeight) {
					applyMechanicalInpainting('Invalid model output');
					return;
				}
				if (complete(message.pixels, message.width, message.height)) {
					await checkUserReviewPrompt();
				}
			} else if (message.type === 'error') {
				applyMechanicalInpainting(message.message);
			}
		});
		worker.addEventListener('error', function (event) {
			worker.terminate();
			worker = null;
			const location = event.filename ? ` | ${event.filename}:${event.lineno}:${event.colno}` : '';
			applyMechanicalInpainting(`${event.message || 'Inpainting worker failed without an error message'}${location}`);
		});
		return worker;
	}

	function apply() {
		if (processing || pointerId !== null) return;
		const pixels = maskCanvas.getContext('2d').getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
		const mask = new Uint8Array(maskCanvas.width * maskCanvas.height);
		for (let index = 0; index < mask.length; index++) mask[index] = pixels[index * 4 + 3] > 0 ? 1 : 0;
		selection = window.ufoPaintPrepareDetectedObject(mask, maskCanvas.width, maskCanvas.height, 1, 0);
		if (!selection) return;
		processing = true;
		activeRequestId = ++requestCounter;
		applyButton.disabled = true;
		applyButton.querySelector('.btn-canvas-icon').textContent = '⏳';
		applyButton.querySelector('.btn-canvas-label').textContent = 'Processing';
		sizeInput.disabled = true;
		cursor.hidden = true;
		overlay.style.cursor = 'wait';
		window.setCanvasAiLoading('eraser', true);
		animationFrame = requestAnimationFrame(animateMask);
		try {
			ensureWorker().postMessage({
				type: 'inpaint', requestId: activeRequestId,
				imageDataUrl: selection.imageDataUrl, mask: selection.mask,
				maskWidth: selection.maskWidth, maskHeight: selection.maskHeight
			});
		} catch (error) {
			applyMechanicalInpainting(error?.message || String(error));
		}
	}

	function exit() {
		if (!active) return;
		active = false;
		if (activeRequestId !== null) {
			worker?.terminate();
			worker = null;
		}
		activeRequestId = null;
		processing = false;
		selection = null;
		pointerId = null;
		previousPoint = null;
		cancelAnimationFrame(animationFrame);
		resizeObserver.disconnect();
		overlay.remove();
		cursor.remove();
		controls.remove();
		container.classList.remove('eraser-active');
		overlay = cursor = controls = maskCanvas = null;
		window.setCanvasAiLoading('eraser', false);
		button.setAttribute('aria-pressed', 'false');
		button.querySelector('.btn-canvas-label').textContent = 'Erase';
	}

	button.addEventListener('click', async function () {
		if (typeof window.acquireVsCodeApi === 'function') {
			trigger_notice(`Magic Eraser is available in the desktop app. <a href="${APP_MICROSOFT_STORE_URL}" target="_blank" rel="noopener">Get LunaCrop from the Microsoft Store</a>.`);
			return;
		}
		if (active) {
			exit();
			return;
		}
		if (!currentImage || !window.ufoPaintPrepareDetectedObject) {
			trigger_notice('Load an image first');
			return;
		}
		button.disabled = true;
		try {
			if (!await checkUserUsage()) return;
			if (!currentImage) return;
			window.exitAllCanvasToolModes();
			brushSize = window.canvasToolPreferences.load('eraser', { brushSize: 40 }).brushSize;
			active = true;
			button.setAttribute('aria-pressed', 'true');
			button.querySelector('.btn-canvas-label').textContent = 'Cancel';
			controls = document.createElement('div');
			controls.className = 'eraser-controls';
			controls.innerHTML = `<label for="eraser-size">Size <input id="eraser-size" type="range" min="4" max="160" value="${brushSize}"><output>${brushSize}</output></label><button id="eraser-apply" class="btn-canvas btn-canvas-copy-text" type="button" disabled><span class="btn-canvas-icon" aria-hidden="true">🧽</span><span class="btn-canvas-label">Apply</span></button>`;
			container.appendChild(controls);
			container.classList.add('eraser-active');
			sizeInput = controls.querySelector('input');
			sizeInput.addEventListener('input', function () {
				brushSize = Number(sizeInput.value);
				window.canvasToolPreferences.save('eraser', { brushSize });
				controls.querySelector('output').value = brushSize;
				cursor.style.width = `${brushSize}px`;
				cursor.style.height = `${brushSize}px`;
			});
			applyButton = controls.querySelector('button');
			applyButton.addEventListener('click', apply);
			maskCanvas = document.createElement('canvas');
			maskCanvas.width = canvas.width;
			maskCanvas.height = canvas.height;
			overlay = document.createElement('canvas');
			overlay.id = 'eraser-overlay';
			overlay.width = canvas.width;
			overlay.height = canvas.height;
			cursor = document.createElement('div');
			cursor.className = 'eraser-cursor';
			cursor.hidden = true;
			placeholder.append(overlay, cursor);
			overlay.addEventListener('pointerdown', function (event) {
				if (processing || event.button !== 0 || pointerId !== null) return;
				event.preventDefault();
				pointerId = event.pointerId;
				previousPoint = null;
				overlay.setPointerCapture(pointerId);
				drawPointer(event);
			});
			overlay.addEventListener('pointermove', drawPointer);
			overlay.addEventListener('pointerup', function (event) {
				if (event.pointerId !== pointerId) return;
				drawPointer(event);
				overlay.releasePointerCapture(pointerId);
				pointerId = null;
				previousPoint = null;
			});
			overlay.addEventListener('lostpointercapture', function () {
				pointerId = null;
				previousPoint = null;
			});
			overlay.addEventListener('pointerleave', () => { cursor.hidden = true; });
			overlay.addEventListener('contextmenu', event => event.preventDefault());
			resizeObserver.observe(canvas);
			resizeObserver.observe(placeholder);
			resizeObserver.observe(imageTools);
			resizeObserver.observe(modelSelector);
			syncOverlayPosition();
		} finally {
			button.disabled = false;
		}
	});
	document.addEventListener('keydown', function (event) {
		if (event.key === 'Escape' && active) {
			event.preventDefault();
			exit();
		}
	});
	window.eraserTool = { exit, isActive: () => active };
});
