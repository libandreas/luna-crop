const MSG_MANAGER_NEWS_NOTIFICATION_STORAGE_KEY = '.skia/last-seen-news-notification.txt';
const MSG_MANAGER_REMOTE_VERSIONS_URL = 'https://ceres-assistant.com/versions.php';

function parseRemoteVersionsPayload(rawText) {
	const trimmedText = String(rawText || '').trim();
	if (!trimmedText) {
		return null;
	}

	try {
		return JSON.parse(trimmedText);
	} catch (error) {
		const firstBraceIndex = trimmedText.indexOf('{');
		const lastBraceIndex = trimmedText.lastIndexOf('}');
		if (firstBraceIndex === -1 || lastBraceIndex <= firstBraceIndex) {
			return null;
		}

		try {
			return JSON.parse(trimmedText.slice(firstBraceIndex, lastBraceIndex + 1));
		} catch (nestedError) {
			return null;
		}
	}
}

function normalizeVersionValue(versionValue) {
	return String(versionValue == null ? '' : versionValue).trim();
}

function normalizeRemoteMessageValue(messageValue) {
	return typeof messageValue === 'string' ? messageValue.trim() : '';
}

function normalizeNewsNotificationEntry(entry) {
	if (entry == null) {
		return { id: '', message: '' };
	}

	if (typeof entry === 'string' || typeof entry === 'number') {
		const message = normalizeRemoteMessageValue(entry);
		return {
			id: message,
			message
		};
	}

	if (typeof entry === 'object' && !Array.isArray(entry)) {
		const message = normalizeRemoteMessageValue(entry.message || entry.msg || entry.html || entry.text || entry.notification);
		return {
			id: normalizeVersionValue(entry.id || entry.key || entry.slug || entry.date || message),
			message
		};
	}

	return { id: '', message: '' };
}

function getLatestNewsNotification(remotePayload) {
	if (!remotePayload || typeof remotePayload !== 'object') {
		return { id: '', message: '' };
	}

	const notifications = (
		Array.isArray(remotePayload.newsNotification)
			? remotePayload.newsNotification
			: (Array.isArray(remotePayload.newsNotifications) ? remotePayload.newsNotifications : [])
	);
	for (const entry of notifications) {
		const normalizedEntry = normalizeNewsNotificationEntry(entry);
		if (normalizedEntry.id && normalizedEntry.message) {
			return normalizedEntry;
		}
	}

	return { id: '', message: '' };
}

async function checkRemoteVersionOnWindowLoad() {
	try {
		let installedVersion;
		let updateUrl = '';
		if (location.protocol === 'chrome-extension:') {
			installedVersion = chrome.runtime.getManifest().version;
			updateUrl = APP_MARKETPLACE_REVIEW_URL;
		} else {
			installedVersion = window.APP_EXTENSION_VERSION;
			if (!installedVersion) return;
			if (/Windows/i.test(navigator.userAgent)) {
				updateUrl = 'https://apps.microsoft.com/detail/9P7015R6PRW9';
			}
		}

		const numericVersion = /^\d+(?:\.\d+)*$/;
		if (!numericVersion.test(installedVersion)) return;
		const response = await fetch(window.appVersionManifestUrl || 'https://ceres-assistant.com/manifest-3.webmanifest', {
			cache: 'no-store',
			signal: AbortSignal.timeout(10000)
		});
		if (!response.ok) return;
		const { version } = await response.json();
		if (typeof version !== 'string' || !numericVersion.test(version)) return;

		const installed = installedVersion.split('.').map(Number);
		const available = version.split('.').map(Number);
		for (let index = 0; index < Math.max(installed.length, available.length); index++) {
			const difference = (available[index] || 0) - (installed[index] || 0);
			if (difference === 0) continue;
			if (difference > 0) {
				const link = updateUrl ? ` <a href="${updateUrl}" target="_blank" rel="noopener noreferrer">Update</a>` : '';
				trigger_notice(`Version ${version} is available.${link}`);
			}
			return;
		}
	} catch {
		return;
	}
}

async function checkRemoteNewsNotificationOnWindowLoad() {
	try {
		const response = await fetch(MSG_MANAGER_REMOTE_VERSIONS_URL, {
			cache: 'no-store'
		});
		if (!response.ok) {
			throw new Error(`News notification request failed with HTTP ${response.status}`);
		}

		const remotePayload = parseRemoteVersionsPayload(await response.text());
		const seenNotificationIds = new Set();
		try {
			const storedValue = await getStorageData(MSG_MANAGER_NEWS_NOTIFICATION_STORAGE_KEY);
			if (storedValue) {
				const parsedRecord = parseMsgManagerTextRecord(storedValue);
				String(parsedRecord.ids || '')
					.split(',')
					.map(normalizeVersionValue)
					.filter(Boolean)
					.forEach(id => seenNotificationIds.add(id));

				const previousNotificationId = normalizeVersionValue(parsedRecord.id || '');
				if (previousNotificationId) {
					seenNotificationIds.add(previousNotificationId);
				}
			}
		} catch {
		}

		const newsNotification = getLatestNewsNotification(remotePayload);
		if (!newsNotification.id || !newsNotification.message) {
			return;
		}
		if (seenNotificationIds.has(newsNotification.id)) {
			return;
		}

		trigger_correct_permanent(newsNotification.message);
		seenNotificationIds.add(newsNotification.id);

		try {
			await setStorageData(MSG_MANAGER_NEWS_NOTIFICATION_STORAGE_KEY, serializeMsgManagerTextRecord({
				id: newsNotification.id,
				ids: Array.from(seenNotificationIds).join(',')
			}));
		} catch {
		}
	} catch {
		return;
	}
}

window.addEventListener('load', () => {
	checkRemoteVersionOnWindowLoad();
	checkRemoteNewsNotificationOnWindowLoad();
}, { once: true });
