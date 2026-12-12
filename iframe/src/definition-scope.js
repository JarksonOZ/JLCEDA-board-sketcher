import { chains, curvePieces, dist, intersections, nearestPiece } from './geometry.js';
import { inspectRings, loopInfo, physicalBox } from './topology.js';

// Match the endpoint tolerance used by chains() for PCB contours.
const tolerance = 0.00003;

function touches(a, b) {
	if (intersections(a, b).length)
		return true;
	if (a.k === 'C' && b.k === 'C')
		return dist(a.c, b.c) <= tolerance && Math.abs(a.r - b.r) <= tolerance;
	return (a.k !== 'C' && [a.a, a.b].some(p => dist(p, nearestPiece(b, p)) <= tolerance))
		|| (b.k !== 'C' && [b.a, b.b].some(p => dist(p, nearestPiece(a, p)) <= tolerance));
}

function selectedLoop(d, selected) {
	const seed = d.entities[selected[0]];
	const groups = new Map();
	for (const e of Object.values(d.entities)) {
		if (e.construction || (e.layer || 'board') !== (seed.layer || 'board'))
			continue;
		const parts = curvePieces(d, e, 0.004).map(p => ({ ...p, owner: e.id }));
		if (parts.length)
			groups.set(e.id, { parts, ends: parts[0].k === 'C' ? [] : [parts[0].a, parts.at(-1).b] });
	}
	if (!groups.has(seed.id))
		throw new Error('请选择闭合轮廓上的非构造边');

	// Isolate this component before checking closure. Unrelated open chains and
	// branches elsewhere in the sketch must not invalidate the selected loop.
	const members = new Set([seed.id]);
	for (const id of members) {
		const { ends } = groups.get(id);
		for (const [other, group] of groups) {
			if (!members.has(other) && group.ends.some(q => ends.some(p => dist(p, q) <= tolerance)))
				members.add(other);
		}
	}
	if (selected.some(id => !members.has(id)))
		throw new Error('请选择同一闭合轮廓上的边');
	const rings = chains([...members].flatMap(id => groups.get(id).parts), true);
	if (rings.length !== 1)
		throw new Error('请选择单个闭合轮廓');
	inspectRings(rings);
	const { box } = loopInfo(rings[0]);
	// Mid-edge junctions and branches on circles do not share chain endpoints.
	for (const [id, group] of groups) {
		if (members.has(id))
			continue;
		for (const p of group.parts) {
			const b = physicalBox(p);
			if (b.minX > box.maxX + tolerance || b.maxX < box.minX - tolerance
				|| b.minY > box.maxY + tolerance || b.maxY < box.minY - tolerance) {
				continue;
			}
			if (rings[0].some(q => touches(p, q)))
				throw new Error('所选轮廓与其他边相交、相切或分叉');
		}
	}
	return [...members];
}

export function definitionScope(d, scope, selection, health) {
	if (scope === 'all')
		return Object.keys(d.entities);
	if (scope === 'under') {
		const defined = new Set(health.fullyDefined);
		return Object.keys(d.entities).filter(id => !defined.has(id));
	}
	const selected = [...new Set(selection)].filter(id => d.entities[id]);
	if (!selected.length)
		throw new Error('请先选择草图实体，不能仅选择定义点');
	if (scope === 'selection')
		return selected;
	if (scope === 'loop')
		return selectedLoop(d, selected);
	throw new Error('未知的完全定义范围');
}
