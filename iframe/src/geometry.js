import { curveDomain, equationSymbols, sketchExpression } from './equations.js';
import { bezierDifferential, blend, clipBezier, controlSplineSpans, homogeneous, project } from './spline.js';

const EPS = 1e-7;
const TAU = 2 * Math.PI;
const units = { dm: 100, mm: 1, m: 1000, inch: 25.4, mil: 0.0254 };
const xy = (x, y) => ({ x, y });
const add = (a, b) => xy(a.x + b.x, a.y + b.y);
const sub = (a, b) => xy(a.x - b.x, a.y - b.y);
const mul = (a, k) => xy(a.x * k, a.y * k);
const dot = (a, b) => a.x * b.x + a.y * b.y;
const cross = (a, b) => a.x * b.y - a.y * b.x;
const norm = a => Math.hypot(a.x, a.y);
const dist = (a, b) => norm(sub(a, b));
const perp = a => xy(-a.y, a.x);
const dir = a => Math.atan2(a.y, a.x);
const unit = a => mul(a, 1 / (norm(a) || 1));
const polar = (a, r = 1) => xy(Math.cos(a) * r, Math.sin(a) * r);
const mix = (a, b, t) => add(a, mul(sub(b, a), t));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const positive = a => ((a % TAU) + TAU) % TAU;
const copy = o => JSON.parse(JSON.stringify(o));
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
function numberInput(s, unitName = 'mm', degrees = false) {
	const m = String(s)
		.trim()
		.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(mm|mil|dm|m|inch|in|°|deg|rad)?$/i);
	if (!m)
		throw new Error('请输入有效数值和单位');
	const v = Number(m[1]);
	const suffix = (m[2] || '').toLowerCase();
	if (!Number.isFinite(v))
		throw new Error('数值超出范围');
	if (degrees) {
		if (suffix && !['°', 'deg', 'rad'].includes(suffix))
			throw new Error('请输入角度');
		return suffix === 'rad' ? v : (v * Math.PI) / 180;
	}
	const f = units[suffix === 'in' ? 'inch' : suffix || unitName];
	if (!f)
		throw new Error('长度单位无效');
	return v * f;
}
function format(v, u = 'mm') {
	return Number((v / units[u]).toFixed({ dm: 6, mm: 5, m: 8, inch: 6, mil: 4 }[u])).toString();
}
function blank() {
	return {
		version: 2,
		seq: 0,
		unit: 'mm',
		points: { O: xy(0, 0) },
		entities: {},
		constraints: [],
		patterns: [],
	};
}
function point(d, p) {
	if (!Number.isFinite(p.x) || !Number.isFinite(p.y))
		throw new Error('点坐标无效');
	const id = `p${++d.seq}`;
	d.points[id] = xy(p.x, p.y);
	return id;
}
function entity(d, kind, ids, opts = {}) {
	const id = `e${++d.seq}`;
	d.entities[id] = { id, kind, p: [...ids], construction: false, layer: d.drawLayer || 'board', ...opts };
	return id;
}
// 内层禁止区域沿用 keepout 类型，判断或继承输出层时还要看原始铜层号。
function outputLayerKey(e) {
	return e?.layer === 'keepout' && e.singleLayerKeepout ? e.pcbLayerId : e?.layer || 'board';
}
function edgeStyle(e) {
	const style = { layer: e?.layer || 'board', construction: !!e?.construction };
	if (style.layer === 'keepout' && e.singleLayerKeepout)
		Object.assign(style, { singleLayerKeepout: true, pcbLayerId: e.pcbLayerId });
	return style;
}
// 分割和合并会更换实体 ID，原位区域和阵列仍须引用编辑后的边。
function replaceEdgeMembers(d, ids, replacements, insert = false) {
	if (!replacements.length)
		return;
	const remap = (members, next) => insert ? [...members, ...next] : members.flatMap(id => id === ids[0] ? next : ids.includes(id) ? [] : [id]);
	for (const edit of d.pcbEdits || []) {
		if (!ids.every(id => edit.members.includes(id)))
			continue;
		if (['line', 'arc', 'text'].includes(edit.kind) && (replacements.length !== 1 || d.entities[replacements[0]].kind !== edit.kind))
			throw new Error('原位编辑不能更换原图元类型，请先解除关联');
		const retained = replacements.filter(id => !d.entities[id].construction);
		if (retained.length)
			edit.members = remap(edit.members, retained);
	}
	for (const k of d.patterns) {
		if (ids.every(id => k.seeds.includes(id)))
			k.seeds = remap(k.seeds, replacements);
	}
}
function rule(d, type, refs, opts = {}) {
	const c = { id: `c${++d.seq}`, type, refs: [...refs], ...opts };
	d.constraints.push(c);
	return c;
}
const L = (a, b) => ({ k: 'L', a, b });
const A = (a, b, c, sw) => ({ k: 'A', a, b, c, sw });
const C = (c, r) => ({ k: 'C', c, r });
function sweep(a, b, c, cw = false) {
	const q = positive(dir(sub(b, c)) - dir(sub(a, c)));
	return cw ? (q === 0 ? 0 : q - TAU) : q;
}
function circle3(a, b, c) {
	const u = sub(b, a);
	const v = sub(c, a);
	const det = 2 * cross(u, v);
	if (Math.abs(det) < EPS * Math.max(1, norm(u), norm(v)))
		throw new Error('三个点不能共线');
	return add(a, xy((dot(u, u) * v.y - dot(v, v) * u.y) / det, (dot(v, v) * u.x - dot(u, u) * v.x) / det));
}
function nearLine(p, a, b, finite = true) {
	const v = sub(b, a);
	const raw = dot(sub(p, a), v) / (dot(v, v) || 1);
	const t = finite ? clamp(raw, 0, 1) : raw;
	return mix(a, b, t);
}
const entityPoints = e => [...e.p, ...Object.values(e.handles || {})];
function tangentHandles(d, e) {
	return Object.fromEntries(Object.entries(e.handles || {}).map(([i, id]) => [i, d.points[id]]));
}
function splineAt(ps, t, style, handles = {}) {
	if (style === 'control') {
		let list = ps.slice();
		while (list.length > 1) list = list.slice(1).map((q, i) => mix(list[i], q, t));
		return list[0];
	}
	const t0 = clamp(t, 0, 1) * (ps.length - 1);
	const i = Math.min(Math.floor(t0), ps.length - 2);
	const f = t0 - i;
	const a = ps[Math.max(0, i - 1)];
	const b = ps[i];
	const c = ps[i + 1];
	const e = ps[Math.min(ps.length - 1, i + 2)];
	const f2 = f * f;
	const f3 = f2 * f;
	const m0 = handles[i] ? mul(sub(handles[i], b), 3) : mul(sub(c, a), 0.5);
	const m1 = handles[i + 1] ? mul(sub(c, handles[i + 1]), 3) : mul(sub(e, b), 0.5);
	const at = k =>
		(2 * f3 - 3 * f2 + 1) * b[k] + (f3 - 2 * f2 + f) * m0[k] + (-2 * f3 + 3 * f2) * c[k] + (f3 - f2) * m1[k];
	return xy(at('x'), at('y'));
}
// 贝塞尔曲线段始终位于其控制多边形的凸包内。
function flattenBezier(control, tol, lines, u0 = 0, u1 = 1, depth = 0) {
	const first = control[0];
	const last = control.at(-1);
	const error = Math.max(0, ...control.slice(1, -1).map(p => dist(p, nearLine(p, first, last))));
	if (error <= tol) {
		lines.push({ ...L(first, last), errorBound: error, u0, u1 });
		return;
	}
	if (depth >= 22 || lines.length > 24000)
		throw new Error('曲线细分超出段数上限');
	const left = [first];
	const right = [last];
	let row = control;
	while (row.length > 1) {
		row = row.slice(1).map((p, i) => mix(row[i], p, 0.5));
		left.push(row[0]);
		right.push(row.at(-1));
	}
	const mid = (u0 + u1) / 2;
	flattenBezier(left, tol, lines, u0, mid, depth + 1);
	flattenBezier(right.reverse(), tol, lines, mid, u1, depth + 1);
}
function splineControls(d, e) {
	const ps = e.p.map(id => d.points[id]);
	if (e.style === 'control')
		return [ps];
	const handles = tangentHandles(d, e);
	return ps.slice(1).map((b, i) => {
		const a = ps[i];
		const h1 = handles[i] ?? add(a, mul(sub(b, ps[Math.max(0, i - 1)]), 1 / 6));
		const h2 = handles[i + 1] ?? sub(b, mul(sub(ps[Math.min(ps.length - 1, i + 2)], a), 1 / 6));
		if (!e.curvatures && !e.curvatureContinuous)
			return [a, h1, h2, b];
		const v0 = mul(sub(h1, a), 3);
		const v1 = mul(sub(b, h2), 3);
		const acceleration = (index, v, cubic) => {
			const k = e.curvatures?.[index];
			if (k !== undefined)
				return mul(perp(unit(v)), k * dot(v, v));
			if (e.curvatureContinuous && index > 0 && index < ps.length - 1)
				return sub(add(ps[index - 1], ps[index + 1]), mul(ps[index], 2));
			return cubic;
		};
		const x0 = acceleration(i, v0, mul(add(sub(h2, mul(h1, 2)), a), 6));
		const x1 = acceleration(i + 1, v1, mul(add(sub(h1, mul(h2, 2)), b), 6));
		return [a, add(a, mul(v0, 0.2)), add(add(a, mul(v0, 0.4)), mul(x0, 0.05)), add(sub(b, mul(v1, 0.4)), mul(x1, 0.05)), sub(b, mul(v1, 0.2)), b];
	});
}
export function splineBezierSpans(d, e) {
	return e.style === 'control'
		? controlSplineSpans(e.p.map(id => d.points[id]), e.degree, e.weights)
		: splineControls(d, e).map(span => span.map(p => homogeneous(p)));
}
function flattenRational(controls, tol, lines, u0 = 0, u1 = 1, depth = 0) {
	const ps = controls.map(project);
	const a = ps[0];
	const b = ps.at(-1);
	const error = Math.max(0, ...ps.slice(1, -1).map(p => dist(p, nearLine(p, a, b))));
	if (error <= tol) {
		lines.push({ ...L(a, b), errorBound: error, u0, u1 });
		return;
	}
	if (depth >= 22 || lines.length > 24000)
		throw new Error('曲线细分超出段数上限');
	const left = [controls[0]];
	const right = [controls.at(-1)];
	let row = controls;
	while (row.length > 1) {
		row = row.slice(1).map((p, i) => blend(row[i], p, 0.5));
		left.push(row[0]);
		right.push(row.at(-1));
	}
	const half = (u0 + u1) / 2;
	flattenRational(left, tol, lines, u0, half, depth + 1);
	flattenRational(right.reverse(), tol, lines, half, u1, depth + 1);
}
function bezierFrame(spans) {
	return (t) => {
		const s = clamp(t, 0, 1) * spans.length;
		const i = Math.min(spans.length - 1, Math.floor(s));
		const { p, v, a } = bezierDifferential(spans[i], s - i);
		return { p, v: unit(v), curv: norm(v) > 1e-9 ? cross(v, a) / norm(v) ** 3 : 0 };
	};
}
export function curvatureFrame(d, e) {
	if (e.kind === 'spline') {
		const frame = bezierFrame(splineBezierSpans(d, e));
		const [start, end] = e.range ?? [0, 1];
		return t => frame(start + (end - start) * t);
	}
	const [a, b, c] = e.p.map(id => d.points[id]);
	if (e.kind === 'conic')
		return bezierFrame([[homogeneous(a), homogeneous(b, e.rho / (1 - e.rho)), homogeneous(c)]]);
	if (['arc', 'circle', 'ellipse', 'ellipseArc'].includes(e.kind)) {
		const elliptical = e.kind.startsWith('ellipse');
		const radius = e.kind === 'circle' ? e.r : dist(a, b);
		const axis = e.kind === 'circle' ? 0 : dir(sub(b, a));
		const minor = elliptical ? e.r : radius;
		const start = e.t0 ?? 0;
		const span = e.kind === 'arc' ? sweep(b, c, a, e.cw) : e.span ?? TAU;
		return (t) => {
			const angle = start + span * t;
			const u = polar(axis, radius);
			const v = polar(axis + Math.PI / 2, minor);
			const tangent = add(mul(u, -Math.sin(angle)), mul(v, Math.cos(angle)));
			return { p: add(a, add(mul(u, Math.cos(angle)), mul(v, Math.sin(angle)))), v: mul(unit(tangent), Math.sign(span)), curv: Math.sign(span) * radius * minor / norm(tangent) ** 3 };
		};
	}
	return null;
}
function sampleEquation(at, u0, u1, a, b, tolerance, lines, depth = 0) {
	if (lines.length >= 24000)
		throw new Error('方程曲线超出细分上限，请缩短参数区间');
	const half = (u0 + u1) / 2;
	const m = at(half);
	// 周期函数在每次二分取样时都可能恰好取零。
	// 因此在每个递归区间内再选取两个偏离二分网格的参数进行检查。
	const delta = (u1 - u0) * Math.sqrt(3) / 6;
	const probes = [at((u0 + half) / 2), m, at((half + u1) / 2), at(half - delta), at(half + delta)];
	const error = Math.max(...probes.map(p => dist(p, nearLine(p, a, b))));
	if (error <= tolerance) {
		if (dist(a, b) > EPS)
			lines.push({ ...L(a, b), u0, u1 });
		return;
	}
	if (depth >= 18)
		throw new Error('方程在指定区间内无法稳定离散');
	sampleEquation(at, u0, half, a, m, tolerance, lines, depth + 1);
	sampleEquation(at, half, u1, m, b, tolerance, lines, depth + 1);
}
function curvePieces(d, e, tol = 0.008) {
	const ps = e.p.map(id => d.points[id]);
	const [a, b, c] = ps;
	const r = e.r;
	if (e.kind === 'line')
		return [L(a, b)];
	if (e.kind === 'point' || e.kind === 'text')
		return [];
	if (e.kind === 'circle')
		return [C(a, r)];
	if (e.kind === 'arc')
		return [A(b, c, a, sweep(b, c, a, e.cw))];
	if (e.kind === 'parabola') {
		const axis = sub(b, a);
		const side = perp(axis);
		const at = t => add(a, add(mul(side, 2 * t), mul(axis, t * t)));
		const t0 = e.domainStart;
		const t1 = e.domainEnd;
		const p = at(t0);
		const q = at(t1);
		const control = add(p, mul(add(side, mul(axis, t0)), t1 - t0));
		const lines = [];
		flattenBezier([p, control, q], tol, lines);
		return lines;
	}
	if (e.kind === 'conic') {
		const w = e.rho / (1 - e.rho);
		const lines = [];
		flattenRational([homogeneous(a), homogeneous(b, w), homogeneous(c)], tol, lines);
		return lines;
	}
	if (e.kind === 'equation') {
		const { lookup } = equationSymbols(d);
		const x = e.parametric ? sketchExpression(e.formulaX, 't', lookup) : t => t;
		const y = sketchExpression(e.formulaY, e.parametric ? 't' : 'x', lookup);
		const [start, end] = e.domainFormulaStart !== undefined
			? curveDomain(e.domainFormulaStart, e.domainFormulaEnd, lookup)
			: [e.domainStart, e.domainEnd];
		const axis = sub(b, a);
		const side = mul(perp(axis), e.reversed ? -1 : 1);
		const at = (t) => {
			const v = start + (end - start) * t;
			return add(a, add(mul(axis, x(v)), mul(side, y(v))));
		};
		const lines = [];
		for (let i = 0; i < 64; i++)
			sampleEquation(at, i / 64, (i + 1) / 64, at(i / 64), at((i + 1) / 64), tol, lines);
		if (!lines.length)
			throw new Error('方程曲线必须包含两个不同的点');
		return lines;
	}
	if (e.kind === 'polygon') {
		const u = sub(b, a);
		const base = dir(u);
		const rad = norm(u);
		const n = e.n;
		const pts = Array.from({ length: n }, (_, i) => add(a, polar(base + (TAU * i) / n, rad)));
		return pts.map((p, i) => L(p, pts[(i + 1) % n]));
	}
	if (e.kind === 'slot') {
		const n = mul(perp(unit(sub(b, a))), r);
		const al = add(a, n);
		const bl = add(b, n);
		const br = sub(b, n);
		const ar = sub(a, n);
		return [L(al, bl), A(bl, br, b, -Math.PI), L(br, ar), A(ar, al, a, -Math.PI)];
	}
	if (e.kind === 'arcslot') {
		const rad = dist(a, b);
		const vb = unit(sub(b, a));
		const vc = unit(sub(c, a));
		const sw = sweep(b, c, a, e.cw);
		const s = Math.sign(sw);
		const bo = add(a, mul(vb, rad + r));
		const bi = add(a, mul(vb, rad - r));
		const co = add(a, mul(vc, rad + r));
		const ci = add(a, mul(vc, rad - r));
		return [A(bo, co, a, sw), A(co, ci, c, s * Math.PI), A(ci, bi, a, -sw), A(bi, bo, b, s * Math.PI)];
	}
	if (e.kind === 'ellipse' || e.kind === 'ellipseArc') {
		const u = sub(b, a);
		const v = mul(perp(unit(u)), r);
		const start = e.t0 ?? 0;
		const sw = e.span ?? TAU;
		const largest = Math.max(norm(u), r);
		const pieces = Math.max(4, Math.ceil(Math.abs(sw) * Math.sqrt(largest / (8 * tol))));
		if (pieces > 24000)
			throw new Error(`椭圆 ${e.id} 超出细分上限`);
		const bound = (largest * (sw / pieces) ** 2) / 8;
		const at = i =>
			add(a, add(mul(u, Math.cos(start + (sw * i) / pieces)), mul(v, Math.sin(start + (sw * i) / pieces))));
		return Array.from({ length: pieces }, (_, i) => ({ ...L(at(i), at(i + 1)), errorBound: bound, u0: i / pieces, u1: (i + 1) / pieces }));
	}
	if (e.kind === 'spline') {
		const lines = [];
		try {
			const spans = splineBezierSpans(d, e);
			const [start, end] = e.range ?? [0, 1];
			spans.forEach((ps, i) => {
				const lo = Math.max(start, i / spans.length);
				const hi = Math.min(end, (i + 1) / spans.length);
				if (hi - lo > 1e-10) {
					const span = clipBezier(ps, clamp(lo * spans.length - i, 0, 1), clamp(hi * spans.length - i, 0, 1));
					flattenRational(span, tol, lines, (lo - start) / (end - start), (hi - start) / (end - start));
				}
			});
		}
		catch (e2) {
			throw new Error(`${e.id} ${e2.message}`);
		}
		return lines;
	}
	throw new Error('未知草图实体');
}
function samples(part, tol = 0.008) {
	if (part.k === 'L')
		return [part.a, part.b];
	const full = part.k === 'C';
	const r = full ? part.r : dist(part.a, part.c);
	const sw = full ? TAU : part.sw;
	const start = full ? 0 : dir(sub(part.a, part.c));
	const step = Math.min(Math.PI / 8, 2 * Math.acos(clamp(1 - tol / Math.max(r, EPS), -1, 1)));
	const n = Math.max(2, Math.ceil(Math.abs(sw) / Math.max(step, 1e-5)));
	if (n > 30000)
		throw new Error('圆弧尺度超限');
	const pts = Array.from({ length: n + 1 }, (_, i) => add(part.c, polar(start + (sw * i) / n, r)));
	if (!full) {
		pts[0] = part.a;
		pts[n] = part.b;
	}
	else {
		pts[n] = pts[0];
	}
	return pts;
}
function lengthOf(p) {
	return p.k === 'C' ? TAU * p.r : p.k === 'A' ? Math.abs(p.sw) * dist(p.c, p.a) : dist(p.a, p.b);
}
function reverse(p) {
	return p.k === 'C' ? p : { ...p, a: p.b, b: p.a, ...(p.k === 'A' ? { sw: -p.sw } : {}) };
}
function patternTransforms(k, d) {
	if (!Number.isInteger(k.n) || k.n < 1 || k.n > 1000)
		throw new Error('阵列数量须为 1 至 1000 的整数');
	if (k.kind === 'linear' && k.two && (!Number.isInteger(k.n2) || k.n2 < 1 || k.n * k.n2 > 4000))
		throw new Error('第二方向数量无效或总数超过 4000');
	const results = [];
	const seen = new Set();
	const skip = new Set(k.skip || []);
	const base = k.centerRef ? d.points[k.centerRef] : k.center;
	const addTransform = (key, angle, t, anchor = xy(0, 0)) => {
		const hash = [Math.sin(angle), Math.cos(angle), t.x, t.y].map(v => Math.round(v * 1e7)).join(',');
		if (seen.has(hash) && !skip.has(key))
			throw new Error('阵列实例重合，请调整方向、数量或间距');
		if (!skip.has(key))
			seen.add(hash);
		const c = Math.cos(angle);
		const s = Math.sin(angle);
		results.push({
			key,
			skipped: skip.has(key),
			map: (p) => {
				const q = sub(p, anchor);
				return add(add(anchor, t), xy(q.x * c - q.y * s, q.x * s + q.y * c));
			},
		});
	};
	if (k.kind === 'linear') {
		const angleOf = (id, angle) => {
			if (!id)
				return angle;
			const e = d.entities[id];
			if (e?.kind !== 'line')
				throw new Error('阵列方向参考已失效');
			return dir(sub(d.points[e.p[1]], d.points[e.p[0]]));
		};
		const a1 = angleOf(k.axisRef, k.angle);
		const a2 = k.two ? angleOf(k.axisRef2, k.angle2) : 0;
		const n2 = k.two ? k.n2 : 1;
		if (k.n * n2 < 2 || !(k.pitch > 0) || (k.two && !(k.pitch2 > 0)))
			throw new Error('阵列至少需要两个实例，间距须大于零');
		for (let j = 0; j < n2; j++) {
			for (let i = 0; i < k.n; i++) {
				addTransform(
					`${i},${j}`,
					0,
					add(polar(a1, i * k.pitch * (k.reverse ? -1 : 1)), k.two ? polar(a2, j * k.pitch2 * (k.reverse2 ? -1 : 1)) : xy(0, 0)),
				);
			}
		}
	}
	else {
		if (
			k.n < 2
			|| !base
			|| !Number.isFinite(base.x)
			|| !Number.isFinite(base.y)
			|| !(k.span > 0 && k.span <= TAU + EPS)
		) {
			throw new Error('请检查阵列中心、数量和角度');
		}
		const step = k.stepMode ? k.span : k.span / (Math.abs(k.span - TAU) < EPS ? k.n : k.n - 1);
		for (let i = 0; i < k.n; i++) addTransform(String(i), i * step * (k.reverse ? -1 : 1), xy(0, 0), base);
	}
	return results;
}
function mapPiece(p, f, reflection = false) {
	if (p.k === 'C')
		return C(f(p.c), p.r);
	return p.k === 'A'
		? A(f(p.a), f(p.b), f(p.c), p.sw * (reflection ? -1 : 1))
		: { ...p, a: f(p.a), b: f(p.b) };
}
function chains(edges, strict = false) {
	const tol = 0.00003;
	const nodes = [];
	const cells = new Map();
	const items = [];
	const rings = [];
	function node(p) {
		const x = Math.floor(p.x / tol);
		const y = Math.floor(p.y / tol);
		for (let i = -1; i <= 1; i++) {
			for (let j = -1; j <= 1; j++) {
				for (const n of cells.get(`${x + i},${y + j}`) || []) {
					if (dist(nodes[n].p, p) <= tol)
						return n;
				}
			}
		}
		const id = nodes.length;
		const key = `${x},${y}`;
		nodes.push({ p, links: [] });
		if (!cells.has(key))
			cells.set(key, []);
		cells.get(key).push(id);
		return id;
	}
	for (const part of edges) {
		if (part.k === 'C') {
			rings.push([part]);
			continue;
		}
		if (lengthOf(part) < EPS)
			throw Object.assign(new Error(`存在零长度边 ${part.owner || ''}`), { ids: [part.owner] });
		const a = node(part.a);
		const b = node(part.b);
		const i = items.length;
		items.push({ part, a, b });
		nodes[a].links.push(i);
		nodes[b].links.push(i);
	}
	for (const n of nodes) {
		if (n.links.length > 2 || (strict && n.links.length !== 2)) {
			const err = new Error(
				`${n.links.length > 2 ? '分叉或重复边' : '轮廓有开口'
				}，位于 (${
					n.p.x.toFixed(3)
				}, ${
					n.p.y.toFixed(3)
				}) mm`,
			);
			err.ids = n.links.map(i => items[i].part.owner);
			err.at = n.p;
			throw err;
		}
	}
	const visited = new Set();
	const walk = (start, edge) => {
		const path = [];
		let n = start;
		let i = edge;
		while (i !== undefined && !visited.has(i)) {
			visited.add(i);
			const item = items[i];
			const forward = n === item.a;
			path.push(forward ? item.part : { ...reverse(item.part), owner: item.part.owner });
			n = forward ? item.b : item.a;
			i = nodes[n].links.find(k => !visited.has(k));
		}
		if (path.length)
			rings.push(path);
	};
	for (const [n, v] of nodes.entries()) {
		if (v.links.length === 1)
			walk(n, v.links[0]);
	}
	for (const [i, e] of items.entries()) {
		if (!visited.has(i))
			walk(e.a, i);
	}
	return rings;
}
function offsetEdge(p, delta) {
	if (p.k === 'C') {
		const r = p.r + delta;
		if (r <= EPS)
			throw new Error('偏移超过圆半径');
		return C(p.c, r);
	}
	if (p.k === 'L') {
		const t = mul(perp(unit(sub(p.b, p.a))), delta);
		return L(add(p.a, t), add(p.b, t));
	}
	const old = dist(p.c, p.a);
	const r = old - Math.sign(p.sw) * delta;
	if (r <= EPS)
		throw new Error('偏移使圆弧退化');
	return A(add(p.c, mul(sub(p.a, p.c), r / old)), add(p.c, mul(sub(p.b, p.c), r / old)), p.c, p.sw);
}
function offsetPieces(es, k) {
	const loops = chains(es);
	const out = [];
	for (const loop of loops) {
		const closed = loop[0].k === 'C' || dist(loop[0].a, loop.at(-1).b) < 0.00003;
		const rails = (k.both ? [k.distance, -k.distance] : [k.distance]).map((delta) => {
			const result = loop.map(p => offsetEdge(p, delta));
			if (result[0].k === 'C')
				return result;
			for (let i = 0; i < result.length - (closed ? 0 : 1); i++) {
				const a = result[i];
				const b = result[(i + 1) % result.length];
				if (dist(a.b, b.a) < EPS)
					continue;
				const join = intersections(a, b, false).sort((p, q) => dist(p, loop[i].b) - dist(q, loop[i].b))[0];
				if (!join)
					throw new Error('偏移后相邻边没有交点，请减小距离');
				a.b = join;
				b.a = join;
				if (a.k === 'A')
					a.sw = sweep(a.a, a.b, a.c, a.sw < 0);
				if (b.k === 'A')
					b.sw = sweep(b.a, b.b, b.c, b.sw < 0);
			}
			return result;
		});
		if (k.both && !closed && k.cap !== 'none') {
			const [a, b] = rails;
			const back = b.slice().reverse().map(reverse);
			const p = a.at(-1).b;
			const q = back[0].a;
			const r = back.at(-1).b;
			const s = a[0].a;
			const sg = Math.sign(k.distance);
			const end = k.cap === 'round' ? A(p, q, loop.at(-1).b, -sg * Math.PI) : L(p, q);
			const start = k.cap === 'round' ? A(r, s, loop[0].a, -sg * Math.PI) : L(r, s);
			out.push(...a, end, ...back, start);
		}
		else {
			out.push(...rails.flat());
		}
	}
	return out;
}
function outlines(d, construction = false, tol = 0.008) {
	const groups = [];
	const cache = new Map();
	for (const e of Object.values(d.entities)) {
		const pieces = curvePieces(d, e, tol);
		cache.set(e.id, pieces);
		if (construction || !e.construction)
			groups.push({ id: e.id, e, pieces });
	}
	for (const k of d.patterns) {
		if (k.kind === 'offset') {
			if (!k.layer && new Set(k.seeds.map(id => outputLayerKey(d.entities[id]))).size > 1)
				throw new Error('关联偏移的种子必须在同一 PCB 输出层');
			const pieces = offsetPieces(
				k.seeds.flatMap(id => cache.get(id) || []),
				k,
			);
			const style = k.layer ? { layer: k.layer } : edgeStyle(d.entities[k.seeds[0]]);
			groups.push({ id: k.id, e: { id: k.id, kind: 'offset', p: [], ...style, construction: false }, pieces });
			continue;
		}
		const placements = patternTransforms(k, d);
		for (const t of placements.slice(1)) {
			if (!t.skipped) {
				for (const id of k.seeds) {
					const e = d.entities[id];
					if (e && (construction || !e.construction)) {
						groups.push({
							id: k.id,
							key: t.key,
							e,
							pieces: cache.get(id).map(p => mapPiece(p, t.map)),
							map: t.map,
						});
					}
				}
			}
		}
	}
	return groups;
}
function sweepContains(p, angle) {
	const start = dir(sub(p.a, p.c));
	return p.sw >= 0 ? positive(angle - start) <= p.sw + 1e-7 : positive(start - angle) <= -p.sw + 1e-7;
}
function nearestPiece(p, q) {
	if (p.k === 'L')
		return nearLine(q, p.a, p.b);
	const r = p.k === 'C' ? p.r : dist(p.a, p.c);
	const a = dir(sub(q, p.c));
	if (p.k === 'C' || sweepContains(p, a))
		return add(p.c, polar(a, r));
	return dist(q, p.a) < dist(q, p.b) ? p.a : p.b;
}
function edgeParams(e, p) {
	if (e.k === 'L')
		return dot(sub(p, e.a), sub(e.b, e.a)) / Math.max(EPS * EPS, dot(sub(e.b, e.a), sub(e.b, e.a)));
	if (e.k === 'C')
		return positive(dir(sub(p, e.c))) / TAU;
	const angle = dir(sub(p, e.c)) - dir(sub(e.a, e.c));
	return (e.sw < 0 ? -positive(-angle) : positive(angle)) / e.sw;
}
function edgeAt(e, t) {
	if (e.k === 'L')
		return mix(e.a, e.b, t);
	return add(
		e.c,
		polar(
			(e.k === 'C' ? 0 : dir(sub(e.a, e.c))) + t * (e.k === 'C' ? TAU : e.sw),
			e.k === 'C' ? e.r : dist(e.c, e.a),
		),
	);
}
function intersections(a, b, finite = true) {
	let hits = [];
	if (a.k === 'L' && b.k === 'L') {
		const u = sub(a.b, a.a);
		const v = sub(b.b, b.a);
		const den = cross(u, v);
		if (Math.abs(den) > EPS) {
			const delta = sub(b.a, a.a);
			const x = cross(delta, v) / den;
			const y = cross(delta, u) / den;
			if (!finite || (x >= -EPS && x <= 1 + EPS && y >= -EPS && y <= 1 + EPS))
				hits = [add(a.a, mul(u, x))];
		}
	}
	else if (a.k === 'L' || b.k === 'L') {
		if (b.k === 'L')
			return intersections(b, a, finite);
		const u = sub(a.b, a.a);
		const f = sub(a.a, b.c);
		const r = b.k === 'C' ? b.r : dist(b.a, b.c);
		const n = dot(u, u);
		const h = dot(f, u);
		const disc = h * h - n * (dot(f, f) - r * r);
		if (disc >= -EPS && n > EPS) {
			const delta = Math.sqrt(Math.max(0, disc));
			for (const t of [(-h - delta) / n, (-h + delta) / n]) {
				if (!finite || (t >= -EPS && t <= 1 + EPS))
					hits.push(add(a.a, mul(u, t)));
			}
		}
	}
	else {
		const r = a.k === 'C' ? a.r : dist(a.a, a.c);
		const s = b.k === 'C' ? b.r : dist(b.a, b.c);
		const v = sub(b.c, a.c);
		const n = norm(v);
		if (n > EPS && n <= r + s + EPS && n >= Math.abs(r - s) - EPS) {
			const x = (r * r - s * s + n * n) / (2 * n);
			const h = Math.sqrt(Math.max(0, r * r - x * x));
			const u = unit(v);
			const c = add(a.c, mul(u, x));
			hits = [add(c, mul(perp(u), h)), sub(c, mul(perp(u), h))];
		}
	}
	return hits.filter(
		(p, i) =>
			(!i || dist(p, hits[0]) > EPS)
			&& (!finite
				|| [a, b].every(
					e =>
						e.k !== 'A' || sweepContains(e, dir(sub(p, e.c))) || dist(p, e.a) < EPS || dist(p, e.b) < EPS,
				)),
	);
}
function validate(d) {
	if (d.version !== 2 || d.points.O?.x !== 0 || d.points.O?.y !== 0 || !(d.unit in units))
		throw new Error('草图原点、单位或版本无效');
	for (const p of Object.values(d.points)) {
		if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.max(Math.abs(p.x), Math.abs(p.y)) > 1e7)
			throw new Error('顶点坐标无效或超出范围');
	}
	for (const e of Object.values(d.entities)) {
		const ps = e.p.map(id => d.points[id]);
		if (e.kind === 'text' && (!(e.height > 0) || !Number.isFinite(e.height) || !e.text?.trim()))
			throw Object.assign(new Error('请输入文本内容和大于零的字高'), { ids: [e.id] });
		if (entityPoints(e).some(id => !d.points[id]))
			throw new Error('实体包含失效的点');
		if (e.r !== undefined && !(Number.isFinite(e.r) && e.r > EPS))
			throw new Error('半径或半宽必须大于零');
		if (e.kind !== 'point' && ps.length > 1 && dist(ps[0], ps[1]) < EPS)
			throw new Error('实体有重合的定义点');
		if (
			['arc', 'arcslot'].includes(e.kind)
			&& (dist(ps[1], ps[2]) < EPS || Math.abs(dist(ps[0], ps[1]) - dist(ps[0], ps[2])) > 1e-4)
		) {
			throw new Error('圆弧的半径或端点无效');
		}
		if (e.kind === 'arcslot' && dist(ps[0], ps[1]) <= e.r)
			throw new Error('圆弧槽宽度过大');
		if (['ellipse', 'ellipseArc'].includes(e.kind) && e.r > dist(ps[0], ps[1]) + EPS)
			throw new Error('短半轴长于长半轴，请先指定长轴');
		if (e.kind === 'ellipseArc' && !(Math.abs(e.span) > EPS && Math.abs(e.span) <= TAU))
			throw new Error('椭圆弧端点的参数角须不同');
		if (e.kind === 'conic' && (!(e.rho > 0 && e.rho < 1) || dist(ps[0], ps[2]) < EPS))
			throw new Error('圆锥曲线的端点须不同，且 0 < ρ < 1');
		if (e.kind === 'spline' && e.style === 'control') {
			if (e.weights && (e.weights.length !== e.p.length || e.weights.some(w => !Number.isFinite(w) || w < 0.001 || w > 1000)))
				throw new Error('控制点权重须在 0.001 至 1000 之间');
			if (e.degree && (![3, 5, 7].includes(e.degree) || e.p.length <= e.degree))
				throw new Error(`${e.degree} 阶 B 样条至少需要 ${e.degree + 1} 个控制点`);
		}
		if (e.kind === 'spline' && e.range && !(e.range[0] >= 0 && e.range[1] <= 1 && e.range[1] - e.range[0] > EPS))
			throw new Error('样条有效范围无效');
		if (['parabola', 'equation'].includes(e.kind) && !(Number.isFinite(e.domainStart) && Number.isFinite(e.domainEnd) && e.domainEnd > e.domainStart))
			throw new Error('曲线终参数须大于起参数');
	}
}

export {
	A,
	add,
	blank,
	C,
	chains,
	circle3,
	clamp,
	copy,
	cross,
	curvePieces,
	dir,
	dist,
	dot,
	edgeAt,
	edgeParams,
	edgeStyle,
	entity,
	entityPoints,
	EPS,
	flattenBezier,
	format,
	intersections,
	L,
	lengthOf,
	mapPiece,
	mix,
	mul,
	nearestPiece,
	nearLine,
	norm,
	numberInput,
	offsetPieces,
	outlines,
	outputLayerKey,
	patternTransforms,
	perp,
	point,
	polar,
	positive,
	replaceEdgeMembers,
	reverse,
	rule,
	samples,
	splineAt,
	splineControls,
	sub,
	sweep,
	tangentHandles,
	TAU,
	unit,
	units,
	validate,
	wrap,
	xy,
};
