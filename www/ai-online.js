import { ai as local } from './ai-local.js';

const modelFetch = self.fetch.bind(self);
const wasmPath = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.1/dist/';
const modulePath = wasmPath + 'ort.bundle.min.mjs';
const modelHost = 'https://huggingface.co/';

async function loadResource(url, progress, options) {
	let cache = null;
	if ('caches' in self) {
		try { cache = await caches.open('luna-image-models-v2'); }
		catch (error) {
			if (!['SecurityError', 'NotSupportedError'].includes(error.name)) throw error;
			console.log(`[Models] cache-unavailable | reason=${error.message}`);
		}
	}
	const cached = cache ? await cache.match(url) : null;
	const downloading = !cached;
	progress({ status: downloading ? 'downloading' : 'loading', percentage: null });
	const response = cached || await modelFetch(url, options);
	if (!response.ok) return response;
	const total = Number(response.headers.get('content-length')) || 0;
	let buffer;
	if (downloading && response.body) {
		const reader = response.body.getReader();
		const chunks = [];
		let received = 0;
		let lastPercentage = -1;
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
			received += value.byteLength;
			const percentage = total ? Math.min(100, Math.floor(received / total * 100)) : null;
			if (percentage !== lastPercentage) {
				lastPercentage = percentage;
				progress({ status: 'downloading', percentage });
			}
		}
		const bytes = new Uint8Array(received);
		let offset = 0;
		for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
		buffer = bytes.buffer;
	} else buffer = await response.arrayBuffer();
	const headers = new Headers(response.headers);
	headers.delete('content-encoding');
	headers.set('content-length', String(buffer.byteLength));
	const loaded = new Response(buffer, { status: response.status, statusText: response.statusText, headers });
	if (cache && downloading) {
		try { await cache.put(url, loaded.clone()); }
		catch (error) {
			if (!['QuotaExceededError', 'SecurityError', 'NotSupportedError'].includes(error.name)) throw error;
			console.log(`[Models] cache-write-unavailable | url=${url} | reason=${error.message}`);
		}
	}
	progress({ status: 'loading', percentage: null });
	return loaded;
}

export const ai = self.name ? local : {
	source: 'remote',
	modulePath,
	wasmPath,
	loadRuntime: () => import(modulePath),

	modelUrl(id, file) {
		return `${modelHost}${id}/resolve/main/${file}`;
	},

	loadModel: loadResource,

	configureTransformers(env, onProgress) {
		env.allowLocalModels = false;
		env.allowRemoteModels = true;
		env.backends.onnx.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${env.version}/dist/`;
		self.fetch = (resource, options) => {
			const url = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url;
			if (!url.startsWith(modelHost)) return modelFetch(resource, options);
			return loadResource(url, progress => onProgress(progress, url), options);
		};
	}
};
