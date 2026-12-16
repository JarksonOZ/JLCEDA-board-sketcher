import { A, add, dist, dot, L, mul, nearLine, perp, polar, sub, xy } from './geometry.js';
import { fitPictureContour } from './picture-fit.js';
import { tracePicture } from './picture-outline.js';
import { pointInside } from './topology.js';

// 只检查板色完全包围的区域。密集过孔超出跟踪上限时，先封闭细缝再重试。
function voids({ width, height }, mask) {
	const data = new Uint8ClampedArray(4 * mask.length).fill(255);
	for (let i = 0; i < mask.length; i++) {
		if (mask[i])
			data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = 0;
	}
	for (const gap of [0, 3]) {
		try {
			return tracePicture({ width, height, data }, { threshold: 127, gap }).holes;
		}
		catch {
			// 即使内孔过于密集，也保留已经识别的外框。
		}
	}
	return [];
}

// 用边界点的主轴确定局部方向，斜放的槽和触点排也能沿长边采样。
function frame(points) {
	const mean = mul(points.reduce(add, xy(0, 0)), 1 / points.length);
	let a = 0;
	let b = 0;
	for (const p of points) {
		const { x, y } = sub(p, mean);
		a += x * x - y * y;
		b += 2 * x * y;
	}
	const u = polar(Math.atan2(b, a) / 2);
	const v = perp(u);
	// 取支撑线内一像素的均值，减少斜槽边缘的栅格台阶对槽宽的影响。
	const bound = (axis) => {
		const max = points.reduce((x, p) => Math.max(x, dot(p, axis)), -Infinity);
		const edge = points.filter(p => max - dot(p, axis) < 0.95);
		return edge.reduce((x, p) => x + dot(p, axis), 0) / edge.length;
	};
	const left = -bound(mul(u, -1));
	const right = bound(u);
	const top = -bound(mul(v, -1));
	const bottom = bound(v);
	const center = add(mul(u, (left + right) / 2), mul(v, (top + bottom) / 2));
	return { center, u, v, w: right - left, h: bottom - top };
}

function capsule(points, { center, u, v, w, h }) {
	const d = mul(u, (w - h) / 2);
	const a = sub(center, d);
	const b = add(center, d);
	const r = mul(v, h / 2);
	let sum = 0;
	let max = 0;
	for (const p of points) {
		const delta = Math.abs(dist(p, nearLine(p, a, b)) - h / 2);
		sum += delta ** 2;
		max = Math.max(max, delta);
	}
	const error = Math.sqrt(sum / points.length);
	const segments = [L(sub(a, r), sub(b, r)), A(sub(b, r), add(b, r), b, Math.PI), L(add(b, r), add(a, r)), A(add(a, r), sub(a, r), a, Math.PI)];
	return { error, segments, a, b, max };
}

// 亮的中性色可作为透光证据。沿长边统计多排铜色与非铜色的交替次数，排除孤立金环。
function profile({ data, width, height }, mask, { center, u, v, w, h }) {
	let neutral = 0;
	let rows = 0;
	let metal = 0;
	let brightness = 0;
	let n = 0;
	let flips = 0;
	for (let y = -Math.floor(h * 0.49); y < h * 0.49; y++) {
		let prev;
		let changes = 0;
		for (let x = -Math.floor(w * 0.49); x < w * 0.49; x++) {
			const px = Math.floor(center.x + x * u.x + y * v.x);
			const py = Math.floor(height - center.y - x * u.y - y * v.y);
			if (px < 0 || py < 0 || px >= width || py >= height)
				continue;
			const i = py * width + px;
			if (mask[i])
				continue;
			const r = data[4 * i];
			const g = data[4 * i + 1];
			const b = data[4 * i + 2];
			n++;
			if (data[4 * i + 3] < 64 || (Math.min(r, g, b) > 150 && Math.max(r, g, b) - Math.min(r, g, b) < 36))
				neutral++;
			if (r - b > 35 && r > g && g > b) {
				metal++;
				brightness += g;
			}
			const copper = r - g > 43;
			if (prev !== undefined && prev !== copper)
				changes++;
			prev = copper;
		}
		if (Math.abs(y) < h * 0.25) {
			flips += changes;
			rows++;
		}
	}
	return { white: neutral / (n || 1), gold: metal / (n || 1), green: brightness / (metal || 1), flips: flips / rows };
}

