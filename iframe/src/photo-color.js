// 只保留有足够色差和饱和度的像素。灰影、反光和暗色器件的色相不稳定。
function pixelHue(r, g, b, a, dark) {
	const high = Math.max(r, g, b);
	const chroma = high - Math.min(r, g, b);
	if (a < 128 || (dark ? high > 112 || chroma < Math.max(11, high * 0.15) : chroma < 33 || chroma < high * 0.3))
		return 360;
	const sector = high === r ? (g - b) / chroma : high === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
	return Math.round(360 + sector * 60) % 360;
}

function dominant({ width, height, data, sampled }, dark) {
	const size = width * height;
	// 展平时原图四周会补上三角形留白，不能要求板面占据与原图相同的比例。
	const area = sampled || size;
	const hues = new Uint16Array(size);
	const histogram = new Uint32Array(360);
	const border = new Uint32Array(360);
	for (let i = 0; i < size; i++) {
		const p = i * 4;
		const h = pixelHue(data[p], data[p + 1], data[p + 2], data[p + 3], dark);
		hues[i] = h;
		if (h === 360)
			continue;
		histogram[h]++;
		if (i < width || i >= size - width || i % width === 0 || i % width === width - 1)
			border[h]++;
	}

	// 对色相环做三角加权，避开沿图片四周大面积出现的背景色。
	const tolerance = 20;
	let hue = 0;
	let best = 0;
	for (let h = 0; h < 360; h++) {
		let score = 0;
		let edge = 0;
		for (let d = -tolerance; d <= tolerance; d++) {
			const bin = (h + d + 360) % 360;
			score += histogram[bin] * (tolerance - Math.abs(d));
			edge += border[bin];
		}
		if (edge <= (width + height) * 0.3 && score > best) {
			hue = h;
			best = score;
		}
	}
	if (best < area * tolerance * (dark ? 0.08 : 0.045))
		return null;

	// 密集的彩色尺寸线也可能占据很多像素。需要有成片的底色才能切换到实拍识别。
	const side = Math.max(6, Math.round(Math.min(width, height) * Math.sqrt(area / size) / 14));
	const columns = Math.ceil(width / side);
	const tiles = new Uint32Array(columns * Math.ceil(height / side));
	const mask = new Uint8Array(size);
	for (let i = 0; i < size; i++) {
		const distance = Math.abs(hues[i] - hue);
		// 边缘常比大面积基板更深，保留与主色相近的相邻色。
		if (hues[i] === 360 || (distance > 30 && distance < 330))
			continue;
		mask[i] = 1;
		tiles[Math.floor(i / (width * side)) * columns + Math.floor(i % width / side)]++;
	}
	const dense = tiles.filter(n => n >= side * side * (dark ? 0.65 : 0.8)).length;
	const populated = tiles.filter(n => n >= side * side * 0.5).length;
	if (dense * side * side >= area * 0.03 && best >= area * tolerance * 0.08)
		return { mask, hue, dark };
	// 元器件较密时可能只露出零散的阻焊层，要求多处仍有成片的基板底色。
	if (!dark && populated * side * side >= area * 0.08 && (hue < 25 || hue > 65))
		return { mask, hue, dark };
	return null;
}

// 粗糙背景中的零散暗点会被后续闭运算串成假板边。按局部覆盖率筛掉孤立暗点，
// 只移除缺乏支持的前景，不填充孔槽。用逐列滑动计数避免为每个像素重复遍历邻域。
function supportedPixels(mask, width, height) {
	const radius = Math.max(2, Math.round(Math.min(width, height) * 0.006));
	const side = 2 * radius + 1;
	const minimum = side * side * 0.4;
	const columns = new Uint16Array(width);
	const result = mask.slice();
	for (let y = 0; y < height; y++) {
		let count = 0;
		for (let x = 0; x < width; x++) {
			columns[x] += mask[y * width + x];
			if (y >= side)
				columns[x] -= mask[(y - side) * width + x];
			count += columns[x];
			if (x >= side)
				count -= columns[x - side];
			if (x >= side - 1 && y >= side - 1 && count < minimum)
				result[(y - radius) * width + x - radius] = 0;
		}
	}
	return result;
}

// 黑色板面与灰底色相相近。逐行估计两侧背景，按局部均值排除颗粒噪声。
// 还要同时存在足够多的金属色和连续暗部，避免把黑白线稿当成实拍。
function neutralBoard({ width, height, data, sampled }) {
	const mask = new Uint8Array(width * height);
	let metal = 0;
	let black = 0;
	let neutral = 0;
	let variation = 0;
	const strip = Math.max(3, Math.floor(width * 0.015));
	for (let y = 2; y < height - 2; y++) {
		let left = 0;
		let right = 0;
		for (let x = 0; x < strip; x++) {
			const a = (y * width + x) * 4;
			const b = (y * width + width - 1 - x) * 4;
			left += data[a + 1] / strip;
			right += data[b + 1] / strip;
			for (const i of [a, b]) {
				if (data[i + 3] > 200 && Math.abs(data[i] - data[i + 2]) < 22) {
					neutral++;
					variation += Math.abs(data[i + 1] - data[i + 1 - 4 * width]);
				}
			}
		}
		for (let x = 2; x < width - 2; x++) {
			const k = y * width + x;
			const i = 4 * k;
			if (data[i + 3] < 200)
				continue;
			const r = data[i];
			const g = data[i + 1];
			const b = data[i + 2];
			if (r > 145 && r - b > 24 && g - b > 8 && r >= g - 6) {
				metal++;
				mask[k] = 1;
				continue;
			}
			const bg = left + (right - left) * x / width;
			const level = Math.min(95, bg - 28);
			if (g > level + 12)
				continue;
			let sum = 0;
			for (let j = i - 8 * width; j <= i + 8 * width; j += width * 4)
				sum += data[j - 7] + data[j - 3] + data[j + 1] + data[j + 5] + data[j + 9];
			if (sum < level * 25 && Math.max(r, g, b) - Math.min(r, g, b) < 32) {
				mask[k] = 1;
				black++;
			}
		}
	}
	const area = sampled || mask.length;
	if (neutral >= strip * height * 1.65 && metal >= area * 0.003 && black >= area * 0.055) {
		// 两侧背景相邻像素平均亮度差较大时才去噪，光滑背景保留原边缘。
		const textured = variation > 20 * neutral;
		return { mask: textured ? supportedPixels(mask, width, height) : mask, hue: null, dark: true };
	}
	return null;
}

export function boardColor(image) {
	return dominant(image, false) ?? dominant(image, true) ?? neutralBoard(image);
}
