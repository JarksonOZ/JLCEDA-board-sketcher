import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { automationOperations, previewGeometry, sketchGeometry } from '../iframe/src/automation-geometry.js';
import { operationDetail, operationParameters } from '../iframe/src/automation-operations.js';
import { planDefinition } from '../iframe/src/fully-define.js';
import { blank, copy, rule, xy } from '../iframe/src/geometry.js';
import { nativeSolve } from '../iframe/src/native.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { createRelation, makeDimension, solveModel } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const native = (doc, move) => nativeSolve(doc, module, move);
const solve = doc => solveModel(doc, null, native);
const preview = (doc, operations, options = {}) => previewGeometry(doc, { unit: 'mm', operations }, { solve, ...options });
const rect = { op: 'rectangle', id: 'outer', x: 0, y: 0, width: 80, height: 50 };
const rounded = { ...rect, op: 'roundedRectangle', radius: 3 };
const hole = { op: 'circularCutout', id: 'center', x: 40, y: 25, diameter: 3.2 };
const silk = { op: 'text', layer: 'silkTop', x: 10, y: 8, height: 1, text: 'PCB', angle: 90 };
const fillet = edgeIds => ({ op: 'fillet', edgeIds, radius: 3, preserve: ['outerBounds', 'cutoutCenters'] });

test('Published drawing examples pass native preview after binding existing entity and dimension IDs', () => {
	const grant = { preview: true, scope: 'all', dimensions: true };
	const fields = operationParameters(grant, automationOperations);
	for (const name of automationOperations) {
		const detail = operationDetail(name, grant);
		const { op, id, ...params } = detail.params;
		assert.ok(op === name && id);
		assert.deepEqual(params, fields[name], name);
		const batch = copy(detail.example);
		const edit = batch.find(step => step.op === name);
		let source = blank();
		if (name === 'fillet' || name === 'setDimension') {
			const { candidate, summary } = preview(source, [rect, hole]);
			source = candidate;
			if (name === 'fillet') {
				edit.edgeIds = summary.aliases.outer.slice(0, 2);
			}
			else {
				const refs = summary.aliases.center;
				edit.dimensionId = rule(source, 'diameter', refs, makeDimension(source, 'diameter', refs, xy(45, 28))).id;
			}
		}
		else if (name === 'rotate' || name === 'scale') {
			const { candidate, summary } = preview(source, operationDetail('circle', grant).example);
			source = candidate;
			edit.entityIds = summary.added;
		}
		else if (name === 'rebuildFeatures' || name === 'setFeature') {
			source = preview(source, [rounded]).candidate;
			source.constraints = [];
			const [f] = sketchGeometry(source, [], 'all', true).featureCandidates;
			if (name === 'rebuildFeatures') {
				edit.featureIds = [f.id];
			}
			else {
				source = preview(source, [{ op: 'rebuildFeatures', featureIds: [f.id] }], grant).candidate;
				edit.featureId = sketchGeometry(source, [], 'all', true).features[0].id;
			}
		}
		const { health, summary } = preview(source, batch, grant);
		assert.equal(health.backend, 'PlaneGCS', name);
		if (name === 'rebuildFeatures')
			assert.equal(summary.featureChanges[0].rebuilt, true);
		else
			assert.ok(summary.added.length || summary.changed.length, name);
	}
});

test('Native PlaneGCS creates a 4 × R3 outline in mm without modifying the inch source', () => {
	const d = { ...blank(), unit: 'inch', drawLayer: 'silkBottom' };
	const original = copy(d);
	const { candidate, summary, health } = preview(d, [rounded, hole]);
	assert.deepEqual(d, original);
	assert.equal(candidate.drawLayer, 'silkBottom');
	assert.equal(health.backend, 'PlaneGCS');
	assert.deepEqual(summary.bounds, { minX: 0, minY: 0, maxX: 80, maxY: 50 });
	assert.deepEqual(summary.outerSegments, { lines: 4, arcs: 4 });
	assert.equal(summary.outerContours, 1);
	assert.equal(summary.innerContours, 1);
	assert.equal(summary.aliases.outer.length, 8);
	assert.equal(summary.added.length, 9);
	assert.equal(summary.changed.length, 0);
	const cutout = pcbOutputs(candidate)[1].segments[0];
	assert.ok(Math.abs(cutout.r - 1.6) < 1e-6);
	assert.deepEqual(cutout.c, xy(40, 25));
	assert.throws(() => preview(d, [{ ...rounded, radius: 26 }]), {
		code: 'INVALID_PARAMETERS',
		operationIndex: 0,
		stage: 'validation',
		field: 'radius',
		maxExclusive: 25,
		message: /小于 25 mm/,
	});
	assert.deepEqual(d, original);
});

