import { erase } from './commands.js';
import { equationSymbols, mapEquationNames } from './equations.js';
import { add, copy, dir, entity, entityPoints, point, rule, sub, xy } from './geometry.js';
import { layers, textLayer } from './pcb-layers.js';

function mapFormulas(entities, constraints, remap) {
	for (const shape of entities) {
		if (shape.kind === 'equation') {
			for (const key of ['formulaY', ...(shape.parametric ? ['formulaX'] : []), 'domainFormulaStart', 'domainFormulaEnd']) {
				if (shape[key])
					shape[key] = mapEquationNames(shape[key], remap);
			}
		}
	}
	for (const constraint of constraints) {
		if (constraint.expression)
			constraint.expression = mapEquationNames(constraint.expression, remap);
	}
}

export function copySketchSelection(d, selection) {
	const ids = new Set(selection);
	const patterns = copy(d.patterns.filter(pattern => ids.has(pattern.id)));
	for (const pattern of patterns) {
		for (const id of pattern.seeds)
			ids.add(id);
	}
	const entities = copy(Object.values(d.entities).filter(e => ids.has(e.id) || (e.kind === 'point' && ids.has(e.p[0]))));
	const entityIds = new Set(entities.map(e => e.id));
	const ownedPoints = new Set(entities.flatMap(entityPoints));
	const standalone = selection.filter(id => id !== 'O' && Object.hasOwn(d.points, id) && !ownedPoints.has(id));
	const pointIds = new Set(['O', ...ownedPoints, ...standalone]);
	if (!entities.length && !standalone.length)
		throw new Error('请先选择草图对象');
	// 再次复制已平移的尺寸时，应一并复制其局部基准。
	const datums = new Set(d.constraints.filter(c => c.pasteOrigin).map(c => c.refs[0]));
	if (datums.size) {
		for (const c of d.constraints) {
			if (!c.dangling && c.refs.some(id => entityIds.has(id) || ownedPoints.has(id) || standalone.includes(id))) {
				for (const id of c.refs) {
					if (datums.has(id))
						pointIds.add(id);
				}
			}
		}
	}
	const points = Object.fromEntries([...pointIds].filter(id => id !== 'O').map(id => [id, { ...d.points[id] }]));
	const constraints = copy(d.constraints.filter(c => !c.dangling && !c.sketchReference
		&& c.refs.some(id => id !== 'O') && c.refs.every(id => pointIds.has(id) || entityIds.has(id))));
	const groups = copy((d.groups || []).filter(group => group.seeds.every(id => entityIds.has(id))));

	for (const e of entities) {
		delete e.source;
		if (e.mirrorPeer && !entityIds.has(e.mirrorPeer))
			delete e.mirrorPeer;
		if (e.textStyle?.path?.some(id => !entityIds.has(id)))
			e.textStyle.path = [];
	}
	for (const pattern of patterns) {
		for (const [axis, angle] of [['axisRef', 'angle'], ['axisRef2', 'angle2']]) {
			if (pattern[axis] && !entityIds.has(pattern[axis])) {
				const [p, q] = d.entities[pattern[axis]].p.map(id => d.points[id]);
				pattern[angle] = dir(sub(q, p));
				delete pattern[axis];
			}
		}
		if (pattern.centerRef && !pointIds.has(pattern.centerRef)) {
			pattern.center = { ...d.points[pattern.centerRef] };
			delete pattern.centerRef;
		}
	}

	const keptDimensions = new Set(constraints.map(c => c.id.toLowerCase()));
	const symbols = equationSymbols(d);
	const variables = new Map();
	const capture = (name) => {
		const dimension = symbols.dimensions.get(name);
		if (dimension && !keptDimensions.has(name))
			return `(${dimension.value})`;
		if (symbols.variables.has(name) && !variables.has(name)) {
			variables.set(name, '');
			variables.set(name, mapEquationNames(symbols.variables.get(name), capture));
		}
	};
	mapFormulas(entities, constraints, capture);
	const base = { ...d.points[entities[0]?.p[0] ?? standalone[0]] };
	return { base, points, standalone, entities, constraints, patterns, groups, variables: [...variables] };
}

