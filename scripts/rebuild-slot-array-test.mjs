import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { previewGeometry, sketchGeometry } from '../iframe/src/automation-geometry.js';
import { dimText } from '../iframe/src/dimension-layout.js';
import { add, blank, copy, curvePieces, dist, entity, point, polar, reverse, sub, TAU, xy } from '../iframe/src/geometry.js';
import { decodeSource } from '../iframe/src/host.js';
import { nativeSolve } from '../iframe/src/native.js';
import { inPlaceOutputs, pcbOutputs } from '../iframe/src/pcb-layers.js';
import { featureCandidates, featureList, previewFeatures } from '../iframe/src/reconstruction.js';
import { solveModel } from '../iframe/src/solver.js';
import { pcbSource } from '../iframe/src/topology.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const solve = d => solveModel(d, null, (doc, move) => nativeSolve(doc, module, move));
const close = (x, y) => assert.ok(Math.abs(x - y) < 0.000005, `${x} != ${y}`);
const candidate = d => featureCandidates(d).filter(f => ['slotCircular', 'slotLinear'].includes(f.kind));
const change = (d, f, values) => previewFeatures(d, [], [{ featureId: f.id, values }], solve).candidate;
const array = d => featureList(d).find(f => ['slotCircular', 'slotLinear'].includes(f.kind));

function plate() {
	const d = blank();
	entity(d, 'circle', [point(d, xy(0, 0))], { r: 140, layer: 'board', source: 'outline' });
	return d;
}

// 在测试中打乱路径起点并反向部分轮廓，验证从 PCB 边而非预存阵列信息重建。
function slot(d, center, angle, i, { layer = 'board', length = 9, width = 3, native = false, bound = false, precision = 5 } = {}) {
	const half = polar(angle, (length - width) / 2);
	const points = [sub(center, half), add(center, half)];
	if (i % 2)
		points.reverse();
	const e = { kind: 'slot', p: [0, 1], r: width / 2 };
	if (native)
		return [entity(d, 'slot', points.map(p => point(d, p)), { layer, r: e.r })];
	let path = curvePieces({ points }, e);
	if (i % 3)
		path = path.reverse().map(reverse);
	const original = pcbSource(path.slice(i % 4).concat(path.slice(0, i % 4))).map(v => typeof v === 'number' ? Number(v.toFixed(precision)) : v);
	const vertices = new Map();
	const ids = decodeSource(d, original, (p) => {
		const key = JSON.stringify(p);
		if (!vertices.has(key))
			vertices.set(key, point(d, p));
		return vertices.get(key);
	});
	for (const id of ids)
		d.entities[id].layer = layer;
	if (bound) {
		const edit = { id: `pcb-${ids[0]}`, members: ids, kind: 'slot', key: layer, layer: 12, original };
		edit.baseline = inPlaceOutputs({ ...d, pcbEdits: [edit] })[0].source;
		(d.pcbEdits ??= []).push(edit);
	}
	return ids;
}

function ring(d, center, radius, n, phase, tilt, options = {}) {
	return Array.from({ length: n }, (_, i) => {
		const angle = phase - i * TAU / n;
		return slot(d, add(center, polar(angle, radius)), angle + tilt, i, options);
	});
}

test('直槽圆周阵列支持偏心、顺时针排列、斜槽、切向槽和不同实例数，修改后仍能从板框回读', () => {
	for (const [n, phase, tilt] of [[3, 0.92, 0], [7, 0.35, Math.PI / 2], [13, -0.63, -0.48], [21, 0, 0.19]]) {
		const d = plate();
		const center = xy(27.15, -13.97);
		ring(d, center, 56, n, phase, tilt);
		const original = copy(d);
		const [f] = candidate(d);
		assert.equal(f.kind, 'slotCircular');
		assert.equal(f.params.count, n);
		close(f.params.cx, center.x);
		close(f.params.cy, center.y);
		close(f.params.pitchDiameter, 112);
		close(Math.sin(tilt - f.params.slotAngle * Math.PI / 180), 0);
		const rebuilt = previewFeatures(d, [f.id], [], solve).candidate;
		assert.equal(rebuilt.patterns[0].n, n);
		assert.equal(pcbOutputs(rebuilt).length, n + 1);
		const moved = change(rebuilt, array(rebuilt), { width: 3.5, length: 11, angle: 17, slotAngle: 21, pitchDiameter: 119, cx: -24, cy: 14, count: n + 1 });
		const back = plate();
		for (const item of pcbOutputs(moved).slice(1))
			decodeSource(back, item.source, p => Object.keys(back.points).find(id => id !== 'O' && dist(back.points[id], p) < 1e-6) || point(back, p));
		const [roundtrip] = candidate(back);
		assert.equal(roundtrip.params.count, n + 1);
		close(roundtrip.params.pitchDiameter, 119);
		close(roundtrip.params.length, 11);
		close(roundtrip.params.width, 3.5);
		close(roundtrip.params.slotAngle, 21);
		assert.deepEqual(d, original);
	}
});

