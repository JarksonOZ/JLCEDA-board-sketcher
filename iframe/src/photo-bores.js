import { TAU } from './geometry.js';

// 沿每条射线找第一次越过半峰值的位置，避免把金属环外缘或环周的过孔当成内径。
function innerEdge({ width, data }, x, y, outer, dx, dy) {
	let peak = 0;
	let high = 0;
	const values = [];
	const light = [];
	for (let d = 0; d <= outer + 1; d += 0.5) {
		const i = 4 * (Math.floor(x + dx * d) + width * Math.floor(y + dy * d));
		// 铜、金表面的绿分量通常高于蓝分量，用它压低示意图中红色箭头的响应。
		const warm = Math.min(data[i] - data[i + 2], Math.max(35, 3 * (data[i + 1] - data[i + 2])));
		const value = data[i + 3] > 128 ? warm : 0;
		values.push(value);
		light.push(data[i + 1]);
		if (value >= 28)
			high = Math.max(high, data[i + 1]);
		peak = Math.max(peak, value);
	}
	if (peak < 35 || peak < values[0] + 21)
		return;
	let half = (peak + values[0]) / 2;
	// 浅金色焊盘经压缩后，孔壁阴影里的色度可能提前越过半峰值。
	// 在能分辨孔壁的较大金环上，同时要求亮度回升到焊盘亮度附近。
	if (outer > 10 && high >= 165 && peak < 130) {
		// 过孔边沿有时比浅金焊盘本身更偏黄，避免把暗处的色峰当作金属底色。
		let litPeak = 0;
		for (let i = 1; i < values.length; i++) {
			if (light[i] >= high * 0.85)
				litPeak = Math.max(litPeak, values[i]);
		}
		if (half > litPeak)
			half = (litPeak + values[0]) / 2;
		for (let i = 1; i < values.length; i++)
			values[i] = Math.min(values[i], half + light[i] - high * 0.85);
	}
	const edge = values.findIndex(v => v >= half);
	if (edge < 1)
		return;
	return (edge - (values[edge] - half) / (values[edge] - values[edge - 1])) / 2;
}

function fitBore(image, x, y, outer) {
	const index = 4 * (Math.floor(y) * image.width + Math.floor(x));
	const rgb = image.data.subarray(index, index + 3);
	const shadow = Math.min(...rgb) < 95;
	if (image.data[index + 3] < 128 || Math.max(...rgb) - Math.min(...rgb) > 40)
		return;
	const rays = [];
	const count = 48;
	let sum = 0;
	for (let i = 0; i < count; i++) {
		const dx = Math.cos(i * TAU / count);
		const dy = Math.sin(i * TAU / count);
		const d = innerEdge(image, x, y, outer, dx, dy);
		if (d === undefined)
			continue;
		rays.push({ dx, dy, d });
		sum += d;
	}
	if (rays.length < count * 0.9)
		return;
	let r = sum / rays.length;
	if (r < 2.5 || r < outer * 0.32 || r > outer * 0.92)
		return;
	// 首轮用径向误差的一次谐波估计孔心偏移，随后剔除局部强反光和遮挡造成的离群点。
	let sx = 0;
	let sy = 0;
	for (let pass = 0; pass < 5; pass++) {
		let sumX = 0;
		let sumY = 0;
		let sumR = 0;
		let squared = 0;
		let n = 0;
		for (const { dx, dy, d } of rays) {
			const dr = Math.hypot(d * dx - sx, d * dy - sy) - r;
			if (pass && Math.abs(dr) > Math.max(1.1, 0.19 * r))
				continue;
			sumX += dx * dr;
			sumY += dy * dr;
			sumR += dr;
			squared += dr * dr;
			n++;
		}
		if (n < count * 0.84)
			return;
		if (pass === 4) {
			const error = Math.sqrt(squared / n);
			if (error < Math.max(0.6, 0.11 * r) && Math.hypot(sx, sy) < outer * 0.25)
				return { x: x + sx, y: y + sy, r, error, uncertain: shadow || r < 4 || error > Math.max(0.55, r * 0.095) || n < count * 0.875 };
			return;
		}
		sx += 2 * sumX / n;
		sy += 2 * sumY / n;
		r += sumR / n;
	}
}

