import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { drawEntity, erase } from '../iframe/src/commands.js';
import { blank, point, xy } from '../iframe/src/geometry.js';
import { decodeSource, openHost } from '../iframe/src/host.js';
import { inferPCBRelations } from '../iframe/src/import-relations.js';
import { nativeSolve } from '../iframe/src/native.js';
import { textPlacement } from '../iframe/src/pcb-layers.js';
import { featureCandidates, previewFeatures } from '../iframe/src/reconstruction.js';
import { addSheet, importPCBEdits, replaceBoardGeometry } from '../iframe/src/sheets.js';
import { solveModel } from '../iframe/src/solver.js';

// 4.1.128 的列表接口有时只返回多边形的前几段，需调用 get(id) 获取完整轮廓。
// 这些测试只修改内存中的数据。
const rectangle = [100, 100, 'L', 1100, 100, 1100, 600, 'L', 100, 600, 'L', 100, 100];
function fixture(saved) {
	const db = new Map();
	const hidden = new Set();
	const requests = [];
	const doc = { uuid: 'board', parentProjectUuid: 'project', documentType: 3 };
	let seq = 0;
	const put = (primitiveId, source, kind = 'poly', layer = 11) => {
		const row = { primitiveId, layer, kind, path: source };
		db.set(primitiveId, row);
		return row;
	};
	function engine(kind) {
		const rows = () => [...db.values()].filter(row => row.kind === kind && !hidden.has(row.primitiveId));
		return {
			getAll: async () => rows().map(row => ({ ...row, path: row.path.slice(0, 7) })),
			getAllPrimitiveId: async () => rows().map(row => row.primitiveId),
			get: async (id) => {
				requests.push(id);
				return hidden.has(id) ? undefined : db.get(id);
			},
			create: kind === 'fill'
				? async (layer, polygon) => put(`created-${++seq}`, polygon.getSource(), kind, layer)
				: async (_, layer, polygon) => put(`created-${++seq}`, polygon.getSource(), kind, layer),
			delete: async id => db.delete(id),
		};
	}
	const api = {
		dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ ...doc }) },
		sys_Storage: {
			getExtensionUserConfig: () => structuredClone(saved),
			setExtensionUserConfig: async (_, value) => {
				saved = structuredClone(value);
				return true;
			},
		},
		sys_Environment: { getEditorCurrentVersion: () => '4.1.128' },
		pcb_MathPolygon: {
			createPolygon: source => ({ getSource: () => source }),
			discretize() { throw new Error('Not implemented'); },
		},
		pcb_PrimitivePolyline: engine('poly'),
		pcb_PrimitiveFill: engine('fill'),
		pcb_PrimitiveArc: { getAll: async () => [] },
		pcb_PrimitiveLine: { getAll: async () => [] },
	};
	return {
		api,
		db,
		doc,
		hidden,
		put,
		requests,
		get saved() { return saved; },
	};
}
function box(width = 30) {
	const d = blank();
	drawEntity(d, 'rect', 0, [xy(1, 2), xy(width, 12)]);
	return d;
}
const minimumY = d => Math.min(...Object.values(d.entities).flatMap(e => e.p.map(id => d.points[id].y)));

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const native = (d, move) => nativeSolve(d, module, move);
const solve = d => solveModel(d, null, native);

function denseCircle(x, radius = 400) {
	const points = Array.from({ length: 512 }, (_, i) => [
		x + radius * Math.cos(i * Math.PI / 256),
		500 + radius * Math.sin(i * Math.PI / 256),
	]);
	return [...points[0], 'L', ...points.slice(1).flat(), ...points[0]];
}

await test('回弧仅用于草图，原样放置不重写，改径后能恢复最初的全部折线', async () => {
	const s = fixture();
	const source = denseCircle(600);
	const row = s.put('outline', source);
	const h = await openHost(s.api);
	const d = await h.readOutline();
	assert.equal(Object.keys(d.entities).length, 1);
	const circle = Object.values(d.entities)[0];
	assert.equal(circle.kind, 'circle');
	assert.equal((await h.previewCheckpoint()).segments.length, 512);
	const plan = await h.preview(d);
	assert.equal(plan.artworkOnly, true);
	await h.place(d, plan);
	assert.equal(s.db.get('outline'), row);
	assert.equal(s.db.size, 1);
	circle.r += 2;
	await h.place(d, await h.preview(d));
	assert.equal(s.db.size, 1);
	assert.equal(h.recoveryPreview().after.length, 512);
	await h.restoreBaseline(d);
	const restored = [...s.db.values()][0].path.filter(x => x !== 'L');
	const original = source.filter(x => x !== 'L');
	// PCB 输出以 mil 为单位保留五位小数，每个原始顶点都需匹配。
	assert.deepEqual(restored, original.map(x => Number(x.toFixed(5))));
});

await test('两条近重合外框不会自动删边，修复时仅替换原框并保留独立挖槽', async () => {
	const s = fixture();
	s.put('a', denseCircle(600));
	s.put('b', denseCircle(600.2));
	const slot = s.put('slot', ['CIRCLE', 600, 500, 50], 'fill', 12);
	const h = await openHost(s.api);
	const d = await h.readOutline();
	assert.match(d.pcbReadIssue, /疑似重复轮廓/);
	assert.equal(Object.keys(d.entities).length, 2);
	await assert.rejects(h.preview(d), e => e.contact?.kind === 'cross' && e.similarContours.length === 2);
	assert.equal(s.db.size, 3);
	erase(d, [Object.values(d.entities).find(e => e.source === 'b').id]);
	const plan = await h.preview(d);
	assert.equal(plan.replace.length, 2);
	assert.match(plan.repair, /原图交点/);
	await h.place(d, plan);
	assert.equal(s.db.size, 2);
	assert.equal(s.db.get('slot'), slot);
	assert.equal(Object.keys((await h.readOutline()).entities).length, 1);
});

await test('读取和重新读取圆角板时补全轴向与相切，不加尺寸、移动图元或妨碍圆角重建', async () => {
	const s = fixture();
	s.put('round', ['R', 100, 500, 800, 480, 0, 28]);
	const h = await openHost(s.api);
	const d = await h.readOutline();
	const positions = structuredClone(d.points);
	assert.equal(solve(d).dof, 20);
	assert.equal(inferPCBRelations(d, Object.keys(d.entities), native), 12);
	assert.equal(d.constraints.filter(c => c.type === 'horizontal').length, 2);
	assert.equal(d.constraints.filter(c => c.type === 'vertical').length, 2);
	assert.equal(d.constraints.filter(c => c.type === 'tangent').length, 8);
	assert.ok(d.constraints.every(c => !c.dimension && !c.internal));
	assert.deepEqual(d.points, positions);
	assert.equal(solve(d).dof, 8);
	assert.deepEqual(solve(d).partiallyRedundant, []);
	const fillets = featureCandidates(d).filter(f => f.kind === 'fillet');
	assert.equal(fillets.length, 4);
	const preview = previewFeatures(d, fillets.map(f => f.id), [], solve);
	assert.equal(preview.health.dof, 4);
	const again = replaceBoardGeometry(d, await h.readOutline());
	assert.equal(inferPCBRelations(again, Object.keys(again.entities), native), 12);
	assert.equal(inferPCBRelations(again, Object.keys(again.entities), native), 0);
	assert.equal(again.constraints.length, 12);
	assert.deepEqual(again.repairQueue ?? [], []);
	assert.equal(solve(again).dof, 8);
});

