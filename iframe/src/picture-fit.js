import { A, add, C, cross, dist, dot, EPS, L, mix, mul, nearestPiece, nearLine, perp, polar, reverse, sub, sweep, TAU, unit, xy } from './geometry.js';
import { classifyContours } from './topology.js';

// 先减去质心再拟合整圆，降低坐标远离原点时的舍入误差。
export function circleEstimate(points) {
	const mean = mul(points.reduce(add), 1 / points.length);
	let xx = 0;
	let xySum = 0;
	let yy = 0;
	let rx = 0;
	let ry = 0;
	for (const p of points) {
		const { x, y } = sub(p, mean);
		xx += x * x;
		xySum += x * y;
		yy += y * y;
		rx += x * (x * x + y * y);
		ry += y * (x * x + y * y);
	}
	const det = 2 * (xx * yy - xySum * xySum);
	if (det < EPS)
		return;
	const center = add(mean, xy((rx * yy - ry * xySum) / det, (ry * xx - rx * xySum) / det));
	const radii = points.map(p => dist(p, center));
	const r = radii.reduce((s, v) => s + v, 0) / points.length;
	return { center, radii, r };
}

function wholeCircle(points, tolerance, area) {
	const fit = circleEstimate(points);
	if (!fit)
		return;
	const { center, radii, r } = fit;
	if (r < 1 || Math.abs(area / (Math.PI * r ** 2) - 1) > 0.12)
		return;
	const error = residual(radii.map(v => Math.abs(v - r)), Math.min(tolerance, 0.45 * r), 0.46 + r * 0.002);
	if (error !== undefined)
		return { segments: [C(center, r)], error };
}

function residual(errors, tolerance, noise) {
	let max = 0;
	let sum = 0;
	for (const e of errors) {
		max = Math.max(max, e);
		sum += e * e;
	}
	if (max <= tolerance && sum <= errors.length * noise ** 2)
		return max;
}

// 以两次最远点搜索切开闭环，避免简化效果依赖扫描起点。
function simplify(points, tolerance) {
	const far = a => points.reduce((b, p) => dist(a, b) < dist(a, p) ? p : b);
	const start = far(far(points[0]));
	const i = points.indexOf(start);
	const ring = points.slice(i).concat(points.slice(0, i), start);
	const opposite = ring.indexOf(far(start));
	const ranges = [[opposite, points.length], [0, opposite]];
	const knots = [0];
	while (ranges.length) {
		const [first, last] = ranges.pop();
		let peak = tolerance;
		let cut;
		for (let k = first + 1; k < last; k++) {
			const e = dist(ring[k], nearLine(ring[k], ring[first], ring[last]));
			if (e > peak) {
				peak = e;
				cut = k;
			}
		}
		if (cut)
			ranges.push([cut, last], [first, cut]);
		else
			knots.push(last);
		if (knots.length + ranges.length > 384)
			throw new Error('轮廓细节过多，请提高拟合容差或裁去干扰图形');
	}
	return { ring, knots };
}

// 对长边中段进行正交回归，避开圆角与直边交界处的像素偏差。
function principal(points) {
	const mean = mul(points.reduce(add), 1 / points.length);
	let x = 0;
	let y = 0;
	for (const p of points) {
		const q = sub(p, mean);
		x += q.x ** 2 - q.y ** 2;
		y += 2 * q.x * q.y;
	}
	return polar(Math.atan2(y, x) / 2);
}

// 分别估计四条支撑线。对斜边取近边像素均值，减少栅格阶梯造成的外扩。
function frame(points, u) {
	const v = perp(u);
	const local = points.map(p => xy(dot(p, u), dot(p, v)));
	function bound(key, sign) {
		const extreme = local.reduce((a, p) => Math.max(a, sign * p[key]), -Infinity);
		const edge = local.filter(p => extreme - sign * p[key] < 0.97);
		return edge.reduce((s, p) => s + p[key], 0) / edge.length;
	}
	const x0 = bound('x', -1);
	const y0 = bound('y', -1);
	const w = bound('x', 1) - x0;
	const h = bound('y', 1) - y0;
	const world = p => add(mul(u, x0 + p.x), mul(v, y0 + p.y));
	return { w, h, world, local: local.map(p => xy(p.x - x0, p.y - y0)) };
}

