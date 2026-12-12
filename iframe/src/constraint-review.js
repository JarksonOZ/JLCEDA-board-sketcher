import { add, copy, curvePieces, entityPoints, outlines, polar, rule } from './geometry.js';
import { createRelation, entityMobility, makeDimension, rad, solveModel } from './solver.js';

export function locksForRound(d, id, mode, offset) {
	const e = d.entities[id];
	if (!['circle', 'arc'].includes(e?.kind))
		throw new Error('请选择圆或圆弧');
	const added = [];
	const center = e.p[0];
	const mobility = entityMobility(d, id);
	if (mode !== 'radius' && center !== 'O' && mobility?.points[0]?.dof !== 0)
		added.push(createRelation(d, 'fix', [center]));
	if (mode !== 'center' && (mode === 'radius' || mobility?.radiusFree !== false)) {
		const anchor = add(d.points[center], polar(Math.PI / 4, rad(d, id) + offset));
		const c = makeDimension(d, 'radius', [id], anchor);
		added.push(rule(d, c.type, c.refs, c));
	}
	if (!added.length)
		throw new Error('所选参数已经受约束');
	return added;
}

export const problems = health => [...new Set([...(health.redundant || []), ...(health.partiallyRedundant || [])])];

// Turning a driver into a reference can invalidate an equation curve even
// when all remaining solver constraints are consistent.
export function validateDerivedGeometry(d) {
	for (const e of Object.values(d.entities)) {
		if (e.kind === 'equation')
			curvePieces(d, e, 0.004);
	}
	if (d.patterns.length)
		outlines(d, true);
}

// A solver can flag an older relation instead of the new one. Compare both
// sets, so unrelated warnings on an imported drawing don't block every edit.
export function solveEdit(d, before, added, native, original) {
	const pending = copy(d);
	const ids = added.map(c => c.id);
	try {
		const health = solveModel(d, null, native);
		const prior = new Set(problems(before));
		const extra = problems(health).filter(id => !prior.has(id));
		// On sketches with old redundant rows, PlaneGCS can reassign them to
		// other parts of the same fix. A new driver on a fully fixed selection
		// still cannot take away any freedom. Editing an existing value is valid.
		if (prior.size && !extra.length && health.dof >= before.dof) {
			const fixed = new Set(before.fullyDefined);
			for (const c of added) {
				if (!c.reference && c.refs.every(ref => fixed.has(ref))
					&& !original?.constraints.some(prev => prev.id === c.id && !prev.reference && !prev.dangling)) {
					extra.push(c.id);
				}
			}
		}
		if (extra.length) {
			const partial = extra.some(id => health.partiallyRedundant?.includes(id));
			throw Object.assign(new Error(partial ? '部分限制已存在' : '约束重复'), { conflicts: extra });
		}
		return health;
	}
	catch (error) {
		if (error.conflicts) {
			error.review = { pending, ids, hits: error.conflicts };
		}
		throw error;
	}
}

function asReference(c) {
	c.reference = true;
	delete c.expression;
}

