// Keep source metadata separate from canvas pixels and undo snapshots.
let activeImageMetadata = {};

const exifHeader = 'Exif\0\0';
const xmpHeader = 'http://ns.adobe.com/xap/1.0/\0';
const pngXmpHeader = 'XML:com.adobe.xmp\0\0\0\0\0';

function imageUint32(bytes, offset, littleEndian = false) {
	const value = littleEndian ? bytes.slice(offset, offset + 4).split('').reverse().join('') : bytes.slice(offset, offset + 4);
	return ((value.charCodeAt(0) * 256 + value.charCodeAt(1)) * 256 + value.charCodeAt(2)) * 256 + value.charCodeAt(3);
}

function imageWord(value, littleEndian = false) {
	const bytes = String.fromCharCode(value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255);
	return littleEndian ? bytes.split('').reverse().join('') : bytes;
}

function readImageMetadata(bytes) {
	const metadata = {};
	if (bytes.startsWith('\xff\xd8')) {
		let pos = 2;
		while (bytes.charCodeAt(pos) === 255) {
			const marker = bytes.charCodeAt(++pos);
			if (marker === 255) continue;
			if (marker === 218 || marker === 217) break;
			const size = bytes.charCodeAt(pos + 1) * 256 + bytes.charCodeAt(pos + 2);
			if (!(size >= 2) || pos + 1 + size > bytes.length) break;
			const data = bytes.slice(pos + 3, pos + 1 + size);
			if (marker === 225 && data.startsWith(exifHeader)) metadata.exif = data.slice(6);
			if (marker === 225 && data.startsWith(xmpHeader)) metadata.xmp = data.slice(xmpHeader.length);
			if (marker === 237 && data.startsWith('Photoshop 3.0\0')) metadata.photoshop = data;
			if (marker === 254) (metadata.comments ||= []).push(data);
			pos += 1 + size;
		}
	} else if (bytes.startsWith('\x89PNG\r\n\x1a\n')) {
		for (let pos = 8; pos + 12 <= bytes.length;) {
			const size = imageUint32(bytes, pos);
			const type = bytes.slice(pos + 4, pos + 8);
			if (pos + size + 12 > bytes.length || type === 'IEND') break;
			if (type === 'eXIf') metadata.exif = bytes.slice(pos + 8, pos + 8 + size);
			if (['tEXt', 'zTXt', 'iTXt'].includes(type)) {
				const data = bytes.slice(pos + 8, pos + 8 + size);
				if (type === 'iTXt' && data.startsWith(pngXmpHeader)) metadata.xmp = data.slice(pngXmpHeader.length);
				else (metadata.pngText ||= []).push([type, data]);
			}
			pos += size + 12;
		}
	} else if (bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP') {
		for (let pos = 12; pos + 8 <= bytes.length;) {
			const size = imageUint32(bytes, pos + 4, true);
			const type = bytes.slice(pos, pos + 4);
			if (pos + 8 + size > bytes.length) break;
			if (type === 'EXIF' || type === 'XMP ') {
				const data = bytes.slice(pos + 8, pos + 8 + size);
				if (type === 'EXIF') metadata.exif = data.startsWith(exifHeader) ? data.slice(6) : data;
				else metadata.xmp = data;
			}
			pos += 8 + size + (size % 2);
		}

	}
	return metadata;
}

function exportExif(source, width, height) {
	const buffer = Uint8Array.from(source, c => c.charCodeAt(0));
	const view = new DataView(buffer.buffer);
	const little = source.startsWith('II');
	if (source.length < 8 || (!little && !source.startsWith('MM')) || view.getUint16(2, little) !== 42) throw new Error('Invalid EXIF header.');
	const first = view.getUint32(4, little);
	const directories = [first];
	const visited = new Set();
	for (const offset of directories) {
		if (visited.has(offset) || !offset) continue;
		visited.add(offset);
		const count = view.getUint16(offset, little);
		for (let i = 0; i < count; i++) {
			const entry = offset + 2 + i * 12;
			const tag = view.getUint16(entry, little);
			const field = entry + 8;
			if (tag === 0x8769) directories.push(view.getUint32(field, little));
			const value = tag === 0x112 ? 1 : [0x100, 0xa002].includes(tag) ? width : [0x101, 0xa003].includes(tag) ? height : null;
			if (value === null || view.getUint32(entry + 4, little) !== 1) continue;
			const type = view.getUint16(entry + 2, little);
			if (type === 3) view.setUint16(field, value, little);
			if (type === 4) view.setUint32(field, value, little);
		}
		if (offset === first) view.setUint32(offset + 2 + count * 12, 0, little);
	}
	return Array.from(buffer, byte => String.fromCharCode(byte)).join('');
}

