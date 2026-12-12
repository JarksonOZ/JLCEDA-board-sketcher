import { add, cross, dir, dist, dot, entityPoints, norm, numberInput, polar, rule, sub, sweep, TAU, unit, units, wrap, xy } from './geometry.js';
import { applySketchPrecision, fixedSketchDecimal } from './precision.js';

function parallelogram(d, selected) {
	if (selected.rectangleGuide)
		return null;
	const links = new Map();
	for (const e of Object.values(d.entities)) {
		if (e.kind !== 'line' || e.rectangleGuide || e.construction !== selected.construction || (e.layer || 'board') !== (selected.layer || 'board'))
			continue;
		for (const id of e.p) {
			const edges = links.get(id) || [];
			edges.push(e);
			links.set(id, edges);
		}
	}
	const edges = [selected];
	const ids = [...selected.p];
	while (edges.length < 4) {
		const end = ids.at(-1);
		const list = links.get(end);
		const next = list?.length === 2 && list.find(e => !edges.includes(e));
		if (!next)
			return null;
		edges.push(next);
		ids.push(next.p.find(id => id !== end));
	}
	if (ids.at(-1) !== ids[0] || new Set(ids.slice(0, 4)).size !== 4)
		return null;
	const first = edges.reduce((best, e, i) => Number(e.id.slice(1)) < Number(edges[best].id.slice(1)) ? i : best, 0);
	const order = [...ids.slice(first, 4), ...ids.slice(0, first)];
	const [a, b, c, e] = order.map(id => d.points[id]);
	const u = sub(b, a);
	const v = sub(e, a);
	return norm(sub(sub(c, e), u)) < 0.00005 && norm(sub(sub(c, b), v)) < 0.00005
		? { order, edges, rect: Math.abs(dot(unit(u), unit(v))) < 1e-6 }
		: null;
}

export function geometryParameters(d, e) {
	const [a, b, c] = e.p.map(id => d.points[id]);
	const field = (key, label, value, type = 'length') => ({ key, label, value, type });
	const pos = (p, name) => [field('x', `${name} X`, p.x), field('y', `${name} Y`, p.y)];
	const angle = (key, label, value) => field(key, `${label} °`, value, 'angle');
	const heading = value => angle('angle', '方向角', value);
	const radius = value => field('radius', '半径 R', value);
	const sweepField = value => angle('span', '扫掠角', value);
	if (e.kind === 'line') {
		const profile = parallelogram(d, e);
		if (profile) {
			const [o, p, , q] = profile.order.map(id => d.points[id]);
			const u = sub(p, o);
			const v = sub(q, o);
			const turn = Math.atan2(cross(u, v), dot(u, v));
			return { ...profile, title: profile.rect ? '矩形参数' : '平行四边形参数', fields: [
				...pos(o, '基准角点'),
				field('length', profile.rect ? '宽度' : '第一边长', norm(u)),
				field('width', profile.rect ? '高度' : '第二边长', norm(v)),
				heading(dir(u)),
				...(profile.rect ? [] : [angle('turn', '带符号夹角', turn)]),
			] };
		}
		return { title: '直线参数', fields: [...pos(a, '起点'), field('length', '长度', dist(a, b)), heading(dir(sub(b, a)))] };
	}
	if (e.kind === 'circle')
		return { title: '圆参数', fields: [...pos(a, '圆心'), radius(e.r), field('diameter', '直径 Ø', 2 * e.r)] };
	if (e.kind === 'arc' || e.kind === 'arcslot') {
		const start = dir(sub(b, a));
		const span = sweep(b, c, a, e.cw);
		const fields = [...pos(a, '圆心'), radius(dist(a, b)), angle('start', '起点角', start), sweepField(span)];
		if (e.kind === 'arcslot')
			fields.push(field('width', '槽宽', 2 * e.r));
		return { title: e.kind === 'arc' ? '圆弧参数' : '圆弧槽参数', fields, summary: '扫掠角为正时逆时针，为负时顺时针。' };
	}
	if (e.kind === 'ellipse' || e.kind === 'ellipseArc') {
		const fields = [...pos(a, '中心'), field('a', '长半轴 a', dist(a, b)), field('b', '短半轴 b', e.r), field('ratio', '短长轴比 b/a', e.r / dist(a, b), 'ratio'), heading(dir(sub(b, a)))];
		if (e.kind === 'ellipseArc')
			fields.push(angle('start', '起始参数角', e.t0), sweepField(e.span));
		return { title: e.kind === 'ellipse' ? '椭圆参数' : '椭圆弧参数', fields, summary: 'b/a = 0.5 时，短半轴是长半轴的一半。轴长为 2a 和 2b。' };
	}
	if (e.kind === 'slot') {
		const distance = dist(a, b);
		return { title: '直槽参数', fields: [...pos(a, '起端圆心'), field('length', '圆心距', distance), field('overall', '总长', distance + 2 * e.r), field('width', '槽宽', 2 * e.r), heading(dir(sub(b, a)))] };
	}
	if (e.kind === 'polygon') {
		const r = dist(a, b);
		return { title: '正多边形参数', fields: [...pos(a, '中心'), field('sides', '边数', e.n, 'count'), field('radius', '外接圆半径', r), field('inner', '内切圆半径', r * Math.cos(Math.PI / e.n), 'inner'), heading(dir(sub(b, a)))] };
	}
	if (e.kind === 'parabola') {
		return { title: '抛物线参数', fields: [...pos(a, '顶点'), field('length', '焦距', dist(a, b)), heading(dir(sub(b, a))), field('lo', '起参数', e.domainStart, 'ratio'), field('hi', '终参数', e.domainEnd, 'ratio')] };
	}
	if (e.kind === 'conic') {
		return { title: '圆锥曲线参数', fields: [...pos(a, '起点'), field('ex', '终点 X', c.x), field('ey', '终点 Y', c.y), field('tx', '切线交点 X', b.x), field('ty', '切线交点 Y', b.y), field('rho', '形状参数 ρ', e.rho, 'ratio')], summary: 'ρ 小于 0.5 为椭圆型，等于 0.5 为抛物型，大于 0.5 为双曲型。' };
	}
	if (e.kind === 'spline') {
		const splinePoints = entityPoints(e);
		return { title: e.style === 'control' ? '样条控制点' : '样条通过点', fields: splinePoints.flatMap((id, i) => {
			const name = i < e.p.length ? `点 ${i + 1}` : `切线柄 ${i - e.p.length + 1}`;
			return [field(`px${i}`, `${name} X`, d.points[id].x), field(`py${i}`, `${name} Y`, d.points[id].y)];
		}) };
	}
	return null;
}
export function parameterDisplay(value, unitName, type = 'length', places = null) {
	const n = type === 'length' || type === 'inner' ? value / units[unitName] : type === 'angle' ? value * 180 / Math.PI : value;
	return places != null && ['length', 'inner', 'angle'].includes(type) ? fixedSketchDecimal(n, places) : Number(n.toPrecision(13)).toString();
}