// A proposal has to solve independently. Never offer removal of internal links,
// or a whole partially redundant fix just because one of its rows was redundant.
export function repairOptions(original, health, review, native, offset) {
	const { pending, ids, hits } = review;
	const current = problems(health);
	const allowed = new Set(current);
	const selected = pending.constraints.filter(c => ids.includes(c.id));
	const targets = selected.flatMap(c => c.refs);
	const options = [];
	function test(d, choice) {
		try {
			const result = solveModel(d, null, native);
			const remaining = problems(result);
			if (remaining.some(id => !allowed.has(id)) || (!ids.length && (remaining.length >= current.length || result.dof > health.dof)))
				return;
			validateDerivedGeometry(d);
			options.push({ ...choice, d, result });
		}
		catch { /* A candidate that still fails the solver is never shown. */ }
	}
	if (selected.length === 1 && selected[0].dimension && !selected[0].reference) {
		const trial = copy(pending);
		// An angle edit may already have rotated its second line to seed the solver.
		// A reference dimension must measure the unchanged sketch.
		trial.points = copy(original.points);
		trial.entities = copy(original.entities);
		asReference(trial.constraints.find(c => c.id === ids[0]));
		test(trial, { action: '改为参考', id: ids[0], refs: targets });
	}
	// When the ends are already located, one radial dimension may be enough.
	const both = selected.length === 2 && selected[0].type === 'fix' && selected[1].type === 'radius';
	const fixes = both ? [{ ...selected[0], refs: selected[1].refs }] : ids.length ? selected : original.constraints.filter(c => hits.includes(c.id));
	for (const c of fixes) {
		const id = c.refs[0];
		if (options.length >= 5)
			break;
		if (c.type !== 'fix' || c.internal || c.sketchReference)
			continue;
		const round = ['circle', 'arc'].includes(original.entities[id]?.kind);
		if (!original.points[id] && !round)
			continue;
		const trial = copy(original);
		trial.constraints = trial.constraints.filter(item => item.id !== c.id);
		const motion = entityMobility(trial, id);
		if (motion?.dof !== 1)
			continue;
		if (round && motion.radiusFree) {
			locksForRound(trial, id, 'radius', offset);
			if (entityMobility(trial, id)?.dof === 0) {
				const endsLocated = trial.entities[id].kind === 'arc' && motion.points.slice(1).every(p => !p.dof);
				test(trial, { action: '用半径尺寸替代固定', id: c.id, refs: [id], note: endsLocated ? '两端已定位，只需给定半径。' : '只剩半径可变。' });
			}
		}
		else {
			// A point on a fixed circle needs only one coordinate. Choose the
			// larger component of its tangent to avoid a singular constraint.
			const p = motion.points.find(p => p.direction);
			if (!p)
				continue;
			const x = Math.abs(p.direction.x) >= Math.abs(p.direction.y);
			const anchor = add(trial.points[p.id], x ? { x: 0, y: offset } : { x: offset, y: 0 });
			const dim = makeDimension(trial, x ? 'hdist' : 'vdist', ['O', p.id], anchor);
			rule(trial, dim.type, dim.refs, dim);
			if (entityMobility(trial, id)?.dof === 0)
				test(trial, { action: x ? '仅标注 X 坐标' : '仅标注 Y 坐标', id: c.id, refs: [p.id], note: '只剩一个自由度，标注到原点的距离即可定位。' });
		}
	}
	const linked = new Set([...targets, ...pending.constraints.filter(c => hits.includes(c.id)).flatMap(c => c.refs)]);
	for (const id of [...linked]) {
		if (pending.entities[id]) {
			for (const p of entityPoints(pending.entities[id]))linked.add(p);
		}
	}
	const near = id => linked.has(id) || (pending.entities[id] && entityPoints(pending.entities[id]).some(p => p !== 'O' && linked.has(p)));
	const candidates = original.constraints
		.filter(c => !ids.includes(c.id) && !c.internal && !c.sketchReference && !c.dangling && !c.reference && (hits.includes(c.id) || c.refs.some(near)))
		.sort((a, b) => Number(hits.includes(b.id)) - Number(hits.includes(a.id)));
	// Bound WASM work for large sketches. Only propose one change at a time.
	for (const c of candidates.slice(0, 12)) {
		if (options.length >= 5)
			break;
		if (!c.dimension && health.partiallyRedundant?.includes(c.id))
			continue;
		const trial = copy(pending);
		if (c.dimension)
			asReference(trial.constraints.find(item => item.id === c.id));
		else
			trial.constraints = trial.constraints.filter(item => item.id !== c.id);
		test(trial, { action: c.dimension ? '改为参考' : '移除', id: c.id, refs: c.refs });
	}
	return options;
}