await test('两条独立的共弦半圆保留各自的来源，只有一个同心约束且无冗余', async () => {
	const s = fixture();
	s.put('half-a', [100, 300, 'ARC', 180, 500, 300]);
	s.put('half-b', [500, 300, 'ARC', 180, 100, 300]);
	const d = await (await openHost(s.api)).readOutline();
	const arcs = Object.values(d.entities);
	assert.deepEqual(arcs.map(e => e.kind), ['arc', 'arc']);
	assert.deepEqual(arcs.map(e => e.source).sort(), ['half-a', 'half-b']);
	assert.equal(inferPCBRelations(d, Object.keys(d.entities), native), 1);
	assert.equal(d.constraints[0].type, 'concentric');
	const health = solve(d);
	assert.equal(health.dof, 5);
	assert.deepEqual(health.redundant, []);
	assert.deepEqual(health.partiallyRedundant, []);
});

await test('推断不误吸斜线、反折或近心圆，求解失败时保留原始几何', () => {
	const d = blank();
	const ends = new Map();
	const endpoint = (p) => {
		const key = JSON.stringify(p);
		if (!ends.has(key))
			ends.set(key, point(d, p));
		return ends.get(key);
	};
	decodeSource(d, [0, 0, 'L', 200, 0.01], endpoint);
	decodeSource(d, [0, 20, 'L', 200, 20, 'ARC', -90, 150, 70], endpoint);
	decodeSource(d, ['CIRCLE', 100, 100, 50], endpoint);
	decodeSource(d, ['CIRCLE', 100, 100.01, 20], endpoint);
	const original = structuredClone(d);
	assert.equal(inferPCBRelations(d, Object.keys(d.entities), () => {
		throw new Error('求解失败');
	}), 0);
	assert.deepEqual(d, original);
	inferPCBRelations(d, Object.keys(d.entities), native);
	assert.deepEqual(d.constraints.map(c => c.type), ['horizontal']);
	for (const src of [
		[1, 1, 'ARC', 180, 6, 1, 'ARC', -180, 1, 1],
		[1, 1, 'ARC', 180, 6, 1, 'ARC', 180, 1, 1.01],
		[1, 1, 'ARC', 180, 6, 1, 'ARC', 180, 1, 1, 'L', 1, 3],
	]) {
		const ids = decodeSource(d, src, endpoint);
		assert.equal(d.entities[ids[0]].kind, 'arc');
	}
});

await test('读取直槽和矩形时的推断不会阻止明确选择的槽孔或对称重建', async () => {
	for (const [kind, path] of [
		['slot', [0, 100, 'L', 300, 100, 'ARC', -180, 300, 0, 'L', 0, 0, 'ARC', -180, 0, 100]],
		['symmetry', rectangle],
	]) {
		const s = fixture();
		s.put('part', path);
		const d = await (await openHost(s.api)).readOutline();
		assert.ok(inferPCBRelations(d, Object.keys(d.entities), native) > 0);
		const item = featureCandidates(d).find(c => c.kind === kind);
		assert.ok(item);
		const preview = previewFeatures(d, [item.id], [], solve);
		assert.deepEqual(preview.health.redundant, []);
		assert.deepEqual(preview.health.partiallyRedundant, []);
	}
});

for (const kind of ['poly', 'fill']) {
	await test(`4.1.128: use full ${kind} geometry, Y up, and ignore unrelated fills`, async () => {
		const s = fixture();
		for (let i = 0; i < 300; i++)
			s.put(`other-${i}`, rectangle, 'fill', 1);
		s.put('outline', rectangle, kind);
		const h = await openHost(s.api);
		for (let i = 0; i < 2; i++) {
			const d = await h.readOutline();
			assert.ok(!d.pcbReadIssue);
			assert.equal(Object.keys(d.entities).length, 4);
			assert.equal(minimumY(d), 100 * 0.0254);
		}
		assert.deepEqual(s.requests, ['outline', 'outline']);
		const rows = await (kind === 'poly' ? s.api.pcb_PrimitivePolyline : s.api.pcb_PrimitiveFill).getAll();
		s.api.pcb_SelectControl = { getAllSelectedPrimitives: async () => [{ ...rows.find(r => r.layer === 11), type: kind }] };
		assert.deepEqual((await h.selectedSources())[0].source, rectangle);
		const next = box();
		await h.place(next, await h.preview(next));
		assert.equal(s.db.size, 301);
		assert.ok(s.db.get('created-1').path[1] > 0);
		assert.ok(Math.abs(minimumY(await h.readOutline()) - 2) < 1e-6);
	});
}

await test('A second read can complete a polygon without changing the number of IDs', async () => {
	const s = fixture();
	const row = s.put('outside', rectangle);
	const sdk = s.api.pcb_PrimitivePolyline;
	let calls = 0;
	sdk.get = async () => ++calls === 1 ? { ...row, path: rectangle.slice(0, 7) } : row;
	const h = await openHost(s.api);
	const d = await h.readOutline();
	assert.ok(!d.pcbReadIssue);
	assert.equal(Object.keys(d.entities).length, 4);
	assert.equal(calls, 2);
	await h.preview(d);
});

await test('A real opening stays open on import and an independent fill survives repair', async () => {
	const s = fixture();
	s.put('perimeter', rectangle.slice(0, 10));
	s.put('inner', ['CIRCLE', 500, 300, 50], 'fill');
	const h = await openHost(s.api);
	const d = await h.readOutline();
	assert.ok(d.pcbReadIssue);
	assert.equal(Object.keys(d.entities).length, 3);
	drawEntity(d, 'line', 0, [xy(2.54, 15.24), xy(2.54, 2.54)]);
	const plan = await h.preview(d);
	assert.equal(plan.preserved, 1);
	assert.deepEqual(plan.replace.map(r => r.id), ['perimeter']);
	await h.place(d, plan);
	assert.ok(s.db.has('inner'));
	const again = await h.readOutline();
	assert.ok(!again.pcbReadIssue);
	assert.equal((await h.preview(again)).preserved, 1);
});

await test('Repair requires confirmation of the original and the proposed geometry, preserves inner rings', async () => {
	const s = fixture();
	s.put('outline', rectangle);
	s.put('inner', ['CIRCLE', 500, 300, 50]);
	const edge = s.put('stray', [1200, 150, 'L', 1300, 150]);
	const h = await openHost(s.api);
	const d = await h.readOutline();
	assert.ok(d.pcbReadIssue);
	assert.equal(Object.keys(d.entities).length, 5);
	await assert.rejects(h.preview(d), /开口/);
	await assert.rejects(h.preview(box()), /读取板框/);
	erase(d, [Object.values(d.entities).find(e => e.source === 'stray').id]);
	const [id] = drawEntity(d, 'line', 0, [xy(6, 8), xy(8, 8)]);
	d.entities[id].layer = 'silkTop';
	const plan = await h.preview(d);
	assert.ok(plan.repair);
	assert.deepEqual(plan.replace.map(r => r.id), ['outline', 'stray']);
	assert.equal(plan.preserved, 1);
	await assert.rejects(h.place(d), /确认/);
	await assert.rejects(h.place(d, { ...plan, repair: undefined }), /确认/);
	await assert.rejects(h.place({ ...box(), pcbOutline: d.pcbOutline, pcbReadRevision: d.pcbReadRevision }, plan), /确认/);
	edge.locked = true;
	await assert.rejects(h.place(d, plan), /锁定/);
	edge.locked = false;
	edge.path[1]++;
	await assert.rejects(h.place(d, plan), /发生变化/);
	edge.path[1]--;
	assert.deepEqual([...s.db.keys()], ['outline', 'inner', 'stray']);
	await h.place(d, plan);
	assert.ok(s.db.has('inner') && !s.db.has('outline') && !s.db.has('stray'));
	assert.ok(!(await h.readOutline()).pcbReadIssue);
});

