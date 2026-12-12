import assert from 'node:assert/strict';
import process from 'node:process';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { corner, cut, drawEntity, erase, merge, mirror, transform } from '../iframe/src/commands.js';
import {
	blank,
	copy,
	curvePieces,
	dist,
	nearestPiece,
	numberInput,
	outlines,
	patternTransforms,
	rule,
	splineAt,
	units,
} from '../iframe/src/geometry.js';
import { decodeSource, openHost } from '../iframe/src/host.js';
import { nativeSolve } from '../iframe/src/native.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { activateSheet, addSheet, replaceBoardGeometry, sheets } from '../iframe/src/sheets.js';
import { pointSnapPixels, snapCandidates, snapLabel } from '../iframe/src/snaps.js';
import {
	angleGeometry,
	createRelation,
	entityMobility,
	makeDimension,
	measure,
	solveModel as runSolver,
	setDimensionValue,
	smartDimensionType,
} from '../iframe/src/solver.js';
import { boardContours, physicalBox } from '../iframe/src/topology.js';
import { applyTrimRanges, buildTrimIndex, chooseTrim, sweepTrim } from '../iframe/src/trim.js';

const mm = (v, x, tol = 1e-4) => assert.ok(Math.abs(v - x) < tol, `${v} != ${x}`);
const Q = (x, y) => ({ x, y });
function shape(d, k, ps, v = 0, o = {}) {
	return drawEntity(
		d,
		k,
		v,
		ps.map(p => Q(...p)),
		o,
	);
}
const module = await init_planegcs_module({ locateFile: () => new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url).href });
const production = (d, move) => nativeSolve(d, module, move);
const solveModel = (d, move = null, backend = production) => runSolver(d, move, backend);
const failures = [];
let count = 0;
async function test(name, fn) {
	try {
		await fn();
		count++;
	}
	catch (e) {
		failures.push([name, e.stack]);
	}
}
await test('units', () => {
	for (const [u, v] of Object.entries(units)) mm(numberInput('1', u), v);
	mm(numberInput('0.25 inch', 'mm'), 6.35);
	mm(numberInput('90°', 'mm', true), Math.PI / 2);
});

await test('guide acquisition and release use screen pixels, with infinite world axes and direct point priority', () => {
	const d = blank();
	shape(d, 'circle', [[20, 20], [23, 20]]);
	for (const pixel of [0.01, 0.04, 0.12]) {
		const tol = pointSnapPixels * pixel;
		const prefs = { points: true, guides: true };
		const at = dx => Q(20 + dx * pixel, 20 + 45 * pixel);
		const get = (dx, held) => snapCandidates(d, at(dx), tol, prefs, null, 'line', { held })[0];
		const first = get(4);
		assert.equal(first.snapType, 'guideVertical');
		assert.equal(snapLabel(first), '垂直延长线 · 圆心');
		mm(first.x, 20);
		mm(first.y, at(4).y);
		assert.equal(get(6), undefined);
		assert.equal(get(6, first.guides)?.snapType, 'guideVertical');
		assert.equal(get(8, first.guides), undefined);
		assert.equal(snapCandidates(d, Q(20, 20), tol, prefs, null, 'line')[0].snapType, 'center');
		const [world] = snapCandidates(d, Q(-1200 * pixel, 4 * pixel), tol, { guides: true }, null, 'line');
		assert.equal(snapLabel(world), 'X 轴延长线 · Y=0');
		mm(world.y, 0);
	}
});

await test('center and endpoint snaps have independent switches and respect legacy preferences', () => {
	const d = blank();
	shape(d, 'circle', [[20, 20], [23, 20]]);
	shape(d, 'line', [[9, 8], [6, 7]]);
	const hit = (x, y, points, centers) => snapCandidates(d, Q(x, y), 0.25, { points, centers }, null, 'line')[0]?.snapType;
	assert.equal(hit(20, 20, true), 'center');
	assert.equal(hit(20, 20, true, false), undefined);
	assert.equal(hit(20, 20, false, true), 'center');
	assert.equal(hit(9, 8, true, false), 'endpoint');
	assert.equal(hit(9, 8, false, true), undefined);
});

