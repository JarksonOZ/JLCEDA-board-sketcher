import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawEntity, erase } from '../iframe/src/commands.js';
import { blank, xy } from '../iframe/src/geometry.js';
import { openHost } from '../iframe/src/host.js';
import { addSheet } from '../iframe/src/sheets.js';

// The 4.1.128 list can contain only a prefix of a polygon. Only get(id)
// returns the complete perimeter. All mutations in these tests are in memory.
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
			create: async (_, layer, polygon) => put(`created-${++seq}`, polygon.getSource(), kind, layer),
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
