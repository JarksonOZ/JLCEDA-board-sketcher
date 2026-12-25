import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { drawScene } from '../iframe/src/canvas.js';
import { corner, cut, drawEntity } from '../iframe/src/commands.js';
import { locksForRound, problems, repairOptions, solveEdit } from '../iframe/src/constraint-review.js';
import { planDefinition } from '../iframe/src/fully-define.js';
import { blank, copy, curvatureFrame, curvePieces, dist, entity, nearestPiece, outlines, point, rule, xy } from '../iframe/src/geometry.js';
import { layerColor, pcbLayerColors } from '../iframe/src/layer-colors.js';
import { nativeSolve } from '../iframe/src/native.js';
import { layerLabel, layers, pcbOutputs, textPlacement } from '../iframe/src/pcb-layers.js';
import { activateSheet, addSheet, deleteSheet, projectEntities, referenceSnapSketch, reserveSheetIds, syncSketchReferences, visibleReferences } from '../iframe/src/sheets.js';
import { defaultShortcuts, isMac, keyChord, loadShortcuts, shortcutAction } from '../iframe/src/shortcuts.js';
import { copySketchSelection, cutSketchSelection, pasteSketchSelection } from '../iframe/src/sketch-clipboard.js';
import { calibratePicture, dragPicture, pictureContains, pictureCorners } from '../iframe/src/sketch-picture.js';
import { snapCandidates } from '../iframe/src/snaps.js';
import { addConcentricGroup, createRelation, entityMobility, makeDimension, selectionDof, sharedTangentPoint, solveModel } from '../iframe/src/solver.js';
import { boardContours } from '../iframe/src/topology.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const native = (doc, drag) => nativeSolve(doc, module, drag);
const solve = (d, move = null) => solveModel(d, move, native);
const shape = (d, kind, pts, options = {}) => entity(d, kind, pts.map(p => point(d, xy(...p))), options);
const end = (d, id) => curvePieces(d, d.entities[id]).at(-1).b;
const near = (a, b, tolerance = 1e-6) => assert.ok(dist(a, b) < tolerance, JSON.stringify({ a, b }));

test('Shortcuts keep explicitly cleared bindings and reject invalid or duplicate assignments', () => {
	const tools = { rotate: {}, scale: {}, line: {} };
	assert.deepEqual(loadShortcuts(undefined, tools), defaultShortcuts);
	assert.deepEqual(loadShortcuts({}, tools), {});
	const keys = loadShortcuts({ rotate: 'Q', scale: 'Q', line: 'Escape', unknown: 'L', paste: 'Ctrl+B' }, tools);
	assert.deepEqual(keys, { rotate: 'Q', paste: 'Ctrl+B' });
	assert.equal(shortcutAction(keys, keyChord({ key: 'q' })), 'rotate');
	assert.equal(shortcutAction(keys, keyChord({ key: 'b', ctrlKey: true })), 'paste');
	assert.equal(keyChord({ key: 'q', isComposing: true }), '');
	assert.equal(keyChord({ key: 'q', keyCode: 229 }), '');
	assert.equal(keyChord({ key: '!', code: 'Digit1', shiftKey: true }), 'Shift+1');
	assert.equal(shortcutAction(defaultShortcuts, keyChord({ key: 'v', metaKey: isMac, ctrlKey: !isMac })), 'paste');
});

test('A single driving diameter resizes all eight polar instances without moving their centers', () => {
	const d = blank();
	const seed = shape(d, 'circle', [[0, 17]], { r: 1.6 });
	const diameter = rule(d, 'diameter', [seed], { dimension: true, value: 3.2 });
	d.patterns.push({ id: 'k8', kind: 'polar', seeds: [seed], n: 8, span: Math.PI * 2, centerRef: 'O' });
	solve(d);
	const centers = outlines(d).map(g => g.pieces[0].c);
	assert.equal(centers.length, 8);
	diameter.value = 3.5;
	solve(d);
	for (const [i, g] of outlines(d).entries()) {
		assert.ok(Math.abs(g.pieces[0].r * 2 - 3.5) < 1e-6);
		assert.ok(dist(g.pieces[0].c, centers[i]) < 1e-6);
	}
});

test('Rotated picture handles keep the opposite corner fixed and calibrate about the first pick', () => {
	const pic = Object.freeze({ x: 15, y: -8, angle: 0.7, width: 40, ratio: 0.5, initialWidth: 30 });
	const corners = pictureCorners(pic);
	const moved = dragPicture(pic, 'move', xy(-23, 40));
	near(moved, xy(-8, 32));
	for (const [i, p] of corners.entries()) {
		const j = (i + 2) % 4;
		const anchor = corners[j];
		const resized = dragPicture(pic, i, xy(p.x - anchor.x, p.y - anchor.y));
		near(pictureCorners(resized)[j], anchor);
		assert.ok(Math.abs(resized.width - 80) < 1e-8);
		assert.equal(resized.ratio, pic.ratio);
		assert.equal(resized.angle, pic.angle);
	}
	const center = ({ x, y }, p) => xy((x + p.x) / 2, (y + p.y) / 2);
	const a = center(corners[0], corners[2]);
	assert.ok(pictureContains(pic, a));
	assert.ok(!pictureContains(pic, xy(-100, 100)));
	const calibrated = calibratePicture(pic, a, corners[2], 7.5);
	const points = pictureCorners(calibrated);
	near(center(points[0], points[2]), a);
	assert.ok(Math.abs(dist(points[2], a) - 7.5) < 1e-8);
	assert.equal(calibrated.initialWidth, 30);
	assert.throws(() => calibratePicture(pic, a, a, 10), /不同的点/);
	assert.throws(() => calibratePicture(pic, a, corners[2], 0), /大于零/);
});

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