await test('guide intersections follow line midpoints and explicit endpoints through PlaneGCS', () => {
	const d = blank();
	const [line] = shape(d, 'line', [[20, 14], [28, 14]]);
	const [anchor] = shape(d, 'point', [[30, 7]]);
	const prefs = { points: true, guides: true, midpoints: true };
	const [target] = snapCandidates(d, Q(24.18, 7.14), 0.35, prefs, null, 'point');
	assert.equal(target.snapType, 'guidePair');
	const [end] = drawEntity(d, 'point', 0, [target], { infer: true });
	const pid = d.entities[end].p[0];
	assert.deepEqual(d.points[pid], Q(24, 7));
	const fixLine = createRelation(d, 'fix', [line]);
	const fixAnchor = createRelation(d, 'fix', [anchor]);
	fixLine.fixed.pts.forEach(q => q.x += 3);
	fixAnchor.fixed.pts[0].y += 4;
	assert.equal(solveModel(d).backend, 'PlaneGCS');
	mm(d.points[pid].x, 27);
	mm(d.points[pid].y, 11);
	const [free] = drawEntity(d, 'point', 0, [target], { infer: false });
	assert.ok(d.constraints.every(c => !c.refs.includes(d.entities[free].p[0])));
});
await test('drawing variants', () => {
	const cases = [
		[
			'line',
			[
				[1, 2],
				[8, 9],
			],
		],
		[
			'construction',
			[
				[1, 2],
				[8, 9],
			],
		],
		['point', [[3, 4]]],
		...[0, 1, 2, 3, 4].map(v => [
			'rect',
			v < 2
				? [
						[5, 6],
						[12, 13],
					]
				: [
						[5, 6],
						[11, 8],
						[8, 15],
					],
			v,
		]),
		[
			'circle',
			[
				[3, 4],
				[6, 4],
			],
		],
		[
			'circle',
			[
				[5, 0],
				[0, 5],
				[-5, 0],
			],
			1,
		],
		[
			'arc',
			[
				[0, 0],
				[4, 0],
				[0, 4],
			],
		],
		[
			'arc',
			[
				[5, 0],
				[0, 5],
				[-5, 0],
			],
			1,
		],
		...[0, 1].map(v => [
			'slot',
			[
				[3, 4],
				[10, 7],
				[10, 10],
			],
			v,
		]),
		[
			'slot',
			[
				[5, 0],
				[0, 5],
				[-5, 0],
				[0, 6],
			],
			2,
		],
		[
			'slot',
			[
				[0, 0],
				[5, 0],
				[0, 5],
				[0, 6],
			],
			3,
		],
		...[0, 1].map(v => [
			'polygon',
			[
				[3, 4],
				[7, 4],
			],
			v,
		]),
		[
			'ellipse',
			[
				[0, 0],
				[6, 2],
				[-1, 3],
			],
		],
		[
			'ellipse',
			[
				[0, 0],
				[6, 2],
				[-1, 3],
				[6, 2],
				[-1, 3],
			],
			1,
		],
		...[0, 1].map(v => [
			'spline',
			[
				[1, 2],
				[3, 7],
				[8, 9],
				[12, 1],
			],
			v,
		]),
	];
	for (const [k, p, v] of cases) {
		const d = blank();
		shape(d, k, p, v);
		solveModel(d);
		const groups = outlines(d, true);
		assert.ok(groups.length, k);
		if (k !== 'point') {
			assert.ok(
				groups.some(g => g.pieces.length),
				k,
			);
		}
	}
	const d = blank();
	shape(d, 'line', [
		[0, 0],
		[5, 0],
	]);
	shape(
		d,
		'arc',
		[
			[5, 0],
			[7, 2],
		],
		2,
	);
	solveModel(d);
});
await test('positive and negative triangle coordinates', () => {
	for (const dy of [0, -50]) {
		const d = blank();
		const p = [
			[10, 20 + dy],
			[30, 20 + dy],
			[13, 37 + dy],
		];
		for (let i = 0; i < 3; i++) shape(d, 'line', [p[i], p[(i + 1) % 3]]);
		const [o] = boardContours(d);
		assert.equal(o.kind, 'outline');
		const vals = o.source.filter(v => typeof v === 'number').map(n => n * 0.0254);
		for (const [i, v] of [...p.flat(), ...p[0]].entries()) mm(vals[i], v, 1e-5);
	}
});
await test('arc sweep and analytic slots', () => {
	for (const cw of [false, true]) {
		const d = blank();
		shape(
			d,
			'arc',
			[
				[0, 0],
				[4, 0],
				[-4, 0],
			],
			0,
			{ clockwise: cw },
		);
		shape(d, 'line', [
			[-4, 0],
			[4, 0],
		]);
		const [loop] = boardContours(d);
		const a = loop.segments.find(p => p.k === 'A');
		assert.equal(Math.sign(a.sw), cw ? -1 : 1);
		const box = physicalBox(a);
		mm(cw ? box.minY : box.maxY, cw ? -4 : 4);
	}
	const d = blank();
	shape(d, 'rect', [
		[0, 0],
		[50, 40],
	]);
	shape(d, 'slot', [
		[10, 10],
		[20, 10],
		[20, 12],
	]);
	shape(d, 'circle', [
		[10, 22],
		[12, 22],
	]);
	const rings = boardContours(d);
	assert.equal(rings.length, 3);
	assert.ok(rings.some(r => r.source.includes('ARC')));
	assert.ok(rings.some(r => r.source.includes('CIRCLE')));
});
await test('dependent circular and linear arrays', () => {
	const d = blank();
	shape(d, 'rect', [
		[-30, -30],
		[50, 50],
	]);
	const [e] = shape(d, 'circle', [
		[10, 0],
		[11, 0],
	]);
	const k = {
		id: 'k',
		kind: 'polar',
		seeds: [e],
		n: 6,
		span: Math.PI * 2,
		stepMode: false,
		center: Q(0, 0),
		skip: [],
	};
	d.patterns = [k];
	assert.equal(boardContours(d).length, 7);
	const centers = outlines(d)
		.filter(g => g.e.id === e)
		.map(g => g.pieces[0].c);
	for (let i = 0; i < 6; i++) mm(Math.hypot(centers[i].x, centers[i].y), 10);
	d.entities[e].r = 2;
	assert.ok(
		outlines(d)
			.filter(g => g.e.id === e)
			.every(g => g.pieces[0].r === 2),
	);
	k.skip = ['2'];
	assert.equal(boardContours(d).length, 6);
	k.n = 3;
	k.reverse = true;
	k.span = Math.PI / 2;
	k.skip = [];
	mm(patternTransforms(k, d).at(-1).map(Q(10, 0)).y, -10);
	k.stepMode = true;
	mm(patternTransforms(k, d).at(-1).map(Q(10, 0)).x, -10);
	d.patterns = [
		{
			id: 'k',
			kind: 'linear',
			seeds: [e],
			n: 3,
			n2: 2,
			two: true,
			pitch: 9,
			pitch2: 10,
			angle: 0,
			angle2: Math.PI / 2,
			skip: ['1,1'],
		},
	];
	assert.equal(boardContours(d).length, 6);
});
await test('drivers, references, conflicts and drag', () => {
	const d = blank();
	const [l] = shape(d, 'line', [
		[2, 3],
		[12, 6],
	]);
	const e = d.entities[l];
	createRelation(d, 'fix', [e.p[0]]);
	createRelation(d, 'horizontal', [l]);
	const dim = makeDimension(d, 'length', [l], Q(6, 14));
	dim.value = 16;
	rule(d, dim.type, dim.refs, dim);
	const ref = makeDimension(d, 'hdist', [l], Q(6, 12), true);
	rule(d, ref.type, ref.refs, ref);
	assert.equal(solveModel(d).dof, 0);
	mm(d.points[e.p[1]].x, 18);
	mm(d.points[e.p[1]].y, 3);
	mm(measure(d, ref), 16);
	solveModel(d, { [e.p[1]]: Q(8, 12) });
	mm(d.points[e.p[1]].x, 18);
	const bad = copy(d);
	rule(bad, 'length', [l], { dimension: true, value: 99 });
	assert.throws(() => solveModel(bad), /约束冲突/);
});
await test('edit tools and offset', () => {
	for (const kind of ['fillet', 'chamfer']) {
		const d = blank();
		const es = shape(d, 'rect', [
			[0, 0],
			[30, 20],
		]);
		corner(d, es.slice(0, 2), kind, 3, 3);
		solveModel(d);
		assert.equal(boardContours(d).length, 1);
	}
	const d = blank();
	const [l] = shape(d, 'line', [
		[0, 0],
		[10, 0],
	]);
	const [a] = shape(d, 'construction', [
		[0, -10],
		[0, 15],
	]);
	assert.equal(mirror(d, [l], a).length, 1);
	solveModel(d);
	const t = blank();
	const [e] = shape(t, 'line', [
		[0, 0],
		[10, 0],
	]);
	shape(t, 'line', [
		[3, -2],
		[3, 2],
	]);
	shape(t, 'line', [
		[7, -2],
		[7, 2],
	]);
	assert.equal(cut(t, e, Q(5, 0), 'inside').length, 2);
	const v = blank();
	const [seed] = shape(v, 'line', [
		[0, 0],
		[10, 0],
	]);
	assert.equal(cut(v, seed, Q(3, 0), 'split').length, 2);
	const o = blank();
	const [src] = shape(o, 'construction', [
		[2, 3],
		[11, 3],
	]);
	o.patterns = [{ id: 'k', kind: 'offset', seeds: [src], distance: 2, both: true, cap: 'round' }];
	assert.equal(boardContours(o)[0].segments.length, 4);
});
await test('invalid closures', () => {
	const d = blank();
	shape(d, 'line', [
		[0, 0],
		[2, 3],
	]);
	assert.throws(() => boardContours(d));
	const q = blank();
	shape(q, 'circle', [
		[0, 0],
		[5, 0],
	]);
	shape(q, 'circle', [
		[10, 0],
		[15, 0],
	]);
	assert.throws(() => boardContours(q));
});
function mock(config) {
	let cfg = config;
	let info = { uuid: 'PCB-test', documentType: 3, parentProjectUuid: 'local-test', name: '隔离测试' };
	let seq = 0;
	const items = new Map();
	let failCut = false;
	function api(kind) {
		return {
			async getAll(layer) {
				return [...items.values()].filter(
					x => x.kind === kind && (typeof layer !== 'number' || x.getState_Layer() === layer),
				);
			},
			async get(id) {
				return items.get(id);
			},
			async create(...args) {
				if (kind === 'cutout' && failCut)
					throw new Error('模拟槽创建失败');
				const id = `host-${++seq}`;
				const poly = kind === 'outline' ? args[2] : args[1];
				const layer = kind === 'outline' ? args[1] : args[0];
				const item = {
					kind,
					getState_PrimitiveId: () => id,
					getState_Layer: () => layer,
					getState_Polygon: () => poly,
					getState_ComplexPolygon: () => poly,
				};
				items.set(id, item);
				return item;
			},
			async delete(id) {
				return items.delete(id);
			},
		};
	}
	const apiHost = {
		dmt_SelectControl: { getCurrentDocumentInfo: async () => info },
		sys_Storage: {
			getExtensionUserConfig: () => cfg,
			setExtensionUserConfig: async (k, n) => {
				cfg = copy(n);
				return true;
			},
		},
		pcb_MathPolygon: {
			createPolygon: s => ({ getSource: () => s }),
			// This fixture's source arrays and measured points both use Cartesian coordinates.
			discretize: async (polygon) => {
				const s = polygon.getSource();
				if (s[0] === 'R')
					return [{ x: s[1], y: s[2] }, { x: s[1] + s[3], y: s[2] - s[4] }];
				if (s[2] === 'ARC' && s[3] === 180)
					return [{ x: 0, y: 0 }, { x: 100, y: -100 }, { x: 200, y: 0 }];
				return null;
			},
		},
		pcb_PrimitiveLine: { getAll: async () => [] },
		pcb_PrimitiveArc: { getAll: async () => [] },
		pcb_PrimitivePolyline: api('outline'),
		pcb_PrimitiveFill: api('cutout'),
	};
	return {
		apiHost,
		items,
		get cfg() {
			return cfg;
		},
		switchDoc() {
			info = { ...info, uuid: 'other' };
		},
		fail(v) {
			failCut = v;
		},
	};
}
await test('persistence, migration, retries and document identity', async () => {
	const m = mock();
	const h = await openHost(m.apiHost);
	const d = h.sketch;
	shape(d, 'rect', [
		[5, 6],
		[30, 25],
	]);
	await h.save(d);
	await h.place(d);
	const first = [...m.items.keys()][0];
	assert.equal(m.items.size, 1);
	await h.place(d);
	assert.deepEqual([...m.items.keys()], [first]);
	shape(d, 'circle', [
		[14, 13],
		[16, 13],
	]);
	await h.place(d);
	assert.equal(m.items.size, 2);
	assert.equal(m.cfg.owned[0].id, first);
	const fresh = await openHost(m.apiHost);
	assert.equal(Object.keys(fresh.sketch.entities).length, 5);
	const changed = copy(d);
	for (const e of Object.values(changed.entities)) {
		if (e.kind === 'circle')
			e.r = 4;
	}
	for (const id of Object.keys(changed.points)) {
		if (id !== 'O')
			changed.points[id].x += 2;
	}
	const before = [...m.items.keys()];
	m.fail(true);
	await assert.rejects(() => h.place(changed));
	assert.deepEqual([...m.items.keys()], before);
	m.fail(false);
	await h.place(changed);
	assert.equal(m.items.size, 2);
	m.switchDoc();
	await assert.rejects(() => h.place(d), /切换/);
	assert.equal(m.items.size, 2);
	const old = mock({ version: 1, documentUuid: 'PCB-test', model: { x: 3, y: 4, width: 12, height: 8 } });
	const migrated = await openHost(old.apiHost);
	assert.equal(solveModel(migrated.sketch).dof, 0);
	assert.equal(migrated.sketch.constraints.filter(c => c.dimension && !c.internal).length, 0);
});

