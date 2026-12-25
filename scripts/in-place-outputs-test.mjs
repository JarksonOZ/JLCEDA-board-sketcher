import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { blank, entity, point, xy } from '../iframe/src/geometry.js';
import { nativeEditSource } from '../iframe/src/in-place-source.js';
import { inPlaceOutputs, pcbOutputs } from '../iframe/src/pcb-layers.js';
import { addSheet, importPCBEdits } from '../iframe/src/sheets.js';
import { copySketchSelection, cutSketchSelection, pasteSketchSelection } from '../iframe/src/sketch-clipboard.js';

function shape(d, layer, kind, coords, data) {
	return entity(d, kind, coords.map(([x, y]) => point(d, xy(x, y))), { layer, ...data });
}
function edit(d, kind, key, layer, members) {
	const rows = d.pcbEdits ??= [];
	const entry = { id: `old-${rows.length}`, kind, layer, key, members };
	rows.push(entry);
	return entry;
}

await test('Only explicit members edit originals. Pattern copies and ordinary imported sources remain ordinary outputs', () => {
	const d = blank();
	const seed = shape(d, 'silkTop', 'line', [[5.08, 2.54], [-2.54, -5.08]]);
	const record = edit(d, 'line', 'silkTop', 3, [seed]);
	shape(d, 'silkTop', 'circle', [[2, 3]], { r: 1, source: record.id });
	d.patterns.push({ id: 'k1', kind: 'linear', seeds: [seed], n: 3, pitch: 12, angle: 0 });
	const [item] = inPlaceOutputs(d);
	assert.equal(item.inPlace, record);
	assert.deepEqual(item.source, [200, 100, 'L', -100, -200]);
	assert.equal(item.kind, 'line');
	assert.equal(item.owner, seed);
	const all = pcbOutputs(d);
	assert.deepEqual(all.filter(o => o.inPlace), [item]);
	assert.deepEqual(all.filter(o => !o.inPlace).map(o => o.kind), ['stroke', 'stroke', 'stroke']);
	assert.equal(all.filter(o => o.owner === 'k1').length, 2);
});

await test('Re-reading editable artwork updates only originals. References stay out of the book', () => {
	const draft = blank();
	const top = shape(draft, 'silkTop', 'text', [[12, 7]], { text: 'J1', height: 1 });
	const bottom = shape(draft, 'silkBottom', 'line', [[1, 2], [2, 3]]);
	edit(draft, 'text', 'silkTop', 3, [top]);
	edit(draft, 'line', 'silkBottom', 4, [bottom]);
	const d = blank();
	const local = shape(d, 'silkTop', 'circle', [[0, 0]], { r: 1 });
	for (let i = 0; i < 3; i++) {
		importPCBEdits(d, draft, ['silkTop'], true);
		assert.equal(Object.keys(d.entities).length, 2);
		assert.deepEqual(pcbOutputs(d).map(o => o.kind), ['text', 'stroke']);
		assert.equal(d.pcbEdits.length, 1);
	}
	importPCBEdits(d, draft, []);
	assert.deepEqual(Object.keys(d.entities), [local]);
	assert.equal(inPlaceOutputs(d).length, 0);
});

await test('Cut transfers the original PCB binding once. Copy creates a separate sketch entity', () => {
	const d = blank();
	const t = shape(d, 'silkTop', 'text', [[10, 7]], { text: 'J1', height: 1 });
	const binding = edit(d, 'text', 'silkTop', 3, [t]);
	const copied = copySketchSelection(d, [t]);
	const cut = cutSketchSelection(d, [t]);
	const target = addSheet(d);
	assert.throws(() => pasteSketchSelection(target, cut, { layer: 'silkBottom' }), /保留原层/);
	pasteSketchSelection(target, cut, { at: xy(21, 10) });
	assert.equal(inPlaceOutputs(target)[0].inPlace.id, binding.id);
	assert.throws(() => pasteSketchSelection(target, cut), /已在草图/);
	pasteSketchSelection(target, copied);
	assert.equal(pcbOutputs(target).length, 2);
	assert.equal(inPlaceOutputs(target).length, 1);
});

