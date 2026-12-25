import assert from 'node:assert/strict';
import { test } from 'node:test';
import { A, add, C, dist, L, mul, nearestPiece, perp, polar, xy } from '../iframe/src/geometry.js';
import { classifyContours, inspectRings } from '../iframe/src/topology.js';

const origin = xy(0, 0);
const arc = (start, sweep) => A(polar(start), polar(start + sweep), origin, sweep);
const upper = arc(0, Math.PI);

test('疑似重复只提示整圈接近且有接触的轮廓，局部相交通常不属于重边', () => {
	const circle = (x, y, r, owner) => ({ ...C(xy(x, y), r), owner });
	const a = circle(0, 0, 18, 'e1');
	assert.throws(() => classifyContours([a, circle(0.006, 0, 18, 'e2')]), (e) => {
		assert.deepEqual(e.similarContours, [['e1'], ['e2']]);
		return e.contact.kind === 'cross';
	});
	assert.throws(() => classifyContours([a, circle(1, 0, 18, 'e2')]), e => !e.similarContours && e.contact.kind === 'cross');
	assert.equal(classifyContours([a, circle(0, 0, 17.999, 'e2')]).length, 2);
});

function contact(a, b, kind, expected) {
	for (const [first, second] of [[a, b], [b, a]]) {
		assert.throws(() => inspectRings([[{ ...first, owner: 'e1' }], [{ ...second, owner: 'e2' }]]), (err) => {
			assert.match(err.message, /轮廓相交/);
			assert.deepEqual(err.ids.toSorted(), ['e1', 'e2']);
			assert.equal(err.contact?.kind, kind);
			assert.deepEqual(err.at, err.contact.point);
			for (const edge of [a, b])
				assert.ok(dist(nearestPiece(edge, err.at), err.at) < 1e-7);
			if (expected)
				assert.ok(dist(err.at, expected) < 1e-7);
			return true;
		});
	}
}

test('重叠线段与同圆弧分别定位到公共区间中点，兼顾反向和跨越零度的圆弧', () => {
	contact(L(xy(0, 1), xy(5, 1)), L(xy(8, 1), xy(3, 1)), 'overlap', xy(4, 1));
	contact(arc(-1, 2), arc(0.4, -0.8), 'overlap', xy(1, 0));
	contact(upper, C(origin, 1), 'overlap', xy(0, 1));
	contact(C(origin, 1), C(origin, 1), 'overlap');
});

test('两圈轮廓在一小段上共线，先遇到的端点不应掩盖重叠区间', () => {
	const a = [L(xy(0, 0), xy(0, 0.1)), L(xy(0, 0.1), xy(1, 1))];
	const b = [L(xy(0, 0.08), xy(0, 0.18)), L(xy(0, 0.18), xy(1, 1.08))];
	assert.throws(() => inspectRings([a, b]), e => e.contact.kind === 'overlap' && dist(e.at, xy(0, 0.09)) < 1e-7);
});

test('轮廓内部交叉优先于端点接触，定位点必须在两边上', () => {
	contact(L(xy(-1, 0), xy(1, 0)), L(xy(0, -1), xy(0, 1)), 'cross', origin);
	contact(L(xy(-1, 0), xy(2, 0)), C(origin, 1), 'cross', xy(1, 0));
	contact(upper, C(xy(1, 0), 1), 'cross', xy(0.5, Math.sqrt(0.75)));
	contact(C(origin, 1), C(xy(1, 0), 1), 'cross');
});

test('相切和端点接触单独报告，正常接续的相邻边放行', () => {
	contact(upper, L(xy(-2, 1), xy(2, 1)), 'touch', xy(0, 1));
	contact(C(origin, 1), C(xy(2, 0), 1), 'touch', xy(1, 0));
	contact(L(origin, xy(0, 1)), L(xy(-2, 0), xy(2, 0)), 'touch', origin);
	contact(L(origin, xy(1, 0)), L(xy(2, 0), xy(1, 0)), 'touch', xy(1, 0));
	contact(upper, arc(Math.PI, Math.PI / 2), 'touch', xy(-1, 0));
	assert.doesNotThrow(() => inspectRings([[upper, L(upper.b, upper.a)]]));
	assert.doesNotThrow(() => inspectRings([[upper, arc(Math.PI, Math.PI)]]));
	assert.throws(() => inspectRings([[upper, arc(Math.PI, -Math.PI)]]), e => e.contact?.kind === 'overlap');
});

test('与圆间隔 0.001 mm 的短边不会误报相切', () => {
	const u = polar(Math.PI / 4);
	const p = (x, y) => add(mul(u, x), mul(perp(u), y));
	const pts = [p(1.001, -0.0005), p(1.001, 0.0005), p(1.1, 0.06), p(1.1, -0.06)];
	const edges = pts.map((q, i) => L(q, pts[(i + 1) % pts.length]));
	const contours = classifyContours([C(origin, 3), C(origin, 1), ...edges]);
	assert.equal(contours.length, 3);
	assert.doesNotThrow(() => inspectRings([[upper], [edges[0]]]));
});

test('0.0002 mm 短边真实相交也能检出，延长线交点不算', () => {
	const h = L(xy(-0.0001, 0), xy(0.0001, 0));
	contact(h, L(xy(0, -0.0001), xy(0, 0.0001)), 'cross', origin);
	contact(h, C(xy(1, 0), 1), 'cross', origin);
	contact(h, C(xy(0, 1), 1), 'touch', origin);
	assert.doesNotThrow(() => inspectRings([[h], [L(xy(0, -0.0001), xy(0.0003, 0.0001))]]));
});