await test('supported geometric relations', () => {
	const fixtures = [
		[
			'coincident',
			[
				['point', [[2, 0]]],
				[
					'line',
					[
						[0, 0],
						[10, 0],
					],
				],
			],
		],
		[
			'horizontal',
			[
				[
					'line',
					[
						[1, 2],
						[5, 2],
					],
				],
			],
		],
		[
			'vertical',
			[
				[
					'line',
					[
						[1, 2],
						[1, 5],
					],
				],
			],
		],
		[
			'parallel',
			[
				[
					'line',
					[
						[1, 2],
						[6, 2],
					],
				],
				[
					'line',
					[
						[2, 4],
						[7, 4],
					],
				],
			],
		],
		[
			'perpendicular',
			[
				[
					'line',
					[
						[0, 1],
						[5, 1],
					],
				],
				[
					'line',
					[
						[2, 0],
						[2, 5],
					],
				],
			],
		],
		[
			'collinear',
			[
				[
					'line',
					[
						[1, 1],
						[2, 2],
					],
				],
				[
					'line',
					[
						[4, 4],
						[6, 6],
					],
				],
			],
		],
		[
			'midpoint',
			[
				['point', [[3, 2]]],
				[
					'line',
					[
						[1, 2],
						[5, 2],
					],
				],
			],
		],
		[
			'intersection',
			[
				['point', [[2, 3]]],
				[
					'line',
					[
						[0, 3],
						[5, 3],
					],
				],
				[
					'line',
					[
						[2, 0],
						[2, 6],
					],
				],
			],
		],
		[
			'symmetric',
			[
				['point', [[-4, 1]]],
				['point', [[4, 1]]],
				[
					'construction',
					[
						[0, 0],
						[0, 5],
					],
				],
			],
		],
		[
			'tangent',
			[
				[
					'line',
					[
						[0, 0],
						[5, 0],
					],
				],
				[
					'circle',
					[
						[4, 3],
						[7, 3],
					],
				],
			],
		],
		[
			'tangent',
			[
				[
					'circle',
					[
						[0, 0],
						[2, 0],
					],
				],
				[
					'circle',
					[
						[5, 0],
						[8, 0],
					],
				],
			],
		],
		[
			'tangent',
			[
				[
					'line',
					[
						[0, 2],
						[7, 2],
					],
				],
				[
					'ellipse',
					[
						[3, 0],
						[7, 0],
						[3, 2],
					],
				],
			],
		],
		[
			'curvature',
			[
				[
					'line',
					[
						[-3, 0],
						[0, 0],
					],
				],
				[
					'spline',
					[
						[0, 0],
						[1, 0],
						[2, 0],
						[3, 0],
					],
				],
			],
		],
		[
			'equal',
			[
				[
					'line',
					[
						[1, 1],
						[5, 1],
					],
				],
				[
					'line',
					[
						[2, 2],
						[2, 6],
					],
				],
			],
		],
		[
			'equal',
			[
				[
					'slot',
					[
						[0, 0],
						[4, 0],
						[4, 1],
					],
				],
				[
					'slot',
					[
						[1, 3],
						[5, 3],
						[5, 4],
					],
				],
			],
		],
		[
			'concentric',
			[
				[
					'circle',
					[
						[0, 0],
						[4, 0],
					],
				],
				[
					'circle',
					[
						[0, 0],
						[6, 0],
					],
				],
			],
		],
		[
			'coradial',
			[
				[
					'circle',
					[
						[0, 0],
						[4, 0],
					],
				],
				[
					'arc',
					[
						[0, 0],
						[4, 0],
						[0, 4],
					],
				],
			],
		],
		[
			'fix',
			[
				[
					'circle',
					[
						[1, 2],
						[5, 2],
					],
				],
			],
		],
	];
	for (const [type, sources] of fixtures) {
		const d = blank();
		const ids = sources.map(([k, p]) => shape(d, k, p)[0]);
		createRelation(d, type, ids);
		const before = solveModel(d);
		const id = d.entities[ids[0]].p[0];
		d.points[id].x += 0.004;
		const after = solveModel(d);
		assert.equal(before.dof, after.dof, type);
	}
});
await test('dimension measurements, landing point, curve error bounds', () => {
	const d = blank();
	const [l] = shape(d, 'line', [
		[0, 0],
		[3, 4],
	]);
	const [a] = shape(d, 'arc', [
		[10, 10],
		[15, 10],
		[10, 15],
	]);
	const [s] = shape(d, 'slot', [
		[20, 15],
		[30, 15],
		[30, 17],
	]);
	const [p] = shape(d, 'point', [[6, 8]]);
	const [x] = shape(d, 'line', [
		[0, 0],
		[5, 0],
	]);
	const [v] = shape(d, 'line', [
		[0, 0],
		[0, 5],
	]);
	const [x2] = shape(d, 'line', [
		[0, 2],
		[5, 2],
	]);
	const [e] = shape(d, 'ellipse', [
		[7, 2],
		[13, 2],
		[7, 5],
	]);
	const [c1] = shape(d, 'circle', [
		[0, 0],
		[2, 0],
	]);
	const [c2] = shape(d, 'circle', [
		[10, 0],
		[13, 0],
	]);
	const [c3] = shape(d, 'circle', [
		[0, 0],
		[8, 0],
	]);
	const dims = [
		['length', [l], 5],
		['hdist', [l], 3],
		['vdist', [l], 4],
		['orientation', [l], Math.atan2(4, 3)],
		['angle', [x, v], Math.PI / 2],
		['arcLength', [a], (5 * Math.PI) / 2],
		['radius', [a], 5],
		['diameter', [a], 10],
		['width', [s], 4],
		['major', [e], 12],
		['minor', [e], 6],
		['gap', [p, x], 8],
		['doubleGap', [p, x], 16],
		['lineGap', [x, x2], 2],
		['nearGap', [c1, c2], 5],
		['farGap', [c1, c2], 15],
		['centerDist', [c1, c2], 10],
		['nearGap', [c1, c3], 6],
		['distance', ['O', p], 10],
	];
	for (const [type, refs, v] of dims) {
		const q = makeDimension(d, type, refs, Q(2, 2), true);
		mm(measure(d, q), v);
	}
	assert.equal(smartDimensionType(d, ['O', p], Q(3, 15)), 'hdist');
	assert.equal(smartDimensionType(d, ['O', p], Q(12, 4)), 'vdist');
	const [sp] = shape(
		d,
		'spline',
		[
			[0, 0],
			[5, 15],
			[12, -9],
			[19, 3],
		],
		1,
	);
	const edges = curvePieces(d, d.entities[sp], 0.004);
	for (let i = 0; i <= 100; i++) {
		const q = splineAt(
			d.entities[sp].p.map(id => d.points[id]),
			i / 100,
			'control',
		);
		assert.ok(Math.min(...edges.map(p => dist(q, nearestPiece(p, q)))) <= 0.00401);
	}
	assert.ok(curvePieces(d, d.entities[e], 0.004).every(p => p.errorBound <= 0.004));
});
await test('editing references, controlled rotation and circle splitting', () => {
	const d = blank();
	const es = shape(d, 'rect', [
		[1, 2],
		[9, 6],
	]);
	const dim = makeDimension(d, 'length', [es[0]], Q(5, 0));
	rule(d, 'length', dim.refs, dim);
	transform(d, es, p => Q(-p.y, p.x));
	solveModel(d);
	const p = d.points[d.entities[es[0]].p[1]];
	mm(p.x, -2);
	mm(p.y, 9);
	assert.equal(boardContours(d).length, 1);
	const parts = cut(d, es[0], Q(-2, 5), 'split');
	assert.equal(parts.length, 2);
	assert.ok(d.constraints.some(c => c.dangling));
	assert.throws(() => boardContours(d), /修复/);
	erase(
		d,
		d.constraints.filter(c => c.dangling).map(c => c.id),
	);
	const merged = merge(d, parts);
	assert.ok(d.entities[merged]);
	assert.equal(boardContours(d).length, 1);
	const ring = blank();
	const [c] = shape(ring, 'circle', [
		[2, 3],
		[6, 3],
	]);
	const arcs = cut(ring, c, Q(2, 7), 'split', [], Q(6, 3));
	assert.equal(boardContours(ring).length, 1);
	const circle = merge(ring, arcs);
	assert.equal(ring.entities[circle].kind, 'circle');
	mm(ring.entities[circle].r, 4);
});
await test('host-native geometry validation catches reflected output and preserves previous IDs', async () => {
	const m = mock();
	const h = await openHost(m.apiHost);
	const d = h.sketch;
	const p = [
		[10, 20],
		[30, 20],
		[13, 37],
	];
	for (let i = 0; i < 3; i++) shape(d, 'line', [p[i], p[(i + 1) % 3]]);
	let flip = false;
	m.apiHost.pcb_Primitive = {
		getPrimitivesBBox: async () => {
			const x = [10, 30].map(n => n / 0.0254);
			const y = (flip ? [-37, -20] : [20, 37]).map(n => n / 0.0254);
			return { minX: x[0], maxX: x[1], minY: y[0], maxY: y[1] };
		},
	};
	await h.place(d);
	const previous = [...m.items.keys()];
	flip = true;
	await assert.rejects(() => h.place(d), /包围盒/);
	assert.deepEqual([...m.items.keys()], previous);
	const foreign = await m.apiHost.pcb_PrimitivePolyline.create(
		'',
		11,
		{ getSource: () => [10, 12, 'L', 14, 15] },
		10,
		false,
	);
	await assert.rejects(() => h.place(d), /其他板框/);
	assert.ok(m.items.has(foreign.getState_PrimitiveId()));
});

