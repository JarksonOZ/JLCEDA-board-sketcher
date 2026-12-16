import { add, cross, dist, dot, entityPoints, EPS, mul, perp, rule, sub, sweep, unit } from './geometry.js';
import { sheetId } from './sheets.js';
import { createRelation } from './solver.js';

// 读取 PCB 与组装轮廓时使用相同的间隙阈值来合并端点。
const joinTolerance = 0.00003;

// PCB 解码时已合并相连端点。遇到间隙、分叉、共用圆心或其他图层的独立轮廓时，
// 不再推断额外的连接点。
function indexSketch(d) {
	const owners = new Map();
	const blocked = new Set(['O']);
	const drivers = new Map();
	const tangents = new Map();
	for (const e of Object.values(d.entities)) {
		for (const id of entityPoints(e)) {
			if (!owners.has(id))
				owners.set(id, []);
			owners.get(id).push(e);
		}
		if (e.construction || e.mirrorPeer || !['board', 'cutout'].includes(e.layer || 'board'))
			blocked.add(e.id);
		for (const id of e.textStyle?.path || [])
			blocked.add(id);
	}
	for (const item of [...d.patterns, ...(d.groups || [])]) {
		for (const id of [...item.seeds, item.centerRef, item.axisRef, item.axisRef2])
			blocked.add(id);
	}
	for (const edit of d.pcbEdits || []) {
		for (const id of edit.members)
			blocked.add(id);
	}
	for (const sheet of d.otherSheets || []) {
		for (const c of sheet.constraints) {
			if (c.sketchReference?.sheet === sheetId(d))
				blocked.add(c.sketchReference.entity);
		}
	}
	for (const c of d.constraints) {
		if (c.reference)
			continue;
		const [a, b] = c.refs;
		// 草图原生圆角已带有该驱动尺寸和两处相切关系。
		// 保留用户手动指定的半径、公式、长度和固定点。
		if (!c.dangling && c.internal && c.dimension && c.type === 'radius' && !c.expression && !drivers.has(a)) {
			drivers.set(a, c);
			continue;
		}
		if (!c.dangling && c.type === 'tangent' && d.entities[a]?.kind === 'line' && d.entities[b]?.kind === 'arc') {
			if (!tangents.has(b))
				tangents.set(b, []);
			tangents.get(b).push(a);
			continue;
		}
		if (['horizontal', 'vertical', 'orientation', 'parallel', 'perpendicular', 'collinear'].includes(c.type)
			&& c.refs.every(id => d.entities[id]?.kind === 'line')) {
			continue;
		}
		for (const id of c.refs)
			blocked.add(id);
	}
	return { owners, blocked, drivers, tangents };
}

function describe(d, arc, index, rebuilt) {
	const { owners, blocked, drivers, tangents } = index;
	if (arc?.kind !== 'arc' || drivers.has(arc.id) !== rebuilt || blocked.has(arc.id) || arc.p.some(id => blocked.has(id)))
		return;
	const [center, start, end] = arc.p;
	if (owners.get(center).length !== 1 || owners.get(start).length !== 2 || owners.get(end).length !== 2)
		return;
	const lines = [start, end].map(id => owners.get(id).find(e => e !== arc));
	if (lines[0] === lines[1] || lines.some(e => e?.kind !== 'line' || blocked.has(e.id) || (e.layer || 'board') !== (arc.layer || 'board')))
		return;
	const joined = tangents.get(arc.id) || [];
	if (joined.some(id => !lines.some(e => e.id === id)) || (rebuilt && !lines.every(e => joined.includes(e.id))))
		return;

	const [c, a, b] = arc.p.map(id => d.points[id]);
	const radius = dist(a, c);
	const span = Math.abs(sweep(a, b, c, arc.cw));
	if (!(radius > EPS && span > 1e-5 && span < Math.PI - 1e-5))
		return;
	const far = lines.map((e, i) => d.points[e.p.find(id => id !== arc.p[i + 1])]);
	if (!far[0] || !far[1] || dist(far[0], a) <= EPS || dist(far[1], b) <= EPS)
		return;
	const u = unit(sub(far[0], a));
	const v = unit(sub(far[1], b));
	// 用有向法线排除反折到支撑线的圆弧。
	// 两个切点都要考虑 PCB 导出时保留五位小数（mil）的舍入误差。
	const signed = arc.cw ? -radius : radius;
	const tolerance = Math.min(0.000005, radius * 0.0001);
	if (dist(add(a, mul(perp(u), -signed)), c) > tolerance || dist(add(b, mul(perp(v), signed)), c) > tolerance
		|| Math.abs(cross(u, v)) < 1e-5) {
		return;
	}
	const feature = {
		kind: 'fillet',
		id: `fillet-${arc.id}`,
		ids: [arc.id, ...lines.map(e => e.id)],
		title: `圆角 ${arc.id.slice(1)}`,
		params: { radius },
	};
	return { feature, arc, joined, driver: drivers.get(arc.id), a, b, u, v, far };
}

function fillets(d, rebuilt) {
	const index = indexSketch(d);
	return Object.values(d.entities).map(e => describe(d, e, index, rebuilt)?.feature).filter(Boolean);
}
export const detectFillets = d => fillets(d, false);
export const listFillets = d => fillets(d, true);

function current(d, feature, rebuilt) {
	const found = describe(d, d.entities[feature.ids[0]], indexSketch(d), rebuilt);
	if (!found || found.feature.id !== feature.id || found.feature.ids.some((id, i) => feature.ids[i] !== id))
		throw new Error('圆角或相邻边已改变，请重新识别并检查约束');
	return found;
}

export function rebuildFillet(d, feature) {
	const { arc, joined, feature: actual } = current(d, feature, false);
	for (const id of actual.ids.slice(1)) {
		if (!joined.includes(id))
			createRelation(d, 'tangent', [id, arc.id]).autoDefined = true;
	}
	rule(d, 'radius', [arc.id], { internal: true, dimension: true, value: actual.params.radius, autoDefined: true });
}

export function editFillet(d, feature, values) {
	const { arc, driver, a, b, u, v, far } = current(d, feature, true);
	const { radius } = values;
	if (!Number.isFinite(radius) || radius <= EPS || Object.keys(values).some(k => k !== 'radius'))
		throw new Error('请指定有效的正圆角半径');
	// 延长两条支撑线求出原始尖角。
	// 只移动共用切点和圆心，两条线的远端保持不变。
	const q = add(a, mul(u, cross(sub(b, a), v) / cross(u, v)));
	const angle = Math.atan2(Math.abs(cross(u, v)), dot(u, v));
	const offset = radius / Math.tan(angle / 2);
	if (!(offset + joinTolerance < Math.min(dot(sub(far[0], q), u), dot(sub(far[1], q), v))))
		throw new Error('圆角半径超出相邻直线的可用长度');
	const first = add(q, mul(u, offset));
	const second = add(q, mul(v, offset));
	if (dist(first, second) <= joinTolerance)
		throw new Error('圆角过小，两个切点重合');
	const center = add(first, mul(perp(u), arc.cw ? radius : -radius));
	for (const [i, p] of [center, first, second].entries())
		Object.assign(d.points[arc.p[i]], p);
	driver.value = radius;
}