export function readParameter(value, unitName, type, places = null) {
	if (type === 'count' || type === 'ratio') {
		if (!String(value).trim() || !Number.isFinite(Number(value)))
			throw new Error('请输入有效数字');
		return Number(value);
	}
	return applySketchPrecision(numberInput(value, unitName, type === 'angle'), unitName, type ?? 'length', places);
}

function requirePositive(value, label) {
	if (!(value > 1e-7))
		throw new Error(`${label}须大于零`);
	return value;
}
function arcSpan(value, closed = false) {
	const limit = Math.abs(value);
	if (limit < 1e-7 || (closed ? limit > TAU + 1e-10 : limit >= TAU - 1e-7))
		throw new Error(closed ? '扫掠角须大于 0° 且不超过 360°' : '扫掠角的绝对值须大于 0° 且小于 360°');
	return value;
}
export function exactEllipse(read, partial) {
	const center = xy(read('x'), read('y'));
	const a = requirePositive(read('a'), '长半轴 a');
	const b = requirePositive(read('b'), '短半轴 b');
	if (b > a)
		throw new Error('短半轴 b 须小于或等于长半轴 a');
	return {
		points: [center, add(center, polar(read('angle'), a))],
		r: b,
		t0: partial ? wrap(read('start')) : 0,
		span: partial ? arcSpan(read('span'), true) : TAU,
	};
}

