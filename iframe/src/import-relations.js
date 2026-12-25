import { inferredRelations } from './auto-relations.js';
import { problems } from './constraint-review.js';
import { blank, copy, cross, dist, dot, EPS, mul, perp, sub, unit } from './geometry.js';
import { components, createRelation, solveModel } from './solver.js';

// 由连接点向图元内部的单位切向，排除在同一侧折返的两条边。
function direction(d, e, end) {
	const p = d.points[end];
	if (e.kind === 'line')
		return unit(sub(d.points[e.p[0] === end ? e.p[1] : e.p[0]], p));
	const tangent = perp(unit(sub(p, d.points[e.p[0]])));
	return (end === e.p[1]) !== !!e.cw ? tangent : mul(tangent, -1);
}

function candidates(d, group) {
	// 独立圆弧若共用弦，先关联圆弧，再让其他圆与它们同心。
	const ids = group.sort((a, b) => Number(b.kind === 'arc') - Number(a.kind === 'arc')).map(e => e.id);
	const relations = ['horizontal', 'vertical', 'concentric'];
	// 原点附近的图形仍可平移。只有用户明确给定的基准尺寸才能定位。
	const list = [...inferredRelations(d, ids, null, { relations })];
	const aligned = new Set(list.filter(c => c.refs.length === 1).map(c => c.refs[0]));
	const ends = new Map();
	for (const e of group) {
		if (e.kind === 'circle')
			continue;
		for (const id of e.p.slice(-2)) {
			if (!ends.has(id))
				ends.set(id, []);
			ends.get(id).push(e);
		}
	}
	// 只遍历真实共享的端点。交叉、三岔、不同图层和独立丝印之间不猜连接。
	for (const [end, adjacent] of ends) {
		if (adjacent.length !== 2 || adjacent[0] === adjacent[1])
			continue;
		const [a, b] = adjacent;
		const u = direction(d, a, end);
		const v = direction(d, b, end);
		if (a.kind === 'line' && b.kind === 'line') {
			if (!(aligned.has(a.id) && aligned.has(b.id)) && Math.abs(dot(u, v)) < 1e-10)
				list.push({ type: 'perpendicular', refs: [a.id, b.id] });
			continue;
		}
		if (a.kind === 'arc' && b.kind === 'arc' && dist(d.points[a.p[0]], d.points[b.p[0]]) <= EPS)
			continue;
		if (dot(u, v) < 0 && Math.abs(cross(u, v)) <= EPS)
			list.push({ type: 'tangent', refs: [a.id, b.id] });
	}
	return list;
}

// ids 只含本轮新建的板框和原位编辑实体。隔离已有草图及只读参考层。
export function inferPCBRelations(doc, ids, native) {
	const before = doc.constraints.length;
	const busy = new Set(doc.constraints.flatMap(c => c.refs));
	const layers = new Map();
	for (const id of new Set(ids)) {
		const e = doc.entities[id];
		if (!e || e.construction || !['line', 'circle', 'arc'].includes(e.kind) || busy.has(id) || e.p.some(p => busy.has(p)))
			continue;
		const key = e.layer === 'keepout' ? e.pcbLayerId ?? 12 : e.layer || 'board';
		if (!layers.has(key))
			layers.set(key, []);
		layers.get(key).push(e);
	}
	for (const group of layers.values()) {
		const list = candidates(doc, group);
		if (!list.length)
			continue;
		// 新导入的边不与已有对象共用点，只需拷贝会参与求解的图元。
		const part = blank();
		part.seq = doc.seq;
		for (const id of new Set(list.flatMap(c => c.refs))) {
			const e = doc.entities[id];
			part.entities[id] = e;
			for (const p of e.p)
				part.points[p] = doc.points[p];
		}
		for (const { type, refs } of list)
			Object.assign(createRelation(part, type, refs), { inferred: true, pcbInferred: true });

		// 先整组检查。闭环中可能重复表达了一个方向，只剔除求解器指出的冗余项。
		// 无解、偏移或仍有冗余时保留原几何，不能让推断阻止读取。
		for (let pass = 0; pass < 2 && part.constraints.length; pass++) {
			const trial = copy(part);
			let health;
			try {
				health = solveModel(trial, null, native);
			}
			catch { break; }
			const redundant = new Set(problems(health));
			if (redundant.size) {
				part.constraints = part.constraints.filter(c => !redundant.has(c.id));
				continue;
			}
			if (health.dof < 0)
				break;
			// PCB 坐标舍入可能只让个别孔槽偏移。复用整层试算，按共享点和约束
			// 剔除发生偏移的整个连通分量，保留同层其他独立图形的关系。
			const moved = block => Object.entries(block.points).some(([id, p]) => dist(p, trial.points[id]) > EPS)
				|| Object.values(block.entities).some(e => e.kind === 'circle' && Math.abs(e.r - trial.entities[e.id].r) > EPS);
			if (moved(part)) {
				const unsafe = new Set(components(part).filter(moved).flatMap(block => block.constraints));
				part.constraints = part.constraints.filter(c => !unsafe.has(c));
				if (!part.constraints.length)
					break;
			}
			doc.seq = part.seq;
			doc.constraints.push(...part.constraints);
			break;
		}
	}
	return doc.constraints.length - before;
}
