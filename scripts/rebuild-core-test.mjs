import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { previewGeometry, sketchGeometry } from '../iframe/src/automation-geometry.js';
import { dimText } from '../iframe/src/dimension-layout.js';
import { blank, copy, dist, entity, point, polar, TAU, xy } from '../iframe/src/geometry.js';
import { decodeSource } from '../iframe/src/host.js';
import { nativeSolve } from '../iframe/src/native.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { featureCandidates, featureList, previewFeatures } from '../iframe/src/reconstruction.js';
import { solveModel } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const solve = d => solveModel(d, null, (doc, move) => nativeSolve(doc, module, move));
const request = (d, operations, grant = {}) => previewGeometry(d, { unit: 'mm', operations }, { solve, scope: 'board', dimensions: true, ...grant });
const preview = (d, features, changes = []) => previewFeatures(d, features.map(f => f.id), changes, solve);
const edit = (f, values) => ({ featureId: f.id, values });
const circle = (d, p, r = 1.5, layer = 'board') => entity(d, 'circle', [point(d, p)], { r, layer });
const close = (a, b) => Math.abs(a - b) < 0.000005;

test('Feature API grants, atomic preview, new IDs, invalid values and immutable source', () => {
	const d = plate();
	const before = structuredClone(d);
	const snapshot = sketchGeometry(d, [], 'board', true);
	const selectable = snapshot.featureCandidates.filter(f => f.kind !== 'equal');
	const choose = { op: 'rebuildFeatures', featureIds: selectable.map(f => f.id) };
	const circleId = selectable.find(f => f.kind === 'circular').id;
	const modify = { op: 'setFeature', featureId: circleId, values: { angle: 30, count: 10 } };
	assert.equal(sketchGeometry(d).features, undefined);
	assert.equal(sketchGeometry(d, [], 'selection', true).featureCandidates, undefined);
	assert.throws(() => request(d, [choose], { dimensions: false }), { code: 'PERMISSION_DENIED' });
	assert.throws(() => request(d, [choose], { scope: 'selection' }), { code: 'PERMISSION_DENIED' });
	assert.throws(() => request(d, [choose, { op: 'rectangle', x: 0, y: 0, width: 30, height: 30 }]), { operationIndex: 1 });
	assert.throws(() => request(d, [modify]), { field: 'featureId' });
	assert.throws(() => request(d, [choose, { ...modify, values: { hidden: 1 } }]), { operationIndex: 1, field: 'values' });
	assert.throws(() => request(d, [choose, { ...modify, values: { count: 0 } }]), { operationIndex: 1 });
	const { candidate, summary } = request(d, [choose, modify]);
	assert.ok(summary.removed.length > 0);
	assert.equal(summary.featureChanges.length, 8);
	assert.equal(summary.innerContours, 14);
	assert.deepEqual(d, before);
	const fresh = sketchGeometry(candidate, [], 'board', true);
	const next = fresh.features.find(f => f.kind === 'circular');
	assert.notEqual(next.id, circleId);
	assert.equal(next.params.count, 10);
	const overlap = { ...modify, featureId: next.id, values: { count: 126 } };
	assert.throws(() => request(candidate, [overlap]), { code: 'INVALID_CONTOUR', stage: 'contour', operationIndex: 0 });
	assert.ok(fresh.features.every(f => f.entityIds.every(id => fresh.entities.some(e => e.id === id))));
	assert.equal(JSON.stringify(fresh.features).includes('outline'), false);
	const sym = fresh.features.find(f => f.kind === 'symmetry');
	const change = request(candidate, [{ ...modify, featureId: next.id }, { ...modify, featureId: sym.id, values: { spacing: 70, axisX: 1 } }]);
	assert.equal(change.summary.featureChanges.length, 2);
	assert.throws(() => request(candidate, [modify]), { code: 'INVALID_PARAMETERS' });
});

