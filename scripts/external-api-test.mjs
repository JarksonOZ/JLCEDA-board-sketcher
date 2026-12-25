import assert from 'node:assert/strict';
import process from 'node:process';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import { attachTransport, externalNamespace } from '../iframe/src/automation-transport.js';
import { createAutomation } from '../iframe/src/automation.js';
import { blank, entity, point, xy } from '../iframe/src/geometry.js';

// 将模拟的私有消息总线独立封装，方便浏览器加载本地 .eext 后
// 通过同一条总线测试两个入口。
export function mockApi() {
	const listeners = new Map();
	const methods = Object.create(null);
	return {
		methods,
		listeners,
		sys_MessageBus: {
			subscribe(topic, cb) {
				if (!listeners.has(topic))
					listeners.set(topic, new Set());
				const subscribers = listeners.get(topic);
				subscribers.add(cb);
				return {
					cancel() {
						subscribers.delete(cb);
						if (subscribers.size === 0)
							listeners.delete(topic);
					},
				};
			},
			publish(topic, data) {
				for (const fn of listeners.get(topic) || [])
					fn(structuredClone(data));
			},
		},
		sys_ExternalApi: {
			register(namespace, method, fn) {
				if (namespace !== 'boardSketcher_d6f3c56d' || methods[method])
					throw new Error('Unexpected registration');
				methods[method] = fn;
			},
			unregister(namespace, method) {
				return delete methods[method];
			},
		},
	};
}

