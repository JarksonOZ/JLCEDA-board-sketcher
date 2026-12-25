import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { drawEntity, mirror, segmentGeometry } from '../iframe/src/commands.js';
import { blank, dist, entity, point, rule, xy } from '../iframe/src/geometry.js';
import { inferPCBRelations } from '../iframe/src/import-relations.js';
import { nativeSolve } from '../iframe/src/native.js';
import { createRelation, measure, solveModel } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const native = (doc, drag) => nativeSolve(doc, module, drag);
function confirm(d, dof) {
	const health = solveModel(d, null, native);
	assert.equal(health.backend, 'PlaneGCS');
	assert.equal(health.dof, dof);
	assert.deepEqual(health.redundant, []);
	assert.deepEqual(health.partiallyRedundant, []);
}
function axisLine(d, a = xy(0, 0), b = xy(0, 10)) {
	const axis = entity(d, 'line', [point(d, a), point(d, b)], { construction: true });
	createRelation(d, 'fix', [axis]);
	return axis;
}
const pts = (d, coords) => coords.map(([x, y]) => point(d, xy(x, y)));
const arc = d => entity(d, 'arc', pts(d, [[4, 7], [7, 7], [4, 10]]), { cw: false });

test('80 × 50 圆角板识别 12 条关系后，镜像不新增自由度，修改副本圆角仍联动', () => {
	const d = blank();
	const axis = axisLine(d);
	const contour = pts(d, [[3, 0], [77, 0], [80, 3], [80, 47], [77, 50], [3, 50], [0, 47], [0, 3]]);
	const centers = pts(d, [[77, 3], [77, 47], [3, 47], [3, 3]]);
	const ids = contour.map((p, i) => {
		const ends = [p, contour[(i + 1) % 8]];
		return i % 2 ? entity(d, 'arc', [centers[(i - 1) / 2], ...ends], { cw: false }) : entity(d, 'line', ends);
	});
	assert.equal(inferPCBRelations(d, ids, native), 12);
	confirm(d, 8);
	const copies = mirror(d, ids, axis);
	confirm(d, 8);
	assert.equal(d.constraints.filter(c => c.type === 'symmetric').length, 12);
	const dim = rule(d, 'radius', [copies[1]], { dimension: true, value: 3.5 });
	confirm(d, 7);
	assert.ok(Math.abs(measure(d, { ...dim, refs: [ids[1]] }) - 3.5) < 1e-6);
	for (const [i, id] of ids.entries()) {
		for (const [j, p] of d.entities[id].p.entries()) {
			const q = d.entities[copies[i]].p[j];
			assert.ok(dist(d.points[q], xy(-d.points[p].x, d.points[p].y)) < 1e-6);
		}
	}
});

test('共弦半圆和两个同心圆镜像后，原圆心尺寸能联动全部副本', () => {
	const d = blank();
	const axis = axisLine(d);
	const [a, b, c] = pts(d, [[40, 25], [32.6, 25], [47.4, 25]]);
	const ids = [
		entity(d, 'arc', [a, b, c], { cw: true }),
		entity(d, 'arc', [point(d, xy(40, 25)), c, b], { cw: true }),
		entity(d, 'circle', [point(d, xy(40, 25))], { r: 2.5 }),
		entity(d, 'circle', [point(d, xy(40, 25))], { r: 9.9 }),
	];
	assert.equal(inferPCBRelations(d, ids, native), 3);
	const dim = rule(d, 'hdist', ['O', a], { dimension: true, value: 40 });
	rule(d, 'vdist', ['O', a], { dimension: true, value: 25 });
	confirm(d, 5);
	const copies = mirror(d, ids, axis);
	confirm(d, 5);
	dim.value = 42;
	confirm(d, 5);
	for (const id of copies)
		assert.ok(dist(d.points[d.entities[id].p[0]], xy(-42, 25)) < 1e-6);
});

