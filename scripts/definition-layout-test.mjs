import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { definitionDimensions, layoutDefinitionDimensions } from '../iframe/src/auto-dimensions.js';
import { drawScene } from '../iframe/src/canvas.js';
import { applyDefinitionGroups, detectDefinitionGroups } from '../iframe/src/definition-groups.js';
import { visibleDimensions } from '../iframe/src/dimension-layout.js';
import { planDefinition } from '../iframe/src/fully-define.js';
import { blank, copy, entity, point, polar, rule, xy } from '../iframe/src/geometry.js';
import { layerColor, layerDefaults } from '../iframe/src/layer-colors.js';
import { nativeSolve } from '../iframe/src/native.js';
import { createRelation, makeDimension } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const native = (doc, move) => nativeSolve(doc, module, move);
const view = { w: 1100, h: 850, s: 5.2, ox: 550, oy: 425 };
const circle = (d, p, r) => entity(d, 'circle', [point(d, p)], { r });

function board() {
	const d = blank();
	circle(d, xy(0, 0), 50);
	for (let i = 0; i < 24; i++)
		circle(d, polar(i * Math.PI / 12, 40), 1.6);
	return d;
}

function draw(d, dimensionMode, selection = [], v = view, dimensions = true) {
	const svg = {};
	drawScene(svg, v, d, { dimensions, dimensionMode, dimensionDecimals: 1 }, {
		picks: [],
		selection,
		fullyDefined: new Set(Object.keys(d.entities)),
		overDefined: new Set(),
	});
	return svg.innerHTML;
}

test('欠定义描边保留各绘制层和文字原色，已定义、选择、冲突及低对比度仍有区别', () => {
	const d = blank();
	const id = circle(d, xy(0, 0), 5);
	const label = entity(d, 'text', [point(d, xy(10, 8))], { text: 'TEST', height: 3, layer: 'silkTop' });
	const render = (prefs, overrides = {}) => {
		const svg = {};
		drawScene(svg, view, d, prefs, {
			picks: [],
			selection: [],
			fullyDefined: new Set(),
			overDefined: new Set(),
			...overrides,
		});
		return svg.innerHTML;
	};
	for (const theme of ['light', 'dark']) {
		const prefs = { theme, showDefinitionColors: true };
		for (const key of Object.keys(layerDefaults[theme])) {
			const layer = key === 'edge' ? 'board' : key;
			d.entities[id].layer = layer;
			const svg = render(prefs);
			assert.ok(svg.includes(`stroke="${layerColor(layer, prefs)}"`));
			assert.ok(svg.includes(`fill="${layerColor('silkTop', prefs)}"`));
			assert.ok(svg.includes('stroke="var(--under)"'));
			assert.ok(svg.includes('drop-shadow(0 0 1.5px var(--under))'));
		}
		assert.ok(!render({ theme }).includes('var(--under)'));
		assert.ok(!render(prefs, { fullyDefined: new Set([id, label]) }).includes('var(--under)'));
		for (const [state, expected] of [[{ selection: [id] }, 'sel'], [{ overDefined: new Set([id]) }, 'over'], [{ conflicts: [id] }, 'error']]) {
			const svg = render(prefs, state);
			assert.ok(svg.includes(`stroke="var(--${expected})"`));
			assert.ok(!svg.includes('stroke="var(--under)"'));
		}
	}
	d.entities[id].layer = 'silkTop';
	const white = render({ showDefinitionColors: true, theme: 'light', colors: { light: { silkTop: '#ffffff' } } });
	assert.ok(white.includes('stroke="#ffffff"') && white.includes('stroke="#26313a"'));
	assert.ok(white.includes('fill="#ffffff"') && white.includes('drop-shadow(0 0 1px #26313a)'));
});

function checkLabels(svg, expected, v = view) {
	const matches = svg.matchAll(/class="dimension-label" data-dim="([^"]+)" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g);
	const boxes = [];
	for (const [, id, x, y, width, height] of matches) {
		const box = { id, x: +x, y: +y, right: +x + +width, bottom: +y + +height };
		assert.ok(box.x >= 0 && box.y >= 0 && box.right <= v.w && box.bottom <= v.h, `Label ${id} outside viewport`);
		for (const prev of boxes)
			assert.ok(prev.x >= box.right || box.x >= prev.right || prev.y >= box.bottom || box.y >= prev.bottom, `Overlapping labels ${id} and ${prev.id}`);
		boxes.push(box);
	}
	assert.equal(boxes.length, expected);
}

test('Independent horizontal and vertical datums and placement sides reach actual PlaneGCS drivers', async () => {
	const d = blank();
	const datumX = point(d, xy(-10, 0));
	const datumY = point(d, xy(0, 8));
	createRelation(d, 'fix', [datumX]);
	createRelation(d, 'fix', [datumY]);
	const id = circle(d, xy(16, -4), 3);
	const pid = d.entities[id].p[0];
	for (const [sideX, sideY] of [['top', 'left'], ['bottom', 'right']]) {
		const plan = await planDefinition(d, { mode: 'dimensions', datumX, datumY, sideX, sideY }, native);
		assert.equal(plan.after, 0);
		const h = plan.added.find(c => c.type === 'hdist');
		const v = plan.added.find(c => c.type === 'vdist');
		assert.deepEqual(h.refs, [datumX, pid]);
		assert.deepEqual(v.refs, [datumY, pid]);
		assert.deepEqual([h.value, v.value], [26, 12]);
		assert.ok(sideX === 'top' ? h.anchor.y > 0 : h.anchor.y < -7);
		assert.ok(sideY === 'left' ? v.anchor.x < 0 : v.anchor.x > 19);
		assert.deepEqual(plan.d.points, d.points);
	}
});

