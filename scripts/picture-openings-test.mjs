import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dist } from '../iframe/src/geometry.js';
import { photoOpenings } from '../iframe/src/photo-openings.js';
import { photoOutline } from '../iframe/src/photo-outline.js';
import { loopInfo } from '../iframe/src/topology.js';

const board = [24, 151, 105];
const gold = [229, 208, 130];
const copper = [180, 121, 87];
const light = [223, 220, 219];

function detect(pixel) {
	const width = 360;
	const height = 240;
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const x = i % width + 0.5;
		const y = Math.floor(i / width) + 0.5;
		const outside = x < 15 || x > width - 15 || y < 15 || y > height - 15;
		data.set(outside ? light : (pixel(x, y) ?? board), i * 4);
		data[i * 4 + 3] = 255;
	}
	const image = { width, height, data };
	const photo = photoOutline(image);
	const mask = photo.mask.slice();
	const results = photoOpenings(image, photo);
	assert.deepEqual(photo.mask, mask);
	return results;
}

function obround(x, y, angle) {
	const u = x * Math.cos(angle) + y * Math.sin(angle);
	const v = y * Math.cos(angle) - x * Math.sin(angle);
	return Math.hypot(Math.max(0, Math.abs(u) - 17), v);
}

test('镀金长圆槽按内缘生成两直线两半圆，沿斜槽主轴定位并转换为左下原点', () => {
	const openings = detect((x, y) => {
		const d = obround(x - 85, y - 65, Math.PI / 6);
		if (d < 19)
			return d < 7 ? light : gold;
		if (obround(x - 223, y - 170, 0) < 8)
			return light;
	});
	assert.equal(openings.length, 2);
	for (const [i, item] of openings.entries()) {
		assert.equal(item.kind, '长圆槽');
		assert.equal(item.uncertain, false);
		assert.deepEqual(item.segments.map(s => s.k), ['L', 'A', 'L', 'A']);
		const [, arc, , end] = item.segments;
		assert.ok(Math.abs(dist(arc.c, arc.a) - (i ? 8 : 7)) < 1);
		assert.ok(Math.abs(dist(arc.c, end.c) - 34) < 1);
		assert.ok(Math.abs((arc.c.y + end.c.y) / 2 - (i ? 70 : 175)) < 1);
		assert.ok(Math.abs((arc.c.x + end.c.x) / 2 - (i ? 223 : 85)) < 1);
	}
});

test('弧边异形窗保留真实直边，两排不同方向的铜触点只能作为待核对候选', () => {
	const openings = detect((x, y) => {
		if (Math.hypot(x - 273, y - 117) < 34 && x < 291)
			return light;
		for (const [cx, cy, angle] of [[118, 62, 0], [118, 164, -0.32]]) {
			const u = (x - cx) * Math.cos(angle) + (y - cy) * Math.sin(angle);
			const v = (y - cy) * Math.cos(angle) - (x - cx) * Math.sin(angle);
			if (Math.abs(u) < 70 && Math.abs(v) < (Math.abs(u) < 30 ? 20 : 15))
				return Math.abs(v) < 13 && (u + 70) % 10 < 6 ? copper : light;
		}
	});
	const windows = openings.filter(h => h.kind === '异形窗');
	assert.equal(windows.length, 1);
	assert.equal(windows[0].uncertain, false);
	const box = loopInfo(windows[0].segments).box;
	assert.ok(Math.abs(box.maxX - 291) < 2);
	assert.equal(openings.filter(h => h.kind === '触点窗' && h.uncertain).length, 2);
	assert.equal(openings.length, 3);
});

test('实心长圆焊盘、普通圆孔、并排铜环及反光方焊盘均不生成槽窗', () => {
	const openings = detect((x, y) => {
		if (obround(x - 80, y - 70, 0) < 17)
			return gold;
		if (Math.hypot(x - 265, y - 80) < 34 || (Math.abs(x - 110) < 16 && Math.abs(y - 173) < 16))
			return light;
		const d = Math.min(Math.hypot(x - 217, y - 169), Math.hypot(x - 252, y - 169));
		if (d < 20)
			return d < 11 ? light : copper;
	});
	assert.deepEqual(openings, []);
});
