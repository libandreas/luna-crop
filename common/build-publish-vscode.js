/*
 * Δημοσίευση VS Code με Microsoft Entra από το .env στη ρίζα του project.
 * Απαιτούνται AZURE_TENANT_ID, AZURE_CLIENT_ID και AZURE_CLIENT_SECRET.
 * Το secret που δημιουργήθηκε στις 03/11/2026 λήγει στις 02/11/2028.
 *
 * Αντικατάσταση secret πριν ή μετά τη λήξη:
 * 1. https://portal.azure.com → App registrations → VS Code Publishing.
 * 2. Certificates & secrets → Client secrets → New client secret.
 * 3. Επίλεξε διάρκεια έως 24 μήνες και πάτησε Add.
 * 4. Αντέγραψε αμέσως το Value, όχι το Secret ID. Εμφανίζεται μόνο μία φορά.
 * 5. Αντικατάστησε το AZURE_CLIENT_SECRET στο root .env κάθε σχετικού project.
 *    Τα AZURE_TENANT_ID και AZURE_CLIENT_ID παραμένουν ίδια.
 * 6. Αφού επιβεβαιώσεις ότι λειτουργεί το νέο secret, διέγραψε το παλιό στο Azure.
 * Η ίδια τιμή secret δεν ανανεώνεται. Χρειάζεται νέο secret.
 * Το access token λαμβάνεται αυτόματα, χωρίς σύνδεση στον browser.
 * Μην προσθέτεις μυστικά εδώ. Τα .env εξαιρούνται μέσω .vscodeignore/.chromeignore.
 */
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');

async function runVsce(cliPath, projectRoot, args) {
	await new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [cliPath, ...args], {
			cwd: projectRoot,
			stdio: 'inherit',
			shell: false
		});
		child.on('error', reject);
		child.on('exit', (code, signal) => {
			if (code === 0) resolve();
			else reject(new Error(`vsce ${args[0]} failed | exitCode=${code} | signal=${signal || 'none'}`));
		});
	});
}

