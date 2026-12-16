import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { problems } from '../iframe/src/constraint-review.js';
import { planDefinition } from '../iframe/src/fully-define.js';
import { blank, copy, entity, point, rule, xy } from '../iframe/src/geometry.js';
import { nativeSolve } from '../iframe/src/native.js';
import { createRelation, solveModel } from '../iframe/src/solver.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const native = (d, move) => nativeSolve(d, module, move);
const circle = (d, x, y, r) => entity(d, 'circle', [point(d, xy(x, y))], { r });

function ring(n) {
	const d = blank();
	circle(d, 0, 0, 50);
	for (let i = 0; i < n; i++) {
		const angle = i * 2 * Math.PI / n;
		circle(d, 40 * Math.cos(angle), 40 * Math.sin(angle), 0.7);
	}
	return d;
}

test('Large imported circles and shared-endpoint outlines use fewer solver calls without moving geometry', async () => {
	const profile = blank();
	const corners = Array.from({ length: 80 }, (_, i) => {
		const a = i * 2 * Math.PI / 80;
		const r = 40 + i % 5;
		return point(profile, xy(r * Math.cos(a), r * Math.sin(a)));
	});
	for (const [i, id] of corners.entries())
		entity(profile, 'line', [id, corners[(i + 1) % corners.length]]);
	for (const d of [ring(80), profile]) {
		const before = copy(d);
		let calls = 0;
		const plan = await planDefinition(d, {}, (doc, move) => {
			calls++;
			return native(doc, move);
		});
		// 统计求解次数，避免测试结果受处理器速度影响。
		assert.ok(calls < plan.added.length / 2, `${calls} solves for ${plan.added.length} rules`);
		assert.equal(plan.after, 0);
		assert.deepEqual(problems(plan.health), []);
		assert.equal(plan.health.backend, 'PlaneGCS');
		assert.ok(plan.added.every(c => c.autoDefined));
		assert.deepEqual(d, before);
		assert.deepEqual(plan.d.points, before.points);
		assert.deepEqual(plan.d.entities, before.entities);
		assert.equal(solveModel(copy(plan.d), null, native).dof, 0);
	}
});

test('A redundant diameter inside a batch does not lose the original radius or the other drivers', async () => {
	const d = ring(24);
	const id = Object.keys(d.entities)[5];
	const radius = rule(d, 'radius', [id], { dimension: true, value: 0.7, anchor: xy(16, 27) });
	const plan = await planDefinition(d, { mode: 'dimensions' }, native);
	assert.equal(plan.after, 0);
	assert.deepEqual(problems(plan.health), []);
	assert.deepEqual(plan.d.constraints[0], radius);
	const diameters = plan.added.filter(c => c.type === 'diameter');
	assert.equal(diameters.length, 24);
	assert.equal(diameters.some(c => c.refs.includes(id)), false);
});

test('Cancelling a partly solved preview discards every batch', async () => {
	const d = ring(40);
	const before = copy(d);
	let calls = 0;
	const result = await planDefinition(d, { mode: 'dimensions' }, (doc, move) => {
		calls++;
		return native(doc, move);
	}, () => calls >= 3);
	assert.equal(result, null);
	assert.equal(calls, 3);
	assert.deepEqual(d, before);
});

test('Relation filters also govern origin alignment and preserve a user-selected axis', async () => {
	const d = blank();
	entity(d, 'line', [point(d, xy(0, 0)), point(d, xy(10, 0))]);
	for (const relations of [[], ['vertical'], ['horizontal'], ['coincident']]) {
		const plan = await planDefinition(d, { relations }, native);
		assert.equal(plan.after, 0);
		assert.deepEqual(new Set(plan.added.filter(c => !c.dimension).map(c => c.type)), new Set(relations));
	}
});

test('Parametric mode never silently restores a declined equal-hole group, but can infer equal lines', async () => {
	const d = blank();
	circle(d, 10, 5, 1);
	circle(d, 13, 5, 1);
	const mid = point(d, xy(23, 4));
	entity(d, 'line', [point(d, xy(18, 4)), mid]);
	entity(d, 'line', [mid, point(d, xy(23, 9))]);
	for (const mode of ['smart', 'parametric']) {
		const plan = await planDefinition(d, { mode, relations: ['equal'] }, native);
		const equalKinds = plan.added.filter(c => c.type === 'equal').map(c => d.entities[c.refs[0]].kind);
		assert.equal(plan.after, 0);
		assert.deepEqual(equalKinds, mode === 'smart' ? ['circle', 'line'] : ['line']);
	}
});

test('Independent X and Y datums honor scope, axis direction and the legacy single datum', async () => {
	const d = blank();
	const a = circle(d, -12, 2, 2);
	const b = circle(d, 4, -6, 4);
	const c = circle(d, 20, 8, 3);
	const options = { scope: 'selection', selection: [c], datumX: d.entities[a].p[0], datumY: d.entities[b].p[0] };
	createRelation(d, 'fix', [a]);
	await assert.rejects(planDefinition(d, options, native), /基准点/);
	createRelation(d, 'fix', [b]);
	for (const opts of [options, { ...options, datum: options.datumX, datumX: undefined }]) {
		const plan = await planDefinition(d, opts, native);
		assert.deepEqual([plan.before, plan.after], [3, 0]);
		for (const [type, id, value] of [['hdist', options.datumX, 32], ['vdist', options.datumY, 14]]) {
			const dim = plan.added.find(c => c.type === type);
			assert.deepEqual(dim.refs, [id, d.entities[c].p[0]]);
			assert.equal(dim.value, value);
		}
	}
});
