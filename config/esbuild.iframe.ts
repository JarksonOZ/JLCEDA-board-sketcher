import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import esbuild from 'esbuild';

async function buildIFrame(): Promise<void> {
	const result = await esbuild.build({
		entryPoints: ['./iframe/src/app.ts'],
		bundle: true,
		minify: false,
		sourcemap: false,
		platform: 'browser',
		format: 'iife',
		target: 'es2022',
		outfile: './iframe/app.js',
		external: ['node:module', 'node:fs', 'node:path', 'node:url'],
	});

	if (result.errors.length > 0) {
		process.exitCode = 1;
		return;
	}
	const editor = await readFile('./iframe/index.html', 'utf8');
	await writeFile('./iframe/expanded.html', editor.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-expanded="true">'));
}

void buildIFrame();
