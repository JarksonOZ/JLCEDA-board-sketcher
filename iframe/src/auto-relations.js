import { add, cross, curvePieces, dist, dot, EPS, mix, mul, nearestPiece, nearLine, sub, unit } from './geometry.js';

const order = ['coincident', 'horizontal', 'vertical', 'collinear', 'parallel', 'perpendicular', 'tangent', 'concentric', 'equal', 'symmetric', 'midpoint'];
const close = (a, b) => dist(a, b) <= EPS;
const onRound = (r, p) => close(nearestPiece(r.piece, p), p);

// Only actual contact on the finite segment / arc qualifies, never its extension.
function touches(a, b) {
	if (a.kind === 'line') {
		const foot = nearLine(b.a, a.a, a.b, false);
		return close(foot, nearLine(b.a, a.a, a.b)) && onRound(b, foot);
	}
	const gap = dist(a.a, b.a);
	const internal = Math.abs(gap - Math.abs(a.r - b.r)) <= EPS;
	if (gap <= EPS || (!internal && Math.abs(gap - a.r - b.r) > EPS))
		return false;
	const p = add(a.a, mul(sub(b.a, a.a), (internal && a.r < b.r ? -a.r : a.r) / gap));
	return onRound(a, p) && onRound(b, p);
}

function landmarks(e) {
	if (['line', 'point', 'arc', 'circle'].includes(e.kind))
		return e.p;
	if (e.kind === 'ellipse' || e.kind === 'ellipseArc')
		return [e.p[0]];
	// Internal controls and trimmed-away spline ends are not contour vertices.
	if (e.kind === 'conic' || (e.kind === 'spline' && !e.range))
		return [e.p[0], e.p.at(-1)];
	return [];
}

// One representative per coincident vertex keeps repeated joints and mirrored
// points from generating all pairwise combinations.
function vertices() {
	const cells = new Map();
	const cell = n => Math.floor(n / EPS);
	return {
		find(p) {
			const x = cell(p.x);
			const y = cell(p.y);
			for (let i = -1; i <= 1; i++) {
				for (let j = -1; j <= 1; j++) {
					const v = cells.get(`${x + i},${y + j}`)?.find(v => close(p, v.p));
					if (v)
						return v;
				}
			}
		},
		add(v) {
			const key = `${cell(v.p.x)},${cell(v.p.y)}`;
			if (!cells.has(key))
				cells.set(key, []);
			cells.get(key).push(v);
		},
	};
}