export function cutSketchSelection(d, selection) {
	const clipboard = copySketchSelection(d, selection);
	const entityIds = new Set(clipboard.entities.map(e => e.id));
	// 复制阵列时，目标草图需要相应的种子图元。
	// 若原草图中仍有其他阵列共用这些种子，也须为它们保留原种子。
	const moved = new Set(clipboard.patterns.map(k => k.id));
	const required = new Set(clipboard.patterns.flatMap(k => k.seeds));
	for (const pattern of d.patterns) {
		if (!moved.has(pattern.id)) {
			for (const seed of pattern.seeds) {
				if (required.has(seed))
					entityIds.delete(seed);
			}
		}
	}
	const standalone = new Set(clipboard.standalone);
	const originals = (d.pcbEdits || []).filter(edit => edit.members.some(id => entityIds.has(id)));
	if (originals.some(edit => !edit.members.every(id => entityIds.has(id))))
		throw new Error('请选中同一 PCB 图元的全部线段再剪切');
	if (originals.length)
		clipboard.pcbEdits = copy(originals);
	if (Object.values(d.entities).some(e => !entityIds.has(e.id) && entityPoints(e).some(id => standalone.has(id))))
		throw new Error('定义点随实体一起剪切，请选择对应实体');

	const { dimensions } = equationSymbols(d);
	erase(d, [...entityIds, ...moved, ...standalone], { keepMissingReferences: false });
	// 保留下来的公式可能仍引用剪切时移除的驱动尺寸。
	const remaining = new Set(d.constraints.map(c => c.id.toLowerCase()));
	const freeze = (name) => {
		const dimension = dimensions.get(name);
		if (dimension && !remaining.has(name))
			return `(${dimension.value})`;
	};
	const entities = Object.values(d.entities);
	mapFormulas(entities, d.constraints, freeze);
	if (d.variables)
		d.variables = mapEquationNames(d.variables, freeze);

	for (const e of entities) {
		if (e.mirrorPeer && !d.entities[e.mirrorPeer])
			delete e.mirrorPeer;
		if (e.textStyle?.path?.some(id => !d.entities[id]))
			e.textStyle.path = [];
	}
	return clipboard;
}