await test('real 3.2.149 rectangle source reads above the origin without a measurement API', async () => {
	const m = mock();
	const api = m.apiHost;
	api.pcb_MathPolygon.discretize = async () => {
		throw new Error('Not implemented');
	};
	const rectangle = ['R', -2510, 2120, 2780, 1940, 0, 0];
	await api.pcb_PrimitivePolyline.create('', 11, { getSource: () => rectangle }, 10, false);
	const host = await openHost(api);
	const result = await host.readOutline();
	const [outer] = boardContours(result);
	const boxes = outer.segments.map(physicalBox);
	mm(Math.min(...boxes.map(b => b.minX)), -63.754);
	mm(Math.max(...boxes.map(b => b.maxX)), 6.858);
	mm(Math.min(...boxes.map(b => b.minY)), 4.572);
	mm(Math.max(...boxes.map(b => b.maxY)), 53.848);
	assert.deepEqual((await host.readOutline()).points, result.points);
});

await test('two silkscreen strings update without recreating an imported or locked board outline', async () => {
	const m = mock();
	const api = m.apiHost;
	api.pcb_MathPolygon.discretize = () => {
		throw new Error('Not implemented');
	};
	const rectangle = await api.pcb_PrimitivePolyline.create('', 11, { getSource: () => ['R', -2510, 2120, 2780, 1940, 0, 0] }, 10, false);
	const boardId = rectangle.getState_PrimitiveId();
	rectangle.getState_PrimitiveLock = () => true;
	api.pcb_PrimitivePolyline.create = () => {
		throw new Error('Existing PCB board was unexpectedly recreated');
	};
	api.pcb_Primitive = { getPrimitivesBBox: () => {
		throw new Error('Unchanged board must not be checked as a new drawing');
	} };
	let seq = 0;
	api.pcb_PrimitiveString = {
		create: async (layer, x, y, text, font, fontSize, width, align, rotation, reverse, expand, mirror) => {
			const id = `string-${++seq}`;
			const part = { primitiveId: id, layer, x, y, text, fontSize, rotation, mirror };
			m.items.set(id, part);
			return part;
		},
		get: async id => m.items.get(id),
		delete: async id => m.items.delete(id),
	};
	const host = await openHost(api);
	const sketch = await host.readOutline();
	sketch.drawLayer = 'silkTop';
	shape(sketch, 'text', [[-10, 14]], 0, { text: 'Top', textHeight: '2', textAngle: '90' });
	sketch.drawLayer = 'silkBottom';
	shape(sketch, 'text', [[-10, 24]], 0, { text: 'Bottom', textHeight: '40', textUnit: 'mil', textAngle: '-45' });
	const plan = await host.preview(sketch);
	assert.equal(plan.artworkOnly, true);
	assert.equal(plan.replace.length, 0);
	assert.equal((await host.place(sketch, plan)).total, 2);
	assert.equal((await host.place(sketch, await host.preview(sketch))).total, 2);
	assert.deepEqual([...m.items.keys()], [boardId, 'string-1', 'string-2']);
	assert.equal(m.items.get(boardId), rectangle);
	mm(m.items.get('string-1').rotation, 90);
	mm(m.items.get('string-2').rotation, -45);
	assert.ok(m.items.get('string-2').mirror);
});

await test('angle sectors use the virtual intersection and rotate the second line about the shared vertex', () => {
	const d = blank();
	const [base] = shape(d, 'line', [[17, 28], [29, 28]]);
	const [edge] = shape(d, 'line', [[22, 36], [17, 28]]);
	const basePoint = d.entities[base].p[0];
	d.entities[edge].p[1] = basePoint;
	const acute = makeDimension(d, 'angle', [base, edge], Q(22, 31));
	const wide = makeDimension(d, 'angle', [base, edge], Q(11, 36));
	assert.notDeepEqual(acute.rays, wide.rays);
	mm(measure(d, acute) + measure(d, wide), Math.PI);
	assert.deepEqual(angleGeometry(d, wide.refs, wide.rays).vertex, Q(17, 28));
	const c = rule(d, 'angle', wide.refs, wide);
	setDimensionValue(d, c, 120 * Math.PI / 180);
	assert.equal(solveModel(d).backend, 'PlaneGCS');
	mm(measure(d, c), 120 * Math.PI / 180);
	mm(dist(d.points[basePoint], Q(17, 28)), 0);
	mm(dist(d.points[d.entities[base].p[1]], Q(29, 28)), 0);
	setDimensionValue(d, c, Math.PI / 2);
	solveModel(d);
	mm(measure(d, c), Math.PI / 2);
	mm(dist(d.points[basePoint], Q(17, 28)), 0);
});

await test('diameter-point circle and rotated text generate reproducible geometry', () => {
	const d = blank();
	const [circle] = shape(d, 'circle', [[-3, 7], [5, 13]], 2);
	assert.deepEqual(d.points[d.entities[circle].p[0]], Q(1, 10));
	mm(d.entities[circle].r, 5);
	d.drawLayer = 'silkTop';
	const [text] = shape(d, 'text', [[1, 3]], 0, { text: 'J1', textHeight: '2', textAngle: '0.5 rad' });
	mm(d.entities[text].rotation, 90 / Math.PI);
	const [silk] = pcbOutputs(d).filter(x => x.kind === 'text');
	mm(silk.source[5], 90 / Math.PI);
});

