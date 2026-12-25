import { detectDefinitionGroups } from './definition-groups.js';
import { entity, entityPoints, EPS, point, rule, xy } from './geometry.js';
import { sheetId } from './sheets.js';
import { createRelation, makeDimension } from './solver.js';

// PCB 坐标已经历过一次从 mm 到 mil 再转回 mm 的换算。
const tolerance = 1e-6;
const other = k => k === 'x' ? 'y' : 'x';
const axisField = k => k === 'x' ? 'axisX' : 'axisY';
const position = (k, u, v) => k === 'x' ? xy(u, v) : xy(v, u);
const edge = (a, b) => a < b ? `${a}/${b}` : `${b}/${a}`;

function rows(items, coordinate) {
	const groups = [];
	for (const item of [...items].sort((a, b) => coordinate(a) - coordinate(b))) {
		const row = groups.at(-1);
		if (!row || coordinate(item) - coordinate(row[0]) > tolerance)
			groups.push([item]);
		else
			row.push(item);
	}
	return groups;
}

function feature(d, ids, k, pairs, driver) {
	const ordered = [...ids].sort();
	const e = d.entities[ordered[0]];
	const hole = e.kind === 'circle';
	const [a, b] = driver.map(id => d.points[id][k]);
	const params = { [axisField(k)]: (a + b) / 2, spacing: b - a };
	if (hole)
		params.diameter = e.r * 2;
	const type = hole ? '孔' : ids.length === 2 ? '直线' : '轮廓';
	return {
		kind: 'symmetry',
		id: `symmetry-${!hole && k === 'y' ? 'y-' : ''}${ordered[0]}`,
		ids: ordered,
		title: `${k === 'x' ? '左右' : '上下'}对称${type}`,
		layer: e.layer || 'board',
		params,
		k,
		pairs,
		driver,
	};
}

// 镜像变换后，所有顶点和边都必须与原图形重合。
// 这样才能排除只有包围盒对称的轮廓。
function mirroredLines(d, ids, k) {
	const lines = ids.map(id => d.entities[id]);
	const vertices = [...new Set(lines.flatMap(e => e.p))];
	const coord = id => d.points[id][k];
	const ordered = vertices.sort((a, b) => coord(a) - coord(b));
	const total = coord(ordered[0]) + coord(ordered.at(-1));
	const mirror = new Map();
	const pairs = [];
	for (const row of rows(ordered, id => d.points[id][other(k)])) {
		for (let i = 0; i < row.length / 2; i++) {
			const a = row[i];
			const b = row.at(-1 - i);
			if (Math.abs(coord(a) + coord(b) - total) > tolerance || (a !== b && coord(b) - coord(a) <= tolerance))
				return;
			mirror.set(a, b);
			mirror.set(b, a);
			pairs.push([a, b]);
		}
	}
	const edges = new Set(lines.map(e => edge(...e.p)));
	if (edges.size !== lines.length || lines.some(e => !edges.has(edge(...e.p.map(id => mirror.get(id))))))
		return;
	if (lines.length === 2 && lines[0].p.includes(mirror.get(lines[0].p[0])))
		return;
	const driver = [ordered[0], mirror.get(ordered[0])];
	if (coord(driver[1]) - coord(driver[0]) > tolerance)
		return feature(d, ids, k, pairs, driver);
}

// 只给未受约束的完整连通图形添加对称关系。
// 若其中有圆弧、共用的构造点或已有尺寸，则跳过整个轮廓。
function freeLines(d) {
	const busy = new Set(['O', ...d.constraints.flatMap(c => c.pcbInferred && c.refs.every(id => d.entities[id]?.kind === 'line') ? [] : c.refs)]);
	for (const binding of d.pcbEdits || [])
		binding.members.forEach(id => busy.add(id));
	for (const g of [...d.patterns, ...(d.groups || [])]) {
		for (const id of [...g.seeds, g.axisRef, g.axisRef2, g.centerRef])
			busy.add(id);
	}
	for (const sheet of d.otherSheets || []) {
		for (const c of sheet.constraints) {
			if (c.sketchReference?.sheet === sheetId(d))
				busy.add(c.sketchReference.entity);
		}
	}
	const vertices = new Map();
	const pending = new Set();
	for (const e of Object.values(d.entities)) {
		for (const id of e.textStyle?.path || [])
			busy.add(id);
		if (e.kind !== 'line' || e.construction || !['board', 'cutout'].includes(e.layer || 'board')) {
			entityPoints(e).forEach(id => busy.add(id));
			continue;
		}
		pending.add(e.id);
		for (const id of e.p) {
			if (!vertices.has(id))
				vertices.set(id, []);
			vertices.get(id).push(e.id);
		}
	}
	const loops = [];
	const singles = [];
	for (const id of pending) {
		const layer = d.entities[id].layer || 'board';
		const connected = new Set([id]);
		let free = true;
		let closed = true;
		for (const member of connected) {
			pending.delete(member);
			const line = d.entities[member];
			if (busy.has(member) || (line.layer || 'board') !== layer)
				free = false;
			for (const pid of line.p) {
				if (busy.has(pid))
					free = false;
				const touching = vertices.get(pid);
				if (touching.length !== 2)
					closed = false;
				touching.forEach(item => connected.add(item));
			}
		}
		if (free && connected.size === 1)
			singles.push(id);
		else if (free && closed && connected.size >= 3)
			loops.push([...connected]);
	}
	return { loops, singles };
}