function plate() {
	const d = request(blank(), [
		{ op: 'roundedRectangle', x: -50, y: -32, width: 100, height: 64, radius: 5 },
		{ op: 'slot', x: -43, y: 0, angle: 0, width: 4, length: 10 },
		{ op: 'slot', x: 33, y: 0, width: 4, length: 10 },
	]).candidate;
	for (let i = 0; i < 12; i++)
		circle(d, polar(i * TAU / 12, 20));
	for (const x of [-39, 39])
		circle(d, xy(x, 23), 2);
	const imported = blank();
	for (const output of pcbOutputs(d)) {
		const ids = decodeSource(imported, output.source, p =>
			Object.keys(imported.points).find(id => id !== 'O' && dist(imported.points[id], p) < 0.00003) || point(imported, p));
		if (output.kind === 'outline') {
			for (const id of ids)
				imported.entities[id].source = 'outline';
		}
	}
	return imported;
}

test('Imported PCB: rebuild corners, slots, mirror holes and a ring together, then edit and reload', () => {
	const d = plate();
	const original = structuredClone(d);
	const features = featureCandidates(d);
	const targets = features.filter(f => f.kind !== 'equal');
	assert.deepEqual(targets.map(f => f.kind).sort(), ['circular', 'fillet', 'fillet', 'fillet', 'fillet', 'slot', 'slot', 'symmetry']);
	const first = preview(d, targets);
	assert.deepEqual(d, original);
	assert.equal(first.updates.length, 8);
	const rebuilt = structuredClone(first.candidate);
	assert.equal(pcbOutputs(rebuilt).length, 17);
	const entries = featureList(rebuilt);
	assert.equal(entries.length, 8);
	const get = kind => entries.find(f => f.kind === kind);
	const revised = preview(rebuilt, [], [
		...entries.filter(f => f.kind === 'fillet').map(f => edit(f, { radius: 8 })),
		edit(get('slot'), { length: 16, width: 5 }),
		edit(get('symmetry'), { spacing: 74, diameter: 4.5 }),
		edit(get('circular'), { count: 8, diameter: 3.8, pitchDiameter: 36, angle: 15 }),
	]);
	const final = revised.candidate;
	const list = featureList(final);
	assert.ok(list.filter(f => f.kind === 'fillet').every(f => close(f.params.radius, 8)));
	assert.equal(final.patterns[0].n, 8);
	assert.equal(pcbOutputs(final).length, 13);
	assert.equal(solve(copy(final)).dof, revised.health.dof);
	assert.deepEqual(first.candidate, rebuilt);
	assert.throws(() => preview(rebuilt, [], [edit(get('slot'), { width: 19 })]));
	assert.throws(() => preview(rebuilt, [], [edit(get('circular'), { count: 1.5 })]));
	assert.throws(() => preview(rebuilt, [], [edit(get('circular'), { count: 126 })]));
	assert.throws(() => preview(d, features), /同一组/);
	assert.deepEqual(first.candidate, rebuilt);
});

test('An enlarged internal slot cannot silently become the new outer contour', () => {
	const d = blank();
	entity(d, 'circle', [point(d, xy(0, 0))], { r: 20, source: 'outline' });
	entity(d, 'slot', [point(d, xy(-6, 0)), point(d, xy(6, 0))], { r: 2 });
	const slot = featureList(d).find(f => f.kind === 'slot');
	const initial = pcbOutputs(d).find(o => o.kind === 'outline').segments[0].owner;
	const normal = preview(d, [], [edit(slot, { width: 5, length: 18 })]);
	assert.equal(pcbOutputs(normal.candidate).find(o => o.kind === 'outline').segments[0].owner, initial);
	assert.throws(() => preview(d, [], [edit(slot, { width: 45, length: 50 })]), /外框/);
	assert.equal(pcbOutputs(d).find(o => o.kind === 'outline').segments[0].owner, initial);
});

