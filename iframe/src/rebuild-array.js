import { applyDefinitionGroups, detectDefinitionGroups } from './definition-groups.js';
import { add, dir, dist, patternTransforms, polar, sub, TAU } from './geometry.js';
import { createRelation, setDimensionValue } from './solver.js';

const degree = Math.PI / 180;
const labels = { circular: '圆周阵列', linear: '线性阵列', equal: '同径孔组' };
function paramsOf(pattern, first, diameter, bound) {
	const params = { diameter };
	if (pattern && !bound)
		params.count = pattern.n;
	if (pattern?.kind === 'polar') {
		params.pitchDiameter = 2 * dist(pattern.center, first);
		params.angle = dir(sub(first, pattern.center)) / degree;
	}
	if (pattern?.kind === 'linear') {
		params.pitch = pattern.pitch;
		if (!pattern.axisRef)
			params.angle = pattern.angle / degree;
		if (pattern.two) {
			if (!bound)
				params.rows = pattern.n2;
			params.pitch2 = pattern.pitch2;
		}
	}
	return params;
}

function describe(d, kind, ids, pattern, bound = false) {
	const seed = d.entities[ids[0]];
	const count = pattern ? pattern.n * (pattern.two ? pattern.n2 : 1) : ids.length;
	return {
		id: `${kind}-${pattern?.id || seed.id}`,
		kind,
		ids,
		bound,
		title: `${labels[kind]} · ${count} 孔`,
		params: paramsOf(pattern, d.points[seed.p[0]], seed.r * 2, bound),
		pattern,
	};
}

// 原位编辑的填充图元在 PCB 中有固定标识，因此每个孔都要保留为独立实体。
// 各孔共用直径，孔心位置分别驱动。
function boundCircles(d) {
	return new Set((d.pcbEdits || []).filter(e => e.kind === 'slot' && e.members.length === 1
		&& d.entities[e.members[0]]?.kind === 'circle').map(e => e.members[0]));
}

