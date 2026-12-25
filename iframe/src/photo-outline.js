import { A, add, C, dist, dot, edgeAt, intersections, L, mix, mul, nearestPiece, perp, sub, TAU, unit, xy } from './geometry.js';
import { boardColor } from './photo-color.js';
import { circleEstimate, fitPictureContour } from './picture-fit.js';
import { tracePicture } from './picture-outline.js';
import { classifyContours } from './topology.js';

// 方形闭运算在水平和垂直方向分开进行。记录上一次命中的位置，避免大图扫描时重复遍历整个窗口。
function closeMask(mask, width, height, radius) {
	const tmp = new Uint8Array(mask.length);
	for (const value of [1, 0]) {
		for (let y = 0; y < height; y++) {
			let last = value ? -2 * radius - 1 : -1;
			for (let x = 0; x < width + radius; x++) {
				if ((x < width ? mask[y * width + x] : 0) === value)
					last = x;
				if (x >= radius)
					tmp[y * width + x - radius] = x - last <= 2 * radius ? value : 1 - value;
			}
		}
		for (let x = 0; x < width; x++) {
			let last = value ? -2 * radius - 1 : -1;
			for (let y = 0; y < height + radius; y++) {
				if ((y < height ? tmp[y * width + x] : 0) === value)
					last = y;
				if (y >= radius)
					mask[(y - radius) * width + x] = y - last <= 2 * radius ? value : 1 - value;
			}
		}
	}
}

// 透视矫正需要原图坐标，先提取主轮廓，推断遮挡板边留到矫正后。
export function photoBoundary(image, { gap = 1 } = {}) {
	const { width, height, data } = image;
	if (![width, height].every(n => Number.isInteger(n) && n >= 8 && n <= 4096) || width * height > 4194304 || data?.length !== width * height * 4)
		return null;
	const color = boardColor(image);
	if (!color)
		return null;
	if (!Number.isInteger(gap) || gap < 0 || gap > 3)
		throw new Error('请检查断口修复强度');
	const mask = color.mask.slice();
	if (gap)
		closeMask(mask, width, height, Math.max(1, Math.round(Math.min(width, height) * (0.012 + gap * 0.004))));
	// 靠边的区域可能比结构元还窄，保留原始前景，避免闭运算将它向内缩。
	const pixels = new Uint8ClampedArray(data.length).fill(255);
	for (let i = 0; i < mask.length; i++) {
		if (mask[i] || color.mask[i])
			pixels[i * 4] = pixels[i * 4 + 1] = pixels[i * 4 + 2] = 0;
	}
	const { outer } = tracePicture({ width, height, data: pixels }, { threshold: 127, gap: 0 });
	return { ...color, points: outer.points };
}

const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

// 黑板在灰底上常混入插座和阴影。逐次排除远离圆周的点，检查圆弧是否覆盖各方向。
// 只估计外圆，不根据已有的环孔补齐缺孔。
function roundPhoto(image, points) {
	let sample = points;
	const sectors = 36;
	for (let pass = 0; pass < 4; pass++) {
		const fit = circleEstimate(sample);
		if (!fit || fit.r < 20)
			return;
		const { center, r } = fit;
		const margin = Math.max(2, r * 0.018);
		const residuals = points.map(p => Math.abs(dist(p, center) - r));
		const bound = pass < 3 ? Math.max(margin, median([...residuals]) * 2) : margin;
		sample = points.filter((_, i) => residuals[i] <= bound);
		if (sample.length < points.length * (pass < 3 ? 0.55 : 0.8))
			return;
		if (pass === 3) {
			const bins = new Set(sample.map(p => Math.floor(Math.atan2(p.y - center.y, p.x - center.x) * sectors / TAU)));
			const error = residuals.reduce((a, b) => Math.max(a, b), 0);
			if (bins.size < sectors * 0.85 || error >= r * 0.25)
				return;
			// 从凹陷向外沿半径取样。若圆内外连续露出同一底色，保留真实豁口。
			const { width, height, data } = image;
			let clear = 0;
			let recessed = 0;
			for (const p of points) {
				const length = dist(p, center);
				if (length > r - 2 * margin)
					continue;
				recessed++;
				const ray = mul(sub(p, center), 1 / length);
				const at = (t) => {
					const x = Math.floor(center.x + t * ray.x);
					return x >= 0 && x < width ? 4 * (x + width * Math.floor(height - center.y - t * ray.y)) : -1;
				};
				const outside = at(r + margin);
				if (similarPixels(data, at(r - margin), outside) && similarPixels(data, at((length + r) / 2), outside))
					clear++;
			}
			if (clear < Math.max(5, r * 0.06, recessed * 0.5))
				return { segments: [C(center, r)], error, uncertain: true };
		}
	}
}

