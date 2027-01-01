'use strict';

const screenshot = document.getElementById('screenshot');
const captureArea = document.getElementById('capture-area');
const selectionBox = document.getElementById('selection');
let pointerId = null;
let start = null;
let selection = null;
let requestId = '';

function resetSelection() {
	if (pointerId !== null && captureArea.hasPointerCapture(pointerId)) captureArea.releasePointerCapture(pointerId);
	pointerId = null;
	selection = null;
	selectionBox.hidden = true;
}

function fitImage() {
	if (!screenshot.naturalWidth) return;
	const bounds = document.querySelector('main').getBoundingClientRect();
	const scale = Math.min(1, bounds.width / screenshot.naturalWidth, bounds.height / screenshot.naturalHeight);
	captureArea.style.width = `${screenshot.naturalWidth * scale}px`;
	captureArea.style.height = `${screenshot.naturalHeight * scale}px`;
	resetSelection();
}
new ResizeObserver(fitImage).observe(document.querySelector('main'));

captureArea.addEventListener('pointerdown', event => {
	if (event.button !== 0 || pointerId !== null || requestId) return;
	event.preventDefault();
	resetSelection();
	const bounds = captureArea.getBoundingClientRect();
	start = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
	pointerId = event.pointerId;
	captureArea.setPointerCapture(pointerId);
});

function updateSelection(event) {
	const bounds = captureArea.getBoundingClientRect();
	const x = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left));
	const y = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top));
	selection = { left: Math.min(start.x, x), top: Math.min(start.y, y), width: Math.abs(x - start.x), height: Math.abs(y - start.y) };
	selectionBox.style.left = `${selection.left}px`;
	selectionBox.style.top = `${selection.top}px`;
	selectionBox.style.width = `${selection.width}px`;
	selectionBox.style.height = `${selection.height}px`;
	selectionBox.hidden = false;
}

captureArea.addEventListener('pointermove', event => {
	if (event.pointerId === pointerId) updateSelection(event);
});
captureArea.addEventListener('pointercancel', resetSelection);
captureArea.addEventListener('pointerup', async event => {
	if (event.pointerId !== pointerId) return;
	updateSelection(event);
	captureArea.releasePointerCapture(pointerId);
	pointerId = null;
	if (selection.width < 5 || selection.height < 5) {
		resetSelection();
		return;
	}
	requestId = crypto.randomUUID();
	try {
		// Preserve the crop before opening the sidebar changes the available width.
		const bounds = captureArea.getBoundingClientRect();
		const scaleX = screenshot.naturalWidth / bounds.width;
		const scaleY = screenshot.naturalHeight / bounds.height;
		const left = Math.floor(selection.left * scaleX);
		const top = Math.floor(selection.top * scaleY);
		const right = Math.min(screenshot.naturalWidth, Math.ceil((selection.left + selection.width) * scaleX));
		const bottom = Math.min(screenshot.naturalHeight, Math.ceil((selection.top + selection.height) * scaleY));
		const canvas = document.createElement('canvas');
		canvas.width = right - left;
		canvas.height = bottom - top;
		canvas.getContext('2d').drawImage(screenshot, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
		// Request opening while this pointer gesture is still active.
		const sidebarOpening = chrome.runtime.sendMessage({ type: 'OPEN_LUNA_SIDEBAR' });
		removeError();
		const imageData = canvas.toDataURL('image/png');
		const sidebar = await sidebarOpening;
		if (!sidebar?.success) throw new Error(sidebar?.error || 'The sidebar could not be opened.');
		const queued = await chrome.runtime.sendMessage({ type: 'QUEUE_LUNA_CAPTURE', requestId, imageData });
		if (!queued?.success) throw new Error(queued?.error || 'The image could not be sent to the sidebar.');
	} catch (error) {
		console.error(`[Luna Capture] delivery-failed | requestId=${requestId} | message=${error.message}`);
		removeError();
		trigger_error(error.message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
		requestId = '';
		resetSelection();
	}
});

chrome.storage.onChanged.addListener((changes, areaName) => {
	if (areaName !== 'session' || !requestId) return;
	const resultKey = `luna-result-${requestId}`;
	const result = changes[resultKey]?.newValue;
	if (!result) return;
	if (result.success) {
		chrome.storage.session.remove(resultKey).then(() => window.close(), error => {
			removeError();
			trigger_error(error.message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
			console.error(`[Luna Capture] result-cleanup-failed | requestId=${requestId} | message=${error.message}`);
		});
	} else {
		removeError();
		trigger_error(result.error.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
		console.error(`[Luna Capture] insertion-failed | requestId=${requestId} | message=${result.error}`);
	}
});

document.addEventListener('keydown', event => {
	if (event.key === 'Escape') window.close();
});

(async () => {
	try {
		const captureKey = new URLSearchParams(location.search).get('capture');
		if (!captureKey?.startsWith('luna-capture-')) throw new Error('Missing screenshot.');
		const stored = await chrome.storage.session.get(captureKey);
		await chrome.storage.session.remove(captureKey);
		if (!stored[captureKey]) throw new Error('Screenshot is no longer available.');
		const browserWindow = await chrome.windows.getCurrent();
		if (stored[captureKey].windowId !== browserWindow.id) throw new Error('Open Capture in the original browser window.');
		screenshot.src = stored[captureKey].imageData;
		await screenshot.decode();
		captureArea.hidden = false;
		trigger_notice('Select an area for capture.');
		fitImage();
	} catch (error) {
		console.error(`[Luna Capture] image-load-failed | message=${error.message}`);
		trigger_error(error.message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
	}
})();
