import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { erase } from '../iframe/src/commands.js';
import { applyDefinitionGroups, detectDefinitionGroups } from '../iframe/src/definition-groups.js';
import { previewDefinition } from '../iframe/src/definition-preview.js';
import { dimensionInputValue, dimText } from '../iframe/src/dimension-layout.js';
import { add, blank, copy, dist, entity, outlines, point, polar, TAU, xy } from '../iframe/src/geometry.js';
import { nativeSolve } from '../iframe/src/native.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { replaceBoardGeometry } from '../iframe/src/sheets.js';
import { copySketchSelection, pasteSketchSelection } from '../iframe/src/sketch-clipboard.js';
import { createRelation, setDimensionValue, solveModel } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const native = (d, move) => nativeSolve(d, module, move);
const solve = d => solveModel(d, null, native);
const circle = (d, p, r = 1.6, layer = 'board') => entity(d, 'circle', [point(d, p)], { r, layer });
const positions = d => outlines(d).map(g => g.pieces[0]);
const options = { mode: 'parametric', datumX: 'O', datumY: 'O', offset: 4 };
const preview = (d, groups, ids = Object.keys(d.entities)) => previewDefinition(d, solve(copy(d)), options, ids, groups, native);
const close = (a, b) => Math.abs(a - b) < 1e-7;

function roundBoard(center = xy(0, 0), n = 24, angle = 0) {
	const d = blank();
	circle(d, center, 50);
	for (let i = 0; i < n; i++)
		circle(d, add(center, polar(angle + i * TAU / n, 40)));
	return d;
}

test('Confirmed 24-hole array becomes four editable drivers, no lost holes, and no PCB construction geometry', async () => {
	const d = roundBoard();
	const original = copy(d);
	const groups = detectDefinitionGroups(d);
	assert.equal(groups.length, 1);
	assert.equal(groups[0].kind, 'circular');
	assert.equal(groups[0].ids.length, 24);
	assert.match(groups[0].summary, /Ø3\.2 mm.*Ø80 mm/);
	const plan = await preview(d, groups);
	assert.deepEqual(d, original);
	assert.equal(plan.before, 75);
	assert.equal(plan.after, 0);
	assert.equal(plan.health.backend, 'PlaneGCS');
	assert.equal(plan.converted, 1);
	assert.equal(plan.added.filter(c => c.dimension).length, 4);
	assert.equal(plan.added.filter(c => c.dimension && c.groupDriver).length, 3);
	assert.ok(plan.added.every(c => c.autoDefined));
	const sketch = plan.d;
	assert.deepEqual(sketch.patterns[0].seeds, [groups[0].ids[0]]);
	const pieces = positions(sketch);
	assert.equal(pieces.length, 25);
	for (const p of positions(d))
		assert.ok(pieces.some(q => close(p.r, q.r) && dist(p.c, q.c) < 1e-7));

	const drivers = sketch.constraints.filter(c => c.dimension);
	const diameter = value => drivers.find(c => c.type === 'diameter' && close(c.value, value));
	assert.equal(dimText(sketch, diameter(3.2)), 'Ø3.2 mm × 24');
	assert.equal(dimensionInputValue(sketch, diameter(3.2)), '3.2');
	assert.equal(dimText(sketch, diameter(80)), 'Ø80 mm');
	assert.equal(dimText(sketch, diameter(100)), 'Ø100 mm');
	setDimensionValue(sketch, diameter(3.2), 4);
	setDimensionValue(sketch, diameter(80), 70);
	setDimensionValue(sketch, drivers.find(c => c.type === 'orientation'), Math.PI / 8);
	sketch.patterns[0].n = 16;
	assert.equal(solve(sketch).dof, 0);
	assert.equal(dimText(sketch, diameter(4), 2), 'Ø4.00 mm × 16');
	const output = pcbOutputs(sketch);
	assert.equal(output.length, 17);
	assert.equal(output[0].kind, 'outline');
	assert.ok(close(output[0].segments[0].r, 50));
	const holes = output.slice(1).map(o => o.segments[0]);
	assert.ok(holes.every(p => close(p.r, 2) && close(dist(p.c, d.points.O), 35)));
	assert.ok(holes.some(p => dist(p.c, polar(Math.PI / 8, 35)) < 1e-7));
});

