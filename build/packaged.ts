import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';

import extensionConfig from '../extension.json' with { type: 'json' };

import { fixUuid, packageExtension, testUuid } from './utils.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * 主逻辑方法
 */
function main() {
	if (!testUuid(extensionConfig.uuid)) {
		const newExtensionConfig = { ...extensionConfig };
		// @ts-expect-error - 从扩展配置中移除 default 属性。
		delete newExtensionConfig.default;
		newExtensionConfig.uuid = fixUuid(extensionConfig.uuid);
		fs.writeJsonSync(path.join(__dirname, '../extension.json'), newExtensionConfig, { spaces: '\t', EOL: '\n', encoding: 'utf-8' });
	}

	const rootDir = path.join(__dirname, '../');
	// 版本号以 package.json 为准。
	// 打包前同步更新 extension.json，确保两处版本号一致。
	const packageJson = fs.readJsonSync(path.join(rootDir, 'package.json')) as { version?: string };
	if (packageJson.version && packageJson.version !== extensionConfig.version) {
		fs.writeJsonSync(
			path.join(rootDir, 'extension.json'),
			{ ...extensionConfig, version: packageJson.version },
			{ spaces: '\t', EOL: '\n', encoding: 'utf-8' },
		);
		console.log(`extension.json version synced to ${packageJson.version}`);
	}
	const extensionName = extensionConfig.name ?? 'extension';
	const extensionVersion = packageJson.version ?? extensionConfig.version ?? '1.0.0';
	const outputPath = path.join(__dirname, 'dist', `${extensionName}_v${extensionVersion}.eext`);
	fs.ensureDirSync(path.dirname(outputPath));

	packageExtension(rootDir, outputPath).then(() => {
		console.log(`Packaging complete: ${outputPath}`);
	}).catch((err) => {
		console.error('Packaging failed:', err);
		process.exit(1);
	});
}

main();