test('动态镜像关于斜轴，跨轴圆弧与镜像副本均可由弧长驱动', () => {
	const d = blank();
	const axis = axisLine(d, xy(0, 0), xy(10, 10));
	const id = entity(d, 'arc', pts(d, [[5, 5], [6, 5], [5, 6]]), { cw: false });
	const [target] = mirror(d, [id], axis, true);
	confirm(d, 5);
	const dim = rule(d, 'arcLength', [target], { dimension: true, value: 1.7 });
	confirm(d, 4);
	assert.ok(Math.abs(measure(d, { ...dim, refs: [id] }) - dim.value) < 1e-6);
	for (const [i, p] of d.entities[id].p.entries()) {
		const q = d.entities[target].p[i];
		assert.ok(dist(d.points[q], xy(d.points[p].y, d.points[p].x)) < 1e-6);
	}
});

test('显式对称的圆弧槽保留宽度联动', () => {
	const d = blank();
	const axis = axisLine(d);
	const a = entity(d, 'arcslot', pts(d, [[8, 5], [6, 5], [10, 5]]), { cw: true, r: 0.5 });
	const b = entity(d, 'arcslot', pts(d, [[-8, 5], [-6, 5], [-10, 5]]), { cw: false, r: 0.5 });
	createRelation(d, 'symmetric', [a, b, axis]);
	confirm(d, 6);
	rule(d, 'width', [b], { dimension: true, value: 1.2 });
	confirm(d, 5);
	assert.ok(Math.abs(d.entities[a].r - 0.6) < 1e-6);
});

test('删去一条对称关系时，圆弧本身的两端等距约束恢复', () => {
	const d = blank();
	const axis = axisLine(d);
	const id = arc(d);
	const [target] = mirror(d, [id], axis);
	d.constraints.pop();
	const [c, a, b] = d.entities[target].p;
	d.points[b].y += 0.3;
	confirm(d, 6);
	assert.ok(Math.abs(dist(d.points[c], d.points[a]) - dist(d.points[c], d.points[b])) < 1e-6);
});

test('原弧固定后，副本再次添加驱动尺寸仍能报告真正的冗余和冲突', () => {
	const d = blank();
	const axis = axisLine(d);
	const id = arc(d);
	createRelation(d, 'fix', [id]);
	const [target] = mirror(d, [id], axis);
	confirm(d, 0);
	const dim = rule(d, 'radius', [target], { dimension: true, value: 3 });
	const health = solveModel(d, null, native);
	assert.ok(health.redundant.includes(dim.id));
	dim.value = 5;
	assert.throws(() => solveModel(d, null, native), /冲突|无解/);
});

test('含原点的图元绕偏置轴镜像后，原点本身不动，镜像端点位于正确位置', () => {
	const d = blank();
	const axis = axisLine(d, xy(3, 10), xy(3, 0));
	const id = entity(d, 'line', ['O', point(d, xy(3, 2))]);
	const [target] = mirror(d, [id], axis);
	confirm(d, 2);
	const [a, b] = d.entities[target].p;
	assert.deepEqual(d.points.O, xy(0, 0));
	assert.ok(dist(d.points[a], xy(6, 0)) < 1e-6);
	assert.ok(dist(d.points[b], xy(3, 2)) < 1e-6);
});

test('闭合圆周等分的半径方程没有重复，继续镜像也不产生冗余', () => {
	for (const count of [2, 3, 4, 8]) {
		const d = blank();
		const axis = axisLine(d);
		const [id] = drawEntity(d, 'circle', 0, [xy(4, 3), xy(5, 3)]);
		const segments = segmentGeometry(d, [id], count, false);
		confirm(d, 4);
		mirror(d, segments, axis);
		confirm(d, 4);
	}
});

test('手动轴对称优先唯一构造线，两条反向绘制的水平或竖直线不翻端、不重复约束', () => {
	for (const acrossY of [true, false]) {
		for (const horizontal of [true, false]) {
			const d = blank();
			const axis = axisLine(d, xy(0, 0), acrossY ? xy(0, 10) : xy(10, 0));
			const coords = horizontal ? [[3, 5], [9, 5]] : [[5, 3], [5, 9]];
			const reflected = coords.map(([x, y]) => acrossY ? [-x, y] : [x, -y]);
			const a = entity(d, 'line', pts(d, coords));
			const b = entity(d, 'line', pts(d, reflected.reverse()));
			for (const id of [a, b])
				createRelation(d, horizontal ? 'horizontal' : 'vertical', [id]);
			const initial = structuredClone(d.points);
			const relation = createRelation(d, 'symmetric', [axis, a, b]);
			assert.deepEqual(relation.refs, [a, b, axis]);
			confirm(d, 3);
			assert.deepEqual(d.points, initial);
			rule(d, 'length', [b], { dimension: true, value: 7 });
			confirm(d, 2);
			const [p, q] = d.entities[a].p;
			assert.ok(Math.abs(dist(d.points[p], d.points[q]) - 7) < 1e-6);
		}
	}
});

