let uiZoomFactor = 1;

document.addEventListener('DOMContentLoaded', () => {
	const installAppButton = document.getElementById('install-app');
	if (!installAppButton) return;
	let pendingInstallPrompt = null;
	const label = installAppButton.querySelector('.install-app-label');
	if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true) label.textContent = 'Installed';

	window.addEventListener('beforeinstallprompt', event => {
		event.preventDefault();
		pendingInstallPrompt = event;
		label.textContent = 'Install App';
		installAppButton.disabled = false;
	});

	installAppButton.addEventListener('click', async () => {
		if (!pendingInstallPrompt) return;
		const installPrompt = pendingInstallPrompt;
		pendingInstallPrompt = null;
		installAppButton.disabled = true;
		label.textContent = 'Please wait...';
		try {
			await installPrompt.prompt();
			await installPrompt.userChoice;
		} catch (error) {
			console.warn(`Unable to open the installation prompt: ${error.message}`);
		} finally {
			if (label.textContent === 'Please wait...') label.textContent = 'Install App';
		}
	});

	window.addEventListener('appinstalled', () => {
		pendingInstallPrompt = null;
		installAppButton.disabled = true;
		label.textContent = 'Installed';
		const menu = document.getElementById('nav');
		if (menu && menu.classList.contains('open')) {
			setTimeout(() => {
				if (menu.classList.contains('open')) document.getElementById('menux')?.click();
			}, 1000);
		}
	});
});



(() => {
	const zoomOut = document.getElementById('ui-zoom-out');
	const zoomIn = document.getElementById('ui-zoom-in');
	const zoomValue = document.getElementById('ui-zoom-value');
	let percentage = 100;

	function applyZoom() {
		uiZoomFactor = percentage / 100;
		document.documentElement.style.setProperty('--ui-zoom', String(uiZoomFactor));
		document.documentElement.toggleAttribute('data-ui-zoom', percentage !== 100);
		zoomValue.value = `${percentage}%`;
		zoomOut.disabled = percentage === 50;
		zoomIn.disabled = percentage === 150;
		requestAnimationFrame(() => {
			window.dispatchEvent(new Event('resize'));
		});
	}

	try {
		const savedPercentage = Number(localStorage.getItem('ceres-ui-zoom'));
		if (savedPercentage >= 50 && savedPercentage <= 150 && savedPercentage % 10 === 0) {
			percentage = savedPercentage;
		}
	} catch (error) {
		console.warn(`[UI Zoom] Could not restore zoom: ${error.message}`);
	}
	applyZoom();

	for (const [button, step] of [[zoomOut, -10], [zoomIn, 10]]) {
		button.addEventListener('click', () => {
			const previousPercentage = percentage;
			percentage = Math.min(150, Math.max(50, percentage + step));
			applyZoom();
			zoomOut.disabled = true;
			zoomIn.disabled = true;
			try {
				localStorage.setItem('ceres-ui-zoom', String(percentage));
			} catch (error) {
				percentage = previousPercentage;
				applyZoom();
				trigger_error(`Could not save UI zoom: ${error.message}`);
			} finally {
				zoomOut.disabled = percentage === 50;
				zoomIn.disabled = percentage === 150;
			}
		});
	}
})();

function isPanelOpen(panel) {
	return !!panel && (panel.style.display === 'block' || panel.classList.contains('open'));
}

let pageScrollBeforePanel = 0;

function closeMenuPanelUI() {
	close_menu_new();
	document.getElementById('nav').classList.remove('open');
	document.getElementById('menud').setAttribute('aria-expanded', 'false');
}

window.addEventListener('load', () => {
	const menuButton = document.getElementById('menud');
	const closeButton = document.getElementById('menux');
	const menu = document.getElementById('nav');
	menuButton.addEventListener('click', () => {
		closeSettingsPanelUI();
		open_menu_new();
		menu.classList.add('open');
		menuButton.setAttribute('aria-expanded', 'true');
		closeButton.focus({ preventScroll: true });
	});
	closeButton.addEventListener('click', () => {
		closeMenuPanelUI();
		menuButton.focus({ preventScroll: true });
	});
	document.getElementById('mobile-block').addEventListener('click', () => {
		closeMenuPanelUI();
		menuButton.focus({ preventScroll: true });
	});
	document.getElementById('top-bar').addEventListener('click', event => {
		if (!event.target.closest('#menud, #menux')) closeMenuPanelUI();
	});
	document.addEventListener('keydown', event => {
		if (event.key === 'Escape' && isPanelOpen(menu)) {
			closeMenuPanelUI();
			menuButton.focus({ preventScroll: true });
		}
	});
});

function closeSettingsPanelUI() {
	const settingsDiv = document.getElementById('settingsdiv');
	const settingsButton = document.getElementById('settings-button');

	if (!settingsDiv || !isPanelOpen(settingsDiv)) {
		return false;
	}

	settingsDiv.style.display = 'none';
	settingsDiv.classList.remove('open');
	console.log('[ImageEditorView] panel-close | panel=settings');
	if (settingsButton) {
		settingsButton.innerHTML = '⚙️ <span class="desktop">Settings</span>';
	}
	window.scrollTo({ top: pageScrollBeforePanel, behavior: 'instant' });
	return true;
}

