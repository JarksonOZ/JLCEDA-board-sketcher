import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { drawEntity } from '../iframe/src/commands.js';
import { blank, copy, curvePieces, dist, entity, outlines, point, rule, xy } from '../iframe/src/geometry.js';
import { nativeSolve } from '../iframe/src/native.js';
import { transformSketch } from '../iframe/src/sketch-transform.js';
import { createRelation, makeDimension, measure, solveModel } from '../iframe/src/solver.js';

const module = await init_planegcs_module({ locateFile: () => new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url).href });
const center = xy(1, 2);
const turn = { op: 'rotate', center, angle: 90 };
const resize = { op: 'scale', center, factor: 2 };
const near = (p, x, y) => assert.ok(dist(p, xy(x, y)) < 1e-6, `${p.x}, ${p.y} != ${x}, ${y}`);
function apply(d, ids, options) {
	const result = transformSketch(d, ids, options);
	solveModel(d, null, (part, move) => nativeSolve(part, module, move));
	result.verify(d);
	return result.ids;
}

await test('Rotate an inferred rectangle and its driving dimension around a non-origin base', () => {
	const d = blank();
	const ids = drawEntity(d, 'rect', 0, [center, xy(6, 5)]);
	const dim = rule(d, 'hdist', [ids[0]], makeDimension(d, 'hdist', [ids[0]], xy(3, 1)));
	assert.deepEqual(apply(d, ids, turn), ids);
	near(d.points[d.entities[ids[0]].p[1]], 1, 7);
	assert.equal(dim.type, 'vdist');
	assert.equal(dim.value, 5);
	near(dim.anchor, 2, 4);
	assert.equal(d.constraints[0].type, 'vertical');
	apply(d, ids, { ...turn, angle: -45 });
	assert.equal(dim.type, 'length');
	assert.ok(Math.abs(measure(d, dim) - 5) < 1e-6);
	near(d.points[d.entities[ids[0]].p[1]], 1 + 5 / Math.SQRT2, 2 + 5 / Math.SQRT2);
});

await test('Scale copies are cumulative, independently constrained and free of original PCB identity', () => {
	const d = blank();
	const [id] = drawEntity(d, 'circle', 0, [xy(3, 5), xy(5, 5)]);
	const e = d.entities[id];
	e.layer = 'silkTop';
	e.source = 'original';
	d.pcbEdits = [{ id: 'original', members: [id] }];
	rule(d, 'diameter', [id], makeDimension(d, 'diameter', [id], xy(8, 5)));
	const before = copy(e);
	const ids = apply(d, [id], { ...resize, copies: 2 });
	assert.deepEqual(e, before);
	assert.equal(ids.length, 2);
	assert.deepEqual(d.pcbEdits, [{ id: 'original', members: [id] }]);
	for (const [i, factor] of [2, 4].entries()) {
		const shape = d.entities[ids[i]];
		assert.equal(shape.layer, e.layer);
		assert.equal(shape.source, undefined);
		near(d.points[shape.p[0]], 1 + 2 * factor, 2 + 3 * factor);
		assert.equal(shape.r, 2 * factor);
		const dim = d.constraints.find(c => c.refs[0] === shape.id);
		assert.equal(dim.value, 4 * factor);
		near(dim.anchor, 1 + 7 * factor, 2 + 3 * factor);
	}
});

await test('Rotate copies retain internal constraints and leave fixed originals untouched', () => {
	const d = blank();
	const ids = drawEntity(d, 'line', 0, [center, xy(4, 2)]);
	createRelation(d, 'fix', ids);
	const copies = apply(d, ids, { ...turn, copies: 3 });
	assert.equal(copies.length, 3);
	const end = id => d.points[d.entities[id].p[1]];
	near(end(ids[0]), 4, 2);
	near(end(copies[0]), 1, 5);
	near(end(copies[1]), -2, 2);
	near(end(copies[2]), 1, -1);
	assert.equal(d.constraints.filter(c => c.type === 'fix').length, 4);
});

