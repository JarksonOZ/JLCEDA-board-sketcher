import assert from 'node:assert/strict';
import { test } from 'node:test';
import { silverCenters } from '../iframe/src/photo-landmarks.js';

// 在暗色阻焊上模拟高光。金属面可以是一整圈，也可以被两处暗影分割。
function imageOf(features, scale = 1) {
	const width = Math.round(240 * scale);
	const height = Math.round(160 * scale);
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const x = (i % width + 0.5) / scale;
		const y = (Math.floor(i / width) + 0.5) / scale;
		let color = [19, 46, 42];
		for (const f of features) {
			const u = (x - f.x) / 12;
			const v = (y - f.y) / 11;
			const d = f.square ? Math.max(Math.abs(u), Math.abs(v)) : Math.hypot(u, v);
			if (d > 1 || (!f.solid && d < 0.65))
				continue;
			if ((f.vertical && Math.abs(v) < 0.21) || (f.horizontal && Math.abs(u) < 0.21))
				continue;
			color = f.color ?? [232, 243, 240];
		}
		data.set(color, i * 4);
		data[i * 4 + 3] = 255;
	}
	return { data, width, height };
}

test('银环高光完整或分裂时只返回像素孔心，保持原图和坐标方向', () => {
	const features = [{ x: 31, y: 34, vertical: true }, { x: 68, y: 34 }, { x: 173, y: 121, horizontal: true }];
	for (const scale of [0.85, 1, 1.75]) {
		const image = imageOf(features, scale);
		const before = image.data.slice();
		const centers = silverCenters(image);
		assert.deepEqual(image.data, before);
		assert.equal(centers.length, features.length);
		for (const f of features) {
			const center = centers.find(p => Math.hypot(p.x - scale * f.x, p.y - scale * f.y) < 1);
			assert.ok(center);
			assert.deepEqual(Object.keys(center).sort(), ['x', 'y']);
		}
	}
});

test('实心贴片、方形反光、圆形丝印、金色焊盘及边界截断的亮环不提供银环孔心', () => {
	const image = imageOf([
		{ x: 27, y: 40, square: true, solid: true },
		{ x: 81, y: 40, square: true, vertical: true },
		{ x: 127, y: 40, color: [177, 185, 188] },
		{ x: 171, y: 40, color: [252, 237, 146] },
		{ x: 4, y: 95 },
	]);
	assert.deepEqual(silverCenters(image), []);
});