function openSettingsPanelUI() {
	const settingsDiv = document.getElementById('settingsdiv');
	const settingsButton = document.getElementById('settings-button');

	if (!settingsDiv || !settingsButton) {
		return false;
	}

	if (isPanelOpen(settingsDiv)) return true;
	pageScrollBeforePanel = window.scrollY;
	closeMenuPanelUI();

	settingsDiv.style.display = 'block';
	settingsDiv.classList.add('open');
	console.log('[ImageEditorView] panel-open | panel=settings');
	const closeLabel = '❌ <span class="desktop">Close</span>';
	settingsButton.innerHTML = closeLabel;
	window.scrollTo({ top: 0, behavior: 'instant' });
	return true;
}

function showLastOpenedScreen(screenId) {
	// The project now has one screen. This function remains only for existing canvas calls.
	if (screenId !== 'canvas') {
		return false;
	}

	const canvasDiv = document.getElementById('canvasdiv');
	if (!canvasDiv) {
		return false;
	}

	canvasDiv.style.display = 'block';
	canvasDiv.classList.add('open');
	return true;
}

function applyRuntimeVisibility() {
	const isVsCode = typeof window.acquireVsCodeApi === 'function';
	const isChromeExtension = !!(window.chrome && chrome.runtime && chrome.runtime.id);
	const isDesktop = typeof window.desktopNextImage === 'function';
	const protocol = String(window.location.protocol || '').toLowerCase();
	const isBrowser = !isVsCode && ['http:', 'https:', 'file:'].includes(protocol);

	document.querySelectorAll('.not-in-vscode').forEach((element) => {
		element.style.display = isVsCode ? 'none' : '';
	});
	document.querySelectorAll('.not-in-chrome-extension').forEach((element) => {
		element.style.display = isChromeExtension ? 'none' : '';
	});
	document.querySelectorAll('.not-in-desktop').forEach((element) => {
		element.style.display = isDesktop ? 'none' : '';
	});
	document.querySelectorAll('.not-in-browser').forEach((element) => {
		element.style.display = isBrowser ? 'none' : '';
	});
	document.querySelectorAll('.only-in-browser').forEach((element) => {
		element.style.display = isBrowser ? '' : 'none';
	});
}

function updateFileSystemVisibility() {
	const hasFileSystemAccess = Boolean(window.persistentDirectoryHandle && window.persistentDirectoryPermissionGranted);

	document.querySelectorAll('.only-on-fs-access').forEach((element) => {
		element.style.display = hasFileSystemAccess ? '' : 'none';
	});
	console.log(`[ImageEditorView] filesystem-access | available=${hasFileSystemAccess} | directory=${window.persistentDirectoryHandle?.name || 'none'}`);
}

window.openSettingsPanelUI = openSettingsPanelUI;
window.closeSettingsPanelUI = closeSettingsPanelUI;
window.showLastOpenedScreen = showLastOpenedScreen;

async function formerUpdateSpa() {
	try {
		const response = await fetch('https://libandreas.github.io/luna-crop/www/index.html', {
			method: 'GET',
			cache: 'no-store'
		});
		if (!response.ok) {
			throw new Error(`HTTP ${response.status} ${response.statusText}`);
		}

		const html = await response.text();
		const newDoc = new DOMParser().parseFromString(html, 'text/html');
		const currentMessage = document.querySelector('#image-placeholder .placeholder-content p');
		const newMessage = newDoc.querySelector('#image-placeholder .placeholder-content p');
		if (!currentMessage || !newMessage) {
			throw new Error('Canvas placeholder message not found.');
		}

		currentMessage.dataset.defaultMessage = newMessage.textContent.trim();
		if (!document.getElementById('image-placeholder').classList.contains('is-loading')) {
			currentMessage.textContent = currentMessage.dataset.defaultMessage;
		}
	} catch (error) {
		console.error(`[ImageEditorView] Failed to update canvas message: ${error.message}`);
	}
}

window.addEventListener('load', () => {
	formerUpdateSpa();
	const settingsButton = document.getElementById('settings-button');

	showLastOpenedScreen('canvas');
	applyRuntimeVisibility();
	updateFileSystemVisibility();
	console.log(`[ImageEditorView] ready | openTarget=${new URLSearchParams(window.location.search).get('open') || 'canvas'}`);

	settingsButton.addEventListener('click', event => {
		event.preventDefault();
		if (!closeSettingsPanelUI()) openSettingsPanelUI();
	});


	document.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			closeSettingsPanelUI();
		}
	});

	const openTarget = new URLSearchParams(window.location.search).get('open');
	if (openTarget === 'settings') {
		openSettingsPanelUI();
		const url = new URL(window.location.href);
		url.searchParams.delete('open');
		window.history.replaceState({}, '', url.toString());
	}
});

document.addEventListener('filesystem-access-granted', updateFileSystemVisibility);
document.addEventListener('filesystem-access-revoked', updateFileSystemVisibility);

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
	chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
		if (message.type !== 'OPEN_SETTINGS') {
			return false;
		}

		const opened = openSettingsPanelUI();
		sendResponse({
			success: opened,
			message: opened ? 'Settings opened' : 'Settings elements not found'
		});
		return false;
	});
}