test('原位直槽保留每个编号和路径基准，槽数锁定，槽宽标注统计整组', () => {
	const d = plate();
	ring(d, xy(-14, 8), 24, 12, 0, 0, { bound: true, layer: 'cutout' });
	const [f] = candidate(d);
	assert.equal(f.ids.length, 48);
	assert.equal(f.params.count, undefined);
	const rebuilt = previewFeatures(d, [f.id], [], solve).candidate;
	assert.equal(rebuilt.patterns.length, 0);
	assert.equal(rebuilt.groups[0].n, 12);
	assert.ok(inPlaceOutputs(rebuilt).every(o => JSON.stringify(o.source) === JSON.stringify(o.inPlace.baseline)));
	const feature = array(rebuilt);
	assert.throws(() => change(rebuilt, feature, { count: 4 }), /没有此参数/);
	const moved = change(rebuilt, feature, { width: 4, length: 10, pitchDiameter: 50, angle: 15, slotAngle: -17 });
	assert.equal(dimText(moved, { type: 'width', refs: [feature.ids[0]] }), '4 mm × 12');
	assert.deepEqual(pcbOutputs(moved).filter(o => o.inPlace).map(o => o.inPlace.id), d.pcbEdits.map(e => e.id));
	assert.equal(pcbOutputs(moved).length, 13);
	assert.throws(() => change(rebuilt, feature, { width: 10, length: 9 }));
	assert.throws(() => change(rebuilt, feature, { pitchDiameter: 7 }));
	assert.throws(() => change(rebuilt, feature, { cx: 150 }));
});

test('沿任意方向的单排等距槽可编辑，外部接口与草图重建一致', () => {
	for (const native of [false, true]) {
		const d = plate();
		for (const i of [3, 0, 4, 1, 2])
			slot(d, add(xy(-32, -29), polar(1.03, 14 * i)), -0.31, i, { native });
		const [f] = candidate(d);
		assert.equal(f.kind, 'slotLinear');
		close(f.params.pitch, 14);
		const feature = sketchGeometry(d, [], 'board', true).featureCandidates.find(g => g.id === f.id);
		assert.equal(feature.params.count, 5);
		const ops = [
			{ op: 'rebuildFeatures', featureIds: [f.id] },
			{ op: 'setFeature', featureId: f.id, values: { count: 6, cx: -21, cy: 15, angle: -25, pitch: 15, slotAngle: 90 } },
		];
		const { candidate: draft } = previewGeometry(d, { unit: 'mm', operations: ops }, { solve, scope: 'board', dimensions: true });
		assert.equal(pcbOutputs(draft).length, 7);
		close(array(draft).params.pitch, 15);
		assert.equal(draft.patterns[0].n, 6);
	}
});

test('漏槽、局部转向、跨层、间距不等和尺寸不同均不应建立完整阵列', () => {
	for (const defect of ['gap', 'turn', 'layer', 'length', 'width']) {
		const d = plate();
		for (let i = 0; i < 8; i++) {
			if (i === 3 && defect === 'gap')
				continue;
			const a = i * TAU / 8;
			const special = i === 3 ? defect : '';
			slot(d, polar(a, 24), a + (special === 'turn' ? 0.01 : 0), i, {
				width: special === 'width' ? 3.1 : 3,
				length: special === 'length' ? 9.1 : 9,
				layer: special === 'layer' ? 'cutout' : 'board',
			});
		}
		assert.equal(candidate(d).length, 0, defect);
	}
	const d = plate();
	for (const x of [-42, 42]) {
		for (const y of [-11, -4, 4, 11])
			slot(d, xy(x, y), 0, 0);
	}
	assert.equal(candidate(d).length, 0);
	assert.equal(featureCandidates(d).filter(f => f.kind === 'slot').length, 8);
});

