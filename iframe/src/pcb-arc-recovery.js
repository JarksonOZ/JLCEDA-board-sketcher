import { circle3, cross, dist, dot, nearLine, sub, sweep, TAU, units, xy } from './geometry.js';

// SDK 路径以 mil 计。顶点约束控制圆拟合，弦内约束防止把共圆的多边形抹圆。
const vertexLimit = 0.0003 / units.mil;
const chordLimit = 0.001 / units.mil;
const minEdges = 16;
const maxStep = Math.PI / 120;

function recoverRun(edges, start, end, slot = false) {
	const n = end - start;
	if (n < minEdges)
		return;
	const a = edges[start].a;
	const b = edges[end - 1].b;
	const closed = a.x === b.x && a.y === b.y;
	if (closed && n !== edges.length)
		return;
	// 开弧使用原始首尾点，保持与相邻直边、原生弧的连接。
	const at = t => edges[start + Math.floor(t * n)].a;
	let c;
	try {
		c = closed ? circle3(a, at(1 / 3), at(2 / 3)) : circle3(a, at(0.5), b);
	}
	catch {
		return;
	}
	const r = dist(a, c);
	let turn = 0;
	for (let i = start; i < end; i++) {
		const edge = edges[i];
		const u = sub(edge.a, c);
		const v = sub(edge.b, c);
		const step = Math.atan2(cross(u, v), dot(u, v));
		if (!step || Math.abs(step) > (slot ? Math.PI / 48 : maxStep) || step * turn < 0
			|| Math.abs(dist(edge.b, c) - r) >= vertexLimit
			|| r - dist(c, nearLine(c, edge.a, edge.b)) >= chordLimit) {
			return;
		}
		turn += step;
	}
	if (closed)
		return Math.abs(Math.abs(turn) - TAU) < 1e-7 ? ['CIRCLE', c.x, c.y, r] : undefined;
	if (slot && Math.abs(Math.abs(turn) - Math.PI) > 1e-4)
		return;
	if (Math.abs(turn) < Math.PI / 12 || Math.abs(turn) >= TAU)
		return;
	return ['ARC', sweep(a, b, c, turn < 0) * 180 / Math.PI, b.x, b.y];
}

// 仅长直边之间的半圆槽允许较大步角。顶点和弦内误差仍须全部合格。
function betweenStraights(edges, i, j, closed) {
	const left = edges[i - 1] ?? (closed && edges.at(-1));
	const right = edges[j] ?? (closed && edges[0]);
	return left?.op === 'L' && right?.op === 'L'
		&& left.length > 3 * edges[i].length && right.length > 3 * edges[j - 1].length
		&& dot(left.delta, right.delta) < -0.99999 * left.length * right.length;
}

// 两端存在过渡波纹时，从弧中部向外查找连续共圆区间。保留区间外的每个点，
// 再按实际截取的端点重新拟合并复验一次，绝不递归拆分非圆曲线。
function recoverMiddle(edges, start, end) {
	const at = t => edges[start + Math.floor(t * (end - start))].a;
	let c;
	try {
		c = circle3(at(0.25), at(0.5), at(0.75));
	}
	catch {
		return;
	}
	const r = dist(c, at(0.5));
	const error = p => Math.abs(dist(p, c) - r);
	const mid = Math.floor((start + end) / 2);
	let lo = mid;
	let hi = mid;
	while (lo > start && error(edges[lo - 1].a) < vertexLimit)
		lo--;
	while (hi < end && error(edges[hi].b) < vertexLimit)
		hi++;
	while (lo < mid && error(edges[lo].a) > vertexLimit / 2)
		lo++;
	while (hi > mid && error(edges[hi - 1].b) > vertexLimit / 2)
		hi--;
	const arc = recoverRun(edges, lo, hi);
	if (arc && Math.abs(arc[1]) >= 120 && Math.abs(arc[1]) <= 180)
		return { lo, hi, arc };
}

// 只尝试完整的连续短边组。整组失败就保留，避免将椭圆、样条切成一串局部圆弧。
function separates(a, b) {
	return a.op !== 'L' || b.op !== 'L' || !a.length || !b.length
		|| Math.max(a.length, b.length) > 3 * Math.min(a.length, b.length)
		|| dot(a.delta, b.delta) < Math.cos(Math.PI / 36) * a.length * b.length;
}

export function recoverPcbArcs(source) {
	if (Array.isArray(source[0])) {
		const paths = source.map(recoverPcbArcs);
		return paths.some((p, i) => p !== source[i]) ? paths : source;
	}
	if (source.length < 2 + 2 * minEdges || !Number.isFinite(source[0]) || !Number.isFinite(source[1]))
		return source;
	let edges = [];
	let op = 'L';
	const first = xy(source[0], source[1]);
	let a = first;
	for (let i = 2; i < source.length;) {
		if (typeof source[i] === 'string')
			op = source[i++];
		const count = op === 'L' ? 2 : op === 'ARC' || op === 'CARC' ? 3 : op === 'C' ? 6 : 0;
		if (!count || i + count > source.length)
			return source;
		for (let k = i; k < i + count; k++) {
			if (!Number.isFinite(source[k]))
				return source;
		}
		const b = xy(source[i + count - 2], source[i + count - 1]);
		edges.push({ a, b, op, i, count, length: dist(a, b), delta: sub(b, a) });
		a = b;
		i += count;
	}
	// 闭合路径可能从半圆中间开始。只在分界处换起点，开放路径绝不跨端点拼接。
	const closed = a.x === first.x && a.y === first.y;
	for (let i = closed ? 0 : 1; i < edges.length; i++) {
		const before = edges.at(i - 1);
		const after = edges[i];
		if (before.op === 'L' && after.op === 'L' && dot(before.delta, after.delta) < -0.98 * before.length * after.length)
			return source;
	}
	if (closed) {
		const seam = edges.findIndex((e, i) => separates(edges.at(i - 1), e));
		if (seam > 0)
			edges = edges.slice(seam).concat(edges.slice(0, seam));
	}
	const result = [edges[0].a.x, edges[0].a.y];
	// 原生指令可能只出现一次，后续端点沿用上条指令。
	function copy(i, j) {
		if (i < j)
			result.push(edges[i].op);
		for (let k = i; k < j; k++) {
			const e = edges[k];
			for (let t = 0; t < e.count; t++)
				result.push(source[e.i + t]);
		}
	}
	let changed = false;
	for (let i = 0; i < edges.length;) {
		let j = i + 1;
		while (j < edges.length && !separates(edges[j - 1], edges[j]))
			j++;
		let arc = recoverRun(edges, i, j);
		let lo = i;
		let hi = j;
		if (!arc && j - i >= 48 && betweenStraights(edges, i, j, closed)) {
			arc = recoverRun(edges, i, j, true);
			if (!arc && j - i >= 120) {
				const middle = recoverMiddle(edges, i, j);
				if (middle)
					({ lo, hi, arc } = middle);
			}
		}
		if (arc?.[0] === 'CIRCLE')
			return arc;
		if (arc) {
			copy(i, lo);
			result.push(...arc);
			copy(hi, j);
			changed = true;
		}
		else {
			copy(i, j);
		}
		i = j;
	}
	return changed ? result : source;
}
