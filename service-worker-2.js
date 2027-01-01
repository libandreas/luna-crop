const uninstallFeedbackUrl = 'https://ceres-assistant.com/web/contact.php?source=browser-uninstall';

chrome.runtime.setUninstallURL(uninstallFeedbackUrl).catch((error) => {
	console.error(`[Service Worker] Failed to set uninstall URL: ${error?.message || error}`);
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => {
	console.error(`[Service Worker] Failed to configure the side panel: ${error?.message || error}`);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	if (sender.id !== chrome.runtime.id) return false;
	if (message.type === 'LUNA_CAPTURE_RESULT') {
		chrome.storage.session.set({ [`luna-result-${message.requestId}`]: {
			success: message.success, error: message.error || ''
		} }).then(() => sendResponse({ success: true }), error => sendResponse({ success: false, error: error.message }));
		return true;
	}
	if (message.type !== 'OPEN_LUNA_SIDEBAR' && message.type !== 'QUEUE_LUNA_CAPTURE') return false;
	if (!sender.tab || new URL(sender.url).pathname !== '/www/capture.html') {
		sendResponse({ success: false, error: 'Open the Capture tab first.' });
		return false;
	}
	if (message.type === 'OPEN_LUNA_SIDEBAR') {
		chrome.sidePanel.open({ windowId: sender.tab.windowId })
			.then(() => sendResponse({ success: true }))
			.catch((error) => sendResponse({ success: false, error: error.message }));
		return true;
	}

	if (message.type === 'QUEUE_LUNA_CAPTURE') {
		(async () => {
			try {
				const stored = await chrome.storage.local.get('pendingCanvasImage');
				if (stored.pendingCanvasImage) throw new Error('A captured image is still waiting for the sidebar.');
				await chrome.storage.local.set({
					pendingCanvasImage: {
						requestId: message.requestId,
						imageData: message.imageData,
						windowId: sender.tab.windowId,
						timestamp: Date.now()
					}
				});
				console.log(`[Luna Capture] queued | requestId=${message.requestId} | windowId=${sender.tab.windowId}`);
				chrome.runtime.sendMessage({ type: 'NEW_CANVAS_IMAGE' }).catch(() => {
					console.log(`[Luna Capture] awaiting sidebar startup | requestId=${message.requestId}`);
				});
				sendResponse({ success: true });
			} catch (error) {
				sendResponse({ success: false, error: error.message });
			}
		})();
		return true;
	}

});

