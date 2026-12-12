import { drawEntity, erase, prune, transform } from './commands.js';
import { add, chains, circle3, curvePieces, dir, dist, entity, entityPoints, mix, nearLine, outlines, point, polar, rule, sub, xy } from './geometry.js';
import { applicable, createRelation, dimensionTypes, measure } from './solver.js';
import { outlineText } from './text-layout.js';

export function detachGeometry(d, id, onlyPoint) {
	const e = d.entities[id];
	if (!e)
		throw new Error('请先选择待分离的实体');
	const other = new Set(Object.values(d.entities).filter(q => q.id !== id).flatMap(entityPoints));
	const remap = new Map();
	for (const pid of e.p) {
		if ((!onlyPoint || onlyPoint === pid) && other.has(pid))
			remap.set(pid, point(d, d.points[pid]));
	}
	e.p = e.p.map(pid => remap.get(pid) ?? pid);
	return remap;
}

export function independentMove(d, ids, delta, duplicate = false) {
	if (!ids.length)
		throw new Error('请先选择要移动的实体');
	const oldPoints = ids.flatMap(id => entityPoints(d.entities[id]));
	const selected = new Set([...ids, ...oldPoints]);
	const outside = new Set(Object.values(d.entities).filter(e => !ids.includes(e.id)).flatMap(entityPoints));
	const incoming = d.constraints.filter(c => c.refs.some(id => selected.has(id))
		&& (!c.refs.every(id => selected.has(id)) || c.refs.some(id => outside.has(id) || id === 'O') || c.sketchReference));
	if (!duplicate) {
		if (incoming.some(c => c.sketchReference))
			throw new Error('先解除跨草图关联，或选择复制');
		for (const pid of new Set(oldPoints.filter(id => outside.has(id) || id === 'O'))) {
			const next = point(d, d.points[pid]);
			for (const id of ids)
				d.entities[id].p = d.entities[id].p.map(p => p === pid ? next : p);
		}
		const removed = new Set(incoming.map(c => c.id));
		d.constraints = d.constraints.filter(c => !removed.has(c.id));
		for (const c of d.constraints) {
			if (c.type === 'fix' && c.refs.every(id => selected.has(id)))
				c.fixed.pts = c.fixed.pts.map(p => add(p, delta));
		}
	}
	const result = transform(d, ids, p => add(p, delta), { duplicate });
	return duplicate ? [...result.entities.values()] : ids;
}

export function relocateSketch(d, origin, shift, turn) {
	const map = (p) => {
		const v = sub(p, origin);
		return add(shift, add(origin, polar(dir(v) + turn, Math.hypot(v.x, v.y))));
	};
	const ids = Object.keys(d.entities);
	if (!ids.length)
		throw new Error('当前草图为空');
	const translatedOrigin = map(d.points.O);
	if (dist(translatedOrigin, d.points.O) > 1e-8) {
		const original = point(d, d.points.O);
		for (const e of Object.values(d.entities))
			e.p = e.p.map(pid => pid === 'O' ? original : pid);
		for (const c of d.constraints)
			c.refs = c.refs.map(id => id === 'O' ? original : id);
		if (Object.values(d.entities).some(e => e.p.includes(original)) || d.constraints.some(c => c.refs.includes(original)))
			rule(d, 'fix', [original], { fixed: { pts: [translatedOrigin] } });
	}
	for (const c of d.constraints) {
		if (c.sketchReference)
			throw new Error('移动整张草图前须解除跨草图关联');
		if (c.type === 'fix' && c.fixed.pts[0] !== translatedOrigin)
			c.fixed.pts = c.fixed.pts.map(map);
		if (['horizontal', 'vertical'].includes(c.type) && Math.abs(turn) > 1e-8 && !c.alignMidpoint) {
			c.direction = turn + (c.type === 'vertical' ? Math.PI / 2 : 0);
			c.type = 'axisAlignment';
		}
		else if (c.type === 'axisAlignment') {
			c.direction += turn;
		}
	}
	const points = Object.keys(d.points).filter(id => id !== 'O');
	transform(d, [...ids, ...points], map, { preserve: true });
	for (const c of d.constraints.filter(c => c.dimension && !c.dangling && !c.reference)) {
		if (['angle', 'orientation', 'hdist', 'vdist'].includes(c.type))
			c.value = measure(d, c);
	}
	for (const k of d.patterns) {
		if (k.center)
			k.center = map(k.center);
		if (k.kind === 'linear') {
			if (!k.axisRef)
				k.angle += turn;
			if (!k.axisRef2 && k.two)
				k.angle2 += turn;
		}
	}
	for (const g of d.groups || [])
		g.base = map(g.base);
	for (const p of d.pictures || []) {
		const q = map(p);
		Object.assign(p, q, { angle: p.angle + turn });
	}
	return ids;
}

