import { add, curvePieces, dir, dist, dot, entityPoints, EPS, mix, mul, perp, polar, sub, sweep, unit, xy } from './geometry.js';
import { physicalBox } from './topology.js';

// The caller tries each driver on a copy. Passing false to next() releases the
// label position for a candidate rejected by the solver.
export function* definitionDimensions(d, entityIds, datum = 'O', offset = 1) {
	const entities = [...new Set(entityIds)].map(id => d.entities[id]).filter(Boolean);
	const centers = entities.filter(e => ['circle', 'arc', 'arcslot', 'ellipse', 'ellipseArc', 'polygon'].includes(e.kind));
	const points = new Set([...centers.map(e => e.p[0]), ...entities.flatMap(entityPoints)]);
	if (!points.size)
		return;
	const occupied = d.constraints.filter(c => c.anchor && !c.dangling).map(c => c.anchor);
	const xs = [...points].map(id => d.points[id].x);
	const ys = [...points].map(id => d.points[id].y);
	const lo = xy(Math.min(...xs), Math.min(...ys));
	const hi = xy(Math.max(...xs), Math.max(...ys));
	// A center or a pair of endpoints does not describe a round feature's
	// extent. Keep coordinate labels clear of the actual profile.
	for (const e of entities) {
		if (!['circle', 'arc', 'arcslot', 'slot', 'polygon', 'ellipse', 'ellipseArc'].includes(e.kind))
			continue;
		for (const part of curvePieces(d, e, Math.max(0.008, offset / 10))) {
			const box = physicalBox(part);
			lo.x = Math.min(lo.x, box.minX);
			lo.y = Math.min(lo.y, box.minY);
			hi.x = Math.max(hi.x, box.maxX);
			hi.y = Math.max(hi.y, box.maxY);
		}
	}
	const center = mix(lo, hi, 0.5);
	const angles = [];
	const tangentAxis = new Map();
	const key = (type, refs) => {
		const line = refs.length === 1 && d.entities[refs[0]]?.kind === 'line';
		return `${type}:${[...(line ? d.entities[refs[0]].p : refs)].sort().join(',')}`;
	};
	const seen = new Set(d.constraints.filter(c => c.dimension && !c.reference && !c.dangling).map(c => key(c.type, c.refs)));

	function* label(type, refs, base, direction, gap = offset) {
		const id = key(type, refs);
		if (seen.has(id))
			return;
		seen.add(id);
		let anchor = add(base, mul(direction, gap));
		for (let i = 0; i < 40 && occupied.some(p => Math.abs(p.x - anchor.x) < 4 * offset && Math.abs(p.y - anchor.y) < offset); i++)
			anchor = add(anchor, mul(direction, 1.1 * offset));
		if ((yield { type, refs, anchor }) !== false)
			occupied.push(anchor);
	}
	function* projected(type, refs, a, b) {
		const m = mix(a, b, 0.5);
		if (type === 'hdist') {
			const side = m.y > center.y ? 1 : -1;
			yield* label(type, refs, xy(m.x, side > 0 ? Math.max(hi.y, a.y, b.y) : Math.min(lo.y, a.y, b.y)), xy(0, side));
		}
		else {
			const side = m.x > center.x ? 1 : -1;
			yield* label(type, refs, xy(side > 0 ? Math.max(hi.x, a.x, b.x) : Math.min(lo.x, a.x, b.x), m.y), xy(side, 0), 2.2 * offset);
		}
	}
	// Prefer editable sizes over separately dimensioning both ends. For a
	// rotating radius the tangential coordinate has the better derivative.
	for (const e of entities) {
		const [a, b, c] = e.p.map(id => d.points[id]);
		const refs = [e.id];
		if (e.kind === 'circle') {
			yield* label('diameter', refs, a, polar(Math.PI / 4), e.r + 1.5 * offset);
			continue;
		}
		if (!b || dist(a, b) < EPS)
			continue;
		const axis = unit(sub(b, a));
		const normal = perp(axis);
		const mid = mix(a, b, 0.5);
		const outward = dot(normal, sub(mid, center)) > 0 ? normal : mul(normal, -1);
		if (e.kind === 'line') {
			if (Math.abs(a.y - b.y) < EPS || Math.abs(axis.y) < 1e-5) {
				yield* projected('hdist', refs, a, b);
			}
			else if (Math.abs(a.x - b.x) < EPS || Math.abs(axis.x) < 1e-5) {
				yield* projected('vdist', refs, a, b);
			}
			else {
				yield* label('length', refs, mid, outward);
				angles.push({ refs, a, direction: polar(dir(axis) / 2) });
			}
			continue;
		}
		if (e.kind === 'conic') {
			yield* label('conicRho', refs, b, outward);
			continue;
		}
		if (!['arc', 'arcslot', 'slot', 'ellipse', 'ellipseArc', 'polygon', 'parabola'].includes(e.kind))
			continue;
		const arc = e.kind === 'arc' || e.kind === 'arcslot';
		for (const id of e.p.slice(1)) {
			const v = sub(d.points[id], a);
			const preferred = Math.abs(v.x) > Math.abs(v.y) ? 'vdist' : 'hdist';
			// When an endpoint is the datum the center rotates about it.
			tangentAxis.set(id === datum ? e.p[0] : id, preferred);
		}
		if (arc) {
			const span = sweep(b, c, a, e.cw);
			if (e.kind === 'arc') {
				yield* label('radius', refs, a, polar(dir(axis) + span / 3), dist(a, b) + 1.5 * offset);
				yield* label('arcLength', refs, a, polar(dir(axis) + 2 * span / 3), dist(a, b) + 1.5 * offset);
				continue;
			}
			yield* label('width', refs, a, polar(dir(axis) + span / 2), dist(a, b) + e.r + offset);
		}
		if (e.kind === 'ellipse' || e.kind === 'ellipseArc') {
			yield* label('major', refs, a, normal, e.r + offset);
			yield* label('minor', refs, a, axis, dist(a, b) + 2.2 * offset);
		}
		else {
			if (e.kind === 'slot')
				yield* label('width', refs, b, axis, e.r + 2.2 * offset);
			yield* label('distance', e.p.slice(0, 2), mid, outward, offset + (e.r || 0));
		}
	}
	for (const { refs, a, direction } of angles)
		yield* label('orientation', refs, a, direction, 2 * offset);

	// Use both coordinates as independent alternatives, including a zero
	// difference when the point is on an axis. makeDimension preserves signs.
	const positions = [];
	for (const id of points) {
		if (id === 'O')
			continue;
		const origin = id === datum ? 'O' : datum;
		const a = d.points[origin];
		const b = d.points[id];
		for (const [type, delta] of [['hdist', b.x - a.x], ['vdist', b.y - a.y]]) {
			const weak = tangentAxis.has(id) && tangentAxis.get(id) !== type;
			const priority = id === datum ? -1 : weak ? 2 : Math.abs(delta) < EPS ? 1 : 0;
			positions.push({ type, refs: [origin, id], a, b, priority });
		}
	}
	for (const { type, refs, a, b } of positions.sort((u, v) => u.priority - v.priority))
		yield* projected(type, refs, a, b);
}
