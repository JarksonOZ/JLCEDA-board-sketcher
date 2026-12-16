import { definitionDimensions, layoutDefinitionDimensions } from './auto-dimensions.js';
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
	// 固定整个实体可能与已有的半径或端点固定约束重复。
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
	const { scope = 'all', selection = [], mode = 'smart', datum = 'O', offset = 1, groupAdded = [] } = options;
	const datumX = mode === 'quick' ? 'O' : options.datumX ?? datum;
	const datumY = mode === 'quick' ? 'O' : options.datumY ?? datum;
	const settings = { ...options, datumX, datumY, offset };
	if (cancelled())
		return null;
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
	if ((!ids.length || !before) && !groupAdded.length)
		return { d, ids, added, health, before, after: before, initial };
	let fixed = new Set(initial.fullyDefined);
	for (const id of new Set([datumX, datumY])) {
		if (!d.points[id] || !(fixed.has(id) || ids.some(e => entityPoints(d.entities[e]).includes(id))))
			throw new Error('请选择范围内的定义点或已完全定义的基准点');
	}

	function attempt(batch) {
		// 完整保留原坐标和约束。
		// 仅在试算成功后将新增约束复制到预览中。
		const trial = copy(d);
		const proposed = [];
		let result;
		try {
			for (const { type, refs, anchor } of batch) {
				const constraint = anchor
					? rule(trial, type, refs, makeDimension(trial, type, refs, anchor))
					: createRelation(trial, type, refs);
				constraint.autoDefined = true;
				proposed.push(constraint);
			}
			result = solveModel(trial, null, native);
		}
		catch {
			// 候选约束可能与已有关系冲突，继续尝试下一项。
			return false;
		}
		if (result.dof < 0 || !unchanged(original, trial))
			return false;
		// 若整批尺寸都未减少自由度，说明其中没有独立的驱动尺寸。
		// 直接跳过整批，省去对冗余尺寸的逐项重试。
		if (result.backend === health.backend && result.dof === health.dof && proposed.every(c => c.dimension))
			return true;
		if (health.dof - result.dof < proposed.length || problems(result).length)
			return false;
		d.seq = trial.seq;
		d.constraints.push(...proposed);
		added.push(...proposed);
		health = result;
		fixed = new Set(health.fullyDefined);
		return true;
	}

	let last = Date.now();
	const pause = () => Date.now() - last > 40;
	const phases = [];
	if (mode === 'smart' || mode === 'parametric')
		phases.push(inferredRelations(d, ids, datum, settings, pause));
	if (mode === 'quick')
		phases.push(locks(d, ids));
	// 对于已有部分约束的对象，只补充约束剩余自由度所需的独立尺寸。
	// 直接固定整个对象会与已有约束重复。
	phases.push(definitionDimensions(d, ids, datum, offset, settings));
	const movable = ({ refs }) => !refs.every(id => fixed.has(id));
	// 选区较小时，找到第一组能完全定义的约束就停止，
	// 可省去多余候选项的批量试算和拆分开销。
	const batchSize = before < 24 ? 1 : 24;
	for (const candidates of phases) {
		const pending = [];
		let done = false;
		while ((!done || pending.length) && health.dof > 0 && !ids.every(id => fixed.has(id))) {
			if (pause()) {
				await new Promise(resolve => setTimeout(resolve, 0));
				last = Date.now();
			}
			if (cancelled())
				return null;
			let batch = pending.pop();
			if (batch) {
				batch = batch.filter(movable);
			}
			else {
				batch = [];
				while (batch.length < Math.min(batchSize, health.dof)) {
					const next = candidates.next();
					done = next.done;
					if (done || !next.value)
						break;
					if (movable(next.value))
						batch.push(next.value);
				}
			}
			// 整批失败时从左到右依次重试，即使某条规则冗余，
			// 也要保持与逐项试算相同的优先顺序。
			if (batch.length && !attempt(batch) && batch.length > 1) {
				const mid = Math.floor(batch.length / 2);
				pending.push(batch.slice(mid), batch.slice(0, mid));
			}
		}
	}
	if (cancelled())
		return null;
	const groupIds = new Set(groupAdded.map(c => c.id));
	const groupRules = d.constraints.filter(c => groupIds.has(c.id));
	layoutDefinitionDimensions(d, [...groupRules, ...added], settings);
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