test('A mixed line and arc silhouette, non-regular polygon, slot, silk, mask and keepout are actual PCB outputs', () => {
	const operations = [
		{ op: 'line', x1: -20, y1: 0, x2: 20, y2: 0 },
		{ op: 'line', x1: 20, y1: 0, x2: 20, y2: 30 },
		{ op: 'arc', x: 0, y: 30, radius: 20, start: 0, span: 180 },
		{ op: 'line', x1: -20, y1: 30, x2: -20, y2: 0 },
		{ op: 'polygon', points: [[2, 20], [3, 25], [5, 21], [4, 19]] },
		{ op: 'slot', layer: 'cutout', x: -10, y: 12, width: 2, length: 10, angle: 90 },
		silk,
		{ op: 'circle', layer: 'maskBottom', x: 0, y: 10, diameter: 1.5 },
		{ ...rect, layer: 'keepout', x: -6, y: 2, width: 5, height: 5 },
	];
	assert.deepEqual(new Set([...operations.map(o => o.op), rounded.op, hole.op, fillet([]).op, 'setDimension', 'rotate', 'scale', 'rebuildFeatures', 'setFeature']), new Set(automationOperations));
	const { candidate, summary } = preview(blank(), operations, { scope: 'all' });
	assert.deepEqual(summary.bounds, { minX: -20, minY: 0, maxX: 20, maxY: 50 });
	assert.equal(summary.innerContours, 2);
	assert.deepEqual(new Set(pcbOutputs(candidate).map(o => o.kind)), new Set(['outline', 'cutout', 'text', 'slot', 'mask', 'keepout']));
	assert.equal(sketchGeometry(candidate).entities.length, 9);
	assert.equal(sketchGeometry(candidate, [], 'all').entities.length, 15);
});

test('Coincident keepouts on different PCB layers remain independent and require full access', () => {
	const layers = ['keepoutTop', 'keepoutBottom', 'keepout'];
	const circles = layers.map(layer => ({ op: 'circle', x: 20, y: 20, diameter: 8, layer }));
	const { candidate } = preview(blank(), [rect, ...circles], { scope: 'all' });
	const regions = pcbOutputs(candidate).filter(o => o.kind === 'keepout');
	assert.deepEqual(regions.map(o => o.layer), [1, 2, 12]);
	assert.deepEqual(sketchGeometry(candidate, [], 'all').entities.filter(e => e.kind === 'circle').map(e => e.layer), layers);
	assert.ok(sketchGeometry(candidate).entities.every(e => e.layer === 'board'));
	for (const circle of circles)
		assert.throws(() => preview(blank(), [rect, circle]), { code: 'PERMISSION_DENIED', field: 'layer' });
});

test('An existing inner-layer keepout reports its original copper layer without exposing the PCB object ID', () => {
	const { candidate, summary: { added } } = preview(blank(), [{ op: 'circle', layer: 'keepout', x: 20, y: 20, diameter: 8 }], { scope: 'all' });
	Object.assign(candidate.entities[added[0]], { singleLayerKeepout: true, pcbLayerId: 16, source: 'private' });
	const [region] = sketchGeometry(candidate, [], 'all').entities;
	assert.equal(region.pcbLayerId, 16);
	assert.equal(region.source, undefined);
	assert.equal(pcbOutputs(candidate)[0].layer, 16);
});

test('Modify an existing rectangle, keep hole center and reject a fully constrained outward drift', async () => {
	const { candidate: d, summary } = preview(blank(), [rect, hole]);
	const op = fillet(summary.aliases.outer);
	const result = preview(d, [op]);
	assert.deepEqual(result.summary.bounds, summary.bounds);
	assert.deepEqual(result.summary.changed, summary.aliases.outer);
	assert.equal(result.summary.added.length, 4);
	assert.deepEqual(pcbOutputs(d)[1], pcbOutputs(result.candidate)[1]);
	const locked = await planDefinition(d, { scope: 'selection', selection: summary.aliases.outer }, native);
	const original = copy(locked.d);
	assert.throws(() => preview(locked.d, [op]), { code: 'PRESERVE_FAILED', operationIndex: 0, stage: 'preserve', field: 'preserve' });
	assert.deepEqual(locked.d, original);
});