export function detectSymmetries(d, scope) {
	const result = [];
	const used = new Set();
	const { loops, singles } = freeLines(d);
	const selected = scope && new Set(scope);
	const allowed = id => !selected || selected.has(id);
	for (const ids of loops) {
		if (!ids.every(allowed))
			continue;
		for (const k of ['x', 'y']) {
			const found = mirroredLines(d, ids, k);
			if (found)
				result.push(found);
		}
	}
	// 孔阵列应作为整体处理，避免列出互不相关的多对孔。
	const holes = detectDefinitionGroups(d, scope).filter(g => g.kind === 'equal');
	// 由单个圆构成的原位挖槽仍对应 PCB 上的同一个原生图元。
	const slots = (d.pcbEdits || []).filter(e => e.kind === 'slot' && e.key === 'cutout' && e.members.length === 1);
	const bound = slots.map(e => e.members[0]).filter(id => allowed(id) && d.entities[id]?.layer === 'cutout');
	if (bound.length >= 2)
		holes.push(...detectDefinitionGroups({ ...d, pcbEdits: [] }, bound).filter(g => g.kind === 'equal'));
	for (const k of ['x', 'y']) {
		const cross = id => d.points[id][other(k)];
		for (const g of holes) {
			for (const row of rows(g.ids, id => cross(d.entities[id].p[0]))) {
				if (row.length !== 2 || row.some(id => used.has(id)))
					continue;
				const pair = row.map(id => d.entities[id].p[0]).sort((a, b) => d.points[a][k] - d.points[b][k]);
				const found = feature(d, row, k, [pair], pair);
				if (found.params.spacing > g.diameter + tolerance) {
					result.push(found);
					row.forEach(id => used.add(id));
				}
			}
		}
		const midpoint = id => d.entities[id].p.reduce((sum, pid) => sum + cross(pid) / 2, 0);
		for (const row of rows(singles.filter(allowed), midpoint)) {
			if (row.length !== 2 || row.some(id => used.has(id)) || d.entities[row[0]].layer !== d.entities[row[1]].layer)
				continue;
			const found = mirroredLines(d, row, k);
			if (found) {
				result.push(found);
				row.forEach(id => used.add(id));
			}
		}
	}
	return result;
}

function addDimension(d, type, refs, anchor, parameter) {
	const c = makeDimension(d, type, refs, anchor);
	rule(d, type, refs, { ...c, groupDriver: true, symmetryDriver: parameter, autoDefined: true });
}

export function rebuildSymmetry(d, candidate) {
	// 同一批次重建其他孔对后，即使剩余同径孔恰好构成规则阵列，
	// 也要保留先前选定的配对。
	const found = detectSymmetries(d, candidate.ids).find(g => g.id === candidate.id);
	if (!found || found.k !== candidate.k || found.ids.join() !== candidate.ids.join())
		throw new Error('对称对象已变化，请重新识别');
	const { k, ids, params, layer, pairs, driver } = found;
	// 由对称关系接管轮廓方向，避免同一水平或竖直条件被重复求解。
	d.constraints = d.constraints.filter(c => !c.pcbInferred || !c.refs.every(ref => ids.includes(ref)));
	const axis = params[axisField(k)];
	const cross = pairs.flat().map(id => d.points[id][other(k)]);
	const padding = (params.diameter || 0) / 2 + 3;
	const low = position(k, axis, Math.min(...cross) - padding);
	const high = position(k, axis, Math.max(...cross) + padding);
	const guide = entity(d, 'line', [point(d, low), point(d, high)], {
		layer,
		construction: true,
		definitionGuide: true,
		symmetryAxis: true,
		symmetrySize: ids.length,
	});
	const link = (type, refs) => Object.assign(createRelation(d, type, refs), { autoDefined: true, symmetryMember: true });
	link('fix', [guide]);
	if (params.diameter) {
		link('symmetric', [...ids, guide]);
		const p = d.points[d.entities[ids[0]].p[0]];
		addDimension(d, 'diameter', [ids[0]], xy(p.x + padding, p.y - padding), 'diameter');
	}
	else {
		for (const [a, b] of pairs) {
			if (a === b)
				link('coincident', [a, guide]);
			else
				link('symmetric', [a, b, guide]);
		}
		// 当边界两端共用最外侧坐标时，
		// 直接修改间距尺寸也要保持两端对齐。
		for (const [a] of pairs) {
			if (a !== driver[0] && Math.abs(d.points[a][k] - d.points[driver[0]][k]) <= EPS)
				link(k === 'x' ? 'vertical' : 'horizontal', [driver[0], a]);
		}
	}
	addDimension(d, k === 'x' ? 'hdist' : 'vdist', driver, high, 'spacing');
	return found.id;
}

