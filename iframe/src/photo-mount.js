import { dist, dot, nearestPiece, sub, TAU, xy } from './geometry.js';
import { loopInfo, pointInside } from './topology.js';

// 只用明暗梯度的方向寻找圆心。亮孔、暗孔及只有一侧反光的孔壁共用这一步。
function centers(image, min, max) {
	const { width, height, data } = image;
	const step = Math.max(1, Math.floor(min / 5), Math.floor(Math.max(width, height) / 900));
	const w = Math.floor(width / step);
	const h = Math.floor(height / step);
	const light = new Uint8Array(w * h);
	const votes = new Uint16Array(w * h);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = 4 * (x * step + y * step * width);
			light[x + y * w] = data[i + 3] < 64 ? 255 : (data[i] + data[i + 1] * 2 + data[i + 2]) / 4;
		}
	}
	for (let y = 1; y < h - 1; y++) {
		for (let x = 1; x < w - 1; x++) {
			const i = x + y * w;
			const a = light[i + w + 1] - light[i - w - 1];
			const b = light[i - w + 1] - light[i + w - 1];
			const u = a + b + 2 * (light[i + 1] - light[i - 1]);
			const v = a - b + 2 * (light[i + w] - light[i - w]);
			const d = Math.sqrt(u * u + v * v);
			if (d < 112)
				continue;
			for (let r = min / step; r <= max / step; r++) {
				const dx = Math.round(u * r / d);
				const dy = Math.round(v * r / d);
				if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h)
					votes[i + dx + dy * w]++;
				if (x - dx >= 0 && x - dx < w && y - dy >= 0 && y - dy < h)
					votes[i - dx - dy * w]++;
			}
		}
	}
	const peaks = [];
	for (let i = w + 1; i < votes.length - w - 1; i++) {
		if (votes[i] < 16 || votes[i] < votes[i - 1] || votes[i] <= votes[i + 1] || votes[i] < votes[i - w] || votes[i] <= votes[i + w])
			continue;
		let weight = 0;
		let sx = 0;
		let sy = 0;
		for (let y = -2; y <= 2; y++) {
			for (let x = -2; x <= 2; x++) {
				const n = (votes[i + y * w + x] || 0) ** 2;
				sx += n * x;
				sy += n * y;
				weight += n;
			}
		}
		peaks.push({ x: (i % w + sx / weight) * step + 0.5, y: (Math.floor(i / w) + sy / weight) * step + 0.5, weight });
	}
	const result = [];
	for (const p of peaks.sort((a, b) => b.weight - a.weight)) {
		if (!result.some(q => dist(p, q) < min * 0.65))
			result.push(p);
		if (result.length >= 240)
			break;
	}
	return result;
}

const rays = Array.from({ length: 48 }, (_, i) => xy(Math.cos(i * TAU / 48), Math.sin(i * TAU / 48)));

// 对比圆周两侧的颜色，寻找同一半径上连续出现的边缘。先找内径，再排除外侧焊环。
function rim({ width, height, data }, p, min, max) {
	const limit = Math.min(max, p.x - 1, p.y - 1, width - p.x - 1, height - p.y - 1);
	if (limit < min)
		return;
	const at = (q, d) => 4 * (Math.floor(p.x + q.x * d) + width * Math.floor(p.y + q.y * d));
	const gap = Math.max(1, min / 7);
	const contrast = (q, d) => {
		const i = at(q, d - gap);
		const j = at(q, d + gap);
		return Math.max(Math.abs(data[i] - data[j]), Math.abs(data[i + 1] - data[j + 1]), Math.abs(data[i + 2] - data[j + 2]));
	};
	let best = 0;
	let radius;
	for (let d = min; d + gap <= limit; d += gap) {
		let sum = 0;
		for (const q of rays)
			sum += Math.min(1, contrast(q, d) / 72);
		const strength = sum / rays.length;
		if (strength > best && strength > 0.58) {
			best = strength;
			radius = d;
		}
		if (best > 0.78 && strength < best * 0.7)
			break;
	}
	if (!radius)
		return;
	let x = 0;
	let y = 0;
	let r = 0;
	let n = 0;
	const offsets = [];
	const spread = Math.max(2, radius * 0.18);
	for (const q of rays) {
		let peak = 34;
		let t;
		for (let d = -spread; d <= spread; d += 0.5) {
			if (radius + d + gap > limit)
				continue;
			const score = contrast(q, radius + d) / (1 + (d / spread) ** 2);
			if (score > peak) {
				t = d;
				peak = score;
			}
		}
		if (t === undefined)
			continue;
		offsets.push({ q, t });
		x += q.x * t;
		y += q.y * t;
		r += t;
		n++;
	}
	if (n < rays.length * 0.74)
		return;
	x *= 2 / n;
	y *= 2 / n;
	r /= n;
	const error = Math.sqrt(offsets.reduce((s, { q, t }) => s + (t - x * q.x - y * q.y - r) ** 2, 0) / n);
	if (error > Math.max(1.05, radius * 0.08))
		return;
	return { x: p.x + x, y: p.y + y, r: radius + r, error, strength: best };
}