test('Drive an anchored width, reject partial selection, reference/formula edits, and unsupported preservation', () => {
	const { candidate: d, summary } = preview(blank(), [rect, hole]);
	const edge = summary.aliases.outer[0];
	createRelation(d, 'fix', [d.entities[edge].p[0]]);
	const width = rule(d, 'length', [edge], makeDimension(d, 'length', [edge], xy(40, -8)));
	const edit = { op: 'setDimension', dimensionId: width.id, value: 100, preserve: ['minX', 'height', 'cutoutCenters'] };
	const options = { dimensions: true };
	const { summary: result } = preview(d, [edit], options);
	assert.ok(Math.abs(result.bounds.maxX - 100) < 1e-6);
	assert.deepEqual(result.dimensions, [{ id: width.id, unit: 'mm', before: 80, after: 100 }]);
	assert.throws(() => preview(d, [edit, edit], options), { code: 'INVALID_PARAMETERS', operationIndex: 1 });
	assert.equal(width.value, 80);
	assert.throws(() => preview(d, [edit]), { code: 'PERMISSION_DENIED' });
	assert.throws(() => preview(d, [edit], { ...options, scope: 'selection', selection: [edge] }), { code: 'PERMISSION_DENIED' });
	assert.throws(() => preview(d, [{ ...edit, preserve: ['width'] }], options), { code: 'PRESERVE_FAILED' });
	for (const flag of ['internal', 'reference', 'dangling', 'expression']) {
		const original = copy(d);
		original.constraints.at(-1)[flag] = flag === 'expression' ? '80' : true;
		assert.throws(() => preview(original, [edit], options), { code: 'PERMISSION_DENIED' });
	}
});

test('Read permissions redact hidden references, pictures, fonts and data outside selected entities', () => {
	const { candidate: d, summary } = preview(blank(), [rect, hole, silk], { scope: 'all' });
	d.pictures = [{ data: 'excluded' }];
	d.textProperties = 'excluded';
	d.fonts = ['excluded'];
	const [circle] = summary.aliases.center;
	const size = rule(d, 'diameter', [circle], makeDimension(d, 'diameter', [circle], xy(45, 28)));
	const basic = sketchGeometry(d);
	assert.ok(!('constraints' in basic));
	assert.ok(!JSON.stringify(basic).includes('PCB'));
	const result = sketchGeometry(d, new Set([circle]), 'selection', true);
	assert.equal(result.entities.length, 1);
	assert.ok(!('contours' in result));
	assert.deepEqual(result.selected, [circle]);
	assert.deepEqual(result.constraints.map(c => [c.id, c.editable]), [[size.id, true]]);
	assert.ok(!JSON.stringify(sketchGeometry(d, [], 'all', true)).includes('excluded'));
	const edited = preview(d, [{ op: 'setDimension', dimensionId: size.id, value: 4 }], { scope: 'selection', dimensions: true, selection: [circle] });
	assert.deepEqual(edited.summary.changed, [circle]);
	assert.ok(!('bounds' in edited.summary));
	assert.throws(() => preview(d, [silk]), { code: 'PERMISSION_DENIED' });
	assert.throws(() => preview(d, [hole], { scope: 'selection', selection: [circle] }), { code: 'PERMISSION_DENIED' });
	const fail = () => {
		throw Object.assign(new Error('excluded'), { conflicts: ['excluded', size.id] });
	};
	assert.throws(() => preview(d, [hole], { solve: fail }), e => e.code === 'CONSTRAINT_CONFLICT' && !e.message.includes('excluded') && !e.message.includes(size.id));
});

test('Validation and topology failures preserve the source and produce structured errors', () => {
	const d = blank();
	const original = copy(d);
	for (const op of [
		{ ...hole, layer: 'board' },
		{ ...hole, script: 'x' },
		{ ...hole, id: 'constructor' },
		{ ...hole, id: 'outer' },
		{ ...hole, x: Number.NaN },
		{ ...hole, diameter: '3.2' },
		{ ...hole, x: 10001 },
		{ ...hole, diameter: 0 },
		{ ...rect, layer: 'unknown', id: 'other' },
		{ op: 'polygon', points: [] },
		{ op: 'line' },
	]) {
		assert.throws(() => preview(d, [rect, op]), { code: 'INVALID_PARAMETERS', operationIndex: 1 });
	}
	assert.throws(() => preview(d, [{ op: 'script' }]), { code: 'UNSUPPORTED_OPERATION' });
	assert.throws(() => preview(d, Array.from({ length: 65 }, () => rect)), { code: 'INVALID_PARAMETERS' });
	assert.throws(() => previewGeometry(d, { unit: 'inch', operations: [rect] }, { solve }), { code: 'INVALID_PARAMETERS' });
	assert.throws(() => preview(d, [hole]), { code: 'INVALID_CONTOUR' });
	assert.throws(() => preview(d, [rect, { ...hole, x: 0 }]), { code: 'INVALID_CONTOUR' });
	assert.throws(() => preview(d, [rect, { op: 'slot', layer: 'cutout', x: 100, y: 6, width: 2, length: 3 }]), { code: 'INVALID_CONTOUR' });
	assert.throws(() => preview(d, [{ op: 'line', x1: 2, y1: 3, x2: 4, y2: 5 }]), { code: 'INVALID_CONTOUR' });
	assert.deepEqual(d, original);
});

