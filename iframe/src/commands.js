import {
	add,
	circle3,
	clamp,
	copy,
	cross,
	curvatureFrame,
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
	intersections,
	L,
	lengthOf,
	mix,
	mul,
	nearestPiece,
	nearLine,
	norm,
	outputLayerKey,
	perp,
	point,
	polar,
	positive,
	replaceEdgeMembers,
	rule,
	sub,
	TAU,
	unit,
	xy,
} from './geometry.js';
import { createRelation, ends, measure, radians } from './solver.js';
import { clipBezier, homogeneous, project } from './spline.js';
import { mirrorTextPath, textFromFields } from './text-layout.js';

import { applyTrimRanges, buildTrimIndex, chooseTrim } from './trim.js';

export const variants = {
	line: ['端点线', '连续线', '中点线'],
	construction: ['端点构造线', '连续构造线', '中点构造线'],
	rect: ['角点', '中心', '三点角点', '三点中心', '平行四边形'],
	circle: ['圆心圆', '三点圆', '两点直径圆'],
	arc: ['圆心弧', '三点弧', '切线弧'],
	slot: ['直槽', '中心直槽', '三点圆弧槽', '中心圆弧槽'],
	polygon: ['内切', '外接'],
	ellipse: ['完整椭圆', '部分椭圆'],
	equation: ['显式 y=f(x)', '参数式 x(t), y(t)'],
	spline: ['通过点', '控制点'],
	trim: ['最近端', '强劲', '边角', '内部', '外部'],
	chamfer: ['等距', '双距', '距离与角度'],
};
export const drawingTools = [
	'line',
	'construction',
	'rect',
	'circle',
	'arc',
	'slot',
	'polygon',
	'ellipse',
	'parabola',
	'conic',
	'spline',
	'point',
	'text',
];
export function clicksRequired(tool, v) {
	if (tool === 'point' || tool === 'text')
		return 1;
	if (tool === 'spline')
		return Infinity;
	if (tool === 'slot')
		return v < 2 ? 3 : 4;
	if (tool === 'ellipse')
		return v === 1 ? 5 : 3;
	if (tool === 'parabola' || tool === 'conic')
		return tool === 'parabola' ? 4 : 3;
	if (tool === 'rect')
		return v >= 2 ? 3 : 2;
	if (tool === 'circle')
		return v === 1 ? 3 : 2;
	if (tool === 'arc')
		return v === 2 ? 2 : 3;
	return 2;
}
// 鼠标与参数输入均从选中端点向外延续；重叠端点优先取实际捕捉到的边。
export function tangentAtEndpoint(d, pos, source) {
	const edges = Object.values(d.entities).filter(e => (!source || e.id === source)
		&& ['line', 'arc'].includes(e.kind) && e.p.slice(-2).some(id => dist(d.points[id], pos) < 0.00003));
	const hit = edges.find(e => e.p.slice(-2).includes(pos.ref)) || edges[0];
	if (!hit)
		throw new Error('先拾取已有直线或圆弧的端点');
	const [a, b] = hit.p.slice(-2);
	const end = dist(pos, d.points[b]) < dist(pos, d.points[a]);
	const ref = end ? b : a;
	const vector = hit.kind === 'line'
		? unit(sub(d.points[ref], d.points[end ? a : b]))
		: mul(unit(perp(sub(d.points[ref], d.points[hit.p[0]]))), (hit.cw ? -1 : 1) * (end ? 1 : -1));
	return { entity: hit.id, vector, ref };
}
export function drawEntity(d, k, v, picks, opts = {}) {
	const [a, b, c, t, z] = picks;
	const ids = [];
	const build = (type, ps, extra = {}) => {
		const id = entity(d, type, ps, { construction: k === 'construction' || !!opts.construction, ...extra });
		ids.push(id);
		return id;
	};
	const P = (p, skipAxis) => {
		const id = point(d, p);
		if (opts.infer === false)
			return id;
		// 连续线的起点可能带有上一段终点的捕捉信息，重合已经包含这些限制。
		if (p.ref && d.points[p.ref]) {
			rule(d, 'coincident', [id, p.ref], { inferred: true });
			return id;
		}
		if (p.mid && d.entities[p.mid]?.kind === 'line')
			rule(d, 'midpoint', [id, p.mid], { inferred: true });
		else if (p.intersection?.every(key => d.entities[key]))
			rule(d, 'intersection', [id, ...p.intersection], { inferred: true });
		else if (p.on && d.entities[p.on])
			rule(d, 'coincident', [id, p.on], { inferred: true });
		if (p.quadrant && p.quadrant !== skipAxis && d.entities[p.on])
			rule(d, p.quadrant, [id, d.entities[p.on].p[0]], { inferred: true });
		for (const { axis, anchor } of p.guides ?? []) {
			if (axis === skipAxis)
				continue;
			if (anchor.ref && d.points[anchor.ref])
				rule(d, axis, [id, anchor.ref], { inferred: true });
			else if (anchor.mid && d.entities[anchor.mid]?.kind === 'line')
				rule(d, axis, [id, anchor.mid], { inferred: true, alignMidpoint: true });
		}
		return id;
	};
	// 圆心捕捉只建立一条同心关系，与圆心点重合等效，不能同时添加。
	// 三点圆、直径圆的计算圆心没有捕捉引用，坐标相同也不自动关联。
	const round = (type, center, ends, extra) => {
		const target = opts.infer !== false && center.ref && (!center.snapType || center.snapType === 'center')
			&& Object.values(d.entities).find(e => (e.kind === 'circle' || e.kind === 'arc') && e.p[0] === center.ref);
		const id = build(type, [target ? point(d, center) : P(center), ...ends.map(p => P(p))], extra);
		if (target)
			rule(d, 'concentric', [target.id, id], { inferred: true });
		return id;
	};
	const line = (a, b) => build('line', [a, b]);
	if (k === 'text') {
		const data = textFromFields(opts);
		if (opts.textProperties !== undefined)
			d.textProperties = opts.textProperties;
		build('text', [P(a)], data);
		return ids;
	}
	if (k === 'point') {
		build('point', [P(a)], { construction: true });
		return ids;
	}
	if (k === 'line' || k === 'construction') {
		const middle = v === 2;
		const start = middle ? sub(mul(a, 2), b) : a;
		const axis = Math.abs(b.y - start.y) < EPS ? 'horizontal' : Math.abs(b.x - start.x) < EPS ? 'vertical' : null;
		// 端点或中点已对齐同一基准时，保留整条线的水平/竖直关系，
		// 避免再给另一个点重复添加同方向的延长线或象限对齐。
		const anchor = (p) => {
			const guide = p.guides?.find(g => g.axis === axis)?.anchor;
			return p.ref || p.mid || guide?.ref || guide?.mid || (p.quadrant === axis && d.entities[p.on]?.p[0]);
		};
		const firstAnchor = opts.infer && axis && anchor(a);
		const skip = firstAnchor && firstAnchor === anchor(b) && (b.ref || b.mid ? a : b);
		const pa = P(start, skip === start ? axis : undefined);
		const pb = P(b, skip === b ? axis : undefined);
		const id = line(pa, pb);
		if (middle) {
			const center = P(a, skip === a ? axis : undefined);
			rule(d, 'midpoint', [center, id], { inferred: true });
			build('point', [center], { construction: true });
		}
		if (opts.infer && axis)
			rule(d, axis, [id], { inferred: true });
		if (opts.infer && d.entities[b.tangent])
			createRelation(d, 'tangent', [id, b.tangent]);
		return ids;
	}
	if (k === 'rect') {
		let corners;
		if (v < 2) {
			const s = v === 1 ? sub(mul(a, 2), b) : a;
			corners = [s, xy(b.x, s.y), b, xy(s.x, b.y)];
		}
		else if (v === 4) {
			corners = [a, b, c, add(a, sub(c, b))];
		}
		else if (v === 2) {
			const n = perp(unit(sub(b, a)));
			const off = mul(n, dot(sub(c, b), n));
			corners = [a, b, add(b, off), add(a, off)];
		}
		else {
			const axis = sub(b, a);
			const normal = perp(unit(axis));
			const height = mul(normal, dot(sub(c, a), normal));
			corners = [
				sub(sub(a, axis), height),
				sub(add(a, axis), height),
				add(add(a, axis), height),
				add(sub(a, axis), height),
			];
		}
		const pts = corners.map(p => P(p));
		const edges = pts.map((p, i) => line(p, pts[(i + 1) % 4]));
		if (v < 2) {
			edges.forEach((id, i) => rule(d, i % 2 ? 'vertical' : 'horizontal', [id], { inferred: true }));
		}
		else {
			rule(d, 'parallel', [edges[0], edges[2]], { inferred: true });
			rule(d, 'parallel', [edges[1], edges[3]], { inferred: true });
			if (v !== 4)
				rule(d, 'perpendicular', [edges[0], edges[1]], { inferred: true });
		}
		if (v === 1 || v === 3) {
			const mid = P(a);
			build('point', [mid], { construction: true });
			rule(d, 'centerPair', [mid, pts[0], pts[2]], { inferred: true });
		}
		if (opts.rectGuides === 'corners' || opts.rectGuides === 'midpoints') {
			const anchors = opts.rectGuides === 'corners'
				? pts
				: corners.map((p, i) => {
						const mid = point(d, mix(p, corners[(i + 1) % 4], 0.5));
						rule(d, 'midpoint', [mid, edges[i]], { inferred: true });
						return mid;
					});
			for (let i = 0; i < 2; i++)
				build('line', [anchors[i], anchors[i + 2]], { construction: true, rectangleGuide: true });
		}
		return ids;
	}
	if (k === 'circle') {
		const center = !v ? a : v === 1 ? circle3(a, b, c) : mul(add(a, b), 0.5);
		round('circle', center, [], { r: dist(center, v ? a : b) });
		return ids;
	}
	if (k === 'arc') {
		let center;
		let start;
		let end;
		let cw = !!opts.clockwise;
		let source;
		if (v === 0) {
			center = a;
			start = b;
			end = add(a, mul(unit(sub(c, a)), dist(a, b)));
			if (dist(c, end) < EPS)
				end = c;
		}
		else if (v === 1) {
			center = circle3(a, b, c);
			start = a;
			end = c;
			cw = cross(sub(b, a), sub(c, b)) < 0;
		}
		else {
			const tied = tangentAtEndpoint(d, a, opts.tangentTo);
			source = tied.entity;
			start = { ...d.points[tied.ref], ref: tied.ref };
			const n = perp(tied.vector);
			const ab = sub(b, start);
			const den = 2 * dot(ab, n);
			if (Math.abs(den) < EPS)
				throw new Error('终点位于切线上，无法定义圆弧');
			center = add(start, mul(n, dot(ab, ab) / den));
			end = b;
			// 终点在起始切线后方时须取优弧，取短弧会使接头反向折返。
			cw = den < 0;
		}
		const id = round('arc', center, [start, end], { cw });
		if (source)
			createRelation(d, 'tangent', [source, id]);
		return ids;
	}
	if (k === 'slot') {
		if (v < 2) {
			const left = v ? sub(mul(a, 2), b) : a;
			const r = Math.abs(cross(unit(sub(b, left)), sub(c, b)));
			const pair = [P(left), P(b)];
			build('slot', pair, { r });
			if (v === 1 && opts.infer !== false && d.points[a.ref])
				rule(d, 'centerPair', [a.ref, ...pair], { inferred: true });
		}
		else {
			const center = v === 2 ? circle3(a, b, c) : a;
			const start = v === 2 ? a : b;
			const rad = dist(center, start);
			const end = add(center, mul(unit(sub(c, center)), rad));
			const cw = v === 2 ? cross(sub(b, a), sub(c, b)) < 0 : !!opts.clockwise;
			build('arcslot', [P(center), P(start), P(end)], { r: Math.abs(dist(center, t) - rad), cw });
		}
		return ids;
	}
	if (k === 'polygon') {
		const n = Number(opts.sides ?? 6);
		if (!Number.isInteger(n) || n < 3 || n > 40)
			throw new Error('多边形边数为 3 至 40');
		const vertex
			= v === 1 ? add(a, polar(dir(sub(b, a)) + Math.PI / n, dist(a, b) / Math.cos(Math.PI / n))) : b;
		build('polygon', [P(a), P(vertex)], { n });
		return ids;
	}
	if (k === 'ellipse') {
		const u = sub(b, a);
		const n = perp(unit(u));
		const r = Math.abs(dot(sub(c, a), n));
		const param = (p) => {
			const delta = sub(p, a);
			return Math.atan2(dot(delta, n) / r, dot(delta, unit(u)) / norm(u));
		};
		const start = v ? param(t) : 0;
		const span = v ? (opts.clockwise ? -positive(start - param(z)) : positive(param(z) - start)) : TAU;
		build(v ? 'ellipseArc' : 'ellipse', [P(a), P(b)], { r, t0: start, span });
		return ids;
	}
	if (k === 'parabola') {
		const focal = sub(a, b);
		const square = dot(focal, focal);
		if (square <= EPS * EPS)
			throw new Error('抛物线焦点与顶点须不同');
		const parameter = p => dot(sub(p, b), perp(focal)) / (2 * square);
		const domain = [parameter(c), parameter(t)].sort((x, y) => x - y);
		if (domain[1] - domain[0] < EPS)
			throw new Error('抛物线起点和终点须投影到不同位置');
		build('parabola', [P(b), P(a)], { domainStart: domain[0], domainEnd: domain[1] });
		return ids;
	}
	if (k === 'conic') {
		const rho = Number(opts.rho ?? 0.5);
		if (!(rho > 0 && rho < 1) || dist(a, b) < EPS || dist(b, c) < EPS || dist(a, c) < EPS)
			throw new Error('圆锥曲线须有两个不同端点及切线交点，且 0 < ρ < 1');
		build('conic', [P(a), P(c), P(b)], { rho });
		return ids;
	}
	if (k === 'spline') {
		if (picks.length < 2)
			throw new Error('样条至少需要两个点');
		const data = { style: v ? 'control' : 'through' };
		if (v) {
			data.degree = Number(opts.splineDegree || 0);
			if (data.degree && picks.length <= data.degree)
				throw new Error(`${data.degree} 阶 B 样条至少需要 ${data.degree + 1} 个控制点`);
			if (opts.splineRational)
				data.weights = picks.map((_, i) => splineWeight(opts[`splineWeight-${i}`] ?? 1));
		}
		build('spline', picks.map(p => P(p)), data);
		return ids;
	}
	throw new Error('未知绘图命令');
}
export function splineWeight(input) {
	const weight = Number(input);
	if (!Number.isFinite(weight) || weight < 0.001 || weight > 1000)
		throw new Error('控制点权重须在 0.001 至 1000 之间');
	return weight;
}
export function wrapTextRotation(radians) {
	if (!Number.isFinite(radians))
		throw new Error('文字旋转角超出范围');
	return Math.atan2(Math.sin(radians), Math.cos(radians)) * 180 / Math.PI;
}
export function prune(d) {
	const used = new Set([
		'O',
		...Object.values(d.entities).flatMap(entityPoints),
		...d.constraints.flatMap(c => c.pasteOrigin ? [] : c.refs.filter(r => d.points[r])),
		...d.patterns.map(k => k.centerRef).filter(Boolean),
	]);
	d.constraints = d.constraints.filter(c => !c.pasteOrigin || used.has(c.refs[0]));
	for (const id of Object.keys(d.points)) {
		if (!used.has(id))
			delete d.points[id];
	}
}
export function erase(d, ids, { keepMissingReferences = true, queueAutomatic = true } = {}) {
	const selected = new Set(ids);
	const removedPoints = new Set();
	const referenceHints = new Map([
		...Object.entries(d.points).map(([id, p]) => [id, { kind: 'pointRef', p }]),
		...Object.values(d.entities).map(e => [e.id, { kind: e.kind, p: d.points[e.p[0]] }]),
	]);
	const lastValues = new Map(
		d.constraints
			.filter(c => c.dimension && !c.internal && !c.dangling)
			.map(c => [c.id, measure(d, c)]),
	);
	const directions = new Map();
	for (const k of d.patterns) {
		for (const key of ['axisRef', 'axisRef2']) {
			const e = d.entities[k[key]];
			if (e)
				directions.set(e.id, dir(sub(d.points[e.p[1]], d.points[e.p[0]])));
		}
	}
	const centers = new Map(
		d.patterns
			.filter(k => k.centerRef && d.points[k.centerRef])
			.map(k => [k.centerRef, { ...d.points[k.centerRef] }]),
	);
	for (const e of Object.values(d.entities)) {
		if (selected.has(e.id) || entityPoints(e).some(id => selected.has(id))) {
			selected.add(e.id);
			entityPoints(e).forEach(p => removedPoints.add(p));
			delete d.entities[e.id];
		}
	}
	const live = new Set(Object.values(d.entities).flatMap(entityPoints));
	for (const p of removedPoints) {
		if (!live.has(p) && p !== 'O') {
			delete d.points[p];
			selected.add(p);
		}
	}
	d.constraints = d.constraints.filter((c) => {
		if (selected.has(c.id))
			return false;
		if (!c.refs.some(id => selected.has(id)))
			return true;
		if (!keepMissingReferences)
			return false;
		if (!c.dimension || c.internal) {
			if (!c.internal && !c.inferred && c.type !== 'fix' && !c.sketchReference && (queueAutomatic || !c.autoDefined)) {
				const snap = c.refs.map(ref => referenceHints.get(ref));
				d.repairQueue = [...(d.repairQueue || []).slice(-127), { ...copy(c), snap }];
			}
			return false;
		}
		c.dangling = true;
		c.lastValue = lastValues.get(c.id) ?? c.lastValue ?? c.value;
		c.snap = c.refs.map(ref => referenceHints.get(ref));
		return true;
	});
	d.patterns = d.patterns
		.filter(k => !selected.has(k.id))
		.map((k) => {
			for (const [key, angleKey] of [
				['axisRef', 'angle'],
				['axisRef2', 'angle2'],
			]) {
				if (selected.has(k[key])) {
					k[angleKey] = directions.get(k[key]);
					delete k[key];
				}
			}
			if (selected.has(k.centerRef)) {
				k.center = centers.get(k.centerRef);
				delete k.centerRef;
			}
			return { ...k, seeds: k.seeds.filter(id => !selected.has(id)) };
		})
		.filter(k => k.seeds.length);
	if (d.groups) {
		d.groups = d.groups.map(g => ({ ...g, seeds: g.seeds.filter(id => !selected.has(id)) })).filter(g => g.seeds.length);
	}
	prune(d);
}
export function transform(
	d,
	ids,
	fn,
	{ duplicate = false, scale = 1, reflect = false, preserve = true } = {},
) {
	const es = ids.map(id => d.entities[id]).filter(Boolean);
	const points = [...new Set([...es.flatMap(entityPoints), ...ids.filter(id => d.points[id] && id !== 'O')])];
	if (!points.length)
		throw new Error('请先选择草图实体');
	const map = new Map();
	const emap = new Map();
	for (const p of points) {
		// 原点本身不可移动，它关于偏置镜像轴的像却是独立的草图点。
		if (p === 'O' && !(duplicate && reflect))
			continue;
		const loc = fn(d.points[p]);
		if (duplicate)
			map.set(p, point(d, loc));
		else d.points[p] = loc;
	}
	for (const e of es) {
		const extra = { ...copy(e) };
		delete extra.id;
		delete extra.p;
		delete extra.kind;
		if (duplicate)
			delete extra.mirrorPeer;
		extra.layer = e.layer || 'board';
		if (e.kind === 'text') {
			const direction = angle => sub(fn(polar(angle, 1)), fn(xy(0, 0)));
			const baseline = direction((e.rotation || 0) * Math.PI / 180);
			// 字形的局部 X 已由 flipped 翻转，还原基线方向后再计算旋转角。
			extra.rotation = dir(reflect ? mul(baseline, -1) : baseline) * 180 / Math.PI;
			extra.height *= Math.abs(scale);
			if (reflect) {
				extra.flipped = !extra.flipped;
				if (e.textStyle?.path?.length) {
					extra.rotation = -(e.rotation || 0);
					mirrorTextPath(d, extra.textStyle, direction);
				}
			}
		}
		if (extra.r !== undefined)
			extra.r *= Math.abs(scale);
		if (extra.curvatures && (scale !== 1 || reflect)) {
			extra.curvatures = Object.fromEntries(Object.entries(extra.curvatures)
				.map(([i, k]) => [i, k * (reflect ? -1 : 1) / Math.abs(scale)]));
		}
		if (reflect) {
			if (e.kind === 'arc' || e.kind === 'arcslot')
				extra.cw = !extra.cw;
			if (e.kind === 'parabola')
				[extra.domainStart, extra.domainEnd] = [-extra.domainEnd, -extra.domainStart];
			if (e.kind === 'equation')
				extra.reversed = !extra.reversed;
			if (e.kind === 'ellipseArc') {
				extra.t0 = -extra.t0;
				extra.span = -extra.span;
			}
		}
		if (duplicate && extra.handles)
			extra.handles = Object.fromEntries(Object.entries(extra.handles).map(([k, p]) => [k, map.get(p)]));
		if (duplicate) {
			emap.set(
				e.id,
				entity(
					d,
					e.kind,
					e.p.map(id => map.get(id) ?? id),
					extra,
				),
			);
		}
		else {
			Object.assign(e, extra);
		}
	}
	// 全部副本建立后再重连路径，文字可先于路径被选中。
	for (const id of emap.values()) {
		const style = d.entities[id].textStyle;
		if (style?.path?.length)
			style.path = style.path.map(key => emap.get(key) ?? key);
	}
	const all = new Set([...ids, ...points]);
	if (!duplicate && preserve) {
		for (const c of d.constraints) {
			if (c.dangling || !c.refs.every(r => all.has(r)))
				continue;
			if (c.dimension) {
				if (c.anchor)
					c.anchor = fn(c.anchor);
				if (!c.reference && ((scale !== 1 && !radians(c.type)) || c.type === 'orientation'))
					c.value = measure(d, c);
				continue;
			}
			if (c.inferred && ['horizontal', 'vertical'].includes(c.type) && c.refs.length === 1) {
				const [a, b] = ends(d, c.refs[0]);
				const delta = sub(b, a);
				if (Math.abs(delta.x) < EPS) {
					c.type = 'vertical';
				}
				else if (Math.abs(delta.y) < EPS) {
					c.type = 'horizontal';
				}
				else {
					Object.assign(c, {
						type: 'orientation',
						dimension: true,
						internal: true,
						sign: 1,
						value: dir(delta),
					});
				}
			}
		}
	}
	if (duplicate && preserve) {
		for (const c of d.constraints.slice()) {
			if (!c.dimension && c.type !== 'fix' && c.refs.every(id => emap.has(id) || map.has(id))) {
				const rel = copy(c);
				rel.id = `c${++d.seq}`;
				rel.refs = c.refs.map(id => emap.get(id) ?? map.get(id));
				if (reflect && rel.type === 'tangent' && rel.sign)
					rel.sign *= -1;
				if (rel.type === 'horizontal' || rel.type === 'vertical') {
					const p = ends(d, rel.refs[0]);
					const q = rel.refs[1] ? ends(d, rel.refs[1])[0] : p[1];
					if (Math.abs(p[0].x - q.x) > EPS && Math.abs(p[0].y - q.y) > EPS)
						continue;
					rel.type = Math.abs(p[0].x - q.x) < EPS ? 'vertical' : 'horizontal';
				}
				d.constraints.push(rel);
			}
		}
	}
	return { points: map, entities: emap };
}
export function mirror(d, ids, axis, dynamic = false) {
	const e = d.entities[axis];
	if (e?.kind !== 'line')
		throw new Error('镜像轴须为直线或中心线');
	const [a, b] = ends(d, axis);
	const fn = p => sub(mul(nearLine(p, a, b, false), 2), p);
	const seeds = ids.filter((id) => {
		if (id === axis)
			return false;
		const e = d.entities[id];
		if (!dynamic || !e)
			return true;
		return e.kind === 'text' || e.r !== undefined || entityPoints(e).some(id => dist(d.points[id], fn(d.points[id])) > EPS);
	});
	if (!seeds.length && dynamic)
		return [];
	for (const id of seeds) {
		if (d.entities[id]?.textStyle?.path?.some(key => key !== axis && !seeds.includes(key)))
			throw new Error('请同时选择文字和它的路径');
	}
	const result = transform(
		d,
		seeds,
		fn,
		{ duplicate: true, reflect: true, preserve: false },
	);
	for (const [p, q] of result.points) rule(d, 'symmetric', [p, q, axis], { inferred: true });
	for (const [i, j] of result.entities) {
		if (d.entities[i].r !== undefined)
			rule(d, 'equalRadius', [i, j], { inferred: true });
		if (dynamic && d.entities[i].kind === 'spline') {
			d.entities[i].mirrorPeer = j;
			d.entities[j].mirrorPeer = i;
		}
	}
	return [...result.entities.values()];
}
function sliceEntity(d, id, from, to) {
	const e = d.entities[id];
	const edge = curvePieces(d, e)[0];
	const a = edgeAt(edge, from);
	const b = edgeAt(edge, to);
	const endpoint = (p, t) => {
		if (e.kind !== 'circle') {
			const start = e.kind === 'line' ? 0 : 1;
			if (Math.abs(t) < EPS)
				return e.p[start];
			if (Math.abs(t - 1) < EPS)
				return e.p[start + 1];
		}
		return point(d, p);
	};
	const pa = endpoint(a, from);
	const pb = endpoint(b, to);
	if (edge.k === 'L')
		return entity(d, 'line', [pa, pb], edgeStyle(e));
	return entity(d, 'arc', [e.p[0], pa, pb], { ...edgeStyle(e), cw: edge.sw < 0 });
}
const splittableCurves = ['spline', 'conic', 'ellipse', 'ellipseArc', 'parabola', 'equation'];
function sliceCurve(d, e, start, end) {
	const { id, p, kind, mirrorPeer, ...data } = copy(e);
	if (kind === 'spline') {
		const [a, b] = e.range ?? [0, 1];
		data.range = [a + (b - a) * start, a + (b - a) * end];
		return entity(d, kind, p, data);
	}
	if (kind === 'ellipse' || kind === 'ellipseArc') {
		data.t0 = (data.t0 ?? 0) + (data.span ?? TAU) * start;
		data.span = (data.span ?? TAU) * (end - start);
		return entity(d, 'ellipseArc', p, data);
	}
	if (kind === 'conic') {
		const [a, b, c] = p.map(id => d.points[id]);
		const span = clipBezier([homogeneous(a), homogeneous(b, e.rho / (1 - e.rho)), homogeneous(c)], start, end);
		const weight = span[1].w / Math.sqrt(span[0].w * span[2].w);
		data.rho = weight / (1 + weight);
		return entity(d, kind, span.map(q => point(d, project(q))), data);
	}
	const extent = e.domainEnd - e.domainStart;
	data.domainStart = e.domainStart + extent * start;
	data.domainEnd = e.domainStart + extent * end;
	if (e.domainFormulaStart !== undefined) {
		const expression = t => `(${e.domainFormulaStart})+((${e.domainFormulaEnd})-(${e.domainFormulaStart}))*${t}`;
		data.domainFormulaStart = expression(start);
		data.domainFormulaEnd = expression(end);
	}
	return entity(d, kind, p, data);
}
function sampleParameter(piece, point, index, count) {
	const local = clamp(edgeParams(piece, point), 0, 1);
	const start = piece.u0 ?? index / count;
	const end = piece.u1 ?? (index + 1) / count;
	return start + (end - start) * local;
}
// 仅传递已有的方向关系，未约束的水平线不应在等分后被自动锁定。
function transferAxis(d, sources, ids) {
	const axes = d.constraints.filter(c => !c.reference && !c.dangling && c.refs.length === 1
		&& sources.includes(c.refs[0]) && ['horizontal', 'vertical'].includes(c.type));
	if (!axes.length)
		return;
	const [first, ...rest] = axes;
	first.refs = [ids[0]];
	if (rest.length)
		d.constraints = d.constraints.filter(c => !rest.includes(c));
	for (const id of ids.slice(1))
		d.constraints.push({ ...first, id: `c${++d.seq}`, refs: [id] });
}
export function cut(d, id, pos, mode, bounds = [], firstPick = null, options = {}) {
	if (mode !== 'split') {
		const index = buildTrimIndex(d, options.protectConstruction ?? true);
		const ranges = chooseTrim(index, id, pos, mode, bounds);
		return applyTrimRanges(d, index, new Map([[id, ranges]]), erase, options.keepAsConstruction);
	}
	const e = d.entities[id];
	if (e && splittableCurves.includes(e.kind)) {
		const pieces = curvePieces(d, e, 0.002);
		const near = pieces.map((p, i) => ({ p, i, point: nearestPiece(p, pos) }))
			.sort((a, b) => dist(a.point, pos) - dist(b.point, pos))[0];
		const t = sampleParameter(near.p, near.point, near.i, pieces.length);
		if (t < EPS || t > 1 - EPS)
			throw new Error('请选择曲线内部的分割点');
		const parts = [sliceCurve(d, e, 0, t), sliceCurve(d, e, t, 1)];
		replaceEdgeMembers(d, [id], parts);
		erase(d, [id]);
		return parts;
	}
	if (!e || !['line', 'arc', 'circle'].includes(e.kind))
		throw new Error('请选择直线、圆弧或圆');
	const edge = curvePieces(d, e)[0];
	const t = edgeParams(edge, nearestPiece(edge, pos));
	const circle = e.kind === 'circle';
	let low = 0;
	let high = 1;
	let mid = t;
	if (circle) {
		if (!firstPick)
			throw new Error('请在整圆上指定两个分割点');
		low = edgeParams(edge, firstPick);
		high = low + 1;
		if (mid < low)
			mid += 1;
	}
	if (mid - low < EPS || high - mid < EPS)
		throw new Error('请选择两个不同的端点');
	const out = [sliceEntity(d, id, low, mid), sliceEntity(d, id, mid, high)];
	const idx = e.kind === 'line' ? 0 : 1;
	const a = d.entities[out[0]];
	const b = d.entities[out[1]];
	b.p[idx] = a.p[idx + 1];
	if (circle)
		b.p[idx + 1] = a.p[idx];
	replaceEdgeMembers(d, [id], out);
	if (e.kind === 'line')
		transferAxis(d, [id], out);
	erase(d, [id]);
	prune(d);
	return out;
}
export function merge(d, ids) {
	if (ids.length !== 2)
		throw new Error('请选择两段相连的直线或同圆弧');
	const [a, b] = ids.map(id => d.entities[id]);
	if (!a || !b || a.kind !== b.kind || !['line', 'arc'].includes(a.kind) || a.construction !== b.construction || outputLayerKey(a) !== outputLayerKey(b))
		throw new Error('所选实体无法合并');
	if (d.pcbEdits?.some(edit => edit.members.includes(a.id) !== edit.members.includes(b.id)))
		throw new Error('不能合并不同原位图元的边');
	if (d.patterns.some(k => k.seeds.includes(a.id) !== k.seeds.includes(b.id)))
		throw new Error('不能合并属于不同阵列或偏移的边');
	const arc = a.kind === 'arc';
	const start = arc ? 1 : 0;
	const px = a.p.slice(start);
	const py = b.p.slice(start);
	const close = (p, q) => dist(d.points[p], d.points[q]) < 0.00003;
	const i = px.findIndex(p => py.some(q => close(p, q)));
	if (i < 0)
		throw new Error('两条边缺少公共端点');
	const j = py.findIndex(q => close(px[i], q));
	const first = px[1 - i];
	const last = py[1 - j];
	let newId;
	if (!arc) {
		const u = unit(sub(d.points[first], d.points[px[i]]));
		const v = unit(sub(d.points[last], d.points[px[i]]));
		if (dot(u, v) > -1 + 1e-8)
			throw new Error('两段直线需要共线并首尾相接');
		newId = entity(d, 'line', [first, last], edgeStyle(a));
	}
	else {
		if (!close(a.p[0], b.p[0]) || (i === 1 ? a.cw : !a.cw) !== (j === 0 ? b.cw : !b.cw))
			throw new Error('两段圆弧须同圆且方向连续');
		newId = close(first, last)
			? entity(d, 'circle', [a.p[0]], {
					r: dist(d.points[first], d.points[a.p[0]]),
					...edgeStyle(a),
				})
			: entity(d, 'arc', [a.p[0], first, last], { cw: i === 1 ? a.cw : !a.cw, ...edgeStyle(a) });
	}
	replaceEdgeMembers(d, ids, [newId]);
	if (!arc)
		transferAxis(d, ids, [newId]);
	erase(d, ids);
	return newId;
}
function updateEnd(d, e, i, p) {
	const idx = e.kind === 'arc' ? 1 + i : i;
	const old = e.p[idx];
	if (old === 'O' || Object.values(d.entities).some(q => q.id !== e.id && q.p.includes(old)))
		e.p[idx] = point(d, p);
	else d.points[old] = p;
}
export function extend(d, id, pos) {
	const e = d.entities[id];
	if (!e || !['line', 'arc'].includes(e.kind))
		throw new Error('请选择待延伸的直线或圆弧');
	const edge = curvePieces(d, e)[0];
	const i = dist(pos, edge.a) < dist(pos, edge.b) ? 0 : 1;
	const hits = Object.values(d.entities)
		.filter(q => q.id !== id)
		.flatMap(q =>
			curvePieces(d, q).flatMap(p =>
				intersections(edge, p, false).filter(x => dist(x, nearestPiece(p, x)) < 1e-5),
			),
		);
	const cand = hits
		.map(p => ({ p, t: edgeParams(edge, p) }))
		.map(o => (e.kind === 'arc' && i === 0 && o.t > 1 ? { p: o.p, t: o.t - TAU / Math.abs(edge.sw) } : o))
		.filter(o => (i ? o.t > 1 + EPS : o.t < -EPS))
		.sort((a, b) => Math.abs(a.t - i) - Math.abs(b.t - i));
	if (!cand.length)
		throw new Error('所选方向没有下一处交点');
	updateEnd(d, e, i, cand[0].p);
}
export function segmentGeometry(d, ids, count, pointsOnly) {
	if (!Number.isInteger(count) || count < 2 || count > 200)
		throw new Error('等分数须为 2 至 200 的整数');
	if (!ids.length)
		throw new Error('请先选择待等分的实体');
	const created = [];
	for (const id of ids) {
		const e = d.entities[id];
		const curves = curvePieces(d, e, 0.002);
		if (!curves.length)
			throw new Error('请选择有长度的草图曲线');
		const pieces = curves.map(p => ({ p, length: lengthOf(p) }));
		const total = pieces.reduce((s, p) => s + p.length, 0);
		const at = (i) => {
			let distance = total * i / count;
			for (const [index, { p, length }] of pieces.entries()) {
				if (distance <= length + EPS)
					return { p: edgeAt(p, Math.min(1, distance / length)), index };
				distance -= length;
			}
			return { p: edgeAt(curves.at(-1), 1), index: curves.length - 1 };
		};
		const props = edgeStyle(e);
		if (pointsOnly) {
			const closed = dist(at(0).p, at(count).p) < EPS;
			for (let i = closed ? 0 : 1; i < count; i++)
				created.push(entity(d, 'point', [point(d, at(i).p)], { ...props, construction: true }));
			continue;
		}
		if (splittableCurves.includes(e.kind)) {
			const knots = [0];
			for (let i = 1; i < count; i++) {
				const { p, index } = at(i);
				knots.push(sampleParameter(curves[index], p, index, curves.length));
			}
			knots.push(1);
			for (let i = 0; i < count; i++)
				created.push(sliceCurve(d, e, knots[i], knots[i + 1]));
			replaceEdgeMembers(d, [id], created.slice(-count));
			continue;
		}
		if (!['line', 'arc', 'circle'].includes(e.kind))
			throw new Error('等长分段适用于直线、圆弧和圆，其他曲线可生成等距点');
		const closed = e.kind === 'circle';
		const nodes = Array.from({ length: closed ? count : count + 1 }, (_, i) => {
			if (!closed && (i === 0 || i === count))
				return i === 0 ? e.p[Number(e.kind === 'arc')] : e.p.at(-1);
			return point(d, at(i).p);
		});
		const segments = [];
		for (let i = 0; i < count; i++) {
			const ends = [nodes[i], nodes[(i + 1) % nodes.length]];
			segments.push(e.kind === 'line'
				? entity(d, 'line', ends, props)
				: entity(d, 'arc', [e.p[0], ...ends], { ...props, cw: !!e.cw }));
		}
		for (const id of segments.slice(1))
			rule(d, e.kind === 'line' ? 'equal' : 'equalArcLength', [segments[0], id]);
		replaceEdgeMembers(d, [id], segments);
		if (e.kind === 'line')
			transferAxis(d, [id], segments);
		created.push(...segments);
	}
	if (!pointsOnly)
		erase(d, ids);
	return created;
}
function curvedFillet(d, entities, radius) {
	if (!(radius > EPS) || !entities.every(e => ['line', 'arc', 'spline'].includes(e.kind)))
		throw new Error('请选择首尾相接的直线、圆弧或样条，并输入正半径');
	const frames = entities.map((e) => {
		if (e.kind !== 'line')
			return curvatureFrame(d, e);
		const [a, b] = ends(d, e.id);
		return t => ({ p: mix(a, b, t), v: unit(sub(b, a)) });
	});
	const choices = [0, 1].flatMap(a => [0, 1].map(b => ({ ends: [a, b], dist: dist(frames[0](a).p, frames[1](b).p) })));
	const corner = choices.sort((a, b) => a.dist - b.dist)[0];
	if (corner.dist > 0.00005)
		throw new Error('曲线圆角须选择有共同端点的两条边');
	const fromCorner = frames.map((f, i) => (t) => {
		const flip = corner.ends[i];
		const q = f(flip ? 1 - t : t);
		return { p: q.p, v: flip ? mul(q.v, -1) : q.v };
	});
	const orientation = Math.sign(cross(fromCorner[0](0).v, fromCorner[1](0).v));
	if (!orientation)
		throw new Error('两个端点的切线共线，无法定义曲线圆角');
	const offsets = fromCorner.map((f, i) => (t) => {
		const { p, v } = f(t);
		return add(p, mul(perp(v), radius * orientation * (i ? -1 : 1)));
	});
	const count = 96;
	const sampled = offsets.map(f => Array.from({ length: count + 1 }, (_, i) => f(i / count)));
	const hits = [];
	for (let i = 0; i < count; i++) {
		const a = L(sampled[0][i], sampled[0][i + 1]);
		for (let j = 0; j < count; j++) {
			const b = L(sampled[1][j], sampled[1][j + 1]);
			const p = intersections(a, b)[0];
			if (p)
				hits.push([(i + edgeParams(a, p)) / count, (j + edgeParams(b, p)) / count]);
		}
	}
	const roots = hits.sort((a, b) => a[0] + a[1] - b[0] - b[1])[0];
	if (!roots)
		throw new Error('该半径无法在两边上建立圆角');
	const slope = (f, t) => {
		const lo = Math.max(0, t - 0.00001);
		const hi = Math.min(1, t + 0.00001);
		return mul(sub(f(hi), f(lo)), 1 / (hi - lo));
	};
	for (let step = 0; step < 10; step++) {
		const [t, u] = roots;
		const gap = sub(offsets[0](t), offsets[1](u));
		if (norm(gap) < 1e-8)
			break;
		const a = slope(offsets[0], t);
		const b = slope(offsets[1], u);
		const den = cross(a, b);
		if (Math.abs(den) < 1e-9)
			break;
		roots[0] = clamp(t - cross(gap, b) / den, 0, 1);
		roots[1] = clamp(u + cross(a, gap) / den, 0, 1);
	}
	const c = offsets[0](roots[0]);
	if (roots.some(t => t <= EPS || t >= 1 - EPS) || dist(c, offsets[1](roots[1])) > 1e-5)
		throw new Error('圆角超出边的有效范围');
	const endsOnFillet = entities.map((e, i) => {
		const end = corner.ends[i];
		const q = fromCorner[i](roots[i]).p;
		if (e.kind === 'spline') {
			const [a, b] = e.range ?? [0, 1];
			e.range = end ? [a, b - (b - a) * roots[i]] : [a + (b - a) * roots[i], b];
			return point(d, q);
		}
		updateEnd(d, e, end, q);
		return e.p[end + Number(e.kind === 'arc')];
	});
	const id = entity(d, 'arc', [point(d, c), ...endsOnFillet], {
		cw: cross(sub(d.points[endsOnFillet[0]], c), sub(d.points[endsOnFillet[1]], c)) < 0,
		...edgeStyle(entities[0]),
	});
	for (const e of entities)
		createRelation(d, 'tangent', [e.id, id]);
	rule(d, 'radius', [id], { dimension: true, value: radius, internal: true });
	return id;
}
export function corner(d, ids, mode, first, second, variant = 0) {
	const pairs = resolveCorners(d, ids, mode);
	if (!pairs.length)
		throw new Error(ids.length ? '请选择两条边，或选择它们共享的角点' : '请先选择要倒角的边');
	return pairs
		.map(([a, b]) => {
			const id = cornerPair(d, a, b, mode, first, second, variant);
			if (id)
				replaceEdgeMembers(d, [a, b], [id], true);
			return id;
		})
		.filter(id => id !== undefined);
}
function cornerPoints(d, e) {
	if (e.kind === 'spline') {
		const at = curvatureFrame(d, e);
		return [at(0).p, at(1).p];
	}
	return e.p.slice(e.kind === 'arc' ? 1 : 0).map(id => d.points[id]);
}
function resolveCorners(d, ids, mode) {
	const vertices = ids.filter(id => d.points[id]);
	if (vertices.length && mode !== 'corner') {
		const seen = new Set();
		const found = [];
		for (const id of vertices) {
			const vertex = d.points[id];
			const edges = Object.values(d.entities)
				.filter(e => (e.kind === 'line' || (mode === 'fillet' && ['arc', 'spline'].includes(e.kind)))
					&& cornerPoints(d, e).some(p => dist(p, vertex) < 0.00003))
				.map(e => e.id);
			if (edges.length > 2)
				throw new Error(`该角点上有 ${edges.length} 条边，请直接选择其中两条`);
			if (edges.length !== 2)
				continue;
			const key = [...edges].sort().join('|');
			if (seen.has(key))
				continue;
			seen.add(key);
			found.push(edges);
		}
		if (found.length)
			return found;
	}
	const curves = [...new Set(ids.filter(id => d.entities[id]))];
	if (curves.length < 2)
		return [];
	if (curves.length === 2)
		return [curves];
	// 根据实际端点判断相邻边，既要检查闭合轮廓的首尾两条边，
	// 也要处理框选时在列表中不连续的边。
	const endpoints = curves.map((id) => {
		const e = d.entities[id];
		if (e.kind !== 'line' && !(mode === 'fillet' && ['arc', 'spline'].includes(e.kind)))
			throw new Error('请选择可倒角的边');
		return cornerPoints(d, e);
	});
	const pairs = [];
	const others = [];
	for (let i = 0; i < curves.length; i++) {
		for (const p of endpoints[i]) {
			const adjacent = curves.filter((_, j) => i !== j && endpoints[j].some(q => dist(p, q) < 0.00003));
			if (adjacent.length > 1)
				throw new Error('该角点有多条选中边，请直接选择其中两条');
			const next = adjacent[0];
			if (next === curves[(i + 1) % curves.length])
				pairs.push([curves[i], next]);
			else if (next && next !== curves[(i + curves.length - 1) % curves.length] && i < curves.indexOf(next))
				others.push([curves[i], next]);
		}
	}
	return [...pairs, ...others];
}
function cornerPair(d, firstId, secondId, mode, first, second, variant) {
	const [x, y] = [d.entities[firstId], d.entities[secondId]];
	if (!x || !y)
		throw new Error('请选择两条边');
	if (outputLayerKey(x) !== outputLayerKey(y))
		throw new Error('请在同一 PCB 输出层上选择两条边');
	if (mode === 'fillet' && [x, y].some(e => e.kind !== 'line'))
		return curvedFillet(d, [x, y], first);
	if ([x, y].some(e => e.kind !== 'line'))
		throw new Error('请选择两条直线');
	const a = curvePieces(d, x)[0];
	const b = curvePieces(d, y)[0];
	const q = intersections(a, b, false)[0];
	if (!q)
		throw new Error('两条线平行');
	const ix = dist(a.a, q) < dist(a.b, q) ? 0 : 1;
	const iy = dist(b.a, q) < dist(b.b, q) ? 0 : 1;
	const far1 = ix ? a.a : a.b;
	const far2 = iy ? b.a : b.b;
	const u = unit(sub(far1, q));
	const v = unit(sub(far2, q));
	if (mode === 'corner') {
		updateEnd(d, x, ix, q);
		updateEnd(d, y, iy, q);
		return;
	}
	const phi = Math.acos(clamp(dot(u, v), -1, 1));
	if (phi < EPS || Math.PI - phi < EPS)
		throw new Error('夹角无效');
	let s, t;
	if (mode === 'fillet') {
		s = t = first / Math.tan(phi / 2);
	}
	else {
		s = first;
		t
			= variant === 0 ? s : variant === 1 ? second : (s * Math.sin(second)) / Math.sin(Math.PI - phi - second);
	}
	if (!(s > EPS && t > EPS && s < dist(q, far1) && t < dist(q, far2)))
		throw new Error('圆角或倒角超出所选边');
	const p1 = add(q, mul(u, s));
	const p2 = add(q, mul(v, t));
	const start = x.p[ix];
	const end = y.p[iy];
	updateEnd(d, x, ix, p1);
	updateEnd(d, y, iy, p2);
	// 切角后，原顶点的定位基准仍在两条延长线的交点，不能把新切点拉回原处。
	if (dist(ix ? a.b : a.a, q) < 0.00003 && dist(iy ? b.b : b.a, q) < 0.00003) {
		const moved = new Set([start, end].filter(id => id === x.p[ix] || id === y.p[iy]));
		d.constraints = d.constraints.filter((c) => {
			if (c.type !== 'coincident' || !c.inferred || c.dangling || !c.refs.every(id => d.points[id]))
				return true;
			const anchors = c.refs.filter(id => !moved.has(id));
			if (anchors.length === 1) {
				c.type = 'intersection';
				c.refs = [anchors[0], x.id, y.id];
			}
			return anchors.length > 0;
		});
	}
	if (mode === 'fillet') {
		const center = add(q, mul(unit(add(u, v)), first / Math.sin(phi / 2)));
		const id = entity(d, 'arc', [point(d, center), x.p[ix], y.p[iy]], {
			...edgeStyle(x),
			cw: cross(sub(p1, center), sub(p2, center)) < 0,
		});
		createRelation(d, 'tangent', [x.id, id]);
		createRelation(d, 'tangent', [y.id, id]);
		rule(d, 'radius', [id], { dimension: true, value: first, internal: true });
		return id;
	}
	return entity(d, 'line', [x.p[ix], y.p[iy]], edgeStyle(x));
}