// 对圆角上每一点，至两条支撑线的距离 x、y 满足 (x-r)²+(y-r)²=r²。
// 仅在角平分线附近取中位数，避开贴近切点时被像素噪声放大的误差。
function cornerRadius(points, corner) {
	const values = [];
	let nearest = Infinity;
	for (const p of points) {
		const x = Math.abs(p.x - corner.x);
		const y = Math.abs(p.y - corner.y);
		nearest = Math.min(nearest, x + y);
		if (x <= 4 * y && y <= 4 * x)
			values.push(x + y + Math.sqrt(2 * x * y));
	}
	if (nearest < 1.5 || !values.length)
		return 0;
	const nearby = values.filter(v => v <= nearest * 1.8 + 3).sort((a, b) => a - b);
	return nearby[Math.floor(nearby.length / 2)] ?? nearest / (2 - Math.SQRT2);
}

function roundedBox(points, u, tolerance, area, noise) {
	const { w, h, world, local } = frame(points, u);
	if (Math.min(w, h) < 2 || area < 0.72 * w * h)
		return;
	const corners = [xy(0, 0), xy(w, 0), xy(w, h), xy(0, h)];
	const limit = Math.min(w, h) / 2;
	const radii = corners.map(p => cornerRadius(local, p));
	if (radii.some(r => r > limit + 2.5))
		return;
	const nonzero = radii.filter(r => r > 0);
	const avg = nonzero.reduce((a, b) => a + b, 0) / (nonzero.length || 1);
	const common = nonzero.every(r => Math.abs(r - avg) <= 1.8);
	const pieces = [];
	for (const [i, p] of corners.entries()) {
		const r = common && radii[i] ? avg : radii[i];
		const radius = r > 0 && r >= limit - 1.5 ? limit : r;
		const a = add(p, mul(unit(sub(corners[(i + 3) % 4], p)), radius));
		const b = add(p, mul(unit(sub(corners[(i + 1) % 4], p)), radius));
		pieces.push({ a: world(a), b: world(b), c: world(sub(add(a, b), p)), radius });
	}
	const segments = [];
	for (let i = 0; i < pieces.length; i++) {
		const { a, b, c, radius } = pieces[i];
		const next = pieces[(i + 1) % 4];
		if (radius)
			segments.push(A(a, b, c, Math.PI / 2));
		if (dist(b, next.a) > EPS)
			segments.push(L(b, next.a));
	}
	// 将同心的相邻四分之一圆合并为端部半圆，槽孔识别需要两条线与两段圆弧。
	const start = segments.findIndex(e => e.k === 'L');
	if (start < 0)
		return;
	const result = [];
	for (const edge of segments.slice(start).concat(segments.slice(0, start))) {
		const prev = result.at(-1);
		if (edge.c && prev?.c && dist(prev.c, edge.c) <= EPS) {
			prev.b = edge.b;
			prev.sw += edge.sw;
		}
		else {
			result.push(edge);
		}
	}
	const errors = points.map(p => result.reduce((best, edge) => Math.min(best, dist(p, nearestPiece(edge, p))), Infinity));
	const error = residual(errors, tolerance, noise);
	if (error !== undefined)
		return { segments: result, error };
}

