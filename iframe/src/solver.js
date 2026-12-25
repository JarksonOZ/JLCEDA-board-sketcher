import { equationSymbols, sketchExpression } from './equations.js';
import {
	add,
	cross,
	curvatureFrame,
	curvePieces,
	dir,
	dist,
	dot,
	entityPoints,
	intersections,
	L,
	lengthOf,
	mix,
	mul,
	nearestPiece,
	norm,
	perp,
	polar,
	positive,
	rule,
	sub,
	unit,
	validate,
	wrap,
} from './geometry.js';

const dimNames = {
	length: '长度',
	hdist: '水平距离',
	vdist: '竖直距离',
	distance: '对齐距离',
	orientation: '方向角',
	angle: '夹角',
	radius: '半径',
	diameter: '直径',
	arcLength: '弧长',
	gap: '点线垂距',
	lineGap: '平行线距',
	width: '槽宽',
	semiMajor: '长半轴',
	semiMinor: '短半轴',
	major: '全长轴',
	minor: '全短轴',
	centerDist: '中心距',
	nearGap: '最小间距',
	farGap: '最大间距',
	doubleGap: '中心线双倍尺寸',
	conicRho: '圆锥曲线形状参数',
	pathLength: '路径总长',
};
const relationNames = {
	coincident: '重合',
	horizontal: '水平',
	vertical: '竖直',
	parallel: '平行',
	perpendicular: '垂直',
	collinear: '共线',
	tangent: '相切',
	concentric: '同心',
	coradial: '同圆弧',
	equal: '相等',
	equalRadius: '等半径',
	midpoint: '中点',
	symmetric: '轴对称',
	intersection: '交点',
	fix: '固定',
	curvature: '曲率连续',
	axisAlignment: '旋转对齐',
	equalArcLength: '等弧长',
	pathTangent: '与路径相切',
	centerPair: '中心对称',
};
const radians = k => k === 'angle' || k === 'orientation';
function ends(d, id) {
	const e = d.entities[id];
	return e?.p.map(p => d.points[p]) ?? [d.points[id]];
}
function ctr(d, id) {
	return ends(d, id)[0];
}
function vector(d, id) {
	const p = ends(d, id);
	return sub(p[1], p[0]);
}
function rad(d, id) {
	const e = d.entities[id];
	return e.r ?? dist(...ends(d, id).slice(0, 2));
}
function size(d, id) {
	const e = d.entities[id];
	return e.kind === 'line'
		? norm(vector(d, id))
		: e.kind === 'arc' || e.r !== undefined
			? rad(d, id)
			: curvePieces(d, e).reduce((s, p) => s + lengthOf(p), 0);
}
function lineDistance(p, a, b) {
	return cross(unit(sub(b, a)), sub(p, a));
}
function measure(d, c) {
	if (c.type === 'pathLength')
		return c.refs.flatMap(id => curvePieces(d, d.entities[id])).reduce((sum, p) => sum + lengthOf(p), 0);
	const [a, b] = c.refs;
	const e = d.entities[a];
	const first = ctr(d, a);
	const second = b ? ctr(d, b) : null;
	const ps = ends(d, a);
	const pair = b ? [first, second] : ps;
	switch (c.type) {
		case 'conicRho':
			return e.rho;
		case 'length':
			return size(d, a);
		case 'hdist':
			return (pair[1].x - pair[0].x) * (c.sign ?? 1);
		case 'vdist':
			return (pair[1].y - pair[0].y) * (c.sign ?? 1);
		case 'distance':
		case 'centerDist':
			return dist(...pair);
		case 'orientation':
			return dir(vector(d, a)) * (c.sign ?? 1);
		case 'angle':
			return wrap(dir(vector(d, b)) - dir(vector(d, a)) + (c.offset || 0)) * (c.sign ?? 1);
		case 'radius':
		case 'semiMinor':
			return rad(d, a);
		case 'diameter':
		case 'width':
		case 'minor':
			return 2 * rad(d, a);
		case 'major':
			return 2 * norm(vector(d, a));
		case 'semiMajor':
			return norm(vector(d, a));
		case 'arcLength':
			return lengthOf(curvePieces(d, e)[0]);
		case 'gap':
		case 'lineGap':
		case 'doubleGap':
			return lineDistance(first, ...ends(d, b)) * (c.sign ?? 1) * (c.type === 'doubleGap' ? 2 : 1);
		case 'nearGap':
		case 'farGap': {
			const separation = dist(first, second);
			const r1 = rad(d, a);
			const r2 = rad(d, b);
			if (c.type === 'farGap')
				return separation + r1 + r2;
			const external = separation - r1 - r2;
			const nested = Math.abs(r1 - r2) - separation;
			return c.reference ? Math.max(0, external, nested) : c.nested ? nested : external;
		}
		default:
			throw new Error('不支持的尺寸类型');
	}
}
function pointOn(d, p, id) {
	const e = d.entities[id];
	const ps = ends(d, id);
	if (e.kind === 'line')
		return lineDistance(p, ...ps);
	if (e.kind === 'circle' || e.kind === 'arc')
		return dist(p, ps[0]) - rad(d, id);
	const near = curvePieces(d, e)
		.map(s => nearestPiece(s, p))
		.sort((a, b) => dist(a, p) - dist(b, p))[0];
	return near ? dist(near, p) : dist(p, ps[0]);
}
function curveEnd(d, id, end) {
	const e = d.entities[id];
	const ps = ends(d, id);
	if (e.kind === 'spline') {
		const f = curvatureFrame(d, e)(Number(end));
		return end ? { p: f.p, v: mul(f.v, -1), curv: -f.curv } : f;
	}
	if (e.kind === 'arc') {
		const p = ps[end ? 2 : 1];
		const r = sub(p, ps[0]);
		const k = (e.cw ? -1 : 1) * (end ? -1 : 1);
		return { p, v: mul(unit(perp(r)), k), curv: k / norm(r) };
	}
	const v = vector(d, id);
	return { p: ps[end ? 1 : 0], v: mul(unit(v), end ? -1 : 1), curv: 0 };
}
function fixedState(d, ref) {
	const e = d.entities[ref];
	return { pts: (e ? entityPoints(e) : [ref]).map(id => ({ ...d.points[id] })), r: e?.r };
}
export function lineGapNeedsParallel(d, refs) {
	const [a, b] = refs;
	const active = d.constraints.filter(c => !c.reference && !c.dangling);
	if (active.some(c => ['parallel', 'collinear'].includes(c.type) && c.refs.includes(a) && c.refs.includes(b)))
		return false;
	return !['horizontal', 'vertical'].some(type => refs.every(id => active.some(c => c.type === type && c.refs.length === 1 && c.refs[0] === id)));
}
export function sharedTangentPoint(d, first, second) {
	// 直线端点已约束在圆周时，点在圆上与圆心到直线的距离在切点处梯度重合。
	// 复用端点处半径垂直的方程。两个端点都落在圆上时不能任取一个作切点。
	if (first.kind === 'line' && ['circle', 'arc'].includes(second.kind)) {
		const onCurve = first.p.filter(id => d.constraints.some(c => c.type === 'coincident' && !c.reference && !c.dangling
			&& c.refs[0] === id && c.refs[1] === second.id));
		if (onCurve.length === 1)
			return onCurve[0];
	}
	if (second.kind !== 'arc' || !['line', 'arc'].includes(first.kind))
		return undefined;
	const ends = first.kind === 'line' ? first.p : first.p.slice(1);
	const other = second.p.slice(1);
	const shared = other.find(p => ends.includes(p));
	if (shared)
		return shared;
	return other.find(p => d.constraints.some(c => c.type === 'coincident' && !c.reference && !c.dangling
		&& c.refs.includes(p) && ends.some(q => c.refs.includes(q))));
}
function deviations(d, c) {
	const [a, b, h] = c.refs;
	const e = d.entities[a];
	if (c.type === 'equalArcLength')
		return [lengthOf(curvePieces(d, e)[0]) - lengthOf(curvePieces(d, d.entities[b])[0])];
	if (c.type === 'pathTangent') {
		const center = ctr(d, a);
		const gap = Math.min(...c.refs.slice(1).flatMap(id => curvePieces(d, d.entities[id]).map(p => dist(center, nearestPiece(p, center)))));
		return [gap - rad(d, a)];
	}
	if (c.type === 'axisAlignment') {
		const dir = b ? sub(c.alignMidpoint ? mix(...ends(d, b), 0.5) : ctr(d, b), ctr(d, a)) : vector(d, a);
		return [cross(polar(c.direction), dir)];
	}
	const f = d.entities[b];
	const u = ends(d, a);
	const v = b ? ends(d, b) : [];
	const delta = (p, q) => [p.x - q.x, p.y - q.y];
	if (c.dimension) {
		const r = measure(d, c) - c.value;
		if (c.type === 'lineGap' && lineGapNeedsParallel(d, c.refs))
			return [r, 10 * cross(unit(vector(d, a)), unit(vector(d, b)))];
		return [radians(c.type) ? wrap(r) * 10 : r];
	}
	switch (c.type) {
		case 'parameterValue':
			return [e.r - c.value];
		case 'arcRules':
			return [dist(u[0], u[1]) - dist(u[0], u[2])];
		case 'fix':
			return [
				...(e ? entityPoints(e).map(id => d.points[id]) : u).flatMap((p, i) => delta(p, c.fixed.pts[i])),
				...(c.fixed.r !== undefined ? [e.r - c.fixed.r] : []),
			];
		case 'coincident':
			if (!f || f.kind === 'point')
				return delta(u[0], v[0]);
			return [pointOn(d, u[0], b)];
		case 'intersection':
			return [pointOn(d, u[0], b), pointOn(d, u[0], h)];
		case 'midpoint':
			return delta(u[0], mix(v[0], v[1], 0.5));
		case 'centerPair':
			return delta(u[0], mix(v[0], ctr(d, h), 0.5));
		case 'equalRadius':
			return [rad(d, a) - rad(d, b)];
		case 'horizontal':
		case 'vertical': {
			const k = c.type === 'horizontal' ? 'y' : 'x';
			const target = c.alignMidpoint ? mix(v[0], v[1], 0.5) : b ? v[0] : u[1];
			return [target[k] - u[0][k]];
		}
		case 'concentric':
			return delta(u[0], v[0]);
		case 'coradial':
			return [...delta(u[0], v[0]), rad(d, a) - rad(d, b)];
		case 'equal':
			if (e.kind === 'slot' && f.kind === 'slot')
				return [rad(d, a) - rad(d, b), dist(...u) - dist(...v)];
			return [size(d, a) - size(d, b)];
		case 'parallel':
			return [10 * cross(unit(vector(d, a)), unit(vector(d, b)))];
		case 'perpendicular':
			return [10 * dot(unit(vector(d, a)), unit(vector(d, b)))];
		case 'collinear':
			return [lineDistance(v[0], ...u), lineDistance(v[1], ...u)];
		case 'symmetric': {
			const [l, r] = ends(d, h);
			const axis = unit(sub(r, l));
			const pts = symmetricPairs(d, c).flatMap(([a, b, opposite]) => {
				const p = d.points[a];
				const q = opposite ? mix(d.points[b], d.points[opposite], 2) : d.points[b];
				return [lineDistance(mix(p, q, 0.5), l, r), dot(sub(q, p), axis)];
			});
			if (e?.r !== undefined)
				pts.push(e.r - f.r);
			return pts;
		}
		case 'tangent':
		case 'curvature': {
			if (c.ends) {
				const g = curveEnd(d, a, c.ends[0]);
				const j = curveEnd(d, b, c.ends[1]);
				return [
					...delta(g.p, j.p),
					cross(g.v, j.v) * 10,
					...(c.type === 'curvature' ? [10 * (g.curv + (dot(g.v, j.v) < 0 ? j.curv : -j.curv))] : []),
				];
			}
			const touch = sharedTangentPoint(d, e, f);
			if (touch) {
				const radius = sub(d.points[touch], v[0]);
				return [e.kind === 'line'
					? dot(unit(vector(d, a)), radius)
					: cross(unit(sub(d.points[touch], u[0])), radius)];
			}
			if (e.kind === 'line') {
				const n = perp(unit(vector(d, a)));
				if (f.kind === 'ellipse') {
					const maj = sub(v[1], v[0]);
					const minor = mul(perp(unit(maj)), f.r);
					return [lineDistance(v[0], ...u) * (c.sign ?? 1) - Math.hypot(dot(n, maj), dot(n, minor))];
				}
				return [lineDistance(v[0], ...u) * (c.sign ?? 1) - rad(d, b)];
			}
			return [dist(u[0], v[0]) - ((c.internalTangency ?? c.internal) ? Math.abs(rad(d, a) - rad(d, b)) : rad(d, a) + rad(d, b))];
		}
		default:
			throw new Error(`无法识别的约束 ${c.type}`);
	}
}
function kind(d, id) {
	return d.entities[id]?.kind || (d.points[id] ? 'point' : '');
}
function applicable(d, input) {
	const refs = [...new Set(input)].filter(id => d.entities[id] || d.points[id]);
	const ks = refs.map(id => kind(d, id));
	const options = [];
	const push = (type, ids = refs) => options.push({ type, refs: ids });
	const path = d.groups?.find(g => g.kind === 'path' && g.seeds.length === refs.length - 1 && g.seeds.every(id => refs.includes(id)));
	if (path) {
		const circle = refs.find(id => !path.seeds.includes(id) && kind(d, id) === 'circle');
		if (circle)
			push('pathTangent', [circle, ...path.seeds]);
	}
	const round = k => ['circle', 'arc'].includes(k);
	if (refs.length === 1) {
		push('fix');
		if (ks[0] === 'line') {
			push('horizontal');
			push('vertical');
		}
		return options;
	}
	if (refs.length === 2) {
		const [a, b] = ks;
		if (a === 'point' && b === 'point') {
			for (const t of ['coincident', 'horizontal', 'vertical']) push(t);
		}
		else if (ks.includes('point')) {
			const ids = a === 'point' ? refs : [refs[1], refs[0]];
			push('coincident', ids);
			if (kind(d, ids[1]) === 'line')
				push('midpoint', ids);
		}
		if (a === 'line' && b === 'line') {
			for (const t of ['parallel', 'perpendicular', 'collinear', 'equal']) push(t);
		}
		if (round(a) && round(b)) {
			for (const t of ['concentric', 'equal', 'coradial', 'tangent']) push(t);
		}
		if ((a === 'line' && (round(b) || b === 'ellipse')) || (b === 'line' && (round(a) || a === 'ellipse')))
			push('tangent', a === 'line' ? refs : [refs[1], refs[0]]);
		if (a === 'slot' && b === 'slot')
			push('equal');
		if (ks.includes('spline') && ks.every(k => ['line', 'arc', 'spline'].includes(k))) {
			for (const t of ['tangent', 'curvature']) push(t);
		}
	}
	if (refs.length === 3) {
		const p = ks.indexOf('point');
		if (p >= 0 && ks.filter(k => k === 'point').length === 1)
			push('intersection', [refs[p], ...refs.filter((_, i) => i !== p)]);
		const guides = refs.filter(id => kind(d, id) === 'line' && d.entities[id].construction);
		const axis = guides.length === 1 ? refs.indexOf(guides[0]) : ks.lastIndexOf('line');
		if (axis >= 0) {
			const other = refs.filter((_, i) => i !== axis);
			const type = kind(d, other[0]);
			if (type === kind(d, other[1]) && ['point', 'line', 'circle', 'arc', 'ellipse', 'slot', 'arcslot'].includes(type))
				push('symmetric', [...other, refs[axis]]);
		}
	}
	return options;
}
// 只在用户主动选中一组圆和圆弧时跨层关联。共弦圆弧先配对，避免
// 两弧各自连向同一整圆时，把已经由共弦限制的方向重复提交给求解器。
export function addConcentricGroup(d, refs) {
	const parent = new Map();
	function find(p) {
		while (parent.has(p))
			p = parent.get(p);
		return p;
	}
	function join(a, b) {
		const p = find(a);
		const q = find(b);
		if (p === q)
			return false;
		parent.set(q, p);
		return true;
	}
	for (const c of d.constraints) {
		if (c.dangling || c.reference)
			continue;
		const [a, b] = c.refs;
		if (['concentric', 'coradial'].includes(c.type))
			join(d.entities[a].p[0], d.entities[b].p[0]);
		else if (c.type === 'coincident' && d.points[a] && d.points[b])
			join(a, b);
	}
	const added = [];
	function link(a, b) {
		if (join(a.p[0], b.p[0]))
			added.push(createRelation(d, 'concentric', [a.id, b.id]));
	}
	const chords = new Map();
	const items = refs.map(id => d.entities[id]);
	for (const e of items) {
		if (!['arc', 'circle'].includes(e?.kind))
			throw new Error('同心关系只适用于圆和圆弧');
		if (e.kind === 'arc') {
			const key = e.p.slice(1).sort().join(',');
			if (chords.has(key))
				link(chords.get(key), e);
			else chords.set(key, e);
		}
	}
	for (const e of items.slice(1))
		link(items[0], e);
	if (!added.length)
		throw new Error('所选对象已共用圆心或存在同心关系');
	return added;
}
// 只在创建关系时确定端点配对，避免后续求解过程中交换端点。旧关系仍按原序对应。
export function symmetricPairs(d, c) {
	const [a, b] = c.refs;
	const source = d.entities[a]?.p ?? [a];
	const target = d.entities[b]?.p ?? [b];
	// 完整椭圆可以从长轴任一端绘制。必要时用另一端参与对称，不改原有点及引用。
	if (c.reverseEnds && d.entities[a]?.kind === 'ellipse')
		return [[source[0], target[0]], [source[1], target[1], target[0]]];
	const order = c.reverseEnds ? [...target.slice(0, -2), target.at(-1), target.at(-2)] : target;
	return source.map((p, i) => [p, order[i]]);
}
function createRelation(d, type, refs) {
	const option = applicable(d, refs).find(x => x.type === type);
	if (!option)
		throw new Error('所选对象不适用于此关系');
	const ids = option.refs;
	const c = { type, refs: ids };
	if (type === 'symmetric' && ['line', 'slot', 'arc', 'arcslot', 'ellipse'].includes(kind(d, ids[0]))) {
		const [a, b, axis] = ids;
		const u = unit(vector(d, axis));
		const chord = id => sub(...ends(d, id).slice(-2));
		const v = chord(a);
		const reflected = sub(mul(u, 2 * dot(u, v)), v);
		const reversed = dot(reflected, chord(b)) < 0;
		if (['arc', 'arcslot'].includes(kind(d, a))) {
			// 反射会反转绕行方向。同向弧必须交换两端，否则会把长短弧误判为对称。
			const sameDirection = !!d.entities[a].cw === !!d.entities[b].cw;
			if (sameDirection !== reversed)
				throw new Error('两段弧的绕行方向与端点不匹配，请调整弧段或用镜像生成副本');
		}
		if (reversed)
			c.reverseEnds = true;
	}
	if (type === 'fix')
		c.fixed = fixedState(d, ids[0]);
	if (type === 'tangent' || type === 'curvature') {
		if (ids.some(id => kind(d, id) === 'spline')) {
			const choices = [];
			for (const i of [0, 1]) {
				for (const j of [0, 1])
					choices.push({ ends: [i, j], d: dist(curveEnd(d, ids[0], i).p, curveEnd(d, ids[1], j).p) });
			}
			c.ends = choices.sort((a, b) => a.d - b.d)[0].ends;
		}
		else if (kind(d, ids[0]) === 'line') {
			c.sign = Math.sign(lineDistance(ctr(d, ids[1]), ...ends(d, ids[0]))) || 1;
		}
		else {
			const l = dist(ctr(d, ids[0]), ctr(d, ids[1]));
			const a = rad(d, ids[0]);
			const b = rad(d, ids[1]);
			c.internalTangency = Math.abs(l - Math.abs(a - b)) < Math.abs(l - a - b);
		}
	}
	return rule(d, type, ids, c);
}
function dimensionTypes(d, refs) {
	const ks = refs.map(id => kind(d, id));
	const path = (d.groups || []).some(g => g.kind === 'path' && g.seeds.length === refs.length && refs.every(id => g.seeds.includes(id)));
	if (refs.length === 1) {
		return [
			...(path ? ['pathLength'] : []),
			...(
				{
					line: ['length', 'hdist', 'vdist', 'orientation'],
					circle: ['diameter', 'radius'],
					arc: ['radius', 'diameter', 'arcLength'],
					slot: ['width'],
					arcslot: ['width'],
					ellipse: ['semiMajor', 'semiMinor', 'major', 'minor'],
					ellipseArc: ['semiMajor', 'semiMinor', 'major', 'minor'],
					conic: ['conicRho'],
				}[ks[0]] || []
			),
		];
	}
	if (path)
		return ['pathLength'];
	if (refs.length !== 2)
		return [];
	if (ks.every(k => k === 'line')) {
		return Math.abs(cross(unit(vector(d, refs[0])), unit(vector(d, refs[1])))) < 0.00001
			? ['lineGap', 'angle']
			: ['angle'];
	}
	if (ks.includes('line') && ks.some(k => k === 'point' || k === 'circle' || k === 'arc'))
		return ['gap', 'doubleGap'];
	if (ks.every(k => ['circle', 'arc', 'point'].includes(k))) {
		return ks.every(k => k !== 'point')
			? ['centerDist', 'hdist', 'vdist', 'nearGap', 'farGap']
			: ['distance', 'hdist', 'vdist'];
	}
	return [];
}
function smartDimensionType(d, refs, q, chosen = '') {
	const types = dimensionTypes(d, refs);
	if (types.includes(chosen))
		return chosen;
	if (q && types.includes('semiMajor')) {
		const [center, end] = ends(d, refs[0]);
		const axis = unit(sub(end, center));
		const offset = sub(q, center);
		return Math.abs(cross(axis, offset)) * dist(center, end) >= Math.abs(dot(axis, offset)) * rad(d, refs[0])
			? 'semiMajor'
			: 'semiMinor';
	}
	if (q && types.includes('hdist') && types.includes('vdist')) {
		const a = ctr(d, refs[0]);
		const b = refs[1] ? ctr(d, refs[1]) : ends(d, refs[0])[1];
		const dx = Math.abs(b.x - a.x);
		const dy = Math.abs(b.y - a.y);
		if (dx > 1e-6 && dy > 1e-6) {
			const outsideX = q.x < Math.min(a.x, b.x) || q.x > Math.max(a.x, b.x);
			const outsideY = q.y < Math.min(a.y, b.y) || q.y > Math.max(a.y, b.y);
			if (outsideY && !outsideX)
				return 'hdist';
			if (outsideX && !outsideY)
				return 'vdist';
		}
	}
	return types[0];
}
function angleGeometry(d, refs, rays = []) {
	const [a, b] = refs;
	const first = ends(d, a);
	const second = b ? ends(d, b) : first;
	const vertex = b ? intersections(L(...first), L(...second), false)[0] : first[0];
	const start = b ? dir(vector(d, a)) + (rays[0] === -1 ? Math.PI : 0) : 0;
	const end = dir(vector(d, b ?? a)) + (rays[1] === -1 ? Math.PI : 0);
	return { vertex, start, sweep: wrap(end - start) };
}
function sectorRays(d, refs, anchor) {
	for (const first of [1, -1]) {
		for (const second of [1, -1]) {
			const rays = [first, second];
			const { vertex, start, sweep } = angleGeometry(d, refs, rays);
			if (!vertex || dist(vertex, anchor) < 1e-7)
				return [1, 1];
			const offset = positive(Math.sign(sweep) * (dir(sub(anchor, vertex)) - start));
			if (offset <= Math.abs(sweep) + 1e-7)
				return rays;
		}
	}
	return [1, 1];
}
function setDimensionValue(d, constraint, value) {
	if (constraint.type === 'conicRho') {
		if (!(value > 0 && value < 1))
			throw new Error('形状参数须满足 0 < ρ < 1');
		d.entities[constraint.refs[0]].rho = value;
	}
	if (constraint.type === 'pathLength' && !(value > 0))
		throw new Error('路径总长须大于零');
	if (constraint.type === 'angle') {
		if (value < 0 || value > Math.PI)
			throw new Error('夹角请输入 0° 到 180°');
		const { vertex } = angleGeometry(d, constraint.refs, constraint.rays);
		if (vertex) {
			// 先绕被测角的顶点旋转第二条直线，以此作为 PlaneGCS 的求解初值。
			const turn = wrap((value - measure(d, constraint)) * (constraint.sign ?? 1));
			const base = d.entities[constraint.refs[0]].p;
			for (const id of d.entities[constraint.refs[1]].p) {
				const p = d.points[id];
				if (id !== 'O' && !base.includes(id)) {
					const v = sub(p, vertex);
					Object.assign(p, add(vertex, polar(dir(v) + turn, norm(v))));
				}
			}
		}
	}
	constraint.value = value;
}
function makeDimension(d, type, refs, anchor, reference = false) {
	if (!dimensionTypes(d, refs).includes(type))
		throw new Error('所选对象不适用于此尺寸');
	const ids = refs.slice();
	if (['gap', 'doubleGap'].includes(type) && kind(d, ids[0]) === 'line')
		ids.reverse();
	const c = { dimension: true, type, refs: ids, anchor: { ...anchor }, reference, sign: 1 };
	if (type === 'angle') {
		c.rays = sectorRays(d, ids, anchor);
		c.offset = (c.rays[0] - c.rays[1]) * Math.PI / 2;
	}
	if (type === 'nearGap') {
		const delta = dist(ctr(d, ids[0]), ctr(d, ids[1]));
		const r1 = rad(d, ids[0]);
		const r2 = rad(d, ids[1]);
		c.nested = delta < Math.abs(r1 - r2);
		if (!reference && !c.nested && delta < r1 + r2 - 1e-7)
			throw new Error('相交圆的最小间距为零，请用参考尺寸或中心距');
	}
	const v = measure(d, c);
	if (v < 0 && ['hdist', 'vdist', 'lineGap', 'gap', 'doubleGap', 'angle'].includes(type))
		c.sign = -1;
	c.value = measure(d, c);
	return c;
}
function variables(d) {
	const vars = [];
	const index = new Map();
	const addVar = (id, key, obj) => {
		index.set(`${id}:${key}`, vars.length);
		vars.push({ id, obj, key });
	};
	for (const [id, p] of Object.entries(d.points)) {
		if (id !== 'O') {
			addVar(id, 'x', p);
			addVar(id, 'y', p);
		}
	}
	for (const e of Object.values(d.entities)) {
		if (e.r !== undefined)
			addVar(e.id, 'r', e);
		if (e.rho !== undefined)
			addVar(e.id, 'rho', e);
	}
	return { vars, index };
}
// 镜像前后的对应半径等长。同一圆切成若干段时，相邻两段还共用一条半径。
// 先合并这些已知等长的半径，再逐弧检查两端等距是否已经成立。
export function derivedArcRules(d) {
	const arcs = Object.values(d.entities).filter(e => e.kind === 'arc' || e.kind === 'arcslot');
	const derived = new Set();
	if (arcs.length < 2)
		return derived;
	const links = new Map();
	for (const c of d.constraints) {
		if (c.type !== 'symmetric' || c.reference || c.dangling)
			continue;
		for (const [source, target, opposite] of symmetricPairs(d, c)) {
			if (!opposite)
				links.set(target, { axis: c.refs[2], source });
		}
	}
	const parent = new Map();
	function root(id) {
		while (parent.has(id))
			id = parent.get(id);
		return id;
	}
	function join(a, b) {
		const from = root(a);
		const to = root(b);
		if (from === to)
			return false;
		parent.set(from, to);
		return true;
	}
	const radii = arcs.map(({ p: [center, start, end] }) => {
		const origin = links.get(center);
		return [start, end].map((point) => {
			const key = `${center},${point}`;
			const tip = links.get(point);
			if (origin && tip && origin.axis === tip.axis)
				join(key, `${origin.source},${tip.source}`);
			return key;
		});
	});
	for (const [i, [start, end]] of radii.entries()) {
		if (!join(start, end))
			derived.add(arcs[i].id);
	}
	return derived;
}
function equations(d, move, checkAll = false) {
	const { vars, index } = variables(d);
	const groups = [];
	function group(c, refs, fn, weight = 1) {
		const indexes = [];
		const take = (id, key) => {
			const i = index.get(`${id}:${key}`);
			if (i !== undefined)
				indexes.push(i);
		};
		for (const id of refs) {
			const e = d.entities[id];
			for (const p of e ? entityPoints(e) : [id]) {
				take(p, 'x');
				take(p, 'y');
			}
			if (e) {
				take(id, 'r');
				take(id, 'rho');
			}
		}
		groups.push({ id: c.id, fn, indices: [...new Set(indexes)], weight });
	}
	const derived = checkAll ? null : derivedArcRules(d);
	for (const e of Object.values(d.entities)) {
		if (['arc', 'arcslot'].includes(e.kind) && !derived?.has(e.id))
			group(e, [e.id], () => deviations(d, { type: 'arcRules', refs: [e.id] }));
	}
	for (const c of d.constraints) {
		if (!c.reference && !c.dangling)
			group(c, c.refs, () => deviations(d, c));
	}
	for (const [id, target] of Object.entries(move || {})) {
		const p = d.points[id];
		if (p && id !== 'O')
			group({ id: 'drag' }, [id], () => [p.x - target.x, p.y - target.y], 0.02);
	}
	return { vars, groups, index };
}
function linearize(vars, groups, centered = false) {
	const rows = [];
	for (const g of groups) {
		const base = g.fn();
		const block = base.map(v => ({ id: g.id, error: v * g.weight, cols: [] }));
		for (const i of g.indices) {
			const { obj, key } = vars[i];
			const old = obj[key];
			const h = 1e-6 * Math.max(1, Math.min(100, Math.abs(old)));
			obj[key] = old + h;
			let values;
			let lower = base;
			try {
				values = g.fn();
				if (centered) {
					obj[key] = old - h;
					lower = g.fn();
				}
			}
			finally {
				obj[key] = old;
			}
			for (let j = 0; j < base.length; j++) {
				const a = ((values[j] - lower[j]) / (centered ? 2 * h : h)) * g.weight;
				if (Math.abs(a) > 1e-10)
					block[j].cols.push([i, a]);
			}
		}
		rows.push(...block);
	}
	return rows;
}
function stepCG(rows, n, lambda) {
	const grad = new Float64Array(n);
	const diag = new Float64Array(n).fill(lambda);
	for (const r of rows) {
		for (const [i, a] of r.cols) {
			grad[i] -= a * r.error;
			diag[i] += a * a;
		}
	}
	const step = new Float64Array(n);
	const res = grad.slice();
	const z = res.map((v, i) => v / diag[i]);
	const p = z.slice();
	let rz = res.reduce((s, v, i) => s + v * z[i], 0);
	for (let k = 0; k < Math.min(320, n * 2 + 12) && rz > 1e-22; k++) {
		const ap = p.map(v => lambda * v);
		for (const r of rows) {
			let s = 0;
			for (const [i, a] of r.cols) s += a * p[i];
			for (const [i, a] of r.cols) ap[i] += a * s;
		}
		let den = 0;
		for (let i = 0; i < n; i++) den += p[i] * ap[i];
		if (!(den > 1e-26))
			break;
		const alpha = rz / den;
		let next = 0;
		for (let i = 0; i < n; i++) {
			step[i] += alpha * p[i];
			res[i] -= alpha * ap[i];
			z[i] = res[i] / diag[i];
			next += res[i] * z[i];
		}
		const beta = next / rz;
		for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
		rz = next;
	}
	return step;
}
function rankOf(rows) {
	const basis = new Map();
	const by = new Map();
	for (const row of rows) {
		const r = new Map(row.cols);
		for (const [pivot, b] of basis) {
			const a = r.get(pivot) || 0;
			if (Math.abs(a) > 1e-9) {
				for (const [i, v] of b) {
					const value = (r.get(i) || 0) - a * v;
					if (Math.abs(value) < 1e-8)
						r.delete(i);
					else r.set(i, value);
				}
			}
		}
		let pivot = -1;
		let max = 2e-6;
		for (const [i, v] of r) {
			if (Math.abs(v) > max) {
				pivot = i;
				max = Math.abs(v);
			}
		}
		by.set(row.id, by.get(row.id) || 0);
		if (pivot >= 0) {
			const v = r.get(pivot);
			for (const [i, a] of r) r.set(i, a / v);
			basis.set(pivot, r);
			by.set(row.id, by.get(row.id) + 1);
		}
	}
	// 从每行消去后续主元。即使整张草图连通，也只有不依赖任何自由列的主元
	// 才对应已确定的坐标。
	const fixed = new Set();
	for (const [pivot, row] of [...basis].reverse()) {
		for (const [i, factor] of [...row]) {
			if (i === pivot || !basis.has(i))
				continue;
			for (const [j, value] of basis.get(i)) {
				const changed = (row.get(j) || 0) - factor * value;
				if (Math.abs(changed) < 1e-8)
					row.delete(j);
				else row.set(j, changed);
			}
		}
		if (row.size === 1)
			fixed.add(pivot);
	}
	return { rank: basis.size, basis, fixed, redundant: [...by].filter(([, v]) => !v).map(([id]) => id) };
}

