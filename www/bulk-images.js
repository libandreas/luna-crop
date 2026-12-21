async function bulkHash(bytes) {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	return Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
}

function bulkSourceFormat(bytes) {
	if (bytes.startsWith('\xff\xd8\xff')) return 'jpeg';
	if (bytes.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
	if (bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP') return 'webp';
	if (bytes.startsWith('II*\0') || bytes.startsWith('MM\0*')) return 'tiff';
	if (bytes.startsWith('\0\0\x01\0')) return 'ico';
	if (bytes.startsWith('GIF8')) return 'gif';
	if (bytes.startsWith('BM')) return 'bmp';
	if (bytes.slice(4, 8) === 'ftyp' && /avif|avis/.test(bytes.slice(8, 32))) return 'avif';
	return '';
}

async function bulkCanvasBlob(canvas, format, quality) {
	const mime = 'image/' + format;
	if (format === 'tiff') {
		// A single uncompressed RGBA strip, little-endian baseline TIFF.
		const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
		const tags = [[256,4,canvas.width],[257,4,canvas.height],[258,3,0],[259,3,1],[262,3,2],[273,4,0],[277,3,4],[278,4,canvas.height],[279,4,pixels.length],[284,3,1],[338,3,2]];
		const bits = 8 + 2 + tags.length * 12 + 4;
		const header = new DataView(new ArrayBuffer(bits + 8));
		header.setUint16(0, 0x4949); header.setUint16(2, 42, true); header.setUint32(4, 8, true);
		header.setUint16(8, tags.length, true);
		tags.forEach(([tag,type,value], index) => {
			const pos = 10 + index * 12;
			header.setUint16(pos, tag, true); header.setUint16(pos+2, type, true);
			header.setUint32(pos+4, tag === 258 ? 4 : 1, true);
			if (tag === 258 || tag === 273 || type === 4) header.setUint32(pos+8, tag === 258 ? bits : tag === 273 ? bits+8 : value, true);
			else header.setUint16(pos+8, value, true);
		});
		for (let i = 0; i < 4; i++) header.setUint16(bits + 2*i, 8, true);
		return new Blob([header.buffer, pixels], {type:mime});
	}
	if (format === 'ico') {
		if (canvas.width > 256 || canvas.height > 256) throw new Error('ICO requires dimensions up to 256 × 256.');
		const png = await bulkCanvasBlob(canvas, 'png');
		const header = new DataView(new ArrayBuffer(22));
		header.setUint16(2,1,true); header.setUint16(4,1,true);
		header.setUint8(6,canvas.width % 256); header.setUint8(7,canvas.height % 256);
		header.setUint16(10,1,true); header.setUint16(12,32,true);
		header.setUint32(14,png.size,true); header.setUint32(18,22,true);
		return new Blob([header.buffer,png], {type:'image/x-icon'});
	}
	const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, quality));
	if (!blob || blob.type !== mime) throw new Error('Encoding ' + format.toUpperCase() + ' is unavailable in this browser.');
	return blob;
}

function stripBulkMetadata(bytes, binary, format, mime) {
	const parts = [];
	if (format === 'jpeg') {
		parts.push(bytes.subarray(0,2));
		let pos = 2;
		while (pos + 4 <= bytes.length && bytes[pos] === 255) {
			const start = pos;
			while (bytes[pos] === 255) pos++;
			const tag = bytes[pos++];
			if (tag === 218 || tag === 217) {
				parts.push(bytes.subarray(start));
				return new Blob(parts,{type:mime});
			}
			const length = bytes[pos]*256 + bytes[pos+1];
			if (length < 2 || pos + length > bytes.length) throw new Error('Invalid JPEG segment.');
			const data = binary.slice(pos+2,pos+length);
			const personal = tag === 254 || tag === 237 && data.startsWith('Photoshop 3.0\0') ||
				tag === 225 && (data.startsWith(exifHeader) || data.startsWith('http://ns.adobe.com/'));
			if (!personal) parts.push(bytes.subarray(start,pos+length));
			pos += length;
		}
		throw new Error('Invalid JPEG image.');
	}
	const png = format === 'png';
	let pos = png ? 8 : 12;
	if (png) parts.push(bytes.subarray(0,8));
	let length = 4;
	while (pos + 8 <= bytes.length) {
		const size = imageUint32(binary,png ? pos : pos+4,!png);
		const type = binary.slice(pos+(png?4:0),pos+(png?8:4));
		const end = pos + size + (png ? 12 : 8 + size%2);
		if (end > bytes.length) throw new Error('Invalid image chunk.');
		if (!['eXIf','tEXt','zTXt','iTXt','EXIF','XMP '].includes(type)) {
			const chunk = bytes.slice(pos,end);
			if (type === 'VP8X') chunk[8] &= ~12;
			parts.push(chunk);
			length += chunk.length;
		}
		pos = end;
	}
	if (!png) {
		const header = bytes.slice(0,12);
		new DataView(header.buffer).setUint32(4,length,true);
		parts.unshift(header);
	}
	return new Blob(parts,{type:mime});
}