// 在弦的垂直平分线上求圆心，保证拟合弧线的两端仍与邻边精确相接。
function arcThrough(points, knots, i, j, tolerance) {
	const a = points[knots[i]];
	const b = points[knots[j]];
	const mid = mix(a, b, 0.5);
	const axis = unit(perp(sub(b, a)));
	// 圆弧必须位于弦的同一侧，优先排除锯齿与阶梯，避免反复遍历整段像素。
	let side = 0;
	for (let k = i + 1; k < j; k++) {
		const y = dot(sub(points[knots[k]], mid), axis);
		if (Math.abs(y) <= tolerance)
			continue;
		if (side * y < 0)
			return;
		side = Math.sign(y);
	}
	if (!side)
		return;
	const r2 = dot(sub(a, mid), sub(a, mid));
	let sum = 0;
	let weight = 0;
	let peak = 0;
	for (let k = knots[i]; k <= knots[j]; k++) {
		const q = sub(points[k], mid);
		const y = dot(q, axis);
		sum += y * (dot(q, q) - r2);
		weight += 2 * y * y;
		if (Math.abs(y) > Math.abs(peak))
			peak = y;
	}
	if (weight < EPS || Math.abs(peak) < tolerance * 2)
		return;
	const center = add(mid, mul(axis, sum / weight));
	const span = sweep(a, b, center, peak > 0);
	if (Math.abs(span) < 0.15 || Math.abs(span) > TAU * 0.8)
		return;
	const arc = A(a, b, center, span);
	let sumError = 0;
	for (let k = knots[i]; k <= knots[j]; k++) {
		const delta = dist(points[k], nearestPiece(arc, points[k]));
		if (delta > tolerance)
			return;
		sumError += delta * delta;
	}
	if (sumError <= (knots[j] - knots[i] + 1) * 0.62 ** 2)
		return arc;
}

function piecewise(ring, knots, tolerance) {
	const segments = [];
	let error = 0;
	for (let i = 0; i < knots.length - 1;) {
		if (segments.length >= 128)
			throw new Error('拟合后仍有过多短边，请提高拟合容差或简化图片');
		let fit;
		let j = Math.min(knots.length - 1, i + 48);
		for (; j >= i + 3; j--) {
			fit = arcThrough(ring, knots, i, j, tolerance);
			if (fit)
				break;
		}
		const edge = fit || L(ring[knots[i]], ring[knots[i + 1]]);
		const next = fit ? j : i + 1;
		segments.push(edge);
		for (let k = knots[i]; k < knots[next]; k++)
			error = Math.max(error, dist(ring[k], nearestPiece(edge, ring[k])));
		i = next;
	}
	return { segments, error };
}

export function fitPictureContour(points, tolerance = 1.5, boxNoise = 0.65) {
	if (!Array.isArray(points) || points.length < 3 || points.length > 65536 || !points.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y)))
		throw new Error('轮廓点无效或过多，请更换清晰的图片');
	if (!(Number.isFinite(tolerance) && tolerance > 0))
		throw new Error('拟合容差须大于零');
	const signed = points.reduce((s, p, i) => s + cross(p, points[(i + 1) % points.length]), 0) / 2;
	const area = Math.abs(signed);
	if (area < 1)
		throw new Error('轮廓面积过小或存在自交');
	const circle = wholeCircle(points, tolerance, area);
	if (circle)
		return circle;
	const { ring, knots } = simplify(points, tolerance);
	if (knots.length < 4)
		throw new Error('轮廓过小，请降低拟合容差');
	const longest = knots.slice(1).map((k, i) => ring.slice(knots[i], k + 1)).sort((a, b) => b.length - a.length)[0];
	const margin = Math.floor(longest.length / 5);
	const axes = [principal(longest.slice(margin, longest.length - margin)), principal(points), xy(1, 0)];
	for (const u of axes) {
		const box = roundedBox(points, u, tolerance, area, boxNoise);
		if (box)
			return signed > 0 ? box : { ...box, segments: box.segments.reverse().map(reverse) };
	}
	const result = piecewise(ring, knots, tolerance);
	classifyContours(result.segments);
	return result;
}
