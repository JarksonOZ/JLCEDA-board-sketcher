import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { corner, cut, drawEntity } from '../iframe/src/commands.js';
import { blank, copy, curvatureFrame, curvePieces, dist, entity, nearestPiece, outlines, point, rule, xy } from '../iframe/src/geometry.js';
import { nativeSolve } from '../iframe/src/native.js';
import { activateSheet, addSheet, deleteSheet, projectEntities, referenceSnapSketch, reserveSheetIds, syncSketchReferences, visibleReferences } from '../iframe/src/sheets.js';
import { cutSketchSelection, pasteSketchSelection } from '../iframe/src/sketch-clipboard.js';
import { createRelation, solveModel } from '../iframe/src/solver.js';
import { boardContours } from '../iframe/src/topology.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const solve = (d, move = null) => solveModel(d, move, (doc, drag) => nativeSolve(doc, module, drag));
const shape = (d, kind, pts, options = {}) => entity(d, kind, pts.map(p => point(d, xy(...p))), options);
const end = (d, id) => curvePieces(d, d.entities[id]).at(-1).b;
const near = (a, b, tolerance = 1e-6) => assert.ok(dist(a, b) < tolerance, JSON.stringify({ a, b }));

test('Sheet IDs survive deletion, save, undo branches and old PCB output records', () => {
	const original = blank();
	let book = addSheet(original);
	assert.equal(book.sheetId, 's2');
	shape(book, 'circle', [[10, 15]], { r: 2 });
	book = activateSheet(book, 'main');
	const [target] = projectEntities(book, [...visibleReferences(book).values()], false);
	const saved = copy(book);
	book = deleteSheet(book, 's2');
	assert.deepEqual(deleteSheet(saved, 's2'), book);
	assert.equal(saved.constraints[0].broken, undefined);
	book = addSheet(copy(book));
	assert.equal(book.sheetId, 's3');
	shape(book, 'circle', [[50, 45]], { r: 9 });
	book = activateSheet(syncSketchReferences(book, solve).book, 'main');
	assert.equal(book.constraints[0].broken, true);
	near(book.points[book.entities[target].p[0]], xy(10, 15));
	assert.equal(book.entities[target].r, 2);
	assert.equal(addSheet(reserveSheetIds(original, [book.sheetSeq])).sheetId, 's4');
	assert.equal(addSheet(reserveSheetIds(original, ['s6', 'main'])).sheetId, 's7');
	const legacy = deleteSheet(saved, 's2');
	delete legacy.sheetSeq;
	assert.equal(addSheet(legacy).sheetId, 's3');
});

test('Cut transfers the selected array without deleting a shared seed or a sibling array', () => {
	const d = blank();
	const seed = shape(d, 'circle', [[10, 0]], { r: 1 });
	rule(d, 'radius', [seed], { dimension: true, value: 1 });
	d.patterns = [
		{ id: 'k4', kind: 'linear', seeds: [seed], n: 3, pitch: 15, angle: 0, skip: [] },
		{ id: 'k5', kind: 'polar', seeds: [seed], n: 4, span: Math.PI * 2, center: xy(0, 0), skip: [] },
	];
	d.seq = 5;
	const before = copy(d);
	const target = blank();
	pasteSketchSelection(target, cutSketchSelection(d, ['k4']));
	assert.deepEqual([outlines(before).length, outlines(d).length, outlines(target).length], [6, 4, 3]);
	assert.equal(d.patterns[0].kind, 'polar');
	assert.deepEqual(d.constraints, before.constraints);
	assert.equal(target.constraints.length, 1);
	solve(target);
	solve(d);
	const all = blank();
	pasteSketchSelection(all, cutSketchSelection(before, [seed, 'k4', 'k5']));
	assert.deepEqual([outlines(before).length, outlines(all).length], [0, 6]);
});

test('Rational Bézier trim keeps the original tangent and the true intersection', () => {
	const d = blank();
	const id = shape(d, 'spline', [[0, 0], [5, 10], [10, 0]], { style: 'control', weights: [1, 4, 1] });
	shape(d, 'line', [[5, -2], [5, 12]]);
	const [left] = cut(d, id, xy(8, 4), 'inside');
	near(end(d, left), xy(5, 8));
	near(curvatureFrame(d, d.entities[left])(1).v, xy(1, 0));
	assert.deepEqual(d.entities[left].weights, [1, 2.5, 2.5]);
});

test('Previously split weighted cubic B-spline trims to the original active knot spans', () => {
	const d = blank();
	const options = { style: 'control', degree: 3, weights: [1, 3, 2, 2, 3, 1], range: [0.1, 0.9] };
	const id = shape(d, 'spline', [[0, 0], [2, 4], [4, 7], [6, 7], [8, 4], [10, 0]], options);
	const at = curvatureFrame(d, d.entities[id]);
	shape(d, 'line', [[5, -2], [5, 12]]);
	const left = cut(d, id, at(0.7).p, 'inside');
	const parts = left.flatMap(k => curvePieces(d, d.entities[k], 0.0005));
	near(parts[0].a, at(0).p);
	near(parts.at(-1).b, at(0.5).p);
	for (let i = 0; i <= 50; i++) {
		const p = at(i / 100).p;
		assert.ok(parts.some(edge => dist(nearestPiece(edge, p), p) < 0.0006));
	}
	solve(d);
});

test('Periodic equation curves do not alias to their baseline at dyadic intervals', () => {
	for (const end of [128, 256]) {
		const d = blank();
		const id = shape(d, 'equation', [[0, 0], [1, 0]], { formulaY: 'sin(2*pi*x)', domainStart: 0, domainEnd: end });
		const parts = curvePieces(d, d.entities[id], 0.004);
		for (const x of [0.25, 0.75, end - 0.25]) {
			const p = xy(x, Math.sin(2 * Math.PI * x));
			assert.ok(parts.some(edge => dist(nearestPiece(edge, p), p) < 0.004));
		}
	}
});

