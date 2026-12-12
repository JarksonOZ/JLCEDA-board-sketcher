import { erase } from './commands.js';
import { equationSymbols, mapEquationNames } from './equations.js';
import { copy, dir, entity, entityPoints, point, rule, sub } from './geometry.js';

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
	return { points, standalone, entities, constraints, patterns, groups, variables: [...variables] };
}

export function cutSketchSelection(d, selection) {
	const clipboard = copySketchSelection(d, selection);
	const entityIds = new Set(clipboard.entities.map(e => e.id));
	// A copied pattern needs its seeds at the destination. A sibling pattern
	// left on the source sheet must still have its original seeds as well.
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
	if (Object.values(d.entities).some(e => !entityIds.has(e.id) && entityPoints(e).some(id => standalone.has(id))))
		throw new Error('定义点随实体一起剪切，请选择对应实体');

	const { dimensions } = equationSymbols(d);
	erase(d, [...entityIds, ...moved, ...standalone], { keepMissingReferences: false });
	// A surviving formula can still depend on a driving dimension removed by the cut.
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

export function pasteSketchSelection(d, clipboard) {
	const { entities, constraints, patterns, groups, variables } = copy(clipboard);
	const map = new Map([['O', 'O']]);
	for (const [id, position] of Object.entries(clipboard.points))
		map.set(id, point(d, position));
	const result = [];
	for (const { id, kind, p, ...options } of entities) {
		if (options.handles)
			options.handles = Object.fromEntries(Object.entries(options.handles).map(([key, id]) => [key, map.get(id)]));
		const newId = entity(d, kind, p.map(id => map.get(id)), options);
		map.set(id, newId);
		result.push(newId);
	}
	for (const id of clipboard.standalone)
		result.push(entity(d, 'point', [map.get(id)], { construction: true }));
	for (const e of entities) {
		const target = d.entities[map.get(e.id)];
		if (e.mirrorPeer)
			target.mirrorPeer = map.get(e.mirrorPeer);
		if (e.textStyle?.path)
			target.textStyle.path = e.textStyle.path.map(id => map.get(id));
	}
	for (const pattern of patterns) {
		pattern.id = `k${++d.seq}`;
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