await test('bounds in the opposite Y convention pass only after physical samples agree', async () => {
	const m = mock();
	const { apiHost: api } = m;
	const create = api.pcb_MathPolygon.createPolygon;
	let flipSamples = false;
	api.pcb_MathPolygon.createPolygon = (source) => {
		const polygon = create(source);
		polygon.discretize = async () => [[10, 5], [30, 5], [30, 25], [10, 25]].map(([x, y]) => (
			{ x: x / 0.0254, y: (flipSamples ? -y : y) / 0.0254 }
		));
		return polygon;
	};
	api.pcb_Primitive = {
		getPrimitivesBBox: async () => ({ minX: 10 / 0.0254, maxX: 30 / 0.0254, minY: -25 / 0.0254, maxY: -5 / 0.0254 }),
	};
	const host = await openHost(api);
	const sketch = host.sketch;
	shape(sketch, 'rect', [[10, 5], [30, 25]]);
	await host.place(sketch);
	const placedIds = [...m.items.keys()];
	flipSamples = true;
	await assert.rejects(() => host.place(sketch), /实测点/);
	assert.deepEqual([...m.items.keys()], placedIds);
});

await test('single-item readback, serialized data, old cleanup and idempotent placement', async () => {
	const m = mock();
	for (const name of ['pcb_PrimitivePolyline', 'pcb_PrimitiveFill']) {
		const api = m.apiHost[name];
		api.get = async (id) => {
			const item = m.items.get(id);
			return item ? [{ primitiveId: id, layer: item.getState_Layer(), [name.endsWith('Fill') ? 'complexPolygon' : 'polygon']: { [name.endsWith('Fill') ? 'complexPolygon' : 'polygon']: item.getState_Polygon().getSource() } }] : [];
		};
		const create = api.create;
		api.create = async (...args) => [(await create(...args)).getState_PrimitiveId()];
	}
	let host = await openHost(m.apiHost);
	const d = host.sketch;
	shape(d, 'rect', [[0, 0], [20, 30]]);
	shape(d, 'circle', [[6, 8], [8, 8]]);
	await host.place(d);
	assert.equal(m.items.size, 2);
	const ids = [...m.items.keys()];
	await host.place(d, await host.preview(d));
	assert.deepEqual([...m.items.keys()], ids);
	// Simulate a pending 0.2.0 stage. Its ID must be recovered before a retry.
	m.cfg.cleanup = m.cfg.owned;
	m.cfg.owned = [];
	host = await openHost(m.apiHost);
	await host.place(d, await host.preview(d));
	assert.equal(m.items.size, 2);
	assert.deepEqual(m.cfg.cleanup, []);
});
await test('confirmed board replacement preserves cutouts and rejects changed or locked geometry', async () => {
	const m = mock();
	const api = m.apiHost.pcb_PrimitivePolyline;
	const poly = async s => api.create('', 11, { getSource: () => s }, 10, false);
	const original = await poly([0, 0, 'L', 1000, 0, 1000, 1000, 0, 1000, 0, 0]);
	const hole = await poly(['CIRCLE', 150, 130, 20]);
	const host = await openHost(m.apiHost);
	const d = host.sketch;
	shape(d, 'rect', [[-2, -2], [30, 30]]);
	const plan = await host.preview(d);
	assert.equal(plan.preserved, 1);
	assert.deepEqual(plan.replace.map(x => x.id), [original.getState_PrimitiveId()]);
	await assert.rejects(() => host.place(d), /确认/);
	let newSource = null;
	const oldGetter = original.getState_Polygon;
	original.getState_Polygon = () => newSource ? { getSource: () => newSource } : oldGetter();
	newSource = [0, 0, 'L', 1050, 0, 1050, 1000, 0, 1000, 0, 0];
	await assert.rejects(() => host.place(d, plan), /发生变化/);
	assert.equal(m.items.size, 2);
	newSource = null;
	original.getState_PrimitiveLock = () => true;
	await assert.rejects(() => host.preview(d), /解锁/);
	original.getState_PrimitiveLock = () => false;
	shape(d, 'circle', [[12, 10], [13, 10]]);
	m.fail(true);
	await assert.rejects(() => host.place(d, plan), /槽创建失败/);
	assert.deepEqual([...m.items.keys()], [original.getState_PrimitiveId(), hole.getState_PrimitiveId()]);
	m.fail(false);
	await host.place(d, plan);
	assert.equal(m.items.has(original.getState_PrimitiveId()), false);
	assert.equal(m.items.has(hole.getState_PrimitiveId()), true);
	assert.equal(m.items.size, 3);
	await host.place(d, await host.preview(d));
	assert.equal(m.items.size, 3);
	const small = blank();
	shape(small, 'rect', [[0, 0], [1, 1]]);
	await assert.rejects(() => host.preview(small));
	assert.equal(m.items.size, 3);
});
await test('board made from native line and arc members replaces only those members', async () => {
	const m = mock();
	const origins = [[0, 0, 40, 0], [40, 0, 40, 40], [40, 40, 0, 40], [0, 40, 0, 0]];
	for (const [i, name] of ['pcb_PrimitiveLine', 'pcb_PrimitiveArc'].entries()) {
		const parts = new Map(origins.flatMap(([startX, startY, endX, endY], n) => (n === 1) === !!i ? [[`edge${n}`, { primitiveId: `edge${n}`, layer: 11, startX, startY, endX, endY, arcAngle: i ? 90 : 0 }]] : []));
		m.apiHost[name] = { getAll: async () => [...parts.values()], get: async id => parts.has(id) ? [parts.get(id)] : [], delete: async id => parts.delete(id) };
	}
	const host = await openHost(m.apiHost);
	const d = host.sketch;
	shape(d, 'rect', [[-1, -1], [4, 4]]);
	const plan = await host.preview(d);
	assert.equal(plan.replace.length, 4);
	await host.place(d, plan);
	assert.deepEqual(await m.apiHost.pcb_PrimitiveLine.getAll(), []);
	assert.deepEqual(await m.apiHost.pcb_PrimitiveArc.getAll(), []);
});
await test('power trim partitions against construction curves and records all crossings from one stroke', () => {
	const d = blank();
	const [a] = shape(d, 'line', [[0, 0], [10, 0]]);
	const [b] = shape(d, 'line', [[0, 3], [10, 3]]);
	shape(d, 'construction', [[3, -2], [3, 6]]);
	shape(d, 'construction', [[7, -2], [7, 6]]);
	const index = buildTrimIndex(d);
	const marks = new Map();
	const { count } = sweepTrim(index, Q(5, -1), Q(5, 5), marks);
	assert.equal(count, 2);
	assert.equal(sweepTrim(index, Q(5, 5), Q(5, -1), marks).count, 0);
	assert.deepEqual(marks.get(a), [[0.3, 0.7]]);
	assert.deepEqual(marks.get(b), [[0.3, 0.7]]);
	const trial = copy(d);
	const out = applyTrimRanges(trial, index, marks, erase);
	assert.equal(out.length, 4);
	const spans = out.map(id => trial.entities[id].p.map(p => trial.points[p].x));
	assert.deepEqual(spans, [[0, 3], [7, 10], [0, 3], [7, 10]]);
	const r = blank();
	const [line] = shape(r, 'rect', [[0, 0], [20, 10]]);
	assert.throws(() => cut(r, line, Q(5, 0), 'inside'), /内部交点/);
	assert.equal(Object.keys(r.entities).length, 4);
	assert.throws(() => cut(d, a, Q(3, 0), 'inside'), /交点/);
	const circle = blank();
	const [c] = shape(circle, 'circle', [[0, 0], [5, 0]]);
	shape(circle, 'construction', [[0, -8], [0, 8]]);
	const two = new Map();
	assert.equal(sweepTrim(buildTrimIndex(circle), Q(-7, 1), Q(7, 1), two).count, 2);
	assert.equal(two.has(c), true);
});
await test('retained elliptical arcs, Beziers and slot edges preserve their geometry', () => {
	for (const [type, points, variant] of [
		['ellipse', [[0, 0], [10, 0], [0, 5]], 0],
		['spline', [[-10, 0], [-4, 7], [4, 7], [10, 0]], 1],
		['slot', [[-5, 0], [5, 0], [5, 3]], 0],
	]) {
		const d = blank();
		const [id] = shape(d, type, points, variant);
		shape(d, 'construction', [[-2, -8], [-2, 8]]);
		shape(d, 'construction', [[2, -8], [2, 8]]);
		const geometry = buildTrimIndex(d);
		const c = geometry.targets.get(id);
		const target = type === 'ellipse' ? Q(0, 5) : type === 'spline' ? Q(0, 5.25) : Q(0, 3);
		const spans = chooseTrim(geometry, id, target);
		assert.ok(spans.length);
		const original = copy(d);
		const result = cut(d, id, target, 'inside');
		assert.equal(!!d.entities[id], false);
		if (type === 'ellipse')
			assert.deepEqual(result.map(id => d.entities[id].kind), ['ellipseArc']);
		if (type === 'spline')
			assert.deepEqual(result.map(id => d.entities[id].kind), ['spline', 'spline']);
		const kept = result.flatMap(id => curvePieces(d, d.entities[id], 0.0004));
		for (let i = 0; i <= 100; i++) {
			const u = i / 100;
			if (spans.some(([a, b]) => u > a && u < b))
				continue;
			const q = c.at(u);
			assert.ok(kept.some(p => dist(q, nearestPiece(p, q)) < 0.001), type);
		}
		assert.ok(original.entities[id]);
		assert.ok(kept.length);
	}
});
await test('arc mobility separates endpoint motion from radius and ignores unrelated geometry', () => {
	const d = blank();
	const [arc] = shape(d, 'arc', [[20, 30], [17, 26], [23, 26]], 0, { clockwise: true });
	const [center, start, end] = d.entities[arc].p;
	shape(d, 'circle', [[10, 10], [12, 10]]);
	assert.equal(entityMobility(d, arc).dof, 5);
	const sized = copy(d);
	rule(sized, 'radius', [arc], { dimension: true, value: 5 });
	assert.equal(entityMobility(sized, arc).dof, 4);
	assert.equal(entityMobility(sized, arc).radiusFree, false);
	createRelation(sized, 'fix', [center]);
	const rotating = entityMobility(sized, arc);
	assert.equal(rotating.dof, 2);
	assert.deepEqual(rotating.points.map(p => p.dof), [0, 1, 1]);
	const dir = rotating.points[1].direction;
	mm(Math.hypot(dir.x, dir.y), 1);
	mm(dir.x * 3 + dir.y * 4, 0);
	createRelation(d, 'fix', [start]);
	createRelation(d, 'fix', [end]);
	const before = structuredClone(d);
	const free = entityMobility(d, arc);
	assert.equal(free.dof, 1);
	assert.equal(free.radiusFree, true);
	assert.deepEqual(free.points.map(p => p.dof), [1, 0, 0]);
	mm(Math.abs(free.points[0].direction.y), 1);
	assert.deepEqual(d, before);
	rule(d, 'radius', [arc], { dimension: true, value: 5 });
	assert.equal(solveModel(d).dof, 3);
	assert.equal(entityMobility(d, arc).dof, 0);
	assert.equal(entityMobility(d, arc).radiusFree, false);
});