function definedIds(d, vars, fixed) {
	const free = new Set(vars.filter((_, i) => !fixed.has(i)).map(v => v.id));
	const ids = Object.keys(d.points).filter(id => !free.has(id));
	for (const e of Object.values(d.entities)) {
		if (!free.has(e.id) && entityPoints(e).every(p => !free.has(p)))
			ids.push(e.id);
	}
	return ids;
}

function components(d) {
	const parent = new Map();
	const find = (id) => {
		let k = id;
		while (parent.has(k) && parent.get(k) !== k)k = parent.get(k);
		return k;
	};
	function join(refs) {
		const ids = refs.filter(k => k !== 'O' && (d.entities[k] || d.points[k]));
		const root = find(ids[0]);
		for (const k of ids)parent.set(find(k), root);
	}
	for (const e of Object.values(d.entities))join([e.id, ...entityPoints(e)]);
	const active = d.constraints.filter(c => !c.reference && !c.dangling);
	for (const c of active)join(c.refs);
	const parts = new Map();
	function group(k) {
		const root = find(k);
		if (!parts.has(root))
			parts.set(root, { ...d, points: { O: d.points.O }, entities: {}, patterns: [], constraints: [] });
		return parts.get(root);
	}
	for (const [id, p] of Object.entries(d.points)) {
		if (id !== 'O')
			group(id).points[id] = p;
	}
	for (const e of Object.values(d.entities))group(e.id).entities[e.id] = e;
	for (const c of active)group(c.refs.find(id => id !== 'O') ?? 'O').constraints.push(c);
	return [...parts.values()];
}