await test('Arcs retain the original direction. An open mask polyline stays a single polyline', () => {
	const d = blank();
	const arc = shape(d, 'maskBottom', 'arc', [[0, 0], [2.54, 0], [0, -2.54]], { cw: true });
	edit(d, 'arc', 'maskBottom', 6, [arc]);
	const a = shape(d, 'maskTop', 'line', [[0, 0], [5.08, 0]]);
	const b = shape(d, 'maskTop', 'line', [[5.08, 0], [5.08, 2.54]]);
	edit(d, 'stroke', 'maskTop', 5, [a, b]);
	const [first, second] = pcbOutputs(d);
	assert.deepEqual(first.source, [100, 0, 'ARC', -90, 0, -100]);
	assert.deepEqual(second.source, [0, 0, 'L', 200, 0, 200, 100]);
	assert.equal(second.kind, 'stroke');
	d.points[d.entities[b].p[0]].y = 0.5;
	assert.throws(() => pcbOutputs(d), /连续/);
});

await test('禁止区域仅与同层禁止区域组成内外环，跨层重叠和挖槽各自独立', () => {
	const d = blank();
	for (const key of ['keepoutTop', 'keepoutBottom', 'keepout', 'cutout']) {
		for (const r of [10, 8])
			shape(d, key, 'circle', [[20, 15]], { r });
	}
	const items = pcbOutputs(d);
	assert.deepEqual(items.map(e => [e.kind, e.layer, e.source.length]), [
		['keepout', 1, 2],
		['keepout', 2, 2],
		['keepout', 12, 2],
		['slot', 12, 2],
	]);
});

await test('旧草图中单层禁止区域的副本保留原层，异常值或不匹配的原位层号中止放置', () => {
	const d = blank();
	for (const pcbLayerId of [1, 2, 15, 44])
		shape(d, 'keepout', 'circle', [[20, 15]], { r: 10, singleLayerKeepout: true, pcbLayerId });
	assert.deepEqual(pcbOutputs(d).map(e => e.layer), [1, 2, 15, 44]);
	const e = Object.values(d.entities)[0];
	delete e.pcbLayerId;
	assert.throws(() => pcbOutputs(d), /原始层号/);
	e.layer = 'keepoutTop';
	edit(d, 'keepout', e.layer, 2, [e.id]);
	assert.throws(() => pcbOutputs(d), /原位编辑不能更换/);
});

await test('Nested islands and holes stay in the same region, a silkscreen fill stays a fill, and single-layer keepouts retain their layer', () => {
	const d = blank();
	const circles = (key, radii) => radii.map(r => shape(d, key, 'circle', [[20, 15]], { r }));
	const ids = circles('maskTop', [10, 8, 3, 1]);
	edit(d, 'mask', 'maskTop', 5, ids);
	edit(d, 'mask', 'silkBottom', 4, circles('silkBottom', [10, 8]));
	edit(d, 'keepout', 'keepout', 2, circles('keepout', [10, 8]));
	edit(d, 'keepout', 'keepout', 15, circles('keepout', [10]));
	edit(d, 'slot', 'cutout', 12, circles('cutout', [10]));
	edit(d, 'stroke', 'maskTop', 5, circles('maskTop', [2.54]));
	const all = pcbOutputs(d);
	assert.equal(all.length, 6);
	assert.equal(all[0].source.length, 4);
	assert.equal(all[0].segments.length, 4);
	assert.equal(all[1].kind, 'mask');
	assert.equal(all[1].source.length, 2);
	assert.equal(all[2].layer, 2);
	assert.equal(all[3].layer, 15);
	assert.equal(all[4].kind, 'slot');
	assert.equal(all[5].source[0], 'CIRCLE');
	assert.equal(all[5].source[3], 100);
	d.entities[ids[1]].r = 10;
	assert.throws(() => inPlaceOutputs(d), /重叠/);
});

await test('Native text uses normal formatting, while the edited group cannot switch layer, type, mode or construction', () => {
	const d = blank();
	const id = shape(d, 'silkBottom', 'text', [[-2.54, 5.08]], { text: 'J1', rotation: 90, height: 1.27 });
	const source = pcbOutputs(d)[0].source;
	edit(d, 'text', 'silkBottom', 4, [id]);
	assert.deepEqual(pcbOutputs(d)[0].source, source);
	for (const change of [{ layer: 'silkTop' }, { construction: true }, { textStyle: { mode: 'outline' } }, { kind: 'point' }]) {
		const altered = structuredClone(d);
		Object.assign(altered.entities[id], change);
		assert.throws(() => pcbOutputs(altered), /原位/);
	}
	d.pcbEdits[0].layer = 3;
	assert.throws(() => inPlaceOutputs(d), /图层/);
});

