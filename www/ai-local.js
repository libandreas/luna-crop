const root = new URL('../', import.meta.url);

export const ai = {
	source: 'local',
	modulePath: new URL('wasm/ort.bundle.min.mjs', root).href,
	wasmPath: new URL('wasm/', root).href,
	loadRuntime: () => import('../wasm/ort.bundle.min.mjs'),

	modelUrl(id, file) {
		return new URL(`models-v3/${id}/${file}`, root).href;
	},

	loadModel(url) {
		return fetch(url);
	},

	configureTransformers(env) {
		env.allowLocalModels = true;
		env.allowRemoteModels = false;
		env.localModelPath = new URL('models-v3/', root).href;
		env.backends.onnx.wasm.wasmPaths = new URL('transformers-wasm/', root).href;
	}
};
