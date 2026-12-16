import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { erase } from '../iframe/src/commands.js';
import { problems } from '../iframe/src/constraint-review.js';
import { blank, copy, dist, entity, point, xy } from '../iframe/src/geometry.js';
import { decodeSource } from '../iframe/src/host.js';
import { nativeSolve } from '../iframe/src/native.js';
import { inPlaceOutputs, pcbOutputs } from '../iframe/src/pcb-layers.js';
import { detectSymmetries, editSymmetry, listSymmetries, rebuildSymmetry } from '../iframe/src/rebuild-symmetry.js';
import { replaceBoardGeometry } from '../iframe/src/sheets.js';
import { copySketchSelection, pasteSketchSelection } from '../iframe/src/sketch-clipboard.js';
import { createRelation, setDimensionValue, solveModel } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
function solve(d) {
	const health = solveModel(d, null, (doc, move) => nativeSolve(doc, module, move));
	assert.deepEqual(problems(health), []);
	assert.equal(health.backend, 'PlaneGCS');
	return health;
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
const hole = (d, x, y, layer = 'board') => entity(d, 'circle', [point(d, xy(x, y))], { r: 1.6, layer });
const line = (d, a, b) => entity(d, 'line', [a, b]);
function polygon(d, coords) {
	const p = coords.map(([x, y]) => point(d, xy(x, y)));
	return p.map((a, i) => line(d, a, p[(i + 1) % p.length]));
}

test('Imported board outline and mirrored holes rebuild independently and edit together without PCB artifacts', () => {
	const source = blank();
	polygon(source, [[-30, -20], [50, -20], [50, 20], [-30, 20]]);
	hole(source, -8, 5);
	hole(source, 28, 5);
	const d = blank();
	const weld = p => Object.keys(d.points).find(id => id !== 'O' && dist(p, d.points[id]) < 1e-6) || point(d, p);
	for (const out of pcbOutputs(source)) {
		const ids = decodeSource(d, out.source, weld);
		if (out.kind === 'outline') {
			for (const id of ids)
				d.entities[id].source = 'perimeter';
		}
	}
	const before = copy(d);
	const options = detectSymmetries(d);
	assert.equal(options.length, 3);
	const vertical = options.find(f => f.params.axisY !== undefined);
	const alternative = copy(d);
	rebuildSymmetry(alternative, vertical);
	editSymmetry(alternative, vertical, { spacing: 48, axisY: 3 });
	solve(alternative);
	near(listSymmetries(alternative)[0].params.spacing, 48);
	const found = options.filter(f => f !== vertical);
	assert.deepEqual(d, before);
	assert.equal(found.length, 2);
	for (const f of found)
		assert.equal(rebuildSymmetry(d, f), f.id);
	solve(d);
	for (const [id, p] of Object.entries(before.points))
		assert.ok(dist(p, d.points[id]) < 1e-6);
	assert.deepEqual(detectSymmetries(d), []);
	assert.deepEqual(pcbOutputs(d).map(o => o.source), pcbOutputs(before).map(o => o.source));
	const features = listSymmetries(copy(d));
	assert.deepEqual(features.map(f => f.id), found.map(f => f.id));
	const pair = features.find(f => f.params.diameter);
	const outline = features.find(f => !f.params.diameter);
	editSymmetry(d, pair, { spacing: 48, axisX: -3, diameter: 4 });
	editSymmetry(d, outline, { spacing: 90, axisX: -3 });
	solve(d);
	assert.equal(pcbOutputs(d).length, 3);
	const lines = Object.values(d.entities).filter(e => e.source);
	for (const e of lines) {
		for (const id of e.p)
			near(Math.abs(d.points[id].x + 3), 45);
	}
	for (const id of pair.ids.slice(0, 2)) {
		const c = d.entities[id];
		near(c.r, 2);
		near(Math.abs(d.points[c.p[0]].x + 3), 24);
		near(d.points[c.p[0]].y, 5);
	}
	const reset = replaceBoardGeometry(d, before);
	assert.equal(Object.keys(reset.entities).length, 6);
	assert.equal(reset.constraints.length, 0);
	assert.equal(reset.repairQueue?.length || 0, 0);
	assert.equal(detectSymmetries(reset).length, 3);
});

test('Horizontal mirror axis drives native hole diameters, spacing and copied relationships', () => {
	const d = blank();
	const top = hole(d, 7, 16);
	const bottom = hole(d, 7, -4);
	const [f] = detectSymmetries(d);
	assert.deepEqual(f.params, { axisY: 6, spacing: 20, diameter: 3.2 });
	rebuildSymmetry(d, f);
	assert.equal(solve(d).dof, 1);
	setDimensionValue(d, d.constraints.find(c => c.type === 'vdist'), 30);
	setDimensionValue(d, d.constraints.find(c => c.type === 'diameter'), 3.8);
	solve(d);
	near(d.points[d.entities[top].p[0]].y, 21);
	near(d.points[d.entities[bottom].p[0]].y, -9);
	near(d.entities[top].r, 1.9);
	near(d.entities[bottom].r, 1.9);
	const target = blank();
	pasteSketchSelection(target, copySketchSelection(d, listSymmetries(d)[0].ids), { at: xy(-12, 24) });
	solve(target);
	const [copied] = listSymmetries(target);
	editSymmetry(target, copied, { axisY: -6, spacing: 10 });
	solve(target);
	near(listSymmetries(target)[0].params.axisY, -6);
	near(listSymmetries(d)[0].params.axisY, 6);
	const before = structuredClone(d);
	assert.throws(() => editSymmetry(d, f, { spacing: 2 }), /中心距/);
	assert.throws(() => editSymmetry(d, f, { axisY: Infinity }), /无效/);
	assert.deepEqual(d, before);
});

test('Reversed segments and a polygon vertex on its axis create no redundant symmetric relations', () => {
	const d = blank();
	const a = line(d, point(d, xy(-10, 3)), point(d, xy(-6, 6)));
	const b = line(d, point(d, xy(6, 6)), point(d, xy(10, 3)));
	polygon(d, [[-6, 20], [0, 25], [6, 20], [4, 15], [-4, 15]]);
	const found = detectSymmetries(d);
	assert.equal(found.length, 2);
	for (const f of found)
		rebuildSymmetry(d, f);
	solve(d);
	const pair = listSymmetries(d).find(f => f.ids.includes(a));
	editSymmetry(d, pair, { axisX: 3, spacing: 26 });
	solve(d);
	near(d.points[d.entities[a].p[0]].x, -10);
	near(d.points[d.entities[b].p[1]].x, 16);
	assert.ok(d.constraints.some(c => c.type === 'coincident'));
});

test('Single-hole in-place bindings keep their native identities when adjusting mirrored spacing', () => {
	const d = blank();
	const ids = [-20, 20].map(x => hole(d, x, 8, 'cutout'));
	d.pcbEdits = ids.map(id => ({ kind: 'slot', key: 'cutout', layer: 12, id: `pcb-${id}`, members: [id] }));
	const [f] = detectSymmetries(d);
	rebuildSymmetry(d, f);
	editSymmetry(d, f, { spacing: 30 });
	solve(d);
	const result = inPlaceOutputs(d);
	assert.deepEqual(result.map(o => o.inPlace.id), d.pcbEdits.map(e => e.id));
	for (const part of result)
		near(Math.abs(part.segments[0].c.x), 15);
});

test('Confirming several irregular rows does not reinterpret remaining hole pairs as an array', () => {
	const d = blank();
	for (const y of [-10, -3, 10]) {
		hole(d, -10, y);
		hole(d, 10, y);
	}
	const pairs = detectSymmetries(d);
	assert.equal(pairs.length, 3);
	for (const pair of pairs)
		rebuildSymmetry(d, pair);
	solve(d);
	assert.equal(listSymmetries(d).length, 3);
});

test('Removing a contour segment invalidates the feature without discarding unrelated constraints', () => {
	const d = blank();
	const ids = polygon(d, [[3, 2], [35, 2], [35, 24], [3, 24]]);
	const [feature] = detectSymmetries(d);
	rebuildSymmetry(d, feature);
	solve(d);
	erase(d, [ids[0]]);
	solve(d);
	assert.ok(d.constraints.some(c => c.type === 'symmetric'));
	assert.deepEqual(listSymmetries(d), []);
	assert.throws(() => editSymmetry(d, feature, { spacing: 70 }), /重新识别/);
});

test('Selecting two independent holes overrides full-grid recognition without moving the rest', () => {
	const d = blank();
	const selected = [];
	for (const y of [-12, 0, 12]) {
		const row = [-20, 20].map(x => hole(d, x, y));
		if (!y)
			selected.push(...row);
	}
	const before = structuredClone(d);
	assert.deepEqual(detectSymmetries(d, undefined), []);
	assert.deepEqual(detectSymmetries(d, selected.slice(0, 1)), []);
	const [found] = detectSymmetries(d, selected);
	assert.deepEqual(found.ids, selected);
	rebuildSymmetry(d, found);
	editSymmetry(d, found, { spacing: 36, diameter: 3, axisX: -1 });
	solve(d);
	for (const e of Object.values(before.entities)) {
		if (!selected.includes(e.id)) {
			assert.deepEqual(d.entities[e.id], e);
			assert.deepEqual(d.points[e.p[0]], before.points[e.p[0]]);
		}
	}
	assert.deepEqual(listSymmetries(d)[0].params, { axisX: -1, spacing: 36, diameter: 3 });
});

test('Bound or non-mirrored geometry, unrelated layers and complete regular arrays are skipped', () => {
	const d = blank();
	const left = hole(d, -4, 8);
	hole(d, 4, 8);
	const [candidate] = detectSymmetries(d);
	createRelation(d, 'fix', [left]);
	const original = copy(d);
	assert.throws(() => rebuildSymmetry(d, candidate), /重新识别/);
	assert.deepEqual(d, original);
	hole(d, -4, 13, 'silkTop');
	hole(d, 4, 13, 'silkTop');
	const wall = polygon(d, [[0, 0], [32, 0], [32, 4], [0, 4]]);
	createRelation(d, 'horizontal', [wall[0]]);
	polygon(d, [[5, 4], [5, 10], [15, 10], [13, 6]]);
	assert.deepEqual(detectSymmetries(d), []);
	const array = blank();
	for (const x of [-8, 0, 8]) {
		for (const y of [-4, 4])
			hole(array, x, y);
	}
	assert.deepEqual(detectSymmetries(array), []);
});
