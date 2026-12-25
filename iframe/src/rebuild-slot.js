import { add, chains, curvePieces, dir, dist, edgeAt, entityPoints, EPS, mix, point, polar, reverse, sub, sweep, wrap, xy } from './geometry.js';
import { inPlaceOutputs } from './pcb-layers.js';
import { sheetId } from './sheets.js';

const degree = Math.PI / 180;
// 兼容直槽端点舍入到 0.0001 mil 的路径，校验两侧端点和半圆中点。
const layerOf = e => e.layer || 'board';
const supported = e => !e.construction && ['board', 'cutout'].includes(layerOf(e));

export function slotFeature(kind, ids, layer, points, r, cw) {
	const [a, b, c] = points;
	const { x: cx, y: cy } = c ? a : mix(a, b, 0.5);
	const angle = dir(sub(b, a)) / degree;
	const width = 2 * r;
	const params = c
		? { width, radius: dist(a, b), cx, cy, angle, sweep: sweep(b, c, a, cw) / degree }
		: { width, length: dist(a, b) + width, cx, cy, angle };
	return { id: `${kind}-${ids[0]}`, kind, title: `${c ? '圆弧槽' : '直槽'} ${ids[0].slice(1)}`, layer, ids, params };
}

function slotShape({ width, length, radius, cx, cy, angle, sweep: span }) {
	if (!(width > 2 * EPS))
		throw new Error('槽宽必须大于零');
	const center = xy(cx, cy);
	const r = width / 2;
	const start = angle * degree;
	if (length !== undefined) {
		if (length - width <= EPS)
			throw new Error('直槽总长须大于槽宽');
		const half = polar(start, (length - width) / 2);
		return { points: [sub(center, half), add(center, half)], r };
	}
	if (radius - r <= EPS)
		throw new Error('槽宽须小于圆弧槽中心线直径');
	const turn = Math.abs(span);
	if (!turn || turn >= 360 || 2 * radius * Math.sin(turn * degree / 2) <= (turn > 180 ? width : 0) + EPS)
		throw new Error('圆弧槽扫角须在 0° 至 360° 之间，且两个端帽不能相交');
	return { points: [center, add(center, polar(start, radius)), add(center, polar(start + span * degree, radius))], r, cw: span < 0 };
}

function recognize(ring, layer) {
	const line = ring.findIndex(p => p.k === 'L');
	const straight = line !== -1;
	// 以槽的侧边为路径起点，避开端部半圆。
	// 圆弧槽外侧边的半径总是大于其余三段圆弧的半径。
	const start = straight ? line : ring.reduce((i, p, j) => dist(p.c, p.a) > dist(ring[i].c, ring[i].a) ? j : i, 0);
	let path = ring.slice(start).concat(ring.slice(0, start));
	if (path[1].k !== 'A' || path[3].k !== 'A' || path[0].k !== path[2].k)
		return;
	if (straight && path[1].sw > 0)
		path = [path[0], path[3], path[2], path[1]].map(reverse);
	const [side, end, opposite, begin] = path;
	const r = (dist(begin.a, begin.b) + dist(end.a, end.b)) / 4;
	const points = [begin.c, end.c];
	if (!straight)
		points.unshift(mix(side.c, opposite.c, 0.5));
	const f = slotFeature(straight ? 'slot' : 'arcslot', path.map(p => p.owner), layer, points, r, side.sw < 0);
	// 对于很短的槽，按两端圆心确定方向会放大 PCB 坐标的舍入误差。
	// 用跨度更长的端部直径估算方向更准确。
	if (dist(begin.c, end.c) < 2 * r) {
		const first = dir(sub(side.a, opposite.b));
		const last = dir(sub(side.b, opposite.a));
		const span = side.sw || 0;
		const start = first + wrap(last - first - span) / 2;
		f.params.angle = (straight ? wrap(start - Math.PI / 2) : start) / degree;
		if (!straight) {
			const mid = polar(start + span / 2, f.params.radius * Math.cos(span / 2));
			const center = sub(mix(begin.c, end.c, 0.5), mid);
			f.params.cx = center.x;
			f.params.cy = center.y;
		}
	}
	// 核对实际输出的原生实体形状，包括两个端部半圆的绕行方向。
	// 两端内凹的矩形槽同样有两条直边和两个半圆，
	// 仅按边的类型和数量无法区分。
	let shape;
	try {
		shape = slotShape(f.params);
	}
	catch { return; }
	const pieces = curvePieces({ points: shape.points }, { ...shape, kind: f.kind, p: shape.points.map((_, i) => i) });
	const tolerance = straight ? 0.000005 : 1e-6;
	if (pieces.every((p, i) => dist(p.a, path[i].a) <= tolerance && dist(p.b, path[i].b) <= tolerance
		&& (p.k === 'L' || dist(edgeAt(p, 0.5), edgeAt(path[i], 0.5)) <= tolerance))) {
		return f;
	}
}

