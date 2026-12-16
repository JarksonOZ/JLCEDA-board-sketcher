// 银色焊盘常只有相对的两段高光，先提取中性色亮斑，再检查两段是否属于同一孔环。
function highlights({ width, height, data }) {
	const mask = new Uint8Array(width * height);
	for (let i = 0; i < mask.length; i++) {
		const r = data[i * 4];
		const g = data[i * 4 + 1];
		const b = data[i * 4 + 2];
		const min = Math.min(r, g, b);
		if (data[i * 4 + 3] > 128 && min >= 113 && Math.max(r, g, b) - min < 50)
			mask[i] = 1;
	}
	const arcs = [];
	const queue = new Uint32Array(mask.length);
	for (let start = 0; start < mask.length; start++) {
		if (!mask[start])
			continue;
		let left = width;
		let top = height;
		let right = 0;
		let bottom = 0;
		let peak = 0;
		let n = 1;
		queue[0] = start;
		mask[start] = 0;
		for (let j = 0; j < n; j++) {
			const i = queue[j];
			const x = i % width;
			const y = Math.floor(i / width);
			left = Math.min(left, x);
			top = Math.min(top, y);
			right = Math.max(right, x + 1);
			bottom = Math.max(bottom, y + 1);
			peak = Math.max(peak, data[4 * i + 1]);
			for (const k of [i - width, i + width, x ? i - 1 : i, x < width - 1 ? i + 1 : i]) {
				if (!mask[k])
					continue;
				mask[k] = 0;
				queue[n++] = k;
			}
		}
		const w = right - left;
		const h = bottom - top;
		const span = Math.max(w, h);
		if (n >= 9 && span >= 6 && span < Math.min(width, height) * 0.25 && peak >= 170)
			arcs.push({ left, top, right, bottom, w, h, n, peak, x: (left + right) / 2, y: (top + bottom) / 2 });
	}
	return arcs;
}

// 先排除方形边角和中心亮斑，再沿径向确认暗孔、银环、深色阻焊的明暗顺序。
function hasSilverRim({ width, height, data }, x, y, rx, ry) {
	if (x < rx * 1.25 || x + rx * 1.25 >= width || y < ry * 1.25 || y + ry * 1.25 >= height)
		return false;
	if (data[4 * (Math.floor(y) * width + Math.floor(x)) + 3] <= 128)
		return false;
	const light = (u, v) => data[4 * (Math.floor(y + v * ry) * width + Math.floor(x + u * rx)) + 1];
	if (Math.min(light(-0.92, -0.92), light(-0.92, 0.92), light(0.92, -0.92), light(0.92, 0.92)) >= 115)
		return false;
	for (let j = y - ry; j < y + ry; j++) {
		for (let i = x - rx; i < x + rx; i++) {
			if (data[4 * (j * width + i) + 1] >= 125 && ((i + 0.5 - x) / rx) ** 2 + ((j + 0.5 - y) / ry) ** 2 < 0.2)
				return false;
		}
	}
	let support = 0;
	for (let i = 0; i < 32; i++) {
		const u = Math.cos(Math.PI * i / 16);
		const v = Math.sin(Math.PI * i / 16);
		const sample = t => light(t * u, t * v);
		if (sample(0.35) < 100 && sample(1.22) < 100 && Math.max(sample(0.65), sample(0.82), sample(1)) > 150)
			support++;
	}
	return support >= 16;
}

// 仅返回原图像素坐标，供人工校准时吸附。反光不能确定实际孔径或是否穿透。
export function silverCenters(image) {
	const arcs = highlights(image);
	const centers = [];
	for (let i = 0; i < arcs.length; i++) {
		const a = arcs[i];
		// 连通块按最上行排序。先检查完整圆环，再与附近的弧形反光配对。
		for (let j = i; j < arcs.length; j++) {
			const b = arcs[j];
			if (b.top > a.bottom + 2 * Math.max(a.w, a.h))
				break;
			if (Math.max(a.peak, b.peak) < 224)
				continue;
			const left = Math.min(a.left, b.left);
			const w = Math.max(a.right, b.right) - left;
			const h = Math.max(a.bottom, b.bottom) - a.top;
			if (Math.min(w, h) < 10 || Math.min(w, h) < 0.7 * Math.max(w, h))
				continue;
			if (a !== b) {
				const vertical = Math.abs(a.x - b.x) < w * 0.22 && Math.min(a.w, b.w) > w * 0.52;
				const horizontal = Math.abs(a.y - b.y) < h * 0.22 && Math.min(a.h, b.h) > h * 0.52;
				if (!vertical && !horizontal)
					continue;
			}
			const density = (a.n + (a === b ? 0 : b.n)) / (w * h);
			if (density < 0.21 || density > 0.65)
				continue;
			const x = left + w / 2;
			const y = a.top + h / 2;
			if (hasSilverRim(image, x, y, w / 2, h / 2))
				centers.push({ x, y });
		}
	}
	return centers;
}
