import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { corner, cut, drawEntity, extend, merge, segmentGeometry } from '../iframe/src/commands.js';
import { dissolveGeometry } from '../iframe/src/draft-tools.js';
import { blank, curvePieces, dist, dot, edgeAt, lengthOf, mix, mul, outlines, patternTransforms, perp, sub, TAU, unit, validate, xy } from '../iframe/src/geometry.js';
import { nativeSolve } from '../iframe/src/native.js';
import { drawNumericEntity } from '../iframe/src/numeric-drawing.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { solveModel } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
function check(d, dof) {
	validate(d);
	const h = solveModel(d, null, (doc, drag) => nativeSolve(doc, module, drag));
	assert.equal(h.backend, 'PlaneGCS');
	assert.deepEqual(h.redundant, []);
	assert.deepEqual(h.partiallyRedundant, []);
	assert.equal(h.dof, dof);
}
const edge = (d, id) => curvePieces(d, d.entities[id])[0];
const near = (a, b) => assert.ok(dist(a, b) < 1e-6);
const tangent = (p, end = false) => unit(sub(edgeAt(p, end ? 1 : 0.00001), edgeAt(p, end ? 0.99999 : 0)));

test('五种矩形添加中点辅助线后保留形状自由度且辅助线不输出', () => {
	for (let v = 0; v < 5; v++) {
		const d = blank();
		const ids = drawEntity(d, 'rect', v, [xy(2, 3), xy(6, 6), xy(4, 11)], { rectGuides: 'midpoints', infer: true });
		check(d, [4, 4, 5, 5, 6][v]);
		assert.equal(pcbOutputs(d)[0].segments.length, 4);
		if (v === 1 || v === 3)
			near(mix(edge(d, ids[0]).a, edge(d, ids[2]).a, 0.5), xy(2, 3));
	}
});

for (const mode of ['fillet', 'chamfer']) {
	test(`捕捉上一条线端点后切角，两个切点不再重合 · ${mode}`, () => {
		const d = blank();
		const [a] = drawEntity(d, 'line', 0, [xy(12, 0), { ...xy(0, 0), ref: 'O' }], { infer: true });
		const [b] = drawEntity(d, 'line', 0, [{ ...xy(0, 0), ref: d.entities[a].p[1] }, xy(0, 14)], { infer: true });
		corner(d, [a, b], mode, 4, 4);
		check(d, mode === 'fillet' ? 2 : 4);
		near(edge(d, a).b, xy(4, 0));
		near(edge(d, b).a, xy(0, 4));
	});

	test(`原点起画的矩形切角后保持两边基准和实际尺寸 · ${mode}`, () => {
		for (const reverse of [false, true]) {
			const d = blank();
			const ids = drawEntity(d, 'rect', 0, [{ ...xy(0, 0), ref: 'O' }, xy(108, 66)], { infer: true });
			check(d, 2);
			corner(d, reverse ? [ids[3], ids[0]] : [ids[0], ids[3]], mode, 8, 8);
			check(d, mode === 'fillet' ? 2 : 4);
			near(edge(d, ids[0]).a, xy(8, 0));
			near(edge(d, ids[3]).b, xy(0, 8));
			near(edge(d, ids[1]).b, xy(108, 66));
			assert.equal(pcbOutputs(d)[0].segments.length, 5);
		}
	});
}

test('中心直槽吸附原点或已有中心后中点跟随，关闭推断保留自由定位', () => {
	for (const infer of [true, false]) {
		const d = blank();
		const [id] = drawEntity(d, 'slot', 1, [{ ...xy(0, 0), ref: 'O' }, xy(6, 8), xy(6, 10)], { infer });
		check(d, infer ? 3 : 5);
		assert.equal(d.constraints.some(c => c.type === 'centerPair'), infer);
		near(mix(...d.entities[id].p.map(k => d.points[k]), 0.5), xy(0, 0));
	}
	const d = blank();
	const [circle] = drawEntity(d, 'circle', 0, [xy(4, 2), xy(5, 2)]);
	const ref = d.entities[circle].p[0];
	const [slot] = drawEntity(d, 'slot', 1, [{ ...d.points[ref], ref }, xy(6, 2), xy(6, 3)], { infer: true });
	check(d, 6);
	assert.deepEqual(d.constraints[0].refs, [ref, ...d.entities[slot].p]);
});