test('Visible equation snaps and projections resolve source dimensions, variables and domains', () => {
	let d = blank();
	const circle = shape(d, 'circle', [[0, 0]], { r: 2 });
	const dim = rule(d, 'radius', [circle], { dimension: true, value: 2 });
	d.variables = `amp=${dim.id}*5\nlimit=1`;
	shape(d, 'equation', [[0, 0], [1, 0]], {
		formulaX: 't',
		formulaY: 'amp*t',
		parametric: true,
		domainStart: 0,
		domainEnd: 1,
		domainFormulaStart: '0',
		domainFormulaEnd: 'limit',
	});
	d = addSheet(d);
	const refs = visibleReferences(d);
	const [key, source] = [...refs].find(([, ref]) => ref.group.e.kind === 'equation');
	near(end(referenceSnapSketch(d, refs), key), xy(1, 10));
	d.variables = 'amp=99\nlimit=4';
	const [id] = projectEntities(d, [source], false);
	near(end(d, id), xy(1, 10));
	d.otherSheets[0].variables = 'amp=3\nlimit=2';
	d = syncSketchReferences(d, solve).book;
	near(end(d, id), xy(2, 6));
	d = deleteSheet(d, 'main');
	near(end(d, id), xy(2, 6));
});

test('PlaneGCS keeps both tangencies after dragging a fillet', () => {
	const d = blank();
	const edges = drawEntity(d, 'rect', 0, [xy(0, 0), xy(12, 8)]);
	const [arc] = corner(d, edges.slice(0, 2), 'fillet', 1, 1);
	const [center, first, last] = d.entities[arc].p;
	const stats = solve(d);
	assert.equal(stats.backend, 'PlaneGCS');
	assert.equal(stats.dof, 4);
	assert.deepEqual(stats.redundant, []);
	assert.deepEqual(stats.partiallyRedundant, []);
	solve(d, { [first]: xy(9, 0) });
	near(d.points[first], xy(9, 0));
	near(d.points[center], xy(9, 1));
	near(d.points[last], xy(10, 1));
});

test('All four corners resolve on closed loops and out-of-order multi-selections', () => {
	for (const mode of ['fillet', 'chamfer']) {
		for (const order of [[0, 1, 2, 3], [2, 1, 3, 0]]) {
			const d = blank();
			const edges = drawEntity(d, 'rect', 0, [xy(0, 0), xy(12, 8)]);
			const result = corner(d, order.map(i => edges[i]), mode, 1, 1);
			assert.equal(result.length, 4);
			assert.deepEqual(solve(d).redundant, []);
			assert.equal(boardContours(d).length, 1);
		}
	}
});

test('PlaneGCS partially redundant rows do not mark an entire fixed circle as disposable', () => {
	const d = blank();
	const id = shape(d, 'circle', [[3, 2]], { r: 4 });
	createRelation(d, 'fix', [d.entities[id].p[0]]);
	const fix = createRelation(d, 'fix', [id]);
	const stats = solve(d);
	assert.equal(stats.dof, 0);
	assert.deepEqual(stats.redundant, []);
	assert.deepEqual(stats.partiallyRedundant, [fix.id]);
});

test('Global DOF does not misclassify a fixed circle connected to one with a free radius', () => {
	const d = blank();
	const fixed = shape(d, 'circle', [[3, 2]], { r: 4 });
	const free = shape(d, 'circle', [[3, 2]], { r: 1 });
	createRelation(d, 'fix', [fixed]);
	createRelation(d, 'concentric', [fixed, free]);
	const stats = solve(d);
	assert.equal(stats.dof, 1);
	assert.ok(stats.fullyDefined.includes(fixed));
	assert.ok(stats.fullyDefined.includes(d.entities[free].p[0]));
	assert.ok(!stats.fullyDefined.includes(free));
});

test('300 independent lines with 299 fixed stay within the PlaneGCS heap and retain drag diagnostics', () => {
	const d = blank();
	const lines = Array.from({ length: 300 }, (_, i) => shape(d, 'line', [[2 * i, 0], [2 * i + 1, 0]]));
	for (const line of lines.slice(1))createRelation(d, 'fix', [line]);
	const freeEnd = d.entities[lines[0]].p[1];
	const stats = solve(d, { [freeEnd]: xy(1, 3) });
	assert.equal(stats.backend, 'PlaneGCS');
	assert.equal(stats.dof, 4);
	assert.deepEqual(stats.redundant, []);
	assert.deepEqual(stats.fullyDefined.filter(id => d.entities[id]), lines.slice(1));
	near(d.points[freeEnd], xy(1, 3));
	createRelation(d, 'parallel', [lines[0], lines.at(-1)]);
	const linked = solve(d);
	assert.equal(linked.dof, 3);
	assert.ok(Math.abs(d.points[freeEnd].y - d.points[d.entities[lines[0]].p[0]].y) < 1e-6);
});

test('Small isolated components share one native solve', () => {
	const d = blank();
	const id = shape(d, 'line', [[0, 3], [6, 3]]);
	const free = shape(d, 'circle', [[3, 2]], { r: 1 });
	createRelation(d, 'fix', [id]);
	let calls = 0;
	const stats = solveModel(d, null, (doc, move) => {
		calls++;
		return nativeSolve(doc, module, move);
	});
	assert.equal(calls, 1);
	assert.equal(stats.dof, 3);
	assert.ok(stats.fullyDefined.includes(id));
	assert.ok(!stats.fullyDefined.includes(free));
});
