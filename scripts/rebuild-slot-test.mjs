import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init_planegcs_module } from '@salusoft89/planegcs';
import { add, blank, curvePieces, dist, edgeAt, entity, point, polar, reverse, rule, xy } from '../iframe/src/geometry.js';
import { openHost } from '../iframe/src/host.js';
import { nativeSolve } from '../iframe/src/native.js';
import { pcbOutputs } from '../iframe/src/pcb-layers.js';
import { detectSlots, editSlot, listSlots, rebuildSlot } from '../iframe/src/rebuild-slot.js';
import { solveModel } from '../iframe/src/solver.js';
import { pcbSource } from '../iframe/src/topology.js';

const wasm = new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url);
const module = await init_planegcs_module({ locateFile: () => wasm.href });
const solve = d => solveModel(d, null, (doc, move) => nativeSolve(doc, module, move));
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, `${x} vs ${y}`);

function sides(span = null) {
	const d = blank();
	const c = xy(-7.31, 12.43);
	const pts = [add(c, polar(0.98, 12)), add(c, polar(0.98 + (span ?? Math.PI), 12))];
	if (span !== null)
		pts.unshift(c);
	const id = entity(d, span === null ? 'slot' : 'arcslot', pts.map(p => point(d, p)), { r: 1.5, cw: span < 0 });
	return curvePieces(d, d.entities[id]);
}

// 用内存中的 PCB 记录测试扩展实际使用的解码和写入逻辑。
async function host(path, layer = 11) {
	const row = { primitiveId: 'original', path, layer };
	const writes = [];
	let saved;
	const engine = {
		getAll: async () => [structuredClone(row)],
		get: async () => structuredClone(row),
		modify: async (id, patch) => {
			writes.push(id);
			row.path = (patch.polygon || patch.complexPolygon).getSource();
			return structuredClone(row);
		},
	};
	const empty = { getAll: async () => [] };
	const polygon = source => ({ getSource: () => source });
	const h = await openHost({
		dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ uuid: 'slot', parentProjectUuid: 'test', documentType: 3 }) },
		sys_Storage: {
			getExtensionUserConfig: () => structuredClone(saved),
			setExtensionUserConfig: async (_, value) => {
				saved = structuredClone(value);
				return true;
			},
		},
		sys_Environment: { getEditorCurrentVersion: () => '4.1.128' },
		pcb_MathPolygon: { createPolygon: polygon, createComplexPolygon: polygon },
		pcb_PrimitivePolyline: layer === 11 ? engine : empty,
		pcb_PrimitiveFill: layer === 12 ? engine : empty,
		pcb_PrimitiveLine: empty,
		pcb_PrimitiveArc: empty,
	});
	return { h, writes };
}

test('Board paths reconstruct straight and clockwise or counterclockwise arc slots, independent of path origin and winding', async () => {
	for (const span of [null, 0.53, -1.42, Math.PI, 4.49]) {
		const edges = sides(span);
		for (const order of [edges, edges.slice().reverse().map(reverse)]) {
			const path = [...order.slice(1), order[0]];
			const { h } = await host(pcbSource(path));
			const d = await h.readOutline();
			const before = structuredClone(d);
			const [f] = detectSlots(d);
			assert.deepEqual(d, before);
			assert.equal(f.kind, span === null ? 'slot' : 'arcslot');
			close(f.params.width, 3);
			if (span === null) {
				close(f.params.length, 27);
			}
			else {
				close(f.params.radius, 12);
				close(Math.abs(f.params.sweep), Math.abs(span) * 180 / Math.PI);
			}
			rebuildSlot(d, f);
			assert.equal(solve(d).backend, 'PlaneGCS');
			assert.equal(Object.keys(d.entities).length, 1);
			assert.equal(Object.keys(d.points).length, span === null ? 3 : 4);
			assert.equal(listSlots(d)[0].id, f.id);
			const [outer] = pcbOutputs(d);
			assert.equal(outer.kind, 'outline');
			for (const edge of edges) {
				for (const t of [0, 0.5, 1]) {
					const p = edgeAt(edge, t);
					assert.ok(outer.segments.some(q => dist(edgeAt(q, t), p) <= 1e-6 || dist(edgeAt(q, 1 - t), p) <= 1e-6));
				}
			}
		}
	}
});

test('Length includes the caps, edits preserve slot midpoint and arc sweep is signed', async () => {
	for (const span of [null, 1.42]) {
		const { h } = await host(pcbSource(sides(span)));
		const d = await h.readOutline();
		const [slot] = detectSlots(d);
		rebuildSlot(d, slot);
		editSlot(d, slot, span === null ? { length: 31, angle: -33 } : { radius: 23, angle: -33, sweep: -210 });
		solve(d);
		editSlot(d, slot, { width: 4 });
		solve(d);
		const { params } = listSlots(d)[0];
		close(params.angle, -33);
		close(params.width, 4);
		close(params.cx, -7.31);
		close(params.cy, 12.43);
		if (span === null) {
			close(params.length, 31);
		}
		else {
			close(params.radius, 23);
			close(params.sweep, -210);
		}
		const before = structuredClone(d);
		for (const values of [{ width: -1 }, { typo: 1 }, { length: Infinity }, span === null ? { length: 4 } : { sweep: 359 }])
			assert.throws(() => editSlot(d, slot, values));
		assert.deepEqual(d, before);
		assert.equal(pcbOutputs(d).length, 1);
	}
});