await test('point and line mobility count shared translations only once', () => {
	const d = blank();
	const [line] = shape(d, 'line', [[2, 3], [10, 3]]);
	const [start, end] = d.entities[line].p;
	createRelation(d, 'horizontal', [line]);
	rule(d, 'length', [line], { dimension: true, value: 8 });
	assert.equal(entityMobility(d, line).dof, 2);
	createRelation(d, 'horizontal', [start, 'O']);
	solveModel(d);
	const motion = entityMobility(d, line);
	assert.equal(motion.dof, 1);
	assert.equal(motion.radiusFree, null);
	assert.deepEqual(motion.points.map(p => p.dof), [1, 1]);
	mm(Math.abs(entityMobility(d, end).points[0].direction.x), 1);
	assert.equal(entityMobility(d, 'O').dof, 0);
	assert.equal(entityMobility(d, 'absent'), null);
	createRelation(d, 'vertical', [start, 'O']);
	solveModel(d);
	assert.equal(entityMobility(d, line).dof, 0);
	d.entities[line].kind = 'unsupported';
	assert.equal(entityMobility(d, line), null);
});

await test('circle mobility follows shared centers, reference dimensions and radius locks', () => {
	const d = blank();
	const [a] = shape(d, 'circle', [[6, 8], [10, 8]]);
	const [b] = shape(d, 'circle', [[6, 8], [12, 8]]);
	assert.equal(entityMobility(d, b).dof, 3);
	createRelation(d, 'fix', [a]);
	createRelation(d, 'concentric', [a, b]);
	rule(d, 'radius', [b], { dimension: true, value: 6, reference: true });
	const free = entityMobility(d, b);
	assert.equal(free.dof, 1);
	assert.equal(free.radiusFree, true);
	assert.equal(free.points[0].dof, 0);
	assert.equal(free.points[0].direction, null);
	d.constraints.at(-1).reference = false;
	assert.equal(entityMobility(d, b).dof, 0);
	assert.equal(entityMobility(d, b).radiusFree, false);
});

await test('production PlaneGCS drives dimensions, reports DOF, handles constrained dragging and conflicts', async () => {
	const m = await init_planegcs_module({ locateFile: () => new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url).href });
	let calls = 0;
	const native = (d, move) => {
		calls++;
		return nativeSolve(d, m, move);
	};
	const d = blank();
	const ids = shape(d, 'rect', [[1, 2], [12, 6]]);
	assert.equal(solveModel(d, null, native).backend, 'PlaneGCS');
	assert.equal(calls, 1);
	createRelation(d, 'fix', [d.entities[ids[0]].p[0]]);
	for (const [i, n] of [[0, 45], [1, 23]])rule(d, 'length', [ids[i]], { value: n, dimension: true });
	const stats = solveModel(d, null, native);
	assert.equal(stats.dof, 0);
	mm(measure(d, { type: 'length', refs: [ids[0]] }), 45);
	const a = blank();
	const [line] = shape(a, 'line', [[0, 0], [8, 1]]);
	createRelation(a, 'fix', [a.entities[line].p[0]]);
	createRelation(a, 'horizontal', [line]);
	const end = a.entities[line].p[1];
	assert.equal(solveModel(a, { [end]: Q(17, 7) }, native).backend, 'PlaneGCS');
	mm(a.points[end].x, 17);
	mm(a.points[end].y, 0);
	rule(a, 'hdist', [line], { dimension: true, sign: 1, value: 20 });
	assert.equal(solveModel(a, null, native).dof, 0);
	mm(a.points[end].x, 20);
	rule(a, 'hdist', [line], { dimension: true, sign: 1, value: 20 });
	assert.ok(solveModel(a, null, native).redundant.length);
	a.constraints.at(-1).value = 18;
	assert.throws(() => solveModel(a, null, native), /PlaneGCS.*冲突/);
	const b = blank();
	const [s] = shape(b, 'spline', [[0, 0], [1, 0], [2, 0], [3, 0]], 1);
	const [l] = shape(b, 'line', [[3, 0], [6, 0]]);
	createRelation(b, 'curvature', [s, l]);
	shape(b, 'circle', [[12, 9], [14, 9]]);
	const mixed = solveModel(b, null, native);
	assert.equal(mixed.backend, '混合求解');
	assert.match(mixed.detail, /曲率连续/);
	for (const [type, initial, value] of [['nearGap', 8, 8], ['farGap', 12, 12], ['centerDist', 10, 15]]) {
		const doc = blank();
		const [x] = shape(doc, 'circle', [[0, 0], [1, 0]]);
		const [y] = shape(doc, 'circle', [[10, 0], [11, 0]]);
		const dim = makeDimension(doc, type, [x, y], Q(5, 3));
		mm(dim.value, initial);
		rule(doc, type, [x, y], { ...dim, value });
		assert.equal(solveModel(doc, null, native).backend, 'PlaneGCS');
		mm(measure(doc, dim), value);
	}
});