// 将自由参数一次投影到所有选中坐标，共用端点只计一次。
// 未选中的几何仍可能独立移动。
export function selectionDof(d, ids, individual) {
	const members = id => d.entities[id] ? [id, ...entityPoints(d.entities[id])] : [id];
	const target = new Set(ids.flatMap(members));
	const { vars, groups } = equations(d, null);
	const { basis } = rankOf(linearize(vars, groups, true));
	const rows = [];
	const byId = new Map();
	for (const [i, v] of vars.entries()) {
		if (!target.has(v.id))
			continue;
		const cols = basis.has(i) ? [...basis.get(i)].filter(([k]) => k !== i) : [[i, 1]];
		const row = { cols };
		rows.push(row);
		if (individual) {
			if (!byId.has(v.id))
				byId.set(v.id, []);
			byId.get(v.id).push(row);
		}
	}
	if (individual) {
		// 每项投影到同一组独立运动，不能把各项自由度相加作为选区总数。
		for (const id of ids)
			individual.set(id, rankOf(members(id).flatMap(k => byId.get(k) || [])).rank);
	}
	return rankOf(rows).rank;
}

// 每个坐标都能表示为所在连通分量中自由参数的线性组合。
// 将这些运动投影到选区。两个可动端点可能共用同一平移，
// 分别统计自由坐标会高估选区的自由度。
export function entityMobility(d, id) {
	try {
		if (!Object.hasOwn(d.points, id) && !Object.hasOwn(d.entities, id))
			return null;
		if (!['point', 'text', 'line', 'circle', 'arc', 'slot', 'arcslot', 'polygon', 'ellipse', 'ellipseArc', 'parabola', 'conic', 'equation', 'spline'].includes(kind(d, id)))
			return null;
		if (id === 'O')
			return { dof: 0, points: [{ id, dof: 0, direction: null }], radiusFree: null };
		const part = components(d).find(p => p.entities[id] || p.points[id]);
		if (!part)
			return null;
		validate(part);
		// linearize 会原地扰动变量，须保护正在编辑的草图不被改写。
		for (const [key, p] of Object.entries(part.points))part.points[key] = { ...p };
		for (const [key, e] of Object.entries(part.entities))part.entities[key] = { ...e };
		const { vars, groups, index } = equations(part, null);
		const rows = linearize(vars, groups, true);
		if (rows.some(r => !Number.isFinite(r.error) || r.cols.some(([, v]) => !Number.isFinite(v))))
			return null;
		const { basis } = rankOf(rows);
		const selected = [];
		function project(ref, key) {
			const i = index.get(`${ref}:${key}`);
			const cols = new Map();
			if (basis.has(i)) {
				for (const [k, v] of basis.get(i)) {
					if (k !== i)
						cols.set(k, -v);
				}
			}
			else if (i !== undefined) {
				cols.set(i, 1);
			}
			selected.push({ cols });
			return cols;
		}
		const entity = part.entities[id];
		const points = (entity ? entityPoints(entity) : [id]).map((ref) => {
			const x = project(ref, 'x');
			const y = project(ref, 'y');
			const dof = rankOf([{ cols: x }, { cols: y }]).rank;
			let direction = null;
			if (dof === 1) {
				const [k] = [...x, ...y].reduce((a, b) => Math.abs(a[1]) >= Math.abs(b[1]) ? a : b);
				direction = unit({ x: x.get(k) || 0, y: y.get(k) || 0 });
			}
			return { id: ref, dof, direction };
		});
		let radiusFree = null;
		if (entity?.r !== undefined) {
			const radius = project(id, 'r');
			if (entity.kind === 'circle')
				radiusFree = rankOf([{ cols: radius }]).rank > 0;
		}
		if (entity?.rho !== undefined)
			project(id, 'rho');
		if (entity?.kind === 'arc') {
			// 半径微分等于相对位移在径向上的投影，dr = unit(start − center) · (dStart − dCenter)。
			const { x, y } = unit(vector(part, id));
			const radial = new Map();
			for (const [i, scale] of [-x, -y, x, y].entries()) {
				for (const [k, v] of selected[i].cols)
					radial.set(k, (radial.get(k) || 0) + scale * v);
			}
			radiusFree = rankOf([{ cols: radial }]).rank > 0;
		}
		return { dof: rankOf(selected).rank, points, radiusFree };
	}
	catch {
		// 引用缺失或类型不受支持时，仍需保证编辑器正常工作。
		return null;
	}
}

