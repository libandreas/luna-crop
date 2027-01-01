window.folderAccessNamespace = 'luna-batch';


window.addEventListener('load', () => {
	const folderButton = document.getElementById('batch-folder');
	const revokeButton = document.getElementById('batch-revoke');
	const batchActions = document.getElementById('batch-actions');
	const batchFormat = document.getElementById('batch-format');
	const controls = batchActions.querySelectorAll('input, select');
	const preferencesKey = 'luna-bulk-preferences';
	try {
		const saved = JSON.parse(localStorage.getItem(preferencesKey) || '{}');
		if (saved['batch-change-extension'] === undefined && typeof saved['batch-original-extension'] === 'boolean') {
			saved['batch-change-extension'] = !saved['batch-original-extension'];
			saved['batch-original-file'] = 'keep';
		}
		for (const control of controls) {
			const value = saved[control.id || control.name];
			if (value === undefined) continue;
			if (control.type === 'checkbox') control.checked = value === true;
			else if (control.type === 'radio') control.checked = control.value === value;
			else control.value = value;
		}
	} catch (error) {
		trigger_error(`Could not load bulk settings: ${error.message}`);
	}
	if (typeof window.acquireVsCodeApi === 'function') {
		const removeBackground = document.getElementById('batch-remove-background');
		removeBackground.checked = false;
		removeBackground.addEventListener('click', event => {
			event.preventDefault();
			trigger_notice(`Remove Background is available in the desktop app. <a href="${APP_MICROSOFT_STORE_URL}" target="_blank" rel="noopener">Get LunaCrop from the Microsoft Store</a>.`);
		});
	}
	function saveBulkPreferences() {
		setDryRunAgain(false);
		const settings = {};
		for (const control of controls) {
			if (control.type === 'radio' && !control.checked) continue;
			settings[control.id || control.name] = control.type === 'checkbox' ? control.checked : control.value;
		}
		try {
			localStorage.setItem(preferencesKey, JSON.stringify(settings));
		} catch (error) {
			trigger_error(`Could not save bulk settings: ${error.message}`);
		}
	}
	batchActions.addEventListener('input', event => {
		if (event.target.type === 'number') saveBulkPreferences();
	});
	batchActions.addEventListener('change', saveBulkPreferences);
	if (!batchFormat.querySelector('input[name="batch-format"]:checked')) {
		batchFormat.querySelector('[value="jpeg"]').checked = true;
		document.getElementById('batch-convert').checked = false;
	}
	for (const action of ['batch-resize', 'batch-crop', 'batch-convert']) {
		const checkbox = document.getElementById(action);
		const fields = checkbox.closest('label').nextElementSibling;
		fields.disabled = !checkbox.checked;
		checkbox.addEventListener('change', () => {
			fields.disabled = !checkbox.checked;
		});
	}
	const losslessWebP = document.getElementById('batch-webp-lossless');
	function updateBatchFormatFields() {
		const format = batchFormat.querySelector('input[name="batch-format"]:checked')?.value;
		const webp = format === 'webp';
		document.getElementById('batch-jpeg-quality').hidden = format !== 'jpeg';
		losslessWebP.hidden = !webp;
		document.getElementById('batch-webp-quality').hidden = !webp || losslessWebP.querySelector('input').checked;
	}
	batchFormat.addEventListener('change', updateBatchFormatFields);
	updateBatchFormatFields();
	const widthAuto = document.getElementById('batch-width-auto');
	const heightAuto = document.getElementById('batch-height-auto');
	const widthInput = document.getElementById('batch-resize-width');
	const heightInput = document.getElementById('batch-resize-height');
	const images = document.getElementById('batch-images');
	const cropOptions = document.getElementById('batch-crop-options');
	const cropEnabled = document.getElementById('batch-crop');
	let previewRatio = 0;
	function updateAutoDimension() {
		if (!widthAuto.checked && !heightAuto.checked) return;
		let ratio = previewRatio;
		if (cropEnabled.checked) {
			const fixed = cropOptions.querySelector('[value="fixed"]').checked;
			const [width, height] = fixed
				? Array.from(document.querySelectorAll('#batch-crop-size input'), input => input.valueAsNumber)
				: document.querySelector('#batch-crop-ratio select').value.split(':').map(Number);
			ratio = width > 0 && height > 0 ? width / height : 0;
		}
		const source = widthAuto.checked ? heightInput : widthInput;
		const target = widthAuto.checked ? widthInput : heightInput;
		const pixels = widthAuto.checked ? source.valueAsNumber * ratio : source.valueAsNumber / ratio;
		target.value = ratio > 0 && source.validity.valid && Number.isFinite(pixels) ? Math.max(1, Math.round(pixels)) : '';
	}
	for (const control of [widthInput, heightInput, cropEnabled, cropOptions]) {
		control.addEventListener('input', updateAutoDimension);
	}
	widthInput.disabled = widthAuto.checked;
	heightInput.disabled = heightAuto.checked;
	updateAutoDimension();
	for (const auto of [widthAuto, heightAuto]) {
		auto.addEventListener('change', () => {
			if (auto.checked) (auto === widthAuto ? heightAuto : widthAuto).checked = false;
			widthInput.disabled = widthAuto.checked;
			heightInput.disabled = heightAuto.checked;
			updateAutoDimension();
		});
	}
	images.addEventListener('load', event => {
		const image = event.target;
		if (image instanceof HTMLImageElement && !previewRatio && image.naturalHeight) {
			previewRatio = image.naturalWidth / image.naturalHeight;
			updateAutoDimension();
		}
	}, true);
	const previewStatus = document.getElementById('batch-preview-status');
	const previewUrls = new Set();
	let scannedFolder = null;
	let scannedFolderId = null;
	let scanVersion = 0;
	const entries = new Map();
	const dryButton = document.getElementById('batch-dry-run');
	const saveButton = document.getElementById('batch-save');
	const progress = document.getElementById('batch-progress');
	let running = false;
	let scanComplete = false;

	async function scanImages(directory, version, prefix = '') {
		for await (const entry of directory.values()) {
			if (version !== scanVersion) return;
			const path = prefix + entry.name;
			try {
				if (entry.kind === 'directory') {
					await scanImages(entry, version, path + '/');
					continue;
				}
				const file = await entry.getFile();
				if (entry.name.toLowerCase().endsWith('.bak')) continue;
				if (version !== scanVersion) return;
				const knownImage = file.type.startsWith('image/') ||
					/\.(?:apng|avif|avifs|bmp|dib|gif|heic|heics|heif|heifs|ico|cur|jfif|jpe?g|jpe|jp2|j2k|jxl|png|svgz?|tiff?|webp|dng|cr[23]|nef|arw|orf|raf|rw2|psd|xcf|tga|dds|exr|hdr|pbm|pgm|ppm|pnm|qoi)$/i.test(entry.name);
				if (!knownImage && file.type && file.type !== 'application/octet-stream') continue;
				const url = URL.createObjectURL(file);
				const thumbnail = new Image();
				thumbnail.alt = path;
				thumbnail.decoding = 'async';
				thumbnail.loading = knownImage ? 'lazy' : 'eager';
				thumbnail.src = url;
				if (!knownImage) {
					try {
						await thumbnail.decode();
					} catch {
						URL.revokeObjectURL(url);
						continue;
					}
				}
				if (version !== scanVersion) {
					URL.revokeObjectURL(url);
					return;
				}
				previewUrls.add(url);
				const button = document.createElement('button');
				button.type = 'button';
				button.title = path;
				entries.set(button, {directory, handle:entry, path, popups:new Set()});
				entries.get(button).displayUrl = url;
				button.append(thumbnail);
				images.append(button);
				if (!previewRatio && thumbnail.naturalHeight) {
					previewRatio = thumbnail.naturalWidth / thumbnail.naturalHeight;
					updateAutoDimension();
				}
				previewStatus.textContent = '';
			} catch (error) {
				if (version !== scanVersion) return;
				if (window.skipDeniedScanEntry?.(path, error)) continue;
				trigger_error(`Could not read ${path}: ${error.message}`);
			}
		}
	}

	images.addEventListener('click', event => {
		const thumbnail = event.target.closest('button')?.querySelector('img');
		if (!thumbnail) return;
		const entry = entries.get(thumbnail.closest('button'));
		if (!entry) return;
		console.log(`[Bulk] preview-opening | path=${entry.path} | running=${running} | folder=${scannedFolder?.name} | focused=${document.hasFocus()} | visibility=${document.visibilityState}`);
		const popup = window.open('', '_blank', 'popup=yes,width=1000,height=800,resizable=yes,scrollbars=yes');
		if (!popup) return trigger_error('Please allow popups to open the image.');
		popup.opener = null;
		popup.document.title = thumbnail.alt;
		popup.document.body.style.cssText = 'margin:0;min-height:100vh;display:grid;place-items:center;background:#202124;color:white';
		const dialogImage = popup.document.createElement('img');
		dialogImage.style.cssText = 'max-width:100%;max-height:100vh;object-fit:contain';
		dialogImage.alt = thumbnail.alt;
		dialogImage.src = entry.previewCanvas ? entry.previewCanvas.toDataURL() : thumbnail.src;
		entry.popups.add(dialogImage);
		popup.document.body.append(dialogImage);
		popup.addEventListener('pagehide', () => entry.popups.delete(dialogImage), {once:true});
	});

	function batchOptions() {
		const selected = id => document.getElementById(id).checked;
		const number = input => {
			if (!input.reportValidity() || !Number.isSafeInteger(input.valueAsNumber) || input.valueAsNumber < 1) throw new Error('Enter a positive whole number for each active dimension or quality.');
			return input.valueAsNumber;
		};
		const options = {resize:null,crop:null,format:null,removeMetadata:selected('batch-remove-metadata')};
		if (selected('batch-resize')) options.resize = {
			width:widthAuto.checked ? null : number(widthInput),
			height:heightAuto.checked ? null : number(heightInput)
		};
		if (cropEnabled.checked) {
			options.crop = {position:cropOptions.querySelector('[name="cropPosition"]').value};
			if (cropOptions.querySelector('[value="fixed"]').checked) {
				options.crop.width = number(cropOptions.querySelector('[name="cropWidth"]'));
				options.crop.height = number(cropOptions.querySelector('[name="cropHeight"]'));
			} else {
				const [w,h] = cropOptions.querySelector('[name="cropRatio"]').value.split(':').map(Number);
				options.crop.ratio = w/h;
			}
		}
		if (selected('batch-convert')) {
			options.format = batchFormat.querySelector('input[type="radio"]:checked').value;
			options.changeExtension = selected('batch-change-extension');
			options.deleteOriginal = options.changeExtension && batchFormat.querySelector('[name="batch-original-file"]:checked').value === 'delete';
			if (['jpeg','webp'].includes(options.format)) {
				options.quality = options.format === 'webp' && losslessWebP.querySelector('input').checked
					? 1 : number(document.querySelector('#batch-' + options.format + '-quality input')) / 100;
			}
		}
		return options;
	}

	function showBatchPreview(button, entry, blob) {
		const img = button.querySelector('img');
		const previous = entry.displayUrl;
		img.src = URL.createObjectURL(blob);
		previewUrls.add(img.src);
		entry.displayUrl = img.src;
		entry.previewCanvas = null;
		for (const popupImage of entry.popups) {
			if (!popupImage.ownerDocument.defaultView || popupImage.ownerDocument.defaultView.closed) entry.popups.delete(popupImage);
			else popupImage.src = img.src;
		}
		if (previewUrls.delete(previous)) URL.revokeObjectURL(previous);
	}

	function setDryRunAgain(again) {
		dryButton.innerHTML = '<span aria-hidden="true">🔍</span> ' + (again ? 'Run Again' : 'Dry Run');
	}

	const stopButton = document.getElementById('batch-stop');
	let batchController;
	stopButton.addEventListener('click', () => {
		batchController?.abort();
		stopButton.disabled = true;
		progress.textContent = 'Stopping...';
	});

	async function runBatch(save) {
		if (!scannedFolder) {
			trigger_warning('Select a folder first.');
			return;
		}
		if (!batchActions.querySelector(':scope > label.checkbox-label > input[type="checkbox"]:checked')) {
			trigger_warning('Select at least one action.');
			return;
		}
		if (running || !scanComplete) return;
		let version = scanVersion;
		batchController = new AbortController();
		const signal = batchController.signal;
		const checkFolder = () => {
			signal.throwIfAborted();
			if (version !== scanVersion) throw new Error('Folder disconnected.');
		};
		running = true;
		revokeButton.disabled = true;
		if (!save) setDryRunAgain(false);
		stopButton.hidden = stopButton.disabled = false;
		dryButton.disabled = saveButton.disabled = folderButton.disabled = true;
		batchActions.inert = true;
		let completed = 0, errors = 0;
		try {
			if (!save) {
				progress.textContent = 'Clearing previews...';
				await caches.delete('luna-bulk-previews');
				checkFolder();
				const openPreviews = new Map([...entries.values()].map(entry => [entry.path, entry.popups]));
				version++;
				await updateBatchFolder(true);
				checkFolder();
				if (!scanComplete || !entries.size) return;
				for (const [button, entry] of entries) {
					const popups = openPreviews.get(entry.path);
					if (!popups) continue;
					for (const popup of popups) {
						if (!popup.ownerDocument.defaultView || popup.ownerDocument.defaultView.closed) continue;
						popup.src = button.querySelector('img').src;
						entry.popups.add(popup);
					}
				}
			}
			const options = batchOptions();
			options.removeBackground = document.getElementById('batch-remove-background').checked;
			const signature = await bulkHash(new TextEncoder().encode((options.removeBackground ? 'bulk-bg-5pct:' : 'bulk-v1:') + JSON.stringify(options)));
			const journalKey = 'luna-bulk-save:' + scannedFolder.name + ':' + signature;
			const journal = new Map(save ? JSON.parse(localStorage.getItem(journalKey) || '[]') : []);
			const cache = !save || (window.caches && await caches.has('luna-bulk-previews').catch(() => false)) ? await caches.open('luna-bulk-previews') : null;
			const queue = [...entries];
			for (const [button] of queue) { button.dataset.state = ''; button.title = entries.get(button).path; }
			for (const [button, entry] of queue) {
				checkFolder();
				button.dataset.state = 'working';
				const blink = setInterval(() => button.classList.toggle('batch-dot-white'), 1000);
				const previous = button.previousElementSibling;
				const anchor = previous && button.getBoundingClientRect().right - previous.getBoundingClientRect().left <= images.clientWidth
					? previous : button;
				images.scrollLeft += anchor.getBoundingClientRect().left - images.getBoundingClientRect().left;
				const count = (completed + errors + 1) + '/' + queue.length;
				let currentStage = 'Reading';
				async function showStage(stage) {
					currentStage = stage;
					checkFolder();
					progress.textContent = count + ' · ' + stage + '... ' + entry.path;
					await new Promise(resolve => setTimeout(resolve, 0));
					checkFolder();
				}
				try {
					await showStage('Reading');
					const file = await entry.handle.getFile();
					const bytes = new Uint8Array(await file.arrayBuffer());
					const hash = await bulkHash(bytes);
					const key = new URL('/__luna_bulk__/' + hash + '/' + signature, location.origin.startsWith('http') ? location.origin : 'https://luna.invalid').href;
					let output = null;
					let handled = false;
					let pendingBackground = null;
					const previewUsageKey = key + '/usage/' + encodeURIComponent(scannedFolder.name + '/' + entry.path);
					if (save) {
						// A closed sidebar may have committed the file before it updated the journal.
						for (const [path, record] of journal) {
							if (record.path === entry.path && (record.hash === hash || record.pendingHash === hash)) {
								output = file; handled = true;
								if (record.pendingHash === hash) pendingBackground = record;
								break;
							}
							if (path !== entry.path || record.source !== hash) continue;
							try {
								const saved = await (await entry.directory.getFileHandle(record.name)).getFile();
								const savedHash = await bulkHash(await saved.arrayBuffer());
								if (savedHash === record.hash || savedHash === record.pendingHash) {
									output = saved; handled = true;
									if (savedHash === record.pendingHash) pendingBackground = record;
								}
							} catch (error) { if (error.name !== 'NotFoundError') throw error; }
							break;
						}
					}
					if (!handled) {
						const paidPreview = save && cache && await cache.match(previewUsageKey);
						checkFolder();
						if (!paidPreview && !await checkUserUsage()) {
							button.dataset.state = '';
							progress.textContent = completed + '/' + queue.length + ' · Stopped';
							return;
						}
						checkFolder();
						const result = await renderBulkImage(file, bytes, options, async canvas => {
							checkFolder();
							const img = button.querySelector('img');
							entry.previewCanvas = canvas;
							for (const popup of entry.popups) {
								if (!popup.ownerDocument.defaultView || popup.ownerDocument.defaultView.closed) entry.popups.delete(popup);
								else popup.src = canvas.toDataURL();
							}
							const thumb = document.createElement('canvas');
							thumb.width = Math.max(1, Math.round(canvas.width * Math.min(1,192/Math.max(canvas.width,canvas.height))));
							thumb.height = Math.max(1, Math.round(canvas.height * thumb.width / canvas.width));
							thumb.getContext('2d').drawImage(canvas,0,0,thumb.width,thumb.height);
							img.src = thumb.toDataURL();
							await new Promise(resolve => setTimeout(resolve, 0));
						}, showStage);
						checkFolder();
						output = result.blob;
						const base = file.name.replace(/\.[^.]+$/, '');
						const ext = file.name.slice(base.length);
						let name = file.name;
						if (options.format && options.changeExtension) {
							name = base + '.' + ({jpeg:'jpg',tiff:'tif'}[options.format] || options.format);
							if (name.toLowerCase() === file.name.toLowerCase()) name = file.name;
						}
						if (save && (result.changed || name !== file.name || options.removeBackground)) {
							await showStage('Saving');
							if (name !== file.name) {
								let existing;
								try { existing = await entry.directory.getFileHandle(name); }
								catch (error) { if (error.name !== 'NotFoundError') throw error; }
								if (existing) throw new Error('Output name already exists: ' + name);
							}
							const record = {source:hash,hash:await bulkHash(await output.arrayBuffer()),name,path:entry.path.slice(0,entry.path.length-file.name.length)+name};
							if (options.removeBackground) {
								record.pendingHash = record.hash;
								pendingBackground = record;
							}
							checkFolder();
							journal.set(entry.path,record);
							localStorage.setItem(journalKey,JSON.stringify([...journal]));
							const target = name === file.name ? entry.handle : await entry.directory.getFileHandle(name,{create:true});
							const writable = await target.createWritable();
							try { await writable.write(output); checkFolder(); await writable.close(); }
							catch (error) { try { await writable.abort(); } catch {} throw error; }
							output = await target.getFile();
						} else if (!save) {
							await showStage('Caching preview');
							await cache.put(options.removeBackground ? key + '/before-background' : key,new Response(output));
						}
					}
					let needsBackground = options.removeBackground && (save ? !!pendingBackground : !handled);
					if (needsBackground && await window.imageExceedsTransparencyThreshold(output)) {
						checkFolder();
						needsBackground = false;
						if (save) {
							delete pendingBackground.pendingHash;
							localStorage.setItem(journalKey,JSON.stringify([...journal]));
						} else {
							await cache.put(key,new Response(output));
							await cache.delete(key + '/before-background');
						}
					}
					if (needsBackground) {
						checkFolder();
						showBatchPreview(button,entry,output);
						await showStage('Removing background');
						const cutout = await window.removeBulkImageBackground(output, label => {
							if (!signal.aborted && version === scanVersion) progress.textContent = count + ' · ' + label + ' ' + entry.path;
						}, signal);
						checkFolder();
						showBatchPreview(button,entry,cutout);
						const bitmap = await createImageBitmap(cutout);
						const canvas = document.createElement('canvas');
						const sourceBytes = new Uint8Array(await output.arrayBuffer());
						const chunks = [];
						for (let i = 0; i < sourceBytes.length; i += 32768) chunks.push(String.fromCharCode(...sourceBytes.subarray(i,i+32768)));
						const binary = chunks.join('');
						const format = options.format || bulkSourceFormat(binary);
						canvas.width = bitmap.width;
						canvas.height = bitmap.height;
						const ctx = canvas.getContext('2d');
						if (format === 'jpeg') { ctx.fillStyle = 'white'; ctx.fillRect(0,0,canvas.width,canvas.height); }
						ctx.drawImage(bitmap,0,0);
						bitmap.close();
						let finalBlob = await bulkCanvasBlob(canvas,format,options.quality);
						if (!options.removeMetadata) finalBlob = await withImageMetadataBlob(finalBlob,canvas.width,canvas.height,readImageMetadata(binary));
						await showStage(save ? 'Saving' : 'Caching preview');
						if (save) {
							const target = await entry.directory.getFileHandle(pendingBackground.name);
							pendingBackground.hash = await bulkHash(await finalBlob.arrayBuffer());
							localStorage.setItem(journalKey,JSON.stringify([...journal]));
							const writer = await target.createWritable();
							try { await writer.write(finalBlob); checkFolder(); await writer.close(); }
							catch (error) { try { await writer.abort(); } catch {} throw error; }
							output = await target.getFile();
							delete pendingBackground.pendingHash;
							localStorage.setItem(journalKey,JSON.stringify([...journal]));
						} else {
							await cache.put(key,new Response(finalBlob));
							await cache.delete(key + '/before-background');
							output = finalBlob;
						}
					}
					if (save && cache) {
						const sourceHash = journal.get(entry.path)?.source || hash;
						const prefix = new URL(key);
						prefix.pathname = '/__luna_bulk__/' + sourceHash + '/';
						for (const request of await cache.keys()) {
							if (request.url.startsWith(prefix.href) && !new URL(request.url).pathname.includes('/usage/')) await cache.delete(request);
						}
					}
					if (save && options.deleteOriginal && output.name !== file.name) {
						const record = journal.get(entry.path);
						if (!record || record.source !== hash || record.name !== output.name) throw new Error('Output file could not be confirmed.');
						const destination = await entry.directory.getFileHandle(record.name);
						if (await bulkHash(await (await destination.getFile()).arrayBuffer()) !== record.hash) throw new Error('Output file changed before source removal.');
						if (await bulkHash(await (await entry.handle.getFile()).arrayBuffer()) !== hash) throw new Error('Source file changed before removal.');
						checkFolder();
						await entry.directory.removeEntry(file.name);
						entry.handle = destination;
						entry.path = record.path;
						button.title = entry.path;
						button.querySelector('img').alt = entry.path;
					}
					checkFolder();
					showBatchPreview(button,entry,output);
					if (!save) await cache.put(previewUsageKey, new Response('1'));
					else if (cache) await cache.delete(previewUsageKey);
					button.dataset.state = 'done';
					completed++;
				} catch (error) {
					checkFolder();
					button.dataset.state = 'error';
					console.warn(`[Bulk] file-failed | mode=${save ? 'save' : 'dry-run'} | item=${count} | file=${JSON.stringify(entry.path)} | stage=${currentStage} | error=${error?.stack || error}`);
					entry.previewCanvas = null;
					button.title = entry.path + ' · ' + error.message;
					if (error.name === 'NotAllowedError' && await scannedFolder.queryPermission({mode:save ? 'readwrite' : 'read'}) !== 'granted') {
						await refreshFolderAccessPermission();
						throw new Error('Folder access was denied for ' + entry.path + '. Reconnect the folder to continue.');
					}
					errors++;
				} finally {
					clearInterval(blink);
					button.classList.remove('batch-dot-white');
				}
			}
			progress.textContent = completed + '/' + queue.length + ' · ' + (errors ? errors + ' failed' : 'Done');
			if (save && !errors) localStorage.removeItem(journalKey);
			if (!save && !errors) setDryRunAgain(true);
			checkFolder();
			if (completed > 0 && completed === queue.length) await checkUserReviewPrompt();
		} catch (error) {
			progress.textContent = signal.aborted ? 'Stopped' : error.message;
			console.warn(`[Bulk] run-ended | error=${error.name}: ${error.message} | stopped=${signal.aborted} | startVersion=${version} | currentVersion=${scanVersion}`);
			if (signal.aborted) {
				for (const [button, entry] of entries) {
					if (button.dataset.state !== 'working') continue;
					button.dataset.state = '';
					entry.previewCanvas = null;
					button.querySelector('img').src = entry.displayUrl;
				}
			}
		}
		finally {
			batchController = null;
			stopButton.hidden = true;
			running = false;
			folderButton.disabled = false;
			batchActions.inert = false;
			const finalStatus = progress.textContent;
			updateBatchFolder();
			progress.textContent = finalStatus;
			dryButton.disabled = saveButton.disabled = !!scannedFolder && (!scanComplete || !entries.size);
		}
	}
	dryButton.addEventListener('click', () => runBatch(false));
	saveButton.addEventListener('click', () => runBatch(true));

	function updateBatchFolder(forceScan = false) {
		const savedDirectory = window.accessDirectories[0];
		const sameRunningFolder = running && scannedFolder && savedDirectory &&
			(savedDirectory.handle === scannedFolder || savedDirectory.id === scannedFolderId);
		const handle = sameRunningFolder ? scannedFolder : window.persistentDirectoryHandle;
		const connected = Boolean(handle && (sameRunningFolder || window.persistentDirectoryPermissionGranted));
		revokeButton.disabled = running || !connected || !savedDirectory || !window.showDirectoryPicker;
		// Focus can refresh or replace the saved handle while the queue still has working file handles.
		if (sameRunningFolder && forceScan !== true) return;
		folderButton.classList.toggle('connected', connected);
		folderButton.textContent = connected ? `📁 ${handle.name}` : '📁 Connect folder';
		folderButton.title = connected ? 'Choose another folder' : 'Connect folder';
		folderButton.setAttribute('aria-label', folderButton.title);
		const folder = connected ? handle : null;
		if (scannedFolder === folder && forceScan !== true) return;
		console.log(`[Bulk] folder-transition | previous=${scannedFolder?.name || 'none'} | next=${folder?.name || 'none'} | stored=${window.storedDirectoryHandle?.name || 'none'} | running=${running} | focused=${document.hasFocus()} | visibility=${document.visibilityState} | version=${scanVersion}`);
		if (scannedFolder && !folder) {
			scannedFolder.queryPermission({mode:'readwrite'}).then(permission => {
				console.warn(`[Bulk] disconnected-handle | permission=${permission} | focused=${document.hasFocus()} | visibility=${document.visibilityState}`);
			}).catch(error => console.warn(`[Bulk] disconnected-handle | error=${error.name}: ${error.message}`));
		}
		setDryRunAgain(false);
		scannedFolder = folder;
		scannedFolderId = folder ? savedDirectory?.id : null;
		const version = ++scanVersion;
		entries.clear();
		scanComplete = false;
		dryButton.disabled = saveButton.disabled = running || !!folder;
		progress.textContent = 'Waiting...';
		images.replaceChildren();
		previewRatio = 0;
		updateAutoDimension();
		images.scrollLeft = 0;
		for (const url of previewUrls) URL.revokeObjectURL(url);
		previewUrls.clear();
		previewStatus.textContent = folder ? 'Looking for images…' : 'Connect a folder to see images.';
		if (folder) return scanImages(folder, version).then(() => {
			if (version === scanVersion) {
				scanComplete = true;
				dryButton.disabled = saveButton.disabled = running || !entries.size;
			}
			if (version === scanVersion && !images.childElementCount) previewStatus.textContent = 'No images found.';
		}).catch(error => {
			if (version === scanVersion) trigger_error(`Could not read ${folder.name}: ${error.message}`);
			if (version === scanVersion && !images.childElementCount) previewStatus.textContent = 'Could not read this folder.';
		});
	}
	document.addEventListener('project-access-state-changed', updateBatchFolder);
	for (const type of ['focus','blur','pagehide','pageshow']) {
		window.addEventListener(type, () => console.log(`[Bulk] lifecycle | event=${type} | running=${running} | visibility=${document.visibilityState} | folder=${scannedFolder?.name || 'none'}`));
	}
	window.folderAccessRecoveryPromise.then(() => {
		updateBatchFolder();
		folderButton.disabled = false;
	});
	folderButton.addEventListener('click', async () => {
		folderButton.disabled = true;
		try {
			await handleFolderSelectionWithPermissions();
		} catch (error) {
			trigger_error(`Folder access failed: ${error.message}`);
		} finally {
			folderButton.disabled = false;
		}
	});
	revokeButton.addEventListener('click', async () => {
		const directory = window.accessDirectories[0];
		if (!directory) return;
		revokeButton.disabled = folderButton.disabled = true;
		try {
			if (!await window.folderAccess.remove(directory.id)) trigger_error('Could not remove folder access.');
		} finally {
			folderButton.disabled = false;
			updateBatchFolder();
		}
	});
});
