import { A, add, C, cross, dist, dot, L, mul, nearestPiece, nearLine, perp, polar, sub, xy } from './geometry.js';
import { circleEstimate, fitPictureContour } from './picture-fit.js';
import { tracePicture } from './picture-outline.js';
import { loopInfo, pointInside } from './topology.js';

// 从画面四周估计背景亮度上限。取偏亮分位避开黑边、阴影和零星高光，
// 再给曝光差留出余量。比背景明显更白的区域可能是丝印，不能自动切穿。
export function reflectionLimit({ width, height, data }) {
	const edge = [];
	const sample = (i) => {
		const j = 4 * i;
		edge.push(data[j + 3] < 64 ? 255 : Math.min(data[j], data[j + 1], data[j + 2]));
	};
	for (let x = 0; x < width; x++) {
		sample(x);
		sample(x + (height - 1) * width);
	}
	for (let y = 1; y < height - 1; y++) {
		sample(y * width);
		sample((y + 1) * width - 1);
	}
	edge.sort((a, b) => a - b);
	return Math.max(150, edge[Math.floor(edge.length * 0.85)] + 48);
}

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
function profile({ data, width, height }, mask, { center, u, v, w, h }, limit) {
	let neutral = 0;
	let bright = 0;
	let rows = 0;
	let metal = 0;
	let brightness = 0;
	let n = 0;
	let flips = 0;
	let inside = 0;
	let covered = 0;
	for (let y = -Math.floor(h * 0.49); y < h * 0.49; y++) {
		let prev;
		let changes = 0;
		for (let x = -Math.floor(w * 0.49); x < w * 0.49; x++) {
			const px = Math.floor(center.x + x * u.x + y * v.x);
			const py = Math.floor(height - center.y - x * u.y - y * v.y);
			if (px < 0 || py < 0 || px >= width || py >= height)
				continue;
			const i = py * width + px;
			// 空白底上的反色丝印会露出阻焊层。不能先跳过板色，再以剩余像素的白色比例判断开口。
			if (Math.abs(x) <= w * 0.36 && Math.abs(y) <= h * 0.33) {
				inside++;
				covered += mask[i];
			}
			if (mask[i])
				continue;
			const r = data[4 * i];
			const g = data[4 * i + 1];
			const b = data[4 * i + 2];
			n++;
			const low = Math.min(r, g, b);
			if (data[4 * i + 3] < 64 || (low > 150 && Math.max(r, g, b) - low < 36))
				neutral++;
			if (data[4 * i + 3] >= 64 && low > limit)
				bright++;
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
	// 字母笔划在外接框中往往只占很小一部分，白底时也要核对。
	const uncertain = bright > n / 2 || n < w * h * 0.55;
	return { white: neutral / (n || 1), gold: metal / (n || 1), green: brightness / (metal || 1), flips: flips / rows, blocked: covered > inside * 0.2, uncertain };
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
		return { segments: fit.segments, error: fit.error, frame: slot };
	}
	catch {
		return null;
	}
}

// 灰色、有颗粒的背景透过槽时常被板厚遮暗。比较相邻像素的亮度变化，
// 同时要求槽内与画面边缘呈近中性，排除单色丝印和带字的深色器件。
function texture({ width, height, data }, f) {
	let n = 0;
	let neutral = 0;
	let variation = 0;
	let light = 0;
	function sample(x, y) {
		if (x < 0 || y < 0 || x >= width - 1 || y >= height - 1)
			return;
		n++;
		const i = (x + y * width) * 4;
		const r = data[i];
		const g = data[i + 1];
		const b = data[i + 2];
		if (data[i + 3] < 128 || Math.max(r, g, b) - Math.min(r, g, b) > 20)
			return;
		neutral++;
		light += g;
		variation += Math.min(64, (Math.abs(g - data[i + 5]) + Math.abs(g - data[i + 4 * width + 1])) / 2);
	}
	if (f) {
		for (let y = -Math.floor(f.h * 0.3); y <= f.h * 0.3; y++) {
			for (let x = -Math.floor(f.w * 0.35); x <= f.w * 0.35; x++)
				sample(Math.floor(f.center.x + x * f.u.x + y * f.v.x), Math.floor(height - f.center.y - x * f.u.y - y * f.v.y));
		}
	}
	else {
		for (let x = 0; x < width; x++) {
			sample(x, Math.floor(height / 32));
			sample(x, Math.floor(height * 31 / 32));
		}
		for (let y = 0; y < height; y++) {
			sample(Math.floor(width / 32), y);
			sample(Math.floor(width * 31 / 32), y);
		}
	}
	if (neutral > n * (f ? 0.94 : 0.8) && variation > neutral * 7)
		return { variation: variation / neutral, light: light / neutral };
}

// 深色阻焊与灰底亮度接近。以局部纹理密度补查曲折开口，避开只在单边跳变的丝印。
function texturedVoids({ width, height, data }, bg, box) {
	const sums = new Uint32Array(width * height);
	for (let y = 1; y < height - 1; y++) {
		let row = 0;
		for (let x = 1; x < width - 1; x++) {
			const j = y * width + x;
			const i = 4 * j + 1;
			row += Math.min(64, (Math.abs(data[i] - data[i + 4]) + Math.abs(data[i] - data[i + width * 4])) / 2);
			sums[j] = row + sums[j - width];
		}
	}
	const radius = Math.max(2, Math.round(Math.min(width, height) * 0.005));
	const side = 2 * radius + 1;
	const limit = side * side * bg.variation * 0.56;
	const mask = new Uint8Array(width * height);
	const top = Math.max(radius + 1, Math.ceil(height - box.maxY));
	const left = Math.max(radius + 1, Math.ceil(box.minX));
	for (let y = top; y < Math.min(height - radius - 1, height - box.minY); y++) {
		for (let x = left; x < Math.min(width - radius - 1, box.maxX); x++) {
			const i = y * width + x - (radius + 1) * (width + 1);
			const total = sums[i] + sums[i + side * (width + 1)] - sums[i + side] - sums[i + side * width];
			mask[y * width + x] = Number(total < limit);
		}
	}
	return voids({ width, height }, mask);
}

function matchesBackground(image, f, bg) {
	const inner = bg && texture(image, f);
	return inner && inner.light >= bg.light * 0.65 && inner.light <= bg.light * 1.15
		&& inner.variation >= bg.variation * 0.6 && inner.variation <= bg.variation * 1.5;
}

// 仅提升带纹理底色、远离排针且成对出现的边缘大孔。采样范围不接触孔壁或焊环。
export function confirmTexturedHoles(image, holes, outer) {
	const bg = texture(image);
	if (!bg)
		return;
	const { box } = loopInfo(outer.segments);
	const short = Math.min(box.maxX - box.minX, box.maxY - box.minY);
	const through = holes.filter((hole) => {
		const { k, r, c } = hole.segments[0];
		if (k !== 'C' || r < Math.max(7, short * 0.03))
			return false;
		const matches = matchesBackground(image, { center: c, w: 1.5 * r, h: 1.5 * r, u: xy(1, 0), v: xy(0, 1) }, bg);
		if (!matches && r > short * 0.11 && hole.kind === '圆孔')
			hole.uncertain = true;
		return matches && outer.segments.some(s => dist(c, nearestPiece(s, c)) < 3 * r);
	});
	for (const hole of through) {
		const { c, r } = hole.segments[0];
		const group = through.map(h => h.segments[0]).filter(s => Math.abs(r - s.r) < r * 0.15);
		if (group.length <= 6 && group.some(s => dist(c, s.c) > 0.45 * short) && !group.some(s => c !== s.c && dist(c, s.c) < 5 * r))
			hole.uncertain = false;
	}
}

function texturedSlots(image, photo, openings, bg) {
	if (!bg)
		return;
	// 金属环内壁和槽顶阴影的亮度差别很大，只取色度边界，不把暗部当成板面。
	const mask = new Uint8Array(photo.mask.length);
	const { data } = image;
	for (let i = 0; i < mask.length; i++) {
		const r = data[i * 4];
		const g = data[i * 4 + 1];
		const b = data[i * 4 + 2];
		mask[i] = Number(Math.max(r, g, b) - Math.min(r, g, b) >= 18 && data[i * 4 + 3] >= 128);
	}
	for (const hole of voids(image, mask)) {
		const points = hole.points.map(p => xy(p.x, image.height - p.y));
		const f = frame(points);
		const { center, w } = f;
		if (f.h < 8 || w < Math.max(20, f.h * 1.5) || !pointInside(center, photo.outer.segments))
			continue;
		// 透视展开的边缘混色会使个别像素突出，用两条长边中段的宽度中位数抑制外扩。
		const widths = [];
		for (const p of points) {
			const q = sub(p, center);
			if (Math.abs(dot(q, f.u)) < (w - f.h) * 0.4)
				widths.push(2 * Math.abs(dot(q, f.v)));
		}
		widths.sort((a, b) => a - b);
		const h = widths[Math.floor(widths.length / 2)];
		if (!(h >= 8 && h <= w / 1.5))
			continue;
		const pad = capsule(points, { ...f, h });
		if (pad.error > Math.max(1, 0.08 * h) || pad.max > Math.max(2.5, 0.2 * h))
			continue;
		if (!matchesBackground(image, f, bg))
			continue;
		// 只有槽的两端和两侧都与外框分开时才作为内槽，避免板边开口变成封闭槽。
		if ([pad.a, center, pad.b].some(p => photo.outer.segments.some(s => dist(p, nearestPiece(s, p)) <= h / 2 + 1)))
			continue;
		const match = openings.find(o => pointInside(center, o.segments));
		if (match?.kind === '长圆槽') {
			match.throughSlot = true;
			match.uncertain = false;
		}
		else if (!match) {
			openings.push({ kind: '长圆槽', segments: pad.segments, error: pad.error, uncertain: false, throughSlot: true });
		}
	}
}

export function photoOpenings(image, photo, limit = reflectionLimit(image)) {
	const openings = [];
	const bg = texture(image);
	const { box } = loopInfo(photo.outer.segments);
	const shortSide = Math.min(box.maxX - box.minX, box.maxY - box.minY);
	const candidates = voids(image, photo.mask);
	const extra = bg && photo.hue === null ? texturedVoids(image, bg, box) : [];
	for (const hole of [...candidates, ...extra]) {
		const points = hole.points.map(p => xy(p.x, image.height - p.y));
		const f = frame(points);
		const { w, h, center } = f;
		if (w < 20 || h < 8 || !pointInside(center, photo.outer.segments))
			continue;
		const textureOnly = extra.includes(hole);
		if (textureOnly && (w < shortSide * 0.12 || h < 12 || openings.some(o => o.segments.some(s => dist(center, nearestPiece(s, center)) < h * 0.6))))
			continue;
		// 大圆窗超出安装孔搜索范围。用底纹与整圈径向残差共同验证，防止把圆形器件当内窗。
		if (!textureOnly && h >= shortSide * 0.22 && w < h * 1.1 && matchesBackground(image, f, bg)) {
			const fit = circleEstimate(points);
			if (fit && photo.outer.segments.every(s => dist(fit.center, nearestPiece(s, fit.center)) > fit.r + 1)) {
				const errors = fit.radii.map(r => Math.abs(r - fit.r)).sort((a, b) => a - b);
				if (errors[Math.floor(errors.length * 0.9)] < fit.r * 0.05 && errors.at(-1) < fit.r * 0.15) {
					openings.push({ kind: '圆形内窗', segments: [C(fit.center, fit.r)], error: errors.at(-1), throughSlot: true, uncertain: false });
					continue;
				}
			}
		}
		const { white, gold, green, flips, blocked, uncertain } = profile(image, photo.mask, f, limit);
		const slotted = w > h * 1.24;
		const pad = capsule(points, f);
		const rounded = pad.error < Math.max(1.15, 0.025 * h) && pad.max < Math.max(2.5, 0.055 * h);
		if (!textureOnly && slotted && rounded && gold > 0.35 && white > 0.05) {
			const slot = aperture(image, f, pad, green);
			if (slot)
				openings.push({ segments: slot.segments, error: slot.error, kind: '长圆槽', uncertain: !bg && !!texture(image, slot.frame) });
			continue;
		}
		const contact = w > 2.1 * h && white > 0.2 && flips > 12;
		// 折弯槽的包围盒中心可能仍是板材。按真实边界拟合，保留中间材料，
		// 只列为候选，防止把阻焊缺色或印刷标志直接挖穿。
		const area = Math.abs(points.reduce((sum, p, i) => sum + cross(p, points.at(i - 1)), 0)) / 2;
		if (!rounded && !contact && w >= shortSide * 0.12 && h > 12 && area < w * h * 0.63 && area > 2 * points.length) {
			try {
				const fitted = fitPictureContour(points, textureOnly ? Math.max(2, h * 0.023) : Math.max(1.1, Math.min(3, h * 0.035)));
				if (fitted.segments.length >= 6 && fitted.segments.length <= 24 && !pointInside(center, fitted.segments)) {
					openings.push({ ...fitted, kind: '异形窗', uncertain: true });
					continue;
				}
			}
			catch {
				// 不稳定的窄开口继续走亮区检测。
			}
		}
		if (textureOnly || (!contact && (white < 0.87 || (!slotted && rounded))))
			continue;
		if (!contact && slotted && rounded) {
			openings.push({ kind: '长圆槽', segments: pad.segments, error: pad.error, uncertain: uncertain || blocked });
			continue;
		}
		try {
			const fitted = fitPictureContour(points, contact ? Math.max(2, h * 0.044) : 1.5);
			// 整圆由圆孔检测处理。忽略方形反光焊盘与细碎的元件边界。
			if (fitted.segments.length <= 1 || fitted.segments.length > 24 || (fitted.segments.length === 4 && fitted.segments.every(s => s.k === 'L')))
				continue;
			openings.push({ ...fitted, kind: contact ? '触点窗' : '异形窗', uncertain: contact || uncertain || blocked });
		}
		catch {
			// 轮廓无法闭合时只舍弃这一项。
		}
	}
	texturedSlots(image, photo, openings, bg);
	return openings;
}
