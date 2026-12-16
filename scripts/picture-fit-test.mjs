import assert from 'node:assert/strict';
import { test } from 'node:test';
import { A, blank, C, dir, dist, edgeAt, entity, L, lengthOf, norm, point, polar, xy } from '../iframe/src/geometry.js';
import { fitPictureContour } from '../iframe/src/picture-fit.js';
import { detectFillets } from '../iframe/src/rebuild-fillet.js';
import { detectSlots } from '../iframe/src/rebuild-slot.js';
import { classifyContours } from '../iframe/src/topology.js';

// 模拟屏幕上的像素阶梯，并让真实坐标落在像素中心之间。
function pixelPath(edges, angle = 0) {
	const path = [];
	for (const edge of edges) {
		const n = Math.ceil(lengthOf(edge) * 2);
		for (let i = 0; i < n; i++) {
			const pt = edgeAt(edge, i / n);
			const rot = polar(dir(pt) + angle, norm(pt));
			const p = xy(Math.round(rot.x + 0.25), Math.round(rot.y - 0.07));
			if (!path.length || dist(path.at(-1), p) > 0)
				path.push(p);
		}
	}
	if (!dist(path[0], path.at(-1)))
		path.pop();
	return path;
}

function box(w, h, r, q = r) {
	const a = xy(q, 0);
	const b = xy(w - q, 0);
	const c = xy(w, q);
	const d = xy(w, h - r);
	const e = xy(w - r, h);
	const f = xy(r, h);
	const g = xy(0, h - r);
	const l = xy(0, q);
	return [
		L(a, b),
		A(b, c, xy(w - q, q), Math.PI / 2),
		L(c, d),
		A(d, e, xy(w - r, h - r), Math.PI / 2),
		L(e, f),
		A(f, g, xy(r, h - r), Math.PI / 2),
		L(g, l),
		A(l, a, xy(q, q), Math.PI / 2),
	].filter(x => dist(x.a, x.b) > 0);
}

function sketch(segments) {
	const d = blank();
	assert.equal(classifyContours(segments).length, 1);
	const ids = segments.map(e => point(d, e.a));
	for (const [i, e] of segments.entries()) {
		const j = (i + 1) % ids.length;
		assert.ok(dist(e.b, segments[j].a) < 1e-7);
		if (e.k === 'L')
			entity(d, 'line', [ids[i], ids[j]]);
		else
			entity(d, 'arc', [point(d, e.c), ids[i], ids[j]], { cw: e.sw < 0 });
	}
	return d;
}

test('整圆恢复中心与半径，保留亚像素精度', () => {
	for (const r of [3, 8, 34.2, 270]) {
		const c = xy(246, 87);
		const { segments, error } = fitPictureContour(pixelPath([C(c, r)]));
		assert.equal(segments.length, 1);
		assert.equal(segments[0].k, 'C');
		assert.ok(dist(segments[0].c, c) < 0.5 && Math.abs(segments[0].r - r) < 0.45);
		assert.ok(error < 1);
	}
});

test('圆角矩形和旋转槽孔可重新建立参数关系，支持两种绕向', () => {
	for (const a of [0, 0.17, 0.61, 1.1]) {
		for (const flip of [false, true]) {
			const fit = (edges) => {
				const pts = pixelPath(edges, a);
				const { segments, error } = fitPictureContour(flip ? pts.reverse() : pts);
				assert.ok(error <= 1.5);
				return sketch(segments);
			};
			const fillets = detectFillets(fit(box(260, 140, 22)));
			assert.equal(fillets.length, 4);
			assert.ok(fillets.every(f => Math.abs(f.params.radius - 22) < 1.5));
			const slots = detectSlots(fit(box(210, 40, 20)));
			assert.equal(slots.length, 1);
			assert.ok(Math.abs(slots[0].params.width - 40) < 1);
			assert.ok(Math.abs(slots[0].params.length - 210) < 1.5);
		}
	}
});

test('半圆拱门只有三条直边和一条连续半圆，普通矩形不产生圆角', () => {
	const arch = fitPictureContour(pixelPath(box(120, 170, 60, 0), 0.17)).segments;
	assert.equal(arch.length, 4);
	assert.equal(arch.filter(s => s.k === 'A' && Math.abs(s.sw - Math.PI) < 1e-7).length, 1);
	sketch(arch);
	const rect = fitPictureContour(pixelPath(box(120, 170, 0), 0.32)).segments;
	assert.equal(rect.length, 4);
	assert.ok(rect.every(e => e.k === 'L'));
});

test('保留异形板的缺口、台阶与斜角，扫描起点不影响闭合', () => {
	const v = [xy(0, 0), xy(50, 0), xy(50, 20), xy(80, 20), xy(80, 0), xy(120, 0), xy(120, 40), xy(150, 40), xy(150, 80), xy(20, 80), xy(0, 60)];
	const pixels = pixelPath(v.map((p, i) => L(p, v[(i + 1) % v.length])));
	const { segments } = fitPictureContour(pixels.slice(50).concat(pixels.slice(0, 50)));
	assert.equal(segments.length, v.length);
	assert.ok(segments.every(s => s.k === 'L'));
	sketch(segments);
});

test('矩形边缘的半圆缺口保留凹向，两端与直边共点', () => {
	const v = [xy(0, 0), xy(75, 0), xy(125, 0), xy(200, 0), xy(200, 100), xy(0, 100)];
	const edges = v.map((p, i) => i === 1 ? A(p, v[2], xy(100, 0), -Math.PI) : L(p, v[(i + 1) % v.length]));
	const { segments } = fitPictureContour(pixelPath(edges));
	assert.equal(segments.length, 6);
	const arc = segments.find(s => s.k === 'A');
	assert.ok(Math.abs(arc.sw + Math.PI) < 0.01);
	assert.ok(Math.abs(dist(arc.a, arc.c) - 25) < 0.1);
	sketch(segments);
});

test('拒绝自交、非数值、退化轮廓和超出细节上限的输入', () => {
	assert.throws(() => fitPictureContour([xy(0, 0), xy(9, 9), xy(0, 9), xy(9, 0)]));
	assert.throws(() => fitPictureContour([xy(0, 0), xy(9, 9), xy(Number.NaN, 9)]));
	assert.throws(() => fitPictureContour([xy(0, 0), xy(9, 9), xy(12, 12)]));
	assert.throws(() => fitPictureContour(Array.from({ length: 1000 }, (_, i) => xy(i, i % 2 * 20)).concat(xy(1000, 60), xy(0, 60))));
});