// 方形焊盘的中心也可能有高光，额外要求周围至少有一圈分散的小过孔。
function viaRing({ data, width }, x, y, outer) {
	if (outer < 8)
		return false;
	const count = 72;
	for (let k = 0.56; k < 0.86; k += 0.05) {
		const values = [];
		for (let i = 0; i < count; i++) {
			const t = i * TAU / count;
			const u = Math.floor(x + outer * k * Math.cos(t));
			const v = Math.floor(y + outer * k * Math.sin(t));
			values.push(data[4 * (v * width + u) + 1]);
		}
		const cutoff = Math.max(...values) * 0.7;
		const edges = [];
		for (let i = 0; i < count; i++) {
			if (values[i] < cutoff && values[(i + 1) % count] >= cutoff)
				edges.push(i);
		}
		if (edges.length >= 5 && edges.every((e, i) => e - (edges[i - 1] ?? edges.at(-1) - count) <= count / 3))
			return true;
	}
	return false;
}

function findRings(image, includeSquare) {
	const { width, height, data } = image;
	const mask = new Uint8Array(width * height);
	for (let i = 0; i < mask.length; i++) {
		const r = data[i * 4];
		const g = data[i * 4 + 1];
		const b = data[i * 4 + 2];
		if (data[i * 4 + 3] > 128 && r - b >= 26 && g - b >= 9 && r >= g - 6)
			mask[i] = 1;
	}
	const rings = [];
	const queue = new Uint32Array(mask.length);
	for (let start = 0; start < mask.length; start++) {
		if (!mask[start])
			continue;
		queue[0] = start;
		mask[start] = 0;
		let n = 1;
		let left = width;
		let top = height;
		let right = 0;
		let bottom = 0;
		for (let j = 0; j < n; j++) {
			const i = queue[j];
			const x = i % width;
			const y = Math.floor(i / width);
			left = Math.min(left, x);
			right = Math.max(right, x + 1);
			top = Math.min(top, y);
			bottom = Math.max(bottom, y + 1);
			for (const k of [i - width, i + width, x ? i - 1 : i, x < width - 1 ? i + 1 : i]) {
				if (!mask[k])
					continue;
				mask[k] = 0;
				queue[n++] = k;
			}
		}
		const w = right - left;
		const h = bottom - top;
		// 允许边界取整时相差一个像素，避免轻微拖动校正点就丢失长圆焊盘内的圆孔。
		if (Math.min(w, h) < 7 || Math.abs(w - h) > Math.max(w, h) * 0.3 + 1 || n < w * h * 0.1 || n > w * h * (includeSquare ? 0.95 : 0.78))
			continue;
		const x = (left + right) / 2;
		const y = (top + bottom) / 2;
		const outer = (w + h) / 4;
		if (Math.min(x, y, width - x, height - y) <= outer + 1)
			continue;
		// 检查包围椭圆以外的金属像素，排除方焊盘中央的圆形高光。
		let corners = 0;
		for (let j = 0; j < n; j++) {
			const i = queue[j];
			const u = (i % width + 0.5 - x) * 2 / w;
			const v = (Math.floor(i / width) + 0.5 - y) * 2 / h;
			if (u * u + v * v > 1.25)
				corners++;
		}
		if ((corners > n * 0.04 || n > w * h * 0.78) && !(includeSquare && viaRing(image, x, y, outer)))
			continue;
		rings.push({ x, y, outer, elongated: Math.abs(w - h) > Math.max(w, h) * 0.2 });
	}
	return rings;
}

// 透视校正仅使用圆形外环，方形焊盘不能作为校正参照。
export function metalRings(image) {
	return findRings(image, false);
}

export function detectPhotoBores(image) {
	const { width, height } = image;
	const holes = [];
	for (const { x, y, outer, elongated } of findRings(image, true)) {
		const hole = fitBore(image, x, y, outer);
		if (hole) {
			if (elongated)
				hole.uncertain = true;
			holes.push(hole);
		}
	}
	// 成组的小金属环通常是针脚。保留孤立的小孔，并按整图尺度限制过滤范围。
	if (holes.length < 4)
		return holes;
	const largest = holes.reduce((best, h) => Math.max(best, h.r), 0);
	const size = Math.sqrt(width * height);
	const small = Math.max(3, Math.min(largest * 0.35, size * 0.02), size / 110);
	const keep = holes.filter(h => h.r >= small);
	return holes.length - keep.length >= 2 && (keep.length || holes.length >= 8) ? keep : holes;
}