test('ORBIT 12 回读孔心舍入后仍识别六孔阵列，单孔偏移和缺孔时不合并', () => {
	for (const step of [0.0001 * 0.0254, 0.00001]) {
		const d = blank();
		d.pcbOutline = '[]';
		circle(d, xy(0, 0), 45);
		circle(d, xy(0, 0), 11);
		const round = v => Math.round(v / step) * step;
		const ids = Array.from({ length: 6 }, (_, i) => {
			const p = polar(i * TAU / 6, 16);
			return circle(d, xy(round(p.x), round(p.y)), 1.6);
		});
		const original = copy(d);
		const ring = featureCandidates(d).find(f => f.kind === 'circular');
		assert.equal(ring?.params.count, 6);
		assert.ok(close(ring.params.pitchDiameter, 32));
		const { candidate } = preview(d, [ring], [edit(ring, { count: 8, pitchDiameter: 34 })]);
		assert.equal(candidate.patterns[0].n, 8);
		assert.deepEqual(d, original);
		d.points[d.entities[ids[2]].p[0]].x += 0.00001;
		assert.ok(!featureCandidates(d).some(f => f.kind === 'circular'));
		delete d.entities[ids[2]];
		assert.ok(!featureCandidates(d).some(f => f.kind === 'circular'));
	}
});

test('Rereading a ring and two mounting holes of the same diameter keeps the groups separate', () => {
	const d = plate();
	for (const e of Object.values(d.entities)) {
		if (e.kind === 'circle')
			e.r = 2;
	}
	const features = featureCandidates(d);
	const ring = features.find(f => f.kind === 'circular');
	const mirrors = features.filter(f => f.kind === 'symmetry');
	assert.equal(ring.ids.length, 12);
	assert.equal(mirrors.length, 1);
	assert.ok(mirrors[0].ids.every(id => !ring.ids.includes(id)));
	const result = preview(d, [ring, ...mirrors]);
	assert.equal(pcbOutputs(result.candidate).length, 17);
});

test('Bound circular and grid cutouts retain all PCB IDs, allow parameter edits but never change count', () => {
	for (const grid of [false, true]) {
		const d = blank();
		circle(d, xy(0, 0), 50);
		d.pcbEdits = [];
		for (let i = 0; i < 8; i++) {
			const p = grid ? xy(i % 4 * 8 - 14, i < 4 ? -6 : 6) : polar(i * TAU / 8, 20);
			const id = circle(d, p, 1.25, 'cutout');
			d.pcbEdits.push({ kind: 'slot', key: 'cutout', id: `hole-${i}`, layer: 12, members: [id] });
		}
		const [candidate] = featureCandidates(d);
		assert.equal(candidate.kind, grid ? 'linear' : 'circular');
		const a = preview(d, [candidate]);
		const f = a.features[0];
		assert.equal(f.params.count, undefined);
		assert.throws(() => preview(a.candidate, [], [edit(f, { count: 6 })]));
		const b = preview(a.candidate, [], [edit(f, grid ? { pitch: 10, pitch2: 16, diameter: 3 } : { angle: 10, pitchDiameter: 36, diameter: 3 })]);
		const output = pcbOutputs(b.candidate).filter(o => o.inPlace);
		assert.deepEqual(output.map(o => o.inPlace.id), d.pcbEdits.map(e => e.id));
		assert.ok(output.every(o => close(o.segments[0].r, 1.5)));
		assert.equal(b.candidate.patterns.length, 0);
		assert.equal(dimText(b.candidate, { type: 'diameter', refs: [f.ids[3]] }), 'Ø3 mm × 8');
		assert.equal(sketchGeometry(b.candidate).entities.length, 9);
	}
});

test('Unbound row and irregular equal bores remain editable through their native references', () => {
	for (const regular of [false, true]) {
		const d = blank();
		circle(d, xy(0, 0), 50);
		for (let i = 0; i < 4; i++)
			circle(d, xy(-10 + 5 * i, regular ? 6 : i * i));
		const [f] = featureCandidates(d);
		assert.equal(f.kind, regular ? 'linear' : 'equal');
		const a = preview(d, [f], [edit(f, regular ? { count: 6, pitch: 7, diameter: 4 } : { diameter: 4 })]);
		assert.equal(pcbOutputs(a.candidate).length, regular ? 7 : 5);
		assert.ok(pcbOutputs(a.candidate).slice(1).every(o => close(o.segments[0].r, 2)));
	}
});