test('Manual, selection, key, all and hidden modes preserve geometry, anchors and individual selection', async () => {
	const d = board();
	const [outer, hole] = Object.keys(d.entities);
	const manual = rule(d, 'diameter', [outer], makeDimension(d, 'diameter', [outer], xy(-45, 43)));
	const options = { offset: 26 / view.s, viewport: view, dimensionDecimals: 1 };
	const plan = await planDefinition(d, options, native);
	const doc = plan.d;
	const before = copy(doc);
	const drive = doc.constraints.find(c => c.refs[0] === hole && c.type === 'diameter');
	assert.ok(drive.autoDefined);
	assert.equal(drive.radialStyle, 'leader');
	assert.deepEqual(doc.constraints[0], manual);
	assert.equal(plan.after, 0);
	assert.deepEqual(doc.points, d.points);
	assert.deepEqual(visibleDimensions(doc, 'manual').map(c => c.id), [manual.id]);
	assert.deepEqual(visibleDimensions(doc, 'manual', Object.keys(doc.entities)).map(c => c.id), [manual.id]);
	assert.ok(visibleDimensions(doc, 'manual', [hole]).includes(drive));
	assert.ok(visibleDimensions(doc, 'selection', [doc.entities[hole].p[0]]).includes(drive));
	assert.deepEqual(visibleDimensions(doc, 'selection', [drive.id, hole]), [drive]);
	assert.deepEqual(visibleDimensions(doc, 'selection'), []);
	assert.ok(visibleDimensions(doc, 'key').length < 6);
	checkLabels(draw(doc, 'manual'), 1);
	checkLabels(draw(doc, 'selection'), 0);
	checkLabels(draw(doc, 'all', [], view, false), 0);
	assert.doesNotMatch(draw(doc, 'all'), /NaN|Infinity/);
	assert.deepEqual(copy(doc), before);
});

test('At normal zoom all 72 dimensions of a 24-hole board are legible without overlapping text', async () => {
	const plan = await planDefinition(board(), { offset: 26 / view.s, viewport: view, dimensionDecimals: 1 }, native);
	assert.equal(plan.after, 0);
	checkLabels(draw(plan.d, 'all'), 72);
	checkLabels(draw(plan.d, 'manual'), 0);
	const small = { w: 430, h: 398, s: 2.94, ox: 215, oy: 199 };
	checkLabels(draw(plan.d, 'key', [], small), 3, small);
});

test('Confirmed array exposes seed, pitch circle and start angle, including selection of a generated instance', async () => {
	const d = board();
	const groups = detectDefinitionGroups(d, Object.keys(d.entities));
	const small = { w: 430, h: 398, s: 2.94, ox: 215, oy: 199 };
	const offset = 26 / small.s;
	const { added } = applyDefinitionGroups(d, groups, { offset });
	const plan = await planDefinition(d, { mode: 'parametric', groupAdded: added, offset, viewport: small, dimensionDecimals: 1 }, native);
	const doc = plan.d;
	const keys = visibleDimensions(doc, 'key');
	assert.equal(keys.filter(c => c.groupDriver).length, 3);
	const orientation = keys.find(c => c.type === 'orientation');
	const pitch = keys.find(c => c.type === 'diameter' && Math.abs(c.value - 80) < 1e-6);
	assert.ok(Math.abs(orientation.anchor.y) * small.s >= 20);
	const index = Math.atan2(pitch.anchor.y, pitch.anchor.x) * 12 / Math.PI;
	assert.ok(Math.abs(index - Math.floor(index) - 0.5) < 1e-8, 'Pitch diameter leader must land midway between two holes');
	assert.ok(visibleDimensions(doc, 'selection', [doc.patterns[0].id]).some(c => c.groupDriver && c.type === 'diameter' && Math.abs(c.value - 3.2) < 1e-6));
	const svg = draw(doc, 'key', [], small);
	checkLabels(svg, 4, small);
	assert.ok(svg.includes('>Ø3.2 mm × 24</text>'));
	assert.equal(svg.match(/ × /g)?.length, 1);
});

test('Automatic orientation callouts use local arcs even when a label is moved far away', () => {
	const d = blank();
	const id = entity(d, 'line', [point(d, xy(0, 0)), point(d, xy(15, 15))]);
	const [size, direction] = [...definitionDimensions(d, [id])];
	const added = [size, direction].map(c => rule(d, c.type, c.refs, { ...makeDimension(d, c.type, c.refs, c.anchor), autoDefined: true }));
	layoutDefinitionDimensions(d, added, { viewport: view, offset: 26 / view.s });
	added[1].anchor = xy(70, 45);
	const svg = draw(d, 'all');
	const radii = [...svg.matchAll(/A([\d.]+) [\d.]+ 0 0 [01]/g)];
	assert.equal(radii.length, 1);
	assert.ok(Number(radii[0][1]) <= 36.001);
	assert.deepEqual(added[1].anchor, xy(70, 45));
});
