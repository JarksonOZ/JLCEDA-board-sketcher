// 只保留有足够色差和饱和度的像素。灰影、反光和暗色器件的色相不稳定。
function pixelHue(r, g, b, a, dark) {
	const high = Math.max(r, g, b);
	const chroma = high - Math.min(r, g, b);
	if (a < 128 || (dark ? high > 112 || chroma < Math.max(11, high * 0.15) : chroma < 33 || chroma < high * 0.3))
		return 360;
	const sector = high === r ? (g - b) / chroma : high === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
	return Math.round(360 + sector * 60) % 360;
}

function dominant({ width, height, data }, dark) {
	const size = width * height;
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
	if (best < size * tolerance * 0.08)
		return null;

	// 密集的彩色尺寸线也可能占据很多像素。需要有成片的底色才能切换到实拍识别。
	const side = Math.max(6, Math.round(Math.min(width, height) / 14));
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
	return dense * side * side >= size * 0.03 ? { mask, hue, dark } : null;
}

// 深色阻焊层亮度很低，绝对色差也小。常规分割无结果时单独统计暗部，避免把灰底一起纳入。
export function boardColor(image) {
	return dominant(image, false) ?? dominant(image, true);
}
