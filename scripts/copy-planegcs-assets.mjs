import { copyFile, mkdir } from 'node:fs/promises';

await mkdir(new URL('../iframe/vendor/', import.meta.url), { recursive: true });
await copyFile(
	new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url),
	new URL('../iframe/vendor/planegcs.wasm', import.meta.url),
);
await copyFile(
	new URL('../node_modules/@salusoft89/planegcs/LICENSE', import.meta.url),
	new URL('../iframe/vendor/planegcs-license.txt', import.meta.url),
);
