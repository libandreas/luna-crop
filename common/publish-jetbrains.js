const fs = require('node:fs/promises');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { createInterface } = require('node:readline/promises');

async function main() {
	const root = path.basename(__dirname) === 'common' ? path.dirname(__dirname) : __dirname;
	const output = path.join(root, 'output-jetbrains.zip');
	const archive = await fs.readFile(output).catch(error => {
		if (error.code === 'ENOENT') throw new Error('Run JetBrains Install first to create output-jetbrains.zip.');
		throw error;
	});
	const envPath = path.join(root, '.env');
	try {
		process.loadEnvFile(envPath);
	} catch (error) {
		if (error.code !== 'ENOENT') throw error;
	}
	let token = process.env.JETBRAINS_TOKEN?.trim();
	const descriptor = await fs.readFile(path.join(root, 'src/main/resources/META-INF/plugin.xml'), 'utf8');
	const id = descriptor.match(/<id>\s*([^<]+?)\s*<\/id>/)?.[1];
	if (!id) throw new Error('Missing plugin ID in plugin.xml.');
	for (let attempt = 0; attempt < 2; attempt++) {
		if (token) {
			try {
				await submit(output, archive, id, token);
				return;
			} catch (error) {
				if (error.status !== 401 || attempt > 0) throw error;
				console.error(error.message);
			}
		}
		console.log(`Open https://plugins.jetbrains.com/author/me/tokens, create a Marketplace token and save it as JETBRAINS_TOKEN in ${envPath}.`);
		if (!process.stdin.isTTY) throw new Error('Run JetBrains Publish again after saving the token.');
		const terminal = createInterface({ input: process.stdin, output: process.stdout });
		try {
			await terminal.question('Press Enter after saving to continue publishing. ');
		} finally {
			terminal.close();
		}
		token = parseEnv(await fs.readFile(envPath, 'utf8')).JETBRAINS_TOKEN?.trim();
		if (!token) throw new Error('Missing JETBRAINS_TOKEN in ' + envPath);
	}
}

async function submit(output, archive, id, token) {
	const headers = { Authorization: 'Bearer ' + token };
	const listing = await fetch('https://plugins.jetbrains.com/api/plugins/intellij/' + encodeURIComponent(id), { headers });
	if (!listing.ok) throw Object.assign(new Error('Marketplace listing check failed for ' + id + ' | HTTP ' + listing.status + ' | ' + await listing.text()), { status: listing.status });
	const plugin = await listing.json();
	if (plugin.xmlId !== id || !plugin.id) throw new Error('Marketplace listing ID does not match ' + id);
	const form = new FormData();
	form.set('pluginId', String(plugin.id));
	if (process.env.JETBRAINS_CHANNEL?.trim()) form.set('channel', process.env.JETBRAINS_CHANNEL.trim());
	form.set('file', new Blob([archive], { type: 'application/zip' }), path.basename(output));
	console.log('Submitting ' + output + ' for ' + id);
	const response = await fetch('https://plugins.jetbrains.com/api/updates/upload', {
		method: 'POST', headers, body: form, signal: AbortSignal.timeout(30 * 60 * 1000)
	});
	const message = await response.text();
	if (!response.ok) throw Object.assign(new Error('Marketplace upload failed | HTTP ' + response.status + ' | ' + message), { status: response.status });
	console.log('Submitted | plugin=' + id + ' | response=' + message);
}

main().catch(error => {
	const pending = [{ label: 'Publish failed', error }];
	const seen = new Set();
	for (const entry of pending) {
		const failure = entry.error;
		if (seen.has(failure)) continue;
		seen.add(failure);
		const details = [entry.label, String(failure?.message ?? failure)];
		for (const field of ['name', 'code', 'errno', 'syscall', 'hostname', 'address', 'port']) {
			if (failure?.[field] !== undefined) details.push(field + '=' + String(failure[field]));
		}
		console.error(details.join(' | '));
		if (failure?.cause !== undefined) pending.push({ label: 'Cause', error: failure.cause });
		if (Array.isArray(failure?.errors)) {
			for (const nested of failure.errors) pending.push({ label: 'Underlying error', error: nested });
		}
	}
	process.exitCode = 1;
});