await test('A deep read completes the outer loop and keeps the inner loop on the PCB', async () => {
	const s = fixture();
	const edges = [[0, 0, 1000, 0], [1000, 0, 1000, 500], [1000, 500, 0, 500], [0, 500, 0, 0]]
		.map(([startX, startY, endX, endY], i) => ({ primitiveId: `line-${i}`, layer: 11, startX, startY, endX, endY }));
	s.api.pcb_PrimitiveLine = {
		getAll: async (...args) => args.length ? edges.slice(0, 3) : edges,
		delete: async id => !!edges.splice(edges.findIndex(r => r.primitiveId === id), 1).length,
	};
	s.put('inner', ['CIRCLE', 500, 300, 50]);
	const h = await openHost(s.api);
	const d = await h.readOutline();
	assert.ok(!d.pcbReadIssue);
	assert.equal(Object.keys(d.entities).length, 4);
	const plan = await h.preview(d);
	assert.equal(plan.preserved, 1);
	await h.place(d, plan);
	assert.equal(edges.length, 0);
	assert.ok(s.db.has('inner'));
});

await test('Unavailable new ID and failed delete retain the journal and can be retried after reopen', async () => {
	const s = fixture();
	const sdk = s.api.pcb_PrimitivePolyline;
	const create = sdk.create;
	sdk.create = async (...args) => {
		const row = await create(...args);
		s.hidden.add(row.primitiveId);
		return row.primitiveId;
	};
	let h = await openHost(s.api);
	const d = box();
	await assert.rejects(h.place(d), /回读/);
	assert.deepEqual(s.saved.cleanup.map(r => r.id), [...s.db.keys()]);
	s.hidden.clear();
	sdk.create = create;
	h = await openHost(s.api);
	await h.place(d, await h.preview(d));
	assert.equal(s.db.size, 1);
	const [old] = s.db.keys();
	const remove = sdk.delete;
	sdk.delete = async (id) => {
		s.hidden.add(id);
		return false;
	};
	const next = box(40);
	await assert.rejects(h.place(next, await h.preview(next)), /删除失败/);
	assert.deepEqual(s.saved.cleanup.map(r => r.id), [old]);
	await assert.rejects(h.place(next), /无法回读/);
	s.hidden.clear();
	sdk.delete = remove;
	h = await openHost(s.api);
	await h.place(next, await h.preview(next));
	assert.equal(s.db.size, 1);
	assert.ok(!s.db.has(old));
	assert.deepEqual(s.saved.cleanup, []);
});

await test('Transient journal storage failures retry the same record without replaying PCB writes', async () => {
	const s = fixture();
	const h = await openHost(s.api);
	const storage = s.api.sys_Storage;
	const save = storage.setExtensionUserConfig;
	let attempt = 0;
	storage.setExtensionUserConfig = async (key, next) => {
		if (!attempt++)
			return false;
		return save(key, next);
	};
	await h.place(box());
	assert.deepEqual([...s.db.keys()], ['created-1']);
	let interrupted = false;
	storage.setExtensionUserConfig = async (key, next) => {
		if (!interrupted && !next.cleanup.length) {
			interrupted = true;
			throw new Error('Temporary storage error');
		}
		return save(key, next);
	};
	const d = box(44);
	await h.place(d, await h.preview(d));
	assert.ok(interrupted);
	assert.deepEqual([...s.db.keys()], ['created-2']);
	assert.deepEqual(s.saved.cleanup, []);
});

await test('Document switches during create and delete never redirect cleanup to another board', async () => {
	const s = fixture();
	const h = await openHost(s.api);
	const d = box();
	const sdk = s.api.pcb_PrimitivePolyline;
	const create = sdk.create;
	sdk.create = async (...args) => {
		const row = await create(...args);
		s.doc.uuid = 'other';
		return row;
	};
	await assert.rejects(h.place(d), /切换/);
	assert.deepEqual(s.saved.cleanup.map(r => r.id), [...s.db.keys()]);
	s.doc.uuid = 'board';
	sdk.create = create;
	await h.place(d, await h.preview(d));
	const remove = sdk.delete;
	sdk.delete = async (id) => {
		s.doc.uuid = 'other';
		return remove(id);
	};
	const next = box(38);
	await assert.rejects(h.place(next, await h.preview(next)), /切换/);
	assert.ok(s.saved.cleanup[0].deleteAcknowledged);
	s.doc.uuid = 'board';
	sdk.delete = remove;
	await h.place(next, await h.preview(next));
	assert.equal(s.db.size, 1);
	assert.deepEqual(s.saved.cleanup, []);
});

await test('Stale writers conflict and old PCB outputs reserve their page IDs', async () => {
	const s = fixture({ version: 2, documentUuid: 'board', revision: 1, sketch: blank(), owned: [{ sheet: 's8' }], cleanup: [] });
	const a = await openHost(s.api);
	const b = await openHost(s.api);
	assert.equal(addSheet(a.sketch).sheetId, 's9');
	const results = await Promise.allSettled([a.save(box(20)), b.save(box(40))]);
	assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
	assert.match(results.find(r => r.status === 'rejected').reason.message, /另一个窗口/);
	assert.equal(s.saved.revision, 2);
});

await test('Window recovery keeps the very first outline, independent holes, artwork, slots and current book', async () => {
	const s = fixture();
	s.put('original', rectangle);
	s.put('bore', ['CIRCLE', 500, 300, 50], 'fill');
	s.put('other', rectangle, 'fill', 5);
	const h = await openHost(s.api);
	const initial = await h.readOutline();
	assert.ok(h.recoveryState().available);
	assert.equal(h.recoveryState().canRestore, false);
	assert.equal(s.saved, undefined);
	for (const width of [30, 34]) {
		const d = { ...box(width), pcbReadRevision: initial.pcbReadRevision, pcbOutline: initial.pcbOutline };
		drawEntity(d, 'circle', 0, [xy(8, 7), xy(9, 7)]);
		d.drawLayer = 'silkTop';
		drawEntity(d, 'line', 0, [xy(3, 4), xy(5, 4)]);
		d.drawLayer = 'cutout';
		drawEntity(d, 'circle', 0, [xy(20, 6), xy(21, 6)]);
		await h.place(d, await h.preview(d));
		await h.readOutline();
		assert.ok((await h.captureBaseline()).canRestore);
	}
	const book = s.saved.sketch;
	const preview = h.recoveryPreview();
	assert.equal(preview.before.filter(p => p.k === 'C').length, 2);
	assert.equal(preview.after.filter(p => p.k === 'C').length, 1);
	const preserved = [...s.db.values()].filter(r => r.layer === 3 || r.primitiveId === 'other' || r.primitiveId === 'bore');
	const slot = s.saved.owned.find(r => r.kind === 'slot');
	preserved.push(s.db.get(slot.id));
	assert.equal(preserved.length, 4);
	const result = await h.restoreBaseline(book);
	assert.equal(result.total, 1);
	assert.equal(s.db.size, 5);
	for (const r of preserved)
		assert.equal(s.db.get(r.primitiveId), r);
	assert.deepEqual(s.saved.sketch, book);
	assert.ok(!s.saved.owned.some(r => r.kind === 'cutout'));
	assert.deepEqual(s.saved.cleanup, []);
	assert.equal(h.recoveryPreview(), null);
	assert.equal(minimumY(await h.readOutline()), 2.54);
	await h.place(book, await h.preview(book));
	assert.ok(h.recoveryState().canRestore);
	assert.equal((await openHost(s.api)).recoveryState().available, false);
	h.releaseBaseline();
	assert.equal((await h.captureBaseline()).available, false);
	await assert.rejects(h.restoreBaseline(book), /释放/);
});

