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

// 将驱动尺寸改为参考尺寸后，即使其余约束仍然相容，
// 依赖该尺寸的方程曲线也可能失效。
export function validateDerivedGeometry(d) {
	for (const e of Object.values(d.entities)) {
		if (e.kind === 'equation')
			curvePieces(d, e, 0.004);
	}
	if (d.patterns.length)
		outlines(d, true);
}

// 求解器可能把冲突标在旧关系上。比较修改前后的问题集合，
// 避免导入图纸中无关的历史警告阻碍每次编辑。
export function solveEdit(d, before, added, native, original) {
	const pending = copy(d);
	const ids = added.map(c => c.id);
	try {
		const health = solveModel(d, null, native);
		const prior = new Set(problems(before));
		const extra = problems(health).filter(id => !prior.has(id));
		// 草图已有冗余方程时，PlaneGCS 可能将冗余标记转移到同一固定约束的其他方程上。
		// 选区已完全固定时，新增驱动尺寸仍无法减少自由度，
		// 但允许修改已有尺寸的值。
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

// 每个建议都必须能独立求解。保留内部关联，
// 避免仅因部分方程冗余就建议删除整个固定约束。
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
		catch { /* 隐藏仍然无法求解的候选方案。 */ }
	}
	if (selected.length === 1 && selected[0].dimension && !selected[0].reference) {
		const trial = copy(pending);
		// 编辑角度时，求解前可能已旋转第二条直线来提供初值。
		// 参考尺寸必须在未修改的草图上测量。
		trial.points = copy(original.points);
		trial.entities = copy(original.entities);
		asReference(trial.constraints.find(c => c.id === ids[0]));
		test(trial, { action: '改为参考', id: ids[0], refs: targets });
	}
	// 两端的位置已经确定时，一个半径尺寸可能就够了。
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
			// 固定圆上的点只需约束一个坐标。
			// 选用切向量中绝对值较大分量所对应的坐标，避免约束方程出现奇异性。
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
	// 限制大型草图的 WASM 求解量，每次只建议一项修改。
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
