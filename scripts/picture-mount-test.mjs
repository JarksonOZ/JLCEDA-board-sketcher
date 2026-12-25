import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dist } from '../iframe/src/geometry.js';
import { readPictureContours } from '../iframe/src/picture-trace.js';
import { pointInside } from '../iframe/src/topology.js';

const gold = [242, 201, 105];

function sample({ color, background, scale = 1, angle = 0, pixel }) {
	const width = 540 * scale;
	const height = 460 * scale;
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const u = (i % width + 0.5) / scale - 270;
		const v = (Math.floor(i / width) + 0.5) / scale - 230;
		const x = u * Math.cos(angle) + v * Math.sin(angle);
		const y = v * Math.cos(angle) - u * Math.sin(angle);
		const inside = Math.abs(x) <= 169 && Math.abs(y) <= 110;
		const bg = typeof background === 'function' ? background(x, y) : background;
		data.set(inside ? pixel(x, y) ?? color : bg, i * 4);
		data[i * 4 + 3] = 255;
	}
	return readPictureContours({ width, height, data }, { mode: 'photo' });
}

test('斜放、缩放、孔环明暗不同，逐个比对实际孔心与内径', () => {
	for (const [angle, scale] of [[0, 1], [0.37, 1], [-0.54, 2]]) {
		const background = [62, 62, 62];
		const trace = sample({
			angle,
			scale,
			color: [26, 147, 90],
			background,
			pixel(x, y) {
				const d = Math.hypot(Math.abs(x) - 143, Math.abs(y) - 85);
				if (d < 13)
					return background;
				if (d < 17 && x < 0)
					return gold;
			},
		});
		const actual = trace.holes.filter(h => !h.uncertain);
		assert.equal(actual.length, 4);
		for (const x of [-143, 143]) {
			for (const y of [-85, 85]) {
				const cx = (270 + x * Math.cos(angle) - y * Math.sin(angle)) * scale;
				const cy = (230 - y * Math.cos(angle) - x * Math.sin(angle)) * scale;
				assert.ok(actual.some(({ segments: [s] }) => s.k === 'C' && dist(s.c, { x: cx, y: cy }) < 2 && Math.abs(s.r - 13 * scale) < 2));
			}
		}
	}
});

test('排针、反光丝印和同色印刷圆点不应自动成为安装孔', () => {
	const trace = sample({
		color: [34, 104, 184],
		background: [110, 110, 110],
		pixel(x, y) {
			if (Math.hypot(Math.abs(x) - 143, Math.abs(y) - 85) < 11)
				return [254, 254, 254];
			if (Math.abs(x) < 110) {
				const d = Math.hypot(x - 20 * Math.round(x / 20), y - 92);
				if (d < 4)
					return [49, 47, 44];
				if (d < 8)
					return gold;
			}
		},
	});
	assert.ok(trace.holes.every(h => h.uncertain));
});

test('折弯内槽保持中心材料，仅供核对', () => {
	for (const angle of [0, -0.3]) {
		const trace = sample({
			angle,
			color: [45, 157, 86],
			background: [210, 210, 210],
			pixel(x, y) {
				if (Math.abs(x) < 44 && Math.abs(y) < 35 && (x < -32 || Math.abs(y) > 22))
					return [65, 65, 65];
			},
		});
		assert.ok(trace.holes.some(h => h.uncertain && h.segments.length >= 6 && !pointInside({ x: 270, y: 230 }, h.segments)));
	}
});

test('大圆形内窗用底纹与内缘验证，实心圆斑和椭圆不能补成圆窗', () => {
	function grain(x, y) {
		const value = Math.round(132 + 37 * Math.sin(3 * x + 1.52 * y));
		return [value, value, value];
	}
	for (const [angle, scale, kind] of [[0, 1, '圆'], [0.52, 2, '圆'], [0.24, 1, '实心'], [0.31, 1, '椭圆']]) {
		const trace = sample({
			angle,
			scale,
			color: [41, 126, 63],
			background: grain,
			pixel(x, y) {
				if (Math.hypot(x - 38, (y + 12) * (kind === '椭圆' ? 1.5 : 1)) < 53)
					return kind === '实心' ? [130, 130, 130] : grain(x, y);
			},
		});
		const holes = trace.holes.filter(h => !h.uncertain && h.segments[0].k === 'C');
		assert.equal(holes.length, Number(kind === '圆'));
		if (holes.length)
			assert.ok(Math.abs(holes[0].segments[0].r - 53 * scale) < 1);
	}
});

test('旋转的纹理槽保留中心材料，无开口时不得按纹理补槽', () => {
	for (const [scale, angle, slot] of [[1, 0, true], [1, 0.64, true], [2, Math.PI, true], [1, 0, false], [2, 0.3, false]]) {
		let seed = 97;
		const grain = () => {
			seed = seed * 16807 % 2147483647;
			const value = 120 + 170 * (seed / 2147483647 - 0.5);
			return [value, value, value];
		};
		const trace = sample({
			scale,
			angle,
			background: grain,
			color: [47, 47, 49],
			pixel(x, y) {
				if (slot && Math.abs(x) < 54 && Math.abs(y) < 52 && (x < -36 || Math.abs(y) > 34))
					return grain();
				if (Math.hypot(x + 126, y - 61) < 24)
					return gold;
			},
		});
		const side = { x: (270 - 45 * Math.cos(angle)) * scale, y: (230 + 45 * Math.sin(angle)) * scale };
		assert.equal(trace.holes.filter(h => pointInside(side, h.segments)).length, Number(slot));
		assert.ok(trace.holes.every(h => h.uncertain && !pointInside({ x: 270 * scale, y: 230 * scale }, h.segments)));
	}
});
