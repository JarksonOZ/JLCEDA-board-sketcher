import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blank, entity, point, xy } from '../iframe/src/geometry.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { tracePicture } from '../iframe/src/picture-outline.js';
import { newTraceSheet, readPictureContours, traceSketch } from '../iframe/src/picture-trace.js';
import { featureCandidates } from '../iframe/src/reconstruction.js';

function raster(ink, { width = 300, height = 200, dark, transparent } = {}) {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const coverage = Math.max(0, Math.min(1, ink(x + 0.5, y + 0.5)));
			const i = (y * width + x) * 4;
			const value = transparent ? 255 : (dark ? 25 + 220 * coverage : 248 - 220 * coverage);
			data[i] = data[i + 1] = data[i + 2] = value;
			data[i + 3] = transparent ? 255 * coverage : 255;
		}
	}
	return { width, height, data };
}

const board = (x, y) => Math.max(Math.abs(x - 150) - 120, Math.abs(y - 100) - 75);
const hole = (x, y) => Math.hypot(x - 100, y - 100) - 14;
const slot = (x, y) => Math.hypot(Math.max(0, Math.abs(x - 200) - 22), y - 100) - 9;
const lines = thickness => (x, y) => (thickness + 1) / 2 - Math.min(...[board, hole, slot].map(f => Math.abs(f(x, y))));

function verify(contour, expected) {
	const { points, error } = contour;
	assert.ok(points.length > 12);
	assert.notDeepEqual(points[0], points.at(-1));
	assert.ok(error >= 0 && error < 1);
	const bounds = ['x', 'y'].flatMap(k => [Math.min(...points.map(p => p[k])), Math.max(...points.map(p => p[k]))]);
	for (const [i, n] of bounds.entries())
		assert.ok(Math.abs(n - expected[i]) <= 0.6, `${bounds} / ${expected}`);
}

function verifyBoard({ outer, holes, threshold }) {
	assert.ok(threshold >= 1 && threshold <= 254);
	verify(outer, [30, 270, 25, 175]);
	assert.equal(holes.length, 2);
	verify(holes[0], [86, 114, 86, 114]);
	verify(holes[1], [169, 231, 91, 109]);
}

test('不同底色和线宽下重建描边中心，避免一条线生成两道轮廓', () => {
	for (const opts of [{}, { dark: true }, { transparent: true }]) {
		for (const thickness of [1, 2, 3, 5, 6, 8])
			verifyBoard(tracePicture(raster(lines(thickness), opts)));
	}
});

test('旋转图片沿左下角定位，原草图及图片保留，直槽可以继续重建', () => {
	const book = blank();
	book.unit = 'mil';
	entity(book, 'circle', [point(book, xy(5, 10))], { r: 2 });
	const pic = { x: 10, y: -5, angle: Math.PI / 2, width: 150 };
	book.pictures = [pic];
	const before = structuredClone(book);
	const t = readPictureContours(raster(lines(3)));
	const d = traceSketch(pic, t, { width: t.span / 2 }, new Set([0, 1]));
	const result = newTraceSheet(book, d);
	assert.deepEqual(book, before);
	assert.deepEqual(result.otherSheets[0], before);
	assert.equal(result.unit, 'mil');
	assert.equal(result.sheetId, 's2');
	assert.equal(result.pictures, undefined);
	assert.equal(pcbOutputs(result).length, 3);
	const hole = Object.values(result.entities).find(e => e.kind === 'circle');
	const pos = result.points[hole.p[0]];
	assert.ok(Math.abs(pos.x + 40) < 0.1 && Math.abs(pos.y - 45) < 0.1);
	assert.ok(featureCandidates(result).some(item => item.kind === 'slot'));
});

test('实心剪影保留孔槽，忽略孤立噪点与板外图形，不改原图', () => {
	const image = raster((x, y) => {
		if (x === 55.5 && y === 45.5)
			return 0;
		return Math.max(Math.min(-board(x, y), hole(x, y), slot(x, y)) + 0.5, 6 - Math.hypot(x - 12, y - 55));
	});
	const original = image.data.slice();
	verifyBoard(tracePicture(image));
	assert.deepEqual(image.data, original);
});

test('阶梯外框和凹口保留内侧边缘', () => {
	const image = raster((x, y) => {
		const step = Math.min(125 - x, 60 - y);
		const notch = Math.min(20 - Math.abs(x - 200), y - 130);
		return 3.5 - Math.abs(Math.max(board(x, y), step, notch));
	});
	const { outer, holes } = tracePicture(image);
	assert.equal(holes.length, 0);
	verify(outer, [30, 270, 25, 175]);
	for (const [u, v] of [[125, 41], [49, 60], [180, 144], [200, 130], [220, 170], [180, 130], [220, 130]])
		assert.ok(outer.points.some(p => Math.hypot(p.x - u, p.y - v) < 0.7));
});

test('按用户阈值识别，补合小断线但不擅自封闭明显开口', () => {
	const breakLine = n => raster((x, y) => Math.abs(x - 140) < n / 2 && y < 40 ? 0 : 1.5 - Math.abs(board(x, y)));
	assert.throws(() => tracePicture(breakLine(2), { gap: 0 }), /外框/);
	const result = tracePicture(breakLine(2), { threshold: 128, gap: 1 });
	assert.equal(result.threshold, 128);
	verify(result.outer, [30, 270, 25, 175]);
	assert.throws(() => tracePicture(breakLine(4), { gap: 1 }), /外框/);
	verify(tracePicture(breakLine(4), { gap: 2 }).outer, [30, 270, 25, 175]);
	assert.throws(() => tracePicture(breakLine(12), { gap: 3 }), /外框/);
	const open = raster((x, y) => {
		if (Math.hypot(x - 150, y - 100) < 40)
			return 1;
		return y < 60 && x < 150 ? 0 : 1.5 - Math.abs(board(x, y));
	});
	assert.throws(() => tracePicture(open), /外框/);
});

test('空白、截断、噪声过多或错误图片给出明确提示', () => {
	assert.throws(() => tracePicture(raster(() => 0)), /外框/);
	assert.throws(() => tracePicture(raster(() => 1, { dark: true })), /外框/);
	assert.throws(() => tracePicture(raster((x, y) => -board(x + 50, y))), /留出空白/);
	assert.throws(() => tracePicture(raster((x, y) => (x + y) % 2, { width: 500, height: 500 }), { gap: 0 }), /过多/);
	assert.throws(() => tracePicture({ width: 5000, height: 8, data: [] }), /板框图片/);
	assert.throws(() => tracePicture(raster(() => 0), { threshold: 255 }), /阈值/);
});
