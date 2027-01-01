// Emulate the VS Code webview API inside JetBrains so the shared proxy can run unchanged.
(function () {
	if (typeof window.acquireVsCodeApi === 'function') {
		return;
	}

	const href = decodeURIComponent(String(window.location.href || '')).replace(/\\/g, '/').toLowerCase();
	if (!href.includes('jetbrains') && !href.includes('jetbrain')) {
		return;
	}
	window.isJetBrainsWebview = true;
	// Route shared-server requests to the project that owns this JetBrains webview.
	const hostWindow = new URL(window.location.href).searchParams.get('ceresWindow');
	if (hostWindow) {
		const hostFetch = window.fetch.bind(window);
		window.fetch = (input, options = {}) => {
			const url = new URL(input instanceof Request ? input.url : input, window.location.href);
			if (url.origin !== APP_HOST_ORIGIN || !/^\/(fs(?:\/|$)|audio\/|stdio\/)/.test(url.pathname)) return hostFetch(input, options);
			const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined));
			headers.set('X-Ceres-Window', hostWindow);
			return hostFetch(input, { ...options, headers });
		};
	}

	const stateStorageKey = `luna.vscodeApiState.${window.location.pathname || 'jetbrains'}`;
	const pendingMessages = [];
	let flushTimer = null;
	const vscodeApi = {
		postMessage(message) {
			const transport = window.jbhost && typeof window.jbhost.postMessage === 'function'
				? window.jbhost.postMessage.bind(window.jbhost)
				: null;
			if (transport) {
				transport(message);
				return;
			}

			pendingMessages.push(message);
			if (!flushTimer) {
				flushTimer = setInterval(() => {
					const activeTransport = window.jbhost && typeof window.jbhost.postMessage === 'function'
						? window.jbhost.postMessage.bind(window.jbhost)
						: null;
					if (!activeTransport) {
						return;
					}

					while (pendingMessages.length > 0) {
						activeTransport(pendingMessages.shift());
					}

					clearInterval(flushTimer);
					flushTimer = null;
				}, 50);
			}
		},
		setState(state) {
			try {
				if (state === undefined) {
					localStorage.removeItem(stateStorageKey);
					return undefined;
				}

				const clonedState = JSON.parse(JSON.stringify(state));
				localStorage.setItem(stateStorageKey, JSON.stringify(clonedState));
				return clonedState;
			} catch (error) {
				console.error('[VSCode Proxy] Failed to write emulated VS Code state:', error);
				return state;
			}
		},
		getState() {
			try {
				const rawState = localStorage.getItem(stateStorageKey);
				return rawState ? JSON.parse(rawState) : undefined;
			} catch (error) {
				console.error('[VSCode Proxy] Failed to read emulated VS Code state:', error);
				return undefined;
			}
		}
	};

	window.acquireVsCodeApi = () => vscodeApi;
	window.vscode = window.vscode || vscodeApi;
})();

const hasVsCodeWebviewApi = typeof window.acquireVsCodeApi === 'function';

if (hasVsCodeWebviewApi && !window.vscode) {
	window.vscode = window.acquireVsCodeApi();
}

if (typeof window.vscode?.postMessage === 'function') {
	window.applicationSettingsBridge = window.vscode;
}


// Only IDE webviews request automatic access. Browser clients keep using the picker.
if (hasVsCodeWebviewApi) {
	const projectAccess = new Promise(resolve => {
		const requestId = crypto.randomUUID();
		const timer = setTimeout(() => {
			window.removeEventListener('message', receive);
			resolve({ error: 'The IDE project access request timed out.' });
		}, 15000);
		function receive(event) {
			const result = event.data;
			if (result?.type !== 'ide-project-access-response' || result.requestId !== requestId) return;
			clearTimeout(timer);
			window.removeEventListener('message', receive);
			resolve(result);
		}
		window.addEventListener('message', receive);
		window.vscode.postMessage({
			type: 'ide-project-access-request',
			requestId,
			origin: window.location.origin
		});
	});

	window.addEventListener('load', async () => {
		try {
			const result = await projectAccess;
			if (result.error) throw new Error(result.error);
			if (result.serverReused === true) trigger_notice('Computer access is already running in another host window. Reusing the existing connection.');
			if (!result.directory) return;
			await window.folderAccessRecoveryPromise;
			const handle = new window.FileSystemDirectoryHandle(result.directory.name, result.directory.path);
			if (await handle.queryPermission() !== 'granted') throw new Error('The host did not grant project access.');
			await window.activateDirectoryHandle(handle);
		} catch (error) {
			console.error('[IDE Project] automatic access failed | error=' + error.message);
			trigger_error(error.message);
		}
	}, { once: true });
}