function encodeImageMetadata(bytes, mime, metadata, width, height) {
	const exif = metadata.exif && exportExif(metadata.exif, width, height);
	// XMP packets are byte strings. Replace only ASCII numeric fields, preserving the packet encoding.
	const dimensions = {
		'tiff:Orientation': 1,
		'tiff:ImageWidth': width,
		'tiff:ImageLength': height,
		'exif:PixelXDimension': width,
		'exif:PixelYDimension': height
	};
	let xmp = metadata.xmp;
	if (xmp) {
		for (const [tag, value] of Object.entries(dimensions)) {
			xmp = xmp.replace(new RegExp('(' + tag + '\\s*=\\s*["\\x27])\\d+(["\\x27])', 'g'), (_, before, after) => before + value + after);
			xmp = xmp.replace(new RegExp('(<'+ tag + '>\\s*)\\d+(\\s*</' + tag + '>)', 'g'), (_, before, after) => before + value + after);
		}
	}
	if (mime === 'image/jpeg') {
		const segments = [];
		function add(marker, data) {
			if (data.length > 65533) throw new Error('Metadata exceeds the JPEG segment limit.');
			segments.push('\xff', String.fromCharCode(marker), imageWord(data.length + 2).slice(2), data);
		}
		if (exif) add(225, exifHeader + exif);
		if (xmp) add(225, xmpHeader + xmp);
		if (metadata.photoshop) add(237, metadata.photoshop);
		for (const comment of metadata.comments || []) add(254, comment);
		return bytes.slice(0, 2) + segments.join('') + bytes.slice(2);
	}
	if (mime === 'image/png') {
		const chunks = [...(metadata.pngText || [])];
		if (exif) chunks.push(['eXIf', exif]);
		if (xmp) chunks.push(['iTXt', pngXmpHeader + xmp]);
		const encoded = chunks.map(([type, data]) => {
			let crc = -1;
			for (const c of type + data) {
				crc ^= c.charCodeAt(0);
				for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
			}
			return imageWord(data.length) + type + data + imageWord(~crc);
		});
		return bytes.slice(0, 33) + encoded.join('') + bytes.slice(33);
	}
	if (mime === 'image/webp' && (exif || xmp)) {
		const chunk = (type, data) => type + imageWord(data.length, true) + data + (data.length % 2 ? '\0' : '');
		let body = bytes.slice(12);
		let flags = (exif ? 8 : 0) | (xmp ? 4 : 0);
		if (body.startsWith('VP8X')) body = body.slice(0, 8) + String.fromCharCode(body.charCodeAt(8) | flags) + body.slice(9);
		else {
			if (body.startsWith('VP8L') && (body.charCodeAt(12) & 16)) flags |= 16;
			body = chunk('VP8X', String.fromCharCode(flags) + '\0\0\0' + imageWord(width - 1, true).slice(0, 3) + imageWord(height - 1, true).slice(0, 3)) + body;
		}
		if (exif) body += chunk('EXIF', exif);
		if (xmp) body += chunk('XMP ', xmp);
		return 'RIFF' + imageWord(body.length + 4, true) + 'WEBP' + body;
	}
	return bytes;
}

function withImageMetadata(dataUrl, width, height, metadata = activeImageMetadata) {
	if (!Object.keys(metadata).length) return dataUrl;
	const comma = dataUrl.indexOf(',');
	const mime = dataUrl.slice(5, dataUrl.indexOf(';'));
	return dataUrl.slice(0, comma + 1) + btoa(encodeImageMetadata(atob(dataUrl.slice(comma + 1)), mime, metadata, width, height));
}

async function withImageMetadataBlob(blob, width, height, metadata = activeImageMetadata) {
	if (!Object.keys(metadata).length) return blob;
	const dataUrl = await new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
	const encoded = withImageMetadata(dataUrl, width, height, metadata);
	return new Blob([Uint8Array.from(atob(encoded.slice(encoded.indexOf(',') + 1)), c => c.charCodeAt(0))], { type: blob.type });
}
