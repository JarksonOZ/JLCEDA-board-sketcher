import { problems, validateDerivedGeometry } from './constraint-review.js';
import { copy, dist } from './geometry.js';
import { pcbOutputs } from './pcb-layers.js';
import { detectArrays, editArray, listArrays, rebuildArray } from './rebuild-array.js';
import { detectFillets, editFillet, listFillets, rebuildFillet } from './rebuild-fillet.js';
import { detectSlotArrays, editSlotArray, listSlotArrays, rebuildSlotArray } from './rebuild-slot-array.js';
import { detectSlots, editSlot, listSlots, rebuildSlot } from './rebuild-slot.js';
import { detectSymmetries, editSymmetry, listSymmetries, rebuildSymmetry } from './rebuild-symmetry.js';
import { classifyContours, inspectRings } from './topology.js';

export const fieldLabels = {
	radius: '半径',
	diameter: '孔径',
	width: '槽宽',
	length: '槽总长',
	pitchDiameter: '节圆直径',
	cx: '中心 X',
	cy: '中心 Y',
	angle: '角度',
	slotAngle: '槽轴角度',
	sweep: '扫角',
	pitch: '间距',
	pitch2: '行距',
	count: '孔数',
	rows: '行数',
	axisX: '对称轴 X',
	axisY: '对称轴 Y',
	spacing: '对称间距',
};

export function fieldLabel(f, key) {
	if (key === 'angle' && ['circular', 'arcslot', 'slotCircular'].includes(f.kind))
		return '起始角';
	if (key === 'angle' && f.kind === 'slotLinear')
		return '排列方向';
	if (key === 'slotAngle' && f.kind === 'slotCircular')
		return '槽轴偏角';
	if (key === 'count' && ['slotCircular', 'slotLinear'].includes(f.kind))
		return '槽数';
	if (key === 'count' && f.params?.rows)
		return '列数';
	if (key === 'radius' && f.kind === 'arcslot')
		return '中心线半径';
	if (['cx', 'cy'].includes(key) && f.kind === 'slotLinear')
		return key === 'cx' ? '首槽中心 X' : '首槽中心 Y';
	return fieldLabels[key];
}

export function fieldUnit(key, unit = 'mm') {
	return ['angle', 'slotAngle', 'sweep'].includes(key) ? '°' : ['count', 'rows'].includes(key) ? '' : unit;
}

export function featureList(d) {
	return [...listFillets(d), ...listSlots(d), ...listSlotArrays(d), ...listArrays(d), ...listSymmetries(d)];
}

export function featureCandidates(d, scope) {
	const selected = scope && new Set(scope);
	const arrays = detectArrays(d, scope);
	const instances = new Set(arrays.filter(f => f.kind !== 'equal').flatMap(f => f.ids));
	const mirrors = detectSymmetries(d, scope).filter(f => !f.ids.some(id => instances.has(id)));
	const slots = detectSlots(d);
	const groups = detectSlotArrays(d, slots).filter(f => !selected || f.ids.every(id => selected.has(id)));
	const grouped = new Set(groups.flatMap(f => f.ids));
	const items = [...detectFillets(d), ...groups, ...slots.filter(f => !grouped.has(f.ids[0])), ...arrays, ...mirrors];
	return selected ? items.filter(f => f.ids.some(id => selected.has(id))) : items;
}

export function overlap(a, b) {
	return !(a.kind === 'fillet' && b.kind === 'fillet') && a.ids.some(id => b.ids.includes(id));
}

const rebuilders = { fillet: rebuildFillet, symmetry: rebuildSymmetry, slot: rebuildSlot, arcslot: rebuildSlot, slotCircular: rebuildSlotArray, slotLinear: rebuildSlotArray };
const editors = { fillet: editFillet, symmetry: editSymmetry, slot: editSlot, arcslot: editSlot, slotCircular: editSlotArray, slotLinear: editSlotArray };
const signed = new Set(['cx', 'cy', 'axisX', 'axisY', 'angle', 'slotAngle', 'sweep']);
function validateValues(f, patch) {
	if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length)
		throw new Error('请输入要修改的参数');
	for (const [key, value] of Object.entries(patch)) {
		if (!Object.hasOwn(f.params, key))
			throw new Error('所选特征没有此参数');
		if (!Number.isFinite(value) || (!signed.has(key) && value <= 0))
			throw new Error(`${fieldLabel(f, key)}数值无效`);
		if (!fieldUnit(key) && (!Number.isInteger(value) || value > 1000))
			throw new Error(`${fieldLabel(f, key)}须为 1 至 1000 的整数`);
	}
}

