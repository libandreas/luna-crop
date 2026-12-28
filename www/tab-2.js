const APP_HOST_PORT = 3211;
const APP_HOST_ORIGIN = `http://127.0.0.1:${APP_HOST_PORT}`;
const MSG_MANAGER_APP_NAME = 'Luna Crop';
const APP_MARKETPLACE_PURCHASE_URL = 'https://andreaspa.gumroad.com/l/luna';
const APP_GUMROAD_PRODUCT_IDS = ['HgrbnZxA7C_fnhkOgQJhiQ=='];
const APP_MARKETPLACE_REVIEW_URL = 'https://chromewebstore.google.com/detail/luna-crop-remove-backgrou/lndmmpakfadenhkcmhdlgnmcilogkepg?authuser=0';
const APP_MARKETPLACE_REVIEW_URL_VSCODE = `command:extension.open?${encodeURIComponent(JSON.stringify(['pa-andreas.luna-image-tools']))}`;	
const APP_MARKETPLACE_REVIEW_URL_JB = 'https://plugins.jetbrains.com/plugin/33049-luna-crop--remove-background/edit';
const APP_MARKETPLACE_REVIEW_URL_COMPUTER = typeof window.openInDefaultBrowser === 'function'
	? 'https://apps.microsoft.com/detail/9PJ4VB0J890K'
	: APP_MARKETPLACE_REVIEW_URL;
const APP_MICROSOFT_STORE_URL = 'https://apps.microsoft.com/detail/9PJ4VB0J890K';
const APP_MARKETPLACE_SHARE_URL = 'https://chromewebstore.google.com/detail/luna-crop-remove-backgrou/lndmmpakfadenhkcmhdlgnmcilogkepg';

const MSG_MANAGER_TRIAL_DAYS = 14;
const MSG_MANAGER_TRIAL_APP_NAME = MSG_MANAGER_APP_NAME;
const MSG_MANAGER_REVIEW_PROMPT_FIRST_THRESHOLD = 2;
const MSG_MANAGER_REVIEW_PROMPT_SECOND_THRESHOLD = 5;
const MSG_MANAGER_REVIEW_PROMPT_THIRD_THRESHOLD = 10;
const MSG_MANAGER_REVIEW_PROMPT_FOURTH_THRESHOLD = 30;

document.addEventListener('DOMContentLoaded', async () => {
	const screen = document.getElementById('trial-license-screen');
	if (screen) {
		// Temporary trial expiration preview. Comment out this listener to disable it.
		window.addEventListener('load', () => {
			setTimeout(() => {
				document.getElementById('trial-license-title').textContent = 'The free trial period has ended.';
				screen.hidden = false;
				closeButton.focus();
			}, 2000);
		}, { once: true });

		const closeButton = document.getElementById('close-trial-license');
		// screen.querySelector('[data-usage-purchase-link]').href = APP_MARKETPLACE_PURCHASE_URL;
		closeButton.addEventListener('click', () => { screen.hidden = true; });
		screen.addEventListener('keydown', event => {
			if (event.key === 'Escape') closeButton.click();
		});
		screen.querySelector('[data-usage-submit-license]').addEventListener('click', () => {
			screen.hidden = true;
			openSettingsPanelUI();
			document.getElementById('license-key-input').focus();
		});
		document.addEventListener('license-status-changed', event => {
			if (event.detail.licensed) screen.hidden = true;
		});
	}
	if (!screen && !document.querySelector('.bulk-page')) return;
	setInterval(refreshActiveLicenseIfNeeded, trialDayMs);
	try {
		await initStorage();
		await navigator.locks.request(trialStorageKey, async () => {
			const raw = String(await getStorageData(trialStorageKey) || '').trimEnd();
			if (parseMsgManagerTextRecord(raw).trialStartedAt != null) return;
			const startedAt = Date.now();
			await setStorageData(trialStorageKey, (raw ? raw + '\n' : '') + 'trialStartedAt=' + startedAt);
			updateTrialStatus(startedAt);
		});
	} catch (error) {
		trigger_error(error.message);
	}
}, { once: true });