// 孔内应有一片连续的暗部或底色。检查内外两侧可以排除环形焊盘外缘和元件内部文字。
function profile({ width, height, data }, p) {
	let neutral = 0;
	let metal = 0;
	let light = 0;
	let square = 0;
	for (const q of rays) {
		const at = (t) => {
			const x = Math.floor(p.x + q.x * p.r * t);
			const y = Math.floor(p.y + q.y * p.r * t);
			return x >= 0 && y >= 0 && x < width && y < height ? 4 * (x + y * width) : -1;
		};
		const i = at(0.48);
		const g = data[i + 1];
		light += g;
		square += g * g;
		if (Math.max(data[i], g, data[i + 2]) - Math.min(data[i], g, data[i + 2]) < 48)
			neutral++;
		const j = at(1.16);
		if (data[j] > 140 && data[j] - data[j + 2] > 23 && data[j + 1] - data[j + 2] > 8)
			metal++;
	}
	const mean = light / rays.length;
	const deviation = Math.sqrt(square / rays.length - mean ** 2);
	return { neutral: neutral / rays.length, metal: metal / rays.length, mean, deviation };
}

// 两个大孔之间夹着一排小焊孔，可能是接插件的固定脚。保留候选，避免自动挖槽。
function flanksPins(a, b, peaks) {
	if (Math.min(a.metal, b.metal) < 0.55)
		return false;
	const v = sub(b, a);
	const length = dist(a, b);
	if (length < 5 * a.r || length > 18 * a.r)
		return false;
	const pins = peaks.filter((p) => {
		if (p.r > Math.min(a.r, b.r) * 0.75 || p.metal < 0.4)
			return false;
		const u = sub(p, a);
		const along = dot(u, v) / length;
		return along > a.r && along < length - b.r && Math.abs(u.x * v.y - u.y * v.x) < length * a.r * 0.65;
	});
	return pins.length >= 2;
}

// 斜拍时圆心投票容易落在椭圆的两个焦点附近。补充检查亮焊环包围的连续暗区，
// 遮挡较多或偏心较大的开口仅供校准后核对，绝不按对称位置造孔。
function shadowed({ width, height, data }, min, max) {
	const dark = new Uint8Array(width * height);
	for (let i = 0; i < dark.length; i++)
		dark[i] = Number(data[i * 4 + 1] < 145 && data[i * 4 + 3] > 128);
	const queue = new Uint32Array(dark.length);
	const seeds = [];
	for (let i = 0; i < dark.length; i++) {
		if (!dark[i])
			continue;
		let n = 1;
		let x = 0;
		let y = 0;
		let left = width;
		let right = 0;
		let top = height;
		let bottom = 0;
		queue[0] = i;
		dark[i] = 0;
		for (let k = 0; k < n; k++) {
			const j = queue[k];
			const u = j % width;
			const v = Math.floor(j / width);
			left = Math.min(left, u);
			top = Math.min(top, v);
			right = Math.max(right, u + 1);
			bottom = Math.max(bottom, v + 1);
			x += u + 0.5;
			y += v + 0.5;
			for (const index of [j - width, j + width, u ? j - 1 : j, u + 1 < width ? j + 1 : j]) {
				if (!dark[index])
					continue;
				queue[n++] = index;
				dark[index] = 0;
			}
		}
		const w = right - left;
		const h = bottom - top;
		const r = Math.sqrt(n / Math.PI);
		if (r < min || r > max || Math.min(w, h) < 0.62 * Math.max(w, h) || n < w * h * 0.65 || n > w * h * 0.88)
			continue;
		x /= n;
		y /= n;
		let support = 0;
		for (const q of rays) {
			const u = Math.floor(x + 0.57 * q.x * w);
			const v = Math.floor(y + 0.57 * q.y * h);
			if (u < 0 || u >= width || v < 0 || v >= height)
				continue;
			const j = 4 * (u + width * v);
			if (data[j] > 170 && data[j] - data[j + 2] > 26 && data[j + 1] - data[j + 2] > 10)
				support++;
		}
		if (support > 0.67 * rays.length)
			seeds.push({ x, y, r, strength: support / rays.length, error: Math.abs(w - h) / 4, shadow: true });
		else if (Math.abs(w - h) < 0.1 * r && Math.abs(r - w / 2) < 0.5)
			seeds.push({ x, y });
	}
	// 密集网孔可能产生大量相同种子，优先保留有孔环证据的位置。
	return seeds.length > 240 ? seeds.sort((a, b) => (b.strength || 0) - (a.strength || 0)).slice(0, 240) : seeds;
}

