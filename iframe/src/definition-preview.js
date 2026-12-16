import { applyDefinitionGroups } from './definition-groups.js';
import { planDefinition } from './fully-define.js';
import { copy } from './geometry.js';
import { selectionDof } from './solver.js';

// 求解器使用转换后的草图，属性栏按原始选区对比变化。
// 用户点击「应用」之前必须保留当前工作草图。
export async function previewDefinition(original, health, options, ids, groups, native, stale) {
	if (!groups.length)
		return planDefinition(original, options, native, stale);
	const draft = copy(original);
	const { removed, created, patterns, added } = applyDefinitionGroups(draft, groups, options);
	if (!draft.points[options.datumX ?? 'O'] || !draft.points[options.datumY ?? 'O'])
		throw new Error('所选基准点将转换为阵列实例，请先重选基准点。');
	const skipped = new Set(removed);
	const selection = [...ids.filter(id => !skipped.has(id)), ...created];
	const plan = await planDefinition(draft, {
		...options,
		scope: 'selection',
		selection,
		groupAdded: added,
	}, native, stale);
	if (!plan)
		return null;
	const before = ids.length === Object.keys(original.entities).length ? health.dof : selectionDof(original, ids);
	const changes = new Set([...added, ...plan.added].map(c => c.id));
	return {
		...plan,
		initial: health,
		before,
		sourceCount: ids.length,
		converted: patterns.length,
		added: plan.d.constraints.filter(c => changes.has(c.id)),
	};
}