await test('Both operations transform circular arcs and text consistently', () => {
	const d = blank();
	const [arc] = drawEntity(d, 'arc', 0, [center, xy(4, 2), xy(1, 5)]);
	const text = entity(d, 'text', [point(d, xy(3, 2))], { layer: 'silkBottom', text: 'J1', height: 2, rotation: 10, textStyle: { lineWidth: 0.2 } });
	apply(d, [text, arc], { ...turn, angle: -90 });
	apply(d, [text, arc], { ...resize, factor: 0.5 });
	const e = d.entities[text];
	near(d.points[e.p[0]], 1, 1);
	assert.ok(Math.abs(e.rotation + 80) < 1e-7);
	assert.equal(e.height, 1);
	assert.equal(e.textStyle.lineWidth, 0.1);
	const a = d.entities[arc];
	near(d.points[a.p[0]], 1, 2);
	near(d.points[a.p[1]], 1, 0.5);
	near(d.points[a.p[2]], 2.5, 2);
	assert.equal(a.cw, false);
});

await test('Clearing Keep relations separates shared endpoints and keeps only internal links of the selection', () => {
	const d = blank();
	const [a, b, c, other] = drawEntity(d, 'rect', 0, [center, xy(6, 5)]);
	const outside = d.entities[other].p;
	const internal = d.entities[a].p[1];
	const crossing = rule(d, 'parallel', [b, other]);
	const retained = rule(d, 'length', [a], makeDimension(d, 'length', [a], xy(3, 0)));
	apply(d, [a, b, c], { ...resize, keepRelations: false });
	assert.notEqual(d.entities[a].p[0], outside[1]);
	assert.notEqual(d.entities[c].p[1], outside[0]);
	assert.equal(d.entities[b].p[0], internal);
	near(d.points[outside[0]], 1, 5);
	near(d.points[d.entities[c].p[1]], 1, 8);
	assert.ok(!d.constraints.includes(crossing));
	assert.equal(retained.value, 10);
	assert.ok(d.constraints.includes(retained));
});

await test('Keep relations honors shared endpoints, fixed positions and driven radii', () => {
	const d = blank();
	const [line] = drawEntity(d, 'line', 0, [center, xy(3, 2)]);
	const end = d.entities[line].p[1];
	const other = entity(d, 'line', [end, point(d, xy(6, 3))]);
	apply(d, [line], turn);
	near(d.points[d.entities[other].p[0]], 1, 4);
	const [circle] = drawEntity(d, 'circle', 0, [center, xy(3, 2)]);
	createRelation(d, 'fix', [circle]);
	assert.throws(() => apply(copy(d), [circle], resize), /固定/);
	assert.throws(() => apply(copy(d), [circle], { ...resize, keepRelations: false }), /固定/);
});

await test('World origin remains immutable during transforms and copies', () => {
	const d = blank();
	const line = entity(d, 'line', ['O', point(d, xy(4, 1))]);
	assert.throws(() => apply(copy(d), [line], turn), /原点/);
	const [duplicate] = apply(d, [line], { ...turn, copies: 1 });
	near(d.points[d.entities[duplicate].p[0]], 3, 1);
	apply(d, [line], { ...resize, keepRelations: false });
	near(d.points[d.entities[line].p[0]], -1, -2);
	near(d.points.O, 0, 0);
});

await test('Invalid centers, ratios, copy counts and overlapping sequences are refused', () => {
	const d = blank();
	const ids = drawEntity(d, 'line', 0, [center, xy(3, 2)]);
	for (const options of [{ ...turn, center: {} }, { ...turn, angle: Number.NaN }, { ...turn, copies: 51 }, { ...turn, copies: 4 }, { ...resize, factor: 0 }, { ...resize, factor: Infinity }, { ...resize, factor: 1, copies: 2 }])
		assert.throws(() => transformSketch(copy(d), ids, options));
});

await test('Midpoint alignments rotate with both entities and continue to refer to the midpoint', () => {
	const d = blank();
	const [line] = drawEntity(d, 'line', 0, [xy(1, 4), xy(9, 6)]);
	const [mark] = drawEntity(d, 'point', 0, [xy(3, 5)]);
	const relation = rule(d, 'horizontal', [d.entities[mark].p[0], line], { alignMidpoint: true });
	apply(d, [mark, line], { ...turn, angle: 45 });
	assert.equal(relation.type, 'axisAlignment');
	near(d.points[d.entities[mark].p[0]], 1 - Math.SQRT1_2, 2 + 5 * Math.SQRT1_2);
	apply(d, [mark, line], { ...turn, angle: 45 });
	assert.equal(relation.type, 'vertical');
	near(d.points[d.entities[mark].p[0]], -2, 4);
});

