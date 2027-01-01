let removeBackgroundWorker = null;
let removeBackgroundWorkerReady = false;
let removeBackgroundRequestCounter = 0;

async function ensureRemoveBackgroundWorker() {
	if (removeBackgroundWorker) {
		return removeBackgroundWorker;
	}

	removeBackgroundWorker = window.createLunaWorker('worker.xnv.4.min.js');
	removeBackgroundWorker.addEventListener('error', function (event) {
		removeBackgroundWorkerReady = false;
		console.error(`[remove-bg] worker-error | message=${event?.message || 'Unknown worker startup error'} | filename=${event?.filename || 'unknown'} | line=${event?.lineno || 'unknown'} | column=${event?.colno || 'unknown'}`);
	});
	return removeBackgroundWorker;
}

let backgroundWorkerBusy = false;
function runRemoveBackground(imageDataUrl, requestId, onProgress, signal) {
	if (backgroundWorkerBusy) return Promise.reject(new Error('Remove Background is already running.'));
	backgroundWorkerBusy = true;
	return new Promise((resolve, reject) => {
		(async () => {
			const worker = await ensureRemoveBackgroundWorker();
			signal?.throwIfAborted();

			const handleMessage = async function (event) {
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
					removeBackgroundWorkerReady = true;
					console.log(`[remove-bg #${requestId}] worker-ready | device=${payload.device || 'unknown'} | dtype=${payload.dtype || 'unknown'} | adapter=${JSON.stringify(payload.adapterInfo || null)}`);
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
					onProgress(label);
					return;
				}

				if (payload.type === 'loaded') {
					removeBackgroundWorkerReady = true;
					onProgress('Processing...');
					console.log(`[remove-bg #${requestId}] model-loaded | device=${payload.device || 'unknown'} | dtype=${payload.dtype || 'unknown'} | adapter=${JSON.stringify(payload.adapterInfo || null)} | loadDurationMs=${payload.pipelineLoadDurationMs ?? 'unknown'}`);
					return;
				}

				if (payload.type === 'remove-background-result') {
					try {
						const resultBlob = payload.blob || (payload.resultDataUrl
							? await fetch(payload.resultDataUrl).then((response) => response.blob())
							: null);
						resolve(resultBlob);
					} catch (error) {
						reject(error);
					} finally {
						cleanup();
						if (window.desktopPlatform === 'linux' && removeBackgroundWorker === worker) {
							worker.terminate();
							removeBackgroundWorker = null;
							removeBackgroundWorkerReady = false;
						}
					}
					return;
				}

				if (payload.type === 'error') {
					console.error(`[remove-bg #${requestId}] worker-error | message=${payload.message || 'Background removal failed'} | stack=${payload.stack || 'none'} | device=${payload.device || 'unknown'} | model=${payload.model || 'unknown'} | task=${payload.task || 'unknown'}`);
					cleanup();
					worker.terminate();
					removeBackgroundWorker = null;
					removeBackgroundWorkerReady = false;
					reject(new Error(payload.message || 'Background removal failed'));
				}
			};

			const handleError = function (event) {
				cleanup();
				worker.terminate();
				removeBackgroundWorker = null;
				removeBackgroundWorkerReady = false;
				const location = event.filename ? ` | ${event.filename}:${event.lineno}:${event.colno}` : '';
				reject(new Error(`${event.message || 'Remove Background worker failed without an error message'}${location}`));
			};

			const cleanup = function () {
				signal?.removeEventListener('abort', cancel);
				worker.removeEventListener('message', handleMessage);
				worker.removeEventListener('error', handleError);
			};

			worker.addEventListener('message', handleMessage);
			function cancel() {
				cleanup();
				worker.terminate();
				removeBackgroundWorker = null;
				removeBackgroundWorkerReady = false;
				reject(signal.reason);
			}
			signal?.addEventListener('abort', cancel, {once:true});
			worker.addEventListener('error', handleError);

			worker.postMessage({
				type: 'remove-background',
				requestId,
				imageDataUrl,
				options: {}
			});
		})().catch((error) => {
			reject(error);
		});
	}).finally(() => { backgroundWorkerBusy = false; });
}

window.imageExceedsTransparencyThreshold = async function (source) {
	const bitmap = await createImageBitmap(source);
	try {
		const strip = document.createElement('canvas');
		strip.width = bitmap.width;
		strip.height = Math.min(64, bitmap.height);
		const ctx = strip.getContext('2d', {willReadFrequently:true});
		ctx.globalCompositeOperation = 'copy';
		const limit = bitmap.width * bitmap.height / 20;
		let transparent = 0;
		for (let y = 0; y < bitmap.height; y += strip.height) {
			const height = Math.min(strip.height, bitmap.height - y);
			ctx.drawImage(bitmap,0,y,bitmap.width,height,0,0,bitmap.width,height);
			const pixels = ctx.getImageData(0,0,bitmap.width,height).data;
			for (let i = 3; i < pixels.length; i += 4) {
				if (pixels[i] < 255 && ++transparent > limit) return true;
			}
		}
		return false;
	} finally { bitmap.close(); }
};

window.removeBulkImageBackground = async function (savedImage, onProgress, signal) {
	if (backgroundWorkerBusy) throw new Error('Another image operation is running.');
	const input = await new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(savedImage);
	});
	signal?.throwIfAborted();
	return runRemoveBackground(input, ++removeBackgroundRequestCounter, onProgress, signal);
};