test('A pattern seed cannot move unselected instances through a dimension change', () => {
	const { candidate: d, summary } = preview(blank(), [rect, hole]);
	const [circle] = summary.aliases.center;
	const size = rule(d, 'diameter', [circle], makeDimension(d, 'diameter', [circle], xy(45, 28)));
	const pattern = { id: 'k200', kind: 'linear', seeds: [circle], n: 3, angle: 0, pitch: 10 };
	d.patterns.push(pattern);
	const op = { op: 'setDimension', dimensionId: size.id, value: 5 };
	assert.throws(() => preview(d, [op], { scope: 'selection', selection: [circle], dimensions: true }), { code: 'PERMISSION_DENIED' });
	const result = preview(d, [op], { scope: 'board', dimensions: true });
	assert.equal(result.summary.innerContours, 3);
	for (const loop of pcbOutputs(result.candidate).slice(1))
		assert.ok(Math.abs(loop.segments[0].r - 2.5) < 1e-6);
});

test('Invalid edges, nonadjacent fillets, large batches and outlying computed coordinates fail before commit', () => {
	const { candidate: d, summary } = preview(blank(), [rect, hole]);
	const [a, , b] = summary.aliases.outer;
	assert.throws(() => preview(d, [fillet([a, b])]), { code: 'INVALID_PARAMETERS' });
	assert.throws(() => preview(d, [fillet([a, ...summary.aliases.center])]), { code: 'INVALID_PARAMETERS' });
	const points = Array.from({ length: 128 }, (_, i) => [Math.cos(i), Math.sin(i)]);
	assert.throws(() => preview(d, Array.from({ length: 3 }, () => ({ op: 'polygon', points }))), { code: 'INVALID_PARAMETERS' });
	assert.throws(() => preview(blank(), [{ ...rect, x: 9999 }]), { code: 'INVALID_PARAMETERS' });
	assert.throws(() => preview(blank(), [{ ...rect, layer: 'silkBottom' }]), { code: 'PERMISSION_DENIED' });
});

test('Batch diagnostics locate the invalid field without reflecting user text', () => {
	const d = blank();
	assert.throws(() => preview(d, [rect, { ...hole, diameter: 'untrusted' }, silk]), {
		code: 'INVALID_PARAMETERS',
		stage: 'validation',
		operationIndex: 1,
		field: 'diameter',
		entityIds: [],
		constraintIds: [],
	});
	assert.throws(() => preview(d, [{ ...rect, untrusted: 'untrusted' }]), (e) => {
		assert.equal(e.field, undefined);
		assert.ok(!JSON.stringify(e).includes('untrusted'));
		assert.ok(!e.message.includes('untrusted'));
		return true;
	});
	assert.throws(() => previewGeometry(d, { unit: 'inch' }, { solve }), { stage: 'validation', field: 'unit' });
	const { candidate, summary } = preview(d, [rect]);
	const [left, , right] = summary.aliases.outer;
	assert.throws(() => preview(candidate, [hole, fillet([left, right])]), {
		code: 'INVALID_PARAMETERS',
		stage: 'geometry',
		operationIndex: 1,
		field: 'edgeIds',
	});
});

test('Open contours and intersections trace to the actual batch entities and operation numbers', () => {
	const line = { op: 'line', x1: 2, y1: 3, x2: 4, y2: 5, id: 'open' };
	assert.throws(() => preview(blank(), [rect, line, hole]), {
		code: 'INVALID_CONTOUR',
		stage: 'contour',
		operationIndex: 1,
		relatedOperations: [1],
		entityIds: ['e15'],
		at: { x: 2, y: 3 },
	});
	assert.throws(() => preview(blank(), [rect, hole, { ...hole, id: 'overlap', x: 41 }]), (e) => {
		assert.equal(e.stage, 'contour');
		assert.deepEqual(e.relatedOperations, [1, 2]);
		assert.equal(e.operationIndex, undefined);
		assert.equal(e.entityIds.length, 2);
		return true;
	});
});

