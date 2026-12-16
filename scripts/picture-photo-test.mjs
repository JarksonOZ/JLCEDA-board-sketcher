import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { rectifyPicture } from '../iframe/src/photo-perspective.js';
import { suggestPlane } from '../iframe/src/photo-plane.js';
import { readPictureContours, traceSketch } from '../iframe/src/picture-trace.js';

const blue = [8, 129, 175];
const metal = [227, 179, 36];
const light = [204, 203, 204];

function raster(pixel, width = 360, height = 240) {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const color = pixel(i % width + 0.5, Math.floor(i / width) + 0.5);
		data.set(color ?? [245, 245, 245], 4 * i);
		data[4 * i + 3] = 255;
	}
	return { width, height, data };
}

test('自动识别实拍板面，只生成勾选的开孔，板边外的金环和板内方形焊盘不进入草图', () => {
	const image = raster((x, y) => {
		const outside = Math.hypot(x - 17, y - 17);
		if (outside < 12)
			return outside < 6 ? light : metal;
		if (x < 40 || x > 320 || y < 35 || y > 205)
			return;
		if (Math.hypot(x - 180, y - 120) < 37 || Math.hypot(x - 70, y - 53) < 4)
			return light;
		if (Math.abs(x - 240) < 8 && Math.abs(y - 108) < 8)
			return light;
		const d = Math.hypot(x - 281, y - 145);
		return d < 9 ? light : d < 15 ? metal : blue;
	});
	const before = image.data.slice();
	assert.equal(suggestPlane(image), undefined);
	const trace = readPictureContours(image, { mode: 'auto' });
	assert.equal(trace.photo, true);
	assert.equal(trace.holes.length, 3);
	assert.deepEqual(trace.holes.map(h => h.uncertain), [false, false, true]);
	const approved = new Set([0, 1]);
	const create = () => traceSketch({ x: 0, y: 0, angle: 0 }, trace, { width: 140, centered: true }, approved);
	assert.equal(pcbOutputs(create()).length, 3);
	approved.add(2);
	assert.equal(pcbOutputs(create()).length, 4);
	assert.deepEqual(image.data, before);
});

test('独立投影的斜板借助金环校正宽高比，保留圆孔，无参照时不自动拉伸', () => {
	const photo = ring => raster((u, v) => {
		const x = u / (1 - v / 800);
		const y = v / (1 - v / 800);
		if (x < 50 || x > 330 || y < 35 || y > 235)
			return;
		const r = Math.hypot(x - 228, y - 140);
		return r < 13 ? light : ring && r < 25 ? metal : blue;
	});
	assert.equal(suggestPlane(photo(false)), undefined);
	const image = photo(true);
	const plane = suggestPlane(image);
	assert.ok(plane);
	assert.ok(Math.abs(plane.aspect - 1.4) < 0.08);
	const corrected = rectifyPicture(image, plane.corners, plane.aspect);
	const trace = readPictureContours(corrected, { rectified: true, mode: 'photo' });
	assert.equal(trace.holes.length, 1);
	const { r } = trace.holes[0].segments[0];
	assert.ok(Math.abs(r * 280 / corrected.referenceWidth - 13) < 1);
});

test('环周小孔只列为候选，缺一孔不推算补孔', () => {
	const sample = n => raster((x, y) => {
		if (x < 40 || x > 320 || y < 35 || y > 205)
			return;
		const r = Math.hypot(x - 180, y - 120);
		if (r < 18)
			return light;
		for (let i = 0; i < n; i++) {
			const a = i * Math.PI / 3;
			if (Math.hypot(x - 180 - 31 * Math.cos(a), y - 120 - 31 * Math.sin(a)) < 4)
				return light;
		}
		return r < 41 ? metal : blue;
	});
	const trace = readPictureContours(sample(6), { mode: 'photo' });
	assert.equal(trace.holes.filter(h => h.kind === '环周孔' && h.uncertain).length, 6);
	assert.equal(trace.holes.filter(h => !h.uncertain).length, 1);
	assert.equal(readPictureContours(sample(5), { mode: 'photo' }).holes.length, 1);
});

test('实拍模式缺少板色时可退回线稿识别', () => {
	const image = raster((x, y) => x > 60 && x < 320 && y > 40 && y < 190 ? [0, 0, 0] : undefined);
	assert.throws(() => readPictureContours(image, { mode: 'photo' }), /彩色板面/);
	assert.equal(readPictureContours(image, { mode: 'outline' }).outer.segments.length, 4);
});
