import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(root, 'build', 'packaged.ts'), 'utf8');
const outputDirCreation = /(?:ensureDirSync|mkdirsSync|mkdirSync)\s*\(\s*path\.dirname\(outputPath\)/;
assert.match(source, outputDirCreation, 'packager must create the output directory before writing the archive');

const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
const json = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const { name, version } = json('package.json');
const lock = json('package-lock.json');
const manifest = json('extension.json');
const fileName = `${name}_v${version}.eext`;
assert.equal(lock.version, version);
assert.equal(lock.packages[''].version, version);
assert.equal(manifest.version, version);
assert.equal(manifest.name, name);
assert.match(manifest.name, /^[a-z0-9-]{5,30}$/);
assert.match(manifest.uuid, /^[a-z0-9]{32}$/);
assert.ok(manifest.displayName.trim() && manifest.description.trim() && manifest.license.trim());
assert.ok([manifest.categories].flat().includes('PCB'));
assert.ok(manifest.repository.type && manifest.repository.url);
assert.ok(readme.includes(`${manifest.repository.url}/releases`));
assert.ok(readme.includes(fileName));
assert.ok(!readme.includes(`v${version}_marketplace.eext`));
assert.ok(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').includes(`## ${version} ·`));
const archive = await JSZip.loadAsync(readFileSync(path.join(root, 'build/dist', fileName)), { checkCRC32: true });
for (const file of ['extension.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'iframe/index.html', 'iframe/expanded.html', 'iframe/app.js', 'iframe/style.css', 'iframe/inspector.css', 'iframe/settings.css', 'iframe/vendor/planegcs.wasm', 'iframe/vendor/planegcs-license.txt']) {
	assert.deepEqual(await archive.file(file).async('nodebuffer'), readFileSync(path.join(root, file)), file);
}
const index = await archive.file('iframe/index.html').async('string');
const expanded = await archive.file('iframe/expanded.html').async('string');
assert.equal(expanded.replace(' data-expanded="true"', ''), index, 'fullscreen must use the same workspace');
for (const file of ['style.css', 'inspector.css', 'settings.css'])
	assert.ok(index.includes(`href="/iframe/${file}"`));
assert.ok(!Object.keys(archive.files).some(k => /^(?:docs\/plans|node_modules|\.git|\.vscode|scripts|iframe\/src)\//.test(k)));
const logo = await archive.file(manifest.images.logo.replace(/^\.\//, '')).async('nodebuffer');
assert.ok(logo.length <= 5 * 1024 ** 2);
assert.equal(logo.readUInt32BE(16), logo.readUInt32BE(20));
assert.ok(logo.readUInt32BE(16) >= 200);

// The marketplace resolves README images from the package, including linked previews.
const media = [...readme.matchAll(/(!?)\[[^\]\n]*\]\(([^)\n]+)\)/g)]
	.filter(([, inline, target]) => inline || /\.(?:gif|png|jpe?g|webp|svg)(?:[?#]|$)/i.test(target));
assert.ok(media.some(([, inline, target]) => inline && target !== manifest.images.logo.replace(/^\.\//, '')), 'README needs an inline demo');
for (const [, , target] of media) {
	assert.match(target, /^images\/[\w.-]+\.(?:gif|png|jpe?g)$/i, 'README images must use package-relative images/ paths');
	const image = archive.file(target);
	assert.ok(image, `README image missing from package: ${target}`);
	const bytes = await image.async('nodebuffer');
	assert.ok(bytes.length > 0, target);
	assert.deepEqual(bytes, readFileSync(path.join(root, target)), target);
}

// Exercise the actual bundled entry against both host API branches.
const calls = { registrations: 0, windows: [], warnings: [] };
const eda = {
	pcb_RightClickMenu: { insertMenuItem: async () => ++calls.registrations >= 2 },
	dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ documentType: 3 }) },
	sys_Window: { getViewportSize: () => ({ width: 1280, height: 720 }) },
	sys_IFrame: {
		openIFrame: async (...args) => {
			calls.windows.push(args);
			return false;
		},
	},
	sys_Dialog: { showInformationMessage: msg => calls.warnings.push(msg) },
};
const entry = `${manifest.entry.replace(/^\.\//, '')}.js`;
const code = await archive.file(entry).async('string');
const plugin = vm.runInNewContext(`${code}\nedaEsbuildExportName`, { eda });
await plugin.activate();
await plugin.activate();
await plugin.activate();
assert.equal(calls.registrations, 2);
const command = manifest.headerMenus.pcb[0].menuItems[0].registerFn;
await plugin[command]();
assert.deepEqual(calls.windows[0].slice(0, 3), ['/iframe/index.html', 1180, 672]);
assert.equal(calls.warnings.length, 1);
delete eda.sys_Window;
await plugin[command]();
assert.deepEqual(calls.windows[1].slice(1, 3), [1180, 760]);
eda.dmt_SelectControl.getCurrentDocumentInfo = async () => null;
await plugin[command]();
assert.equal(calls.windows.length, 2);
assert.match(calls.warnings.at(-1), /PCB/);
console.log('Release readiness smoke test passed');