// PlaneGCS 的稠密工作区可能在 solve() 返回前耗尽 WASM 堆内存。
// 只拆分约束规模较大的草图，保持相互关联的几何始终在同一组。
function solverBatches(d) {
	if (d.constraints.length < 128 || Object.keys(d.points).length <= 320)
		return [d];
	const parts = components(d);
	if (parts.length < 2)
		return [d];
	const batches = [];
	let count = 0;
	for (const part of parts) {
		const size = Object.keys(part.points).length - 1;
		if (!batches.length || count + size > 120) {
			batches.push(part);
			count = size;
			continue;
		}
		const batch = batches.at(-1);
		Object.assign(batch.points, part.points);
		Object.assign(batch.entities, part.entities);
		batch.constraints.push(...part.constraints);
		count += size;
	}
	return batches;
}
function solveModel(d, move = null, native = null) {
	if (d.variables || d.constraints.some(c => c.expression)) {
		const read = (c, lookup) => c.expression ? sketchExpression(c.expression, undefined, lookup)(0) : c.value;
		const { variables, dimensions, lookup } = equationSymbols(d, read);
		for (const name of variables.keys())
			lookup(name);
		for (const [name, c] of dimensions) {
			if (c.expression) {
				const value = lookup(name);
				if (c.type === 'conicRho' && !(value > 0 && value < 1))
					throw new Error('形状参数须满足 0 < ρ < 1');
				c.value = value;
			}
		}
	}
	if (!native)
		throw new Error('PlaneGCS 未加载');
	function verify(doc, stats) {
		const { vars, groups } = equations(doc, null, true);
		const failed = groups.filter(g => g.fn().some(x => !Number.isFinite(x) || Math.abs(x) > 0.000006));
		if (failed.length) {
			const err = new Error(`PlaneGCS 结果与草图约束不符，涉及 ${failed.map(g => g.id).join('、')}`);
			err.conflicts = failed.map(g => g.id);
			throw err;
		}
		validate(doc);
		// PlaneGCS 只报告整体自由度，不提供已固定参数的清单。
		// 在求解后的位置上做诊断，排除拖动时的临时约束。
		const fullyDefined = stats.dof === 0
			? [...Object.keys(doc.points), ...Object.keys(doc.entities)]
			: definedIds(doc, vars, rankOf(linearize(vars, groups, true)).fixed);
		return { ...stats, fullyDefined };
	}
	const parts = solverBatches(d);
	const supplements = [];
	const redundant = new Set();
	const partiallyRedundant = new Set();
	const fullyDefined = new Set(['O']);
	let dof = 0;
	let usedNative = false;
	function solvePart(part, grouped) {
		let stats = native(part, move);
		if (stats.unsupported) {
			// 仅对不受支持的连通分量进行补充求解。
			if (grouped) {
				const isolated = components(part);
				if (isolated.length > 1) {
					for (const component of isolated)solvePart(component, false);
					return;
				}
			}
			supplements.push(`${relationNames[stats.unsupported] ?? dimNames[stats.unsupported] ?? stats.unsupported} ${stats.constraint}`);
			const localMove = move && Object.fromEntries(Object.entries(move).filter(([id]) => part.points[id]));
			stats = solveNumerically(part, localMove);
		}
		else {
			usedNative = true;
			stats = verify(part, stats);
			if (part === d)
				return stats;
		}
		dof += stats.dof;
		for (const id of stats.redundant)redundant.add(id);
		for (const id of stats.partiallyRedundant || [])partiallyRedundant.add(id);
		for (const id of stats.fullyDefined)fullyDefined.add(id);
	}
	for (const part of parts) {
		const direct = solvePart(part, true);
		if (direct)
			return direct;
	}
	validate(d);
	const backend = supplements.length ? (usedNative ? '混合求解' : '补充求解') : 'PlaneGCS';
	return { backend, detail: [...new Set(supplements)].join('、'), dof, redundant: [...redundant], partiallyRedundant: [...partiallyRedundant], fullyDefined: [...fullyDefined] };
}

