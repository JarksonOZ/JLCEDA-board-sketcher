import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectPhotoBores, metalRings } from '../iframe/src/photo-bores.js';

function plate(features, scale = 1) {
	const width = Math.round(216 * scale);
	const height = Math.round(158 * scale);
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const x = (i % width + 0.5) / scale;
		const y = (Math.floor(i / width) + 0.5) / scale;
		let color = [15, 128, 170];
		for (const f of features) {
			const dx = x - f.x;
			const dy = y - f.y;
			const d = Math.hypot(dx, dy);
			const outer = f.square ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.hypot(dx, dy / (f.stretch ?? 1));
			if (outer > f.outer)
				continue;
			const light = 0.78 + 0.2 * dx / f.outer;
			color = f.metal ?? [215 * light, 158 * light, 43 * light];
			if (f.vias) {
				const t = Math.round(Math.atan2(dy, dx) * 4 / Math.PI) * Math.PI / 4;
				if (Math.hypot(dx - 15 * Math.cos(t), dy - 15 * Math.sin(t)) < 2.5)
					color = [125, 96, 54];
			}
			if (d < f.r)
				color = f.center ?? [201, 198, 196];
			if (f.annotated && dx > f.r * 0.7 && Math.abs(dy) < 1.5)
				color = [255, 12, 0];
		}
		data.set(color, 4 * i);
		data[4 * i + 3] = 255;
	}
	return { width, height, data };
}

test('阴影、像素缩放和局部标注下使用金属环内径，保持左上原点与浮点孔心', () => {
	const features = [
		{ x: 32.5, y: 19.4, r: 5.6, outer: 10 },
		{ x: 166.3, y: 98.7, r: 14.2, outer: 29, annotated: true },
	];
	for (const scale of [0.85, 1, 1.6, 2.5]) {
		const image = plate(features, scale);
		const before = image.data.slice();
		const holes = detectPhotoBores(image);
		assert.deepEqual(image.data, before);
		assert.equal(holes.length, features.length);
		for (const [i, { x, y, r, uncertain }] of holes.entries()) {
			assert.ok(Math.hypot(x - scale * features[i].x, y - scale * features[i].y) < 0.55);
			assert.ok(Math.abs(r - scale * features[i].r) < 0.45);
			assert.equal(uncertain, false);
		}
	}
});

test('方焊盘亮斑、实心焊盘、非中性颜色、截断金属环均不作为机械孔', () => {
	const image = plate([
		{ x: 30, y: 45, r: 10, outer: 16, square: true },
		{ x: 70, y: 84, r: 0, outer: 13 },
		{ x: 148, y: 94, r: 9, outer: 17, center: [153, 161, 243] },
		{ x: 4, y: 135, r: 5, outer: 10 },
	]);
	assert.deepEqual(detectPhotoBores(image), []);
});

test('浅金环与带过孔阵列的方焊盘均提取内孔，方形外缘不参与透视校正', () => {
	const metal = [238, 232, 202];
	const ring = { x: 33, y: 40, r: 9, outer: 16, metal };
	const pad = { x: 98, y: 95, r: 10, outer: 23, metal, square: true };
	for (const scale of [1, 1.7]) {
		const image = plate([ring, { ...pad, vias: true }, { ...pad, x: 162 }], scale);
		assert.equal(metalRings(image).length, 1);
		const holes = detectPhotoBores(image);
		assert.equal(holes.length, 2);
		for (const [i, f] of [ring, pad].entries()) {
			assert.equal(holes[i].uncertain, false);
			assert.ok(Math.hypot(holes[i].x - scale * f.x, holes[i].y - scale * f.y) < 0.55);
			assert.ok(Math.abs(holes[i].r - scale * f.r) < 0.45);
		}
	}
});

test('保留孤立的候选孔，外环拉长需要复核，同批针脚孔不生成多余轮廓', () => {
	const slot = { x: 41, y: 90, r: 8, outer: 14, stretch: 1.35 };
	const main = { x: 154, y: 87, r: 19, outer: 32 };
	const pin = { x: 21, y: 22, r: 3.5, outer: 6 };
	assert.equal(detectPhotoBores(plate([pin]))[0].uncertain, true);
	const pins = Array.from({ length: 7 }, (_, i) => ({ ...pin, x: pin.x + 19 * i }));
	const holes = detectPhotoBores(plate([...pins, slot, main])).sort((a, b) => a.x - b.x);
	assert.deepEqual(holes.map(h => h.uncertain), [true, false]);
	assert.ok(Math.abs(holes[0].r - slot.r) < 0.5);
	assert.ok(Math.abs(holes[1].r - main.r) < 0.5);
});
