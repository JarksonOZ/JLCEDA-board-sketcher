import { definitionDimensions } from './auto-dimensions.js';
import { inferredRelations } from './auto-relations.js';
import { problems, validateDerivedGeometry } from './constraint-review.js';
import { definitionScope } from './definition-scope.js';
import { copy, dist, entityPoints, rule } from './geometry.js';
import { createRelation, makeDimension, selectionDof, solveModel } from './solver.js';

function* locks(d, ids) {
	const points = new Set();
	for (const id of ids) {
		yield { type: 'fix', refs: [id] };
		for (const p of entityPoints(d.entities[id]))
			points.add(p);
	}
	// An entire entity lock can duplicate an existing radius or endpoint lock.
	for (const id of points) {
		if (id !== 'O')
			yield { type: 'fix', refs: [id] };
	}
}

function unchanged(original, solved) {
	const tolerance = 1e-7;
	return Object.entries(original.points).every(([id, p]) => dist(p, solved.points[id]) <= tolerance)
		&& Object.values(original.entities).every(e => ['r', 'rho'].every(k =>
			e[k] === undefined || Math.abs(e[k] - solved.entities[e.id][k]) <= tolerance));
}

export async function planDefinition(original, options, native, cancelled = () => false) {
	const { scope = 'all', selection = [], mode = 'smart', datum = 'O', offset = 1 } = options;
	const d = copy(original);
	const initial = solveModel(copy(d), null, native);
	if (problems(initial).length)
		throw new Error('已有冗余关系，请先在过定义诊断中处理');
	if (d.constraints.some(c => c.dangling || c.broken))
		throw new Error('请先修复失效的尺寸或草图引用');
	const ids = definitionScope(d, scope, selection, initial);
	const all = ids.length === Object.keys(d.entities).length;
	const mobility = stats => all ? stats.dof : selectionDof(d, ids);
	const before = mobility(initial);
	const added = [];
	let health = initial;
	if (!ids.length || !before)
		return { d, ids, added, health, before, after: before, initial };
	if (mode !== 'quick' && (!d.points[datum] || !(initial.fullyDefined.includes(datum)
		|| ids.some(id => entityPoints(d.entities[id]).includes(datum))))) {
		throw new Error('请选择范围内的定义点或已完全定义的基准点');
	}

	let fixed = new Set(initial.fullyDefined);
	function attempt({ type, refs, anchor }) {
		if (refs.every(id => fixed.has(id)))
			return false;
		// Keep the original coordinates and constraints byte-for-byte. Only the
		// new rule from a successful trial is copied into the preview.
		const trial = copy(d);
		let constraint;
		let result;
		try {
			constraint = anchor
				? rule(trial, type, refs, makeDimension(trial, type, refs, anchor))
				: createRelation(trial, type, refs);
			result = solveModel(trial, null, native);
		}
		catch {
			// A candidate can conflict with an existing relation; try the next one.
			return false;
		}
		if (result.dof < 0 || result.dof >= health.dof || problems(result).length || !unchanged(original, trial))
			return false;
		d.seq = trial.seq;
		d.constraints.push(constraint);
		added.push(constraint);
		health = result;
		fixed = new Set(health.fullyDefined);
		return true;
	}

	const phases = [];
	if (mode === 'smart')
		phases.push(inferredRelations(d, ids, datum));
	if (mode === 'quick')
		phases.push(locks(d, ids));
	// For partially constrained objects, only independent residual dimensions
	// are safe. A blanket fix would duplicate the existing constraints.
	phases.push(definitionDimensions(d, ids, mode === 'quick' ? 'O' : datum, offset));
	let last = Date.now();
	for (const candidates of phases) {
		let accepted;
		while (health.dof > 0 && !ids.every(id => fixed.has(id))) {
			if (Date.now() - last > 50) {
				await new Promise(resolve => setTimeout(resolve, 0));
				last = Date.now();
			}
			if (cancelled())
				return null;
			const next = candidates.next(accepted);
			if (next.done)
				break;
			accepted = attempt(next.value);
		}
	}
	const verified = copy(d);
	health = solveModel(verified, null, native);
	validateDerivedGeometry(verified);
	if (!unchanged(original, verified) || problems(health).length)
		throw new Error('复核时发现几何变化或重复约束，已停止定义');
	const after = mobility(health);
	if (after === 0 && !ids.every(id => health.fullyDefined.includes(id)))
		throw new Error('局部自由度与求解结果不一致，请检查原有约束');
	return { d, ids, added, health, before, after, initial };
}
