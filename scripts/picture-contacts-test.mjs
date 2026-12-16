import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dist, L, xy } from '../iframe/src/geometry.js';
import { photoContacts } from '../iframe/src/photo-contacts.js';
import { classifyContours } from '../iframe/src/topology.js';

// 用独立的栅格判定绘制铜环，先画圆孔，随后沿指定方向开两处矩形缺口。
function contacts(features, scale = 1) {
	const width = 240 * scale;
	const height = 120 * scale;
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const x = (i % width + 0.5) / scale;
		const y = (Math.floor(i / width) + 0.5) / scale;
		let color = [15, 126, 105];
		for (const f of features) {
			const dx = x - f.x;
			const dy = y - f.y;
			const d = Math.hypot(dx, dy);
			if (d > f.outer)
				continue;
			const a = f.angle ?? 0;
			const u = dx * Math.cos(a) + dy * Math.sin(a);
			const v = dy * Math.cos(a) - dx * Math.sin(a);
			const gap = Math.abs(v) < f.ear && Math.abs(u) < f.outer - 1 && (!f.single || u > 0);
			color = d < f.radius || gap ? [211, 211, 223] : [175, 106, 80];
		}
		data.set(color, 4 * i);
		data[4 * i + 3] = 255;
	}
	const corners = [xy(0, 0), xy(width, 0), xy(width, height), xy(0, height)];
	const outer = { segments: corners.map((a, i) => L(a, corners[(i + 1) % 4])) };
	return { image: { width, height, data }, photo: { outer } };
}

test('旋转双耳孔保留两段内圆弧及缺口方向，不沿铜环外轮廓开孔', () => {
	const features = [
		{ x: 40, y: 45, radius: 14, outer: 23, angle: 0.45, ear: 6 },
		{ x: 170, y: 72, radius: 20, outer: 32, angle: -1.3, ear: 9 },
		{ x: 100, y: 52, radius: 6, outer: 6 },
	];
	for (const scale of [1, 2]) {
		const { image, photo } = contacts(features, scale);
		const before = image.data.slice();
		const holes = photoContacts(image, photo);
		assert.deepEqual(image.data, before);
		assert.deepEqual(holes.map(h => h.kind), ['双耳孔', '双耳孔', '小圆孔']);
		assert.ok(holes.every(h => h.uncertain && Number.isFinite(h.error)));
		assert.equal(classifyContours([...photo.outer.segments, ...holes.flatMap(h => h.segments)]).length, 4);
		for (let i = 0; i < 2; i++) {
			const { segments } = holes[i];
			const f = features[i];
			assert.equal(segments.length, 8);
			const arcs = segments.filter(s => s.k === 'A');
			assert.equal(arcs.length, 2);
			for (const { a, c } of arcs) {
				assert.ok(dist(c, xy(f.x * scale, image.height - f.y * scale)) < 1);
				assert.ok(Math.abs(dist(a, c) / scale - f.radius) < 1.5);
			}
			const edge = segments[0];
			const angle = Math.atan2(edge.b.y - edge.a.y, edge.b.x - edge.a.x);
			assert.ok(Math.abs(Math.cos(angle + f.angle)) < 0.1);
		}
	}
});

test('不把圆孔、单侧反光和孤立亮点猜成双耳孔或小孔', () => {
	const { image, photo } = contacts([
		{ x: 42, y: 72, radius: 14, outer: 23 },
		{ x: 120, y: 52, radius: 14, outer: 23, angle: 0.87, ear: 7, single: true },
		{ x: 194, y: 66, radius: 5, outer: 5 },
	]);
	assert.deepEqual(photoContacts(image, photo), []);
});