async function renderBulkImage(file, bytes, options, preview, showStage) {
	const parts = [];
	for (let i = 0; i < bytes.length; i += 32768) parts.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
	const binary = parts.join('');
	const source = bulkSourceFormat(binary);
	const format = options.format || source;
	const metadata = readImageMetadata(binary);
	const strip = options.removeMetadata && Object.keys(metadata).length > 0;
	if (!options.crop && !options.resize && strip && format === source) {
		await showStage('Removing metadata');
		return {blob:stripBulkMetadata(bytes,binary,source,'image/'+source), changed:true};
	}
	if (!options.crop && !options.resize && !strip && (!options.format || format === source)) return {blob:file, changed:false};
	const bitmap = await createImageBitmap(file);
	try {
		let {width,height} = bitmap;
		let sx = 0, sy = 0;
		if (options.crop) {
			const crop = options.crop;
			if (crop.ratio) {
				if (width / height > crop.ratio) width = Math.max(1,Math.round(height * crop.ratio));
				else height = Math.max(1,Math.round(width / crop.ratio));
			} else if (width >= crop.width && height >= crop.height) {
				width = crop.width; height = crop.height;
			}
			sx = Math.round((bitmap.width-width) * (crop.position === 'Left' ? 0 : crop.position === 'Right' ? 1 : 0.5));
			sy = Math.round((bitmap.height-height) * (crop.position === 'Top' ? 0 : crop.position === 'Bottom' ? 1 : 0.5));
		}
		const finalWidth = options.resize ? options.resize.width || Math.max(1,Math.round(options.resize.height * width/height)) : width;
		const finalHeight = options.resize ? options.resize.height || Math.max(1,Math.round(options.resize.width * height/width)) : height;
		const cropped = width !== bitmap.width || height !== bitmap.height;
		if (!cropped && finalWidth === width && finalHeight === height && strip && format === source) {
			await showStage('Removing metadata');
			return {blob:stripBulkMetadata(bytes,binary,source,'image/'+source), changed:true};
		}
		if (!cropped && finalWidth === width && finalHeight === height && !strip && (!options.format || format === source)) return {blob:file, changed:false};
		if (!format) throw new Error('Choose an output format for this source image.');
		const canvas = document.createElement('canvas');
		const resized = finalWidth !== width || finalHeight !== height;
		if (cropped) await showStage('Cropping');
		if (cropped && resized) {
			canvas.width = width; canvas.height = height;
			canvas.getContext('2d').drawImage(bitmap,sx,sy,width,height,0,0,width,height);
			await preview(canvas);
		}
		if (resized) await showStage('Resizing');
		canvas.width = finalWidth; canvas.height = finalHeight;
		const context = canvas.getContext('2d');
		if (!context) throw new Error('The requested image dimensions exceed the canvas limit.');
		if (format === 'jpeg') { context.fillStyle = '#fff'; context.fillRect(0,0,finalWidth,finalHeight); }
		context.drawImage(bitmap,sx,sy,width,height,0,0,finalWidth,finalHeight);
		await preview(canvas);
		if (strip) await showStage('Removing metadata');
		await showStage(format !== source ? 'Converting to ' + format.toUpperCase() : 'Encoding ' + format.toUpperCase());
		let blob = await bulkCanvasBlob(canvas,format,options.quality);
		if (!options.removeMetadata) blob = await withImageMetadataBlob(blob,finalWidth,finalHeight,metadata);
		return {blob,changed:true};
	} finally { bitmap.close(); }
}