test('Solver diagnostics map constraint ownership and discard hidden data and untrusted exceptions', () => {
	const fail = (candidate) => {
		if (!candidate.constraints.length)
			return solve(candidate);
		const conflicts = ['outside', candidate.constraints[0].id];
		throw Object.assign(new Error('outside'), { code: 'outside', conflicts });
	};
	const ops = [hole, rect];
	assert.throws(() => preview(blank(), ops, { solve: fail, dimensions: true }), {
		code: 'CONSTRAINT_CONFLICT',
		stage: 'solver',
		operationIndex: 1,
		relatedOperations: [1],
		constraintIds: ['c11'],
	});
	assert.throws(() => preview(blank(), ops, { solve: fail }), (e) => {
		assert.equal(e.code, 'CONSTRAINT_CONFLICT');
		assert.deepEqual(e.constraintIds, []);
		assert.equal(e.relatedOperations, undefined);
		assert.ok(!JSON.stringify(e).includes('outside') && !e.message.includes('outside'));
		return true;
	});
});

test('PlaneGCS identifies the fixed circle and the dimension changed by the second operation', () => {
	const { candidate: d, summary } = preview(blank(), [{ op: 'circle', id: 'plate', x: 0, y: 0, diameter: 20 }]);
	const [id] = summary.aliases.plate;
	const lock = createRelation(d, 'fix', [id]);
	const size = rule(d, 'diameter', [id], makeDimension(d, 'diameter', [id], xy(12, 1)));
	const ops = [{ ...hole, x: 0, y: 0 }, { op: 'setDimension', dimensionId: size.id, value: 30 }];
	assert.throws(() => preview(d, ops, { dimensions: true }), {
		stage: 'solver',
		code: 'CONSTRAINT_CONFLICT',
		operationIndex: 1,
		relatedOperations: [1],
		constraintIds: [lock.id, size.id],
		entityIds: [id],
	});
	assert.equal(size.value, 20);
});

test('Rotate the complete board and scale a driven hole with PlaneGCS, retaining approved dimensions', () => {
	const { candidate: d, summary } = preview(blank(), [rect, hole]);
	const { outer, center } = summary.aliases;
	const size = rule(d, 'diameter', center, makeDimension(d, 'diameter', center, xy(45, 28)));
	const original = copy(d);
	const ops = [
		{ op: 'rotate', entityIds: outer, center: xy(40, 25), angle: 90 },
		{ op: 'scale', entityIds: center, center: xy(40, 25), factor: 2 },
	];
	const result = preview(d, ops, { dimensions: true });
	assert.equal(result.health.backend, 'PlaneGCS');
	assert.equal(result.summary.added.length, 0);
	assert.deepEqual(result.summary.changed, [...outer, ...center]);
	assert.deepEqual(result.summary.transforms.map(t => t.op), ['rotate', 'scale']);
	const b = result.summary.bounds;
	assert.ok(Math.abs(b.minX - 15) < 1e-6 && Math.abs(b.minY + 15) < 1e-6);
	assert.ok(Math.abs(b.maxX - 65) < 1e-6 && Math.abs(b.maxY - 65) < 1e-6);
	assert.ok(Math.abs(result.candidate.constraints.find(c => c.id === size.id).value - 6.4) < 1e-6);
	assert.throws(() => preview(d, [ops[1]]), { code: 'PERMISSION_DENIED', field: 'entityIds' });
	assert.throws(() => preview(d, [ops[1], ops[1]], { dimensions: true }), { code: 'INVALID_PARAMETERS', operationIndex: 1 });
	assert.deepEqual(d, original);
});