function getEditorTargets() {
	const home = os.homedir();
	if (process.platform === 'win32') {
		const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
		const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
		return [
			{
				name: 'VS Code',
				command: 'code.cmd',
				fallbacks: [
					path.join(localAppData, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
					path.join(programFiles, 'Microsoft VS Code', 'bin', 'code.cmd')
				]
			},
			{
				name: 'RSCode',
				command: 'rscode.cmd',
				fallbacks: [
					path.join(localAppData, 'Programs', 'RSCode', 'bin', 'rscode.cmd'),
					path.join(programFiles, 'RSCode', 'bin', 'rscode.cmd')
				]
			}
		];
	}
	if (process.platform === 'darwin') {
		return [
			{
				name: 'VS Code',
				command: 'code',
				fallbacks: [
					'/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
					path.join(home, 'Applications', 'Visual Studio Code.app', 'Contents', 'Resources', 'app', 'bin', 'code')
				]
			},
			{
				name: 'RSCode',
				command: 'rscode',
				fallbacks: [
					'/Applications/RSCode.app/Contents/Resources/app/bin/rscode',
					path.join(home, 'Applications', 'RSCode.app', 'Contents', 'Resources', 'app', 'bin', 'rscode')
				]
			}
		];
	}
	return [
		{ name: 'VS Code', command: 'code', fallbacks: [] },
		{ name: 'RSCode', command: 'rscode', fallbacks: [] }
	];
}

function runCommand(command, args, cwd) {
	return new Promise((resolve, reject) => {
		const isWinCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
		const executable = isWinCmd ? (process.env.ComSpec || 'cmd.exe') : command;
		const finalArgs = isWinCmd ? ['/d', '/c', command, ...args] : args;
		const child = spawn(executable, finalArgs, {
			cwd,
			stdio: 'inherit',
			shell: false
		});
		child.on('error', reject);
		child.on('exit', (code, signal) => {
			if (code === 0) resolve();
			else {
				const error = new Error(`Command failed | command=${command} | exitCode=${code} | signal=${signal || 'none'}`);
				error.exitCode = code;
				reject(error);
			}
		});
	});
}

async function resolveEditorCommand(target) {
	const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
	for (const dir of pathEntries) {
		const candidate = path.join(dir, target.command);
		try {
			await fs.access(candidate);
			return candidate;
		} catch {}
	}
	for (const fallback of target.fallbacks) {
		try {
			await fs.access(fallback);
			return fallback;
		} catch {}
	}
	return null;
}

async function installVsixLocally(outputPath, projectRoot) {
	for (const target of getEditorTargets()) {
		const command = await resolveEditorCommand(target);
		if (!command) {
			console.log(`Install skipped | editor=${target.name} | reason=CLI not found`);
			continue;
		}
		try {
			console.log(`Install | editor=${target.name} | command=${command} | package=${outputPath}`);
			await runCommand(command, ['--install-extension', outputPath, '--force'], projectRoot);
			console.log(`Installed | editor=${target.name} | package=${outputPath}`);
		} catch (error) {
			console.error(`Install failed | editor=${target.name} | reason=${error.message}`);
			process.exitCode = 1;
		}
	}
}

async function main() {
	if (process.argv.length > 2) throw new Error('Place this script in the target project root or its common folder and run it without arguments.');
	const projectRoot = path.basename(__dirname).toLowerCase() === 'common' ? path.dirname(__dirname) : __dirname;
	process.loadEnvFile(path.join(projectRoot, '.env'));
	const missing = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET'].filter(name => !process.env[name]?.trim());
	if (missing.length) throw new Error(`Missing publishing credentials in root .env: ${missing.join(', ')}`);
	const folderName = path.basename(projectRoot);
	const entries = await fs.readdir(projectRoot);
	const packagePath = path.join(projectRoot, 'package.json');
	const packageJson = JSON.parse((await fs.readFile(packagePath, 'utf8')).replace(/^\uFEFF/, ''));
	if (!packageJson.engines?.vscode || !packageJson.publisher || !packageJson.name || !/^\d+\.\d+\.\d+$/.test(packageJson.version)) {
		throw new Error(`Missing VS Code engine, publisher, name, or numeric version in ${packagePath}.`);
	}
	await fs.access(path.join(projectRoot, '.vscodeignore'));
	const requireFromProject = createRequire(packagePath);
	const cliPath = requireFromProject.resolve('@vscode/vsce/vsce');
	const vsceRoot = path.dirname(cliPath);
	const { getAzureCredentialAccessToken } = require(path.join(vsceRoot, 'out/auth.js'));
	const { getGalleryAPI } = require(path.join(vsceRoot, 'out/util.js'));
	const extensionId = `${packageJson.publisher}.${packageJson.name}`;
	const lockPath = path.join(projectRoot, 'package-lock.json');
	const lockJson = entries.includes('package-lock.json')
		? JSON.parse((await fs.readFile(lockPath, 'utf8')).replace(/^\uFEFF/, ''))
		: null;
	const dateParts = new Intl.DateTimeFormat('en-GB', {
		timeZone: 'Europe/Athens', year: 'numeric', month: 'numeric'
	}).formatToParts(new Date());
	const year = Number(dateParts.find(part => part.type === 'year').value) % 100;
	const month = Number(dateParts.find(part => part.type === 'month').value);
	const [previousYear, previousMonth, previousPatch] = packageJson.version.split('.').map(Number);
	const patch = previousYear === year && previousMonth === month ? previousPatch + 1 : 0;
	const version = `${year}.${month}.${patch}`;
	packageJson.version = version;
	await fs.writeFile(packagePath, `${JSON.stringify(packageJson, null, '\t')}\n`, 'utf8');
	if (lockJson) {
		lockJson.version = version;
		if (lockJson.packages?.['']) lockJson.packages[''].version = version;
		await fs.writeFile(lockPath, `${JSON.stringify(lockJson, null, '\t')}\n`, 'utf8');
	}

	for (const fileName of entries.filter(name => /^manifest(?:-\d+)?\.webmanifest$/i.test(name))) {
		const manifestPath = path.join(projectRoot, fileName);
		const manifest = JSON.parse((await fs.readFile(manifestPath, 'utf8')).replace(/^\uFEFF/, ''));
		manifest.version = version;
		await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, '\t')}\n`, 'utf8');
	}

	const outputPath = path.join(projectRoot, 'output.vsix');
	console.log(`Build | project=${folderName} | version=${version} | output=${outputPath}`);
	await runVsce(cliPath, projectRoot, [
		'package', '--dependencies', '--allow-missing-repository', '--out', outputPath
	]);
	console.log(`Package saved | output=${outputPath}`);
	await installVsixLocally(outputPath, projectRoot);
	try {
		console.log(`Έλεγχος καταχώρισης | extension=${extensionId}`);
		const accessToken = await getAzureCredentialAccessToken();
		const gallery = await getGalleryAPI(accessToken);
		try {
			const extension = await gallery.getExtension(null, packageJson.publisher, packageJson.name);
			if (!extension?.extensionId) throw new Error('Το Marketplace δεν επέστρεψε αναγνωριστικό υπάρχουσας επέκτασης.');
		} catch (error) {
			if (error.statusCode === 404) {
				console.log(`Δεν έγινε upload | Δεν βρέθηκε προσβάσιμη αρχική καταχώριση για ${extensionId}. Δημιούργησέ την πρώτα στο https://marketplace.visualstudio.com/manage/publishers/${packageJson.publisher} και έλεγξε τα δικαιώματα της εφαρμογής. | package=${outputPath}`);
				return;
			}
			throw error;
		}
		console.log(`Η καταχώριση βρέθηκε | extension=${extensionId}`);
		console.log(`Publish | extension=${packageJson.publisher}.${packageJson.name} | version=${version}`);
		await runVsce(cliPath, projectRoot, ['publish', '--azure-credential', '--packagePath', outputPath]);
		console.log(`Published | extension=${packageJson.publisher}.${packageJson.name} | version=${version} | package=${outputPath}`);
	} catch (error) {
		console.error(`Publish failed | package=${outputPath} | reason=${error.message}`);
		process.exitCode = 1;
	}
}

main().catch(error => {
	console.error(`Build and publish stopped | reason=${error.message}`);
	process.exitCode = 1;
});