test('直线端点切线弧在四象限保持光顺，鼠标和数值定义优弧方向一致', () => {
	for (const x of [3, 13]) {
		for (const y of [-5, 5]) {
			const d = blank();
			drawEntity(d, 'line', 0, [xy(0, 0), xy(8, 0)], { infer: true });
			const numeric = structuredClone(d);
			const [id] = drawEntity(d, 'arc', 2, [xy(8, 0), xy(x, y)], { infer: true });
			const [num] = drawNumericEntity(numeric, 'arc', 2, [xy(8, 0)], { infer: true, numeric: { radius: '5', span: String((x < 8 ? 270 : 90) * Math.sign(y)) } }, 4);
			check(d, 5);
			check(numeric, 5);
			assert.ok(tangent(edge(d, id)).x > 0.999999);
			assert.ok(Math.abs(edge(d, id).sw - edge(numeric, num).sw) < 1e-6);
			near(edge(numeric, num).b, xy(x, y));
		}
	}
});

test('顺逆圆弧的首末端均可继续切线弧，拒绝从弧心起笔', () => {
	for (const clockwise of [true, false]) {
		for (const end of [true, false]) {
			const d = blank();
			const [id] = drawEntity(d, 'arc', 0, [xy(0, 0), xy(5, 0), xy(0, 5)], { clockwise });
			assert.throws(() => drawEntity(d, 'arc', 2, [xy(0, 0), xy(2, 4)]), /端点/);
			const a = edge(d, id);
			const p = end ? a.b : a.a;
			const direction = mul(tangent(a, end), end ? 1 : -1);
			const [next] = drawEntity(d, 'arc', 2, [p, sub(sub(p, direction), mul(perp(direction), 2))]);
			check(d, 7);
			assert.ok(dot(tangent(edge(d, next)), direction) > 0.999999);
		}
	}
});

function inner(d, ids, layer, edit = false) {
	for (const id of ids)
		Object.assign(d.entities[id], { layer: 'keepout', singleLayerKeepout: true, pcbLayerId: layer });
	if (edit)
		d.pcbEdits = [{ id: 'region', kind: 'keepout', key: 'keepout', members: [...ids], layer }];
}
function checkRegion(d, layer, ids, edit) {
	const outputs = pcbOutputs(d);
	assert.equal(outputs.length, 1);
	assert.equal(outputs[0].layer, layer);
	assert.deepEqual(outputs[0].inPlace?.members, edit ? ids : undefined);
}

test('内层禁止区分割、合并、等分都保留铜层号和原位绑定，圆弧闭环无冗余', () => {
	for (const edit of [false, true]) {
		for (const count of [2, 3, 4, 8]) {
			const d = blank();
			const ids = drawEntity(d, 'circle', 0, [xy(0, 0), xy(10, 0)]);
			inner(d, ids, 16, edit);
			const parts = cut(d, ids[0], xy(-10, 0), 'split', [], xy(10, 0));
			check(d, 5);
			checkRegion(d, 16, parts, edit);
			const circle = merge(d, parts);
			check(d, 3);
			checkRegion(d, 16, [circle], edit);
			const segments = segmentGeometry(d, [circle], count, false);
			check(d, 4);
			checkRegion(d, 16, segments, edit);
			for (const id of segments)
				assert.ok(Math.abs(lengthOf(edge(d, id)) - 10 * TAU / count) < 1e-6);
		}
	}
});

test('圆角、倒角、修剪均继承原内层，禁止不同铜层交叉合并', () => {
	for (const mode of ['fillet', 'chamfer']) {
		const d = blank();
		const ids = drawEntity(d, 'rect', 0, [xy(0, 0), xy(25, 18)]);
		inner(d, ids, 17, true);
		const corners = corner(d, ids, mode, 2, 1);
		checkRegion(d, 17, [...ids, ...corners], true);
	}
	const d = blank();
	const a = drawEntity(d, 'line', 0, [xy(0, 0), xy(8, 0)]);
	inner(d, a, 15);
	drawEntity(d, 'line', 0, [xy(4, -4), xy(4, 4)]);
	const [trimmed] = cut(d, a[0], xy(6, 0), 0);
	assert.equal(d.entities[trimmed].pcbLayerId, 15);
	const b = drawEntity(d, 'line', 0, [xy(4, 0), xy(7, 0)]);
	inner(d, b, 16);
	assert.throws(() => merge(d, [trimmed, ...b]), /合并/);
});