await test('An equation curve transforms through its local coordinate system without rewriting the formula', () => {
	const d = blank();
	const id = entity(d, 'equation', [point(d, center), point(d, xy(2, 2))], { formulaY: 'x*x', domainStart: 0, domainEnd: 2 });
	apply(d, [id], turn);
	apply(d, [id], resize);
	const pieces = curvePieces(d, d.entities[id]);
	near(pieces[0].a, 1, 2);
	near(pieces.at(-1).b, -7, 6);
	assert.equal(d.entities[id].formulaY, 'x*x');
});

await test('Explicit pattern selection transforms seeds, pitches, directions, centers and offsets once', () => {
	const d = blank();
	const [circle] = drawEntity(d, 'circle', 0, [xy(3, 2), xy(4, 2)]);
	const linear = { id: 'k1', kind: 'linear', seeds: [circle], n: 2, pitch: 3, angle: 0, two: true, angle2: Math.PI / 2, pitch2: 4, n2: 2 };
	const polar = { id: 'k2', kind: 'polar', seeds: [circle], n: 2, center: xy(3, 5), span: Math.PI };
	const offset = { id: 'k3', kind: 'offset', seeds: [circle], distance: 0.1 };
	d.patterns.push(linear, polar, offset);
	const all = apply(d, [circle, 'k1', 'k2', 'k3'], turn);
	apply(d, all, resize);
	near(d.points[d.entities[circle].p[0]], 1, 6);
	assert.equal(linear.pitch, 6);
	assert.equal(linear.pitch2, 8);
	near(polar.center, -5, 6);
	assert.equal(offset.distance, 0.2);
	const groups = outlines(d);
	near(groups.find(g => g.id === 'k1' && g.key === '1,1').pieces[0].c, -7, 12);
	near(groups.find(g => g.id === 'k2').pieces[0].c, -11, 6);
	const [newSeed, newPattern] = apply(d, ['k1'], { ...turn, copies: 1 });
	assert.ok(newSeed !== circle);
	assert.notEqual(newPattern, 'k1');
	assert.deepEqual(d.patterns.at(-1).seeds, [newSeed]);
	near(outlines(d).find(g => g.id === newPattern && g.key === '1,1').pieces[0].c, -9, -6);
});

await test('External pattern references must follow the selection or be explicitly released', () => {
	const d = blank();
	const [line] = drawEntity(d, 'line', 0, [center, xy(5, 2)]);
	const [circle] = drawEntity(d, 'circle', 0, [xy(3, 2), xy(4, 2)]);
	const linear = { id: 'k1', kind: 'linear', seeds: [circle], n: 2, pitch: 3, axisRef: line };
	const polar = { id: 'k2', kind: 'polar', seeds: [circle], n: 2, centerRef: 'O', span: Math.PI };
	d.patterns.push(linear, polar);
	assert.throws(() => apply(copy(d), ['k1'], turn), /参考轴/);
	assert.throws(() => apply(copy(d), ['k2'], turn), /中心点/);
	apply(d, ['k1', 'k2'], { ...turn, keepRelations: false });
	assert.equal(linear.axisRef, undefined);
	assert.equal(polar.centerRef, undefined);
	near(polar.center, 3, 1);
	near(outlines(d).find(g => g.id === 'k1').pieces[0].c, 1, 7);
});

await test('A derived sketch entity must be detached first, or copied as independent geometry', () => {
	const d = blank();
	const [id] = drawEntity(d, 'circle', 0, [center, xy(3, 2)]);
	createRelation(d, 'fix', [id]).sketchReference = { sheet: 'sheet-2', entity: 'e1' };
	assert.throws(() => apply(copy(d), [id], { ...resize, keepRelations: false }), /跨草图/);
	const [cloned] = apply(d, [id], { ...resize, copies: 1 });
	assert.equal(d.entities[cloned].r, 4);
	assert.ok(!d.constraints.some(c => c.refs.includes(cloned)));
});

await test('Transform a free point without leaving detached control points or accepting collapsed geometry', () => {
	const d = blank();
	const p = point(d, xy(3, 2));
	apply(d, [p], turn);
	near(d.points[p], 1, 4);
	const [line] = drawEntity(d, 'line', 0, [center, xy(3, 3)]);
	assert.throws(() => apply(copy(d), [d.entities[line].p[0]], { ...resize, keepRelations: false }), /定义点/);
	assert.throws(() => apply(copy(d), [line], { ...resize, factor: 1e-12 }), /重合/);
});