function similarPixels(data, a, b) {
	if (a < 0 || b < 0 || a >= data.length || b >= data.length)
		return false;
	for (let c = 0; c < 4; c++) {
		if (Math.abs(data[a + c] - data[b + c]) > 22)
			return false;
	}
	return true;
}

// 用户选择按直边补齐后，只有四条校正线都能在图上找到边缘，且接近实际板面范围，
// 才把校正四角当作直边的延长交点。板内的校准孔或元件不能直接当作外框。
function calibratedBox(image, points) {
	const { width, height, data, referenceOrigin, referenceWidth: w, referenceHeight: h } = image;
	if (!referenceOrigin || Math.min(w, h) < 40)
		return;
	const { x, y } = referenceOrigin;
	const size = Math.min(w, h);
	const corners = [xy(x, y), xy(x + w, y), xy(x + w, y + h), xy(x, y + h)];
	const radii = [];
	for (let i = 0; i < 4; i++) {
		const p = corners[i];
		const key = i % 2 ? 'x' : 'y';
		const direction = i === 0 || i === 3 ? 1 : -1;
		const origin = Math.round(p[key]);
		const vertical = key === 'x';
		const stride = vertical ? 1 : width;
		const from = Math.round(vertical ? y : x);
		const length = Math.round(vertical ? h : w);
		if (origin < 5 || origin + 5 >= (vertical ? width : height) || from < 0 || from + length > (vertical ? height : width))
			return;
		const edge = points.reduce((m, q) => Math.min(m, (q[key] - origin) * direction), Infinity);
		if (edge < -size * 0.16 || edge > size * 0.025)
			return;
		let support = 0;
		let gap = 0;
		for (let t = from; t < from + length; t++) {
			const j = (vertical ? origin + width * t : t + width * origin) * 4;
			const outside = (vertical ? width * t : t) + (direction < 0 ? (vertical ? width - 1 : height - 1) * stride : 0);
			// 直边内侧连续一段仍与板外底色一致，可能是通向板外的真实缺口。
			const clear = offset => similarPixels(data, j + 4 * direction * stride * offset, 4 * outside);
			gap = clear(3) && clear(Math.ceil(size * 0.05)) ? gap + 1 : 0;
			if (gap > Math.max(6, size * 0.04))
				return;
			for (let k = j; k < j + 3; k++) {
				const contrast = data[k - stride * 12] + data[k - stride * 16] - data[k + stride * 12] - data[k + stride * 16];
				if (Math.abs(contrast) > 40) {
					support++;
					break;
				}
			}
		}
		if (support < length * 0.32)
			return;
		// 根据圆角附近的实际轮廓沿两条直边估算切点，忽略明显来自板厚或遮挡的离群点。
		const values = [];
		for (const q of points) {
			const u = (q.x - p.x) * (i === 0 || i === 3 ? 1 : -1);
			const v = (q.y - p.y) * (i < 2 ? 1 : -1);
			if (Math.hypot(u, v) <= 4) {
				values.push(0);
				break;
			}
			if (u > 0 && v > 0 && u < 2.5 * v && v < 2.5 * u && u + v < size * 0.2)
				values.push(u + v + Math.sqrt(2 * u * v));
		}
		if (values.length)
			radii.push(values[0] === 0 ? 0 : median(values.sort((a, b) => a - b).slice(0, 7)));
	}
	if (radii.length < 3)
		return;
	radii.sort((a, b) => a - b);
	const r = radii.length === 4 ? (radii[1] + radii[2]) / 2 : radii[1];
	if (r > size * 0.25 || radii.filter(v => Math.abs(v - r) <= Math.max(4, r * 0.4)).length < radii.length - 1)
		return;
	const vertices = corners.map(({ x, y }) => xy(x, height - y));
	const segments = [];
	for (const [i, a] of vertices.entries()) {
		const b = vertices[(i + 1) % 4];
		const prev = mul(unit(sub(vertices.at(i - 1), a)), r);
		const next = mul(unit(sub(b, a)), r);
		if (r)
			segments.push(A(add(a, prev), add(a, next), add(add(a, prev), next), -Math.PI / 2));
		segments.push(L(add(a, next), sub(b, next)));
	}
	return { segments, error: Math.max(...radii.map(v => Math.abs(v - r))), uncertain: true };
}