test('连续延伸先抵达最近的实际交点，忽略仅有延长线相交的短边', () => {
	const d = blank();
	const [line] = drawEntity(d, 'line', 0, [xy(0, 0), xy(2, 0)]);
	for (const x of [7, 3, 5])
		drawEntity(d, 'line', 0, [xy(x, x === 3 ? 1 : -1), xy(x, 3)]);
	for (const x of [5, 7]) {
		extend(d, line, edge(d, line).b);
		near(edge(d, line).b, xy(x, 0));
	}
	assert.throws(() => extend(d, line, xy(7, 0)), /交点/);
});

test('水平和竖直等分段保留方向，分割合并可逆，自由直线不强制约束', () => {
	for (const end of [xy(9, 0), xy(0, 9)]) {
		for (const infer of [true, false]) {
			const d = blank();
			const [id] = drawEntity(d, 'line', 0, [xy(0, 0), end], { infer });
			const parts = cut(d, id, mul(end, 0.5), 'split');
			check(d, infer ? 4 : 6);
			const merged = merge(d, parts);
			check(d, infer ? 3 : 4);
			const lines = segmentGeometry(d, [merged], 3, false);
			check(d, infer ? 3 : 6);
			const axes = d.constraints.filter(c => c.type === (end.x ? 'horizontal' : 'vertical'));
			assert.deepEqual(axes.flatMap(c => c.refs), infer ? lines : []);
			assert.ok(!d.repairQueue?.length);
		}
	}
});

test('两个原位 PCB 图元不能合并成单个更新，拒绝时不改动原模型', () => {
	const d = blank();
	const ids = [0, 1].map(i => drawEntity(d, 'line', 0, [xy(i, 0), xy(i + 1, 0)])[0]);
	inner(d, ids, 17);
	d.pcbEdits = ids.map(id => ({ id: `original-${id}`, key: 'keepout', kind: 'keepout', layer: 17, members: [id] }));
	const before = structuredClone(d);
	assert.throws(() => merge(d, ids), /不同原位图元/);
	assert.deepEqual(d, before);
});

test('双向线性与部分圆周阵列保留方向、角度范围、跳过实例', () => {
	const d = blank();
	const linear = patternTransforms({ kind: 'linear', two: true, n: 3, n2: 2, pitch: 4, pitch2: 9, angle: 0, angle2: Math.PI / 2, reverse2: true, skip: ['1,1'] }, d);
	assert.equal(linear.filter(k => !k.skipped).length, 5);
	assert.equal(linear[4].skipped, true);
	near(linear[5].map(xy(3, 8)), xy(11, -1));
	const polar = patternTransforms({ kind: 'polar', center: xy(1, 2), n: 3, span: Math.PI, reverse: true }, d);
	near(polar[1].map(xy(4, 2)), xy(1, -1));
	near(polar[2].map(xy(4, 2)), xy(-2, 2));
});

test('编辑阵列种子和解散偏移时派生边仍在原禁止层', () => {
	const d = blank();
	const seeds = drawEntity(d, 'circle', 0, [xy(0, 0), xy(2, 0)]);
	inner(d, seeds, 18);
	const k = { id: 'a', kind: 'linear', n: 2, seeds, angle: 0, pitch: 8 };
	d.patterns.push(k);
	const parts = cut(d, seeds[0], xy(-2, 0), 'split', [], xy(2, 0));
	assert.deepEqual(d.patterns[0].seeds, parts);
	assert.deepEqual(pcbOutputs(d).map(o => o.layer), [18, 18]);
	const circle = merge(d, parts);
	assert.deepEqual(d.patterns[0].seeds, [circle]);
	dissolveGeometry(d, ['a']);
	assert.deepEqual(pcbOutputs(d).map(o => o.layer), [18, 18]);
	d.patterns.push({ id: 'b', kind: 'offset', distance: 1, seeds: [circle] });
	assert.equal(outlines(d).at(-1).e.pcbLayerId, 18);
	dissolveGeometry(d, ['b']);
	assert.deepEqual(pcbOutputs(d).map(o => o.layer), [18, 18]);
});
