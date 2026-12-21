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

const MSG_MANAGER_USAGE_LIMIT = 10; // 10 δωρεάν χρήσεις ανά 48 ώρες.
const MSG_MANAGER_USAGE_SIDEBAR = false;
const MSG_MANAGER_LICENSE_SECTION = undefined;
const MSG_MANAGER_RESET = 2 * 24 * 60 * 60 * 1000;
const MSG_MANAGER_REVIEW_PROMPT_FIRST_THRESHOLD = 2;
const MSG_MANAGER_REVIEW_PROMPT_SECOND_THRESHOLD = 5;
const MSG_MANAGER_REVIEW_PROMPT_THIRD_THRESHOLD = 10;
const MSG_MANAGER_REVIEW_PROMPT_FOURTH_THRESHOLD = 30;

// Temporary preview of the usage limit screen in the app.
/*
window.addEventListener('load', async () => {
	if (typeof openUsageLimitScreen !== 'function') return;
	openUsageLimitScreen(await requestAppUsage());
}, { once: true });
*/