test('Paste by base point moves driving dimensions, fixed geometry and the local origin together', async () => {
	const d = blank();
	const edges = drawEntity(d, 'rect', 0, [xy(0, 0), xy(30, 20)]);
	const { d: source } = await define(d);
	const before = copy(source);
	const clip = copySketchSelection(source, edges);
	clip.base = xy(15, 10);
	const target = blank();
	target.unit = 'mil';
	const placed = pasteSketchSelection(target, clip, { at: xy(100, 50), layer: 'silkTop' });
	const health = solve(target);
	assert.deepEqual([health.dof, problems(health)], [0, []]);
	assert.deepEqual(target.points.O, xy(0, 0));
	assert.deepEqual(source, before);
	assert.ok(placed.every(id => target.entities[id].layer === 'silkTop'));
	near(target.points[target.entities[placed[0]].p[0]], xy(85, 40));
	const dims = target.constraints.filter(c => c.dimension);
	const original = source.constraints.filter(c => c.dimension);
	assert.equal(dims.length, 2);
	for (const [i, c] of dims.entries()) {
		assert.equal(c.value, original[i].value);
		near(c.anchor, xy(original[i].anchor.x + 85, original[i].anchor.y + 40));
	}
	const next = pasteSketchSelection(target, copySketchSelection(target, placed), { at: xy(-15, 20) });
	assert.equal(solve(target).dof, 0);
	near(target.points[target.entities[next[0]].p[0]], xy(-15, 20));
	near(target.points[target.entities[placed[0]].p[0]], xy(85, 40));
	const originalPosition = pasteSketchSelection(target, clip);
	solve(target);
	near(target.points[target.entities[originalPosition[0]].p[0]], xy(0, 0));
	assert.equal(target.entities[originalPosition[0]].layer, 'board');
	cutSketchSelection(target, [...placed, ...next, ...originalPosition]);
	assert.deepEqual(target.points, { O: xy(0, 0) });
	assert.deepEqual(target.constraints, []);
});