test('Very short slots round-trip the PCB coordinate grid without a false rotation of their caps', async () => {
	for (const kind of ['slot', 'arcslot']) {
		const c = xy(14.01455, 4.8135572);
		const points = kind === 'slot'
			? [c, add(c, polar(0.68, 0.02))]
			: [c, add(c, polar(0.68, 2)), add(c, polar(0.68 + Math.PI / 180, 2))];
		const pieces = curvePieces({ points }, { kind, r: 1, p: points.map((_, i) => i) });
		const { h } = await host(pcbSource(pieces));
		const d = await h.readOutline();
		const [f] = detectSlots(d);
		assert.equal(f.kind, kind);
		rebuildSlot(d, f);
		const [output] = pcbOutputs(d);
		for (const [i, p] of pieces.entries())
			assert.ok(dist(edgeAt(p, 0.5), edgeAt(output.segments[i], 0.5)) <= 1e-6);
	}
});

test('An in-place slot survives winding changes and writes once to the same PCB ID after editing', async () => {
	for (const span of [null, -2.1]) {
		const { h, writes } = await host(pcbSource(sides(span).reverse().map(reverse)), 12);
		const read = async () => (await h.readLayers(['cutout'], 'main', ['cutout'])).draft;
		const d = await read();
		const [slot] = detectSlots(d);
		const { original, stamp } = d.pcbEdits[0];
		rebuildSlot(d, slot);
		assert.equal(d.pcbEdits[0].stamp, stamp);
		assert.deepEqual(d.pcbEdits[0].original, original);
		assert.equal((await h.preview(d)).updates, undefined);
		editSlot(d, listSlots(d)[0], { width: 4, cx: 10, cy: 13 });
		assert.equal(pcbOutputs(d).length, 1);
		await h.place(d, await h.preview(d), d);
		assert.deepEqual(writes, ['original']);
		assert.equal((await h.preview(d)).updates, undefined);
		const [back] = detectSlots(await read());
		close(back.params.width, 4);
		close(back.params.cx, 10);
		close(back.params.cy, 13);
	}
});

test('Concave caps, external point users, references, grouped or constrained edges cannot be merged', async () => {
	const { h } = await host(pcbSource(sides()));
	const original = await h.readOutline();
	const [slot] = detectSlots(original);
	const [line, cap] = slot.ids;
	const pid = original.entities[cap].p[0];
	for (const change of [
		d => d.entities[cap].cw = !d.entities[cap].cw,
		d => d.entities[line].construction = true,
		d => d.entities[line].layer = 'cutout',
		d => d.points[pid].x += 0.002,
		d => rule(d, 'fix', [cap]),
		d => rule(d, 'fix', [pid]),
		d => entity(d, 'point', [pid]),
		d => d.groups = [{ seeds: [line] }],
		d => d.otherSheets = [{ constraints: [{ sketchReference: { sheet: 'main', entity: cap } }] }],
		d => d.pcbEdits = [{ members: [cap] }],
	]) {
		const d = structuredClone(original);
		change(d);
		const before = structuredClone(d);
		assert.deepEqual(detectSlots(d), []);
		assert.throws(() => rebuildSlot(d, slot), /重新识别/);
		assert.deepEqual(d, before);
	}
});

test('Two independent slots on the same board remain distinct after rebuilding in reverse order', async () => {
	const a = sides();
	const b = sides(-1.6).map(e => ({ ...e, a: add(e.a, xy(30, 0)), b: add(e.b, xy(30, 0)), c: add(e.c, xy(30, 0)) }));
	const { h } = await host([['CIRCLE', 0, 0, 2400], pcbSource(a), pcbSource(b)]);
	const d = await h.readOutline();
	const slots = detectSlots(d);
	assert.equal(slots.length, 2);
	for (const f of slots.reverse())
		rebuildSlot(d, f);
	editSlot(d, slots.find(f => f.kind === 'slot'), { width: 5 });
	const result = listSlots(d);
	close(result.find(f => f.kind === 'slot').params.width, 5);
	close(result.find(f => f.kind === 'arcslot').params.width, 3);
	assert.deepEqual(pcbOutputs(d).map(o => o.kind), ['outline', 'cutout', 'cutout']);
});

test('A pending in-place translation is retained through reconstruction and read-only references are excluded', async () => {
	const { h, writes } = await host(pcbSource(sides()), 12);
	assert.deepEqual(detectSlots((await h.readLayers(['cutout'])).draft), []);
	const { draft } = await h.readLayers(['cutout'], 'main', ['cutout']);
	for (const [id, p] of Object.entries(draft.points)) {
		if (id !== 'O')
			p.x += 2;
	}
	rebuildSlot(draft, detectSlots(draft)[0]);
	await h.place(draft, await h.preview(draft), draft);
	assert.deepEqual(writes, ['original']);
	const back = await h.readLayers(['cutout'], 'main', ['cutout']);
	close(detectSlots(back.draft)[0].params.cx, -5.31);
});
