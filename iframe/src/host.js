import { drawEntity } from './commands.js';
import {
	add,
	blank,
	chains,
	copy,
	curvePieces,
	dist,
	entity,
	mix,
	mul,
	nearestPiece,
	perp,
	point,
	rule,
	samples,
	sub,
	xy,
} from './geometry.js';
import { nativeTextStyle, pcbOutputs } from './pcb-layers.js';
import { reserveSheetIds, sheetId, sheets } from './sheets.js';
import { createRelation } from './solver.js';
import { boardContours, classifyContours, pcbSource, physicalBox } from './topology.js';

const factor = 0.0254;
const unsupported = Symbol('unsupported');
const notImplemented = error => /not (?:yet )?(?:implemented|supported)|未实现|尚未实现|暂不支持/i.test(error?.message || String(error));
async function optional(call) {
	try {
		return await call();
	}
	catch (error) {
		if (notImplemented(error))
			return unsupported;
		throw error;
	}
}
const nativeLayer = r => r.layer ?? (r.kind === 'cutout' ? 12 : 11);
function nativeSegments(loop) {
	const parts = loop.segments.flatMap((p) => {
		if (p.k !== 'C')
			return [p];
		const a = xy(p.c.x + p.r, p.c.y);
		const b = xy(p.c.x - p.r, p.c.y);
		return [{ k: 'A', a, b, c: p.c, sw: Math.PI, owner: p.owner }, { k: 'A', a: b, b: a, c: p.c, sw: Math.PI, owner: p.owner }];
	});
	return parts.map(p => ({ ...loop, kind: p.k === 'L' ? 'line' : 'arc', logicalKind: loop.kind, segments: [p], source: pcbSource([p]) }));
}
function primitiveKind(item) {
	const type = String(field(item, 'PrimitiveType') || '').toLowerCase();
	if (type === 'fill')
		return 'boardFill';
	if (Number.isFinite(field(item, 'StartX')))
		return field(item, 'ArcAngle') == null ? 'line' : 'arc';
	if (polygonOf(item, 'outline'))
		return 'outline';
	if (polygonOf(item, 'boardFill'))
		return 'boardFill';
}
const isBoard = r => r.board ?? ['outline', 'cutout', 'line', 'arc'].includes(r.kind);
const displayKind = { outline: '板框', cutout: '板内开槽', slot: '挖槽区域', keepout: '禁止区域', text: '文本', textFill: '文字轮廓', stroke: '图层线条', mask: '阻焊开窗' };
function normalized(src) {
	if (Array.isArray(src?.[0]) && src.length === 1)
		src = src[0];
	if (!Array.isArray(src))
		return [];
	return src.filter(x => x !== 'L');
}
function same(a, b) {
	if (a?.[0] === 'TEXT' || b?.[0] === 'TEXT') {
		return a?.[0] === b?.[0] && a.length === b.length && a.every((v, i) =>
			i === 5
				? Math.abs(((v - b[i]) % 360 + 540) % 360 - 180) < 0.001
				: typeof v === 'number' ? Math.abs(v - b[i]) < 0.001 : v === b[i]);
	}
	if (Array.isArray(a?.[0]) && a.length === 1)
		return same(a[0], b);
	if (Array.isArray(b?.[0]) && b.length === 1)
		return same(a, b[0]);
	if (Array.isArray(a?.[0]) || Array.isArray(b?.[0]))
		return Array.isArray(a?.[0]) && Array.isArray(b?.[0]) && a.length === b.length && a.every((p, i) => same(p, b[i]));
	const x = normalized(a);
	const y = normalized(b);
	return (
		x.length > 0
		&& x.length === y.length
		&& x.every((v, i) =>
			typeof v === 'number' ? typeof y[i] === 'number' && Math.abs(v - y[i]) < 0.001 : v === y[i],
		)
	);
}
function migrate(old) {
	const d = blank();
	const m = old.model;
	if (!m)
		return d;
	if (![m.x, m.y, m.width, m.height].every(Number.isFinite) || m.width <= 0 || m.height <= 0)
		throw new Error('旧版草图的尺寸无效');
	const ids = drawEntity(d, 'rect', 0, [xy(m.x, m.y), xy(m.x + m.width, m.y + m.height)]);
	createRelation(d, 'fix', [d.entities[ids[0]].p[0]]);
	for (const [i, v] of [
		[0, m.width],
		[1, m.height],
	])
		rule(d, 'length', [ids[i]], { dimension: true, value: v, internal: true });
	return d;
}
function field(item, name) {
	const getter = item?.[`getState_${name}`];
	if (typeof getter === 'function') {
		try {
			const value = getter.call(item);
			if (value != null)
				return value;
		}
		catch (error) {
			if (!notImplemented(error))
				throw error;
		}
	}
	const aliases = { Layer: 'layerId', PrimitiveType: 'type', PrimitiveLock: 'locked', ArcAngle: 'angle', Polygon: 'path', ComplexPolygon: 'path' };
	return item?.[name[0].toLowerCase() + name.slice(1)] ?? item?.[aliases[name]];
}
function itemId(item) {
	return typeof item === 'string' ? item : (field(item, 'PrimitiveId') ?? item?.id);
}
function single(value, id) {
	if (!Array.isArray(value))
		return value;
	if (!value.length)
		return undefined;
	const found = value.find(item => itemId(item) === id) ?? (!id && value.length === 1 ? value[0] : undefined);
	if (!found)
		throw new Error('EDA 回读的图元编号与请求不符');
	return found;
}
function polygonOf(item, kind) {
	return ['cutout', 'mask', 'slot', 'keepout', 'boardFill', 'textFill'].includes(kind)
		? field(item, 'ComplexPolygon') ?? field(item, 'Polygon')
		: field(item, 'Polygon');
}
function recordSource(item, kind) {
	if (kind === 'text') {
		const style = ['FontFamily', 'LineWidth', 'AlignMode', 'Reverse', 'Expansion'].map(key => field(item, key));
		return ['TEXT', ...['X', 'Y', 'Text', 'FontSize', 'Rotation', 'Mirror'].map(key => field(item, key)), ...nativeTextStyle(...style, field(item, 'FontSize'))];
	}
	if (kind === 'line' || kind === 'arc') {
		const a = [field(item, 'StartX'), field(item, 'StartY')];
		const b = [field(item, 'EndX'), field(item, 'EndY')];
		if (![...a, ...b].every(Number.isFinite))
			throw new Error('EDA 未返回板框端点');
		return kind === 'line' ? [...a, 'L', ...b] : [...a, 'ARC', field(item, 'ArcAngle'), ...b];
	}
	const polygon = polygonOf(item, kind);
	let src;
	if (typeof polygon?.getSource === 'function') {
		try {
			src = polygon.getSource();
		}
		catch (error) {
			if (!notImplemented(error))
				throw error;
		}
	}
	src ??= polygon?.polygon ?? polygon?.complexPolygon ?? polygon;
	if (!Array.isArray(src) || !src.length)
		throw new Error('EDA 未返回板框的几何数据');
	return src;
}
// SDK polygon arrays and native line endpoints can use different Y conventions.
// An off-origin rectangle and a semicircle measure both conventions without creating PCB objects.
async function polygonFrame(math, version) {
	// Older hosts can return a native, Y-up rectangle even when polygon sampling is unavailable.
	// In 3.2 and 4.1 both source coordinates and primitive bounds are Y-up,
	// including L paths. In 4.1.128 discretize() can be a throwing stub.
	const cartesian = typeof version === 'string' && /^(?:3\.2|4\.1)\./.test(version);
	const y = cartesian ? 1 : -1;
	const frame = { y, rectangleY: 1, sampleY: y, angle: 1 };
	if (typeof math?.discretize !== 'function')
		return frame;
	const sample = source => math.discretize(math.createPolygon(source), { tolerance: 0.1 });
	const rect = await optional(() => sample(['R', 320, 1000, 400, 200, 0, 0]));
	if (!rect?.length)
		return frame;
	const ys = rect.map(q => Math.abs(q.y));
	const bottom = Math.max(...ys);
	if (Math.abs(bottom - 1200) < 1 && Math.abs(Math.min(...ys) - 1000) < 1)
		frame.y = -1;
	else if (Math.abs(bottom - 1000) < 1 && Math.abs(Math.min(...ys) - 800) < 1)
		frame.y = 1;
	else
		throw new Error('无法从 EDA 核对板框坐标系');
	frame.rectangleY = frame.y;
	frame.sampleY = frame.y * Math.sign(rect[0].y);
	const arc = await optional(() => sample([0, 0, 'ARC', 180, 200, 0]));
	if (arc === unsupported)
		return frame;
	const mid = arc?.reduce((p, q) => Math.abs(q.y) > Math.abs(p.y) ? q : p, { y: 0 });
	if (mid && Math.abs(mid.y) > 90)
		frame.angle = -Math.sign(mid.y * frame.sampleY);
	return frame;
}
function polygonCoordinates(source, frame) {
	if (Array.isArray(source[0]))
		return source.map(s => polygonCoordinates(s, frame));
	if (source[0] === 'CIRCLE')
		return ['CIRCLE', source[1], source[2] * frame.y, source[3]];
	const out = [source[0], source[1] * frame.y];
	let op = 'L';
	for (let i = 2; i < source.length;) {
		if (typeof source[i] === 'string') {
			op = source[i++];
			out.push(op);
		}
		if (!['L', 'ARC', 'CARC', 'C'].includes(op))
			throw new Error('板框使用了无法解析的轮廓指令');
		if (op === 'ARC' || op === 'CARC')
			out.push(source[i++] * frame.angle);
		for (let n = 0; n < (op === 'C' ? 3 : 1); n++)
			out.push(source[i++], source[i++] * frame.y);
	}
	return out;
}
function outlineSignature(items) {
	return JSON.stringify(items.map(r => [r.id, r.kind, r.source]));
}
function decodeSource(d, source, endpoint) {
	if (Array.isArray(source[0]))
		return source.flatMap(s => decodeSource(d, s, endpoint));
	const ids = [];
	const loc = (x, y) => xy(x * factor, y * factor);
	const newEdge = (kind, ps, extra = {}) =>
		ids.push(
			entity(
				d,
				kind,
				ps.map((q, i) => {
					const shared = kind === 'line' || (kind === 'arc' && i > 0) || (kind === 'spline' && (i === 0 || i === ps.length - 1));
					return endpoint && shared ? endpoint(q) : point(d, q);
				}),
				{ construction: !endpoint, ...extra },
			),
		);
	if (source[0] === 'CIRCLE') {
		newEdge('circle', [loc(source[1], source[2])], { r: source[3] * factor });
		return ids;
	}
	if (typeof source[0] !== 'number' || typeof source[1] !== 'number')
		throw new Error('所选图元使用的轮廓格式无法转换');
	let a = loc(source[0], source[1]);
	let op = 'L';
	for (let i = 2; i < source.length;) {
		if (typeof source[i] === 'string')
			op = source[i++];
		if (op === 'C') {
			const b = loc(source[i++], source[i++]);
			const c = loc(source[i++], source[i++]);
			const end = loc(source[i++], source[i++]);
			newEdge('spline', [a, b, c, end], { style: 'control' });
			a = end;
			continue;
		}
		if (!['L', 'ARC', 'CARC'].includes(op))
			throw new Error('所选轮廓包含不支持的曲线命令');
		const angle = op !== 'L' ? (source[i++] * Math.PI) / 180 : 0;
		const b = loc(source[i++], source[i++]);
		if (angle) {
			const chord = sub(b, a);
			const center = add(mix(a, b, 0.5), mul(perp(chord), 1 / (2 * Math.tan(angle / 2))));
			newEdge('arc', [center, a, b], { cw: angle < 0 });
		}
		else {
			newEdge('line', [a, b]);
		}
		a = b;
	}
	return ids;
}
// A placement and its rollback must not interleave with saves from another
// editor for the same PCB. Web Locks also cover separate same-origin iframes.
const pendingOperations = new Map();
function withDocumentLock(key, operation) {
	const run = async () => {
		let entered = false;
		try {
			const locks = globalThis.navigator?.locks;
			if (!locks?.request)
				return operation();
			return await locks.request(key, () => {
				entered = true;
				return operation();
			});
		}
		catch (error) {
			// Sandboxed WebViews can expose the API but deny its use.
			if (entered || error.name !== 'SecurityError')
				throw error;
			return operation();
		}
	};
	const previous = pendingOperations.get(key) ?? Promise.resolve();
	const current = previous.then(run, run);
	pendingOperations.set(key, current);
	return current.finally(() => {
		if (pendingOperations.get(key) === current)
			pendingOperations.delete(key);
	});
}
async function openHost(api) {
	const info = await api.dmt_SelectControl.getCurrentDocumentInfo();
	if (info?.documentType !== 3 || !info.uuid)
		throw new Error('请在目标 PCB 文档中重新打开板框草图');
	const key = `board-sketcher:${info.parentProjectUuid ?? 'local'}:${info.uuid}`;
	const get = () => api.sys_Storage.getExtensionUserConfig(key);
	const raw = get();
	if (raw && (raw.documentUuid !== info.uuid || ![1, 2].includes(raw.version)))
		throw new Error('文档草图版本无法读取');
	let state
		= raw?.version === 2
			? copy(raw)
			: {
					version: 2,
					documentUuid: info.uuid,
					revision: 0,
					sketch: raw ? migrate(raw) : blank(),
					owned: [],
					cleanup: [],
				};
	if (raw?.primitiveId && raw.model && raw.version === 1) {
		const m = raw.model;
		const oldPoints = [
			[m.x, -m.y],
			[m.x + m.width, -m.y],
			[m.x + m.width, -m.y - m.height],
			[m.x, -m.y - m.height],
			[m.x, -m.y],
		].flatMap(p => p.map(v => v / factor));
		state.owned = [
			{
				kind: 'outline',
				id: raw.primitiveId,
				source: [...oldPoints.slice(0, 2), 'L', ...oldPoints.slice(2)],
			},
		];
	}
	state.sketch = reserveSheetIds(state.sketch, (state.owned || []).map(r => r.sheet));
	const serial = fn => withDocumentLock(key, fn);
	const writer = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
	function checkRevision() {
		const value = get();
		if ((value?.revision ?? 0) !== state.revision || value?.writer !== state.writer)
			throw new Error('另一个窗口已更新草图，请重新打开');
	}
	async function check() {
		const current = await api.dmt_SelectControl.getCurrentDocumentInfo();
		if (
			current?.documentType !== 3
			|| current.uuid !== info.uuid
			|| current.parentProjectUuid !== info.parentProjectUuid
		) {
			throw new Error('当前 PCB 已切换，请切回打开草图时的文档');
		}
		checkRevision();
	}
	async function write(next, journalOnly = false) {
		// A create() may finish after a tab switch. Record the returned ID under
		// the original document key even when another PCB is now active.
		if (journalOnly)
			checkRevision();
		else
			await check();
		next = { ...next, revision: state.revision + 1, writer };
		let ok;
		try {
			ok = await api.sys_Storage.setExtensionUserConfig(key, next);
		}
		catch (error) {
			if (!journalOnly)
				throw error;
			ok = false;
		}
		// A one-off storage failure after a PCB side effect must not lose
		// the ID or leave a deleted primitive pending forever. Only retry
		// the same journal snapshot, never a PCB operation or a stale save.
		if (journalOnly && ok === false) {
			checkRevision();
			ok = await api.sys_Storage.setExtensionUserConfig(key, next);
		}
		const saved = get();
		if (ok === false || saved?.revision !== next.revision)
			throw new Error('草图保存失败');
		if (saved.writer !== writer)
			throw new Error('另一个窗口已更新草图，请重新打开');
		state = next;
	}
	const engine = k => ({
		outline: api.pcb_PrimitivePolyline,
		stroke: api.pcb_PrimitivePolyline,
		cutout: api.pcb_PrimitiveFill,
		boardFill: api.pcb_PrimitiveFill,
		slot: api.pcb_PrimitiveFill,
		mask: api.pcb_PrimitiveFill,
		text: api.pcb_PrimitiveString,
		textFill: api.pcb_PrimitiveFill,
		keepout: api.pcb_PrimitiveRegion,
		line: api.pcb_PrimitiveLine,
		arc: api.pcb_PrimitiveArc,
	})[k];
	let framePromise;
	const frame = () => (framePromise ??= (async () => {
		const version = await optional(() => api.sys_Environment?.getEditorCurrentVersion?.(true));
		return polygonFrame(api.pcb_MathPolygon, version);
	})().catch((error) => {
		framePromise = null;
		throw error;
	}));
	async function inspect(r, captureSource = false) {
		await check();
		const layer = nativeLayer(r);
		let item = await getItem(r.kind, r.id, layer);
		if (captureSource) {
			// 3.2 can return a created ID before the PCB query index has caught up.
			for (const delay of [30, 60, 120, 240]) {
				if (item)
					break;
				await new Promise(resolve => setTimeout(resolve, delay));
				await check();
				item = await getItem(r.kind, r.id, layer);
			}
		}
		if (captureSource && item && itemId(item) === r.id && Number(field(item, 'Layer')) === nativeLayer(r))
			r.source = recordSource(item, r.kind);
		if (
			item
			&& (itemId(item) !== r.id || Number(field(item, 'Layer')) !== nativeLayer(r)
				|| !same(recordSource(item, r.kind), r.source))
		) {
			throw new Error(`PCB 中的图元 ${r.id} 已被改动，请核对后再放置`);
		}
		return item;
	}
	async function cleanup() {
		for (const r of [...(state.cleanup || [])]) {
			const item = await inspect(r);
			// A missing lookup is also how the SDK reports a failed query. Keep
			// the journal until delete() confirms success for this exact ID.
			if (!item && !r.deleteAcknowledged)
				throw new Error(`图元 ${r.id} 暂时无法回读，已保留清理记录，请稍后重试放置`);
			if (item) {
				await check();
				if (field(item, 'PrimitiveLock'))
					throw new Error(`图元 ${r.id} 已锁定，无法移除`);
				const deleted = await engine(r.kind).delete(r.id);
				if (deleted !== true)
					throw new Error(`图元 ${r.id} 删除失败，已保留清理记录，请重试放置`);
				try {
					if (await inspect(r))
						throw new Error('旧图元仍在 PCB 中，可重试放置');
				}
				catch (error) {
					// A document switch (or query error) after successful deletion
					// must not leave an impossible-to-clear pending entry.
					await write({ ...state, cleanup: state.cleanup.map(q => q.id === r.id ? { ...q, deleteAcknowledged: true } : q) }, true);
					throw error;
				}
			}
			await write({ ...state, cleanup: state.cleanup.filter(q => q.id !== r.id) }, true);
		}
	}
	// Compare the refetched PCB primitive with sketch-space geometry through the host's own geometry APIs.
	async function verifyGeometry(loop, record, created) {
		const item = created ?? await inspect(record);
		if (!item)
			throw new Error('放置图元回读失败');
		if (loop.kind === 'text') {
			if (!same(record.source, loop.source))
				throw new Error('PCB 回读的文本、字高或位置有误');
			return;
		}
		if (!same(record.source, loop.source)) {
			const measured = blank();
			const measuredSource = ['line', 'arc'].includes(loop.kind) ? record.source : await readableSource(record.source);
			const parts = decodeSource(measured, measuredSource).flatMap(id => curvePieces(measured, measured.entities[id], 0.001));
			if (!['line', 'arc', 'stroke', 'textFill'].includes(loop.kind))
				classifyContours(parts);
			const follows = (from, to) => from.every(edge => samples(edge, 0.002).every(q => to.some(other => dist(q, nearestPiece(other, q)) < 0.003)));
			if (!follows(parts, loop.segments) || !follows(loop.segments, parts))
				throw new Error('EDA 回读的板框几何与草图不符');
		}
		const polygon = polygonOf(item, loop.kind);
		let sampleRange;
		if (typeof polygon?.discretize === 'function') {
			const points = await optional(() => polygon.discretize({ tolerance: 0.04 }));
			if (points !== unsupported) {
				if (!Array.isArray(points) || points.length < 2)
					throw new Error('嘉立创 EDA 未能量取轮廓');
				const stride = Math.max(1, Math.floor(points.length / 128));
				const { sampleY } = await frame();
				sampleRange = { minY: Infinity, maxY: -Infinity };
				for (const p of points) {
					const y = p.y * sampleY * factor;
					sampleRange.minY = Math.min(sampleRange.minY, y);
					sampleRange.maxY = Math.max(sampleRange.maxY, y);
				}
				for (let i = 0; i < points.length; i += stride) {
					const q = xy(points[i].x * factor, points[i].y * sampleY * factor);
					if (!loop.segments.some(s => dist(q, nearestPiece(s, q)) < 0.006))
						throw new Error('EDA 轮廓实测点与草图坐标不符，已停止放置');
				}
			}
		}
		if (typeof api.pcb_Primitive?.getPrimitivesBBox === 'function') {
			const bounds = await optional(() => api.pcb_Primitive.getPrimitivesBBox([record.id]));
			// The API also documents undefined for primitives without a measurable box.
			if (bounds === unsupported || bounds == null)
				return;
			const boxes = loop.segments.map(physicalBox);
			const expected = {
				minX: Math.min(...boxes.map(b => b.minX)),
				minY: Math.min(...boxes.map(b => b.minY)),
				maxX: Math.max(...boxes.map(b => b.maxX)),
				maxY: Math.max(...boxes.map(b => b.maxY)),
			};
			// Independent samples must confirm both extrema before accepting a mirrored BBox convention.
			const sampledY = sampleRange && Math.abs(sampleRange.minY - expected.minY) < 0.006
				&& Math.abs(sampleRange.maxY - expected.maxY) < 0.006;
			const within = (key, actual) => Number.isFinite(actual) && Math.abs(expected[key] - actual * factor) <= 0.27;
			const nativeGeometry = loop.kind === 'line' || loop.kind === 'arc';
			const flippedY = (sampledY || nativeGeometry) && within('minY', -bounds.maxY) && within('maxY', -bounds.minY);
			for (const key of ['minX', 'minY', 'maxX', 'maxY']) {
				if (flippedY && key.endsWith('Y'))
					continue;
				if (!within(key, bounds[key])) {
					const received = Number.isFinite(bounds[key]) ? `${(bounds[key] * factor).toFixed(3)} mm` : '无有效数值';
					throw new Error(`PCB 包围盒 ${key} 为 ${received}，草图为 ${expected[key].toFixed(3)} mm，已停止放置`);
				}
			}
		}
	}
	async function documentBoardIds() {
		if (!api.sys_FileManager?.getDocumentSource)
			return null;
		const source = await optional(() => api.sys_FileManager.getDocumentSource());
		if (typeof source !== 'string' || !source.trim())
			return null;
		const kinds = { LINE: 'line', ARC: 'arc', POLY: 'outline', FILL: 'boardFill' };
		const found = new Map();
		let pcb = false;
		for (const text of source.split(/\r?\n/)) {
			const line = text.trim();
			if (!line)
				continue;
			try {
				if (line[0] === '[') {
					if (!/^\[\s*"(?:DOCTYPE|LINE|ARC|POLY|FILL)"/.test(line))
						continue;
					const row = JSON.parse(line);
					if (row[0] === 'DOCTYPE') {
						pcb = row[1] === 'PCB';
						continue;
					}
					if (kinds[row[0]] && (row[4] === 11 || row[3] === 11))
						found.set(row[1], kinds[row[0]]);
				}
				else {
					const cut = line.indexOf('||');
					if (cut < 0)
						continue;
					const head = JSON.parse(line.slice(0, cut));
					if (!kinds[head.type] && head.type !== 'DOCHEAD')
						continue;
					const body = JSON.parse(line.slice(cut + 2).replace(/\|$/, ''));
					if (head.type === 'DOCHEAD') {
						pcb = body.docType === 'PCB';
						continue;
					}
					// These are candidate IDs only. Fetch the current primitive before using it.
					if (body?.layerId === 11)
						found.set(head.id, kinds[head.type]);
				}
			}
			catch { return null; }
		}
		return pcb ? found : null;
	}
	const observed = new Map();
	async function getItem(kind, id, layer) {
		const apiKind = engine(kind);
		let result = typeof apiKind?.get === 'function' ? await optional(() => apiKind.get(id)) : unsupported;
		let confirmedAbsent = result !== unsupported && !single(result, id);
		let item = result === unsupported ? null : single(result, id);
		if (field(item, 'Layer') != null)
			return item;
		if (typeof api.pcb_Primitive?.getPrimitivesByPrimitiveId === 'function') {
			result = await optional(() => api.pcb_Primitive.getPrimitivesByPrimitiveId([id]));
			if (result !== unsupported) {
				item = single(result, id);
				if (field(item, 'Layer') != null)
					return item;
				if (!item)
					confirmedAbsent = true;
			}
		}
		const args = ['outline', 'stroke', 'line', 'arc'].includes(kind) ? [undefined, layer] : [layer];
		// Layer 11 isn't an SDK search parameter for fills. Some legacy boards
		// still expose them through the unfiltered listing.
		for (const params of kind === 'boardFill' ? [[]] : [args, []]) {
			if (!apiKind?.getAll)
				break;
			const rows = await optional(() => apiKind.getAll(...params));
			if (!Array.isArray(rows))
				continue;
			const found = rows.find(r => itemId(r) === id && field(r, 'Layer') != null);
			if (found)
				return found;
			if (!params.length && !rows.some(r => itemId(r) === id))
				confirmedAbsent = true;
		}
		if (confirmedAbsent)
			return undefined;
		throw new Error('EDA 无法按编号回读图元的图层与几何');
	}
	async function boardRecord(kind, row) {
		const id = itemId(row);
		// 4.1.128 can truncate the polygon in getAll(), even for layer-filtered
		// lists. Only request full geometry for candidate board polygons.
		const polygon = kind === 'outline' || kind === 'boardFill';
		const lookup = engine(kind)?.get || api.pcb_Primitive?.getPrimitivesByPrimitiveId;
		const item = field(row, 'Layer') == null || (polygon && lookup) ? await getItem(kind, id, 11) : row;
		if (!item || Number(field(item, 'Layer')) !== 11)
			return null;
		if (itemId(item) !== id)
			throw new Error('EDA 回读的板框图元编号与请求不符');
		return { kind, id, source: recordSource(item, kind), locked: !!(field(item, 'PrimitiveLock') ?? field(row, 'PrimitiveLock')) };
	}
	async function boardItems(deep = false) {
		await check();
		const rowsById = new Map();
		const unavailable = [];
		for (const kind of ['line', 'arc', 'outline', 'boardFill']) {
			// An independent inner ring can be a legacy fill even when the
			// perimeter is a regular polyline. Filter its listing by layer first.
			const apiKind = engine(kind);
			if (!apiKind)
				continue;
			const args = kind === 'boardFill' ? [] : [undefined, 11];
			const seen = new Set();
			const take = async (rows) => {
				if (!Array.isArray(rows))
					return 0;
				let count = 0;
				for (const row of rows) {
					const id = itemId(row);
					const layer = field(row, 'Layer');
					if (layer != null && Number(layer) !== 11) {
						if (id)
							seen.add(id);
						continue;
					}
					if (!id)
						throw new Error('板框图元缺少编号');
					// The ID query often repeats the full object listing, including
					// every unrelated fill on the PCB in unfiltered reads.
					if (seen.has(id))
						continue;
					const record = await boardRecord(kind, row);
					if (!record)
						continue;
					seen.add(id);
					rowsById.set(id, record);
					count++;
				}
				return count;
			};
			const list = apiKind.getAll ? await optional(() => apiKind.getAll(...args)) : unsupported;
			const foundList = await take(list);
			// A deep read stops trusting the filtered queries: an API that silently returns only a
			// few primitives for (undefined, 11) would otherwise never be caught. Collect layer
			// metadata before querying bare IDs to avoid per-item IPC on unrelated layers.
			let all = null;
			if (args.length && (deep || !foundList)) {
				all = apiKind.getAll ? await optional(() => apiKind.getAll()) : list;
				await take(all);
			}
			const ids = apiKind.getAllPrimitiveId ? await optional(() => apiKind.getAllPrimitiveId(...args)) : unsupported;
			await take(ids);
			if (deep && args.length && apiKind.getAllPrimitiveId) {
				const everyId = await optional(() => apiKind.getAllPrimitiveId());
				await take(everyId);
			}
			if (kind !== 'boardFill' && ![list, ids, all].some(Array.isArray) && !seen.size)
				unavailable.push(({ line: '直线', arc: '圆弧', outline: '多段线' })[kind]);
		}
		// The document source is authoritative but expensive, so it is only consulted when the
		// fast enumeration came back empty, incomplete for a whole primitive kind, or when a
		// caller explicitly asks for it (a partial enumeration would otherwise go unnoticed).
		const fromFile = deep || !rowsById.size || unavailable.length ? await documentBoardIds() : null;
		if (unavailable.length && !fromFile)
			throw new Error(`当前 EDA 无法列出板框${unavailable.join('、')}`);
		// A deep read also honours a manual selection, so a board the API cannot enumerate can
		// still be imported by selecting it on the PCB first.
		if ((deep || !rowsById.size) && api.pcb_SelectControl?.getAllSelectedPrimitives) {
			const selected = await optional(() => api.pcb_SelectControl.getAllSelectedPrimitives());
			for (const item of Array.isArray(selected) ? selected : []) {
				if (Number(field(item, 'Layer')) !== 11)
					continue;
				const id = itemId(item);
				const kind = primitiveKind(item);
				if (!kind || !id || rowsById.has(id))
					continue;
				try {
					const record = await boardRecord(kind, item);
					if (record)
						rowsById.set(id, record);
				}
				catch { /* A selected primitive we cannot read must not abort the whole read. */ }
			}
		}
		const known = new Map([...observed, ...(fromFile || [])]);
		for (const sheet of sheets(state.sketch)) {
			for (const [id, kind] of JSON.parse(sheet.pcbOutline || '[]')) known.set(id, kind);
		}
		for (const r of state.owned || []) {
			if (nativeLayer(r) === 11)
				known.set(r.id, r.kind);
		}
		for (const [id, kind] of known) {
			if (rowsById.has(id))
				continue;
			const record = await boardRecord(kind, id);
			if (record)
				rowsById.set(id, record);
		}
		observed.clear();
		for (const row of rowsById.values()) observed.set(row.id, row.kind);
		await check();
		return [...rowsById.values()].sort((a, b) => a.id.localeCompare(b.id));
	}
	async function readableSource(source) {
		if (Array.isArray(source[0]))
			return Promise.all(source.map(s => readableSource(s)));
		const axes = await frame();
		if (source[0] !== 'R')
			return polygonCoordinates(source, axes);
		const [,x, y, width, height, rotation = 0, round = 0] = source;
		if (!rotation) {
			const top = y * axes.rectangleY;
			const bottom = top - height;
			const right = x + width;
			if (!round)
				return [x, top, 'L', right, top, right, bottom, x, bottom, x, top];
			const r = Math.min(round, width / 2, height / 2);
			const path = [x + r, top];
			const edge = (px, py) => {
				if (path.at(-2) !== px || path.at(-1) !== py)
					path.push('L', px, py);
			};
			edge(right - r, top);
			path.push('ARC', -90, right, top - r);
			edge(right, bottom + r);
			path.push('ARC', -90, right - r, bottom);
			edge(x + r, bottom);
			path.push('ARC', -90, x, bottom + r);
			edge(x, top - r);
			path.push('ARC', -90, x + r, top);
			return path;
		}
		if (typeof api.pcb_MathPolygon.discretize !== 'function')
			throw new Error('此 EDA 版本无法解析含旋转或圆角的复合矩形板框');
		const pts = await api.pcb_MathPolygon.discretize(api.pcb_MathPolygon.createPolygon(source), { tolerance: 0.04 });
		if (!pts?.length)
			throw new Error('无法读取矩形板框');
		const out = [pts[0].x, pts[0].y * axes.sampleY, 'L', ...pts.slice(1).flatMap(q => [q.x, q.y * axes.sampleY])];
		if (pts[0].x !== pts.at(-1).x || pts[0].y !== pts.at(-1).y)
			out.push(pts[0].x, pts[0].y * axes.sampleY);
		return out;
	}
	async function collectEdges(items) {
		const geometry = blank();
		const edges = [];
		const sources = new Map();
		for (const r of items) {
			const source = ['outline', 'boardFill'].includes(r.kind) ? await readableSource(r.source) : r.source;
			sources.set(r.id, source);
			for (const id of decodeSource(geometry, source))
				edges.push(...curvePieces(geometry, geometry.entities[id]).map(p => ({ ...p, owner: r.id })));
		}
		return { edges, sources };
	}
	// Include an entire PCB primitive when several rings share it. Independent inner rings stay on the PCB.
	function outlineMembers(rings) {
		const owners = rings.map(l => new Set(l.segments.map(s => s.owner)));
		const members = new Set(owners[0]);
		let size;
		do {
			size = members.size;
			for (const group of owners) {
				if ([...group].some(id => members.has(id))) {
					for (const id of group) members.add(id);
				}
			}
		} while (size !== members.size);
		return members;
	}
	function boardStructure({ edges, sources }) {
		try {
			const rings = classifyContours(edges);
			return { rings, members: outlineMembers(rings), issue: '' };
		}
		catch (error) {
			// An isolated open edge must not turn a valid independent inner
			// loop into part of the outer-board replacement.
			try {
				const closed = [];
				const open = [];
				for (const path of chains(edges)) {
					const loop = path[0].k === 'C' || dist(path[0].a, path.at(-1).b) < 0.00003;
					(loop ? closed : open).push(...path);
				}
				if (closed.length && open.length) {
					// Test the missing side of a single open perimeter for
					// containment only. Never import or output the test edge.
					if (open.length > 1 && open.every((edge, i) => !i || dist(open[i - 1].b, edge.a) < 0.00003)) {
						const bridge = { k: 'L', a: open.at(-1).b, b: open[0].a, owner: open[0].owner, testBridge: true };
						try {
							const rings = classifyContours([...open, bridge, ...closed]);
							if (rings[0].segments.some(p => p.testBridge))
								return { rings, members: outlineMembers(rings), issue: error.message };
						}
						catch { /* Only independently closed contours can be identified here. */ }
					}
					const rings = classifyContours(closed);
					const members = outlineMembers(rings);
					for (const edge of open)
						members.add(edge.owner);
					return { rings, members, issue: error.message };
				}
			}
			catch { /* No unambiguous closed contours. Show all primitives for manual repair. */ }
			return { rings: [], members: new Set(sources.keys()), issue: error.message };
		}
	}
	async function readOutline(board = null) {
		let items = (board ?? await boardItems()).filter(r => !state.cleanup?.some(q => q.id === r.id));
		if (!items.length)
			return null;
		// An open or branched board outline still has to come in: refusing the read leaves the
		// user no way to repair it. Import every board primitive and report the defect instead.
		let collected = await collectEdges(items);
		let structure = boardStructure(collected);
		if (structure.issue && !board) {
			// A filtered lookup can omit an edge. Recompute both the diagnostic
			// and the set of imported primitives after the second enumeration.
			const deep = (await boardItems(true)).filter(r => !state.cleanup?.some(q => q.id === r.id));
			if (deep.length >= items.length && outlineSignature(deep) !== outlineSignature(items)) {
				items = deep;
				collected = await collectEdges(items);
				structure = boardStructure(collected);
			}
		}
		const { edges, sources } = collected;
		const { members } = structure;
		let readIssue = structure.issue;
		const sketch = blank();
		const ends = new Map();
		// Use the same endpoint tolerance as closed-contour assembly; adjoining edges must edit together.
		const endpoint = (q) => {
			const tol = 0.00003;
			const x = Math.floor(q.x / tol);
			const y = Math.floor(q.y / tol);
			for (let i = x - 1; i <= x + 1; i++) {
				for (let j = y - 1; j <= y + 1; j++) {
					const match = ends.get(`${i},${j}`)?.find(id => dist(q, sketch.points[id]) <= tol);
					if (match)
						return match;
				}
			}
			const key = `${x},${y}`;
			const id = point(sketch, q);
			if (!ends.has(key))
				ends.set(key, []);
			ends.get(key).push(id);
			return id;
		};
		for (const id of members) {
			for (const eid of decodeSource(sketch, sources.get(id), endpoint))
				sketch.entities[eid].source = id;
		}
		for (const cutout of (state.owned || []).filter(r => r.kind === 'cutout')) {
			if (await inspect(cutout))
				decodeSource(sketch, await readableSource(cutout.source), endpoint);
		}
		try {
			boardContours(sketch);
		}
		catch (error) {
			readIssue ||= error.message;
		}
		if (readIssue)
			sketch.pcbReadIssue = readIssue;
		// Counts make a future "only a couple of fragments came in" report diagnosable instead
		// of guesswork: they separate an incomplete enumeration from a decoding failure.
		sketch.pcbReadReport = `${items.length} 个板框图元 / ${edges.length} 条边 / 导入 ${Object.keys(sketch.entities).length} 个实体`;
		sketch.pcbOutline = outlineSignature(items);
		sketch.pcbReadRevision = state.revision;
		return sketch;
	}
	async function placementPlan(sketch, items, outputs = pcbOutputs(sketch)) {
		const loops = outputs.filter(l => l.board);
		if (!loops.length)
			return { replace: [], preserved: 0, signature: null };
		const ownedIds = new Set(items.filter(r => (state.owned || []).some(old => old.id === r.id && same(old.source, r.source))).map(r => r.id));
		const pending = new Set((state.cleanup || []).map(r => r.id));
		const active = items.filter(r => !pending.has(r.id));
		const signature = outlineSignature(active);
		const expected = sketch.pcbReadRevision === state.placedFromRevision ? state.placedOutline : sketch.pcbOutline;
		if (sketch.pcbOutline && expected !== signature)
			throw new Error('PCB 板框在读取后发生变化，请重新读取板框');
		if (active.length && sketch.pcbOutline && outputs.some(output => !output.board)) {
			const draft = await readOutline(active);
			const original = draft.pcbReadIssue ? [] : pcbOutputs(draft).filter(output => output.board);
			if (original.length === loops.length && loops.every((loop, i) => same(loop.source, original[i].source))) {
				return { replace: [], preserved: 0, signature: JSON.stringify(active), artworkOnly: true };
			}
		}
		const foreign = active.filter(r => !ownedIds.has(r.id));
		if (!foreign.length)
			return { replace: [], preserved: 0, signature: JSON.stringify(active) };
		// A single SDK rectangle is already a complete outline, including in older clients without discretize().
		if (active.length === 1 && foreign[0].source[0] === 'R') {
			if (foreign[0].locked)
				throw new Error('已有外框包含锁定图元，请先在 PCB 中解锁');
			return { replace: foreign, preserved: 0, signature: JSON.stringify(active) };
		}
		const { rings, members, issue } = boardStructure(await collectEdges(active));
		const fromBoard = sketch.pcbOutline === signature;
		if (issue && !fromBoard)
			throw new Error(`原板框存在问题（${issue}），请先读取板框并修复`);
		const outer = fromBoard ? members : new Set(rings[0].segments.map(p => p.owner));
		const replace = foreign.filter(r => outer.has(r.id));
		if (replace.some(r => r.locked))
			throw new Error('已有外框包含锁定图元，请先在 PCB 中解锁');
		const kept = rings.slice(1).filter(l => l.segments.some(p => !ownedIds.has(p.owner) && !(fromBoard && outer.has(p.owner))));
		if (kept.some(l => l.segments.some(p => outer.has(p.owner))))
			throw new Error('已有外框与内槽共用同一 PCB 图元，请先在 PCB 中拆分');
		if (kept.length) {
			// A retained cutout must still be inside the replacement and clear of its other cutouts.
			const combined = classifyContours([...loops.flatMap((l, i) => l.segments.map(p => ({ ...p, replacementOuter: i === 0 }))), ...kept.flatMap(l => l.segments)]);
			if (!combined[0].segments.every(p => p.replacementOuter))
				throw new Error('新外框无法包含原有内槽');
		}
		const plan = { replace, preserved: kept.length, signature: JSON.stringify(active) };
		if (issue) {
			plan.repair = issue;
			plan.repairTarget = JSON.stringify(loops.map(loop => loop.source));
		}
		return plan;
	}
	async function reveal(outputs) {
		await check();
		const layers = [...new Set(outputs.map(item => item.layer))];
		if (api.pcb_Layer?.setLayerVisible)
			await optional(() => api.pcb_Layer.setLayerVisible(layers, false));
		if (outputs.every(o => o.board) && api.pcb_Document?.zoomToBoardOutline) {
			if (await optional(() => api.pcb_Document.zoomToBoardOutline()) === true)
				return;
		}
		if (!api.dmt_EditorControl?.zoomToRegion)
			return;
		const bounds = outputs.flatMap((o) => {
			if (o.segments)
				return o.segments.map(physicalBox);
			const [, x, y, text, height] = o.source;
			const radius = height * Math.max(1, text.length) * factor;
			return [{ minX: x * factor - radius, maxX: x * factor + radius, minY: y * factor - radius, maxY: y * factor + radius }];
		});
		const left = Math.min(...bounds.map(b => b.minX)) / factor;
		const right = Math.max(...bounds.map(b => b.maxX)) / factor;
		const top = Math.max(...bounds.map(b => b.maxY)) / factor;
		const bottom = Math.min(...bounds.map(b => b.minY)) / factor;
		const pad = Math.max(10, 0.12 * Math.max(right - left, top - bottom));
		await optional(() => api.dmt_EditorControl.zoomToRegion(left - pad, right + pad, top + pad, bottom - pad));
	}
	async function apply(sketch, approval, book, locate) {
		const outputs = pcbOutputs(sketch);
		const tracksBoard = outputs.some(output => output.board);
		await cleanup();
		const items = tracksBoard ? await boardItems() : [];
		if (!approval && !sketch.pcbOutline && items.some(r => !(state.owned || []).some(o => o.id === r.id && same(o.source, r.source))))
			throw new Error('该 PCB 已有其他板框，请预览并确认替换现有外框');
		const plan = await placementPlan(sketch, items, outputs);
		const hasBoard = tracksBoard && !plan.artworkOnly;
		const scope = r => isBoard(r) ? hasBoard : r.sheet === sheetId(sketch);
		const old = (state.owned || []).filter(scope);
		if (!approval && hasBoard && items.some(r => !old.some(o => o.id === r.id && same(o.source, r.source))))
			throw new Error('该 PCB 已有其他板框，请预览并确认替换现有外框');
		if (plan.repair && (!approval || approval.repair !== plan.repair || approval.repairTarget !== plan.repairTarget))
			throw new Error('请重新预览并确认修复原板框');
		if (approval && (approval.signature !== plan.signature || !!approval.artworkOnly !== !!plan.artworkOnly))
			throw new Error('已有板框在预览后发生变化，请重新确认放置');
		const loops = plan.artworkOnly ? outputs.filter(output => !output.board) : outputs;
		const axes = loops.some(l => l.segments) ? await frame() : null;
		for (const l of loops) {
			if (l.kind !== 'text')
				l.source = polygonCoordinates(l.source, axes);
		}
		const queue = loops.flatMap(l => old.some(r => r.logicalKind === l.kind && nativeLayer(r) === l.layer) ? nativeSegments(l) : [l]);
		const existing = [];
		for (const r of old) {
			const current = items.find(item => item.id === r.id);
			if (current && !same(current.source, r.source))
				continue;
			const item = await inspect(r);
			if (!item)
				continue;
			if (field(item, 'PrimitiveLock') && !queue.some(loop => loop.kind === r.kind && loop.layer === nativeLayer(r) && same(loop.source, r.sketchSource ?? r.source)))
				throw new Error('原板框或内槽已锁定，请先在 PCB 中解锁');
			existing.push(r);
		}
		const next = [];
		const fresh = [];
		try {
			for (let i = 0; i < queue.length; i++) {
				const loop = queue[i];
				const keep = existing.find(
					r => r.kind === loop.kind && nativeLayer(r) === loop.layer && !next.some(n => n.id === r.id) && same(r.sketchSource ?? r.source, loop.source),
				);
				if (keep) {
					await verifyGeometry(loop, keep);
					next.push(keep);
					continue;
				}
				await check();
				const sdk = engine(loop.kind);
				let item;
				try {
					if (!sdk?.create)
						throw new Error('此版本尚未实现对应的创建接口');
					if (loop.kind === 'line' || loop.kind === 'arc') {
						const p = loop.segments[0];
						const args = ['', loop.layer, p.a.x / factor, p.a.y / factor, p.b.x / factor, p.b.y / factor];
						const width = loop.layer === 11 ? 10 : 6;
						item = loop.kind === 'line'
							? await sdk.create(...args, width, false)
							: await sdk.create(...args, p.sw * 180 / Math.PI, width, undefined, false);
					}
					else if (loop.kind === 'text') {
						const [, x, y, text, height, rotation, mirror, font = 'default', width = height * 0.12, align = 3, inverted = false, expansion = 0] = loop.source;
						item = await sdk.create(loop.layer, x, y, text, font, height, width, align, rotation, inverted, expansion, mirror, false);
					}
					else {
						const math = api.pcb_MathPolygon;
						let poly = !Array.isArray(loop.source[0]) && math?.createPolygon
							? await optional(() => math.createPolygon(loop.source))
							: unsupported;
						if (poly === unsupported && math?.createComplexPolygon && !['outline', 'stroke'].includes(loop.kind)) {
							poly = await optional(() => math.createComplexPolygon(loop.source));
						}
						if (poly === unsupported)
							throw new Error('此版本尚未实现多边形构造');
						if (!poly)
							throw new Error('无法解析轮廓');
						if (loop.kind === 'outline' || loop.kind === 'stroke')
							item = await sdk.create('', loop.layer, poly, loop.kind === 'outline' ? 10 : 6, false);
						else if (loop.kind === 'keepout')
							item = await sdk.create(loop.layer, poly, [2, 5, 6, 7, 8], '', 0, false);
						else item = await sdk.create(loop.layer, poly, '', 0, 0, false);
					}
				}
				catch (err) {
					if (notImplemented(err) && ['outline', 'stroke'].includes(loop.kind)) {
						queue.splice(i, 1, ...nativeSegments(loop));
						i--;
						continue;
					}
					throw Object.assign(new Error(`创建${displayKind[loop.logicalKind || loop.kind] || '图元'}失败（PCB 层 ${loop.layer}）：${err.message}`), { ids: loop.segments?.map(p => p.owner) ?? [loop.owner] });
				}
				if (!item)
					throw new Error(`嘉立创 EDA 未创建${displayKind[loop.kind]}`);
				const record = { kind: loop.kind, layer: loop.layer, board: !!loop.board, logicalKind: loop.logicalKind, sheet: sheetId(sketch), id: itemId(single(item)), source: loop.source };
				if (!record.id)
					throw new Error('EDA 未返回新图元编号');
				if (items.some(r => r.id === record.id) || state.owned?.some(r => r.id === record.id) || fresh.some(r => r.id === record.id))
					throw new Error(`EDA 返回已有图元编号 ${record.id}，已停止放置`);
				fresh.push(record);
				await write({ ...state, cleanup: copy(fresh) }, true);
				const created = await inspect(record, true);
				if (!same(record.source, loop.source)) {
					record.sketchSource = loop.source;
					await write({ ...state, cleanup: copy(fresh) }, true);
				}
				await verifyGeometry(loop, record, created);
				next.push(record);
			}
			const freshIds = new Set(fresh.map(r => r.id));
			const all = tracksBoard ? await boardItems() : [];
			const atCommit = all.filter(r => !freshIds.has(r.id));
			if (tracksBoard && JSON.stringify(atCommit) !== plan.signature)
				throw new Error('已有板框在放置期间发生变化，已取消放置');
			const removed = [...existing.filter(r => !next.some(n => n.id === r.id)), ...plan.replace];
			await write({
				...state,
				owned: [...(state.owned || []).filter(r => !scope(r)), ...next],
				placedOutline: hasBoard ? outlineSignature(all.filter(r => !removed.some(q => q.id === r.id))) : state.placedOutline,
				placedFromRevision: hasBoard ? sketch.pcbReadRevision : state.placedFromRevision,
				sketch: copy(book),
				cleanup: removed,
			});
		}
		catch (error) {
			for (const r of fresh.filter(r => !state.cleanup?.some(q => q.id === r.id))) {
				const item = await inspect(r);
				await check();
				if (!item || field(item, 'PrimitiveLock') || await engine(r.kind).delete(r.id) !== true)
					throw new Error(`放置中断，图元 ${r.id} 未能回滚，请在 PCB 中核对`);
			}
			await cleanup();
			throw error;
		}
		await cleanup();
		let viewWarning = '';
		if (locate) {
			try {
				await reveal(loops);
			}
			catch {
				viewWarning = '。图元已写入，EDA 未能切换视图';
			}
		}
		return { total: next.length, holes: next.filter(r => r.kind === 'cutout' || r.kind === 'slot').length, viewWarning };
	}
	return {
		name: info.name || info.title || 'PCB',
		layoutKey: `${key}:window-transition`,
		get revision() { return state.revision; },
		sketch: copy(state.sketch),
		hasDraft: !!raw,
		readOutline: () => serial(() => readOutline()),
		save: d => serial(() => write({ ...state, sketch: copy(d) })),
		preview: d => serial(async () => {
			const outputs = pcbOutputs(d);
			return placementPlan(d, outputs.some(l => l.board) ? await boardItems() : [], outputs);
		}),
		place: (d, approval, book = d, locate = false) => serial(() => apply(copy(d), approval, book, locate)),
		async selectedSources() {
			await check();
			const items = await api.pcb_SelectControl.getAllSelectedPrimitives();
			const result = [];
			for (const p of items) {
				const collect = (source) => {
					if (Array.isArray(source))
						result.push({ id: String(itemId(p)), source });
				};
				if (polygonOf(p, 'outline') || polygonOf(p, 'cutout')) {
					const kind = polygonOf(p, 'outline') ? 'outline' : 'cutout';
					const board = Number(field(p, 'Layer')) === 11 && itemId(p);
					const record = board ? await boardRecord(primitiveKind(p) || kind, p) : null;
					if (board && !record)
						throw new Error('无法回读选中的板框图元，请重新选择');
					collect(await readableSource(record ? record.source : recordSource(p, kind)));
				}
				else if (Number.isFinite(field(p, 'StartX'))) {
					collect(recordSource(p, field(p, 'ArcAngle') == null ? 'line' : 'arc'));
				}
			}
			await check();
			if (!result.length)
				throw new Error('请在 PCB 中选中可转换的线、圆弧或多段线');
			return result;
		},
	};
}

export { decodeSource, openHost };