test('直槽和圆弧槽的槽宽标注包含有效阵列数量，单槽不显示数量', () => {
	const d = blank();
	for (const kind of ['slot', 'arcslot']) {
		const pts = kind === 'slot' ? [xy(15, 0), xy(25, 0)] : [xy(0, 0), xy(35, 0), xy(0, 35)];
		const id = entity(d, kind, pts.map(p => point(d, p)), { r: 2 });
		const dim = { type: 'width', refs: [id] };
		assert.equal(dimText(d, dim), '4 mm');
		d.patterns.push({ kind: 'polar', n: 6, seeds: [id], center: xy(0, 0), span: TAU, skip: ['2'] });
		assert.equal(dimText(d, dim), '4 mm × 5');
		assert.equal(dimensionInputValue(d, dim), '4');
	}
});

test('孔径标注按种子统计有效副本，跳过实例和删除阵列后同步更新', () => {
	const d = blank();
	const a = circle(d, xy(40, 0));
	const b = circle(d, xy(30, 0));
	const dim = { type: 'diameter', refs: [a] };
	const ring = { kind: 'polar', n: 24, seeds: [a, b], center: xy(0, 0), span: TAU, skip: ['3', '9'] };
	d.patterns.push(ring);
	assert.equal(dimText(d, dim), 'Ø3.2 mm × 22');
	assert.equal(dimText(d, { ...dim, reference: true }), '(Ø3.2 mm × 22)');
	d.patterns.push({ kind: 'linear', n: 4, angle: 0, pitch: 10, seeds: [a], two: true, n2: 2, angle2: Math.PI / 2, pitch2: 10, skip: ['2,1'] });
	assert.equal(dimText(d, dim), 'Ø3.2 mm × 28');
	assert.equal(dimText(d, { ...dim, refs: [b] }), 'Ø3.2 mm × 22');
	d.patterns.shift();
	assert.equal(dimText(d, dim), 'Ø3.2 mm × 7');
	d.patterns.pop();
	assert.equal(dimText(d, dim), 'Ø3.2 mm');
});

test('PCB mil rounding preserves complete rings on reread without accepting a displaced hole', async () => {
	for (const original of [roundBoard(), roundBoard(xy(-13.145, 27.253), 17, 0.17)]) {
		const d = blank();
		for (const { source: [type, x, y, r] } of pcbOutputs(original)) {
			assert.equal(type, 'CIRCLE');
			circle(d, xy(x * 0.0254, y * 0.0254), r * 0.0254);
		}
		const groups = detectDefinitionGroups(d);
		assert.equal(groups[0].kind, 'circular');
		const plan = await preview(d, groups);
		assert.equal(plan.after, 0);
		assert.equal(plan.d.patterns[0].n, groups[0].ids.length);
		const restored = positions(plan.d);
		assert.ok(positions(d).every(p => restored.some(q => close(p.r, q.r) && dist(p.c, q.c) <= 1e-6)));
		const guide = entity(plan.d, 'line', [point(plan.d, xy(2, 7)), point(plan.d, xy(8, 7))], { construction: true });
		const reread = replaceBoardGeometry(plan.d, d);
		assert.deepEqual(reread.entities[guide], plan.d.entities[guide]);
		assert.equal(Object.keys(reread.entities).length, restored.length + 1);
		assert.equal(reread.patterns.length, 0);
		assert.equal(reread.constraints.length, 0);
		assert.equal(reread.repairQueue?.length || 0, 0);
		assert.equal(detectDefinitionGroups(reread)[0].kind, 'circular');
		d.points[d.entities[groups[0].ids[2]].p[0]].x += 0.00001;
		assert.equal(detectDefinitionGroups(d)[0].kind, 'equal');
	}
});

test('Translated circular pattern keeps its own datum and survives copying, pasting, and deletion', async () => {
	const d = roundBoard(xy(-13, 27), 7, 0.17);
	const { d: draft } = await preview(d, detectDefinitionGroups(d));
	const k = draft.patterns[0];
	assert.notEqual(k.centerRef, 'O');
	assert.notEqual(k.centerRef, Object.values(d.entities)[0].p[0]);
	const target = blank();
	const clipboard = copySketchSelection(draft, [...Object.keys(draft.entities), k.id]);
	pasteSketchSelection(target, clipboard, { at: xy(21, 4) });
	assert.equal(solve(target).dof, 0);
	assert.equal(pcbOutputs(target).length, 8);
	erase(target, [target.patterns[0].id]);
	assert.equal(target.patterns.length, 0);
	assert.equal(pcbOutputs(target).length, 2);
});

