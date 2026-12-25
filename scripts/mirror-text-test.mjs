import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { mirror } from '../iframe/src/commands.js';
import { blank, copy, dist, entity, point, xy } from '../iframe/src/geometry.js';
import { pcbOutputs, textPlacement } from '../iframe/src/pcb-layers.js';
import { transformSketch } from '../iframe/src/sketch-transform.js';
import { loadTextFonts } from '../iframe/src/text-fonts.js';
import { outlineText, textEditorFields, textFromFields } from '../iframe/src/text-layout.js';

await loadTextFonts({ sys_FileSystem: { getExtensionFile: async path => new Blob([await readFile(new URL(`..${path}`, import.meta.url))]) } });
const axes = [
	[xy(3, 1), xy(3, 7), p => xy(6 - p.x, p.y)],
	[xy(3, 1), xy(7, 1), p => xy(p.x, 2 - p.y)],
	[xy(3, 1), xy(9, 7), p => xy(p.y + 2, p.x - 2)],
	[xy(0, 0), xy(3, 4), p => xy((-7 * p.x + 24 * p.y) / 25, (24 * p.x + 7 * p.y) / 25)],
];
const close = (p, q) => assert.ok(dist(p, q) < 1e-6, `(${p.x},${p.y}) ≠ (${q.x},${q.y})`);
const axis = (d, a, b) => entity(d, 'line', [point(d, a), point(d, b)], { construction: true });
function label(d, data) {
	return entity(d, 'text', [point(d, xy(9, 14))], { layer: 'silkTop', text: 'TEST', height: 2, rotation: 0, ...data });
}
function vertices(d, id) {
	return outlineText(d, { e: d.entities[id] }).flat(2);
}
function checkVertices(actual, expected) {
	assert.equal(actual.length, expected.length);
	actual.forEach((p, i) => close(p, expected[i]));
}

await test('原生文字对竖轴、横轴和斜轴反射，锚点、字形朝向与 PCB 输出一致', () => {
	for (const [a, b, reflect] of axes) {
		for (const [layer, flipped, rotation, align] of [['silkTop', false, 0, 3], ['silkBottom', false, 33, 5], ['maskTop', true, -47, 8], ['maskBottom', true, 90, 1]]) {
			const d = blank();
			const line = axis(d, a, b);
			const src = label(d, { rotation, layer, flipped, textStyle: { align } });
			const [dst] = mirror(d, [src], line);
			const preview = textPlacement(d, { e: d.entities[dst] });
			const output = pcbOutputs(d).find(r => r.owner === dst).source;
			close(preview.a, reflect(xy(9, 14)));
			close(preview.a, xy(output[1] * 0.0254, output[2] * 0.0254));
			assert.equal(output[5], preview.angle);
			assert.equal(output[6], preview.mirror);
			assert.equal(output[9] ?? 3, align);
			assert.equal(preview.mirror, !flipped !== layer.endsWith('Bottom'));
			// 取字形上边的一个非锚点，能发现锚点正确但字形倒置的问题。
			const upper = (p, r) => xy(p.x - 2 * Math.sin(r * Math.PI / 180), p.y + 2 * Math.cos(r * Math.PI / 180));
			close(upper(preview.a, preview.angle), reflect(upper(xy(9, 14), rotation)));
			const [again] = mirror(d, [dst], line, true);
			close(d.points[d.entities[again].p[0]], xy(9, 14));
			assert.ok(Math.abs(d.entities[again].rotation - rotation) < 1e-7);
			assert.equal(d.entities[again].flipped, flipped);
		}
	}
});

