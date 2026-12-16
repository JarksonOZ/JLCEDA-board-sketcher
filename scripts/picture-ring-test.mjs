import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dimensionInputValue, dimText } from '../iframe/src/dimension-layout.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { detectRing } from '../iframe/src/picture-ring.js';
import { readPictureContours, traceSketch } from '../iframe/src/picture-trace.js';
import { featureList } from '../iframe/src/reconstruction.js';

const tau = 2 * Math.PI;

// 像素中心到线条的覆盖率近似抗锯齿，不依赖画布或用户图片。
function sample({ n = 18, start = 0, size = 1, missing = -1, offset = -1, style = 'light', pitch = 117, h = 5.4, frame = 'circle', pen = 1.6, guide = false } = {}) {
	const width = Math.round(473 * size);
	const height = Math.round(362 * size);
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const x = (i % width + 0.5) / size - 183.2;
		const y = 173.4 - (Math.floor(i / width) + 0.5) / size;
		const distance = Math.sqrt(x * x + y * y);
		const angle = Math.atan2(y, x) - start;
		const k = Math.round(angle * n / tau);
		const index = (k + n) % n;
		const u = Math.abs(Math.max(Math.abs(x), Math.abs(y)) - 148);
		const arc = Math.abs(distance - 148);
		let edge = frame === 'square' ? u : arc;
		if (index !== missing && Math.abs(distance - pitch) < h + 8) {
			const t = angle - k * tau / n;
			const dx = distance * Math.cos(t) - pitch + (index === offset ? 3 : 0);
			const dy = distance * Math.sin(t);
			edge = Math.min(edge, Math.abs(Math.sqrt(dx * dx + dy * dy) - h));
		}
		const grid = Math.min(Math.abs(x % 15), Math.abs(y % 15)) < 0.7 ? 0.1 : 0;
		const dash = guide && Math.abs(distance - pitch) < 0.7 && Math.cos(53 * angle) > 0 ? 0.6 : 0;
		const ink = Math.max(grid, dash, Math.min(1, (pen / 2 - edge) * size + 0.5));
		const color = style === 'light' ? 242 - 206 * ink : 41 + 206 * ink;
		data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = style === 'transparent' ? 0 : color;
		data[4 * i + 3] = style === 'transparent' ? 255 * ink : 255;
	}
	return { width, height, data };
}

test('圆板偏离图片中心，在浅色、暗色和透明背景下拟合任意起始角的整圈圆孔', () => {
	for (const opts of [
		{ style: 'light', n: 24, start: 0, size: 1, guide: true },
		{ style: 'dark', n: 12, start: 0.083, size: 1.5 },
		{ style: 'transparent', n: 7, start: 0.19, size: 0.75 },
		{ style: 'light', n: 32, start: 0.15, size: 1, h: 9.6 },
		{ style: 'light', n: 4, start: 0.05, size: 1, guide: true },
	]) {
		const found = detectRing(sample(opts));
		assert.ok(found);
		const close = (a, b) => assert.ok(Math.abs(a / opts.size - b) < 0.2);
		close(found.outer.x, 183.2);
		close(found.outer.y, 173.4);
		close(found.outer.r, 148);
		close(found.pitchRadius, 117);
		assert.equal(found.holes.length, opts.n);
		for (const [i, p] of found.holes.entries()) {
			close(p.r, opts.h ?? 5.4);
			close(p.x, 183.2 + 117 * Math.cos(opts.start + i * tau / opts.n));
			close(p.y, 173.4 - 117 * Math.sin(opts.start + i * tau / opts.n));
		}
	}
});

test('矩形板、缺孔、孔位偏移或只有虚线节圆时拒绝按等分阵列重建', () => {
	for (const opts of [{ frame: 'square' }, { missing: 6 }, { offset: 11 }, { h: -8, guide: true }])
		assert.equal(detectRing(sample(opts)), null);
});

test('图片校准后输出可继续编辑的阵列，取消任意一孔不自动补孔', () => {
	const trace = readPictureContours(sample({ n: 24, guide: true }));
	const selected = new Set(Array.from({ length: 24 }, (_, i) => i));
	const params = { width: 100, pitch: 80, diameter: 3.2, angle: 0, centered: true, link: true };
	const make = patch => traceSketch({ x: 7, y: -19, angle: 0 }, trace, { ...params, ...patch }, selected);
	const d = make();
	assert.equal(pcbOutputs(d).length, 25);
	assert.equal(d.patterns[0].centerRef, 'O');
	const driver = d.constraints.find(c => c.type === 'diameter' && c.refs[0] === d.patterns[0].seeds[0]);
	assert.equal(dimText(d, driver), 'Ø3.2 mm × 24');
	assert.equal(dimensionInputValue(d, driver), '3.2');
	assert.ok(Math.abs(featureList(d).find(f => f.kind === 'circular').params.pitchDiameter - 80) < 1e-8);
	assert.throws(() => make({ pitch: 105 }));
	assert.throws(() => make({ diameter: 25 }));
	assert.throws(() => make({ width: 0 }));
	const independent = make({ link: false });
	assert.equal(independent.patterns.length, 0);
	assert.equal(pcbOutputs(independent).length, 25);
	selected.delete(5);
	const incomplete = make();
	assert.equal(incomplete.patterns.length, 0);
	assert.equal(pcbOutputs(incomplete).length, 24);
});
