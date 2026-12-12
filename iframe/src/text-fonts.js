import opentype from 'opentype.js';

const bundled = new Map();
const imported = new Map();
let lookup;

function fontDB() {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open('board-sketch-text-fonts', 1);
		request.onupgradeneeded = () => request.result.createObjectStore('fonts', { keyPath: 'id' });
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}
async function storedFonts() {
	const db = await fontDB();
	try {
		return await new Promise((resolve, reject) => {
			const request = db.transaction('fonts').objectStore('fonts').getAll();
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}
	finally {
		db.close();
	}
}
export function loadTextFonts(host) {
	return lookup ??= (async () => {
		for (const weight of ['regular', 'bold']) {
			const url = `/iframe/fonts/board-sketch-text-${weight}.woff`;
			const file = host ? await host.sys_FileSystem.getExtensionFile(url) : await fetch(url);
			if (!file)
				throw new Error('扩展缺少内置草图字体');
			bundled.set(weight, opentype.parse(await file.arrayBuffer(), { lowMemory: true }));
		}
		for (const record of await storedFonts().catch(() => [])) {
			try {
				imported.set(record.id, { name: record.name, font: opentype.parse(record.bytes, { lowMemory: true }) });
			}
			catch { /* A damaged local font does not prevent the editor from opening. */ }
		}
	})();
}
export const vectorFonts = () => [['builtin', '内置无衬线'], ...[...imported].map(([id, item]) => [id, item.name])];

export async function importTextFont(file) {
	if (!file || file.size > 32 * 1024 * 1024)
		throw new Error('请选择不超过 32 MB 的 TTF、OTF 或 WOFF 文件');
	const bytes = await file.arrayBuffer();
	let font;
	try {
		font = opentype.parse(bytes, { lowMemory: true });
	}
	catch {
		throw new Error('无法解析字体，请选择 TTF、OTF 或 WOFF 字体');
	}
	const name = font.names.fullName?.['zh-CN'] ?? font.names.fullName?.en ?? file.name;
	let hash = 2166136261;
	for (const number of new Uint8Array(bytes))
		hash = Math.imul(hash ^ number, 16777619);
	const id = `font-${bytes.byteLength}-${(hash >>> 0).toString(16)}`;
	const db = await fontDB();
	try {
		await new Promise((resolve, reject) => {
			const tx = db.transaction('fonts', 'readwrite');
			tx.objectStore('fonts').put({ id, name, bytes });
			tx.oncomplete = resolve;
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
	}
	finally {
		db.close();
	}
	imported.set(id, { name, font });
	return id;
}
export function letterFont(id, bold) {
	const font = id && id !== 'builtin' ? imported.get(id)?.font : bundled.get(bold ? 'bold' : 'regular');
	if (!font)
		throw new Error(id && id !== 'builtin' ? '此文字的字体尚未导入，请重新导入字体文件' : '内置草图字体尚未载入');
	return font;
}