await test('host with ID-only readback accepts an equivalent reordered perimeter and preserves the original on failed geometry verification', async () => {
	const m = mock();
	const api = m.apiHost.pcb_PrimitivePolyline;
	const create = api.create;
	api.get = async id => m.items.has(id) ? [id] : [];
	let bad = false;
	api.create = async (...args) => {
		const s = args[2].getSource();
		if (s[2] === 'L' && s.length === 11) {
			const [x, y,,bx, by, cx, cy, dx, dy] = s;
			const stored = [bx, by, 'L', cx, cy, dx, dy, x + (bad ? 35 : 0), y, bx, by];
			args[2] = { getSource: () => stored };
		}
		return (await create(...args)).getState_PrimitiveId();
	};
	const host = await openHost(m.apiHost);
	const d = host.sketch;
	shape(d, 'rect', [[0, 0], [15, 12]]);
	await host.place(d);
	const first = [...m.items.keys()];
	await host.place(d, await host.preview(d));
	assert.deepEqual([...m.items.keys()], first);
	const other = blank();
	shape(other, 'rect', [[0, 0], [18, 20]]);
	bad = true;
	await assert.rejects(() => host.place(other), /几何/);
	assert.deepEqual([...m.items.keys()], first);
	assert.deepEqual(m.cfg.cleanup, []);
});
await test('legacy rectangle and modified owned perimeter can be explicitly replaced', async () => {
	const m = mock();
	const api = m.apiHost.pcb_PrimitivePolyline;
	const external = await api.create('', 11, { getSource: () => ['R', 0, 400, 1000, 400, 0, 0] }, 10, false);
	const host = await openHost(m.apiHost);
	const d = host.sketch;
	shape(d, 'rect', [[0, 0], [30, 14]]);
	const plan = await host.preview(d);
	assert.equal(plan.replace[0].id, external.getState_PrimitiveId());
	await host.place(d, plan);
	const changed = [...m.items.values()][0];
	changed.getState_Polygon = () => ({ getSource: () => ['R', 0, 550, 1300, 550, 0, 0] });
	await assert.rejects(() => host.place(d), /确认/);
	const next = await host.preview(d);
	assert.equal(next.replace.length, 1);
	await host.place(d, next);
	assert.equal(m.items.size, 1);
	assert.ok(!m.items.has(changed.getState_PrimitiveId()));
});
await test('trim options retain cut geometry as a guide and propagate clipped seed segments to linear arrays', () => {
	const d = blank();
	const [seed] = shape(d, 'line', [[0, 0], [10, 0]]);
	shape(d, 'construction', [[3, -2], [3, 2]]);
	shape(d, 'construction', [[7, -2], [7, 2]]);
	d.patterns.push({ id: 'array', kind: 'linear', seeds: [seed], n: 2, pitch: 5, angle: Math.PI / 2, skip: [] });
	const kept = cut(d, seed, Q(5, 0), 'inside', [], null, { keepAsConstruction: true });
	assert.equal(kept.length, 3);
	assert.deepEqual(d.patterns[0].seeds, kept);
	assert.equal(kept.filter(id => d.entities[id].construction).length, 1);
	assert.equal(outlines(d, false).filter(g => g.id === 'array').length, 2);
	const overlap = blank();
	const [a] = shape(overlap, 'line', [[0, 0], [10, 0]]);
	shape(overlap, 'construction', [[3, 0], [7, 0]]);
	const survivors = cut(overlap, a, Q(5, 0), 'inside');
	assert.deepEqual(survivors.map(id => overlap.entities[id].p.map(p => overlap.points[p].x)), [[0, 3], [7, 10]]);
});

await test('import a shared outline and cutout, preserve separate foreign inner rings and reload owned holes', async () => {
	const m = mock();
	const engine = m.apiHost.pcb_PrimitivePolyline;
	const outer = [100, -200, 'L', 1400, -200, 1400, 800, 100, 800, 100, -200];
	const compound = await engine.create('', 11, { getSource: () => [outer, ['CIRCLE', 400, 400, 65]] }, 10, false);
	const separate = await engine.create('', 11, { getSource: () => ['CIRCLE', 1100, 400, 65] }, 10, false);
	const h = await openHost(m.apiHost);
	const sketch = await h.readOutline();
	const lines = Object.values(sketch.entities).filter(e => e.kind === 'line');
	assert.equal(new Set(lines.flatMap(e => e.p)).size, 4);
	assert.equal(Object.values(sketch.entities).filter(e => !e.construction).length, 5);
	const plan = await h.preview(sketch);
	assert.deepEqual(plan.replace.map(r => r.id), [compound.getState_PrimitiveId()]);
	assert.equal(plan.preserved, 1);
	await h.place(sketch, plan);
	assert.ok(m.items.has(separate.getState_PrimitiveId()));
	const again = await h.readOutline();
	assert.equal(boardContours(again).length, 2);
	await h.place(again, await h.preview(again));
	assert.equal(m.items.size, 3);
});
await test('import primitive IDs and rounded rectangles with editable true arcs', async () => {
	const m = mock();
	const e = m.apiHost.pcb_PrimitivePolyline;
	const item = await e.create('', 11, { getSource: () => ['R', 200, 600, 900, 450, 0, 70] }, 10, false);
	e.getAll = async () => [item.getState_PrimitiveId()];
	const d = await (await openHost(m.apiHost)).readOutline();
	const arcs = Object.values(d.entities).filter(s => s.kind === 'arc');
	assert.equal(arcs.length, 4);
	for (const a of arcs) assert.ok(Math.abs(dist(d.points[a.p[0]], d.points[a.p[1]]) - 70 * 0.0254) < 1e-8);
	assert.equal(boardContours(d).length, 1);
});
await test('parallel line dimension holds at both ends with native and supplementary solvers', () => {
	for (const backend of [production, () => ({ unsupported: 'lineGap', constraint: 'distance' })]) {
		const d = blank();
		const [a] = shape(d, 'line', [[12, 6], [37, 6]]);
		const [b] = shape(d, 'line', [[12, 14], [37, 14]]);
		const c = makeDimension(d, 'lineGap', [a, b], Q(20, 20), false);
		rule(d, 'lineGap', c.refs, { ...c, value: 12 });
		runSolver(d, null, backend);
		const line = curvePieces(d, d.entities[b])[0];
		const direction = { x: line.b.x - line.a.x, y: line.b.y - line.a.y };
		for (const id of d.entities[a].p) {
			const p = d.points[id];
			const gap = Math.abs(direction.x * (p.y - line.a.y) - direction.y * (p.x - line.a.x)) / Math.hypot(direction.x, direction.y);
			assert.ok(Math.abs(gap - 12) < 1e-5, String(gap));
		}
	}
});