await test('Existing draft uses actual initial PCB with its owned cutout, and failed restoration rolls back new objects', async () => {
	const s = fixture();
	const original = box();
	drawEntity(original, 'circle', 0, [xy(8, 7), xy(9, 7)]);
	const earlier = await openHost(s.api);
	await earlier.place(original);
	await earlier.save(box(42));
	const h = await openHost(s.api);
	assert.ok((await h.captureBaseline()).available);
	const d = h.sketch;
	await h.place(d, await h.preview(d));
	const placed = [...s.db.keys()];
	const sdk = s.api.pcb_PrimitiveFill;
	const create = sdk.create;
	sdk.create = async () => {
		throw new Error('fixture');
	};
	await assert.rejects(h.restoreBaseline(d), /开槽失败/);
	assert.deepEqual([...s.db.keys()], placed);
	assert.deepEqual(s.saved.cleanup, []);
	assert.ok(h.recoveryState().canRestore);
	sdk.create = create;
	const book = await h.readOutline();
	const result = await h.restoreBaseline(book);
	assert.equal(result.holes, 1);
	assert.equal(s.db.size, 2);
	assert.deepEqual(s.saved.sketch, book);
	assert.ok(Math.abs(Math.max(...Object.values((await h.readOutline()).points).map(p => p.x)) - 30) < 1e-6);
	await h.preview(book);
});

await test('Restore refuses a switched board, changed or locked perimeter and missing, changed or locked managed cutouts', async () => {
	const s = fixture();
	s.put('original', rectangle);
	const h = await openHost(s.api);
	await h.captureBaseline();
	const d = box();
	drawEntity(d, 'circle', 0, [xy(8, 7), xy(9, 7)]);
	await h.place(d, await h.preview(d));
	const [frame, bore] = [...s.db.values()];
	const rev = h.revision;
	s.doc.uuid = 'elsewhere';
	await assert.rejects(h.restoreBaseline(d), /切换/);
	s.doc.uuid = 'board';
	frame.locked = true;
	await assert.rejects(h.restoreBaseline(d), /锁定/);
	frame.locked = false;
	const path = frame.path;
	frame.path = rectangle;
	await assert.rejects(h.restoreBaseline(d), /变化/);
	frame.path = path;
	bore.locked = true;
	await assert.rejects(h.restoreBaseline(d), /锁定/);
	bore.locked = false;
	bore.path = [...bore.path];
	bore.path[1]++;
	await assert.rejects(h.restoreBaseline(d), /改动/);
	s.hidden.add(bore.primitiveId);
	await assert.rejects(h.restoreBaseline(d), /回读/);
	assert.equal(h.revision, rev);
	assert.deepEqual([...s.db.values()], [frame, bore]);
});

await test('An empty or broken initial board cannot become its own recovery point on reread', async () => {
	const s = fixture();
	const h = await openHost(s.api);
	assert.equal((await h.captureBaseline()).available, false);
	await h.place(box());
	await h.readOutline();
	await assert.rejects(h.restoreBaseline(box()), /没有板框/);
	assert.equal(s.db.size, 1);
	const t = fixture();
	t.put('unclosed', rectangle.slice(0, 10));
	const broken = await openHost(t.api);
	assert.equal((await broken.captureBaseline()).available, false);
	await assert.rejects(broken.restoreBaseline(box()), /开口/);
	assert.equal(t.db.size, 1);
});

await test('Manual checkpoints require a fresh confirmation, do not replace the first read and allow switching restore targets', async () => {
	const s = fixture();
	s.put('original', rectangle);
	const h = await openHost(s.api);
	await h.captureBaseline();
	const { initial } = h.checkpoints();
	assert.ok(initial.createdAt > 0);
	assert.equal(initial.segments.length, 4);
	const first = box(31);
	await h.place(first, await h.preview(first));
	const expired = await h.previewCheckpoint();
	await h.previewCheckpoint();
	await assert.rejects(h.commitCheckpoint(expired), /失效/);
	const edited = await h.previewCheckpoint();
	edited.segments[0].a.x++;
	await assert.rejects(h.commitCheckpoint(edited), /失效/);
	const saved = await h.commitCheckpoint(await h.previewCheckpoint());
	assert.deepEqual(saved.initial, initial);
	assert.ok(saved.manual.createdAt >= initial.createdAt);
	assert.ok(h.recoveryState().canRestore);
	assert.equal(h.recoveryState('manual').canRestore, false);
	await h.place(first, await h.preview(first));
	assert.equal(h.recoveryState('manual').canRestore, false);
	await assert.rejects(h.restoreBaseline(first, false, 'manual'), /下次放置/);
	const latest = box(42);
	await h.place(latest, await h.preview(latest));
	assert.ok(h.recoveryState('manual').canRestore);
	assert.deepEqual(h.recoveryPreview('manual').after, saved.manual.segments);
	await h.restoreBaseline(latest, false, 'manual');
	assert.ok(h.recoveryState().canRestore);
	await assert.rejects(h.restoreBaseline(latest, false, 'manual'), /已恢复/);
	const x = async () => Math.max(...Object.values((await h.readOutline()).points).map(p => p.x));
	assert.ok(Math.abs(await x() - 31) < 1e-6);
	await h.restoreBaseline(latest);
	assert.ok(Math.abs(await x() - 27.94) < 1e-6);
	assert.ok(h.recoveryState('manual').canRestore);
	assert.deepEqual(h.checkpoints(), saved);
	assert.deepEqual(s.saved.sketch, latest);
	h.releaseBaseline();
	assert.deepEqual(h.checkpoints(), { initial: null, manual: null });
	assert.equal(h.recoveryPreview('manual'), null);
});

await test('External PCB changes invalidate a pending manual update and require another placement before either restore', async () => {
	const s = fixture();
	s.put('original', rectangle);
	const h = await openHost(s.api);
	await h.captureBaseline();
	const d = box();
	await h.place(d, await h.preview(d));
	const points = await h.commitCheckpoint(await h.previewCheckpoint());
	const pending = await h.previewCheckpoint();
	const [row] = s.db.values();
	row.path = [100, 100, 'L', 1250, 100, 1250, 600, 100, 600, 100, 100];
	await assert.rejects(h.commitCheckpoint(pending), /变化/);
	assert.deepEqual(h.checkpoints(), points);
	const changed = await h.commitCheckpoint(await h.previewCheckpoint());
	assert.deepEqual(changed.initial, points.initial);
	assert.notDeepEqual(changed.manual.segments, points.manual.segments);
	assert.equal(h.recoveryState().canRestore, false);
	assert.equal(h.recoveryState('manual').canRestore, false);
	await assert.rejects(h.restoreBaseline(d), /下次放置/);
	const newBoard = box(45);
	await h.place(newBoard, await h.preview(newBoard));
	await h.restoreBaseline(newBoard, false, 'manual');
	const got = await h.readOutline();
	assert.ok(Math.abs(Math.max(...Object.values(got.points).map(p => p.x)) - 31.75) < 1e-6);
	assert.ok(h.recoveryState().canRestore);
});