// 按当前引用确定归属。复制对称轴和相关几何时，剪贴板会重映射这些关系，
// 因此保存的实体 ID 可能已失效。
export function listSymmetries(d) {
	const result = [];
	const entities = Object.values(d.entities);
	const constraints = d.constraints.filter(c => !c.dangling && !c.reference);
	for (const axis of entities.filter(e => e.kind === 'line' && e.construction && e.symmetryAxis)) {
		const active = constraints.filter(c => c.symmetryMember && c.refs.at(-1) === axis.id);
		const fixed = active.find(c => c.type === 'fix');
		const mirror = active.filter(c => c.type === 'symmetric');
		if (!fixed || !mirror.length)
			continue;
		const hole = d.entities[mirror[0].refs[0]]?.kind === 'circle';
		const pairs = mirror.map(c => c.refs.slice(0, 2).map(id => hole ? d.entities[id].p[0] : id));
		for (const c of active.filter(c => c.type === 'coincident'))
			pairs.push([c.refs[0], c.refs[0]]);
		const points = new Set(pairs.flat());
		const ids = hole ? mirror[0].refs.slice(0, 2) : entities.filter(e => e.kind === 'line' && !e.construction && e.p.every(pid => points.has(pid))).map(e => e.id);
		// 手动拆分或部分删除轮廓后，保留其余约束的作用，
		// 避免将剩余边重新识别为更小的对称特征。
		if (ids.length !== axis.symmetrySize || !['board', 'cutout'].includes(axis.layer)
			|| ids.some(id => d.entities[id].construction || (d.entities[id].layer || 'board') !== axis.layer)) {
			continue;
		}
		const spacing = constraints.find(c => c.symmetryDriver === 'spacing' && c.refs.every(id => points.has(id)));
		const diameter = hole && constraints.find(c => c.symmetryDriver === 'diameter' && ids.includes(c.refs[0]));
		if (!spacing || (hole && !diameter) || spacing.expression || diameter?.expression)
			continue;
		const k = spacing.type === 'hdist' ? 'x' : 'y';
		if (Math.abs(d.points[axis.p[0]][k] - d.points[axis.p[1]][k]) > tolerance)
			continue;
		const driver = [...spacing.refs].sort((a, b) => d.points[a][k] - d.points[b][k]);
		const item = feature(d, ids, k, pairs, driver);
		item.ids.push(axis.id);
		result.push({ ...item, guide: axis.id, fixed: fixed.id, spacing: spacing.id, diameter: diameter?.id });
	}
	return result;
}

export function editSymmetry(d, candidate, values) {
	const item = listSymmetries(d).find(g => g.id === candidate.id);
	if (!item)
		throw new Error('对称关系或驱动尺寸已变化，请重新识别');
	const { k, params, guide, pairs } = item;
	const updated = { ...params, ...values };
	if (Object.keys(values).some(key => !Object.hasOwn(params, key)) || !Object.values(updated).every(Number.isFinite))
		throw new Error('对称参数无效');
	if (updated.spacing <= EPS || (item.diameter && (updated.diameter <= 2 * EPS || updated.spacing <= updated.diameter + tolerance)))
		throw new Error('对称间距须大于零，圆孔中心距须大于孔径');
	const axis = axisField(k);
	const constraints = new Map(d.constraints.map(c => [c.id, c]));
	const offset = updated[axis] - params[axis];
	const scale = updated.spacing / params.spacing;
	for (const pid of new Set(pairs.flat())) {
		const p = d.points[pid];
		p[k] = updated[axis] + scale * (p[k] - params[axis]);
	}
	for (const pid of d.entities[guide].p)
		d.points[pid][k] += offset;
	const lock = constraints.get(item.fixed);
	lock.fixed.pts = d.entities[guide].p.map(id => ({ ...d.points[id] }));
	const spacing = constraints.get(item.spacing);
	spacing.value = updated.spacing;
	spacing.anchor[k] += offset;
	if (item.diameter) {
		const diameter = constraints.get(item.diameter);
		diameter.value = updated.diameter;
		for (const id of item.ids.slice(0, 2))
			d.entities[id].r = updated.diameter / 2;
		diameter.anchor[k] += d.points[d.entities[diameter.refs[0]].p[0]][k] < updated[axis]
			? offset - (updated.spacing - params.spacing) / 2
			: offset + (updated.spacing - params.spacing) / 2;
	}
}
