import assert from 'node:assert/strict';
import { test } from 'node:test';
import { xy } from '../iframe/src/geometry.js';
import { picturePlane, rectifyPicture } from '../iframe/src/photo-perspective.js';
import { tracePicture } from '../iframe/src/picture-outline.js';

function raster(width, height, color) {
	const data = new Uint8ClampedArray(4 * width * height);
	for (let i = 0; i < width * height; i++)
		data.set(color(i % width + 0.5, Math.floor(i / width) + 0.5), 4 * i);
	return { width, height, data };
}

function near(a, b, epsilon = 1e-8) {
	assert.ok(Math.abs(a - b) < epsilon, `${a} 和 ${b} 的差值超过容差`);
}

const rectangle = (x1, y1, x2, y2) => [xy(x1, y1), xy(x2, y1), xy(x2, y2), xy(x1, y2)];

test('正视校正时保留原图的像素中心和全部边缘，不修改输入', () => {
	const image = raster(120, 80, (x, y) => [x, y, x + y, 255]);
	const original = image.data.slice();
	const out = rectifyPicture(image, rectangle(20, 20, 100, 60), 2);
	assert.equal(out.width, 120);
	assert.equal(out.height, 80);
	assert.deepEqual(out.data, original);
	near(out.referenceWidth, 80);
	out.data.fill(0);
	assert.deepEqual(image.data, original);
});

test('使用板内四孔校正斜图，恢复基准框外的板边和圆孔', () => {
	// 从已知平面做一次独立的透视投影，原图左上角在两套坐标中重合。
	const tilt = p => xy(p.x / (1 + p.y / 400), p.y / (1 + p.y / 400));
	const points = rectangle(60, 40, 170, 130);
	const corners = points.map(tilt);
	const image = raster(220, 160, (u, v) => {
		const x = u / (1 - v / 400);
		const y = v / (1 - v / 400);
		const board = x >= 30 && x < 200 && y >= 20 && y < 160;
		const hole = points.some(p => Math.hypot(x - p.x, y - p.y) < 10);
		return board && !hole ? [20, 34, 62, 255] : [238, 248, 248, 255];
	});
	const { unit } = picturePlane(corners);
	const center = unit(tilt(xy(115, 85)));
	near(center.x, 0.5);
	near(center.y, 0.5);
	const out = rectifyPicture(image, corners, 110 / 90);
	const scale = out.referenceWidth / 110;
	assert.equal(out.width, 440);
	assert.equal(out.height, 320);
	near(scale, 1.2);
	for (const p of [...points, xy(30, 20), xy(200, 160)]) {
		const mapped = out.project(tilt(p));
		near(mapped.x, p.x * scale);
		near(mapped.y, p.y * scale);
	}
	// 右上方处于原图范围以外，应填原底色，不能留下透明或黑色的假板边。
	assert.deepEqual([...out.data.slice(4 * (out.width - 1), 4 * out.width)], [238, 248, 248, 255]);
	const { outer, holes } = tracePicture(out);
	assert.equal(holes.length, 4);
	function verify(path, x, y, width, height) {
		const xs = path.points.map(p => p.x);
		const ys = path.points.map(p => p.y);
		near(Math.min(...xs), x * scale, 1.5);
		near(Math.min(...ys), y * scale, 1.5);
		near(Math.max(...xs), (x + width) * scale, 1.5);
		near(Math.max(...ys), (y + height) * scale, 1.5);
	}
	verify(outer, 30, 20, 170, 140);
	for (const [i, p] of [points[0], points[1], points[3], points[2]].entries())
		verify(holes[i], p.x - 10, p.y - 10, 20, 20);
});

test('透明背景插值时不带入隐藏颜色', () => {
	const image = raster(80, 60, (x, y) => Math.hypot(x - 40, y - 30) < 20 ? [230, 60, 20, 255] : [0, 255, 0, 0]);
	const out = rectifyPicture(image, [xy(10, 9), xy(60, 4), xy(73, 51), xy(6, 56)], 1.35);
	assert.equal(out.data[3], 0);
	let blended = 0;
	for (let i = 0; i < out.data.length; i += 4) {
		if (out.data[i + 3] > 0 && out.data[i + 3] < 255) {
			blended++;
			assert.deepEqual([...out.data.slice(i, i + 3)], [230, 60, 20]);
		}
	}
	assert.ok(blended > 50);
});

test('大图输出长边不超过 1600，原图四角都在校正范围内', () => {
	const image = raster(1800, 500, () => [255, 255, 255, 255]);
	const out = rectifyPicture(image, [xy(120, 45), xy(1680, 96), xy(1650, 430), xy(134, 445)], 4);
	assert.equal(Math.max(out.width, out.height), 1600);
	for (const p of rectangle(0, 0, image.width, image.height)) {
		const { x, y } = out.project(p);
		assert.ok(x >= 0 && y >= 0 && x <= out.width + 1e-6 && y <= out.height + 1e-6);
	}
});

test('拒绝无效图片、异常比例、越界或交叉角点和穿过画面的消失线', () => {
	const image = raster(220, 160, () => [0, 0, 0, 255]);
	const good = rectangle(20, 20, 180, 100);
	assert.throws(() => rectifyPicture({}, good, 2), /图片/);
	for (const aspect of [0, -1, Number.NaN, Infinity, 1e9, 1e-9])
		assert.throws(() => rectifyPicture(image, good, aspect), /宽/);
	for (const corners of [[], rectangle(-1, 2, 4, 5), rectangle(20, 3, 221, 150), rectangle(0, 0, Number.NaN, 10)])
		assert.throws(() => rectifyPicture(image, corners, 2), /四个校正点/);
	for (const corners of [[...good].reverse(), [good[0], good[2], good[1], good[3]], rectangle(10, 10, 10, 50)])
		assert.throws(() => rectifyPicture(image, corners, 2), /角点/);
	assert.throws(() => rectifyPicture(image, [xy(20, 20), xy(180, 20), xy(110, 80), xy(90, 80)], 2), /透视过强/);
});