await test('An initially blank window can explicitly capture a newly loaded board without gaining an initial recovery point', async () => {
	const s = fixture();
	const h = await openHost(s.api);
	await h.captureBaseline();
	await assert.rejects(h.previewCheckpoint(), /没有板框/);
	s.put('external', rectangle);
	const saved = await h.commitCheckpoint(await h.previewCheckpoint());
	assert.equal(saved.initial, null);
	assert.ok(saved.manual);
	const d = box();
	await h.place(d, await h.preview(d));
	assert.equal(h.recoveryState().available, false);
	await h.restoreBaseline(d, false, 'manual');
	assert.equal(minimumY(await h.readOutline()), 2.54);
});

await test('Reference layers use complete paths, actual layers and Y-up coordinates without changing the board, backup or book', async () => {
	const s = fixture();
	s.put('outline', rectangle);
	s.put('top', rectangle, 'poly', 3);
	s.put('bottom', ['CIRCLE', 200, -300, 50], 'poly', 4);
	s.put('opening', [['R', 0, 100, 100, 100], ['CIRCLE', 40, 40, 12]], 'fill', 5);
	s.put('slot', ['CIRCLE', 100, 100, 10], 'fill', 12);
	s.put('copper', rectangle, 'fill', 1);
	Object.assign(s.put('mesh', rectangle, 'fill', 12), { fillMode: 1 });
	Object.assign(s.put('net', rectangle, 'fill', 12), { net: 'GND' });
	Object.assign(s.put('pour', rectangle, 'fill', 12), { type: 'Pour' });
	const h = await openHost(s.api);
	await h.captureBaseline();
	const original = h.checkpoints();
	const db = structuredClone(s.db);
	s.api.pcb_PrimitiveLine.getAll = async () => [{ primitiveId: 'line', layerId: 6, startX: 200, startY: 50, endX: 320, endY: 70 }];
	s.api.pcb_PrimitiveArc.getAll = async () => [{ primitiveId: 'arc', layer: 3, startX: 100, startY: 0, endX: 200, endY: 0, angle: 180 }];
	s.api.pcb_PrimitiveString = {
		getAll: async () => [{
			getState_PrimitiveId: () => 'label',
			getState_Layer: () => 4,
			getState_X: () => -130,
			getState_Y: () => 80,
			getState_Text: () => 'J1',
			getState_FontSize: () => 50,
			getState_Rotation: () => 90,
			getState_AlignMode: () => 5,
			getState_LineWidth: () => 6,
			getState_Mirror: () => true,
		}],
	};
	s.api.pcb_PrimitiveRegion = {
		getAll: async () => [
			{ primitiveId: 'constraint', type: 'Region', layer: 12, path: rectangle, ruleType: [9] },
			{ primitiveId: 'global', type: 'Region', layer: 12, path: rectangle, ruleType: [5, 2] },
			{ primitiveId: 'local', layer: 1, getState_ComplexPolygon: () => ({ getSource: () => rectangle }), getState_RuleType: () => [7] },
			{ primitiveId: 'inner', layer: 44, path: rectangle, ruleType: [6] },
			{ primitiveId: 'notRegion', layer: 1, path: rectangle, type: 'Fill', ruleType: [7] },
		],
	};
	const keys = ['silkTop', 'silkBottom', 'maskTop', 'maskBottom', 'cutout', 'keepout', 'cutout'];
	const result = await h.readLayers(keys);
	assert.deepEqual(result.warnings, []);
	assert.deepEqual(await h.readLayers(keys), result);
	const entities = Object.values(result.draft.entities);
	const entries = id => entities.filter(e => e.source === id);
	assert.deepEqual(new Set(entities.map(e => e.layer)), new Set([...keys, 'keepoutTop']));
	assert.deepEqual(new Set(entities.map(e => e.source)), new Set(['top', 'bottom', 'line', 'arc', 'opening', 'slot', 'label', 'global', 'local', 'inner']));
	assert.equal(entries('top').length, 4);
	assert.equal(entries('top')[0].p[0], entries('top')[3].p[1]);
	assert.equal(entries('opening').length, 5);
	assert.equal(entries('arc')[0].kind, 'arc');
	assert.equal(entries('line')[0].layer, 'maskBottom');
	assert.equal(entries('slot')[0].layer, 'cutout');
	assert.equal(result.draft.points[entries('bottom')[0].p[0]].y, -300 * 0.0254);
	assert.ok(entries('inner')[0].singleLayerKeepout);
	assert.equal(entries('inner')[0].pcbLayerId, 44);
	assert.equal(entries('local')[0].layer, 'keepoutTop');
	assert.deepEqual(entries('local')[0].ruleTypes, [7]);
	assert.equal(entries('global')[0].singleLayerKeepout, false);
	const [label] = entries('label');
	const text = textPlacement(result.draft, { e: label });
	assert.equal(label.text, 'J1');
	assert.equal(label.textStyle.align, 5);
	assert.equal(label.textStyle.lineWidth, 6 * 0.0254);
	assert.equal(text.angle, 90);
	assert.equal(text.height, 1.27);
	assert.ok(text.mirror);
	assert.deepEqual(text.a, xy(-130 * 0.0254, 80 * 0.0254));
	assert.deepEqual(h.checkpoints(), original);
	assert.deepEqual(s.db, db);
	assert.equal(s.saved, undefined);
	assert.deepEqual(h.sketch.entities, {});
});

await test('Reference reads skip managed duplicates and board cutouts, tolerate unsupported paths and reject document switches', async () => {
	const owned = [
		{ id: 'mine', kind: 'stroke', sheet: 'main' },
		{ id: 'theirs', kind: 'stroke', sheet: 's2' },
		{ id: 'bore', kind: 'cutout', sheet: 's2' },
	];
	const s = fixture({ version: 2, documentUuid: 'board', revision: 1, sketch: blank(), owned, cleanup: [] });
	for (const id of ['mine', 'theirs']) s.put(id, ['CIRCLE', 100, 100, 10], 'poly', 3);
	s.put('bore', ['CIRCLE', 200, 200, 15], 'fill', 12);
	s.put('broken', [[0, 0, 'L', 100, 100], [0, 0, 'L', 100]], 'fill', 3);
	s.api.pcb_PrimitivePolyline.getAll = async () => {
		throw new Error('Not implemented');
	};
	const h = await openHost(s.api);
	const keys = ['silkTop', 'cutout'];
	const { draft, warnings } = await h.readLayers(keys);
	assert.deepEqual(Object.values(draft.entities).map(e => e.source), ['theirs']);
	assert.deepEqual(Object.values((await h.readLayers(keys, 's2')).draft.entities).map(e => e.source), ['mine']);
	assert.equal(Object.keys(draft.points).length, 2);
	assert.match(warnings.join(' '), /文字/);
	assert.match(warnings.join(' '), /跳过 1/);
	await assert.rejects(h.readLayers(['board']), /未知/);
	assert.deepEqual((await h.readLayers([])).draft, blank());
	s.doc.uuid = 'other';
	await assert.rejects(h.readLayers(keys), /切换/);
});