// 镀金长圆焊盘的外形大于真实槽。只在焊盘内侧分割透光和阴影，再独立验证内缘形状。
function aperture({ width, height, data }, f, { a, b }, green) {
	const pad = Math.ceil(f.h / 2) + 2;
	const left = Math.max(0, Math.floor(Math.min(a.x, b.x)) - pad);
	const bottom = Math.max(0, Math.floor(Math.min(a.y, b.y)) - pad);
	const w = Math.min(width, Math.ceil(Math.max(a.x, b.x)) + pad) - left;
	const h = Math.min(height, Math.ceil(Math.max(a.y, b.y)) + pad) - bottom;
	const tile = new Uint8ClampedArray(w * h * 4).fill(255);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const p = xy(left + x + 0.5, bottom + y + 0.5);
			if (dist(p, nearLine(p, a, b)) > f.h * 0.42)
				continue;
			const k = 4 * ((height - bottom - 1 - y) * width + left + x);
			const j = 4 * (y * w + x);
			if (data[k + 3] < 64 || data[k + 1] < green * 0.94 || data[k] - data[k + 2] < 35)
				tile[j] = tile[j + 1] = tile[j + 2] = 0;
		}
	}
	try {
		const { outer } = tracePicture({ width: w, height: h, data: tile }, { threshold: 127, gap: 1 });
		const points = outer.points.map(p => xy(left + p.x, bottom + p.y));
		const slot = frame(points);
		const fit = capsule(points, slot);
		// 缺少足够宽的金属边，局部裁剪会把一整块焊盘误判成槽。
		if (slot.h < 8 || slot.h > f.h * 0.66 || Math.min(f.w - slot.w, f.h - slot.h) < 6 || slot.w < slot.h * 1.5)
			return null;
		if (Math.abs(dot(slot.u, f.u)) < 0.97 || dist(slot.center, f.center) > f.h * 0.12)
			return null;
		if (fit.error > Math.max(1, 0.08 * slot.h) || fit.max > Math.max(2.5, 0.24 * slot.h))
			return null;
		return { segments: fit.segments, error: fit.error };
	}
	catch {
		return null;
	}
}

export function photoOpenings(image, photo) {
	const openings = [];
	for (const hole of voids(image, photo.mask)) {
		const points = hole.points.map(p => xy(p.x, image.height - p.y));
		const f = frame(points);
		const { w, h, center } = f;
		if (w < 20 || h < 8 || !pointInside(center, photo.outer.segments))
			continue;
		const { white, gold, green, flips } = profile(image, photo.mask, f);
		const slotted = w > h * 1.24;
		const pad = capsule(points, f);
		const rounded = pad.error < Math.max(1.15, 0.025 * h) && pad.max < Math.max(2.5, 0.055 * h);
		if (slotted && rounded && gold > 0.35 && white > 0.05) {
			const slot = aperture(image, f, pad, green);
			if (slot)
				openings.push({ ...slot, kind: '长圆槽', uncertain: false });
			continue;
		}
		const contact = w > 2.1 * h && white > 0.2 && flips > 12;
		if (!contact && (white < 0.87 || (!slotted && rounded)))
			continue;
		if (!contact && slotted && rounded) {
			openings.push({ kind: '长圆槽', segments: pad.segments, error: pad.error, uncertain: false });
			continue;
		}
		try {
			const fitted = fitPictureContour(points, contact ? Math.max(2, h * 0.044) : 1.5);
			// 整圆由圆孔检测处理。忽略方形反光焊盘与细碎的元件边界。
			if (fitted.segments.length <= 1 || fitted.segments.length > 24 || (fitted.segments.length === 4 && fitted.segments.every(s => s.k === 'L')))
				continue;
			openings.push({ ...fitted, kind: contact ? '触点窗' : '异形窗', uncertain: contact });
		}
		catch {
			// 轮廓无法闭合时只舍弃这一项。
		}
	}
	return openings;
}