function inferLayer(d, entities, offer) {
	const index = vertices();
	const points = [];
	const curves = [];
	for (const e of entities) {
		const round = e.kind === 'circle' || e.kind === 'arc';
		const line = e.kind === 'line';
		for (const id of landmarks(e)) {
			const p = d.points[id];
			const center = round && id === e.p[0] ? e : null;
			const old = index.find(p);
			if (!old) {
				const v = { id, p, center, e };
				index.add(v);
				points.push(v);
			}
			else if (old.e !== e) {
				if (old.center && center) {
					if (old.center.p[0] !== id)
						offer('concentric', [old.center.id, e.id]);
				}
				else if (old.id !== id) {
					offer('coincident', [old.id, id]);
				}
				old.center ??= center;
			}
		}
		if (line) {
			const [a, b] = e.p.map(id => d.points[id]);
			const axis = Math.abs(a.y - b.y) <= EPS ? 'horizontal' : Math.abs(a.x - b.x) <= EPS ? 'vertical' : null;
			if (axis)
				offer(axis, [e.id]);
			curves.push({ ...e, a, b, axis, u: unit(sub(b, a)), len: dist(a, b), mid: mix(a, b, 0.5) });
		}
		if (round) {
			const a = d.points[e.p[0]];
			curves.push({ ...e, a, r: e.r ?? dist(a, d.points[e.p[1]]), piece: curvePieces(d, e)[0] });
		}
	}

	for (const [i, a] of curves.entries()) {
		if (a.kind === 'line') {
			const mid = index.find(a.mid);
			if (mid && mid.e.id !== a.id)
				offer('midpoint', [mid.id, a.id]);
			if (a.construction) {
				for (const v of points) {
					const foot = nearLine(v.p, a.a, a.b, false);
					if (close(v.p, foot) || !close(foot, nearLine(v.p, a.a, a.b)))
						continue;
					const other = index.find(mix(v.p, foot, 2));
					if (other && other.e !== v.e)
						offer('symmetric', [v.id, other.id, a.id]);
				}
			}
		}
		// Choose a single local neighbour per relation. Repeated PCB features
		// elsewhere on the layer must stay independently editable.
		const best = new Map();
		for (let j = 0; j < i; j++) {
			const b = curves[j];
			const pair = [b.id, a.id];
			const prefer = (type, gap) => {
				if (!best.has(type) || gap < best.get(type).gap)
					best.set(type, { pair, gap });
			};
			if (a.kind === 'line' && b.kind === 'line') {
				const joined = close(a.a, b.a) || close(a.a, b.b) || close(a.b, b.a) || close(a.b, b.b);
				const delta = sub(a.mid, b.mid);
				const gap = dist(a.mid, b.mid);
				const parallel = Math.abs(cross(a.u, b.u)) <= 1e-10;
				const adjacent = parallel && Math.abs(dot(a.u, delta)) < (a.len + b.len) / 2
					&& Math.abs(cross(a.u, delta)) <= Math.min(a.len, b.len);
				if (!joined && !adjacent)
					continue;
				if (parallel && Math.abs(cross(a.u, delta)) <= EPS)
					prefer('collinear', gap);
				// Once the joint is coincident, collinearity contributes a
				// duplicate row. Parallelism supplies only the missing direction.
				if (!a.axis || !b.axis) {
					if (parallel)
						prefer('parallel', gap);
					else if (Math.abs(dot(a.u, b.u)) <= 1e-10)
						prefer('perpendicular', gap);
				}
				if (Math.abs(a.len - b.len) <= EPS && a.construction === b.construction)
					prefer('equal', gap);
			}
			else {
				const [first, second] = a.kind === 'line' ? [a, b] : [b, a];
				if (touches(first, second))
					offer('tangent', [first.id, second.id]);
				if (first.kind !== 'line' && Math.abs(a.r - b.r) <= EPS && a.construction === b.construction) {
					const gap = dist(a.a, b.a);
					if (gap <= 4 * a.r)
						prefer('equal', gap);
				}
			}
		}
		for (const [type, match] of best)
			offer(type, match.pair);
	}
}

export function* inferredRelations(d, entityIds, datum = 'O') {
	const layers = new Map();
	for (const id of new Set(entityIds)) {
		const e = d.entities[id];
		if (!e)
			continue;
		const layer = e.layer || 'board';
		if (!layers.has(layer))
			layers.set(layer, []);
		layers.get(layer).push(e);
	}
	const key = (type, refs) => `${type}:${[...refs].sort().join(',')}`;
	const seen = new Set(d.constraints.filter(c => !c.reference && !c.dangling).map(c => key(c.type, c.refs)));
	const buckets = new Map(order.map(type => [type, []]));
	function offer(type, refs) {
		const id = key(type, refs);
		if (!seen.has(id)) {
			seen.add(id);
			buckets.get(type).push({ type, refs });
		}
	}
	for (const entities of layers.values())
		inferLayer(d, entities, offer);
	for (const bucket of buckets.values())
		yield* bucket;
	// An existing vertex at the origin is a better datum than two copies
	// of the same width and height measured from the opposite corner.
	if (datum === 'O') {
		const points = new Set([...layers.values()].flat().flatMap(landmarks));
		for (const id of points) {
			if (id === 'O')
				continue;
			const { x, y } = d.points[id];
			if (x === 0 && y === 0)
				yield { type: 'coincident', refs: ['O', id] };
		}
		for (const id of points) {
			if (id === 'O')
				continue;
			const { x, y } = d.points[id];
			if (x === 0 || y === 0)
				yield { type: x === 0 ? 'vertical' : 'horizontal', refs: ['O', id] };
		}
	}
}
