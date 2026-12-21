const SIDEBAR_VERSION_STORAGE_KEY = '.skia/last-seen-sidebar-version.txt';

if ('serviceWorker' in navigator) {
	navigator.serviceWorker.addEventListener('message', (event) => {
		if (event.data?.type !== 'PWA_CACHE_UPDATED') return;

		const name = String(event.data.name || '').trim();
		const version = String(event.data.version || '').trim();
		if (!version) return;
		const message = name
			? name + ' updated to version ' + version
			: 'Updated to version ' + version;
		const escapedMessage = message.replace(/[&<>"']/g, (character) => ({
			'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
		})[character]);

		window.dispatchEvent(new CustomEvent('extension-updated', {
			detail: { version }
		}));
		trigger_correct(escapedMessage);
	});
}

window.addEventListener('load', async () => {
	try {
		let extensionInfo = null;

		if (window.location.protocol === 'chrome-extension:' && window.chrome?.runtime?.getManifest) {
			const manifest = chrome.runtime.getManifest();
			extensionInfo = {
				name: String(manifest.name || manifest.short_name || '').trim(),
				version: String(manifest.version || '').trim()
			};
		} else {
			return;
		}

		if (!extensionInfo?.version) {
			return;
		}

		const previousVersion = String(await getStorageData(SIDEBAR_VERSION_STORAGE_KEY) || '').trim();
		if (!previousVersion) {
			await setStorageData(SIDEBAR_VERSION_STORAGE_KEY, extensionInfo.version);
			return;
		}

		if (previousVersion === extensionInfo.version) {
			return;
		}

		const message = extensionInfo.name
			? extensionInfo.name + ' updated to version ' + extensionInfo.version
			: 'Updated to version ' + extensionInfo.version;
		const escapedMessage = message.replace(/[&<>"']/g, (character) => ({
			'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
		})[character]);

		window.dispatchEvent(new CustomEvent('extension-updated', {
			detail: {
				previousVersion,
				version: extensionInfo.version
			}
		}));
		trigger_correct(escapedMessage);
		await setStorageData(SIDEBAR_VERSION_STORAGE_KEY, extensionInfo.version);
	} catch (error) {
		console.warn(`[Sidebar Version] Notification failed. error=${error?.message || String(error)}`);
	}
}, { once: true });