await test('已放置的草图清空后重新读取，同页缺失的图层可重新绑定，未勾选的图层也不会被清理', async () => {
	const s = fixture();
	const d = box();
	for (const [index, layer] of ['silkTop', 'cutout', 'maskBottom'].entries()) {
		d.drawLayer = layer;
		drawEntity(d, 'circle', 0, [xy(5 + 6 * index, 6), xy(6 + 6 * index, 6)]);
	}
	const h = await openHost(s.api);
	await h.place(d, await h.preview(d));
	const original = structuredClone(s.db);
	const keys = ['silkTop', 'cutout'];
	for (const kind of ['Polyline', 'Fill'])
		s.api[`pcb_Primitive${kind}`].modify = async () => assert.fail('未编辑图元不得修改');
	assert.equal(Object.keys((await h.readLayers(keys)).draft.entities).length, 0);
	const cleared = blank();
	await h.save(cleared);
	for (const session of [h, await openHost(s.api)]) {
		const current = replaceBoardGeometry(cleared, await session.readOutline());
		const { draft } = await session.readLayers(keys, 'main', keys);
		assert.deepEqual(draft.pcbEdits?.map(e => e.key).sort(), ['cutout', 'silkTop']);
		assert.ok(importPCBEdits(current, draft, keys, true));
		const preview = await session.preview(current);
		assert.equal(preview.updates?.length ?? 0, 0);
		if (session !== h)
			await session.place(current, preview);
		assert.deepEqual(s.db, original);
	}
	// 撤销读取回到放置前的本地草图，原件必须继续按同一编号匹配。
	const undo = await openHost(s.api);
	await undo.place(d, await undo.preview(d));
	assert.deepEqual(s.db, original);
});

await test('重新打开仅剩板框的草稿，读取受管文字并仅原位更新一次，原件保留 ID', async () => {
	const { s, label, writes } = editableBoard();
	const row = label('L');
	const saved = {
		version: 2,
		documentUuid: 'board',
		revision: 1,
		sketch: box(),
		cleanup: [],
		owned: [{ id: 'L', kind: 'text', layer: 4, sheet: 'main', source: ['TEXT', -130, 80, 'L', 50, 90, true] }],
	};
	s.api.sys_Storage.getExtensionUserConfig = () => structuredClone(saved);
	s.api.sys_Storage.setExtensionUserConfig = async (_, value) => {
		Object.assign(saved, structuredClone(value));
		return true;
	};
	const h = await openHost(s.api);
	const keys = ['silkBottom'];
	const { draft } = await h.readLayers(keys, 'main', keys);
	assert.equal(draft.pcbEdits?.length, 1);
	const d = blank();
	importPCBEdits(d, draft, keys, true);
	const id = Object.values(d.entities)[0].p[0];
	d.points[id].x += 2.54;
	await h.place(d, await h.preview(d));
	await h.place(d, await h.preview(d));
	assert.equal(writes.length, 1);
	assert.equal(writes[0].id, 'L');
	assert.equal(s.db.get('L'), row);
	assert.equal(row.x, -30);
	assert.equal(saved.owned[0].source[1], -30);

	// 原位接管后列表漏项，仍能按编号读取最新坐标，不能用旧草稿伪造已删除的文字。
	s.api.pcb_PrimitiveString.getAll = async () => [];
	const reopened = await openHost(s.api);
	const read = () => reopened.readLayers(keys, 'main', keys);
	const latest = (await read()).draft;
	assert.equal(latest.pcbEdits[0].original[1], -30);
	row.locked = true;
	const locked = await read();
	assert.equal(locked.draft.pcbEdits?.length ?? 0, 0);
	assert.equal(Object.values(locked.draft.entities)[0].text, 'L');
	assert.match(locked.warnings.join(' '), /锁定/);
	s.db.delete('L');
	assert.deepEqual((await read()).draft.entities, {});
	assert.equal(writes.length, 1);
});

// 每次调用 SDK 都会返回新快照，只有 modify(id, patch) 能修改原始图元。
function editableBoard() {
	const s = fixture();
	const writes = [];
	s.api.pcb_MathPolygon.createComplexPolygon = s.api.pcb_MathPolygon.createPolygon;
	for (const kind of ['Line', 'Arc', 'Polyline', 'Fill', 'Region', 'String']) {
		s.api[`pcb_Primitive${kind}`] = {
			getAll: async () => structuredClone([...s.db.values()].filter(row => row.kind === kind)),
			get: async (id) => {
				s.requests.push(id);
				return structuredClone(s.db.get(id));
			},
			modify: async (id, patch) => {
				const row = s.db.get(id);
				assert.equal(row.kind, kind);
				assert.ok(s.requests.includes(id));
				const { polygon, complexPolygon, ...fields } = patch;
				if (polygon || complexPolygon)
					fields.path = (polygon || complexPolygon).getSource();
				writes.push({ id, fields, reads: s.requests.length });
				return structuredClone(Object.assign(row, fields));
			},
			create: async () => assert.fail('unexpected create'),
			delete: async () => assert.fail('unexpected delete'),
		};
	}
	const label = id => Object.assign(s.put(id, [], 'String', 4), {
		text: id,
		x: -130,
		y: 80,
		fontSize: 50,
		rotation: 90,
		mirror: true,
		alignMode: 5,
		fontFamily: 'Arial',
		lineWidth: 7,
	});
	return { s, writes, label };
}

await test('新导入的原位图元不绑定同层旧草图、只读图元或其它图层', async () => {
	const { s, writes } = editableBoard();
	for (const [id, r, layer] of [['a', 30, 3], ['b', 40, 3], ['c', 50, 4]]) {
		s.put(id, ['CIRCLE', 200, 100, r], 'Polyline', layer);
	}
	Object.assign(s.put('locked', ['CIRCLE', 200, 100, 60], 'Polyline', 3), { primitiveLock: true });
	const keys = ['silkTop', 'silkBottom'];
	const h = await openHost(s.api);
	const { draft } = await h.readLayers(keys, 'main', keys);
	const old = blank();
	old.drawLayer = 'silkTop';
	const [oldId] = drawEntity(old, 'circle', 0, [xy(5.08, 2.54), xy(6.08, 2.54)]);
	const d = structuredClone(old);
	importPCBEdits(d, draft, keys);
	const ids = Object.keys(d.entities).filter(id => !old.entities[id]);
	assert.equal(ids.length, 3);
	assert.equal(inferPCBRelations(d, ids, native), 1);
	assert.equal(d.constraints[0].type, 'concentric');
	assert.deepEqual(d.constraints[0].refs.map(id => d.entities[id].source).sort(), ['a', 'b']);
	assert.deepEqual(d.entities[oldId], old.entities[oldId]);
	assert.deepEqual(writes, []);
});

await test('原位导入同向双半圆为真圆，按实际层关联同心，回写保留原路径、孔环、ID 与规则', async () => {
	const { s, writes } = editableBoard();
	const ring = [[200, 100, 'ARC', -180, 0, 100, 'ARC', -180, 200, 100], [140, 100, 'ARC', 180, 60, 100, 'ARC', 180, 140, 100]];
	for (const layer of [12, 15, 16])
		Object.assign(s.put(`ring-${layer}`, ring, 'Region', layer), { ruleType: [5, 7] });
	s.put('mask', ['CIRCLE', 100, 100, 12], 'Fill', 5);
	const h = await openHost(s.api);
	const keys = ['maskTop', 'keepout'];
	const { draft, warnings } = await h.readLayers(keys, 'main', keys);
	assert.deepEqual(warnings, []);
	const d = blank();
	importPCBEdits(d, draft, keys);
	assert.equal(Object.keys(d.entities).length, 7);
	assert.ok(Object.values(d.entities).every(e => e.kind === 'circle'));
	assert.equal(inferPCBRelations(d, Object.keys(d.entities), native), 3);
	for (const c of d.constraints) {
		assert.equal(c.type, 'concentric');
		assert.equal(new Set(c.refs.map(id => d.entities[id].pcbLayerId)).size, 1);
	}
	assert.equal(solve(d).dof, 15);
	const place = async () => h.place(d, await h.preview(d), d);
	assert.equal((await place()).updated, 0);
	assert.deepEqual(writes, []);
	const edit = d.pcbEdits.find(e => e.id === 'ring-15');
	for (const id of edit.members)
		d.points[d.entities[id].p[0]].x += 2.54;
	solve(d);
	assert.equal((await place()).updated, 1);
	assert.deepEqual(writes.map(w => w.id), ['ring-15']);
	assert.deepEqual(s.db.get('ring-15').path, [[300, 100, 'ARC', -180, 100, 100, 'ARC', -180, 300, 100], [240, 100, 'ARC', 180, 160, 100, 'ARC', 180, 240, 100]]);
	assert.deepEqual(s.db.get('ring-15').ruleType, [5, 7]);
	assert.equal((await place()).updated, 0);
});

