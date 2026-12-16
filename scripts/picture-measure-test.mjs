import assert from 'node:assert/strict';
import { test } from 'node:test';
import { C, L, xy } from '../iframe/src/geometry.js';
import { fitPictureScale, measureTargets, nearestTarget } from '../iframe/src/picture-measure.js';
import { readPictureContours, traceSketch } from '../iframe/src/picture-trace.js';

test('校准统一比例，保留复核项的有符号偏差', () => {
	const refs = [{ pixels: 100, actual: 11 }, { pixels: 200, actual: 19.5 }, { pixels: 300, actual: 31.5, check: true }];
	const { scale, results } = fitPictureScale(refs);
	assert.equal(scale, 0.1);
	assert.deepEqual(results.map(r => r.residual), [-1, 0.5, -1.5]);
	assert.equal(fitPictureScale(refs.slice(0, 1)).scale, 0.11);
	assert.throws(() => fitPictureScale(refs.slice(2)), /至少保留/);
	for (const n of [Number.NaN, 0, -1, Infinity]) {
		assert.throws(() => fitPictureScale([{ pixels: n, actual: 1 }]), /正数/);
		assert.throws(() => fitPictureScale([{ pixels: 1, actual: n }]), /正数/);
	}
});

test('区分草图坐标和原图坐标，直径模式仅捕捉圆心或圆周', () => {
	const targets = measureTargets({
		height: 100,
		landmarks: [xy(7, 10)],
		outer: { segments: [L(xy(0, 80), xy(20, 80))] },
		holes: [{ segments: [C(xy(12, 30), 10)], uncertain: true }],
	});
	assert.equal(nearestTarget(targets, xy(6, 10), 3).type, '焊盘中心');
	assert.equal(nearestTarget(targets, xy(6, 10), 3, true), undefined);
	assert.equal(nearestTarget(targets, xy(0, 20), 2).type, '端点');
	assert.equal(nearestTarget(targets, xy(10, 69), 3).radius, 10);
	assert.equal(nearestTarget(targets, xy(22, 71), 2), undefined);
	assert.deepEqual(nearestTarget(targets, xy(22, 71), 2, true).point, xy(12, 70));
});

test('暗色阻焊与灰色背景分离，小反光不挖孔，生成同一比例的外框', () => {
	const width = 480;
	const height = 270;
	const data = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const inside = x >= 50 && x < 430 && y >= 60 && y < 210;
			const light = Math.hypot(x - 100, y - 130) < 3;
			data.set(inside && !light ? [34, 54, 53, 255] : [155, 164, 168, 255], (y * width + x) * 4);
		}
	}
	const t = readPictureContours({ width, height, data });
	assert.equal(t.photo, true);
	assert.equal(t.holes.length, 0);
	assert.ok(Math.abs(t.span - 380) < 1 && Math.abs(t.rise - 150) < 1);
	const { scale } = fitPictureScale([{ pixels: 100, actual: 10 }]);
	const sketch = traceSketch({ x: 0, y: 0, angle: 0 }, t, { width: t.span * scale, centered: true }, new Set());
	const points = Object.values(sketch.points);
	assert.ok(Math.abs(Math.max(...points.map(p => p.x)) - 19) < 0.05);
	assert.ok(Math.abs(Math.min(...points.map(p => p.y)) + 7.5) < 0.05);
});