// 遮挡会让两段同侧板边之间出现长凹口。检查凹口中是否有连续深色器件，
// 只用深色带的内沿估计台阶，不把板外的灰影并入板材。
function occlusion(image, mask, points, key, sign, edge) {
	const { data, width, height } = image;
	const brightness = k => (54 * data[k] + 183 * data[k + 1] + 19 * data[k + 2]) >> 8;
	const vertical = key === 'x';
	const along = vertical ? 'y' : 'x';
	const limit = vertical ? width : height;
	const at = (d, t) => vertical ? t * width + d : d * width + t;
	const pt = (d, t) => vertical ? xy(d, t) : xy(t, d);
	const origin = points.reduce((m, p) => sign * p[key] < sign * m ? p[key] : m, points[0][key]);
	const span = points.reduce((m, p) => Math.max(m, sign * (p[key] - origin)), 0);
	// 仅保留切向有一定长度的板边。避免补缝后孤立的反光像素把遮挡区切成几截。
	const anchors = [];
	const near = index => (points[index % points.length][key] - origin) * sign < Math.max(2, span * 0.016);
	const offset = points.findIndex((_, i) => !near(i));
	if (offset < 0)
		return;
	for (let i = offset; i < points.length + offset; i++) {
		if (!near(i))
			continue;
		const start = i;
		while (near(i + 1))
			i++;
		const first = start % points.length;
		const last = i % points.length;
		if (Math.abs(points[last][along] - points[first][along]) > Math.max(2, span * 0.008))
			anchors.push(first, last);
	}
	for (let i = 1; i < anchors.length; i += 2) {
		const start = anchors[i];
		const end = anchors[(i + 1) % anchors.length];
		const a = points[start];
		const b = points[end];
		const from = Math.round(Math.min(a[along], b[along]));
		const to = Math.round(Math.max(a[along], b[along]));
		if (to - from < Math.max(16, span * (edge === 'flat' ? 0.05 : 0.32)))
			continue;
		const part = end > start ? points.slice(start, end) : points.slice(start).concat(points.slice(0, end));
		if (part.some(p => (p[key] - origin) * sign > span * (edge === 'flat' ? 0.25 : 0.2)))
			continue;
		const base = Math.round(origin);
		const depth = Math.round(median(part.map(p => (p[key] - base) * sign)));
		if (depth < 4)
			continue;
		const columns = new Uint16Array(depth);
		const rows = [];
		const sample = edge === 'flat' ? Math.min(6, depth) : Math.ceil(depth * 0.75);
		for (let t = from; t < to; t++) {
			const outside = at(sign > 0 ? 0 : limit - 1, t) * 4;
			const cutoff = (data[outside + 3] < 128 ? 255 : brightness(outside)) * 0.53;
			let n = 0;
			for (let j = 0; j < depth; j++) {
				const index = at(base + sign * j - Number(sign < 0), t);
				if (!mask[index] && data[index * 4 + 3] >= 128 && brightness(index * 4) < cutoff) {
					columns[j]++;
					if (j < sample)
						n++;
				}
			}
			if (n >= sample * 0.78)
				rows.push(t);
		}
		if (rows.length < (to - from) * 0.65)
			continue;
		const inset = columns.findLastIndex(n => n > (to - from) * 0.65) + 1;
		if (!inset)
			continue;
		const inner = base + sign * inset;
		const first = rows[0];
		const last = rows.at(-1) + 1;
		const patch = [pt(base, first), pt(base, last)];
		if (edge !== 'flat')
			patch.splice(1, 0, pt(inner, first), pt(inner, last));
		if (a[along] > b[along])
			patch.reverse();
		// 极窄的露铜或焊盘可能把轮廓拉回器件内部，接回离原支撑线最近的板边。
		const nearest = q => points.reduce((k, p, n) => dist(p, q) < dist(points[k], q) ? n : k, 0);
		const left = nearest(patch[0]);
		const right = nearest(patch.at(-1));
		const rest = right > left ? points.slice(right).concat(points.slice(0, left)) : points.slice(right, left);
		// 按像素补足直边采样，避免仅用四个角拟合时误判成圆弧。
		for (let k = 1; k < patch.length; k++) {
			const n = Math.ceil(dist(patch[k - 1], patch[k]));
			for (let j = 0; j < n; j++)
				rest.push(mix(patch[k - 1], patch[k], j / n));
		}
		rest.push(patch.at(-1));
		return { points: rest, patch };
	}
}

