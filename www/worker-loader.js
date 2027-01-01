(() => {
	const scriptUrl = document.currentScript.src;
	const useLocalAssets = location.protocol === 'chrome-extension:' ||
		['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ||
		typeof window.acquireVsCodeApi === 'function';
	// Pass the asset root through the worker name, including for Blob workers.
	const localAssetsUrl = useLocalAssets ? new URL('../', scriptUrl).href : '';

	window.createLunaWorker = function (filename, type = 'module') {
		const workerUrl = new URL(filename, scriptUrl);
		if (workerUrl.origin === location.origin) return new Worker(workerUrl, { type, name: localAssetsUrl });

		// VS Code serves extension resources from a separate webview origin.
		const entry = new Blob([`import ${JSON.stringify(workerUrl.href)};`], { type: 'text/javascript' });
		const url = URL.createObjectURL(entry);
		try {
			return new Worker(url, { type: 'module', name: localAssetsUrl });
		} finally {
			URL.revokeObjectURL(url);
		}
	};
})();