await test('顶层、底层、多层禁止区域按实际层创建，同图案重复放置不复制，跨草图读取保留层别', async () => {
	const { s } = editableBoard();
	const scopes = ['keepoutTop', 'keepoutBottom', 'keepout'];
	let serial = 0;
	s.api.pcb_PrimitiveRegion.create = async (layer, polygon, ruleType) => {
		assert.deepEqual(ruleType, [2, 5, 6, 7, 8]);
		return Object.assign(s.put(`区域-${++serial}`, polygon.getSource(), 'Region', layer), { ruleType });
	};
	s.api.pcb_PrimitiveRegion.delete = async id => s.db.delete(id);
	const h = await openHost(s.api);
	const d = blank();
	for (const key of scopes) {
		d.drawLayer = key;
		drawEntity(d, 'circle', 0, [xy(8, 7), xy(9, 7)]);
	}
	for (let i = 0; i < 2; i++)
		await h.place(d, await h.preview(d), d);
	assert.deepEqual([...s.db.values()].map(row => row.layer), [1, 2, 12]);
	assert.deepEqual(s.saved.owned.map(row => row.layer), [1, 2, 12]);
	assert.equal(Object.keys((await h.readLayers(['keepout'])).draft.entities).length, 0);
	const { draft, warnings } = await h.readLayers(['keepout'], 'other');
	assert.deepEqual(warnings, []);
	assert.deepEqual(Object.values(draft.entities).map(e => e.layer), scopes);
	assert.equal(serial, 3);
	// 用户将同一个草图圆从多层改到顶层，即使几何未变也需要替换。
	const single = blank();
	single.drawLayer = 'keepout';
	drawEntity(single, 'circle', 0, [xy(8, 7), xy(9, 7)]);
	await h.place(single, await h.preview(single), single);
	assert.deepEqual([...s.db.values()].map(row => row.layer), [12]);
	Object.values(single.entities)[0].layer = 'keepoutTop';
	await h.place(single, await h.preview(single), single);
	assert.deepEqual([...s.db.values()].map(row => row.layer), [1]);
	assert.equal(serial, 4);
});

await test('原位禁止区域共用读取权限，旧草图重开后仍保留原始层号、图元编号与规则', async () => {
	const { s, writes } = editableBoard();
	const keys = ['keepout'];
	const ids = [1, 2, 12, 15, 44];
	const scopes = ['keepoutTop', 'keepoutBottom', 'keepout', 'keepout', 'keepout'];
	for (const layer of ids)
		Object.assign(s.put(`区域-${layer}`, rectangle, 'Region', layer), { ruleType: [5, 7] });
	const h = await openHost(s.api);
	const { draft, warnings } = await h.readLayers(keys, 'main', keys);
	assert.deepEqual(warnings, []);
	const d = blank();
	assert.equal(importPCBEdits(d, draft, keys), true);
	assert.equal(importPCBEdits(d, draft, keys), false);
	assert.equal(importPCBEdits(d, draft, keys, true), true);
	assert.deepEqual(d.pcbEdits.map(e => e.key), scopes);
	for (const edit of d.pcbEdits) {
		edit.key = 'keepout';
		for (const id of edit.members)
			d.entities[id].layer = 'keepout';
	}
	await h.save(d);
	const reopened = await openHost(s.api);
	const doc = reopened.sketch;
	assert.deepEqual(doc.pcbEdits.map(e => e.key), scopes);
	assert.deepEqual(doc.pcbEdits.map(e => e.layer), ids);
	for (const edit of doc.pcbEdits) {
		for (const id of edit.members) {
			assert.equal(doc.entities[id].layer, edit.key);
			assert.equal(doc.entities[id].pcbLayerId, edit.layer);
		}
	}
	for (const p of Object.values(doc.points)) {
		if (p !== doc.points.O)
			p.x += 2.54;
	}
	reopened.setEditableLayers([]);
	await assert.rejects(reopened.preview(doc), /未开启原位编辑/);
	reopened.setEditableLayers(keys);
	const plan = await reopened.preview(doc);
	assert.deepEqual(plan.updates.map(r => r.layer), scopes);
	assert.deepEqual(plan.updates.map(r => r.pcbLayerId), [undefined, undefined, undefined, 15, 44]);
	assert.equal((await reopened.place(doc, plan, doc)).updated, ids.length);
	assert.deepEqual(writes.map(w => w.id), ids.map(id => `区域-${id}`));
	for (const row of s.db.values()) {
		assert.equal(row.primitiveId, `区域-${row.layer}`);
		assert.deepEqual(row.ruleType, [5, 7]);
		assert.ok(Math.abs(row.path[0] - 200) < 1e-6);
	}
});

await test('In-place edits retain native IDs, path types, text styling and single-layer rules through repeat placement and undo', async () => {
	const { s, writes, label } = editableBoard();
	label('J1');
	Object.assign(s.put('line', [], 'Line', 3), { startX: 10, startY: 20, endX: 30, endY: 40, lineWidth: 6 });
	Object.assign(s.put('arc', [], 'Arc', 3), { startX: 100, startY: 0, endX: 200, endY: 0, arcAngle: 180 });
	s.put('path', [0, 0, 'L', 100, 50, 'ARC', 90, 200, 50], 'Polyline', 3);
	s.put('mask', [['R', 0, 100, 100, 100], ['CIRCLE', 40, 40, 12]], 'Fill', 5);
	s.put('slot', ['CIRCLE', 100, 100, 10], 'Fill', 12);
	Object.assign(s.put('limit', rectangle, 'Region', 1), { ruleType: [5, 7] });
	const original = structuredClone(s.db);
	const h = await openHost(s.api);
	const keys = ['silkBottom', 'silkTop', 'maskTop', 'cutout', 'keepout'];
	const { draft, warnings } = await h.readLayers(keys, 'main', keys);
	assert.deepEqual(warnings, []);
	assert.deepEqual(new Set(draft.pcbEdits.map(r => r.id)), new Set(original.keys()));
	const undo = structuredClone(draft);
	const place = async d => h.place(d, await h.preview(d), d);
	assert.equal((await place(draft)).updated, 0);
	for (const p of Object.values(draft.points)) {
		if (p === draft.points.O)
			continue;
		p.x += 2.54;
		p.y -= 1.27;
	}
	const plan = await h.preview(draft);
	assert.deepEqual(new Set(plan.updates.map(r => r.id)), new Set(original.keys()));
	for (const view of plan.editPreview) {
		assert.equal(view.text[0].value, 'J1');
		assert.equal(view.text[0].rotation, 90);
		assert.equal(view.text[0].height, 50);
	}
	assert.deepEqual(s.db, original);
	assert.equal((await h.place(draft, plan, draft)).updated, original.size);
	assert.equal(writes.length, original.size);
	for (const { id, reads } of writes)
		assert.ok(s.requests.slice(reads).includes(id), `missing readback for ${id}`);
	const rounded = values => values.map(v => typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);
	const fields = id => writes.find(w => w.id === id).fields;
	assert.deepEqual(Object.keys(fields('J1')).sort(), ['x', 'y']);
	assert.deepEqual(rounded([fields('J1').x, fields('J1').y]), [-30, 30]);
	assert.deepEqual(rounded([s.db.get('line').startX, s.db.get('line').endY]), [110, -10]);
	assert.deepEqual(rounded([s.db.get('arc').endX, s.db.get('arc').startY, s.db.get('arc').arcAngle]), [300, -50, 180]);
	assert.deepEqual(rounded(fields('path').path), [100, -50, 'L', 200, 0, 'ARC', 90, 300, 0]);
	assert.deepEqual(fields('mask').path.map(rounded), [['R', 100, 50, 100, 100], ['CIRCLE', 140, -10, 12]]);
	assert.deepEqual(rounded(fields('slot').path), ['CIRCLE', 200, 50, 10]);
	assert.deepEqual(rounded(fields('limit').path.slice(0, 2)), [200, 50]);
	assert.equal(s.db.get('limit').layer, 1);
	assert.deepEqual(s.db.get('limit').ruleType, [5, 7]);
	assert.deepEqual(s.saved.owned, []);
	assert.equal((await place(draft)).updated, 0);
	assert.equal(writes.length, original.size);
	assert.equal((await place(undo)).updated, original.size);
	assert.deepEqual(s.db, original);
});