function endpoints(e) {
	if (['line', 'spline'].includes(e.kind))
		return [e.p[0], e.p.at(-1)];
	if (e.kind === 'arc')
		return [e.p[1], e.p[2]];
	if (e.kind === 'conic')
		return [e.p[0], e.p[2]];
	return [];
}

export function replaceGeometry(d, oldId, replacement, keepOld) {
	const old = d.entities[oldId];
	const source = d.entities[replacement];
	if (!old || !source || old === source)
		throw new Error('依次选择要替换的实体和新实体');
	if (d.constraints.some(c => c.sketchReference && c.refs.some(id => [oldId, replacement].includes(id))))
		throw new Error('先解除待替换实体的草图关联');
	const a = endpoints(old);
	const b = endpoints(source);
	const pointMap = new Map();
	if (a.length && b.length) {
		const delta = (i, j) => dist(d.points[a[i]], d.points[b[j]]);
		if (delta(0, 1) + delta(1, 0) < delta(0, 0) + delta(1, 1))
			b.reverse();
		a.forEach((pid, i) => pointMap.set(pid, b[i]));
	}
	if (a.length === 0 && b.length === 0)
		pointMap.set(old.p[0], source.p[0]);
	const retained = Object.values(d.entities).filter(e => ![oldId, replacement].includes(e.id));
	for (const e of retained)
		e.p = e.p.map(id => pointMap.get(id) ?? id);
	const rev = { ...source, id: oldId, layer: old.layer || 'board', construction: false };
	const last = new Map(d.constraints.filter(c => c.dimension && !c.dangling).map(c => [c.id, measure(d, c)]));
	d.entities[oldId] = rev;
	delete d.entities[replacement];
	if (keepOld)
		d.entities[replacement] = { ...old, id: replacement, p: old.p.map(pid => point(d, d.points[pid])), construction: true };
	for (const c of d.constraints) {
		c.refs = c.refs.map(id => id === replacement ? oldId : pointMap.get(id) ?? id);
		if (c.dimension && !c.internal && !dimensionTypes(d, c.refs).includes(c.type)) {
			c.dangling = true;
			c.lastValue = last.get(c.id) ?? c.value;
		}
	}
	d.constraints = d.constraints.filter(c => new Set(c.refs).size === c.refs.length);
	for (const k of [...d.patterns, ...(d.groups || [])])
		k.seeds = [...new Set(k.seeds.map(id => id === replacement ? oldId : id))];
	for (const e of Object.values(d.entities)) {
		if (e.textStyle?.path?.includes(replacement))
			e.textStyle.path = e.textStyle.path.map(id => id === replacement ? oldId : id);
	}
	prune(d);
	return oldId;
}

export function makeGroup(d, ids, kind, name, base) {
	const existing = (d.groups ||= []);
	if (!ids.length)
		throw new Error('请先选择草图实体');
	if (existing.some(g => g.kind === kind && g.seeds.some(id => ids.includes(id))))
		throw new Error('同一实体已经属于此类组合，请先解散原组合');
	if (kind === 'path') {
		const parts = ids.flatMap(id => curvePieces(d, d.entities[id]));
		if (!parts.length || chains(parts).length !== 1 || ids.some(id => !curvePieces(d, d.entities[id]).length))
			throw new Error('路径必须是一条首尾相接且无分叉的连续链');
	}
	const group = { id: `g${++d.seq}`, kind, name: name.trim() || (kind === 'block' ? '草图块' : '路径'), seeds: ids.slice(), base };
	existing.push(group);
	return group;
}

export function insertBlock(d, source, target, angle, scale) {
	if (!source || source.kind !== 'block' || !(scale > 0))
		throw new Error('请选择草图块，并输入正比例');
	const ids = [...transform(d, source.seeds, (p) => {
		const q = sub(p, source.base);
		return add(target, polar(dir(q) + angle, Math.hypot(q.x, q.y) * scale));
	}, { duplicate: true, scale }).entities.values()];
	makeGroup(d, ids, 'block', source.name, target);
	return ids;
}