test('Transforming silk at its own anchor and making copies reports real edits without cloning PCB ownership', () => {
	const all = { scope: 'all' };
	const { candidate: d, summary: { added } } = preview(blank(), [silk], all);
	const center = xy(silk.x, silk.y);
	d.pcbEdits = [{ id: 'private', kind: 'text', key: 'silkTop', layer: 3, members: added }];
	const spin = { op: 'rotate', entityIds: added, center, angle: -45 };
	const scale = { op: 'scale', entityIds: added, center, factor: 2, copies: 2, id: 'copies' };
	const { candidate, summary } = preview(d, [spin, scale], all);
	assert.deepEqual(summary.changed, added);
	assert.deepEqual(summary.added, summary.aliases.copies);
	assert.deepEqual(summary.added.map(id => candidate.entities[id].height), [2, 4]);
	assert.ok(Math.abs(candidate.entities[added[0]].rotation - 45) < 1e-6);
	assert.deepEqual(candidate.pcbEdits, d.pcbEdits);
	assert.equal(sketchGeometry(candidate, [], 'all').entities.filter(e => e.inPlace).length, 1);
	assert.ok(!JSON.stringify(summary).includes('private'));
	const selected = { scope: 'selection', selection: added };
	assert.deepEqual(preview(d, [spin], selected).summary.changed, added);
	assert.throws(() => preview(d, [spin]), { code: 'PERMISSION_DENIED', field: 'entityIds' });
	assert.throws(() => preview(d, [scale], selected), { code: 'PERMISSION_DENIED', field: 'copies' });
	assert.throws(() => preview(d, [spin], { ...selected, selection: [] }), { code: 'PERMISSION_DENIED', field: 'entityIds' });
	assert.equal(d.entities[added[0]].rotation, 90);
});

test('Transform input validation blocks malformed pivots, parameters and copy amplification', () => {
	const { candidate: d, summary: { added } } = preview(blank(), [rect, hole, { ...hole, x: 30, id: 'other' }]);
	const rotate = { op: 'rotate', entityIds: added, center: xy(0, 0), angle: 45 };
	const scale = { op: 'scale', entityIds: added, center: xy(0, 0), factor: 2 };
	for (const [field, params] of [
		['center', { center: [0, 0] }],
		['center', { center: { x: 0, y: 0, z: 1 } }],
		['center', { center: xy(0, 10001) }],
		['entityIds', { entityIds: [] }],
		['entityIds', { entityIds: [...added, added[0]] }],
		['copies', { copies: -1 }],
		['copies', { copies: 51 }],
		['copies', { copies: 1.5 }],
		['angle', { angle: undefined }],
		['angle', { angle: Number.NaN }],
		['keepRelations', { keepRelations: 0 }],
	]) {
		assert.throws(() => preview(d, [{ ...rotate, ...params }]), { stage: 'validation', field, code: 'INVALID_PARAMETERS' });
	}
	for (const factor of [0, -1, '2', Infinity, null])
		assert.throws(() => preview(d, [{ ...scale, factor }]), { stage: 'validation', field: 'factor', code: 'INVALID_PARAMETERS' });
	assert.throws(() => preview(d, [{ ...scale, copies: 50 }], { dimensions: true }), { code: 'INVALID_PARAMETERS', field: 'copies' });
	assert.throws(() => preview(d, [{ ...rotate, layer: 'maskTop' }]), { code: 'INVALID_PARAMETERS' });
});

test('Transform cannot detach a hidden relation, move a hidden peer, or accept solver drift', () => {
	const { candidate: d, summary: { added } } = preview(blank(), [silk, { ...silk, x: 20 }], { scope: 'all' });
	const [a, b] = added;
	const selected = { scope: 'selection', selection: [a], dimensions: true };
	const rotate = { op: 'rotate', entityIds: [a], center: xy(0, 0), angle: 90, keepRelations: false };
	createRelation(d, 'horizontal', [d.entities[a].p[0], d.entities[b].p[0]]);
	const original = copy(d);
	assert.throws(() => preview(d, [rotate], selected), { code: 'PERMISSION_DENIED', field: 'keepRelations' });
	assert.deepEqual(d, original);
	assert.deepEqual(preview(d, [rotate], { scope: 'all', dimensions: true }).summary.changed, [a]);
	const mirrored = copy(d);
	mirrored.constraints = [];
	mirrored.entities[a].mirrorPeer = b;
	mirrored.entities[b].mirrorPeer = a;
	assert.throws(() => preview(mirrored, [rotate], selected), { code: 'PERMISSION_DENIED' });
	const single = preview(blank(), [silk], { scope: 'all' }).candidate;
	const drift = (doc) => {
		const health = solve(doc);
		doc.points[doc.entities[a].p[0]].x += 0.5;
		return health;
	};
	assert.throws(() => preview(single, [rotate], { ...selected, solve: drift }), { code: 'CONSTRAINT_CONFLICT', stage: 'solver', operationIndex: 0 });
});