export function mountingHoles(image, photo) {
	const { segments } = photo.outer;
	const { box } = loopInfo(segments);
	const size = Math.min(box.maxX - box.minX, box.maxY - box.minY);
	const min = Math.max(5, size * 0.022);
	const max = size * 0.11;
	const result = [];
	for (const p of [...shadowed(image, min, max), ...centers(image, min, max)]) {
		const c = xy(p.x, image.height - p.y);
		const edge = Math.min(...segments.map(s => dist(c, nearestPiece(s, c))));
		if (edge > size * 0.19 || edge < min || !pointInside(c, segments))
			continue;
		let hole = p.shadow ? p : rim(image, p, min, max);
		if (!hole)
			continue;
		// 重采样后梯度峰可能偏离实际圆心。只在拟合后的圆心复测一次，避免放宽孔壁阈值或跳到焊环外缘。
		if (!p.shadow && hole.strength < 0.9) {
			const refined = rim(image, hole, min, max);
			if (refined && refined.strength > hole.strength && Math.abs(hole.r - refined.r) < hole.r * 0.1)
				hole = refined;
		}
		if (edge < hole.r || result.some(h => dist(h, hole) < h.r + hole.r))
			continue;
		const stats = profile(image, hole);
		// 有完整金属环的中性高噪声区域可能露出颗粒底纹，暂作候选，稍后还须与板外纹理比对。
		if (stats.deviation > 40 && (stats.neutral < 0.9 || stats.metal < 0.9 || hole.strength < 0.8))
			continue;
		if (!p.shadow && stats.neutral < 0.7 && stats.metal < 0.6)
			continue;
		// 孔壁信号较弱时，内部仍须均匀。高反差的芯片边框和文字不可借用邻孔的置信度。
		if (hole.strength < 0.7 && (stats.deviation > 25 || stats.neutral < 0.9))
			continue;
		result.push({ ...hole, ...stats, edge, uncertain: true });
	}
	// 等距紧排的小圆通常是连接器，不能按孔径相近就判为安装孔。
	const spread = result.filter(p => !result.some(q => q !== p && dist(p, q) < 5.5 * p.r && Math.abs(p.r - q.r) < p.r * 0.28 && Math.abs(p.mean - q.mean) < 65));
	const clean = spread.filter(p => p.edge <= 3.8 * p.r && (p.mean < 220 || p.metal > 0.65 || (p.strength > 0.95 && (photo.hue !== null || p.deviation > 8))));
	const keep = [];
	for (const p of clean) {
		const group = clean.filter(q => Math.abs(p.r - q.r) <= Math.max(1, 0.18 * p.r) && Math.abs(p.mean - q.mean) < 85);
		if (group.length < 2 || !group.some(q => dist(p, q) > 0.42 * size))
			continue;
		const coherent = group.filter(q => q.strength > 0.81).length >= 2;
		const precise = p.error < Math.max(1.1, p.r * 0.09);
		const supported = p.strength < 0.7 || (p.strength < 0.8 && p.metal < 0.6 && p.deviation > 25)
			? group.filter(q => q.strength > 0.8 && Math.abs(p.mean - q.mean) < 40).length >= 3
			: group.length >= 3 || group.every(q => q.strength > 0.91 && q.deviation < 26);
		if (p.deviation <= 40 && coherent && precise && supported && group.length <= 6 && !group.some(q => flanksPins(p, q, result)))
			p.uncertain = false;
		keep.push(p);
	}
	return keep;
}