export function repairDimension(d, constraint) {
	const ids = [...Object.keys(d.entities), ...Object.keys(d.points)];
	const refPosition = id => d.points[d.entities[id]?.p[0] || id];
	const existing = constraint.refs.map((id, i) => {
		if (refPosition(id))
			return [id];
		const snap = constraint.snap?.[i];
		const candidates = snap ? ids.filter(k => (d.entities[k]?.kind || 'pointRef') === snap.kind).sort((a, b) => dist(refPosition(a), snap.p) - dist(refPosition(b), snap.p)) : ids;
		return candidates.slice(0, 80);
	});
	if (constraint.refs.length > 2)
		throw new Error('组合尺寸须重新选择完整路径');
	const anchor = constraint.anchor || xy(0, 0);
	const matches = [];
	for (const a of existing[0]) {
		for (const b of existing[1] || [null]) {
			if (a === b)
				continue;
			const refs = b ? [a, b] : [a];
			if (!dimensionTypes(d, refs).includes(constraint.type))
				continue;
			const trial = { ...constraint, refs };
			const gap = Math.abs(measure(d, trial) - (constraint.lastValue ?? constraint.value));
			const p = d.points[d.entities[a]?.p[0] || a];
			const q = b ? d.points[d.entities[b]?.p[0] || b] : p;
			matches.push({ refs, score: gap + dist(mix(p, q, 0.5), anchor) * 0.02 });
		}
	}
	matches.sort((a, b) => a.score - b.score);
	if (!matches.length || (matches[1] && matches[1].score - matches[0].score < 1e-6))
		throw new Error('无法唯一匹配尺寸引用，请手动选择');
	return matches[0].refs;
}

export function repairRelation(d, id) {
	const c = d.repairQueue?.find(c => c.id === id);
	if (!c)
		throw new Error('关系已修复或删除');
	const refs = c.refs.map((ref, i) => {
		if (d.points[ref] || d.entities[ref])
			return ref;
		const snap = c.snap[i];
		if (!snap?.p)
			throw new Error('未保存旧引用位置');
		const pool = snap.kind === 'pointRef'
			? Object.entries(d.points)
			: Object.values(d.entities).filter(e => e.kind === snap.kind).map(e => [e.id, d.points[e.p[0]]]);
		const choices = pool.map(([id, p]) => [id, dist(p, snap.p)]).sort((a, b) => a[1] - b[1]);
		if (!choices.length || (choices[1] && Math.abs(choices[0][1] - choices[1][1]) < 1e-6))
			throw new Error('无法唯一匹配关系引用，可改用「忽略」移除该项');
		return choices[0][0];
	});
	// Derived relations (rectangle centre pairs, guide midpoints…) cannot be rebuilt through
	// applicable(), so restore the original constraint with the resolved references instead.
	const relation = applicable(d, refs).some(option => option.type === c.type)
		? createRelation(d, c.type, refs)
		: restoreRelation(d, c, refs);
	d.repairQueue = d.repairQueue.filter(c => c.id !== id);
	return relation;
}
function restoreRelation(d, source, refs) {
	const restored = { ...source, refs, dangling: false };
	delete restored.snap;
	delete restored.lastValue;
	d.constraints.push(restored);
	return restored;
}

export function dissolveGeometry(d, ids) {
	const scene = outlines(d, true);
	const results = [];
	const pool = new Map();
	const getPoint = (p) => {
		const key = `${Math.round(p.x * 1e7)}:${Math.round(p.y * 1e7)}`;
		if (!pool.has(key))
			pool.set(key, point(d, p));
		return pool.get(key);
	};
	for (const id of ids) {
		const groups = scene.filter(group => group.id === id);
		for (const group of groups) {
			const e = group.e;
			const opts = { layer: e.layer || 'board', construction: e.construction };
			const pieces = e.kind !== 'text'
				? group.pieces
				: outlineText(d, group).flat(1).flatMap(ring =>
						ring.map((a, i) => ({ k: 'L', a, b: ring[(i + 1) % ring.length] })).filter(p => dist(p.a, p.b) > 1e-7));
			for (const p of pieces) {
				if (p.k === 'C')
					results.push(entity(d, 'circle', [getPoint(p.c)], { ...opts, r: p.r }));
				else if (p.k === 'A')
					results.push(entity(d, 'arc', [getPoint(p.c), getPoint(p.a), getPoint(p.b)], { ...opts, cw: p.sw < 0 }));
				else
					results.push(entity(d, 'line', [getPoint(p.a), getPoint(p.b)], opts));
			}
		}
		if (results.length > 8000)
			throw new Error('解散后的实体数量超出上限');
	}
	if (!results.length)
		throw new Error('请选择文字轮廓、偏移或阵列');
	erase(d, ids);
	return results;
}