await test('Locked originals stay read-only and a change or deletion after preview cancels in-place placement', async () => {
	const { s, writes, label } = editableBoard();
	const row = label('J1');
	row.locked = true;
	const h = await openHost(s.api);
	const read = () => h.readLayers(['silkBottom'], 'main', ['silkBottom']);
	const locked = await read();
	assert.match(locked.warnings.join(' '), /J1.*锁定/);
	assert.equal(locked.draft.pcbEdits?.length ?? 0, 0);
	assert.equal(Object.values(locked.draft.entities)[0].text, 'J1');
	row.locked = false;
	const { draft } = await read();
	const [text] = Object.values(draft.entities);
	text.text = 'J2';
	const plan = await h.preview(draft);
	row.locked = true;
	await assert.rejects(h.place(draft, plan, draft), /J1.*锁定/);
	row.locked = false;
	row.x += 1;
	await assert.rejects(h.place(draft, plan, draft), /J1.*外部修改/);
	s.db.delete('J1');
	await assert.rejects(h.place(draft, plan, draft), /J1.*删除/);
	assert.deepEqual(writes, []);
	assert.equal(s.db.size, 0);
});

await test('A second modify with unchanged readback rolls back the first original and allows retry', async () => {
	const { s, writes, label } = editableBoard();
	label('J1');
	label('J2');
	const original = structuredClone(s.db);
	const h = await openHost(s.api);
	const { draft } = await h.readLayers(['silkBottom'], 'main', ['silkBottom']);
	for (const text of Object.values(draft.entities)) draft.points[text.p[0]].y += 2.54;
	const sdk = s.api.pcb_PrimitiveString;
	const modify = sdk.modify;
	sdk.modify = async (id, patch) => id === 'J2' ? { primitiveId: id } : modify(id, patch);
	await assert.rejects(h.place(draft, await h.preview(draft), draft), /J2.*回读/);
	assert.deepEqual(writes.map(w => w.id), ['J1', 'J1']);
	assert.deepEqual(s.db, original);
	sdk.modify = modify;
	assert.equal((await h.place(draft, await h.preview(draft), draft)).updated, 2);
	assert.equal(s.db.size, 2);
});

await test('100 mixed-side labels: failed readback at #73 rolls back all 72 changes, retry writes once per original', async () => {
	const { s, writes, label } = editableBoard();
	for (let i = 0; i < 100; i++) {
		const row = label(`REF-${i + 1}`);
		row.layer = i % 2 ? 4 : 3;
		row.mirror = row.layer === 4;
		row.x = i * 100;
	}
	const original = structuredClone(s.db);
	const h = await openHost(s.api);
	const layers = ['silkTop', 'silkBottom'];
	h.setEditableLayers(layers);
	const { draft, warnings } = await h.readLayers(layers, 'main', layers);
	assert.deepEqual(warnings, []);
	for (const e of Object.values(draft.entities))
		e.text = `NEW-${e.text}`;
	const plan = await h.preview(draft);
	const ids = plan.updates.map(change => change.id);
	assert.equal(ids.length, 100);
	assert.deepEqual(new Set(ids), new Set(original.keys()));
	assert.deepEqual(writes, []);
	const sdk = s.api.pcb_PrimitiveString;
	const modify = sdk.modify;
	const attempts = [];
	sdk.modify = async (id, patch) => {
		attempts.push(id);
		if (attempts.length === 73)
			return { primitiveId: id }; // 模拟返回成功但实际未保存修改的情况。
		return modify(id, patch);
	};
	await assert.rejects(h.place(draft, plan, draft), error => error.message.includes(ids[72]) && /回读/.test(error.message));
	const rollback = ids.slice(0, 72).reverse();
	assert.deepEqual(attempts, [...ids.slice(0, 73), ...rollback]);
	assert.deepEqual(writes.map(w => w.id), [...ids.slice(0, 72), ...rollback]);
	assert.deepEqual(s.db, original);
	assert.equal(h.revision, 0);
	sdk.modify = modify;
	writes.length = 0;
	assert.equal((await h.place(draft, await h.preview(draft), draft)).updated, 100);
	assert.deepEqual(writes.map(w => w.id), ids);
	assert.equal(s.db.size, 100);
	for (const [id, row] of original)
		assert.deepEqual(s.db.get(id), { ...row, text: `NEW-${id}` });
	assert.deepEqual(s.saved.owned, []);
	assert.deepEqual(s.saved.cleanup, []);
	const repeat = await h.preview(draft);
	assert.equal((repeat.updates || []).length, 0);
	assert.equal((await h.place(draft, repeat, draft)).updated, 0);
	assert.equal(writes.length, 100);
});

await test('A PCB switch, layer permission downgrade or changed proposal cancels the entire approved edit before the first write', async () => {
	const { s, writes, label } = editableBoard();
	label('front').layer = 3;
	label('back');
	const original = structuredClone(s.db);
	const h = await openHost(s.api);
	const layers = ['silkTop', 'silkBottom'];
	h.setEditableLayers(layers);
	const { draft } = await h.readLayers(layers, 'main', layers);
	for (const e of Object.values(draft.entities))
		e.text += ' revised';
	const plan = await h.preview(draft);
	assert.equal(plan.updates.length, 2);
	s.doc.uuid = 'other';
	await assert.rejects(h.place(draft, plan, draft), /切换/);
	s.doc.uuid = 'board';
	h.setEditableLayers(['silkTop']);
	await assert.rejects(h.place(draft, plan, draft), /未开启原位编辑/);
	h.setEditableLayers(layers);
	Object.values(draft.entities)[1].text += ' again';
	await assert.rejects(h.place(draft, plan, draft), /重新预览/);
	assert.deepEqual(s.db, original);
	assert.deepEqual(writes, []);
	assert.equal(h.revision, 0);
});