// 矫正后的阶梯板可能在裁图时少了一条窄边。只有六条长直边均接近水平或竖直，
// 且仅一条边存在明显偏斜时，才按相邻端点向外补齐并标为推测边。
function stepBoard(points, tolerance, scale) {
	let shape;
	try {
		shape = fitPictureContour(points, Math.max(tolerance, scale * 0.019));
	}
	catch {
		// 粗拟合时细槽有可能合并，保留后续按原始公差拟合的机会。
		return;
	}
	const { segments, error } = shape;
	if (segments.length !== 6 || segments.some(s => s.k !== 'L'))
		return;
	const dirs = segments.map(s => Math.abs(s.a.x - s.b.x) < Math.abs(s.a.y - s.b.y) ? 'x' : 'y');
	const corners = segments.map(s => ({ ...s.a }));
	const inferred = [];
	for (const [i, s] of segments.entries()) {
		const next = (i + 1) % segments.length;
		const key = dirs[i];
		const along = key === 'x' ? 'y' : 'x';
		const drift = Math.abs(s.a[key] - s.b[key]);
		const len = Math.abs(s.a[along] - s.b[along]);
		if (dirs[next] === key || len < scale * 0.09 || drift > len * 0.12)
			return;
		const low = Math.min(s.a[along], s.b[along]) + len * 0.1;
		const high = Math.max(s.a[along], s.b[along]) - len * 0.1;
		const center = (s.a[key] + s.b[key]) / 2;
		const support = points.filter(p => Math.abs(p[key] - center) <= drift + scale * 0.025 && p[along] > low && p[along] < high);
		if (!support.length)
			return;
		let value = median(support.map(p => p[key]));
		if (drift > Math.max(4, scale * 0.024)) {
			const mid = corners.reduce((v, p) => v + p[key], 0) / corners.length;
			value = mid > center ? Math.min(s.a[key], s.b[key]) : Math.max(s.a[key], s.b[key]);
			inferred.push(i);
		}
		corners[i][key] = value;
		corners[next][key] = value;
	}
	if (inferred.length !== 1)
		return;
	const lines = corners.map((p, i) => L(p, corners[(i + 1) % corners.length]));
	try {
		classifyContours(lines);
	}
	catch {
		return;
	}
	return { outer: { segments: lines, error }, inferred: inferred.map(i => lines[i]) };
}