export function shadeContours(d) {
	const pieces = outlines(d).flatMap(g => g.pieces.map(p => ({ ...p, owner: g.id })));
	try {
		return chains(pieces).filter(parts => parts[0].k === 'C' || dist(parts[0].a, parts.at(-1).b) < 0.00003);
	}
	catch {
		// Branched components can still contain stand-alone closed entities.
		return outlines(d).map(g => g.pieces.map(p => ({ ...p, owner: g.id }))).filter(parts => parts.length && (parts[0].k === 'C' || dist(parts[0].a, parts.at(-1).b) < 0.00003));
	}
}

export function sketchStroke(d, samples, mode, tolerance, opts) {
	if (samples.length < 2)
		return drawEntity(d, 'point', 0, samples, opts);
	const first = samples[0];
	const last = samples.at(-1);
	const drift = Math.max(...samples.map(p => dist(p, nearLine(p, first, last))));
	if (dist(first, last) > tolerance && (mode === 'line' || (mode === 'auto' && drift <= tolerance)))
		return drawEntity(d, 'line', 0, [first, last], opts);
	const center = xy((Math.max(...samples.map(p => p.x)) + Math.min(...samples.map(p => p.x))) / 2, (Math.max(...samples.map(p => p.y)) + Math.min(...samples.map(p => p.y))) / 2);
	const r = samples.reduce((sum, p) => sum + dist(p, center), 0) / samples.length;
	const closed = dist(first, last) <= Math.max(tolerance * 2, r * 0.2);
	if (r > tolerance && closed && (mode === 'circle' || mode === 'auto')) {
		if (mode === 'circle' || samples.every(p => Math.abs(dist(p, center) - r) < Math.max(tolerance, r * 0.09)))
			return drawEntity(d, 'circle', 0, [center, add(center, xy(r, 0))], opts);
		const [minX, maxX, minY, maxY] = [Math.min(...samples.map(p => p.x)), Math.max(...samples.map(p => p.x)), Math.min(...samples.map(p => p.y)), Math.max(...samples.map(p => p.y))];
		const w = maxX - minX;
		const h = maxY - minY;
		if (w > tolerance && h > tolerance && samples.every(p => Math.min(p.x - minX, maxX - p.x, p.y - minY, maxY - p.y) <= Math.max(tolerance, Math.min(w, h) * 0.1)))
			return drawEntity(d, 'rect', 0, [xy(minX, minY), xy(maxX, maxY)], opts);
		if (w > tolerance && h > tolerance && samples.every(p => Math.abs(Math.hypot((p.x - center.x) / (w / 2), (p.y - center.y) / (h / 2)) - 1) < 0.15)) {
			const a = w > h ? xy(w / 2, 0) : xy(0, h / 2);
			const b = w > h ? xy(0, h / 2) : xy(-w / 2, 0);
			return drawEntity(d, 'ellipse', 0, [center, add(center, a), add(center, b)], opts);
		}
	}
	const middle = samples[Math.floor(samples.length / 2)];
	if (!closed && samples.length > 3 && (mode === 'arc' || mode === 'auto')) {
		try {
			const c = circle3(first, middle, last);
			const r = dist(first, c);
			if (mode === 'arc' || (r < dist(first, last) * 3 && samples.every(p => Math.abs(dist(p, c) - r) <= tolerance)))
				return drawEntity(d, 'arc', 1, [first, middle, last], opts);
		}
		catch (error) {
			if (mode === 'arc')
				throw error;
		}
	}
	if (['circle', 'arc'].includes(mode))
		throw new Error('笔迹未能识别为所选曲线');
	const simplify = (ps) => {
		let error = 0;
		let index = 0;
		for (let i = 1; i < ps.length - 1; i++) {
			const gap = dist(ps[i], nearLine(ps[i], ps[0], ps.at(-1)));
			if (gap > error) {
				error = gap;
				index = i;
			}
		}
		return error > tolerance ? [...simplify(ps.slice(0, index + 1)).slice(0, -1), ...simplify(ps.slice(index))] : [ps[0], ps.at(-1)];
	};
	const points = simplify(samples);
	if (mode === 'polyline')
		return points.slice(1).flatMap((p, i) => drawEntity(d, 'line', 0, [points[i], p], opts));
	if (points.length > 80)
		throw new Error('笔迹过于复杂，请分成数笔绘制');
	return drawEntity(d, 'spline', 0, points, { ...opts, construction: mode === 'guide' || opts.construction });
}
