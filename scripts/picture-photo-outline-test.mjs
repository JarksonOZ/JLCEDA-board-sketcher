import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dist } from '../iframe/src/geometry.js';
import { photoBoundary, photoOutline } from '../iframe/src/photo-outline.js';
import { readPictureContours } from '../iframe/src/picture-trace.js';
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

test('粗颗粒灰底上的黑板保留边缘缺口，纯噪声和无金属的阴影不认作板面', () => {
	for (const scale of [1, 2]) {
		const make = (board, metal) => {
			let seed = 44;
			return raster((x, y) => {
				const a = x / scale;
				const b = y / scale;
				seed = (seed * 16807) % 2147483647;
				const t = 120 + 180 * (seed / 2147483647 - 0.5);
				if (!board || a < 60 || a > 400 || b < 60 || b > 300 || (a > 210 && a < 270 && b < 100))
					return [t, t, t];
				return metal && Math.hypot(a - 130, b - 200) < 24 ? [225, 172, 80] : [45, 46, 48];
			}, 460 * scale, 360 * scale);
		};
		assert.equal(photoOutline(make(false, false)), null);
		assert.equal(photoOutline(make(true, false)), null);
		const { segments } = photoOutline(make(true, true)).outer;
		const { minX, minY, maxX, maxY } = loopInfo(segments).box;
		assert.ok(Math.max(Math.abs(minX / scale - 60), Math.abs(minY / scale - 60), Math.abs(maxX / scale - 400), Math.abs(maxY / scale - 300)) < 4);
		assert.ok(segments.some(s => Math.abs(s.a.y / scale - 260) < 3));
	}
});

test('灰底黑色圆板只估计主外圆，金环内暗孔留待核对，不填补缺孔', () => {
	for (const level of [130, 192]) {
		const image = raster((x, y) => {
			const gray = level + 12 * Math.sin(x * y);
			const distance = Math.hypot(x - 146, y - 120);
			if (distance > 90)
				return [gray, gray, gray];
			const d = Math.hypot(x - 170, y - 70);
			if (d < 17)
				return d < 8 ? [35, 35, 35] : [235, 189, 84];
			if (x > 135 && x < 157 && y < 42)
				return [210, 215, 216];
			return [38, 39, 40];
		});
		const result = readPictureContours(image);
		assert.equal(result.outer.segments[0].k, 'C');
		assert.ok(Math.abs(result.span - 180) < 4);
		assert.equal(result.outer.uncertain, true);
		assert.equal(result.holes.length, 1);
		assert.equal(result.holes[0].uncertain, true);
		assert.equal(result.ring, undefined);
	}
});

test('灰底圆板的清晰豁口不能按遮挡补成整圆', () => {
	const image = raster((x, y) => {
		if (Math.hypot(x - 160, y - 120) > 90 || (x > 146 && x < 174 && y < 44))
			return [155, 155, 155];
		return Math.hypot(x - 160, y - 100) < 15 ? [235, 189, 84] : [38, 39, 40];
	});
	assert.notEqual(photoOutline(image).outer.segments[0].k, 'C');
});

test('四点按直边补齐保留实际缺口，板内基准不能取代外框', () => {
	const make = notch => raster((x, y) => {
		if (x < 35 || x > 285 || y < 40 || y > 190)
			return white;
		if (x > 110 && x < 168 && y < 68)
			return notch ? white : [30, 30, 30];
		return blue;
	});
	const plane = { referenceOrigin: { x: 35, y: 40 }, referenceWidth: 250, referenceHeight: 150 };
	const options = { rectified: true, edge: 'flat' };
	const complete = photoOutline({ ...make(false), ...plane }, options);
	assert.equal(complete.outer.segments.length, 4);
	assert.ok(complete.outer.uncertain);
	const notched = photoOutline({ ...make(true), ...plane }, options);
	assert.ok(notched.outer.segments.some(s => Math.abs(s.a.y - 162) < 1));
	const inside = photoOutline({ ...make(false), ...plane, referenceOrigin: { x: 85, y: 70 }, referenceWidth: 150, referenceHeight: 90 }, options);
	assert.ok(Math.abs(loopInfo(inside.outer.segments).box.minX - 35) < 0.1);
	assert.ok(photoOutline({ ...make(false), ...plane }, { ...options, edge: 'raw' }).outer.segments.length > 4);
});

test('同一侧的多个深色接口可按直边补齐，保留中间真实的开口', () => {
	const image = raster((x, y) => {
		if (x < 25 || x > 295 || y < 30 || y > 200 || (x > 135 && x < 169 && y < 73))
			return white;
		return y < 56 && ((x > 49 && x < 96) || (x > 183 && x < 226)) ? [39, 39, 39] : green;
	});
	const trace = photoOutline(image, { edge: 'flat' });
	assert.equal(trace.inferred.length, 2);
	assert.ok(trace.outer.segments.some(s => Math.abs(s.a.y - 157) < 1));
	assert.equal(classifyContours(trace.outer.segments).length, 1);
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