// 粗拟合会把台阶的转角推到灰影圆角上。取边线中段估计方向，再用相邻支撑线求交。
function straightSides(points, raw, tolerance, rectified) {
	const lines = raw.segments.map((edge) => {
		const { a, b } = edge;
		const u = sub(b, a);
		const length = dist(a, b);
		const near = points.filter((p) => {
			const t = dot(sub(p, a), u) / length ** 2;
			return t > 0.23 && t < 0.77 && dist(p, nearestPiece(edge, p)) <= tolerance;
		});
		if (near.length < 8)
			return L(a, b);
		const center = mul(near.reduce(add), 1 / near.length);
		let xx = 0;
		let yy = 0;
		let xySum = 0;
		for (const p of near) {
			const { x, y } = sub(p, center);
			xx += x * x;
			yy += y * y;
			xySum += x * y;
		}
		const angle = Math.atan2(2 * xySum, xx - yy) / 2;
		const v = xy(Math.cos(angle), Math.sin(angle));
		if (rectified) {
			for (const key of ['x', 'y']) {
				if (Math.abs(v[key]) * length < Math.min(tolerance, length * 0.16))
					v[key] = 0;
			}
		}
		return L(center, add(center, v));
	});
	const corners = lines.map((s, i) => intersections(lines.at(i - 1), s, false)[0]);
	if (corners.some((p, i) => !p || dist(p, raw.segments[i].a) > tolerance * 3))
		return raw.segments;
	// 校正后两条平行长边之间的短台阶，用中间一半的像素复核侧壁，排除两端的圆角阴影。
	if (rectified) {
		for (const [i, a] of corners.entries()) {
			const b = corners[(i + 1) % corners.length];
			const axis = Math.abs(a.x - b.x) < Math.abs(a.y - b.y) ? 'x' : 'y';
			const along = axis === 'x' ? 'y' : 'x';
			if (corners.at(i - 1)[along] !== a[along] || corners[(i + 2) % corners.length][along] !== b[along])
				continue;
			const mid = mix(a, b, 0.5);
			const size = Math.abs(a[along] - b[along]);
			if (size > tolerance * 6 || Math.abs(a[axis] - b[axis]) > size * 0.3)
				continue;
			const support = points.filter(p => Math.abs(p[along] - mid[along]) < size / 4 && Math.abs(p[axis] - mid[axis]) <= tolerance);
			if (support.length < size * 0.4 || support.length < 5)
				continue;
			const value = median(support.map(p => p[axis]));
			if (support.every(p => Math.abs(p[axis] - value) <= tolerance * 0.4))
				a[axis] = b[axis] = value;
		}
	}
	return corners.map((p, i) => L(p, corners[(i + 1) % corners.length]));
}

// 像素锯齿会让长边微斜，也会把 U 槽半圆的切点推到槽底。
// 仅修正接近水平、竖直的直边以及有平行侧壁的凹弧，且复查全轮廓误差与闭合性。
function fitPhoto(points, tolerance, rectified = false) {
	// 照片板边会带有锯齿。手动调大拟合容差时，仍以最大偏差限制圆角矩形。
	const raw = fitPictureContour(points, tolerance, Math.min(1.5, Math.max(0.65, tolerance / 3)));
	const count = raw.segments.length;
	if (count < 4 || count * points.length > 600000)
		return raw;
	const edges = tolerance > 4 && raw.segments.every(s => s.k === 'L') ? straightSides(points, raw, tolerance, rectified) : raw.segments;
	const vertices = edges.map(s => ({ ...s.a }));
	const segments = edges.map((s, i) => ({ ...s, a: vertices[i], b: vertices[(i + 1) % count] }));
	for (const [i, s] of segments.entries()) {
		const before = segments[(i + count - 1) % count];
		const after = segments[(i + 1) % count];
		if (before.k !== 'L' || after.k !== 'L')
			continue;
		if (s.k === 'L') {
			const limit = Math.min(tolerance, dist(s.a, s.b) * 0.025);
			for (const key of ['x', 'y']) {
				if (Math.abs(s.a[key] - s.b[key]) < limit)
					s.a[key] = s.b[key] = (s.a[key] + s.b[key]) / 2;
			}
			continue;
		}
		if (s.sw < 2 || s.sw > 3.5)
			continue;
		const start = unit(sub(before.b, before.a));
		const end = unit(sub(after.b, after.a));
		if (dot(start, end) > -0.996)
			continue;
		let direction = unit(sub(start, end));
		if (Math.abs(direction.x) < 0.03)
			direction = xy(0, Math.sign(direction.y));
		if (Math.abs(direction.y) < 0.03)
			direction = xy(Math.sign(direction.x), 0);
		const axis = perp(direction);
		const radius = dot(sub(after.b, before.a), axis) / 2;
		const mid = mix(s.a, s.b, 0.5);
		const depth = dot(sub(edgeAt(s, 0.5), mid), direction) - radius;
		if (radius < 2 || Math.abs(depth) > radius * 0.55)
			continue;
		const lateral = dot(sub(mix(before.a, after.b, 0.5), mid), axis);
		const center = add(add(mid, mul(direction, depth)), mul(axis, lateral));
		s.c = center;
		s.sw = Math.PI;
		Object.assign(s.a, sub(center, mul(axis, radius)));
		Object.assign(s.b, add(center, mul(axis, radius)));
	}
	let error = 0;
	for (const p of points) {
		let delta = Infinity;
		for (const s of segments)
			delta = Math.min(delta, dist(p, nearestPiece(s, p)));
		if (delta > tolerance)
			return raw;
		error = Math.max(error, delta);
	}
	try {
		classifyContours(segments);
		return { segments, error };
	}
	catch {
		return raw;
	}
}