await test('arch chord bounded at its endpoints trims in one stroke and keeps both arcs of the inner slot', () => {
	const d = blank();
	const rect = shape(d, 'rect', [[0, 0], [20, 16]]);
	const chord = rect[2];
	shape(d, 'arc', [[10, 16], [20, 16], [0, 16]]);
	shape(d, 'arc', [[6, 12.4], [7.6, 11.2], [4.4, 11.2]]);
	shape(d, 'arc', [[6, 10], [4.4, 11.2], [7.6, 11.2]]);
	assert.throws(() => pcbOutputs(d), e => e.ids.includes(chord));
	const index = buildTrimIndex(d);
	assert.deepEqual(chooseTrim(index, chord, Q(10, 16)), [[0, 1]]);
	const sweep = new Map();
	assert.equal(sweepTrim(index, Q(10, 15), Q(10, 17), sweep).count, 1);
	applyTrimRanges(d, index, sweep, erase);
	const loops = pcbOutputs(d);
	assert.deepEqual(loops.map(l => [l.kind, l.segments.length]), [['outline', 4], ['cutout', 2]]);
	assert.equal(loops[1].segments.filter(p => p.k === 'A').length, 2);
});
await test('missing optional measurements and ID-only board indexes do not prevent a live read, replace or reread', async () => {
	const m = mock();
	const noMeasure = () => {
		throw new Error('Not implemented');
	};
	const api = m.apiHost;
	api.pcb_MathPolygon.discretize = noMeasure;
	api.pcb_MathPolygon.createPolygon = source => ({ polygon: source, getSource: noMeasure, discretize: noMeasure });
	api.pcb_Primitive = { getPrimitivesBBox: noMeasure };
	const polyApi = api.pcb_PrimitivePolyline;
	const original = await polyApi.create('', 11, api.pcb_MathPolygon.createPolygon(['R', 620, -15, 535, 385, 0, 0]), 10, false);
	const oldId = original.getState_PrimitiveId();
	const list = polyApi.getAll;
	polyApi.getAll = async () => [];
	api.sys_FileManager = { getDocumentSource: async () => `["DOCTYPE","PCB","1.0"]\n${JSON.stringify(['POLY', oldId, 0, '', 11, 10])}` };
	const h = await openHost(api);
	const first = await h.readOutline();
	mm(Math.min(...Object.values(first.entities).flatMap(e => e.p.map(p => first.points[p].x))), 620 * 0.0254);
	const second = await h.readOutline();
	assert.deepEqual(first.entities, second.entities);
	polyApi.getAll = list;
	shape(second, 'circle', [[20, -4], [21, -4]]);
	await h.place(second, await h.preview(second));
	assert.equal(m.items.size, 2);
	assert.ok(!m.items.has(oldId));
	const placed = [...m.items.keys()];
	polyApi.getAll = async () => [];
	await h.place(second, await h.preview(second));
	assert.deepEqual([...m.items.keys()], placed);
	assert.equal(boardContours(await (await openHost(api)).readOutline()).length, 2);
});
await test('native board segments are verified and reused when the polyline creator is unavailable', async () => {
	const m = mock();
	m.apiHost.pcb_PrimitivePolyline.create = async () => {
		throw new Error('Not implemented');
	};
	let seq = 0;
	for (const [name, kind] of [['pcb_PrimitiveLine', 'line'], ['pcb_PrimitiveArc', 'arc']]) {
		m.apiHost[name] = {
			async create(net, layer, startX, startY, endX, endY, arcAngle) {
				const id = `native-${++seq}`;
				const row = { primitiveId: id, layer, startX, startY, endX, endY, kind };
				if (kind === 'arc')
					row.arcAngle = arcAngle;
				m.items.set(id, row);
				return row;
			},
			async get(id) { return m.items.get(id); },
			async getAll() { return [...m.items.values()].filter(row => row.kind === kind); },
			async delete(id) { return m.items.delete(id); },
		};
	}
	const h = await openHost(m.apiHost);
	const d = blank();
	shape(d, 'line', [[3, 5], [23, 5]]);
	shape(d, 'line', [[23, 5], [23, 21]]);
	shape(d, 'arc', [[13, 21], [23, 21], [3, 21]]);
	shape(d, 'line', [[3, 21], [3, 5]]);
	await h.place(d);
	const ids = [...m.items.keys()];
	assert.equal(ids.length, 4);
	await h.place(d, await h.preview(d));
	assert.deepEqual([...m.items.keys()], ids);
	const result = boardContours(await h.readOutline())[0];
	mm(Math.max(...result.segments.map(p => physicalBox(p).maxY)), 31);
});
await test('3.2.149 writes a trimmed arch in Y-up polygon coordinates and waits for the native readback index', async () => {
	const m = mock();
	const api = m.apiHost;
	api.sys_Environment = { getEditorCurrentVersion: () => '3.2.149.88089769' };
	api.pcb_MathPolygon.discretize = () => {
		throw new Error('Not implemented');
	};
	const create = api.pcb_PrimitivePolyline.create;
	api.pcb_PrimitivePolyline.create = async (...args) => {
		const item = await create(...args);
		const id = item.getState_PrimitiveId();
		m.items.delete(id);
		setTimeout(() => m.items.set(id, item), 75);
		return item;
	};
	api.pcb_Primitive = {
		getPrimitivesBBox: async ([id]) => {
			const raw = m.items.get(id).getState_Polygon().getSource();
			const d = blank();
			const boxes = decodeSource(d, raw).flatMap(e => curvePieces(d, d.entities[e]).map(physicalBox));
			return {
				minX: Math.min(...boxes.map(b => b.minX)) / 0.0254 - 5,
				maxX: Math.max(...boxes.map(b => b.maxX)) / 0.0254 + 5,
				minY: Math.min(...boxes.map(b => b.minY)) / 0.0254 - 5,
				maxY: Math.max(...boxes.map(b => b.maxY)) / 0.0254 + 5,
			};
		},
	};
	const host = await openHost(api);
	const d = blank();
	shape(d, 'line', [[-14, 0], [0, 0]]);
	shape(d, 'line', [[0, 0], [0, 16]]);
	shape(d, 'arc', [[-7, 16], [0, 16], [-14, 16]]);
	shape(d, 'line', [[-14, 16], [-14, 0]]);
	await host.place(d, await host.preview(d));
	const [outline] = boardContours(await host.readOutline());
	const boxes = outline.segments.map(physicalBox);
	mm(Math.min(...boxes.map(box => box.minY)), 0);
	mm(Math.max(...boxes.map(box => box.maxY)), 23);
	assert.equal(m.items.size, 1);
});
await test('independent sketches with open silkscreen, text in mil, mask openings, routed slots and keepout reuse their native objects', async () => {
	const m = mock();
	const api = m.apiHost;
	let n = 0;
	function objectAPI(create) {
		return {
			async create(...args) {
				const id = `extra-${++n}`;
				const row = { primitiveId: id, ...create(...args) };
				m.items.set(id, row);
				return row;
			},
			async get(id) { return m.items.get(id); },
			async delete(id) { return m.items.delete(id); },
		};
	}
	api.pcb_PrimitiveString = objectAPI((layer, x, y, text, font, fontSize, width, align, rotation, reverse, expand, mirror) => ({ layer, x, y, text, fontSize, rotation, mirror }));
	api.pcb_PrimitiveRegion = objectAPI((layer, complexPolygon, ruleType) => ({ layer, complexPolygon, ruleType }));
	const host = await openHost(api);
	const d = blank();
	shape(d, 'rect', [[0, 0], [35, 20]]);
	await host.place(d);
	const boardId = [...m.items.keys()][0];
	const b = addSheet(d);
	b.drawLayer = 'silkTop';
	shape(b, 'line', [[1, 2], [4, 2]]);
	b.drawLayer = 'silkBottom';
	shape(b, 'text', [[4, 3]], 0, { text: 'J1<&>', textHeight: '50', textUnit: 'mil' });
	for (const [i, layer] of ['maskTop', 'maskBottom', 'cutout', 'keepout'].entries()) {
		b.drawLayer = layer;
		shape(b, 'circle', [[4 + i * 4, 10], [5 + i * 4, 10]]);
	}
	await host.place(b, await host.preview(b), b);
	assert.equal(m.items.size, 7);
	assert.ok(m.items.has(boardId));
	const records = m.cfg.owned;
	assert.deepEqual(records.map(r => [r.kind, r.layer]), [['outline', 11], ['stroke', 3], ['text', 4], ['mask', 5], ['mask', 6], ['slot', 12], ['keepout', 12]]);
	const text = m.items.get(records.find(r => r.kind === 'text').id);
	mm(text.fontSize, 50);
	mm(text.x, 4 / 0.0254);
	mm(text.y, 3 / 0.0254);
	assert.equal(text.mirror, true);
	assert.equal(text.text, 'J1<&>');
	const allIds = [...m.items.keys()];
	// Active artwork sheet stays active when a different sheet is placed.
	const board = activateSheet(b, 'main');
	await host.place(board, await host.preview(board), b);
	await host.place(b, await host.preview(b), b);
	assert.deepEqual([...m.items.keys()], allIds);
	const saved = (await openHost(api)).sketch;
	assert.equal(saved.sheetId, b.sheetId);
	assert.equal(sheets(saved).length, 2);
	const refreshed = replaceBoardGeometry(board, await host.readOutline());
	assert.equal(sheets(refreshed).length, 2);
	assert.equal(Object.values(refreshed.entities).length, 4);
});
await test('nested mask contours keep their central island in one native region', async () => {
	const m = mock();
	m.apiHost.pcb_MathPolygon.createComplexPolygon = source => ({ getSource: () => source });
	const d = blank();
	d.drawLayer = 'maskTop';
	shape(d, 'circle', [[10, 10], [15, 10]]);
	shape(d, 'circle', [[10, 10], [12, 10]]);
	const regions = pcbOutputs(d);
	assert.equal(regions.length, 1);
	assert.equal(regions[0].source.length, 2);
	const host = await openHost(m.apiHost);
	await host.place(d);
	assert.equal(m.cfg.owned.length, 1);
	assert.equal(m.cfg.owned[0].layer, 5);
	assert.equal(m.cfg.owned[0].source.length, 2);
});
for (const [name, error] of failures) console.error(`${name}\n${error}`);
console.log(`${count} / ${count + failures.length} model and adapter suites passed`);
if (failures.length)
	process.exitCode = 1;
