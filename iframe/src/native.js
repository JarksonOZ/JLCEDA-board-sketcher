import { Algorithm, GcsWrapper, init_planegcs_module, InternalAlignmentType, SolveStatus } from '@salusoft89/planegcs';
import { add, dir, dist, entityPoints, mix, mul, norm, sub, sweep, wrap } from './geometry.js';
import { derivedArcRules, lineGapNeedsParallel, sharedTangentPoint, symmetricPairs } from './solver.js';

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

// 只依据约束或实际共用的轴端点去重，不能把恰好水平、竖直或落在轴上的点当作已锁定。
function symmetryRows(d, c) {
	const [a, b, axis] = c.refs;
	const pairs = symmetricPairs(d, c);
	const onAxis = new Set(d.entities[axis].p);
	const directions = new Map();
	if (!c.inferred || pairs.length > 1) {
		for (const rel of d.constraints) {
			if (rel.dangling || rel.reference)
				continue;
			const [id, ...targets] = rel.refs;
			if (['coincident', 'midpoint', 'intersection'].includes(rel.type) && targets.includes(axis))
				onAxis.add(id);
			if (targets.length || d.entities[id]?.kind !== 'line')
				continue;
			if (rel.type === 'horizontal' || rel.type === 'vertical')
				directions.set(id, rel.type);
			if (rel.type === 'fix') {
				const [p, q] = rel.fixed.pts;
				if (p.x === q.x)
					directions.set(id, 'vertical');
				if (p.y === q.y)
					directions.set(id, 'horizontal');
			}
		}
	}
	// 两线同向且轴向也已确定时，一组端点的法向或中点条件可由另一组直接推出。
	const rows = pairs.map(([p, q, opposite]) => ({
		p,
		q,
		opposite,
		midpoint: !!opposite || !onAxis.has(p) || !onAxis.has(q),
		normal: !!opposite || p !== q,
	}));
	if (directions.has(axis) && directions.has(a) && directions.get(a) === directions.get(b)) {
		const field = directions.get(a) === directions.get(axis) ? 'midpoint' : 'normal';
		rows[0][field] = rows[0][field] && rows[1][field];
		rows[1][field] = false;
	}
	return rows;
}

function nativeSolve(d, m, move = null) {
	const derived = derivedArcRules(d);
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
			if (derived.has(e.id)) {
				// 只略去已有保证的末端等距方程。保留半径与起止角供尺寸、相切及弧长约束使用。
				addRule(`${e.id}-radius`, 'p2p_distance', { p1_id: a, p2_id: first, distance: { o_id: e.id, prop: 'radius' } }, e.id);
				for (const [prop, p] of [['start_angle', first], ['end_angle', last]])
					addRule(`${e.id}-${prop}`, 'p2p_angle', { p1_id: a, p2_id: p, angle: { o_id: e.id, prop } }, e.id);
			}
			else {
				addRule(`${e.id}-arc`, 'arc_rules', { a_id: e.id }, e.id);
			}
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
					// arc_rules 已保证两端半径相同。按保存的快照锁定五个独立参数，
					// 避免重复约束三个点的六个坐标。
					const [center, start] = c.fixed.pts;
					const lock = (prop, value) => push('equal', { param1: { o_id: e.id, prop }, param2: value }, prop);
					// 若圆弧端点与原点共用同一点，其方向和半径便已确定。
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
			case 'concentric':case 'coradial': {
				// 共弦两弧的圆心都在弦中垂线上。再让一个圆心落在另一弧的半径上，
				// 交点就唯一确定了。直接重合 X、Y 会多出一条冗余方程。
				if (e.kind === 'arc' && f.kind === 'arc' && e.p.slice(1).every(p => f.p.slice(1).includes(p))) {
					if (pa !== pb) {
						const radius = `${id}-chord-radius`;
						primitives.push({ id: radius, type: 'line', p1_id: pb, p2_id: f.p[1] });
						push('point_on_line_pl', { p_id: pa, l_id: radius });
					}
				}
				else {
					samePoint(pa, pb);
					if (c.type === 'coradial')
						equalRadius();
				}
				break;
			}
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
				for (const [i, { p, q: target, opposite, midpoint, normal }] of symmetryRows(d, c).entries()) {
					const [a, b] = d.entities[h].p;
					const q = opposite ? `${id}-opposite` : target;
					const other = opposite ? mix(d.points[target], d.points[opposite], 2) : d.points[target];
					if (opposite) {
						primitives.push({ id: q, type: 'point', ...other });
						push('p2p_symmetric_ppp', { p1_id: q, p2_id: target, p_id: opposite }, '-major');
					}
					if (normal) {
						// 将向量 q − p 旋转 90° 后约束其与镜像轴平行，这种写法也适用于 p 和 q 坐标重合时。
						const base = d.points[a];
						const delta = sub(other, d.points[p]);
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
					}
					if (midpoint) {
						if (p === q)
							push('point_on_line_pl', { p_id: p, l_id: h }, `p${i}`);
						else
							push('midpoint_on_line_pppp', { l1p1_id: p, l1p2_id: q, l2p1_id: a, l2p2_id: b }, `m${i}`);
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
					// 共用端点时，点到直线的距离在相切处的一阶导数为零。
					// 改用半径约束来处理相切。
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
			// 一条几何关系可转化为多条求解器约束。
			// 只要其中一行独立，就不能建议删除整条关系。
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