export function applyGeometryParameters(d, id, values, solve, places = null) {
	const e = d.entities[id];
	const spec = e && geometryParameters(d, e);
	if (!spec)
		throw new Error('该实体没有可编辑参数');
	const ids = spec.edges?.map(e => e.id) || [id];
	if (d.constraints.some(c => c.sketchReference && ids.includes(c.refs[0])))
		throw new Error('请先解除该实体的草图关联');
	const m = Object.fromEntries(spec.fields.map(f => [f.key, values[f.key] === undefined ? f.value : readParameter(values[f.key], d.unit, f.type, places)]));
	if (values.diameter !== undefined)
		m.radius = m.diameter / 2;
	if (values.ratio !== undefined)
		m.b = m.a * m.ratio;
	if (values.inner !== undefined)
		m.radius = m.inner / Math.cos(Math.PI / m.sides);
	if (values.overall !== undefined)
		m.length = m.overall - m.width;
	let points;
	const at = xy(m.x, m.y);
	if (spec.order) {
		const first = polar(m.angle, requirePositive(m.length, '第一边长'));
		const signedRight = cross(sub(d.points[spec.order[1]], d.points[spec.order[0]]), sub(d.points[spec.order[3]], d.points[spec.order[0]]));
		const turn = spec.rect ? Math.sign(signedRight) * Math.PI / 2 : m.turn;
		if (Math.abs(Math.sin(turn)) < 1e-7)
			throw new Error('两边夹角须使四边形保持非退化');
		const second = polar(m.angle + turn, requirePositive(m.width, '第二边长'));
		points = [at, add(at, first), add(add(at, first), second), add(at, second)];
	}
	else if (e.kind === 'ellipse' || e.kind === 'ellipseArc') {
		const exact = exactEllipse(k => m[k], e.kind === 'ellipseArc');
		points = exact.points;
		Object.assign(e, { r: exact.r, t0: exact.t0, span: exact.span });
	}
	else if (e.kind === 'arc' || e.kind === 'arcslot') {
		const r = requirePositive(m.radius, '半径 R');
		const span = arcSpan(m.span);
		points = [at, add(at, polar(m.start, r)), add(at, polar(m.start + span, r))];
		e.cw = span < 0;
		if (e.kind === 'arcslot') {
			e.r = requirePositive(m.width, '槽宽') / 2;
			if (e.r >= r)
				throw new Error('槽宽须小于中心线直径');
		}
	}
	else if (e.kind === 'circle') {
		points = [at];
		e.r = requirePositive(m.radius, '半径 R');
	}
	else if (e.kind === 'parabola') {
		if (!(m.hi > m.lo))
			throw new Error('终参数须大于起参数');
		points = [at, add(at, polar(m.angle, requirePositive(m.length, '焦距')))];
		Object.assign(e, { domainStart: m.lo, domainEnd: m.hi });
	}
	else if (e.kind === 'conic') {
		if (!(m.rho > 0 && m.rho < 1))
			throw new Error('圆锥曲线须满足 0 < ρ < 1');
		points = [at, xy(m.tx, m.ty), xy(m.ex, m.ey)];
		e.rho = m.rho;
	}
	else if (e.kind === 'spline') {
		points = entityPoints(e).map((_, i) => xy(m[`px${i}`], m[`py${i}`]));
	}
	else {
		if (e.kind === 'polygon') {
			if (!Number.isInteger(m.sides) || m.sides < 3 || m.sides > 40)
				throw new Error('多边形边数为 3 至 40');
			e.n = m.sides;
		}
		if (e.kind === 'slot')
			e.r = requirePositive(m.width, '槽宽') / 2;
		points = [at, add(at, polar(m.angle, requirePositive(m.length ?? m.radius, '长度或半径')))];
	}
	const pids = spec.order || entityPoints(e);
	for (const [i, pid] of pids.entries()) {
		if (pid !== 'O')
			d.points[pid] = points[i];
		else if (dist(points[i], d.points.O) > 1e-7)
			throw new Error('该点与草图原点重合，原点位置固定');
	}
	if (e.kind === 'line') {
		const adjusted = d.constraints.filter((c) => {
			if (!c.inferred || c.refs.length !== 1 || !ids.includes(c.refs[0]) || !['horizontal', 'vertical'].includes(c.type))
				return false;
			const [p, q] = d.entities[c.refs[0]].p.map(pid => d.points[pid]);
			return Math.abs(c.type === 'horizontal' ? p.y - q.y : p.x - q.x) > 1e-6;
		});
		if (adjusted.length) {
			d.constraints = d.constraints.filter(c => !adjusted.includes(c));
			if (spec.rect) {
				rule(d, 'parallel', [ids[0], ids[2]], { inferred: true });
				rule(d, 'parallel', [ids[1], ids[3]], { inferred: true });
				rule(d, 'perpendicular', [ids[0], ids[1]], { inferred: true });
			}
		}
	}
	const constraints = d.constraints.length;
	for (const [i, pid] of pids.entries()) {
		if (pid !== 'O')
			rule(d, 'fix', [pid], { internal: true, fixed: { pts: [points[i]] } });
	}
	if (e.r !== undefined)
		rule(d, 'parameterValue', [id], { internal: true, value: e.r });
	if (e.kind === 'conic')
		rule(d, 'conicRho', [id], { internal: true, dimension: true, value: e.rho });
	solve(d);
	d.constraints.length = constraints;
}
