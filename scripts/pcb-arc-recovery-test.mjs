import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TAU, units } from '../iframe/src/geometry.js';
import { recoverPcbArcs } from '../iframe/src/pcb-arc-recovery.js';

const mil = x => Number((x / units.mil).toFixed(5));
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.0001, `${a} ≠ ${b}`);
const path = points => [...points[0], 'L', ...points.slice(1).flat()];
function sample(cx, cy, r, start, span, n, ry = r) {
	return Array.from({ length: n + 1 }, (_, i) => {
		const angle = start + span * i / n;
		return [mil(cx + r * Math.cos(angle)), mil(cy + ry * Math.sin(angle))];
	});
}

test('2256 条跑道形短边还原成两直两弧，任意起点和正反向均保留直边及切点', () => {
	const ring = [...sample(14, 1, 18, -TAU / 4, TAU / 2, 1127), ...sample(-14, 1, 18, TAU / 4, TAU / 2, 1127)];
	for (const first of [0, 253, 1127, 1866]) {
		for (const direction of [1, -1]) {
			const points = ring.slice(first).concat(ring.slice(0, first), [ring[first]]);
			const source = Object.freeze(path(direction === 1 ? points : points.reverse()));
			const out = recoverPcbArcs(source);
			assert.equal(out.length, 16);
			assert.deepEqual(out.slice(-2), out.slice(0, 2));
			const ops = out.filter(x => typeof x === 'string');
			assert.deepEqual(ops.toSorted(), ['ARC', 'ARC', 'L', 'L']);
			for (let i = 2; i < out.length;) {
				if (out[i++] === 'ARC')
					near(out[i++], direction * 180);
				assert.equal(Math.abs(out[i++]), mil(14));
				assert.ok([mil(19), mil(-17)].includes(out[i++]));
			}
			assert.equal(recoverPcbArcs(out), out);
		}
	}
});

test('开放半圆保持首尾，跨图元或子路径的边互不合并', () => {
	const a = sample(1, 2, 12, 0, TAU / 2, 512);
	const b = sample(1, 2, 12, TAU / 2, TAU / 2, 512);
	const native = ['CIRCLE', 1, 3, 14];
	const input = [path(a), [path(b), native]];
	const [left, [right, untouched]] = recoverPcbArcs(input);
	assert.equal(untouched, native);
	for (const [out, points] of [[left, a], [right, b]]) {
		assert.equal(out[2], 'ARC');
		near(out[3], 180);
		assert.deepEqual(out.slice(0, 2), points[0]);
		assert.deepEqual(out.slice(4), points.at(-1));
	}
});

test('密集整圆保留位置和半径，按 mil 四舍五入，长路径不使用可变参数展开', () => {
	for (const n of [720, 70000]) {
		const points = sample(1178.5, -982.3, 14, 0.3, -TAU, n);
		const out = recoverPcbArcs(path(points));
		assert.equal(out[0], 'CIRCLE');
		assert.equal(out.length, 4);
		near(out[1], mil(1178.5));
		near(out[2], mil(-982.3));
		near(out[3], mil(14));
	}
});

test('四个圆角保留直边，混合路径保留原生圆弧和三次曲线', () => {
	const box = [[20, 10], [-20, 10], [-20, -10], [20, -10]]
		.flatMap(([x, y], i) => sample(x, y, 2, i * TAU / 4, TAU / 4, 90));
	const result = recoverPcbArcs(path([...box, box[0]]));
	assert.equal(result.filter(s => s === 'ARC').length, 4);
	assert.equal(result.filter(s => s === 'L').length, 4);
	const quarter = sample(5, 7, 4, 0, -TAU / 4, 100);
	const tail = ['CARC', 35, 2, 6, 'ARC', -25, 18, 22, 'C', 1, 2, 3, 4, 5, 6];
	const source = [...quarter[0], ...quarter.slice(1).flatMap(p => ['L', ...p]), ...tail];
	const out = recoverPcbArcs(source);
	assert.equal(out[2], 'ARC');
	near(out[3], -90);
	assert.deepEqual(out.slice(4), [...quarter.at(-1), ...tail]);
});

test('仅在两条反向长直边之间识别短半圆槽，同样密度的独立圆和椭圆槽均保留', () => {
	const slot = (rx, ry, n) => {
		const ring = [...sample(3, 1, rx, -TAU / 4, TAU / 2, n, ry), ...sample(-3, 1, rx, TAU / 4, TAU / 2, n, ry)];
		return path([...ring, ring[0]]);
	};
	const out = recoverPcbArcs(slot(1.5, 1.5, 50));
	assert.deepEqual(out.filter(s => typeof s === 'string'), ['ARC', 'L', 'ARC', 'L']);
	const round = path(sample(0, 0, 1.5, 0, TAU, 100));
	const oval = slot(1.5, 1.49, 500);
	assert.ok(recoverPcbArcs(round) === round);
	assert.ok(recoverPcbArcs(oval) === oval);
});

test('长直边之间只恢复连续共圆的中段，保留两侧过渡曲线的所有折点', () => {
	const arc = sample(3, 1, 10, -TAU / 4, TAU / 2, 400);
	for (let i = 0; i < 24; i++) {
		const shift = mil(0.003 * Math.cos(i / 6));
		arc[i][1] += shift;
		arc[400 - i][1] -= shift;
	}
	const start = [mil(-12), arc[0][1]];
	const finish = [mil(-12), arc[400][1]];
	const original = path([start, ...arc, finish]);
	const out = recoverPcbArcs(original);
	assert.deepEqual(out.slice(0, 4), [...start, 'L', arc[0][0]]);
	const coords = out.filter(s => s !== 'L');
	const idx = coords.indexOf('ARC');
	assert.ok(idx > 0);
	assert.deepEqual(coords.slice(0, idx), [start, ...arc.slice(0, 25)].flat());
	assert.deepEqual(coords.slice(idx + 2), [...arc.slice(376), finish].flat());
	near(coords[idx + 1], 158.4);
	assert.ok(recoverPcbArcs(out) === out);
});

test('保留有意多边形、椭圆、非圆形凹凸、回折、多圈及无法解析的指令', () => {
	const arc = sample(14, 0, 13, 0, TAU / 2, 512);
	const bump = structuredClone(arc);
	bump[256][1] += mil(0.00035);
	const backtrack = arc.slice();
	[backtrack[130], backtrack[131]] = [backtrack[131], backtrack[130]];
	const unchanged = [
		path(sample(0, 0, 0.5, 0, TAU, 40)),
		path(sample(0, 0, 28, 0, TAU, 360)),
		path(sample(0, 0, 16, 0, TAU, 2256, 15.9)),
		path(sample(0, 0, 4, 0, TAU * 2, 1440)),
		path(bump),
		path(backtrack),
		[...path(arc), 'BAD', 1, 2],
		[...path(arc), 'C', 1, 2],
	];
	for (const [i, p] of unchanged.entries())
		assert.ok(recoverPcbArcs(p) === p, `误改样本 ${i}`);
	assert.ok(recoverPcbArcs(unchanged) === unchanged);
});