test('Unordered diagonal row is a native linear pattern, editable by pitch and count', async () => {
	const d = blank();
	const ids = [3, 1, 4, 0, 2].map(i => circle(d, xy(30 - i * 3, 12 + i * 4), 0.8, 'cutout'));
	const groups = detectDefinitionGroups(d);
	assert.equal(groups[0].kind, 'linear');
	assert.equal(groups[0].pitch, 5);
	const plan = await preview(d, groups, ids);
	assert.equal(plan.after, 0);
	assert.equal(plan.d.patterns[0].kind, 'linear');
	assert.ok(positions(d).every(p => positions(plan.d).some(q => dist(p.c, q.c) < 1e-7)));
	Object.assign(plan.d.patterns[0], { pitch: 6, n: 8 });
	const updated = positions(plan.d);
	assert.equal(updated.length, 8);
	assert.ok(close(dist(updated[0].c, updated.at(-1).c), 42));
});

test('Irregular same-size holes keep individual centers and share one diameter only after confirmation', async () => {
	const d = roundBoard(xy(0, 0), 5);
	d.points.p5.x += 0.01;
	const [g] = detectDefinitionGroups(d);
	assert.equal(g.kind, 'equal');
	const plan = await preview(d, [g]);
	const driver = plan.d.constraints.find(c => c.type === 'diameter' && close(c.value, 3.2));
	assert.equal(dimText(plan.d, driver), 'Ø3.2 mm × 5');
	setDimensionValue(plan.d, driver, 3.8);
	assert.equal(solve(plan.d).dof, 0);
	assert.equal(plan.d.patterns.length, 0);
	for (const id of g.ids) {
		const e = plan.d.entities[id];
		assert.ok(close(e.r, 1.9));
		assert.ok(dist(plan.d.points[e.p[0]], d.points[e.p[0]]) < 1e-7);
	}
});

test('An independent center hole and unchecked regular grid stay unchanged when confirming only a circle of holes', async () => {
	const d = roundBoard();
	const middle = circle(d, xy(0, 0));
	const grid = [];
	for (const x of [-7.5, 7.5, -2.5, 2.5]) {
		for (const y of [8, -8])
			grid.push(circle(d, xy(x, y), 1.2));
	}
	const groups = detectDefinitionGroups(d);
	const ring = groups.find(g => g.kind === 'circular');
	const rows = groups.find(g => g.kind === 'linear');
	assert.equal(groups.length, 2);
	assert.ok(!ring.ids.includes(middle) && ring.ids.length === 24);
	assert.equal(rows.pitch2, 16);
	const onlyRing = copy(d);
	applyDefinitionGroups(onlyRing, [ring]);
	assert.deepEqual(onlyRing.entities[middle], d.entities[middle]);
	for (const id of grid)
		assert.deepEqual(onlyRing.entities[id], d.entities[id]);
	const plan = await preview(d, groups);
	assert.equal(plan.after, 0);
	assert.equal(plan.d.patterns.length, 2);
	assert.equal(pcbOutputs(plan.d).length, 34);
	const k = plan.d.patterns.find(k => k.kind === 'linear');
	const dim = id => ({ type: 'diameter', refs: [id] });
	assert.equal(dimText(plan.d, dim(middle)), 'Ø3.2 mm');
	assert.equal(dimText(plan.d, dim(k.seeds[0])), 'Ø2.4 mm × 8');
	assert.ok(k.two && k.n === 4 && k.n2 === 2);
	assert.equal(k.pitch, 5);
	k.n2 = 3;
	k.pitch2 = 9;
	assert.throws(() => pcbOutputs(plan.d), /轮廓相交/);
	k.pitch2 = 11;
	assert.equal(pcbOutputs(plan.d).length, 38);
});

test('Scope, layers, existing references and already bound PCB entities are respected', () => {
	const d = blank();
	const ids = Array.from({ length: 12 }, (_, i) => circle(d, xy(0, 5 * i)));
	const center = i => d.entities[ids[i]].p[0];
	createRelation(d, 'fix', [ids[0]]);
	createRelation(d, 'fix', [center(1)]);
	d.pcbEdits = [{ members: [ids[2]] }];
	d.groups = [{ seeds: [ids[3]] }];
	d.patterns = [{ seeds: [ids[4]], centerRef: center(5) }];
	d.otherSheets = [{ constraints: [{ sketchReference: { sheet: 'main', entity: ids[6] } }] }];
	entity(d, 'line', [center(7), point(d, xy(5, 5))]);
	d.entities[ids[8]].construction = true;
	d.entities[ids[9]].layer = 'cutout';
	assert.deepEqual(detectDefinitionGroups(d, ids.slice(0, 11)), []);
	const groups = detectDefinitionGroups(d);
	assert.deepEqual(groups[0].ids, ids.slice(10));
	createRelation(d, 'fix', [ids[10]]);
	const before = structuredClone(d);
	assert.throws(() => applyDefinitionGroups(d, groups), /重新识别/);
	assert.deepEqual(d, before);
});
