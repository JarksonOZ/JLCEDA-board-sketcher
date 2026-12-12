import { A, clamp, cross, curvatureFrame, dist, edgeAt, edgeParams, entity, intersections, L, mul, nearestPiece, norm, outlines, point, rule, splineBezierSpans, sub, TAU } from './geometry.js';
import { clipBezier, project } from './spline.js';
import { physicalBox } from './topology.js';

const tolerance = 1e-7;
const composite = new Set(['polygon', 'slot', 'arcslot']);
function overlaps(a, b) {
	return !(a.minX > b.maxX + 0.000002 || b.minX > a.maxX + 0.000002 || a.minY > b.maxY + 0.000002 || b.minY > a.maxY + 0.000002);
}
function makeCurve(d, g) {
	const e = g.e;
	const pieces = g.pieces;
	const smooth = ['ellipse', 'ellipseArc', 'spline'].includes(e.kind);
	const frame = smooth ? curvatureFrame(d, e) : null;
	const closed = ['circle', 'ellipse', ...composite].includes(e.kind);
	function at(u) {
		u = clamp(u, 0, 1);
		if (smooth) {
			const p = frame(u).p;
			return g.map ? g.map(p) : p;
		}
		const n = Math.min(pieces.length - 1, Math.floor(u * pieces.length));
		return edgeAt(pieces[n], u * pieces.length - n);
	}
	return { id: g.id, e, closed, smooth, at, parts: pieces.map((p, i) => ({
		p,
		box: physicalBox(p),
		a: p.u0 ?? i / pieces.length,
		b: p.u1 ?? (i + 1) / pieces.length,
	})), stops: null };
}
function buildTrimIndex(d, protectConstruction = true) {
	const curves = outlines(d, true, 0.001).filter(g => g.pieces.length).map(g => makeCurve(d, g));
	return { d, curves, protectConstruction, targets: new Map(curves.filter(g => d.entities[g.id]).map(c => [c.id, c])) };
}
function parameter(part, pt) {
	let f;
	if (part.p.k !== 'C' && dist(pt, part.p.a) < 1e-8)
		f = 0;
	else if (part.p.k !== 'C' && dist(pt, part.p.b) < 1e-8)
		f = 1;
	else f = clamp(edgeParams(part.p, pt), 0, 1);
	return part.a + (part.b - part.a) * f;
}
function closest(c, q) {
	let best = { distance: Infinity, t: 0 };
	for (const p of c.parts) {
		const hit = nearestPiece(p.p, q);
		const distance = dist(q, hit);
		if (distance < best.distance)
			best = { distance, t: parameter(p, hit) };
	}
	return best;
}
function nearestTrimTarget(index, q, radius) {
	let chosen;
	for (const c of index.targets.values()) {
		if (index.protectConstruction && c.e.construction)
			continue;
		const { distance } = closest(c, q);
		if (distance < radius) {
			radius = distance;
			chosen = c.id;
		}
	}
	return chosen;
}
function velocity(c, u) {
	const a = clamp(u - 1e-6, 0, 1);
	const b = clamp(u + 1e-6, 0, 1);
	return mul(sub(c.at(b), c.at(a)), 1 / (b - a));
}
function crossingParameter(c, p, other, r, hit) {
	let a = parameter(p, hit);
	let b = parameter(r, hit);
	if (!c.smooth && !other.smooth)
		return a;
	for (let i = 0; i < 12; i++) {
		const delta = sub(other.at(b), c.at(a));
		if (norm(delta) < 1e-9)
			return a;
		const u = velocity(c, a);
		const v = velocity(other, b);
		const det = cross(u, v);
		if (Math.abs(det) < 1e-12)
			break;
		a = clamp(a + cross(delta, v) / det, 0, 1);
		b = clamp(b + cross(delta, u) / det, 0, 1);
	}
	return dist(c.at(a), other.at(b)) < 0.000002 ? a : null;
}
function stops(c, index, bounds) {
	if (!bounds.length && c.stops)
		return c.stops;
	const out = [];
	if (!bounds.length && composite.has(c.e.kind)) {
		for (const p of c.parts) out.push({ t: p.a, id: c.id });
	}
	for (const other of index.curves) {
		if (other === c || (bounds.length && !bounds.includes(other.id)))
			continue;
		for (const p of c.parts) {
			for (const r of other.parts) {
				if (!overlaps(p.box, r.box))
					continue;
				const hits = intersections(p.p, r.p);
				if (!hits.length && r.p.k !== 'C' && !c.smooth && !other.smooth) {
					// Collinear overlaps and coincident arcs have endpoints but no isolated analytic intersection.
					for (const q of [r.p.a, r.p.b]) {
						if (dist(q, nearestPiece(p.p, q)) < 1e-7)
							hits.push(q);
					}
				}
				for (const hit of hits) {
					let t = crossingParameter(c, p, other, r, hit);
					if (t == null)
						continue;
					if (c.closed && t > 1 - tolerance)
						t = 0;
					out.push({ t, id: other.id });
				}
			}
		}
	}
	out.sort((a, b) => a.t - b.t);
	if (!bounds.length)
		c.stops = out;
	return out;
}
function complement(spans) {
	const out = [];
	let lo = 0;
	for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
		if (a - lo > tolerance)
			out.push([lo, a]);
		lo = Math.max(b, lo);
	}
	if (1 - lo > tolerance)
		out.push([lo, 1]);
	return out;
}
function chooseTrim(index, id, pos, mode = 'inside', bounds = []) {
	const c = index.targets.get(id);
	if (!c)
		throw new Error('请选择可编辑的草图曲线');
	if (index.protectConstruction && c.e.construction)
		throw new Error('构造线受保护，可在剪裁选项中取消勾选');
	if (index.d.patterns.some(k => k.kind === 'offset' && k.seeds.includes(id)))
		throw new Error('这条曲线驱动关联偏移，请先在属性栏删除该偏移，再剪裁原曲线');
	const { t } = closest(c, pos);
	const hits = stops(c, index, bounds);
	const ts = hits.map(h => h.t).filter((x, i, a) => !i || x - a[i - 1] > tolerance);
	const start = hits.filter(h => h.t <= tolerance);
	const end = hits.filter(h => h.t >= 1 - tolerance);
	const neighbors = side => new Set(side.map(h => h.id));
	// A chord is bounded even without an interior split. Keep an ordinary perimeter edge protected.
	const junction = (side, u) => neighbors(side).size > 1 || side.some((h) => {
		const boundary = index.curves.find(other => other.id === h.id);
		if (!boundary)
			return false;
		const t = closest(boundary, c.at(u)).t;
		return boundary.closed || (t > tolerance && t < 1 - tolerance);
	});
	const boundedAtBothEnds = start.length && end.length && (bounds.length === 2 || junction(start, 0)
		|| junction(end, 1) || start.some(a => end.some(b => a.id === b.id)));
	if (!ts.length || (!c.closed && !boundedAtBothEnds && !ts.some(x => x > tolerance && x < 1 - tolerance)))
		throw new Error('没有可分段的内部交点，已保留整条曲线');
	if (c.closed && ts.length < 2)
		throw new Error('闭合曲线需要两个不同交点');
	if (ts.some(x => Math.abs(x - t) < tolerance))
		throw new Error('光标位于交点，请移到要剪掉的一侧');
	let from = ts.filter(n => n < t).at(-1) ?? (c.closed ? ts.at(-1) - 1 : 0);
	let to = ts.find(n => n > t) ?? (c.closed ? ts[0] + 1 : 1);
	if (bounds.length === 2 && !c.closed) {
		const [first, last] = bounds.map(id => hits.filter(h => h.id === id));
		const spans = first.flatMap(a => last.map(b => [Math.min(a.t, b.t), Math.max(a.t, b.t)])).filter(([a, b]) => b - a > tolerance);
		if (!spans.length)
			throw new Error('待剪裁对象须与两条边界相交');
		const distance = ([a, b]) => Math.max(0, a - t, t - b);
		[from, to] = spans.sort((a, b) => distance(a) - distance(b) || (a[1] - a[0]) - (b[1] - b[0]))[0];
	}
	const span = from < 0 ? [[0, to], [from + 1, 1]] : to > 1 ? [[0, to - 1], [from, 1]] : [[from, to]];
	return mode === 'outside' ? complement(span) : span;
}
function previewTrim(c, ranges) {
	const out = [];
	for (const [a, b] of ranges) {
		for (const p of c.parts) {
			const lo = Math.max(a, p.a);
			const hi = Math.min(b, p.b);
			if (hi - lo <= tolerance)
				continue;
			const start = c.at(lo);
			const end = c.at(hi);
			if (p.p.k === 'L')
				out.push(L(start, end));
			else out.push(A(start, end, p.p.c, (p.p.sw ?? TAU) * (hi - lo) / (p.b - p.a)));
		}
	}
	return out;
}
function applyTrimRanges(d, index, marked, erase, keepAsConstruction = false) {
	const created = [];
	for (const [id, ranges] of marked) {
		const c = index.targets.get(id);
		const e = d.entities[id];
		if (!e)
			continue;
		const kept = complement(ranges);
		const interned = new Map();
		const key = p => `${Math.round(p.x * 1e8)},${Math.round(p.y * 1e8)}`;
		for (const pid of e.p) interned.set(key(d.points[pid]), pid);
		const node = (p) => {
			const k = key(p);
			if (!interned.has(k))
				interned.set(k, point(d, p));
			return interned.get(k);
		};
		const ids = [];
		let construction = e.construction;
		const append = (k, ps, extra = {}) => ids.push(entity(d, k, ps, { construction, layer: e.layer || 'board', ...extra }));
		if (['circle', 'ellipse'].includes(e.kind) && kept.length > 1 && kept[0][0] === 0 && kept.at(-1)[1] === 1) {
			const first = kept.shift();
			kept.at(-1)[1] = 1 + first[1];
		}
		const portions = kept.map(([a, b]) => ({ a, b, guide: e.construction }));
		if (keepAsConstruction && !e.construction)
			portions.push(...complement(complement(ranges)).map(([a, b]) => ({ a, b, guide: true })));
		for (const { a, b, guide } of portions) {
			construction = guide;
			if (e.kind === 'circle') {
				append('arc', [e.p[0], node(edgeAt(c.parts[0].p, a)), node(edgeAt(c.parts[0].p, b))], { cw: false });
			}
			else if (['ellipse', 'ellipseArc'].includes(e.kind)) {
				append('ellipseArc', e.p.slice(), { r: e.r, t0: (e.t0 ?? 0) + a * (e.span ?? TAU), span: (b - a) * (e.span ?? TAU) });
			}
			else if (e.kind === 'spline') {
				// Clip in homogeneous coordinates so rational weights and B-spline
				// knot spans match the same geometry used for preview/intersections.
				const segments = splineBezierSpans(index.d, c.e);
				const [start, end] = e.range ?? [0, 1];
				segments.forEach((ps, i) => {
					const lo = clamp((start + (end - start) * a) * segments.length - i, 0, 1);
					const hi = clamp((start + (end - start) * b) * segments.length - i, 0, 1);
					if (hi - lo <= tolerance)
						return;
					const kept = clipBezier(ps, lo, hi);
					const options = { style: 'control' };
					if (e.degree)
						options.degree = e.degree;
					if (e.weights)
						options.weights = kept.map(p => p.w);
					append('spline', kept.map(p => node(project(p))), options);
				});
			}
			else {
				for (const p of previewTrim(c, [[a, b]])) {
					if (p.k === 'L')
						append('line', [node(p.a), node(p.b)]);
					else append('arc', [node(p.c), node(p.a), node(p.b)], { cw: p.sw < 0 });
				}
			}
		}
		const axis = d.constraints.find(c => c.refs.length === 1 && c.refs[0] === id && ['horizontal', 'vertical'].includes(c.type));
		for (const pattern of d.patterns) {
			if (pattern.kind !== 'offset' && pattern.seeds.includes(id))
				pattern.seeds = pattern.seeds.flatMap(seed => seed === id ? ids : [seed]);
		}
		erase(d, [id]);
		if (axis) {
			for (const k of ids) {
				if (d.entities[k].kind === 'line')
					rule(d, axis.type, [k]);
			}
		}
		created.push(...ids);
	}
	return created;
}
function sweepTrim(index, from, to, marked) {
	if (dist(from, to) < 1e-8)
		return { count: 0 };
	const seg = L(from, to);
	const box = physicalBox(seg);
	const hits = [];
	for (const c of index.targets.values()) {
		for (const p of c.parts) {
			if ((!index.protectConstruction || !c.e.construction) && overlaps(box, p.box)) {
				for (const q of intersections(seg, p.p)) hits.push({ id: c.id, q });
			}
		}
	}
	hits.sort((a, b) => dist(from, a.q) - dist(from, b.q));
	let count = 0;
	let reason = '';
	for (const hit of hits) {
		try {
			const ranges = chooseTrim(index, hit.id, hit.q);
			const already = marked.get(hit.id) ?? [];
			if (ranges.some(([a, b]) => !already.some(([x, y]) => Math.abs(x - a) < tolerance && Math.abs(y - b) < tolerance))) {
				marked.set(hit.id, [...already, ...ranges]);
				count++;
			}
		}
		catch (e) { reason = e.message; }
	}
	return { count, reason };
}

export { applyTrimRanges, buildTrimIndex, chooseTrim, nearestTrimTarget, previewTrim, sweepTrim };