export function photoOutline(image, options = {}) {
	const raw = photoBoundary(image, options);
	if (!raw)
		return null;
	const { mask, hue, dark, points } = raw;
	const flip = p => xy(p.x, image.height - p.y);
	// 暗部色差很小，压缩和板厚阴影易将直边切成短线段。手动容差始终优先。
	const tolerance = options.tolerance ?? (dark ? Math.min(8, Math.max(1.5, Math.min(image.width, image.height) * 0.0075)) : 1.5);
	if (options.edge !== 'raw') {
		if (hue === null && options.tolerance == null) {
			const circle = roundPhoto(image, points.map(flip));
			if (circle)
				return { outer: circle, inferred: circle.segments, mask, hue, dark };
		}
		if (options.rectified) {
			if (options.edge === 'flat') {
				const box = calibratedBox(image, points);
				if (box)
					return { outer: box, inferred: box.segments, mask, hue, dark };
			}
			const step = stepBoard(points.map(flip), tolerance, Math.min(image.width, image.height));
			if (step)
				return { ...step, mask, hue, dark };
		}
		let repaired = points;
		const patches = [];
		for (const key of ['x', 'y']) {
			for (const sign of [1, -1]) {
				// 同侧可能同时有多个不同的接插件。手选直边时依次处理各段遮挡。
				for (let i = 0; i < 8; i++) {
					const repair = occlusion(image, mask, repaired, key, sign, options.edge);
					if (!repair)
						break;
					repaired = repair.points;
					patches.push(...repair.patch.slice(1).map((p, i) => L(flip(repair.patch[i]), flip(p))));
					if (options.edge !== 'flat')
						return { outer: fitPhoto(repaired.map(flip), tolerance), inferred: patches, mask, hue, dark };
				}
			}
		}
		if (patches.length)
			return { outer: fitPhoto(repaired.map(flip), tolerance), inferred: patches, mask, hue, dark };
	}
	const outline = points.map(flip);
	let outer = options.edge === 'raw' ? fitPictureContour(outline, tolerance) : fitPhoto(outline, tolerance, options.rectified);
	// 只有整圈都是长直边、细拟合也没有圆弧时，才尝试移除角部的短碎线。
	if (options.edge !== 'raw' && !dark && options.tolerance == null && outer.segments.every(s => s.k === 'L')) {
		const coarse = Math.min(image.width, image.height) * 0.009;
		if (coarse > 4) {
			try {
				const polygon = fitPhoto(outline, coarse, options.rectified);
				if (polygon.segments.every(s => s.k === 'L' && dist(s.a, s.b) > coarse * 6) && polygon.error < coarse * 0.75)
					outer = polygon;
			}
			catch {
				// 粗拟合失败时保留细轮廓。
			}
		}
	}
	return { outer, inferred: [], mask, hue, dark };
}