await test('矢量文字对称后逐顶点匹配，保留字宽、独立转角、上下翻转及底层镜像', () => {
	for (const [a, b, reflect] of axes) {
		const d = blank();
		const id = label(d, { layer: 'silkBottom', rotation: -20, textStyle: { mode: 'outline', align: 7, width: 125, charAngle: 0.25, flipY: true } });
		const [dst] = mirror(d, [id], axis(d, a, b), true);
		const expected = vertices(d, id).map(reflect);
		checkVertices(vertices(d, dst), expected);
		const exported = pcbOutputs(d).filter(r => r.owner === dst).flatMap(r => r.segments.map(s => s.a));
		assert.equal(exported.length, expected.length);
		assert.ok(expected.every(p => exported.some(q => dist(p, q) < 1e-6)));
	}
});

await test('沿路径文字绑定镜像副本，重开属性和再次镜像时保留起点、字序和偏移', () => {
	const [a, b, reflect] = axes[3];
	for (const [kind, points, data] of [
		['line', [[12, 1], [15, 23]]],
		['arc', [[12, 1], [22, 1], [12, 11]]],
		['circle', [[12, 1]], { r: 9 }],
		['ellipse', [[12, 1], [22, 1]], { r: 8 }],
		['polygon', [[12, 1], [24, 1]], { n: 5 }],
		['slot', [[12, 1], [15, 23]], { r: 3 }],
		['parabola', [[12, 1], [22, 1]], { domainStart: -1, domainEnd: 2 }],
	]) {
		for (const pathReverse of [true, false]) {
			const d = blank();
			const line = axis(d, a, b);
			const path = entity(d, kind, points.map(([x, y]) => point(d, xy(x, y))), { ...data, construction: true });
			const src = label(d, { rotation: 30, flipped: pathReverse, textStyle: { mode: 'outline', path: [path], pathReverse, align: 5, advance: 0.3, baseline: 0.4 } });
			const original = vertices(d, src);
			const [dst, pathCopy] = mirror(d, [src, path], line);
			assert.deepEqual(d.entities[dst].textStyle.path, [pathCopy]);
			const edit = d.entities[dst];
			Object.assign(edit, textFromFields(textEditorFields(d, edit)));
			checkVertices(vertices(d, dst), original.map(reflect));
			const [again] = mirror(d, [dst, pathCopy], line);
			checkVertices(vertices(d, again), original);
			if (kind === 'circle') {
				const [rotated] = transformSketch(d, [dst, pathCopy], { op: 'rotate', center: xy(0, 0), angle: 90, copies: 1 }).ids;
				checkVertices(vertices(d, rotated), original.map(reflect).map(p => xy(-p.y, p.x)));
			}
		}
	}
});

await test('镜像缺失路径时不留下副本，沿镜像轴排字则复用轴本身', () => {
	const d = blank();
	const line = axis(d, xy(0, 1), xy(0, 20));
	const other = axis(d, xy(1, 1), xy(1, 20));
	const src = label(d, { textStyle: { mode: 'outline', path: [line] } });
	const before = copy(d);
	assert.throws(() => mirror(d, [src], other), /同时选择文字和它的路径/);
	assert.deepEqual(d, before);
	const [dst] = mirror(d, [src], line);
	checkVertices(vertices(d, dst), vertices(d, src).map(p => xy(-p.x, p.y)));
});

await test('多段连续曲线先组链再沿路径排字，镜像后保持开放路径起点和闭合路径接缝', () => {
	for (const closed of [true, false]) {
		const d = blank();
		const line = axis(d, xy(0, 1), xy(0, 20));
		const first = entity(d, 'parabola', [point(d, xy(10, 5)), point(d, xy(20, 5))], { domainStart: -1, domainEnd: 1 });
		const path = [first, axis(d, xy(20, 25), xy(37, 2))];
		if (closed)
			path.push(axis(d, xy(37, 2), xy(20, -15)));
		const src = label(d, { textStyle: { mode: 'outline', path, pathReverse: true } });
		const [dst] = mirror(d, [src, ...path], line);
		checkVertices(vertices(d, dst), vertices(d, src).map(p => xy(-p.x, p.y)));
	}
});