export function pasteSketchSelection(d, clipboard, { at = clipboard.base, layer = null } = {}) {
	const { entities, constraints, patterns, groups, variables, points, standalone } = copy(clipboard);
	if (layer !== null && !Object.hasOwn(layers, layer))
		throw new Error('请选择有效的目标图层');
	if (layer && !textLayer(layer) && entities.some(e => e.kind === 'text'))
		throw new Error('文字只能粘贴到丝印或阻焊层，请切换绘制层或保留原层');
	for (const edit of clipboard.pcbEdits || []) {
		if (layer && layer !== edit.key)
			throw new Error('剪切的原图元应保留原层。需要在其他层新建副本时，请使用复制');
		if ([d, ...(d.otherSheets || [])].some(sheet => sheet.pcbEdits?.some(e => e.id === edit.id && e.members.some(id => sheet.entities[id]))))
			throw new Error('原图元已在草图中，需要副本时请使用复制');
	}
	const delta = at ? sub(at, clipboard.base) : xy(0, 0);
	if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y))
		throw new Error('粘贴位置无效');
	const map = new Map([['O', 'O']]);
	if (delta.x || delta.y) {
		// 以模型原点为基准的尺寸在新位置仍须保持原长度。
		// 不得移动目标草图的原点，也不要将复制的尺寸重新绑定到该原点。
		if (constraints.some(c => c.refs.includes('O')) || entities.some(e => entityPoints(e).includes('O'))) {
			const datum = point(d, delta);
			map.set('O', datum);
			rule(d, 'fix', [datum], { fixed: { pts: [delta] }, internal: true, pasteOrigin: true });
		}
		for (const c of constraints) {
			if (c.anchor)
				c.anchor = add(c.anchor, delta);
			if (c.fixed)
				c.fixed.pts = c.fixed.pts.map(p => add(p, delta));
		}
		for (const k of patterns) {
			if (k.centerRef === 'O' && map.get('O') === 'O') {
				delete k.centerRef;
				k.center = delta;
			}
			else if (k.center) {
				k.center = add(k.center, delta);
			}
		}
		for (const group of groups)
			group.base = add(group.base, delta);
	}
	for (const [id, position] of Object.entries(points))
		map.set(id, point(d, add(position, delta)));
	const result = [];
	for (const { id, kind, p, ...options } of entities) {
		// 复制到指定层时以目标层为准。剪切的原位图元仍须保留 PCB 绑定。
		if (layer && options.singleLayerKeepout && !clipboard.pcbEdits?.some(edit => edit.members.includes(id))) {
			delete options.singleLayerKeepout;
			delete options.pcbLayerId;
		}
		options.layer = layer ?? options.layer ?? 'board';
		if (options.handles)
			options.handles = Object.fromEntries(Object.entries(options.handles).map(([key, id]) => [key, map.get(id)]));
		const newId = entity(d, kind, p.map(id => map.get(id)), options);
		map.set(id, newId);
		result.push(newId);
	}
	for (const edit of clipboard.pcbEdits || []) {
		d.pcbEdits = (d.pcbEdits || []).filter(e => e.id !== edit.id);
		d.pcbEdits.push({ ...copy(edit), members: edit.members.map(id => map.get(id)) });
	}
	for (const id of standalone)
		result.push(entity(d, 'point', [map.get(id)], { construction: true, layer: layer ?? d.drawLayer ?? 'board' }));
	for (const e of entities) {
		const target = d.entities[map.get(e.id)];
		if (e.mirrorPeer)
			target.mirrorPeer = map.get(e.mirrorPeer);
		if (e.textStyle?.path)
			target.textStyle.path = e.textStyle.path.map(id => map.get(id));
	}
	for (const pattern of patterns) {
		pattern.id = `k${++d.seq}`;
		if (layer && pattern.kind === 'offset')
			pattern.layer = layer;
		pattern.seeds = pattern.seeds.map(id => map.get(id));
		for (const field of ['axisRef', 'axisRef2', 'centerRef']) {
			if (pattern[field])
				pattern[field] = map.get(pattern[field]);
		}
		d.patterns.push(pattern);
		result.push(pattern.id);
	}
	for (const group of groups)
		(d.groups ??= []).push({ ...group, id: `g${++d.seq}`, seeds: group.seeds.map(id => map.get(id)) });

	const usedNames = new Set([...equationSymbols(d).variables.keys(), ...d.constraints.map(c => c.id.toLowerCase())]);
	const renames = new Map();
	const pastedConstraints = constraints.map(({ id, type, refs, ...options }) => {
		while (usedNames.has(`c${d.seq + 1}`))
			d.seq++;
		const constraint = rule(d, type, refs.map(id => map.get(id)), options);
		usedNames.add(constraint.id);
		renames.set(id.toLowerCase(), constraint.id);
		return constraint;
	});
	for (const [name] of variables) {
		let target = name;
		for (let suffix = 1; usedNames.has(target) || /^c\d+$/.test(target); suffix++)
			target = `${name}_${suffix}`;
		usedNames.add(target);
		renames.set(name, target);
	}
	const remap = name => renames.get(name);
	mapFormulas(result.map(id => d.entities[id]).filter(Boolean), pastedConstraints, remap);
	if (variables.length) {
		const definitions = variables.map(([name, formula]) => `${renames.get(name)}=${mapEquationNames(formula, remap)}`);
		d.variables = [d.variables?.trim(), ...definitions].filter(Boolean).join('\n');
	}
	return result;
}
