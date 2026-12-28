const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const root = path.basename(__dirname) === 'common' ? path.dirname(__dirname) : __dirname;
const windows = process.platform === 'win32';
const linuxData = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');

function findWebStorm() {
	const readProduct = home => JSON.parse(fs.readFileSync(path.join(home, 'product-info.json'), 'utf8'));
	const installations = [];
	const folders = windows ? [
		path.join(process.env.ProgramFiles, 'JetBrains'),
		path.join(process.env.LOCALAPPDATA, 'Programs'),
		path.join(process.env.LOCALAPPDATA, 'JetBrains', 'Toolbox', 'apps')
	] : ['/opt', '/usr/local', path.join(linuxData, 'JetBrains', 'Toolbox', 'apps'), '/snap/webstorm'];
	for (const folder of folders) {
		if (!fs.existsSync(folder)) continue;
		for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
			const home = path.join(folder, entry.name);
			if (!fs.existsSync(path.join(home, 'product-info.json'))) continue;
			const product = readProduct(home);
			if (product.productCode === 'WS') installations.push({ home, product });
		}
	}
	installations.sort((a, b) => b.product.buildNumber.localeCompare(a.product.buildNumber, 'en', { numeric: true }));
	if (!installations.length) throw new Error('WebStorm was not found. Searched: ' + folders.join(', '));
	return installations[0];
}

function main() {
	const { home, product } = findWebStorm();
	const javaName = windows ? 'java.exe' : 'java';
	const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', javaName) : javaName;
	const processes = windows
		? execFileSync('tasklist.exe', ['/fo', 'csv', '/nh'], { encoding: 'utf8' })
		: execFileSync('ps', ['-u', String(process.getuid()), '-ww', '-o', 'args='], { encoding: 'utf8' });
	const running = windows ? /^"webstorm(?:64)?\.exe"/im.test(processes)
		: /(?:^|\/)webstorm(?:\.sh)?(?:\s|$)|\s-Didea\.paths\.selector=WebStorm\S*/im.test(processes);
	if (running) {
		throw new Error('Close WebStorm to update the plugin, then run JetBrains Install again.');
	}
	execFileSync(java, ['-version'], { stdio: 'inherit' });

	const gradleFile = path.join(root, 'build.gradle.kts');
	const source = fs.readFileSync(gradleFile, 'utf8');
	const versionRule = /^version\s*=\s*"(\d+)\.(\d+)\.(\d+)"/m;
	const previous = source.match(versionRule);
	if (!previous) throw new Error('Missing numeric version in build.gradle.kts.');
	const parts = new Intl.DateTimeFormat('en-GB', {
		timeZone: 'Europe/Athens', year: '2-digit', month: 'numeric'
	}).formatToParts(new Date());
	const year = Number(parts.find(part => part.type === 'year').value);
	const month = Number(parts.find(part => part.type === 'month').value);
	const patch = Number(previous[1]) === year && Number(previous[2]) === month ? Number(previous[3]) + 1 : 0;
	const version = [year, month, patch].join('.');
	fs.writeFileSync(gradleFile, source.replace(versionRule, 'version = "' + version + '"'));
	for (const name of fs.readdirSync(root).filter(name => /^manifest(?:-\d+)?\.webmanifest$/.test(name))) {
		const file = path.join(root, name);
		const manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
		manifest.version = version;
		fs.writeFileSync(file, JSON.stringify(manifest, null, '\t') + '\n');
	}

	const options = { cwd: root, env: { ...process.env, WEBSTORM_HOME: home } };
	const wrapper = ['-Xmx64m', '-Xms64m', '-jar', 'gradle/wrapper/gradle-wrapper.jar'];
	console.log('Building version ' + version + ' for ' + product.dataDirectoryName);
	execFileSync(java, [...wrapper, 'clean', 'buildPlugin', '--no-build-cache', '--rerun-tasks', '--console=plain'], {
		...options, stdio: 'inherit'
	});
	const properties = execFileSync(java, [...wrapper, '-q', ':properties', '--property', 'buildDir'], {
		...options, encoding: 'utf8'
	});
	const buildDir = properties.match(/^buildDir: (.+)$/m);
	if (!buildDir) throw new Error('Gradle did not report its build directory.');
	const distributions = path.join(buildDir[1].trim(), 'distributions');
	const archives = fs.readdirSync(distributions).filter(name => name.endsWith('.zip'));
	if (archives.length !== 1) throw new Error('Expected one plugin ZIP in ' + distributions);
	const output = path.join(root, 'output-jetbrains.zip');
	fs.copyFileSync(path.join(distributions, archives[0]), output);

	const archiveTool = windows ? 'tar.exe' : 'unzip';
	const archiveName = path.basename(output);
	const files = execFileSync(archiveTool, [windows ? '-tf' : '-Z1', archiveName], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/);
	const plugin = files[0].split('/')[0];
	if (!/^[\w.-]+$/.test(plugin) || plugin === '.' || plugin === '..' ||
		files.some(file => !file.startsWith(plugin + '/') || /[\\:]|(?:^|\/)\.\.(?:\/|$)/.test(file))) {
		throw new Error('Unexpected plugin directory in ' + output);
	}
	const plugins = path.join(windows ? process.env.APPDATA : linuxData, 'JetBrains', product.dataDirectoryName, 'plugins');
	const lib = path.join(plugins, plugin, 'lib');
	const previousJars = fs.existsSync(lib) ? fs.readdirSync(lib).filter(name => name.endsWith('.jar')) : [];
	fs.mkdirSync(plugins, { recursive: true });
	const extract = windows ? ['-xf', archiveName, '-C', plugins] : ['-oq', archiveName, '-d', plugins];
	execFileSync(archiveTool, extract, { cwd: root, stdio: 'inherit' });
	for (const name of previousJars) {
		if (!files.includes([plugin, 'lib', name].join('/'))) fs.unlinkSync(path.join(lib, name));
	}
	console.log('Installed ' + plugin + ' ' + version + ' in ' + plugins + '. Open WebStorm to use it.');
	console.log('Package saved | ' + output);
}

try {
	main();
} catch (error) {
	console.error('Build and install failed | ' + error.message);
	process.exitCode = 1;
}