async function run() {
	const source = await build({
		entryPoints: ['src/index.ts'],
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		globalName: 'edaEsbuildExportName',
	});
	function load(eda, timer = setTimeout) {
		return vm.runInNewContext(`${source.outputFiles[0].text}\nedaEsbuildExportName`, { eda, clearTimeout, setTimeout: timer });
	}
	await test('activation and menu retries register one complete group or none', async () => {
		const api = mockApi();
		let menuCalls = 0;
		api.pcb_RightClickMenu = { insertMenuItem: async () => ++menuCalls === 1 };
		api.dmt_SelectControl = { getCurrentDocumentInfo: async () => ({ documentType: 3 }) };
		api.sys_IFrame = { openIFrame: async () => true };
		const original = api.sys_ExternalApi.register;
		api.sys_ExternalApi.register = (ns, method, ...rest) => {
			if (method === 'preview')
				throw new Error('Unsupported registration');
			original(ns, method, ...rest);
		};
		const plugin = load(api);
		await plugin.activate();
		assert.deepEqual(Object.keys(api.methods), []);
		api.sys_ExternalApi.register = original;
		await plugin.openBoardSketcher();
		await plugin.activate();
		assert.equal(menuCalls, 1);
		assert.deepEqual(Object.keys(api.methods).sort(), ['getCapabilities', 'getContext', 'getPreview', 'getSketch', 'getStatus', 'placePCB', 'preview', 'requestReview', 'restorePCB']);
		const other = mockApi();
		other.sys_Help = { help: async () => ({ external: { [externalNamespace]: { preview: 'Existing' } } }) };
		await load(other).activate();
		assert.deepEqual(Object.keys(other.methods), []);
		assert.equal(attachTransport({}, 'unused', () => true, () => {}), null);
		await load({}).activate();
	});
	await test('discover transform fields, preview a selected object and query the request without editing the source', async () => {
		const api = mockApi();
		const docs = {};
		const register = api.sys_ExternalApi.register;
		api.sys_ExternalApi.register = (ns, method, fn, detail) => {
			docs[method] = detail;
			register(ns, method, fn);
		};
		await load(api).activate();
		assert.match(docs.preview.params[0].description, /rotate.*scale.*entityIds.*center.*angle.*factor.*copies.*keepRelations/);
		assert.match(docs.getCapabilities.params[0].description, /help/);
		for (const method of Object.keys(api.methods)) {
			assert.ok(docs[method].title && docs[method].returns.description);
			assert.ok(docs[method].example.includes(`external.${externalNamespace}.${method}`));
		}
		const d = blank();
		const id = entity(d, 'circle', [point(d, xy(10, 0))], { r: 2 });
		const session = createAutomation({ book: () => d, busy: () => false, selection: () => [id], solve: () => ({}) });
		const indicator = { setAttribute() {}, firstElementChild: { classList: { toggle() {} } } };
		const old = globalThis.document;
		globalThis.document = { getElementById: name => name === 'externalStatus' ? indicator : null };
		try {
			session.start(api, { projectId: 'test', documentId: 'pcb', checkTarget: async () => {} });
			session.configure({ ...session.access, enabled: true, scope: 'selection' });
			assert.deepEqual((await api.methods.getCapabilities()).operationParameters, {});
			session.configure({ ...session.access, preview: true });
			const caps = await api.methods.getCapabilities();
			assert.ok(caps.operations.includes('rotate') && caps.operations.includes('scale'));
			assert.ok(caps.operationParameters.rotate.angle && caps.operationParameters.scale.factor);
			assert.equal(caps.limits.maxTransformCopies, 50);
			const { target, revision } = await api.methods.getContext();
			const requestId = 'spin';
			const operation = { op: 'rotate', entityIds: [id], center: xy(0, 0), angle: 90 };
			const request = { target, baseRevision: revision, requestId, unit: 'mm', operations: [operation] };
			const preview = await api.methods.preview(request);
			assert.equal(preview.status, 'previewed');
			const status = await api.methods.getStatus({ requestId });
			assert.equal(status.transforms[0].angle, 90);
			assert.equal(status.canPlace, false);
			const view = await api.methods.getPreview({ previewId: preview.previewId });
			assert.ok(Math.abs(view.sketch.entities[0].points[0].y - 10) < 1e-6);
			const invalid = await api.methods.preview({ ...request, requestId: 'copy', operations: [{ ...operation, copies: 1 }] });
			assert.equal(invalid.code, 'PERMISSION_DENIED');
			assert.equal(invalid.path, 'operations[0].copies');
			assert.deepEqual(d.points[d.entities[id].p[0]], xy(10, 0));
		}
		finally {
			session.close();
			if (old === undefined)
				delete globalThis.document;
			else
				globalThis.document = old;
		}
	});
	await test('on-demand help follows live permissions and leaves the current preview untouched', async () => {
		const api = mockApi();
		// 只跳过这条模拟总线的服务发现延迟，请求仍使用实际超时时间。
		await load(api, (fn, ms) => setTimeout(fn, ms === 150 ? 0 : ms)).activate();
		const m = api.methods;
		const book = blank();
		const session = createAutomation({ book: () => book, busy: () => false, selection: () => [], solve: () => ({}) });
		const indicator = { setAttribute() {}, firstElementChild: { classList: { toggle() {} } } };
		const old = globalThis.document;
		globalThis.document = { getElementById: name => name === 'externalStatus' ? indicator : null };
		try {
			session.start(api, { projectId: 'test', documentId: 'pcb', checkTarget: async () => {}, recoveryState: () => ({ canRestore: false }) });
			const { workspaceId } = session;
			const help = name => m.getCapabilities({ workspaceId, help: name });
			async function configure(access) {
				session.configure({ ...session.access, ...access });
				const caps = await m.getCapabilities({ workspaceId });
				assert.equal(caps.ok, true);
				assert.deepEqual(new Set(caps.methods), new Set(Object.keys(m)));
				assert.ok(typeof caps.help === 'string' && caps.help.length);
				assert.equal(caps.detail, undefined);
				assert.deepEqual(new Set(Object.keys(caps.operationParameters)), new Set(caps.operations));
				for (const op of caps.operations)
					assert.ok(Object.keys(caps.operationParameters[op]).length, op);
				return caps.operations;
			}
			assert.deepEqual(await configure({ enabled: true }), []);
			assert.equal((await help('rotate')).code, 'PERMISSION_DENIED');
			const selection = await configure({ preview: true, scope: 'selection' });
			assert.deepEqual(selection.sort(), ['fillet', 'rotate', 'scale', 'setDimension']);
			assert.equal((await help('createSheet')).code, 'PERMISSION_DENIED');
			const board = await configure({ scope: 'board', dimensions: false });
			assert.ok(board.includes('createSheet') && !board.includes('text') && !board.includes('setDimension'));
			assert.deepEqual(Object.keys((await help('circle')).layers).sort(), ['board', 'cutout']);
			for (const op of ['text', 'setDimension'])
				assert.equal((await help(op)).code, 'PERMISSION_DENIED');

			const all = await configure({ scope: 'all', dimensions: true });
			assert.equal(all.length, 16);
			const { layers } = await help('circle');
			assert.match(layers.keepoutTop, /顶层/);
			assert.match(layers.keepoutBottom, /底层/);
			assert.match(layers.keepout, /多层/);
			const { target, revision } = await m.getContext({ workspaceId });
			const preview = await m.preview({
				target,
				baseRevision: revision,
				requestId: 'help-test',
				unit: 'mm',
				operations: [{ op: 'rectangle', x: 0, y: 0, width: 30, height: 20 }],
			});
			assert.equal(preview.status, 'previewed');
			for (const name of [...Object.keys(m), ...all]) {
				const { ok, detail, operationParameters } = await help(name);
				assert.equal(operationParameters, undefined);
				assert.ok(ok && detail.title && detail.params, name);
				assert.ok(Array.isArray(detail.required) && Array.isArray(detail.optional), name);
				assert.ok(detail.required.every(key => !detail.optional.includes(key)), name);
				assert.deepEqual(new Set([...detail.required, ...detail.optional]), new Set(Object.keys(detail.params)), name);
				if (Object.hasOwn(m, name)) {
					assert.ok(detail.optional.includes('workspaceId') && detail.returns, name);
					assert.ok(detail.example.input && detail.example.output.ok, name);
					assert.ok(detail.required.every(key => Object.hasOwn(detail.example.input, key)), name);
				}
				else {
					assert.ok(detail.required.includes('op'), name);
					assert.equal(detail.optional.includes('id'), name !== 'createSheet', name);
					const op = detail.example.find(step => step.op === name);
					assert.ok(op && detail.required.every(key => Object.hasOwn(op, key)), name);
					if (name === 'slot') {
						assert.ok(detail.required.includes('length') && detail.required.includes('width'));
						assert.ok(detail.optional.includes('angle'));
					}
				}
			}
			for (const bad of ['unknown', '__proto__', 'constructor', 'toString', '', null, 1, ['slot'], { op: 'slot' }]) {
				const error = await help(bad);
				assert.equal(error.code, 'INVALID_PARAMETERS');
				assert.equal(error.field, 'help');
				assert.match(error.hint, /methods.*operations/);
			}
			assert.equal((await m.getCapabilities({ workspaceId, help: 'slot', extra: 1 })).code, 'INVALID_PARAMETERS');
			assert.equal((await m.getContext({ workspaceId })).revision, revision);
			assert.equal((await m.getPreview({ workspaceId, previewId: preview.previewId })).status, 'previewed');
			assert.deepEqual(Object.keys(book.entities), []);
			const { example } = (await help('createSheet')).detail;
			const page = await m.preview({ target, baseRevision: revision, requestId: 'help-sheet', unit: 'mm', operations: example });
			assert.equal(page.status, 'previewed');
			assert.equal(page.createdSheet, example[0].name);
			assert.deepEqual(Object.keys(book.entities), []);
		}
		finally {
			session.close();
			if (old === undefined)
				delete globalThis.document;
			else
				globalThis.document = old;
		}
	});
	await test('automatic sketch approval is opt-in, revocable and independent of saved PCB placement', async () => {
		const api = mockApi();
		await load(api).activate();
		const m = api.methods;
		let book = blank();
		let saved = true;
		let writes = 0;
		let dialogs = 0;
		let busy = false;
		let preflight = async () => ({});
		const session = createAutomation({
			book: () => book,
			selection: () => [],
			busy: () => busy,
			saved: () => saved,
			solve: () => ({}),
			commit({ candidate }) {
				book = candidate;
				saved = false;
				session.changed();
			},
			async place() {
				writes++;
				return { total: 2, holes: 1, updated: 0 };
			},
		});
		const node = {
			setAttribute() {},
			append() {},
			prepend() {},
			close() {},
			remove() {},
			querySelector() { return this; },
			showModal() { dialogs++; },
		};
		const controls = { externalStatus: { ...node, firstElementChild: { classList: { toggle() {} } } }, acceptAi: {}, rejectAi: {} };
		const old = globalThis.document;
		globalThis.document = { getElementById: id => controls[id], createElement: () => ({ ...node }), createElementNS: () => ({ ...node }), body: node };
		try {
			session.start(api, {
				projectId: 'test',
				documentId: 'pcb',
				checkTarget: async () => {},
				recoveryState: () => ({ canRestore: false }),
				hasPendingCleanup: () => false,
				preview: () => preflight(),
			});
			const outline = { op: 'rectangle', x: 0, y: 0, width: 30, height: 20 };
			async function preview(requestId, op = outline) {
				const { target, revision } = await m.getContext();
				const result = await m.preview({ requestId, target, baseRevision: revision, unit: 'mm', operations: [op] });
				assert.equal(result.status, 'previewed');
				return { previewId: result.previewId };
			}
			const place = ({ target, acceptedRevision, requestId, previewId }) =>
				m.placePCB({ target, baseRevision: acceptedRevision, requestId, previewId });
			session.configure({ ...session.access, enabled: true, scope: 'all', preview: true, place: true });
			assert.equal((await m.getCapabilities()).permissions.autoApply, false);
			const manual = await preview('manual');
			assert.equal((await m.requestReview({ ...manual, autoApply: true })).code, 'INVALID_PARAMETERS');
			assert.equal((await m.requestReview(manual)).status, 'awaitingReview');
			assert.equal(dialogs, 1);
			await controls.rejectAi.onclick();
			assert.equal((await m.getStatus({ requestId: 'manual' })).status, 'rejected');

			session.configure({ ...session.access, autoApply: true, place: false });
			assert.equal((await m.getCapabilities()).permissions.autoApply, true);
			const stale = await preview('stale');
			session.changed();
			assert.equal((await m.requestReview(stale)).code, 'STALE_REVISION');
			const draft = await preview('draft');
			assert.equal(Object.keys(book.entities).length, 0);
			assert.equal((await m.requestReview(draft)).status, 'accepted');
			assert.equal(Object.keys(book.entities).length, 4);
			const accepted = await m.getStatus({ requestId: 'draft' });
			assert.equal(accepted.canPlace, false);
			assert.equal((await place(accepted)).code, 'PERMISSION_DENIED');

			saved = true;
			session.configure({ ...session.access, place: true });
			const hole = { op: 'circularCutout', x: 5, y: 5, diameter: 3 };
			assert.equal((await m.requestReview(await preview('hole', hole))).status, 'accepted');
			const status = await m.getStatus({ requestId: 'hole' });
			assert.equal(status.saved, false);
			assert.equal((await place(status)).code, 'BUSY');
			assert.equal(writes, 0);
			saved = true;
			const ready = await m.getStatus({ requestId: 'hole' });
			assert.ok(ready.saved && ready.canPlace);
			assert.equal((await place(ready)).status, 'placed');
			assert.equal((await place(ready)).ok, false);
			assert.equal(writes, 1);
			assert.equal(dialogs, 1);

			const extra = { ...hole, x: 15 };
			const pending = await preview('pending', extra);
			session.configure({ ...session.access, autoApply: false });
			assert.equal((await m.requestReview(pending)).code, 'STALE_REVISION');
			assert.equal((await m.requestReview(await preview('again', extra))).status, 'awaitingReview');
			assert.equal(dialogs, 2);
			assert.equal(Object.keys(book.entities).length, 5);
			await controls.rejectAi.onclick();

			// 放置检查期间开始编辑。重试时若检查失败，即使草图没有变化，
			// 也不能沿用首次批准的结果。
			session.configure({ ...session.access, autoApply: true });
			const retry = await preview('retry', extra);
			preflight = async () => {
				busy = true;
				return {};
			};
			assert.equal((await m.requestReview(retry)).code, 'BUSY');
			busy = false;
			preflight = async () => {
				throw new Error('PCB changed');
			};
			const blocked = await m.requestReview(retry);
			assert.equal(blocked.status, 'accepted');
			assert.equal(blocked.placementIssue.stage, 'placementCheck');
			assert.equal(blocked.canPlace, false);
			saved = true;
			assert.equal((await place(blocked)).code, 'PERMISSION_DENIED');
			assert.equal(writes, 1);
		}
		finally {
			session.close();
			if (old === undefined)
				delete globalThis.document;
			else
				globalThis.document = old;
		}
	});
	await test('resolve active workspaces before directing commands and never wake an unselected window', async () => {
		const api = mockApi();
		await load(api).activate();
		const calls = [];
		function open(id, available) {
			return attachTransport(api, id, available, async (method, input) => {
				calls.push({ id, method, input });
				return { ok: true, id, method, input };
			});
		}
		assert.equal((await api.methods.getContext()).code, 'NOT_READY');
		const closeA = open('A', async () => true);
		let bActive = true;
		const closeB = open('B', async () => {
			await new Promise(resolve => setTimeout(resolve, 240));
			return bActive;
		});
		const multi = await api.methods.getContext();
		assert.equal(multi.code, 'AMBIGUOUS_TARGET');
		assert.deepEqual([...multi.workspaceIds].sort(), ['A', 'B']);
		assert.equal((await api.methods.placePCB({})).code, 'AMBIGUOUS_TARGET');
		assert.deepEqual(calls, []);
		const input = { target: { workspaceId: 'B' }, requestId: 'test-1' };
		const result = await api.methods.placePCB(input);
		assert.equal(result.id, 'B');
		assert.deepEqual(calls, [{ id: 'B', method: 'placePCB', input }]);
		bActive = false;
		assert.equal((await api.methods.getContext()).id, 'A');
		assert.equal((await api.methods.placePCB(input)).code, 'TARGET_CHANGED');
		closeB();
		const duplicate = open('A', async () => true);
		assert.equal((await api.methods.preview({ workspaceId: 'A' })).code, 'AMBIGUOUS_TARGET');
		duplicate();
		closeA();
		closeA();
		assert.equal(api.listeners.size, 0);
		assert.equal((await api.methods.getSketch({ workspaceId: 'A' })).code, 'TARGET_CHANGED');
		assert.equal(calls.length, 2);
	});
	await test('restorePCB routes to the original workspace only and propagates its decision', async () => {
		const api = mockApi();
		await load(api).activate();
		const calls = [];
		const input = { target: { workspaceId: 'original' }, requestId: 'restore-1' };
		const open = id => attachTransport(api, id, async () => true, async (method, params) => {
			calls.push({ id, method, params });
			return { ok: false, code: 'PERMISSION_DENIED', message: '禁止恢复' };
		});
		const original = open('original');
		const other = open('other');
		assert.equal((await api.methods.restorePCB({})).code, 'AMBIGUOUS_TARGET');
		assert.equal((await api.methods.restorePCB(input)).code, 'PERMISSION_DENIED');
		original();
		assert.equal((await api.methods.restorePCB(input)).code, 'TARGET_CHANGED');
		assert.deepEqual(calls, [{ id: 'original', method: 'restorePCB', params: input }]);
		other();
		assert.equal(api.listeners.size, 0);
	});
	await test('overlapping reads are isolated and dispatch rechecks permissions after discovery', async () => {
		const api = mockApi();
		await load(api).activate();
		let checks = 0;
		let sent = 0;
		const close = attachTransport(api, 'test', async () => ++checks !== 2, async (method, input) => {
			sent++;
			return { ok: true, method, value: input.value };
		});
		assert.equal((await api.methods.placePCB({ workspaceId: 'test' })).code, 'TARGET_CHANGED');
		assert.equal(sent, 0);
		assert.equal((await api.methods.preview({ value: Number.NaN })).code, 'INVALID_PARAMETERS');
		assert.equal((await api.methods.preview({ workspaceId: 'test', target: { workspaceId: 'other' } })).code, 'INVALID_PARAMETERS');
		const queries = ['getContext', 'getSketch', 'getPreview', 'getStatus', 'getCapabilities'];
		const results = await Promise.all(queries.map((method, value) => api.methods[method]({ value })));
		assert.deepEqual(results.map(r => r.method), queries);
		assert.deepEqual(results.map(r => r.value), queries.map((_, i) => i));
		assert.equal(sent, queries.length);
		close();
		assert.equal(api.listeners.size, 0);
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	await run();