test('普通轴默认使用最后选中的直线，未约束的轴不能仅凭当前方向减少对称方程', () => {
	const d = blank();
	const axis = entity(d, 'line', pts(d, [[0, 0], [0, 10]]));
	const a = entity(d, 'line', pts(d, [[3, 5], [9, 5]]));
	const b = entity(d, 'line', pts(d, [[-9, 5], [-3, 5]]));
	for (const id of [a, b])
		createRelation(d, 'horizontal', [id]);
	createRelation(d, 'symmetric', [a, b, axis]);
	confirm(d, 6);
	createRelation(d, 'vertical', [axis]);
	confirm(d, 6);
});

test('同向绘制的对称圆弧按反序端点配对，原弧和副弧保留正确扫角', () => {
	const d = blank();
	const axis = axisLine(d);
	const a = arc(d);
	const b = entity(d, 'arc', pts(d, [[-4, 7], [-4, 10], [-7, 7]]), { cw: false });
	const initial = structuredClone(d.points);
	createRelation(d, 'symmetric', [a, axis, b]);
	confirm(d, 5);
	assert.deepEqual(d.points, initial);
	rule(d, 'arcLength', [a], { dimension: true, value: 5 });
	confirm(d, 4);
	assert.ok(Math.abs(measure(d, { type: 'arcLength', refs: [b] }) - 5) < 1e-6);
});

test('长短弧端点一致但绕行方向不匹配时阻止误加对称，不允许仅按文字锚点添加实体对称', () => {
	const d = blank();
	const axis = axisLine(d);
	const a = arc(d);
	const b = entity(d, 'arc', pts(d, [[-4, 7], [-7, 7], [-4, 10]]), { cw: false });
	assert.throws(() => createRelation(d, 'symmetric', [a, b, axis]), /绕行方向/);
	const texts = [1, -1].map(x => entity(d, 'text', [point(d, xy(x, 4))], { text: 'TEST', height: 1 }));
	assert.throws(() => createRelation(d, 'symmetric', [...texts, axis]), /不适用/);
	assert.equal(d.constraints.length, 1);
});

test('左右两个椭圆都从右侧指定长轴时，轴对称不压缩半轴或移动原端点', () => {
	const d = blank();
	const axis = axisLine(d);
	const a = entity(d, 'ellipse', pts(d, [[10, 6], [13, 6]]), { r: 2 });
	const b = entity(d, 'ellipse', pts(d, [[-10, 6], [-7, 6]]), { r: 2 });
	const initial = structuredClone(d.points);
	createRelation(d, 'symmetric', [a, b, axis]);
	confirm(d, 5);
	assert.deepEqual(d.points, initial);
	rule(d, 'major', [a], { dimension: true, value: 7 });
	confirm(d, 4);
	assert.ok(Math.abs(measure(d, { type: 'major', refs: [b] }) - 7) < 1e-6);
});

test('共享轴端点、共享轴中点或两端分别落轴时，不重复约束中点在轴上', () => {
	for (const mode of ['endpoint', 'midpoint', 'onAxis', 'free']) {
		const d = blank();
		const axis = axisLine(d);
		const p = mode === 'endpoint' ? d.entities[axis].p[0] : point(d, xy(0, 5));
		const q = mode === 'onAxis' ? point(d, xy(0, 5)) : p;
		const a = entity(d, 'line', [p, point(d, xy(5, 8))]);
		const b = entity(d, 'line', [q, point(d, xy(-5, 8))]);
		if (mode === 'midpoint')
			createRelation(d, 'midpoint', [p, axis]);
		if (mode === 'onAxis') {
			createRelation(d, 'coincident', [p, axis]);
			createRelation(d, 'coincident', [q, axis]);
		}
		createRelation(d, 'symmetric', [a, b, axis]);
		confirm(d, mode === 'endpoint' || mode === 'midpoint' ? 2 : 3);
	}
});