test('相同槽宽槽长的两组圆周、独立直槽与单排阵列同板时只联动目标组', () => {
	const d = plate();
	ring(d, xy(-57, 34), 23, 7, 0.57, -0.29);
	ring(d, xy(42, 19), 29, 10, -1, Math.PI / 2);
	for (const i of [1, 2, 0, 3])
		slot(d, xy(13 * i, -67), 0.73, i);
	slot(d, xy(72, -36), 0, 1);
	const groups = candidate(d);
	assert.deepEqual(groups.map(f => f.params.count).sort((a, b) => a - b), [4, 7, 10]);
	const circle = groups.find(f => f.params.count === 7);
	const changed = previewFeatures(d, [circle.id], [{ featureId: circle.id, values: { length: 8, count: 6 } }], solve).candidate;
	assert.equal(pcbOutputs(changed).length, 22);
	for (const [id, e] of Object.entries(d.entities)) {
		if (!circle.ids.includes(id)) {
			assert.deepEqual(changed.entities[id], e);
			for (const pid of e.p)
				assert.deepEqual(changed.points[pid], d.points[pid]);
		}
	}
});

test('相邻两圈或两排比同组槽更近时，仍可分别识别和修改', () => {
	for (const circular of [true, false]) {
		const d = plate();
		const opts = { bound: true, layer: 'cutout', precision: 4 };
		for (const offset of [20, 33]) {
			if (circular) {
				ring(d, xy(24, 33), offset, 7, 0.64, 0, opts);
			}
			else {
				for (const i of [1, 4, 3, 0, 2])
					slot(d, xy(i * 16, offset), 0, i, opts);
			}
		}
		const groups = candidate(d);
		assert.equal(groups.length, 2, circular ? '双圈' : '双排');
		assert.ok(groups.every(f => f.kind === (circular ? 'slotCircular' : 'slotLinear')));
		const first = groups.find(f => (circular ? f.params.pitchDiameter : f.params.cy) < (circular ? 50 : 25));
		const changed = previewFeatures(d, [first.id], [{ featureId: first.id, values: { width: 4 } }], solve).candidate;
		assert.equal(candidate(changed).length, 1);
		assert.equal(inPlaceOutputs(changed).filter(o => JSON.stringify(o.source) !== JSON.stringify(o.inPlace.baseline)).length, circular ? 7 : 5);
	}
});

test('两条不同间距的槽列共用一个中心槽时，不自动替用户分组', () => {
	const d = plate();
	for (const [x, y] of [[-16, 0], [0, 0], [16, 0], [0, 24], [0, -24]])
		slot(d, xy(x, y), 0, 0);
	assert.equal(candidate(d).length, 0);
	assert.equal(featureCandidates(d).filter(f => f.kind === 'slot').length, 5);
});

test('反向直槽阵列的角度与实际放置方向一致，保留反向开关', () => {
	const d = plate();
	const seeds = slot(d, xy(52, 4), 1.3, 0, { native: true });
	d.patterns.push({ id: 'k1', kind: 'linear', seeds, angle: 0, pitch: 11, reverse: true, n: 4 });
	const f = array(d);
	close(f.params.angle, 180);
	const updated = change(d, f, { angle: 163, count: 7 });
	assert.equal(updated.patterns[0].reverse, true);
	const outputs = pcbOutputs(updated).slice(1);
	assert.equal(outputs.length, 7);
	for (const [i, output] of outputs.entries()) {
		const ends = output.segments.filter(e => e.k === 'A').map(e => e.c);
		const expected = add(xy(52, 4), polar(163 * TAU / 360, 11 * i));
		close(dist(expected, xy((ends[0].x + ends[1].x) / 2, (ends[0].y + ends[1].y) / 2)), 0);
	}
});

test('四位小数 mil 的独立 PCB 挖槽仍能识别，单独选择和部分选中保留局部编辑', () => {
	const d = plate();
	const members = ring(d, xy(17, 24), 33, 9, 0.21, 0.49, { bound: true, layer: 'cutout', precision: 4 });
	assert.equal(candidate(d)[0]?.ids.length, 36);
	const picked = featureCandidates(d, [members[1][0]]);
	assert.deepEqual(picked.map(f => f.kind), ['slot']);
	assert.ok(!featureCandidates(d, members.slice(1).flat()).some(f => f.kind === 'slotCircular'));
});

test('未读取外框时也拒绝原位直槽互相重叠', () => {
	const d = blank();
	ring(d, xy(-17, 24), 33, 9, 0.21, 0.49, { bound: true, layer: 'cutout' });
	const f = candidate(d)[0];
	const rebuilt = previewFeatures(d, [f.id], [], solve).candidate;
	assert.throws(() => change(rebuilt, array(rebuilt), { pitchDiameter: 6 }));
});