// 阵列孔与独立安装孔可能使用相同钻孔直径。
// 只有完整一圈的所有孔都匹配时，才将该圈单独识别为阵列。
function separateRings(doc, group) {
	if (group.kind !== 'equal' || group.ids.length < 4)
		return [group];
	const centerOf = id => doc.points[doc.entities[id].p[0]];
	const centers = [doc.points.O];
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (const e of Object.values(doc.entities)) {
		if (e.construction || (e.layer || 'board') !== 'board')
			continue;
		for (const pid of e.p) {
			const p = doc.points[pid];
			minX = Math.min(minX, p.x);
			minY = Math.min(minY, p.y);
			maxX = Math.max(maxX, p.x);
			maxY = Math.max(maxY, p.y);
		}
	}
	if (Number.isFinite(minX))
		centers.push({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
	const hubs = Object.values(doc.entities).filter(e => e.kind === 'circle' && !e.construction && e.r * 2 > group.diameter).sort((a, b) => b.r - a.r).slice(0, 8);
	centers.push(...hubs.map(e => centerOf(e.id)));
	const remaining = new Set(group.ids);
	const found = [];
	for (const center of centers) {
		if (remaining.size < 3)
			break;
		const sorted = [...remaining].map(id => ({ id, r: dist(centerOf(id), center) })).sort((a, b) => a.r - b.r);
		for (let i = 0, j; i < sorted.length; i = j) {
			j = i + 1;
			while (j < sorted.length && sorted[j].r - sorted[i].r < 0.000002)
				j++;
			if (j - i < 3 || j - i === group.ids.length)
				continue;
			const [ring] = detectDefinitionGroups(doc, sorted.slice(i, j).map(e => e.id));
			if (ring?.kind === 'circular') {
				found.push(ring);
				for (const id of ring.ids)
					remaining.delete(id);
			}
		}
	}
	return found.length ? [...found, ...detectDefinitionGroups(doc, [...remaining])] : [group];
}

export function detectArrays(d, scope) {
	const result = [];
	const collect = (doc, ids, bound) => {
		for (const g of detectDefinitionGroups(doc, ids).flatMap(item => separateRings(doc, item)))
			result.push({ ...describe(d, g.kind, g.ids, g.pattern, bound), group: g });
	};
	collect(d, scope, false);
	const bound = boundCircles(d);
	if (bound.size > 1)
		collect({ ...d, pcbEdits: [] }, (scope || [...bound]).filter(id => bound.has(id)), true);
	return result;
}

export function rebuildArray(d, f) {
	const [seed, ...others] = f.ids;
	if (!f.bound) {
		const { patterns } = applyDefinitionGroups(d, [f.group]);
		return patterns[0] ? `${f.kind}-${patterns[0].id}` : f.id;
	}
	for (const id of others) {
		const relation = createRelation(d, 'equal', [seed, id]);
		relation.boundPattern = f.kind;
		relation.autoDefined = true;
	}
	if (f.pattern) {
		for (const id of f.ids) {
			const lock = createRelation(d, 'fix', [d.entities[id].p[0]]);
			lock.boundPattern = f.kind;
			lock.autoDefined = true;
		}
		const first = d.constraints.find(c => c.type === 'equal' && c.boundPattern && c.refs[0] === seed);
		first.layout = f.pattern;
	}
	return f.id;
}

export function listArrays(d) {
	const result = [];
	for (const k of d.patterns) {
		if (!['polar', 'linear'].includes(k.kind) || k.seeds.length !== 1 || k.skip?.length)
			continue;
		const seed = d.entities[k.seeds[0]];
		if (seed?.kind !== 'circle' || seed.construction || !['board', 'cutout'].includes(seed.layer || 'board'))
			continue;
		if (k.layer && !['board', 'cutout'].includes(k.layer))
			continue;
		if (k.kind === 'polar' && (k.stepMode || Math.abs(k.span - TAU) > 1e-7))
			continue;
		const pattern = k.centerRef ? { ...k, center: d.points[k.centerRef] } : k;
		if (k.kind === 'polar' && !pattern.center)
			continue;
		result.push(describe(d, k.kind === 'polar' ? 'circular' : 'linear', [seed.id], pattern));
	}
	const groups = new Map();
	for (const c of d.constraints) {
		if (c.type !== 'equal' || !c.autoDefined || c.dangling || c.reference || !c.refs.every(id => d.entities[id]?.kind === 'circle'))
			continue;
		const [first, next] = c.refs;
		if (!groups.has(first))
			groups.set(first, { ids: [first], bound: !!c.boundPattern });
		const group = groups.get(first);
		group.ids.push(next);
		if (c.layout)
			group.layout = c.layout;
	}
	const original = boundCircles(d);
	for (const { ids, bound, layout } of groups.values()) {
		if (bound && !ids.every(id => original.has(id)))
			continue;
		if (!bound && !d.constraints.some(c => c.groupDriver && c.refs[0] === ids[0] && c.type === 'diameter'))
			continue;
		if (layout && ids.length !== layout.n * (layout.two ? layout.n2 : 1))
			continue;
		const kind = !layout ? 'equal' : layout.kind === 'polar' ? 'circular' : 'linear';
		result.push(describe(d, kind, ids, layout, bound));
	}
	return result;
}

export function editArray(d, f, values) {
	const targets = { ...f.params, ...values };
	const seed = d.entities[f.ids[0]];
	const first = d.points[seed.p[0]];
	const k = f.bound ? f.pattern : d.patterns.find(p => p.id === f.pattern?.id);
	function drive(type, id, value) {
		const driver = d.constraints.find(c => c.dimension && !c.reference && c.type === type && c.refs[0] === id);
		if (driver) {
			if (driver.expression || driver.dangling || driver.internal)
				throw new Error('该尺寸由方程或其他关系驱动');
			setDimensionValue(d, driver, value);
		}
	}
	if (values.diameter !== undefined) {
		drive('diameter', seed.id, targets.diameter);
		for (const id of f.ids)
			d.entities[id].r = targets.diameter / 2;
	}
	if (!k)
		return;
	if (!f.bound) {
		k.n = targets.count;
		if (k.two)
			k.n2 = targets.rows;
	}
	if (k.kind === 'linear') {
		k.pitch = targets.pitch;
		if (!k.axisRef && values.angle !== undefined) {
			if (k.two && !k.axisRef2)
				k.angle2 += targets.angle * degree - k.angle;
			k.angle = targets.angle * degree;
		}
		if (k.two)
			k.pitch2 = targets.pitch2;
	}
	else if (values.pitchDiameter !== undefined || values.angle !== undefined) {
		const center = k.centerRef ? d.points[k.centerRef] : k.center;
		const angle = targets.angle * degree;
		const radius = targets.pitchDiameter / 2;
		if (seed.p[0] === 'O')
			throw new Error('阵列首孔与原点重合，无法移动');
		if (k.centerRef) {
			const guides = Object.values(d.entities).filter(e => e.construction && e.definitionGuide
				&& (e.layer || 'board') === (seed.layer || 'board') && e.p[0] === k.centerRef);
			for (const g of guides) {
				if (g.kind === 'line' && g.p[1] === seed.p[0])
					drive('orientation', g.id, angle);
				if (g.kind === 'circle' && d.constraints.some(c => c.type === 'coincident' && c.refs.includes(seed.p[0]) && c.refs.includes(g.id))) {
					drive('diameter', g.id, targets.pitchDiameter);
					g.r = radius;
				}
			}
		}
		Object.assign(first, add(center, polar(angle, radius)));
	}
	const placements = patternTransforms(k, d);
	if (f.bound) {
		for (const [i, id] of f.ids.entries()) {
			const pid = d.entities[id].p[0];
			const lock = d.constraints.find(c => c.type === 'fix' && c.boundPattern && c.refs[0] === pid);
			if (!lock)
				throw new Error('原位孔组的中心约束已解除');
			const position = placements[i].map(first);
			lock.fixed.pts[0] = position;
			Object.assign(d.points[pid], position);
		}
	}
}
