import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { corner } from '../iframe/src/commands.js';
import { problems } from '../iframe/src/constraint-review.js';
import { blank, copy, dist, entity, point, rule, xy } from '../iframe/src/geometry.js';
import { decodeSource } from '../iframe/src/host.js';
import { nativeSolve } from '../iframe/src/native.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { detectFillets, editFillet, listFillets, rebuildFillet } from '../iframe/src/rebuild-fillet.js';
import { copySketchSelection, pasteSketchSelection } from '../iframe/src/sketch-clipboard.js';
import { createRelation, solveModel } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const native = (d, move) => nativeSolve(d, module, move);
const solve = d => assert.deepEqual(problems(solveModel(d, null, native)), []);
const box = [[0, 0], [40, 0], [40, 20], [0, 20]];

function board(vertices = box, angle = 0, only = []) {
	const d = blank();
	const a = Math.cos(angle);
	const b = Math.sin(angle);
	const points = vertices.map(([x, y]) => point(d, xy(a * x - b * y - 11, b * x + a * y + 4)));
	const edges = points.map((id, i) => entity(d, 'line', [id, points[(i + 1) % points.length]]));
	corner(d, only.length ? only.map(i => edges[i]) : edges, 'fillet', 2);
	return d;
}

function reread(input) {
	const [outline] = pcbOutputs(input);
	const d = blank();
	const ids = decodeSource(d, outline.source, p =>
		Object.keys(d.points).find(id => id !== 'O' && dist(d.points[id], p) < 0.00003) || point(d, p));
	for (const id of ids)
		d.entities[id].source = 'board-polyline';
	return d;
}

test('Rotated PCB outline reconstructs four tangent fillets, sharing edges but editing one radius at a time', () => {
	for (const angle of [0, 0.67, -1.859]) {
		const d = reread(board(box, angle));
		const original = copy(d);
		const features = detectFillets(d);
		assert.equal(features.length, 4);
		assert.deepEqual(d, original);
		for (const feature of features)
			rebuildFillet(d, feature);
		assert.deepEqual(d.entities, original.entities);
		assert.deepEqual(d.points, original.points);
		assert.equal(d.constraints.filter(c => c.type === 'tangent').length, 8);
		assert.equal(d.constraints.filter(c => c.type === 'radius').length, 4);
		assert.equal(detectFillets(d).length, 0);
		solve(d);
		assert.equal(listFillets(d).length, 4);
		for (const [i, feature] of features.entries()) {
			const points = copy(d.points);
			editFillet(d, feature, { radius: i + 3 });
			solve(d);
			assert.ok(Math.abs(listFillets(d)[i].params.radius - i - 3) < 1e-6);
			const allowed = d.entities[feature.ids[0]].p;
			for (const [id, p] of Object.entries(d.points)) {
				if (!allowed.includes(id))
					assert.ok(dist(points[id], p) < 1e-6);
			}
		}
		const rereadFeatures = detectFillets(reread(d));
		assert.deepEqual(rereadFeatures.map(f => Math.round(f.params.radius)).sort(), [3, 4, 5, 6]);
	}
});

test('A concave non-right notch stays tangent through repeated edits and PCB serialization', () => {
	const d = reread(board([[0, 0], [50, 0], [50, 30], [30, 30], [24, 18], [18, 30], [0, 30]], 0.972, [3, 4]));
	const [feature] = detectFillets(d);
	const arc = d.entities[feature.ids[0]];
	const cw = arc.cw;
	createRelation(d, 'tangent', [feature.ids[1], arc.id]);
	rebuildFillet(d, feature);
	assert.equal(d.constraints.length, 3);
	for (const radius of [3.3, 0.8, 2.987]) {
		editFillet(d, feature, { radius });
		solve(d);
		assert.equal(arc.cw, cw);
		assert.ok(Math.abs(detectFillets(reread(d))[0].params.radius - radius) < 1e-6);
	}
});

test('Branched, non-tangent, reversed, locked and externally bound corners cannot be converted', () => {
	const source = reread(board(box, 0, [0, 1]));
	const [feature] = detectFillets(source);
	const [arc, line] = feature.ids;
	const [center, start] = source.entities[arc].p;
	for (const change of [
		d => entity(d, 'line', [start, point(d, xy(41, -12))]),
		d => entity(d, 'circle', [center], { r: 1 }),
		(d) => { d.points[center].x += 0.01; },
		(d) => { d.entities[arc].cw = !d.entities[arc].cw; },
		(d) => { d.entities[line].construction = true; },
		(d) => { d.entities[arc].layer = 'silkTop'; },
		(d) => { d.pcbEdits = [{ members: [line] }]; },
		(d) => { d.otherSheets = [{ constraints: [{ sketchReference: { sheet: 'main', entity: arc } }] }]; },
		d => createRelation(d, 'fix', [start]),
		d => rule(d, 'radius', [arc], { value: 2, dimension: true }),
		d => rule(d, 'length', [line], { value: 38, dimension: true }),
	]) {
		const d = copy(source);
		change(d);
		const before = structuredClone(d);
		assert.equal(detectFillets(d).length, 0);
		assert.throws(() => rebuildFillet(d, feature), /重新识别/);
		assert.deepEqual(d, before);
	}
});

test('Oversized and invalid radii leave the PCB unchanged, even when shrinking an edge shared by two fillets', () => {
	const d = reread(board());
	for (const f of detectFillets(d))
		rebuildFillet(d, f);
	const [f] = listFillets(d);
	const before = copy(d);
	for (const radius of [0, -3, Number.NaN, Infinity, '5', 0.00001, 17.99999, 18, 19, 40]) {
		assert.throws(() => editFillet(d, f, { radius }), /圆角/);
		assert.deepEqual(d, before);
	}
	assert.throws(() => rebuildFillet(d, f), /重新识别/);
	createRelation(d, 'fix', [f.ids[0]]);
	assert.throws(() => editFillet(d, f, { radius: 3 }), /约束/);
});

test('Native and pasted fillets derive their editable parameters from local constraints', () => {
	const source = board(box, 0, [0, 1]);
	assert.equal(listFillets(source).length, 1);
	const target = blank();
	const clipboard = copySketchSelection(source, Object.keys(source.entities));
	pasteSketchSelection(target, clipboard, { at: xy(2, -8) });
	const [f] = listFillets(target);
	editFillet(target, f, { radius: 8 });
	solve(target);
	assert.ok(Math.abs(listFillets(target)[0].params.radius - 8) < 1e-6);
	assert.ok(Math.abs(listFillets(source)[0].params.radius - 2) < 1e-6);
});