test('Cut and place preserves fixed points, block insertion, pattern origin and layer restrictions', () => {
	const d = blank();
	const seed = shape(d, 'circle', [[4, 2]], { r: 1, layer: 'silkTop' });
	createRelation(d, 'fix', [seed]);
	d.patterns = [{ id: 'k4', kind: 'polar', seeds: [seed], centerRef: 'O', n: 4, span: Math.PI * 2 }];
	d.groups = [{ id: 'g5', kind: 'block', seeds: [seed], base: xy(4, 3) }];
	d.seq = 5;
	const clip = cutSketchSelection(d, [seed, 'k4']);
	const before = copy(clip);
	const [id] = pasteSketchSelection(d, clip, { at: xy(9, -1), layer: 'silkBottom' });
	assert.equal(solve(d).dof, 0);
	assert.equal(d.entities[id].layer, 'silkBottom');
	near(d.points[d.entities[id].p[0]], xy(9, -1));
	near(d.groups[0].base, xy(9, 0));
	near(d.patterns[0].center, xy(5, -3));
	near(outlines(d)[1].pieces[0].c, xy(3, 1));
	assert.deepEqual(clip, before);
	const text = shape(d, 'text', [[5, 3]], { text: 'A', height: 1, layer: 'silkTop' });
	const words = copySketchSelection(d, [text]);
	const current = copy(d);
	assert.throws(() => pasteSketchSelection(d, words, { layer: 'board' }), /文字/);
	assert.throws(() => pasteSketchSelection(d, words, { layer: 'other' }), /图层/);
	assert.deepEqual(d, current);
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

test('PCB line snaps stay external and converted lettering keeps its visual orientation across layers', () => {
	const sheet = blank();
	const line = shape(sheet, 'line', [[2, 6], [10, 6]], { layer: 'maskTop' });
	const label = shape(sheet, 'text', [[4, 10]], {
		layer: 'silkBottom',
		text: 'R7',
		height: 1.2,
		rotation: 30,
		textUnit: 'mm',
		textStyle: { align: 5 },
	});
	const refs = new Map(outlines(sheet, true).map(group => [`pcb/${group.id}`, { sheet, group, pcb: true }]));
	const d = { ...blank(), drawLayer: 'silkTop' };
	// 故意让本地直线与 PCB 直线使用相同的 ID。
	assert.equal(shape(d, 'line', [[2, 3], [10, 3]]), line);
	const before = copy(d);
	const snap = referenceSnapSketch(d, refs);
	const [middle] = snapCandidates(snap, xy(6, 6), 0.1, { midpoints: true });
	assert.equal(middle.mid, `pcb/${line}`);
	near(end(snap, line), xy(10, 3));
	assert.deepEqual(d, before);
	assert.equal(pcbOutputs(d).length, 1);

	const [edge, text] = projectEntities(d, [...refs.values()], false);
	near(end(d, edge), xy(10, 6));
	assert.equal(d.entities[edge].layer, 'silkTop');
	assert.equal(d.entities[text].layer, 'silkTop');
	assert.equal(d.entities[text].text, 'R7');
	assert.notEqual(d.entities[text].textStyle, sheet.entities[label].textStyle);
	assert.deepEqual(textPlacement(d, { e: d.entities[text] }), textPlacement(sheet, { e: sheet.entities[label] }));
	assert.deepEqual(d.constraints, []);
	d.drawLayer = 'board';
	const [retained] = projectEntities(d, [refs.get(`pcb/${label}`)], false);
	assert.equal(d.entities[retained].layer, 'silkBottom');
	sheet.points[sheet.entities[line].p[1]].y = 20;
	near(end(syncSketchReferences(d, solve).book, edge), xy(10, 6));
});

test('两圆分担 X、Y，双弧共弦，跨层同心保留驱动和整图、选区的自由度差异', () => {
	const d = blank();
	const center = () => point(d, xy(40, 25));
	const a = point(d, xy(32.6, 25));
	const b = point(d, xy(47.4, 25));
	const inner = entity(d, 'circle', [center()], { r: 2.5 });
	const upper = entity(d, 'arc', [center(), a, b], { cw: true, layer: 'keepout' });
	const lower = entity(d, 'arc', [center(), b, a], { cw: true, layer: 'keepout' });
	const outer = entity(d, 'circle', [center()], { r: 9.9, layer: 'keepout' });
	const text = shape(d, 'text', [[14, 21]], { text: 'TEST', height: 4, layer: 'silkTop', rotation: 0 });
	const dimension = (type, refs, reference = false) => rule(d, type, refs, makeDimension(d, type, refs, xy(15, 40), reference));
	const ids = [inner, upper, lower, outer];
	const items = new Map();
	dimension('diameter', [inner]);
	dimension('diameter', [outer]);
	dimension('radius', [upper]);
	dimension('hdist', ['O', d.entities[inner].p[0]]);
	dimension('vdist', ['O', d.entities[outer].p[0]]);
	dimension('radius', [lower], true);
	const health = solve(d);
	assert.equal(health.dof, 9);
	assert.equal(selectionDof(d, ids, items), 7);
	assert.deepEqual([...items.values()], [1, 4, 4, 1]);
	assert.equal(selectionDof(d, [d.entities[inner].p[0], d.entities[outer].p[0]]), 2);
	assert.equal(entityMobility(d, text).dof, 2);
	const original = copy(d);
	const relations = addConcentricGroup(d, ids);
	assert.equal(relations.length, 3);
	const after = solveEdit(d, health, relations, native, original);
	assert.equal(after.dof, 4);
	assert.deepEqual(problems(after), []);
	assert.equal(selectionDof(d, ids, items), 2);
	assert.deepEqual([...items.values()], [0, 2, 2, 0]);
	assert.throws(() => addConcentricGroup(d, ids), /同心关系/);
	d.constraints.find(c => c.type === 'hdist').value = 41;
	assert.equal(solve(d).dof, 4);
	for (const id of ids)
		near(d.points[d.entities[id].p[0]], xy(41, 25));
	near(d.points[d.entities[text].p[0]], xy(14, 21));
});

test('绘制层取色只覆盖可用的 PCB 色值，挖槽独立，浅深主题互不覆盖', () => {
	const keys = Object.keys(layers);
	for (const theme of ['light', 'dark'])
		assert.equal(new Set(keys.map(k => layerColor(k, { theme }))).size, keys.length);
	const palette = pcbLayerColors([
		{ id: 1, color: '#ff0000' },
		{ id: 2, color: '808000' },
		{ id: 3, color: '#FFFFFF' },
		{ id: 4, color: '' },
		{ id: 5, color: '#zzzzzz' },
		{ id: 11, color: '#AFAFAF' },
		{ id: 12, color: '#0080c0' },
		{ id: 42, color: '#FF00FF' },
	]);
	assert.deepEqual(palette, { keepoutTop: '#ff0000', keepoutBottom: '#808000', silkTop: '#ffffff', edge: '#afafaf', keepout: '#0080c0' });
	const prefs = { theme: 'light', colors: { light: { cutout: '#123456', ...palette } } };
	assert.equal(layerColor('board', prefs), '#afafaf');
	assert.equal(layerColor('cutout', prefs), '#123456');
	assert.notEqual(layerColor('silkTop', { ...prefs, theme: 'dark' }), '#ffffff');
});

test('新建图形、文字和 PCB 参考层共用图层色，保留选中和冲突反馈', () => {
	const d = blank();
	const id = shape(d, 'circle', [[5, 5]], { layer: 'silkTop', r: 2 });
	shape(d, 'text', [[2, 3]], { layer: 'silkTop', text: 'J1', height: 2, rotation: 0 });
	const pcbReference = blank();
	shape(pcbReference, 'circle', [[1, 1]], { layer: 'silkTop', r: 1 });
	const prefs = { theme: 'light', colors: { light: { silkTop: '#ffffff' } } };
	const render = (ctx = {}) => {
		const svg = {};
		drawScene(svg, { w: 500, h: 400, ox: 20, oy: 360, s: 12 }, d, prefs, {
			selection: [],
			picks: [],
			overDefined: new Set(),
			fullyDefined: new Set(),
			pcbReference,
			...ctx,
		});
		return svg.innerHTML;
	};
	const svg = render();
	assert.match(svg, /data-pcb-layer="silkTop" style="--guide:#ffffff"/);
	assert.match(svg, /stroke-width="1.9" fill="none" stroke="#ffffff"/);
	assert.match(svg, /<text [^>]*fill="#ffffff"/);
	assert.match(svg, /stroke-opacity=".75" stroke-width="3.5"/);
	assert.match(render({ selection: [id] }), /stroke-width="2.4" fill="none" stroke="var\(--sel\)"/);
	assert.match(render({ conflicts: [id] }), /stroke-width="1.9" fill="none" stroke="var\(--error\)"/);
});

test('内层禁止区域的副本默认保留层号，明确指定目标层后按目标层放置', () => {
	const sheet = blank();
	const id = shape(sheet, 'circle', [[4, 5]], { r: 1, layer: 'keepout', singleLayerKeepout: true, pcbLayerId: 15 });
	const clip = copySketchSelection(sheet, [id]);
	for (const [layer, expected] of [[null, 15], ['keepoutTop', 1], ['keepoutBottom', 2], ['keepout', 12]]) {
		const target = blank();
		const [copy] = pasteSketchSelection(target, clip, { layer });
		assert.equal(pcbOutputs(target)[0].layer, expected);
		const e = target.entities[copy];
		assert.equal(layerLabel(e.layer, e.pcbLayerId), layer ? layers[layer] : '内层1禁止区域');
	}
});

test('Single-layer PCB keepouts support center snaps and construction copies without widening the prohibition', () => {
	const sheet = blank();
	const id = shape(sheet, 'circle', [[4, 5]], { r: 1, layer: 'keepout', singleLayerKeepout: true });
	const entry = { sheet, group: outlines(sheet, true)[0], pcb: true };
	const d = { ...blank(), drawLayer: 'keepout' };
	const snap = referenceSnapSketch(d, new Map([[`pcb/${id}`, entry]]));
	const [center] = snapCandidates(snap, xy(4, 5), 0.1, { centers: true });
	assert.equal(center.ref, `pcb/${id}/${sheet.entities[id].p[0]}`);
	const before = copy(d);
	assert.throws(() => projectEntities(d, [entry], false), /单层禁止区域/);
	assert.deepEqual(d, before);
	const [guide] = projectEntities(d, [entry]);
	assert.equal(d.entities[guide].construction, true);
	assert.deepEqual(d.constraints, []);
	assert.throws(() => pcbOutputs(d), /请先绘制可放置的草图实体/);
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

test('Fix restores stored arc and slot geometry without redundant endpoint coordinates', () => {
	for (const cw of [false, true]) {
		for (const kind of ['arc', 'arcslot']) {
			const d = blank();
			const slot = kind === 'arcslot';
			const id = shape(d, kind, [[1, 9], [-999, 9], [1, 1009]], slot ? { cw, r: 2 } : { cw });
			const [center, start, last] = d.entities[id].p;
			assert.equal(solve(d).dof, slot ? 6 : 5);
			const { fixed } = createRelation(d, 'fix', [id]);
			const saved = copy(d);
			saved.points[start].y -= 0.1; // 让已保存端点的极角跨过 atan2 的 ±π 分界线。
			saved.points[last].x += 0.5;
			saved.points[center].x += 0.5;
			if (slot)
				saved.entities[id].r = 3;
			const stats = solve(saved);
			assert.equal(stats.backend, 'PlaneGCS');
			assert.equal(stats.dof, 0);
			assert.deepEqual(stats.redundant, []);
			assert.deepEqual(stats.partiallyRedundant, []);
			saved.entities[id].p.forEach((p, i) => near(saved.points[p], fixed.pts[i]));
			if (slot)
				assert.ok(Math.abs(saved.entities[id].r - 2) < 1e-6);
		}
	}
});

test('Fix accounts for an arc center or endpoint at the permanent origin', () => {
	for (const pts of [[null, [4, 3], [3, 4]], [[3, 4], null, [6, 8]], [[3, 4], [6, 8], null]]) {
		const d = blank();
		const arc = entity(d, 'arc', pts.map(p => p ? point(d, xy(...p)) : 'O'), { cw: true });
		assert.equal(solve(d).dof, 3);
		createRelation(d, 'fix', [arc]);
		const stats = solve(d);
		assert.equal(stats.dof, 0);
		assert.deepEqual(stats.partiallyRedundant, []);
		assert.deepEqual(stats.redundant, []);
	}
});

function arcCutout() {
	const d = blank();
	const left = shape(d, 'line', [[-77, -2], [-77, 62]]);
	const right = shape(d, 'line', [[-13, -2], [-13, 62]]);
	const arc = shape(d, 'arc', [[-45, 30], [-60, 15], [-30, 15]], { cw: true });
	const [, a, b] = d.entities[arc].p;
	const [bl, tl] = d.entities[left].p;
	const [br, tr] = d.entities[right].p;
	entity(d, 'line', [tl, tr]);
	entity(d, 'line', [bl, a]);
	entity(d, 'line', [br, b]);
	createRelation(d, 'fix', [left]);
	createRelation(d, 'fix', [right]);
	return { d, arc, a, b };
}

test('Fixing the 270-degree cutout fully defines its shared lines and preserves real overlaps', () => {
	const { d, arc, a, b } = arcCutout();
	assert.equal(solve(d).dof, 5);
	const freeArc = copy(d);
	createRelation(d, 'fix', [arc]);
	const stats = solve(d, { [a]: xy(-50, 11) });
	assert.equal(stats.dof, 0);
	assert.deepEqual(stats.redundant, []);
	assert.deepEqual(stats.partiallyRedundant, []);
	assert.ok(Object.keys(d.entities).every(id => stats.fullyDefined.includes(id)));
	near(d.points[a], xy(-60, 15));
	assert.equal(boardContours(d).length, 1);
	createRelation(freeArc, 'fix', [a]);
	createRelation(freeArc, 'fix', [b]);
	assert.equal(solve(freeArc).dof, 1);
	const fix = createRelation(freeArc, 'fix', [arc]);
	assert.deepEqual(solve(freeArc).partiallyRedundant, [fix.id]);
});

function define(d, scope = 'all', selection = [], mode = 'smart') {
	return planDefinition(d, { scope, selection, mode, datum: 'O', offset: 1 }, native);
}

test('All three definition modes preserve the 270-degree cutout and its existing locks', async () => {
	for (const mode of ['smart', 'dimensions', 'quick']) {
		const { d } = arcCutout();
		const original = structuredClone(d);
		const plan = await define(d, 'all', [], mode);
		assert.deepEqual(d, original);
		assert.deepEqual([plan.before, plan.after], [5, 0]);
		assert.deepEqual(copy(plan.d.constraints.slice(0, d.constraints.length)), copy(d.constraints));
		assert.ok(plan.added.length > 0);
		assert.equal(plan.added.some(c => c.type === 'fix'), mode === 'quick');
		if (mode === 'dimensions')
			assert.ok(plan.added.every(c => c.dimension && !c.reference));
		const stats = solve(plan.d);
		assert.equal(stats.backend, 'PlaneGCS');
		assert.equal(stats.dof, 0);
		assert.deepEqual(problems(stats), []);
		for (const [id, p] of Object.entries(d.points))
			near(plan.d.points[id], p);
		assert.equal(boardContours(plan.d).length, 1);
		assert.deepEqual((await define(plan.d, 'all', [], mode)).added, []);
	}
});

test('Loop, selection and under-defined scopes leave other contours and layers free', async () => {
	const { d, arc } = arcCutout();
	const outer = Object.keys(d.entities);
	const hole = shape(d, 'circle', [[-71, 51]], { r: 1 });
	const silk = shape(d, 'line', [[-77, -2], [-77, 62]], { layer: 'silkTop' });
	const loop = await define(d, 'loop', [arc]);
	assert.deepEqual(new Set(loop.ids), new Set(outer));
	assert.deepEqual([loop.before, loop.after, solve(loop.d).dof], [5, 0, 7]);
	const local = await define(loop.d, 'selection', [hole]);
	assert.deepEqual(local.ids, [hole]);
	assert.deepEqual([local.before, local.after, solve(local.d).dof], [3, 0, 4]);
	const rest = await define(local.d, 'under');
	assert.deepEqual(rest.ids, [silk]);
	assert.ok(rest.added.some(c => c.type === 'vertical'));
	assert.deepEqual([rest.before, rest.after, solve(rest.d).dof], [4, 0, 0]);
	assert.deepEqual((await define(rest.d, 'under')).added, []);
});

test('Smart definition anchors the origin and produces independently editable width and height', async () => {
	const d = blank();
	const corners = [[0, 0], [35, 0], [35, 25], [0, 25]].map(([x, y]) => point(d, xy(x, y)));
	for (const [i, id] of corners.entries())
		entity(d, 'line', [id, corners[(i + 1) % 4]]);
	const plan = await define(d);
	assert.deepEqual(plan.added.filter(c => c.dimension).map(c => c.value), [35, 25]);
	plan.added.find(c => c.type === 'hdist').value = 40;
	const stats = solve(plan.d);
	assert.equal(stats.dof, 0);
	assert.deepEqual(problems(stats), []);
	near(plan.d.points[corners[0]], xy(0, 0));
	near(plan.d.points[corners[2]], xy(40, 25));
});

test('A picked datum must belong to the scope or already be located, and cancellation discards trials', async () => {
	const d = blank();
	const a = shape(d, 'circle', [[-12, 8]], { r: 2 });
	const b = shape(d, 'circle', [[4, 1]], { r: 3 });
	const datum = d.entities[a].p[0];
	const original = copy(d);
	const options = { scope: 'selection', selection: [b], mode: 'dimensions', datum };
	await assert.rejects(planDefinition(d, options, native), /基准点/);
	assert.equal(await planDefinition(d, {}, native, () => true), null);
	assert.deepEqual(d, original);
	createRelation(d, 'fix', [datum]);
	const plan = await planDefinition(d, options, native);
	assert.deepEqual([plan.before, plan.after, plan.health.dof], [3, 0, 1]);
	assert.equal(plan.added.filter(c => c.refs.includes(datum)).length, 2);
});

test('Definition skips empty sketches and rejects ambiguous loops and redundant inputs', async () => {
	assert.deepEqual((await define(blank())).added, []);
	const { d, arc, a } = arcCutout();
	await assert.rejects(define(d, 'selection', [a]), /定义点/);
	shape(d, 'line', [[-77, -2], [-80, -2]]);
	await assert.rejects(define(d, 'loop', [arc]), /分叉|开口/);
	createRelation(d, 'fix', [a]);
	createRelation(d, 'fix', [arc]);
	const original = structuredClone(d);
	await assert.rejects(define(d), /冗余|过定义|重复/);
	assert.deepEqual(d, original);
});

test('A fixed arc still diagnoses existing driving radii and incompatible dimensions', () => {
	const d = blank();
	const arc = shape(d, 'arc', [[1, 1], [6, 1], [1, 6]]);
	const radius = rule(d, 'radius', [arc], { dimension: true, value: 5 });
	const fix = createRelation(d, 'fix', [arc]);
	assert.deepEqual(solve(d).partiallyRedundant, [fix.id]);
	radius.value = 6;
	assert.throws(() => solve(d), err => err.conflicts.includes(radius.id) && err.conflicts.includes(fix.id));
});

test('Center and radius locks leave arc endpoints free to slide on the circle', () => {
	for (const [mode, dof] of [['center', 3], ['radius', 4], ['both', 2]]) {
		const d = blank();
		const arc = shape(d, 'arc', [[1, 1], [6, 1], [1, 6]], { cw: true });
		const [center, a, b] = d.entities[arc].p;
		const before = solve(d);
		const added = locksForRound(d, arc, mode, 4);
		const result = solveEdit(d, before, added, native);
		assert.equal(result.dof, dof);
		assert.deepEqual(problems(result), []);
		if (mode !== 'radius')
			assert.deepEqual(added.find(c => c.type === 'fix').refs, [center]);
		if (mode !== 'center') {
			const radius = added.find(c => c.type === 'radius');
			assert.ok(radius.dimension && !radius.reference);
			assert.equal(radius.value, 5);
		}
		if (mode === 'both') {
			solve(d, { [a]: xy(5, 4), [b]: xy(-2, 5) });
			near(d.points[a], xy(5, 4));
			near(d.points[b], xy(-2, 5));
			near(d.points[center], xy(1, 1));
		}
	}
});

test('Combined circle lock only adds missing controls and respects the fixed origin', () => {
	for (const fixedRadius of [false, true]) {
		const d = blank();
		const circle = entity(d, 'circle', [fixedRadius ? point(d, xy(4, 6)) : 'O'], { r: 3 });
		if (fixedRadius)
			rule(d, 'radius', [circle], { dimension: true, value: 3 });
		const before = solve(d);
		const added = locksForRound(d, circle, 'both', 2);
		assert.deepEqual(added.map(c => c.type), [fixedRadius ? 'fix' : 'radius']);
		const result = solveEdit(d, before, added, native);
		assert.equal(result.dof, 0);
		assert.deepEqual(problems(result), []);
		assert.throws(() => locksForRound(d, circle, 'both', 2));
	}
});

function rejectedReview(pending, before, added) {
	let review;
	assert.throws(() => solveEdit(pending, before, [added], native), (error) => {
		review = error.review;
		return !!review && review.hits.includes(added.id);
	});
	assert.deepEqual(review.ids, [added.id]);
	assert.notEqual(review.pending, pending);
	return review;
}

test('Review replaces a redundant arc lock with a radius without changing either input', () => {
	const d = blank();
	const arc = shape(d, 'arc', [[1, 1], [6, 1], [1, 6]], { cw: true });
	const [, a, b] = d.entities[arc].p;
	createRelation(d, 'fix', [a]);
	createRelation(d, 'fix', [b]);
	const before = solve(d);
	const saved = structuredClone(d);
	const pending = copy(d);
	const fix = createRelation(pending, 'fix', [arc]);
	const review = rejectedReview(pending, before, fix);
	const snapshot = structuredClone(review);
	const options = repairOptions(d, before, review, native, 3);
	const replacement = options.find(o => o.id === fix.id && o.action === '用半径尺寸替代固定');
	assert.ok(replacement);
	assert.deepEqual(replacement.d.constraints.map(c => c.type), ['fix', 'fix', 'radius']);
	assert.equal(replacement.d.constraints.at(-1).value, 5);
	assert.equal(replacement.result.dof, 0);
	assert.deepEqual(problems(solve(replacement.d)), []);
	assert.deepEqual(d, saved);
	assert.deepEqual(review, snapshot);
});

test('A point sliding around a fixed center and radius can be located with one coordinate', () => {
	for (const start of [[6, 1], [1, 6]]) {
		const d = blank();
		const arc = shape(d, 'arc', [[1, 1], start, [-4, 1]]);
		const pointId = d.entities[arc].p[1];
		locksForRound(d, arc, 'both', 3);
		const before = solve(d);
		const pending = copy(d);
		const review = rejectedReview(pending, before, createRelation(pending, 'fix', [pointId]));
		const [option] = repairOptions(d, before, review, native, 3);
		assert.equal(option.d.constraints.at(-1).type, start[0] === 6 ? 'vdist' : 'hdist');
		assert.equal(option.result.dof, 1);
		assert.equal(entityMobility(option.d, pointId).dof, 0);
		assert.deepEqual(problems(option.result), []);
		near(option.d.points[pointId], d.points[pointId]);
	}
});

test('Review never removes a driving dimension needed by an equation curve', () => {
	const d = blank();
	const circle = shape(d, 'circle', [[1, 1]], { r: 5 });
	const radius = rule(d, 'radius', [circle], { dimension: true, value: 5 });
	shape(d, 'equation', [[0, 0], [1, 0]], { formulaY: `${radius.id}*x`, domainStart: 0, domainEnd: 1 });
	const before = solve(d);
	const pending = copy(d);
	const fix = createRelation(pending, 'fix', [circle]);
	const review = rejectedReview(pending, before, fix);
	const options = repairOptions(d, before, review, native, 3);
	assert.ok(!options.some(o => o.id === radius.id));
	assert.doesNotThrow(() => outlines(d, true));
});

test('Old partial redundancy cannot hide a new diameter driver on a fixed circle', () => {
	const d = blank();
	const circle = shape(d, 'circle', [[2, 3]], { r: 5 });
	rule(d, 'hdist', ['O', d.entities[circle].p[0]], { dimension: true, value: 2 });
	createRelation(d, 'fix', [circle]);
	rule(d, 'radius', [circle], { dimension: true, value: 5 });
	const before = solve(d);
	assert.equal(before.dof, 0);
	const pending = copy(d);
	const extra = rule(pending, 'diameter', [circle], { dimension: true, value: 10 });
	assert.throws(() => solveEdit(pending, before, [extra], native, d), e => !!e.review);
});

test('Duplicate and conflicting driving radii can each become reference dimensions', () => {
	for (const value of [5, 6]) {
		const d = blank();
		const circle = shape(d, 'circle', [[1, 1]], { r: 5 });
		const old = rule(d, 'radius', [circle], { dimension: true, value: 5, expression: '5' });
		const before = solve(d);
		const saved = structuredClone(d);
		const pending = copy(d);
		const added = rule(pending, 'radius', [circle], { dimension: true, value, expression: String(value) });
		const review = rejectedReview(pending, before, added);
		if (value !== 5)
			assert.ok(review.hits.includes(old.id));
		const options = repairOptions(d, before, review, native, 3);
		for (const id of [old.id, added.id]) {
			const choice = options.find(o => o.id === id && o.action === '改为参考');
			assert.ok(choice);
			const reference = choice.d.constraints.find(c => c.id === id);
			assert.ok(reference.reference && !reference.expression);
			assert.equal(choice.d.constraints.filter(c => !c.reference).length, 1);
			assert.deepEqual(problems(solve(choice.d)), []);
			assert.equal(choice.d.entities[circle].r, id === old.id ? value : 5);
		}
		assert.deepEqual(d, saved);
	}
});

test('An arc lock and a driving radius can coexist after converting the dimension to reference', () => {
	for (const lockFirst of [false, true]) {
		const d = blank();
		const arc = shape(d, 'arc', [[1, 1], [6, 1], [1, 6]]);
		const lock = doc => createRelation(doc, 'fix', [arc]);
		const dim = doc => rule(doc, 'radius', [arc], { dimension: true, value: 5 });
		const prior = lockFirst ? lock(d) : dim(d);
		const before = solve(d);
		const saved = structuredClone(d);
		const pending = copy(d);
		const added = lockFirst ? dim(pending) : lock(pending);
		const review = rejectedReview(pending, before, added);
		const options = repairOptions(d, before, review, native, 3);
		const choice = options.find(o => o.id === (lockFirst ? added.id : prior.id) && o.action === '改为参考');
		assert.ok(choice);
		assert.ok(choice.d.constraints.find(c => c.type === 'radius').reference);
		assert.equal(choice.result.dof, 0);
		assert.deepEqual(problems(choice.result), []);
		assert.deepEqual(d, saved);
	}
});

test('Existing redundant locks allow unrelated edits and can be repaired without losing definition', () => {
	const d = blank();
	const arc = shape(d, 'arc', [[1, 1], [6, 1], [1, 6]]);
	const circle = shape(d, 'circle', [[20, 20]], { r: 4 });
	for (const pointId of d.entities[arc].p.slice(1))
		createRelation(d, 'fix', [pointId]);
	const fix = createRelation(d, 'fix', [arc]);
	const before = solve(d);
	assert.deepEqual(problems(before), [fix.id]);
	const saved = structuredClone(d);
	const edit = copy(d);
	const result = solveEdit(edit, before, locksForRound(edit, circle, 'both', 2), native);
	assert.deepEqual(problems(result), [fix.id]);
	assert.equal(result.dof, 0);
	const options = repairOptions(d, before, { pending: d, ids: [], hits: [fix.id] }, native, 3);
	assert.ok(options.some(o => o.action === '用半径尺寸替代固定'));
	for (const choice of options) {
		assert.equal(choice.result.dof, before.dof);
		assert.deepEqual(problems(choice.result), []);
	}
	assert.deepEqual(d, saved);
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

test('捕捉圆心只生成同心，圆心坐标与两个直径分别驱动，改坐标后两圆一起移动', () => {
	const d = blank();
	const first = shape(d, 'circle', [[40, 25]], { r: 2.5 });
	const [center] = snapCandidates(d, xy(40.01, 25), 0.1, { centers: true }, null, 'circle');
	const [second] = drawEntity(d, 'circle', 0, [center, xy(47.4, 25)], { infer: true });
	assert.deepEqual(d.constraints.map(c => [c.type, ...c.refs]), [['concentric', first, second]]);
	assert.equal(solve(d).dof, 4);
	const dimension = (type, refs) => rule(d, type, refs, makeDimension(d, type, refs, xy(50, 28)));
	const refs = ['O', d.entities[first].p[0]];
	const x = dimension('hdist', refs);
	dimension('vdist', refs);
	assert.equal(solve(d).dof, 2);
	dimension('diameter', [first]);
	dimension('diameter', [second]);
	x.value = 42;
	const health = solve(d);
	assert.equal(health.dof, 0);
	assert.deepEqual(problems(health), []);
	for (const id of [first, second])
		near(d.points[d.entities[id].p[0]], xy(42, 25));
});

test('圆弧圆心可与原点切换捕捉，关闭推断、参考图形和计算圆心不会自动绑定', () => {
	const d = blank();
	const options = { centers: true, points: true };
	const [origin] = snapCandidates(d, xy(0, 0), 0.1, options);
	const [arc] = drawEntity(d, 'arc', 0, [origin, xy(6, 0), xy(0, 6)], { infer: true });
	const candidates = snapCandidates(d, xy(0, 0), 0.1, options, null, 'circle');
	assert.deepEqual(candidates.map(c => c.snapType), ['origin', 'center']);
	const center = candidates[1];
	const [circle] = drawEntity(d, 'circle', 0, [center, xy(3, 0)], { infer: true });
	const [other] = drawEntity(d, 'arc', 0, [center, xy(-5, 0), xy(0, -5)], { infer: true });
	assert.deepEqual(d.constraints.map(c => c.type), ['coincident', 'concentric', 'concentric']);
	assert.deepEqual(d.constraints.slice(1).map(c => c.refs), [[arc, circle], [arc, other]]);
	assert.deepEqual(problems(solve(d)), []);
	drawEntity(d, 'circle', 0, [center, xy(2, 0)], { infer: false });
	drawEntity(d, 'circle', 0, [xy(0, 0), xy(8, 0)], { infer: true });
	drawEntity(d, 'circle', 0, [{ ...center, ref: `pcb/${arc}/${center.ref}` }, xy(10, 0)], { infer: true });
	drawEntity(d, 'circle', 1, [center, xy(4, 0), xy(2, 2)], { infer: true });
	drawEntity(d, 'circle', 2, [center, xy(8, 0)], { infer: true });
	assert.equal(d.constraints.length, 3);
});

test('原点延长线与圆心到象限点只添加一次水平或竖直限制', () => {
	for (const axis of ['horizontal', 'vertical']) {
		const d = blank();
		const opts = { points: true, guides: true, orthogonal: true };
		const [start] = snapCandidates(d, xy(0, 0), 0.1, opts);
		const [finish] = snapCandidates(d, axis === 'horizontal' ? xy(20, 0) : xy(0, 20), 0.1, opts, start, 'line');
		const [line] = drawEntity(d, 'line', 0, [start, finish], { infer: true });
		assert.deepEqual(d.constraints.filter(c => c.type === axis).map(c => c.refs), [[line]]);
		const health = solve(d);
		assert.equal(health.dof, 1);
		assert.deepEqual(problems(health), []);
	}
	for (const reverse of [true, false]) {
		const d = blank();
		shape(d, 'circle', [[4, 5]], { r: 3 });
		const [center] = snapCandidates(d, xy(4, 5), 0.1, { centers: true });
		const [end] = snapCandidates(d, xy(7, 5), 0.1, { quadrants: true });
		drawEntity(d, 'line', 0, reverse ? [end, center] : [center, end], { infer: true });
		const health = solve(d);
		assert.equal(health.dof, 3);
		assert.deepEqual(problems(health), []);
	}
});

test('端点吸附切点时相切独立生效，切点须由实际重合关系确定', () => {
	for (const kind of ['circle', 'arc']) {
		const d = blank();
		const id = kind === 'circle' ? shape(d, kind, [[20, 20]], { r: 5 }) : shape(d, kind, [[20, 20], [15, 20], [25, 20]]);
		const a = xy(10, 12);
		const [b] = snapCandidates(d, xy(21.351, 15.186), 0.1, { tangents: true }, a, 'line');
		const [line] = drawEntity(d, 'line', 0, [a, b], { infer: true });
		assert.deepEqual(d.constraints.map(c => c.type), ['coincident', 'tangent']);
		const health = solve(d);
		assert.equal(health.backend, 'PlaneGCS');
		assert.equal(health.dof, kind === 'circle' ? 5 : 7);
		assert.deepEqual(problems(health), []);
		const target = d.entities[line];
		const contact = () => sharedTangentPoint(d, target, d.entities[id]);
		assert.equal(contact(), target.p[1]);
		createRelation(d, 'fix', [id]);
		const start = createRelation(d, 'fix', [target.p[0]]);
		start.fixed.pts[0].x += 1;
		assert.equal(solve(d).dof, 0);
		const [p, q] = target.p.map(key => d.points[key]);
		assert.ok(Math.abs(Math.hypot(q.x - 20, q.y - 20) - 5) < 1e-6);
		assert.ok(Math.abs((q.x - p.x) * (q.x - 20) + (q.y - p.y) * (q.y - 20)) < 1e-6);
		const extra = rule(d, 'coincident', [target.p[0], id]);
		assert.equal(contact(), undefined);
		extra.dangling = true;
		assert.equal(contact(), target.p[1]);
		d.constraints[0].reference = true;
		assert.equal(contact(), undefined);
	}
});