await test('A partial or duplicate original cannot fall through into new output. A completely removed group is unlinked', () => {
	const d = blank();
	const a = shape(d, 'silkTop', 'line', [[0, 0], [2, 0]]);
	const b = shape(d, 'silkTop', 'line', [[2, 0], [2, 8]]);
	edit(d, 'stroke', 'silkTop', 3, [a, b]);
	edit(d, 'line', 'silkTop', 3, [a]);
	assert.throws(() => inPlaceOutputs(d), /重复/);
	d.pcbEdits.pop();
	delete d.entities[b];
	assert.throws(() => pcbOutputs(d), /部分/);
	delete d.entities[a];
	assert.deepEqual(inPlaceOutputs(d), []);
	shape(d, 'silkTop', 'circle', [[0, 0]], { r: 1 });
	assert.equal(pcbOutputs(d)[0].inPlace, undefined);
});

await test('Group import ignores unrelated invalid geometry but requires closed areas for in-place fills', () => {
	const d = blank();
	const line = shape(d, 'maskTop', 'line', [[0, 0], [10, 0]]);
	shape(d, 'board', 'circle', [[0, 0]], { r: 0 });
	const row = edit(d, 'stroke', 'maskTop', 5, [line]);
	assert.equal(inPlaceOutputs(d).length, 1);
	assert.throws(() => pcbOutputs(d), /半径/);
	row.kind = 'mask';
	assert.throws(() => inPlaceOutputs(d), /开口/);
});

const inverted = { y: -1, rectangleY: 1, angle: -1 };
function native(kind, original, baseline, source, convert = () => assert.fail('unexpected conversion')) {
	return nativeEditSource({ kind, source, inPlace: { original, baseline, members: ['e1'] } }, inverted, isDeepStrictEqual, convert);
}

await test('Preserve native rectangles, circles, angles and Bézier curves when all rings move by one vector', () => {
	const raw = [
		['R', 7, 14, 15, 30, 25, 2],
		['CIRCLE', 5, -3, 4],
		[0, 0, 'C', 1, 5, 3, 6, 2, 7, 'ARC', 90, 1, 4, 'CARC', -90, 5, 6, 'L', 8, 9, 0, 0],
	];
	const unchanged = structuredClone(raw);
	const base = [[1, 2, 'L', 3, 4, 5, 6], ['CIRCLE', 5, 3, 4], [0, 0, 'L', 2, -7]];
	const moved = [[11, 22, 'L', 13, 24, 15, 26], ['CIRCLE', 15, 23, 4], [10, 20, 'L', 12, 13]];
	assert.equal(native('slot', raw, base, base), raw);
	assert.deepEqual(native('slot', raw, base, moved), [
		['R', 17, 34, 15, 30, 25, 2],
		['CIRCLE', 15, -23, 4],
		[10, -20, 'C', 11, -15, 13, -14, 12, -13, 'ARC', 90, 11, -16, 'CARC', -90, 15, -14, 'L', 18, -11, 10, -20],
	]);
	assert.deepEqual(raw, unchanged);
	moved[1][3] += 1;
	assert.throws(() => native('slot', raw, base, moved), /整体平移/);
	assert.throws(() => native('mask', raw[0], base[0], [1, 2, 'L', 3, 7, 5, 6]), /整体平移/);
});

await test('Native endpoint and text coordinates bypass polygon axes. Only a reshaped polygon invokes conversion', () => {
	const line = [1, 2, 'L', 3, 4];
	const moved = [11, 22, 'L', 13, 24];
	assert.deepEqual(native('line', line, line, moved), moved);
	assert.deepEqual(native('stroke', [1, -2, 'L', 3, -4], line, moved), [11, -22, 'L', 13, -24]);
	const arc = [1, 2, 'ARC', -90, 3, 4];
	const changed = [1, 2, 'ARC', 75, 6, 5];
	assert.deepEqual(native('arc', arc, arc, changed), changed);
	const label = ['TEXT', 10, -20, 'C', 50, 30, false];
	assert.deepEqual(native('text', label, label, ['TEXT', 14, 15, 'C', 50, 30, false]), ['TEXT', 14, 15, 'C', 50, 30, false]);
	assert.deepEqual(native('text', label, label, ['TEXT', 10, -20, 'D', 60, 30, false]), ['TEXT', 10, -20, 'D', 60, 30, false]);
	const converted = native('stroke', [1, -2, 'ARC', 90, 3, -4], arc, changed, (path, axes) => {
		assert.equal(axes, inverted);
		assert.equal(path, changed);
		return [1, -2, 'ARC', -75, 6, -5];
	});
	assert.deepEqual(converted, [1, -2, 'ARC', -75, 6, -5]);
});
