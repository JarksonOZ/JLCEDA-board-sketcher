import { Algorithm, GcsWrapper, init_planegcs_module, InternalAlignmentType, SolveStatus } from '@salusoft89/planegcs';
import { add, dir, dist, entityPoints, mix, mul, norm, sub, sweep, wrap } from './geometry.js';
import { lineGapNeedsParallel, sharedTangentPoint } from './solver.js';

let loadPromise = null;
async function loadNative(host) {
	if (!loadPromise) {
		loadPromise = (async () => {
			let url = '/iframe/vendor/planegcs.wasm';
			let blob = '';
			if (host) {
				const file = await host.sys_FileSystem.getExtensionFile(url);
				if (!file)
					throw new Error('扩展内缺少求解器文件');
				blob = URL.createObjectURL(file);
				url = blob;
			}
			try {
				const m = await init_planegcs_module({ locateFile: () => url });
				return (d, move) => nativeSolve(d, m, move);
			}
			finally {
				if (blob)
					URL.revokeObjectURL(blob);
			}
		})();
	}
	return loadPromise;
}

function nativeSolve(d, m, move = null) {
	const primitives = Object.entries(d.points).map(([id, p]) => ({ id, type: 'point', ...p, fixed: id === 'O' }));
	const relations = [];
	const origins = new Map();
	const scalarParams = new Map();
	const radiusSource = new Map();
	const ellipses = new Set();
	const addRule = (id, type, fields, owner = id) => {
		relations.push({ id, type, ...fields });
		origins.set(id, owner);
	};
	const pointId = r => d.entities[r]?.p[0] ?? r;
	const radiusRef = e => ({ o_id: radiusSource.get(e.id) ?? e.id, prop: 'radius' });
	const unsupported = c => ({ unsupported: c.type, constraint: c.id });
	for (const e of Object.values(d.entities)) {
		const [a, b, c] = e.p;
		if (e.kind === 'line' || e.kind === 'slot')
			primitives.push({ id: e.id, type: 'line', p1_id: a, p2_id: b });
		if (e.r !== undefined) {
			const id = e.kind === 'circle' ? e.id : `${e.id}-size`;
			primitives.push({ id, type: 'circle', c_id: a, radius: e.r });
			radiusSource.set(e.id, id);
		}
		if (['ellipse', 'ellipseArc'].includes(e.kind) && d.constraints.some(r => !r.reference && !r.dangling && ['tangent', 'coincident', 'intersection'].includes(r.type) && r.refs.includes(e.id))) {
			const center = d.points[a];
			const axis = sub(d.points[b], center);
			const major = norm(axis);
			if (major > e.r + 1e-7) {
				const focus = add(center, mul(axis, Math.sqrt(major * major - e.r * e.r) / major));
				const fid = `${e.id}-focus`;
				primitives.push({ id: fid, type: 'point', ...focus });
				primitives.push({ id: e.id, type: 'ellipse', c_id: a, focus1_id: fid, radmin: e.r });
				addRule(`${e.id}-minor`, 'equal', { param1: radiusRef(e), param2: { o_id: e.id, prop: 'radmin' } }, e.id);
				for (const [i, alignmentType] of [InternalAlignmentType.EllipsePositiveMajorX, InternalAlignmentType.EllipsePositiveMajorY].entries())
					addRule(`${e.id}-major${i}`, 'internal_alignment_point2ellipse', { e_id: e.id, p1_id: b, alignmentType }, e.id);
				ellipses.add(e.id);
			}
		}
		if (e.kind === 'arc' || e.kind === 'arcslot') {
			const first = e.cw ? c : b;
			const last = e.cw ? b : c;
			const ang = id => dir(sub(d.points[id], d.points[a]));
			primitives.push({ id: e.id, type: 'arc', c_id: a, start_id: first, end_id: last, start_angle: ang(first), end_angle: ang(last), radius: dist(d.points[a], d.points[b]) });
			addRule(`${e.id}-arc`, 'arc_rules', { a_id: e.id }, e.id);
		}
	}
	function onCurve(owner, id, p, e) {
		if (!e || e.kind === 'point') {
			const b = pointId(e?.id ?? id);
			if (p !== b)
				addRule(id, 'p2p_coincident', { p1_id: p, p2_id: b }, owner);
			return true;
		}
		const k = e.kind;
		if (k === 'line')
			addRule(id, 'point_on_line_pl', { p_id: p, l_id: e.id }, owner);
		else if (k === 'circle')
			addRule(id, 'point_on_circle', { p_id: p, c_id: e.id }, owner);
		else if (k === 'arc')
			addRule(id, 'point_on_arc', { p_id: p, a_id: e.id }, owner);
		else if (k === 'ellipse' && ellipses.has(e.id))
			addRule(id, 'point_on_ellipse', { p_id: p, e_id: e.id }, owner);
		else return false;
		return true;
	}
	for (const c of d.constraints) {
		if (c.reference || c.dangling)
			continue;
		const [a, b, h] = c.refs;
		const e = d.entities[a];
		const f = d.entities[b];
		const pa = pointId(a);
		const pb = pointId(b) ?? e?.p[1];
		const id = c.id;
		const push = (type, fields, suffix = '') => addRule(id + suffix, type, fields, id);
		const samePoint = (p, q, suffix = '') => {
			if (p !== q)
				push('p2p_coincident', { p1_id: p, p2_id: q }, suffix);
		};
		const equalRadius = () => push('equal', { param1: radiusRef(e), param2: radiusRef(f) }, '-r');
		switch (c.type) {
			case 'fix': {
				const arc = e?.kind === 'arc' || e?.kind === 'arcslot';
				const points = arc ? [e.p[0]] : e ? entityPoints(e) : [a];
				for (const [i, p] of points.entries()) {
					if (p === 'O')
						continue;
					push('coordinate_x', { p_id: p, x: c.fixed.pts[i].x }, `x${i}`);
					push('coordinate_y', { p_id: p, y: c.fixed.pts[i].y }, `y${i}`);
				}
				if (arc) {
					// arc_rules already enforces a common radius. Lock the five independent
					// parameters from the stored snapshot instead of six point coordinates.
					const [center, start] = c.fixed.pts;
					const lock = (prop, value) => push('equal', { param1: { o_id: e.id, prop }, param2: value }, prop);
					// A shared origin endpoint already determines its direction and radius.
					if (e.p[1] !== 'O' && e.p[2] !== 'O')
						lock('radius', dist(center, start));
					for (const [i, prop] of [[e.cw ? 2 : 1, 'start_angle'], [e.cw ? 1 : 2, 'end_angle']]) {
						if (e.p[i] === 'O')
							continue;
						const current = dir(sub(d.points[e.p[i]], d.points[e.p[0]]));
						const target = dir(sub(c.fixed.pts[i], center));
						lock(prop, current + wrap(target - current));
					}
				}
				if (c.fixed.r !== undefined)
					push('equal', { param1: radiusRef(e), param2: c.fixed.r }, 'r');
				break;
			}
			case 'horizontal':case 'vertical':
				if (c.alignMidpoint) {
					const [start, end] = f.p;
					const mid = `${id}-midpoint`;
					primitives.push({ id: mid, type: 'point', ...mix(d.points[start], d.points[end], 0.5) });
					push('p2p_symmetric_ppp', { p1_id: start, p2_id: end, p_id: mid }, '-mid');
					push(`${c.type}_pp`, { p1_id: pa, p2_id: mid });
				}
				else if (b) {
					push(`${c.type}_pp`, { p1_id: pa, p2_id: pb });
				}
				else {
					push(`${c.type}_l`, { l_id: a });
				}
				break;
			case 'coincident':
				if (!f || f.kind === 'point')
					samePoint(pa, pb);
				else if (!onCurve(id, id, pa, f))
					return unsupported(c);
				break;
			case 'intersection':
				if (!onCurve(id, `${id}a`, pa, f) || !onCurve(id, `${id}b`, pa, d.entities[h]))
					return unsupported(c);
				break;
			case 'centerPair':case 'midpoint':
				push('p2p_symmetric_ppp', { p1_id: c.type === 'centerPair' ? pb : f.p[0], p2_id: c.type === 'centerPair' ? pointId(h) : f.p[1], p_id: pa });
				break;
			case 'concentric':case 'coradial':
				samePoint(pa, pb);
				if (c.type === 'coradial')
					equalRadius();
				break;
			case 'parallel':case 'perpendicular':
				push(c.type === 'parallel' ? 'parallel' : 'perpendicular_ll', { l1_id: a, l2_id: b });
				break;
			case 'collinear':
				for (const [i, p] of f.p.entries()) {
					if (!e.p.includes(p))
						push('point_on_line_pl', { p_id: p, l_id: a }, `p${i}`);
				}
				break;
			case 'equal':case 'equalRadius':
				if (c.type === 'equal' && ['line', 'slot'].includes(e.kind))
					push('equal_length', { l1_id: a, l2_id: b });
				if (c.type === 'equalRadius' || e.kind !== 'line')
					equalRadius();
				break;
			case 'symmetric':
				for (const [i, p] of (e?.p ?? [a]).entries()) {
					const q = (f?.p ?? [b])[i];
					if (p === q) {
						push('point_on_line_pl', { p_id: p, l_id: h }, `p${i}`);
					}
					else {
						// Rotating q-p by 90° gives a vector parallel to the mirror axis even when p and q coincide.
						const [a, b] = d.entities[h].p;
						const base = d.points[a];
						const delta = sub(d.points[q], d.points[p]);
						const helper = `${id}-projection${i}`;
						const dx = `${helper}-dx`;
						const dy = `${helper}-dy`;
						primitives.push({ id: helper, type: 'point', x: base.x - delta.y, y: base.y + delta.x });
						scalarParams.set(dx, delta.x);
						scalarParams.set(dy, delta.y);
						const diff = (first, second, prop, amt, tag) => push('difference', { param1: { o_id: first, prop }, param2: { o_id: second, prop }, difference: amt }, helper + tag);
						diff(p, q, 'x', dx, 'a');
						diff(p, q, 'y', dy, 'b');
						diff(helper, a, 'x', dy, 'c');
						diff(a, helper, 'y', dx, 'd');
						push('point_on_line_pl', { p_id: helper, l_id: h }, `${helper}l`);
						push('midpoint_on_line_pppp', { l1p1_id: p, l1p2_id: q, l2p1_id: a, l2p2_id: b }, `${helper}m`);
					}
				}
				if (e?.r !== undefined)
					equalRadius();
				break;
			case 'tangent': {
				if (c.ends || (f.kind === 'ellipse' && !ellipses.has(f.id)))
					return unsupported(c);
				const touch = sharedTangentPoint(d, e, f);
				if (touch) {
					// With a shared endpoint the distance-to-line formulation has
					// zero first derivative at tangency. Constrain the radius instead.
					const radius = `${id}-normal`;
					primitives.push({ id: radius, type: 'line', p1_id: pb, p2_id: touch });
					if (e.kind === 'line')
						push('perpendicular_ll', { l1_id: a, l2_id: radius });
					else
						push('point_on_line_pl', { p_id: pa, l_id: radius });
				}
				else if (e.kind === 'line') {
					if (f.kind === 'ellipse')
						push('tangent_le', { l_id: a, e_id: b });
					else push(f.kind === 'arc' ? 'tangent_la' : 'tangent_lc', f.kind === 'arc' ? { l_id: a, a_id: b } : { l_id: a, c_id: b });
				}
				else {
					push('tangent_circumf', { p1_id: pa, p2_id: pb, rd1: radiusRef(e), rd2: radiusRef(f), internal: !!(c.internalTangency ?? c.internal) });
				}
				break;
			}
			case 'length':case 'distance':case 'centerDist':case 'major':case 'semiMajor':
				push('p2p_distance', { p1_id: pa, p2_id: pb, distance: c.type === 'major' ? c.value / 2 : c.value });
				break;
			case 'hdist':case 'vdist': {
				const prop = c.type === 'hdist' ? 'x' : 'y';
				push('difference', { param1: { o_id: pa, prop }, param2: { o_id: pb, prop }, difference: c.value * (c.sign ?? 1) });
				break;
			}
			case 'orientation':push('p2p_angle_incr_angle', { p1_id: pa, p2_id: pb, angle: c.value * (c.sign ?? 1), incrAngle: 0 });
				break;
			case 'angle':push('l2l_angle_ll', { l1_id: a, l2_id: b, angle: c.value * (c.sign ?? 1) - (c.offset || 0) });
				break;
			case 'radius':case 'diameter':case 'width':case 'minor':case 'semiMinor':case 'parameterValue':
				push('equal', { param1: radiusRef(e), param2: c.value / (['diameter', 'width', 'minor'].includes(c.type) ? 2 : 1) });
				break;
			case 'arcLength':push('arc_length', { a_id: a, dist: c.value });
				break;
			case 'equalArcLength': {
				const target = `${id}-length`;
				const [center, start, end] = e.p.map(id => d.points[id]);
				scalarParams.set(target, norm(sub(start, center)) * Math.abs(sweep(start, end, center, e.cw)));
				push('arc_length', { a_id: a, dist: target }, '-a');
				push('arc_length', { a_id: b, dist: target }, '-b');
				break;
			}
			case 'gap':case 'lineGap':case 'doubleGap':
				if (c.type === 'lineGap' && lineGapNeedsParallel(d, c.refs))
					push('parallel', { l1_id: a, l2_id: b }, 'parallel');
				push('p2l_distance', { p_id: pa, l_id: b, distance: c.value / (c.type === 'doubleGap' ? 2 : 1) });
				break;
			case 'nearGap':case 'farGap': {
				const separation = dist(d.points[pa], d.points[pb]);
				const r1 = e.r ?? dist(d.points[pa], d.points[e.p[1]]);
				const r2 = f.r ?? dist(d.points[pb], d.points[f.p[1]]);
				const sep = `${id}-distance`;
				const offset = `${id}-offset`;
				scalarParams.set(sep, separation);
				push('p2p_distance', { p1_id: pa, p2_id: pb, distance: sep }, 's');
				let x = radiusRef(e);
				let y = radiusRef(f);
				if (c.type === 'nearGap' && c.nested) {
					if (r2 > r1)
						[x, y] = [y, x];
					scalarParams.set(offset, Math.abs(r1 - r2));
					push('difference', { param1: y, param2: x, difference: offset }, 'a');
					push('difference', { param1: sep, param2: offset, difference: c.value }, 'b');
				}
				else {
					scalarParams.set(offset, r1 + r2);
					push('difference', { param1: x, param2: offset, difference: y }, 'a');
					push('difference', c.type === 'farGap' ? { param1: offset, param2: c.value, difference: sep } : { param1: offset, param2: sep, difference: c.value }, 'b');
				}
				break;
			}
			default: return unsupported(c);
		}
	}
	for (const [p, q] of Object.entries(move ?? {})) {
		if (d.points[p] && p !== 'O') {
			addRule(`drag-x${p}`, 'coordinate_x', { p_id: p, x: q.x, temporary: true }, p);
			addRule(`drag-y${p}`, 'coordinate_y', { p_id: p, y: q.y, temporary: true }, p);
		}
	}
	const w = new GcsWrapper(new m.GcsSystem(), m);
	try {
		for (const [name, v] of scalarParams)w.push_sketch_param(name, v, false);
		w.push_primitives_and_params([...primitives, ...relations]);
		const status = w.solve(Algorithm.DogLeg);
		const owners = ids => [...new Set(ids.map(id => origins.get(id) ?? id).filter(Boolean))];
		const conflicts = owners(w.get_gcs_conflicting_constraints());
		if (conflicts.length || ![SolveStatus.Success, SolveStatus.Converged].includes(status)) {
			const err = new Error(`PlaneGCS 检测到约束冲突或无解${conflicts.length ? `，涉及 ${conflicts.join('、')}` : ''}`);
			err.conflicts = conflicts;
			throw err;
		}
		const dof = w.gcs.dof() + Object.values(d.entities).filter(e => e.kind === 'conic').length;
		const redundantRows = new Set(w.get_gcs_redundant_constraints());
		const partial = new Set(owners(w.get_gcs_partially_redundant_constraints()));
		const active = new Set(owners(relations.filter(r => !redundantRows.has(r.id)).map(r => r.id)));
		const redundant = [];
		for (const id of owners([...redundantRows])) {
			// One logical relation can generate multiple solver constraints.
			// Never recommend removing it if any of its rows are independent.
			if (active.has(id))
				partial.add(id);
			else if (!partial.has(id))
				redundant.push(id);
		}
		w.apply_solution();
		const values = w.sketch_index.get_primitives();
		const byId = new Map(values.map(p => [p.id, p]));
		for (const p of values) {
			if (p.type === 'point' && p.id !== 'O' && d.points[p.id]) {
				d.points[p.id].x = p.x;
				d.points[p.id].y = p.y;
			}
		}
		for (const [eid, solverId] of radiusSource) d.entities[eid].r = byId.get(solverId).radius;
		return { dof, redundant, partiallyRedundant: [...partial], backend: 'PlaneGCS' };
	}
	finally { w.destroy_gcs_module(); }
}

export { loadNative, nativeSolve };
