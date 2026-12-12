import assert from 'node:assert/strict';
import {
	Algorithm,
	GcsWrapper,
	init_planegcs_module,
	SolveStatus,
} from '@salusoft89/planegcs';

const wasmUrl = new URL(
	'../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm',
	import.meta.url,
).href;
const module = await init_planegcs_module({ locateFile: () => wasmUrl });
const wrapper = new GcsWrapper(new module.GcsSystem(), module);

try {
	wrapper.push_primitives_and_params([
		{ id: 'p0', type: 'point', x: 10, y: 20, fixed: true },
		{ id: 'p1', type: 'point', x: 89, y: 19, fixed: false },
		{ id: 'p2', type: 'point', x: 91, y: 72, fixed: false },
		{ id: 'p3', type: 'point', x: 9, y: 69, fixed: false },
		{ id: 'e0', type: 'line', p1_id: 'p0', p2_id: 'p1' },
		{ id: 'e1', type: 'line', p1_id: 'p1', p2_id: 'p2' },
		{ id: 'e2', type: 'line', p1_id: 'p2', p2_id: 'p3' },
		{ id: 'e3', type: 'line', p1_id: 'p3', p2_id: 'p0' },
		{ id: 'rel-h0', type: 'horizontal_l', l_id: 'e0' },
		{ id: 'rel-v1', type: 'vertical_l', l_id: 'e1' },
		{ id: 'rel-h2', type: 'horizontal_l', l_id: 'e2' },
		{ id: 'rel-v3', type: 'vertical_l', l_id: 'e3' },
		{ id: 'dim-width', type: 'p2p_distance', p1_id: 'p0', p2_id: 'p1', distance: 80 },
		{ id: 'dim-height', type: 'p2p_distance', p1_id: 'p0', p2_id: 'p3', distance: 50 },
	]);

	const status = wrapper.solve(Algorithm.DogLeg);
	assert.ok(status === SolveStatus.Success || status === SolveStatus.Converged, `unexpected solve status: ${status}`);
	assert.equal(wrapper.gcs.dof(), 0, 'rectangle should be fully constrained');
	assert.deepEqual(wrapper.get_gcs_conflicting_constraints(), [], 'rectangle should have no conflicting constraints');
	wrapper.apply_solution();

	const points = wrapper.sketch_index.get_primitives().filter(item => item.type === 'point');
	const point = id => points.find(item => item.id === id);
	const p0 = point('p0');
	const p1 = point('p1');
	const p3 = point('p3');
	assert.ok(p0 && p1 && p3, 'solver should return all rectangle points');
	assert.ok(Math.abs(p1.x - p0.x - 80) < 1e-6, 'width should solve to 80 mm');
	assert.ok(Math.abs(p3.y - p0.y - 50) < 1e-6, 'height should solve to 50 mm');

	console.log('PlaneGCS smoke test passed: status=%d, dof=%d', status, wrapper.gcs.dof());
}
finally {
	wrapper.destroy_gcs_module();
}