// 导入的槽轮廓可以在槽内共用端点，但将要移除的图元和点
// 不能被其他特征或草图引用。
function dependencies(d) {
	const busy = new Set();
	const owners = new Map();
	const bindings = new Map();
	const inferred = new Map();
	for (const e of Object.values(d.entities)) {
		for (const pid of entityPoints(e)) {
			if (!owners.has(pid))
				owners.set(pid, []);
			owners.get(pid).push(e.id);
		}
		for (const id of e.textStyle?.path || [])
			busy.add(id);
		if (e.mirrorPeer) {
			busy.add(e.id);
			busy.add(e.mirrorPeer);
		}
	}
	for (const c of [...d.constraints, ...(d.repairQueue || [])]) {
		if (c.pcbInferred) {
			for (const id of c.refs) {
				if (!inferred.has(id))
					inferred.set(id, []);
				inferred.get(id).push(...c.refs);
			}
			continue;
		}
		for (const ref of c.refs)
			busy.add(ref);
	}
	for (const group of [...d.patterns, ...(d.groups || [])]) {
		for (const id of [...group.seeds, group.centerRef, group.axisRef, group.axisRef2])
			busy.add(id);
	}
	for (const sheet of d.otherSheets || []) {
		for (const c of sheet.constraints) {
			if (c.sketchReference?.sheet === sheetId(d))
				busy.add(c.sketchReference.entity);
		}
	}
	for (const binding of d.pcbEdits || []) {
		for (const id of binding.members) {
			if (bindings.has(id))
				busy.add(id);
			bindings.set(id, binding);
		}
	}
	return (ids) => {
		// 只允许由原生槽替代内部推断关系，不得断开与槽外图元的关联。
		if (ids.some(id => inferred.get(id)?.some(other => !ids.includes(other))))
			return false;
		const edit = bindings.get(ids[0]);
		if (edit && (edit.kind !== 'slot' || edit.key !== 'cutout' || edit.layer !== 12 || edit.members.length !== ids.length))
			return false;
		return ids.every((id) => {
			const e = d.entities[id];
			if (busy.has(id) || bindings.get(id) !== edit || (e.layer === 'cutout' && e.source && !edit))
				return false;
			return e.p.every(pid => pid === 'O' ? ids.length === 1 : !busy.has(pid) && owners.get(pid).every(other => ids.includes(other)));
		});
	};
}

export function detectSlots(d, members) {
	// 批量转换时只重新核对当前特征的原始边。
	// 检查这些边的外部引用时，仍须在整张草图中查找。
	const relevant = Object.values(d.entities).filter(e => supported(e) && ['line', 'arc'].includes(e.kind) && (!members || members.includes(e.id)));
	if (relevant.length < 4 || !relevant.some(e => e.kind === 'arc'))
		return [];
	const safe = dependencies(d);
	const result = [];
	for (const layer of ['board', 'cutout']) {
		const edges = relevant.filter(e => layerOf(e) === layer).map(e => ({ ...curvePieces(d, e)[0], owner: e.id }));
		let paths;
		try {
			paths = chains(edges);
		}
		catch {
			// 存在分叉或重复边时，无法唯一确定要替换的轮廓。
			continue;
		}
		for (const path of paths) {
			if (path.length !== 4 || !safe(path.map(p => p.owner)))
				continue;
			const slot = recognize(path, layer);
			if (slot)
				result.push(slot);
		}
	}
	return result;
}

export function listSlots(d) {
	const slots = Object.values(d.entities).filter(e => ['slot', 'arcslot'].includes(e.kind) && supported(e));
	if (!slots.length)
		return [];
	const safe = dependencies(d);
	return slots.filter(e => safe([e.id])).map(e => slotFeature(e.kind, [e.id], layerOf(e), e.p.map(id => d.points[id]), e.r, e.cw));
}

export function rebuildSlot(d, feature) {
	const f = detectSlots(d, feature.ids).find(c => c.id === feature.id);
	if (!f)
		throw new Error('槽孔轮廓或关联已变化，请重新识别');
	const shape = slotShape(f.params);
	const id = f.ids[0];
	const edit = d.pcbEdits?.find(b => b.members.includes(id));
	// 更换路径起点或反转绕行方向都不会改变 PCB 上的图形。
	// 仅当旧路径尚未修改时，才同步调整用于比较的基准数据。
	const output = () => inPlaceOutputs({ ...d, pcbEdits: [edit] })[0].source;
	const unchanged = edit && JSON.stringify(output()) === JSON.stringify(edit.baseline);
	const first = d.entities[id];
	d.constraints = d.constraints.filter(c => !c.pcbInferred || !c.refs.every(ref => f.ids.includes(ref)));
	for (const key of f.ids) {
		for (const pid of d.entities[key].p)
			delete d.points[pid];
		delete d.entities[key];
	}
	const e = { ...first, kind: f.kind, p: shape.points.map(p => point(d, p)), r: shape.r };
	if (f.kind === 'arcslot')
		e.cw = shape.cw;
	d.entities[id] = e;
	if (edit) {
		edit.members = [id];
		if (unchanged)
			edit.baseline = output();
	}
}

export function editSlot(d, feature, values) {
	const f = listSlots(d).find(c => c.id === feature.id);
	if (!f)
		throw new Error('槽孔已变化或已有约束，请重新识别');
	if (!values || !Object.keys(values).length || Object.entries(values).some(([k, v]) => !Object.hasOwn(f.params, k) || !Number.isFinite(v)))
		throw new Error('请提供有效的槽孔参数');
	const e = d.entities[f.ids[0]];
	setSlotGeometry(d, e, { ...f.params, ...values });
}

export function setSlotGeometry(d, e, params) {
	const shape = slotShape(params);
	for (const [i, p] of shape.points.entries()) {
		if (e.p[i] === 'O' && dist(p, d.points.O) > EPS)
			throw new Error('槽孔定义点位于原点，不能移动');
		if (![p.x, p.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e7))
			throw new Error('槽孔超出草图坐标范围');
	}
	e.r = shape.r;
	if (e.kind === 'arcslot')
		e.cw = shape.cw;
	for (const [i, pid] of e.p.entries()) {
		if (pid !== 'O')
			d.points[pid] = shape.points[i];
	}
}