function sameValue(key, a, b) {
	if (key === 'slotAngle')
		return Math.abs((a - b) - Math.round((a - b) / 180) * 180) <= 0.000005;
	const delta = (a - b) % (key === 'angle' ? 360 : Infinity);
	return Math.abs(delta) <= 0.000005 || (key === 'angle' && Math.abs(delta) >= 359.999995);
}

// 界面与外部接口共用同一事务。每次都基于当前文档重新识别，
// 避免直接采用调用方提供的识别结果。
export function previewFeatures(original, rebuildIds, changes, solve, scope) {
	const d = copy(original);
	const candidates = rebuildIds.length ? featureCandidates(d, scope) : [];
	const targets = [];
	const mapped = new Map();
	for (const id of rebuildIds) {
		const f = candidates.find(a => a.id === id);
		if (!f || targets.some(item => item.id === id))
			throw new Error('待重建特征已变化或重复，请重新识别');
		if (targets.some(item => overlap(item, f)))
			throw new Error('同一组图元不能同时建立两种关系，请保留其中一项');
		targets.push(f);
	}
	const before = new Set(problems(solve(copy(original))));
	for (const f of targets) {
		const next = (rebuilders[f.kind] || rebuildArray)(d, f);
		mapped.set(f.id, typeof next === 'string' ? next : f.id);
	}
	const live = featureList(d);
	const expected = new Map();
	for (const f of targets)
		expected.set(mapped.get(f.id), { source: f, params: f.params, rebuilt: true });
	const edited = new Set();
	for (const { featureId, values } of changes) {
		const id = mapped.get(featureId) || featureId;
		const f = live.find(item => item.id === id);
		if (!f || edited.has(id))
			throw new Error('特征不可用或重复修改，请重新读取关键参数');
		try {
			validateValues(f, values);
			(editors[f.kind] || editArray)(d, f, values);
		}
		catch (error) {
			error.featureId = featureId;
			throw error;
		}
		edited.add(id);
		expected.set(id, { source: expected.get(id)?.source || f, params: { ...f.params, ...values }, rebuilt: expected.has(id) });
	}
	if (!expected.size)
		throw new Error('请先勾选待重建特征或修改参数');
	const health = solve(d);
	const conflicts = problems(health).filter(id => !before.has(id));
	if (conflicts.length)
		throw Object.assign(new Error('重建产生了冗余或冲突关系，请减少所选特征'), { stage: 'solver', conflicts });
	validateDerivedGeometry(d);
	const after = featureList(d);
	const updates = [];
	for (const [id, { source, params, rebuilt }] of expected) {
		const f = after.find(item => item.id === id);
		if (!f || !Object.entries(params).every(([key, value]) => sameValue(key, f.params[key], value)))
			throw new Error(`${source.title} 受现有关系限制，未能保持目标参数`);
		updates.push({ id, sourceId: source.id, kind: f.kind, rebuilt, before: source.params, after: f.params });
	}
	if (!edited.size) {
		for (const [id, p] of Object.entries(original.points)) {
			if (d.points[id] && dist(p, d.points[id]) > 0.000005)
				throw new Error('重建将移动已有几何，请检查原轮廓');
		}
	}
	try {
		checkContours(original, d);
	}
	catch (error) {
		error.stage = 'contour';
		throw error;
	}
	return { candidate: d, health, updates, features: after };
}

function checkContours(original, d) {
	const outputs = pcbOutputs(d);
	const outer = outputs.find(o => o.kind === 'outline');
	const holes = outputs.filter(o => o.kind === 'slot' || o.kind === 'cutout');
	if (!holes.length)
		return;
	if (!outer) {
		// 没有外框时，每个原位槽仍是单独的 PCB 图元，须额外检查彼此相交。
		inspectRings(holes.map(o => o.segments));
		return;
	}
	// 仅检查包含关系会误放行包住整个板框的超大内槽。
	const owners = new Set(outer.segments.map(p => p.owner));
	const previous = pcbOutputs(original).find(o => o.kind === 'outline');
	if (previous && !previous.segments.some(p => owners.has(p.owner)))
		throw new Error('修改会使内槽与外框互换，请检查孔槽或外框尺寸');
	if (holes.some(o => o.kind === 'slot')) {
		const [outline] = classifyContours([outer, ...holes].flatMap(o => o.segments));
		if (outline.segments.some(p => !owners.has(p.owner)))
			throw new Error('挖槽区域须在外框内');
	}
}
