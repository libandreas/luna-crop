(function () {
	const href = decodeURIComponent(String(window.location.href || '')).replace(/\\/g, '/').toLowerCase();
	if (!href.includes('jetbrains') && !href.includes('jetbrain')) {
		return;
	}

	function installDataTransferItemEntryShim() {
		if (typeof DataTransferItem === 'undefined') {
			return;
		}

		const nativeWebkitGetAsEntry = DataTransferItem.prototype.webkitGetAsEntry;

		DataTransferItem.prototype.webkitGetAsEntry = function () {
			if (typeof nativeWebkitGetAsEntry === 'function') {
				const nativeEntry = nativeWebkitGetAsEntry.call(this);
				if (nativeEntry) {
					return nativeEntry;
				}
			}

			if (this.kind !== 'file' || typeof this.getAsFile !== 'function') {
				return null;
			}

			const file = this.getAsFile();
			if (!file) {
				return null;
			}

			return {
				isFile: true,
				isDirectory: false,
				name: file.name,
				fullPath: `/${file.name}`,
				file: function (successCallback, errorCallback) {
					try {
						successCallback(file);
					} catch (error) {
						if (typeof errorCallback === 'function') {
							errorCallback(error);
						}
					}
				}
			};
		};
	}

	function base64ToBytes(base64) {
		const binary = atob(base64 || '');
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		return bytes;
	}

	function buildFileEntry(file) {
		return {
			isFile: true,
			isDirectory: false,
			name: file.name,
			fullPath: `/${file.name}`,
			file: function (successCallback, errorCallback) {
				try {
					successCallback(file);
				} catch (error) {
					if (typeof errorCallback === 'function') {
						errorCallback(error);
					}
				}
			}
		};
	}

	function buildDataTransfer(files) {
		const droppedFiles = [];
		const items = [];

		for (const fileData of files || []) {
			const bytes = base64ToBytes(fileData.dataBase64);
			const file = new File([bytes], fileData.name || 'dropped-file', {
				type: fileData.type || 'application/octet-stream'
			});
			const entry = buildFileEntry(file);
			droppedFiles.push(file);
			items.push({
				kind: 'file',
				type: file.type,
				getAsFile: function () {
					return file;
				},
				webkitGetAsEntry: function () {
					return entry;
				}
			});
		}

		droppedFiles.item = function (index) {
			return droppedFiles[index] || null;
		};
		items.item = function (index) {
			return items[index] || null;
		};

		return {
			dropEffect: 'copy',
			effectAllowed: 'copy',
			files: droppedFiles,
			items,
			types: droppedFiles.length ? ['Files'] : [],
			getData: function () {
				return '';
			},
			setData: function () {
			},
			clearData: function () {
			}
		};
	}

	function dispatchDropEvent(type, files) {
		const target = document.body || document.documentElement;
		if (!target) {
			return;
		}

		const event = new Event(type, {
			bubbles: true,
			cancelable: true
		});
		Object.defineProperty(event, 'dataTransfer', {
			value: buildDataTransfer(files)
		});

		target.dispatchEvent(event);
	}

	window.addEventListener('message', (event) => {
		const message = event.data;
		if (!message || message.type !== 'java-drop-event') {
			return;
		}

		const eventType = message.eventType;
		if (eventType !== 'dragenter' && eventType !== 'dragover' && eventType !== 'dragleave' && eventType !== 'drop') {
			return;
		}

		dispatchDropEvent(eventType, message.files || []);
	});

	installDataTransferItemEntryShim();
})();
