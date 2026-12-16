import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dist } from '../iframe/src/geometry.js';
import { photoBoundary, photoOutline } from '../iframe/src/photo-outline.js';
import { classifyContours, loopInfo } from '../iframe/src/topology.js';

const white = [245, 245, 245];
const green = [25, 146, 62];
const blue = [6, 129, 175];

function raster(pixel, width = 320, height = 230) {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const [r, g, b, a = 255] = pixel(x + 0.5, y + 0.5);
			data.set([r, g, b, a], (y * width + x) * 4);
		}
	}
	return { width, height, data };
}

test('彩色线条、透明底及实心背景不会误触实拍模式', () => {
	for (const image of [
		raster((x, y) => x % 8 < 1 || y % 9 < 1 ? blue : white),
		raster(() => [...green, 0]),
		raster(() => green),
		raster(() => white),
	]) {
		assert.equal(photoOutline(image), null);
	}
});

test('照片中的器件阴影不增加板宽，连接器台阶允许比较内收、拉直和原始边缘', () => {
	const fixture = (x, y) => {
		if (y < 23 || y > 200 || x > 282)
			return white;
		if (y >= 51 && y < 166) {
			if (x >= 15 && x < 31)
				return [130, 130, 130];
			if (x >= 31 && x < 56)
				return [42, 43, 46];
			if (x >= 56 && x < 60)
				return [172, 175, 168];
		}
		return x < 36 ? white : blue;
	};
	const image = raster(fixture);
	const original = image.data.slice();
	const { points, mask } = photoBoundary(image);
	assert.ok(points.some(p => Math.abs(p.y - 23) < 0.1));
	assert.equal(mask[100 * image.width + 23], 0);
	const { outer, inferred } = photoOutline(image);
	assert.equal(inferred.length, 3);
	assert.ok(inferred.some(s => dist(s.a, { x: 56, y: 64 }) < 0.1 && dist(s.b, { x: 56, y: 179 }) < 0.1));
	assert.ok(Math.abs(loopInfo(outer.segments).box.minX - 36) < 0.1);
	assert.equal(classifyContours(outer.segments).length, 1);
	const flat = photoOutline(image, { edge: 'flat' });
	assert.equal(flat.inferred.length, 1);
	assert.equal(flat.outer.segments.length, 4);
	const raw = photoOutline(image, { edge: 'raw' });
	assert.equal(raw.inferred.length, 0);
	assert.ok(raw.outer.segments.some(s => Math.abs(s.a.x - 60) < 0.1));
	assert.deepEqual(image.data, original);
	for (const turn of [(x, y) => fixture(320 - x, y), (x, y) => fixture(y, x), (x, y) => fixture(320 - y, x)]) {
		const rotated = photoOutline(raster(turn, 320, 320));
		assert.equal(rotated.inferred.length, 3);
		assert.equal(rotated.outer.segments.length, outer.segments.length);
	}
});

test('贴近画面边沿时补缝不会缩小板面，无效强度被拒绝', () => {
	const image = raster((x, y) => x < 1 || x > 319 || y < 1 || y > 229 ? white : green);
	const { outer } = photoOutline(image, { gap: 3 });
	const { box } = loopInfo(outer.segments);
	assert.ok(Math.abs(box.maxX - box.minX - 318) < 0.1);
	assert.ok(Math.abs(box.maxY - box.minY - 228) < 0.1);
	assert.throws(() => photoOutline(image, { gap: Infinity }), /修复强度/);
});

test('白色背景下的真实长凹口不按器件处理，保留半圆槽底', () => {
	const image = raster((x, y) => {
		if (x < 33 || x > 295 || y < 18 || y > 211 || (x < 58 && y > 42 && y < 172))
			return white;
		if (Math.hypot(x - 176, Math.max(0, y - 45)) < 20)
			return white;
		return green;
	});
	const { outer, inferred } = photoOutline(image);
	assert.equal(inferred.length, 0);
	assert.ok(outer.segments.some(s => s.k === 'A' && s.sw === Math.PI && dist(s.c, { x: 176, y: 185 }) < 1));
	assert.ok(outer.segments.some(s => Math.abs(s.a.x - 58) < 0.1));
});

test('矫正后只补齐阶梯板的疑似裁切边，保留切换回原始轮廓的选项', () => {
	const image = raster((x, y) => {
		if (y < 25 || y > 208 || x > 289 || (y < 84 ? x < 86 : x < 39 + (y - 84) / 12))
			return white;
		if (Math.abs(x - 172) < 2 && y < 60)
			return [238, 0, 0];
		return green;
	});
	const { outer, inferred } = photoOutline(image, { rectified: true });
	assert.equal(outer.segments.length, 6);
	assert.ok(outer.segments.every(s => s.k === 'L' && (s.a.x === s.b.x || s.a.y === s.b.y)));
	assert.equal(inferred.length, 1);
	assert.ok(Math.abs(inferred[0].a.x - 39) < 1);
	assert.ok(Math.abs(inferred[0].b.x - 39) < 1);
	assert.ok(outer.segments.some(s => dist(s.a, { x: 86, y: 146 }) < 1));
	assert.equal(photoOutline(image, { edge: 'raw', rectified: true }).inferred.length, 0);
	assert.equal(photoOutline(image).inferred.length, 0);
});