function solveNumerically(d, move) {
	let { vars, groups } = equations(d, move);
	let lambda = 0.0001;
	for (let pass = 0; pass < (move ? 2 : 1); pass++) {
		if (pass) {
			({ vars, groups } = equations(d, null));
			lambda = 0.00001;
		}
		const score = () => groups.reduce((s, g) => s + g.fn().reduce((sum, r) => sum + (r * g.weight) ** 2, 0), 0);
		for (let i = 0; i < 65; i++) {
			const cost = score();
			if (!Number.isFinite(cost))
				throw new Error('约束出现非法数值');
			if (cost < 1e-17)
				break;
			const rows = linearize(vars, groups);
			const old = vars.map(v => v.obj[v.key]);
			const step = stepCG(rows, vars.length, lambda);
			let max = 0;
			vars.forEach((v, j) => {
				v.obj[v.key] = old[j] + step[j];
				max = Math.max(max, Math.abs(step[j]));
			});
			const after = score();
			if (!(after < cost)) {
				vars.forEach((v, j) => {
					v.obj[v.key] = old[j];
				});
				lambda *= 8;
				if (lambda > 1e9)
					break;
			}
			else {
				lambda = Math.max(1e-10, lambda * 0.3);
				if (max < 1e-9)
					break;
			}
		}
	}
	const rows = linearize(vars, groups);
	const fail = [
		...new Set(rows.filter(r => Math.abs(r.error) > 3e-6 || !Number.isFinite(r.error)).map(r => r.id)),
	];
	if (fail.length) {
		const err = new Error(`约束冲突或无解：${fail.join('、')}`);
		err.conflicts = fail;
		throw err;
	}
	validate(d);
	const rank = rankOf(rows);
	return { dof: vars.length - rank.rank, redundant: rank.redundant, fullyDefined: definedIds(d, vars, rank.fixed) };
}

export {
	angleGeometry,
	applicable,
	components,
	createRelation,
	ctr,
	dimensionTypes,
	dimNames,
	ends,
	kind,
	makeDimension,
	measure,
	rad,
	radians,
	relationNames,
	setDimensionValue,
	size,
	smartDimensionType,
	solveModel,
	vector,
};
