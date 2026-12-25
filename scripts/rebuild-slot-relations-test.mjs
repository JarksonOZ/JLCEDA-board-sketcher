import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { add, blank, copy, curvePieces, entity, point, polar, xy } from '../iframe/src/geometry.js';
import { decodeSource } from '../iframe/src/host.js';
import { inferPCBRelations } from '../iframe/src/import-relations.js';
import { nativeSolve } from '../iframe/src/native.js';
import { pcbSource } from '../iframe/src/topology.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });

// 通过真实的写入、读取转换复现 PCB 坐标舍入，槽的两边和端弧共用端点。
function readSlot(d, center, angle) {
	const source = blank();
	const ends = [angle, angle + 180].map(a => point(source, add(center, polar(a * Math.PI / 180, 3))));
	const id = entity(source, 'slot', ends, { r: 2 });
	const path = pcbSource(curvePieces(source, source.entities[id]));
	const points = new Map();
	return decodeSource(d, path, (p) => {
		const key = `${p.x},${p.y}`;
		if (!points.has(key))
			points.set(key, point(d, p));
		return points.get(key);
	});
}

test('同层偏转槽的切线试算超限时，独立直槽保留水平与相切关系', () => {
	const d = blank();
	d.drawLayer = 'cutout';
	const tilted = readSlot(d, polar(5 * Math.PI / 180, 25), -7);
	const straight = readSlot(d, xy(42, 11), 0);
	const before = copy(d);
	let calls = 0;
	const count = inferPCBRelations(d, [...tilted, ...straight], (trial, move) => {
		calls++;
		return nativeSolve(trial, module, move);
	});
	assert.equal(calls, 1);
	assert.equal(count, 6);
	assert.equal(d.constraints.filter(c => c.type === 'horizontal').length, 2);
	assert.equal(d.constraints.filter(c => c.type === 'tangent').length, 4);
	assert.ok(d.constraints.every(c => c.pcbInferred && c.refs.every(id => straight.includes(id))));
	assert.deepEqual(d.points, before.points);
	assert.deepEqual(d.entities, before.entities);
});
