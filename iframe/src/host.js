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
	validate,
	xy,
} from './geometry.js';
import { nativeEditSource } from './in-place-source.js';
import { recoverPcbArcs } from './pcb-arc-recovery.js';
import { inPlaceOutputs, keepoutLayer, layerLabel, nativeTextStyle, pcbOutputs, readLayerKey, readLayerName } from './pcb-layers.js';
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
// SDK 的多边形坐标数组与原生线段端点可能采用不同的 Y 轴方向。
// 用偏离原点的矩形和半圆探测两种坐标约定，无需在 PCB 上创建图元。
async function polygonFrame(math, version) {
	// 旧版客户端即使不支持多边形采样，也可能返回 Y 轴向上的原生矩形。
	// 在 3.2 和 4.1 中，源坐标和图元包围盒均以 Y 轴向上为正，L 路径也遵循该约定。
	// 在 4.1.128 中，discretize() 可能只提供接口，调用时直接抛出异常。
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
	// 填充或禁止区域的整圆常由同一子路径内两个同向半圆表示。
	// 只处理严格闭合的整条子路径，避免引入两个可移动的接缝。
	// 原位绑定仍保存未经转换的 SDK 路径，未改形状时沿用原始数据。
	if (endpoint && ['ARC', 'CARC'].includes(source[2]) && Math.abs(source[3]) === 180
		&& (source.length === 9 || (source.length === 10 && ['ARC', 'CARC'].includes(source[6])))
		&& source.at(-3) === source[3] && source.at(-2) === source[0] && source.at(-1) === source[1]) {
		const b = loc(source[4], source[5]);
		newEdge('circle', [mix(a, b, 0.5)], { r: dist(a, b) / 2 });
		return ids;
	}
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
const referenceLayers = { silkTop: 3, silkBottom: 4, maskTop: 5, maskBottom: 6, cutout: 12, keepout: 12 };
// 旧草稿可能已清空，但 PCB 上仍保留上次放置的图元。只有整层缺少本地绘图时，
// 才在打开或重新读取时将该层作为 PCB 原件保留。局部修改和删除仍沿用原有规则。
function retainedArtwork(owned, sheet) {
	if (!sheet)
		return [];
	const bound = new Set(sheet.pcbEdits?.flatMap(edit => edit.members));
	const local = new Set(Object.values(sheet.entities)
		.filter(e => !e.construction && !bound.has(e.id))
		.map(e => e.layer));
	for (const p of sheet.patterns) {
		if (p.layer) {
			local.add(p.layer);
		}
		else {
			for (const id of p.seeds || []) local.add(sheet.entities[id]?.layer);
		}
	}
	const retained = new Set(sheet.pcbRetained);
	return (owned || []).filter((r) => {
		if (isBoard(r) || r.sheet !== sheetId(sheet) || !r.source || !r.layer)
			return false;
		const key = r.kind === 'keepout' ? keepoutLayer(r.layer) : Object.keys(referenceLayers).find(k => k !== 'keepout' && referenceLayers[k] === r.layer);
		return key && (retained.has(r.id) || !local.has(key));
	});
}
function editSource(item, kind) {
	const src = copy(recordSource(item, kind));
	if (kind === 'text') {
		src[5] ??= 0;
		src[6] = !!src[6];
	}
	return src;
}
function editProperties(item, kind) {
	if (kind === 'text')
		return null;
	return [field(item, 'LineWidth') ?? null, field(item, 'Net') ?? '', field(item, 'FillMode') ?? null, kind === 'keepout' ? [field(item, 'RuleType')].flat().map(Number).sort() : null];
}
// 只提交有改动的字段，平移文字时尤其要保留原字体和对齐方式。
function textFields([, x, y, text, fontSize, rotation, mirror, fontFamily = 'default', lineWidth = fontSize * 0.12, alignMode = 3, reverse = false, expansion = 0]) {
	return { x, y, text, fontSize, rotation, mirror, fontFamily, lineWidth, alignMode, reverse, expansion };
}
async function editPatch(math, kind, before, after) {
	if (kind === 'text') {
		const original = textFields(before);
		return Object.fromEntries(Object.entries(textFields(after)).filter(([key, value]) =>
			typeof value === 'number' ? Math.abs(original[key] - value) >= 0.001 : original[key] !== value));
	}
	if (kind === 'line' || kind === 'arc') {
		const patch = { startX: after[0], startY: after[1], endX: after.at(-2), endY: after.at(-1) };
		if (kind === 'arc' && Math.abs(before[3] - after[3]) >= 1e-8)
			patch.arcAngle = after[3];
		return patch;
	}
	const polygon = Array.isArray(after[0]) ? await math.createComplexPolygon(after) : await math.createPolygon(after);
	if (!polygon)
		throw new Error('无法解析原图元的轮廓');
	return kind === 'stroke' ? { polygon } : { complexPolygon: polygon };
}
function referenceLayerMatches(key, layer) {
	return key === 'keepout' ? !!keepoutLayer(layer) : layer === referenceLayers[key];
}
async function referenceRows(sdk, kind, layer) {
	const args = kind === 'keepout' ? [] : ['line', 'arc', 'stroke'].includes(kind) ? [undefined, layer] : [layer];
	let rows;
	for (const method of ['getAll', 'getAllPrimitiveId']) {
		if (!sdk?.[method])
			continue;
		try {
			const list = await sdk[method](...args);
			if (Array.isArray(list)) {
				rows = list;
				if (list.length)
					break;
			}
		}
		catch { /* 某些版本只支持列举图元 ID。 */ }
	}
	return rows;
}
function readReferenceText(d, item, layer) {
	const [x, y, height, rotation = 0, width, expansion = 0] = ['X', 'Y', 'FontSize', 'Rotation', 'LineWidth', 'Expansion'].map(key => field(item, key));
	if (![x, y, height, rotation, expansion].every(Number.isFinite))
		throw new Error('文字数据不完整');
	const align = Number(field(item, 'AlignMode'));
	const anchor = point(d, xy(x * factor, y * factor));
	entity(d, 'text', [anchor], {
		text: field(item, 'Text'),
		height: height * factor,
		textUnit: 'mm',
		rotation,
		flipped: !!field(item, 'Mirror') !== (layer === 'silkBottom' || layer === 'maskBottom'),
		textStyle: {
			mode: 'native',
			font: field(item, 'FontFamily') || 'default',
			align: Number.isInteger(align) && align >= 1 && align <= 9 ? align : 3,
			reverse: !!field(item, 'Reverse'),
			expansion: expansion * factor,
			lineWidth: Number.isFinite(width) && width > 0 ? width * factor : null,
		},
	});
}
// 同一块 PCB 放置图元或回滚时，必须阻止其他编辑器同时保存。
// Web Locks 也能协调同源的不同 iframe。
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
			// 受限的 WebView 可能暴露该接口，却拒绝实际调用。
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
	// 旧草图的顶底层禁止区域共用 keepout 键，只在有单层记录时恢复层别。
	for (const sheet of sheets(state.sketch)) {
		for (const edit of sheet.pcbEdits || []) {
			if (edit.kind === 'keepout' && edit.key === 'keepout' && [1, 2].includes(edit.layer)) {
				edit.key = keepoutLayer(edit.layer);
				for (const id of edit.members || []) {
					if (sheet.entities[id]?.layer === 'keepout')
						sheet.entities[id].layer = edit.key;
				}
			}
		}
		for (const entity of Object.values(sheet.entities)) {
			if (entity.layer === 'keepout' && entity.singleLayerKeepout && [1, 2].includes(entity.pcbLayerId))
				entity.layer = keepoutLayer(entity.pcbLayerId);
		}
	}
	const opened = copy(state.sketch);
	for (const sheet of [opened, ...(opened.otherSheets || [])]) {
		const ids = retainedArtwork(state.owned, sheet).map(r => r.id);
		if (ids.length)
			sheet.pcbRetained = ids;
		else
			delete sheet.pcbRetained;
	}
	const serial = fn => withDocumentLock(key, fn);
	let editableLayers;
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
		// 切换标签页时，之前发起的 create() 可能尚未完成。
		// 即使当前已切换到其他 PCB，也要把返回的 ID 记到原文档名下。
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
		// PCB 修改成功后，若存储偶尔写入失败，仍需保留新图元的 ID，
		// 并确保已删除的图元能从待处理列表移除。重试时只写入同一份操作日志快照，
		// 切勿重复执行 PCB 操作或写入过期的保存内容。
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
			// 在 3.2 中，创建操作可能先返回 ID，稍后 PCB 查询索引才会更新。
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
			// SDK 查询失败也可能返回空结果。只有 delete() 确认成功删除指定 ID 后，
			// 才能清除对应的操作日志。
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
					// 删除成功后，即使切换文档或查询出错，
					// 也要确保待处理记录仍可清除。
					await write({ ...state, cleanup: state.cleanup.map(q => q.id === r.id ? { ...q, deleteAcknowledged: true } : q) }, true);
					throw error;
				}
			}
			await write({ ...state, cleanup: state.cleanup.filter(q => q.id !== r.id) }, true);
		}
	}
	// 用客户端提供的几何接口对比重新读取的 PCB 图元和草图中的几何形状。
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
			// 按接口约定，图元没有可测量的包围盒时也可能返回 undefined。
			if (bounds === unsupported || bounds == null)
				return;
			const boxes = loop.segments.map(physicalBox);
			const expected = {
				minX: Math.min(...boxes.map(b => b.minX)),
				minY: Math.min(...boxes.map(b => b.minY)),
				maxX: Math.max(...boxes.map(b => b.maxX)),
				maxY: Math.max(...boxes.map(b => b.maxY)),
			};
			// 只有独立采样同时验证了最小值和最大值，才能按镜像坐标解释包围盒。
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
					// 这些只是候选 ID，使用前须重新读取当前图元。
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
		// SDK 查询填充图元时不支持按第 11 层筛选。
		// 某些旧版 PCB 的填充图元仍可通过不筛选图层的列表读取。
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
		// 在 4.1.128 中，getAll() 即使按层筛选也可能截断多边形路径。
		// 只对候选板框多边形逐个请求完整的几何数据。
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
			// 即使外框是普通折线，独立内环也可能由旧版填充图元构成。
			// 先按图层筛选填充图元列表。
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
					// 按 ID 查询时，返回内容常与完整图元列表重复。
					// 不筛选图层时，还会包含 PCB 上所有无关的填充图元。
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
			// 深度读取时需复核筛选结果，否则无法发现接口在传入 (undefined, 11) 时
			// 只返回少量图元却不报错的情况。先收集图层信息，再查询仅有 ID 的图元，
			// 避免为无关图层的图元逐个发起跨进程调用。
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
		// 以文档源数据为准，但读取开销较大。仅当快速枚举没有结果、
		// 缺少某一整类图元或调用方明确要求时才读取源数据。
		// 显式请求可用于排查快速枚举中难以察觉的部分遗漏。
		const fromFile = deep || !rowsById.size || unavailable.length ? await documentBoardIds() : null;
		if (unavailable.length && !fromFile)
			throw new Error(`当前 EDA 无法列出板框${unavailable.join('、')}`);
		// 深度读取也会检查手动选择的图元。若接口无法列出某个板框，
		// 可先在 PCB 中选中它再导入。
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
				catch { /* 单个选中图元读取失败时，继续读取其余图元。 */ }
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
			const source = ['line', 'arc'].includes(r.kind) ? r.source : await readableSource(r.source);
			sources.set(r.id, source);
			for (const id of decodeSource(geometry, source))
				edges.push(...curvePieces(geometry, geometry.entities[id]).map(p => ({ ...p, owner: r.id })));
		}
		return { edges, sources };
	}
	async function referenceItem(draft, key, kind, row, skip, edit, warnings, retained) {
		const id = itemId(row);
		const listed = field(row, 'Layer');
		if (skip.has(id) || (listed != null && !referenceLayerMatches(key, Number(listed))))
			return;
		// 即使按图层筛选，getAll() 仍可能截断多边形路径。
		const polygon = !['text', 'line', 'arc'].includes(kind);
		const refresh = listed == null || (polygon && (engine(kind).get || api.pcb_Primitive?.getPrimitivesByPrimitiveId));
		const item = refresh && id ? await getItem(kind, id, Number(listed ?? referenceLayers[key])) : row;
		if (!id || !item || itemId(item) !== id || field(item, 'Layer') == null)
			throw new Error('PCB 图元无法按编号回读');
		const layer = Number(field(item, 'Layer'));
		if (!referenceLayerMatches(key, layer))
			return;
		const type = String(field(item, 'PrimitiveType') || '').toLowerCase();
		if (kind === 'slot' && ((type && type !== 'fill') || field(item, 'Net') || Number(field(item, 'FillMode') ?? 0) !== 0))
			return;
		const meta = { layer: key, source: id, pcbLayerId: layer };
		if (kind === 'keepout') {
			// 规则 9 表示约束区域，应从禁止区域中排除。
			const rules = field(item, 'RuleType');
			if (rules == null)
				throw new Error('区域没有规则类型');
			meta.ruleTypes = [rules].flat().map(Number).filter(n => [2, 5, 6, 7, 8].includes(n));
			if ((type && type !== 'region') || !meta.ruleTypes.length)
				return;
			meta.layer = keepoutLayer(layer);
			meta.singleLayerKeepout = layer !== 12;
		}
		// 先验证整个图元，再添加它的各条边。
		const part = blank();
		part.seq = draft.seq;
		if (kind === 'text') {
			readReferenceText(part, item, key);
		}
		else {
			const src = recordSource(item, kind);
			if (kind === 'arc' && !Number.isFinite(src[3]))
				throw new Error('圆弧角度无效');
			const ends = new Map();
			decodeSource(part, polygon ? recoverPcbArcs(await readableSource(src)) : src, (q) => {
				const tag = `${q.x},${q.y}`;
				if (!ends.has(tag))
					ends.set(tag, point(part, q));
				return ends.get(tag);
			});
		}
		if (!Object.keys(part.entities).length)
			throw new Error('图元没有可读取的几何');
		validate(part);
		for (const e of Object.values(part.entities))
			Object.assign(e, meta);
		if (edit) {
			try {
				if (field(item, 'PrimitiveLock') || field(row, 'PrimitiveLock'))
					throw new Error('已锁定');
				if (typeof engine(kind).modify !== 'function')
					throw new Error('当前 EDA 缺少修改接口');
				if (!retained.has(id) && state.owned?.some(r => r.id === id))
					throw new Error('由其他草图管理');
				const binding = {
					id,
					key: meta.layer,
					kind,
					layer,
					members: Object.keys(part.entities),
					document: info.uuid,
					stamp: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
					original: editSource(item, kind),
					properties: editProperties(item, kind),
				};
				binding.baseline = inPlaceOutputs({ ...part, pcbEdits: [binding] })[0].source;
				(draft.pcbEdits ??= []).push(binding);
			}
			catch (error) {
				warnings.push(`${layerLabel(meta.layer, layer)}图元 ${id} 仅参考（${error.message}）`);
			}
		}
		Object.assign(draft.points, part.points);
		Object.assign(draft.entities, part.entities);
		draft.seq = part.seq;
		skip.add(id);
	}
	// 参考图形单独重建。不要将这些记录加入板框清单、
	// 图元归属列表、恢复点或保存的草图集。
	async function readLayers(keys, currentSheetId, editKeys, current) {
		await check();
		const draft = blank();
		const warnings = [];
		const sheet = current ?? sheets(state.sketch).find(s => sheetId(s) === currentSheetId);
		const records = retainedArtwork(state.owned, sheet);
		const retained = new Set(records.map(r => r.id));
		if (retained.size)
			draft.pcbRetained = [...retained];
		const skip = new Set((state.owned || []).filter(r => isBoard(r) || ((r.sheet || 'main') === currentSheetId && !retained.has(r.id))).map(r => r.id));
		for (const r of state.cleanup || []) skip.add(r.id);
		const kinds = { line: '直线', arc: '圆弧', stroke: '多段线', mask: '填充', text: '文字', slot: '挖槽', keepout: '禁止区域' };
		for (const key of new Set(keys)) {
			if (!Object.hasOwn(referenceLayers, key))
				throw new Error('未知的 PCB 参考图层');
			const layer = referenceLayers[key];
			const missing = [];
			let skipped = 0;
			for (const kind of layer === 12 ? [key === 'cutout' ? 'slot' : 'keepout'] : ['line', 'arc', 'stroke', 'mask', 'text']) {
				const rows = await referenceRows(engine(kind), kind, layer);
				// 列表可能漏项。旧记录只用于补查 ID，几何、锁定状态和层别必须来自当前 PCB。
				const ids = new Set(rows?.map(itemId));
				const extra = records.filter(r => (r.kind === 'textFill' ? 'mask' : r.kind) === kind
					&& referenceLayerMatches(key, r.layer) && !ids.has(r.id)).map(r => r.id);
				if (!rows)
					missing.push(kinds[kind]);
				for (const row of [...(rows || []), ...extra]) {
					try {
						await referenceItem(draft, key, kind, row, skip, editKeys.includes(key), warnings, retained);
					}
					catch { skipped++; }
				}
			}
			const label = readLayerName(key);
			if (missing.length)
				warnings.push(`${label}无法枚举${missing.join('、')}`);
			if (skipped)
				warnings.push(`${label}跳过 ${skipped} 个无法读取的图元`);
		}
		await check();
		return { draft, warnings };
	}
	// 多个环共用同一 PCB 图元时，整体导入该图元。独立内环留在 PCB 上。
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
			// 孤立的开放边不应导致独立闭合的内环
			// 被纳入外框的替换范围。
			try {
				const closed = [];
				const open = [];
				for (const path of chains(edges)) {
					const loop = path[0].k === 'C' || dist(path[0].a, path.at(-1).b) < 0.00003;
					(loop ? closed : open).push(...path);
				}
				if (closed.length && open.length) {
					// 仅为判断包含关系，临时补齐单个开放外框的缺边。
					// 该辅助边不参与导入或输出。
					if (open.length > 1 && open.every((edge, i) => !i || dist(open[i - 1].b, edge.a) < 0.00003)) {
						const bridge = { k: 'L', a: open.at(-1).b, b: open[0].a, owner: open[0].owner, testBridge: true };
						try {
							const rings = classifyContours([...open, bridge, ...closed]);
							if (rings[0].segments.some(p => p.testBridge))
								return { rings, members: outlineMembers(rings), issue: error.message };
						}
						catch { /* 这里只能识别独立闭合的轮廓。 */ }
					}
					const rings = classifyContours(closed);
					const members = outlineMembers(rings);
					for (const edge of open)
						members.add(edge.owner);
					return { rings, members, issue: error.message };
				}
			}
			catch { /* 无法明确判断闭合轮廓，显示全部图元供手动修复。 */ }
			const issue = error.similarContours
				? `疑似重复轮廓，原图交点 X ${Number(error.at.x.toFixed(5))}，Y ${Number(error.at.y.toFixed(5))} mm`
				: error.message;
			return { rings: [], members: new Set(sources.keys()), issue };
		}
	}
	async function readOutline(board = null, snapshot = null) {
		let items = (board ?? await boardItems()).filter(r => !state.cleanup?.some(q => q.id === r.id));
		if (!items.length)
			return null;
		// 板框有开口或分叉时也要允许导入，便于用户修复。
		// 导入全部板框图元并提示缺陷。
		let collected = await collectEdges(items);
		let structure = boardStructure(collected);
		if (structure.issue && !board) {
			// 按层筛选可能漏掉边。第二次枚举后，重新计算
			// 诊断结果和要导入的图元集合。
			const deep = (await boardItems(true)).filter(r => !state.cleanup?.some(q => q.id === r.id));
			if (deep.length >= items.length && outlineSignature(deep) !== outlineSignature(items)) {
				items = deep;
				collected = await collectEdges(items);
				structure = boardStructure(collected);
			}
		}
		const { edges, sources } = collected;
		const { members } = structure;
		if (snapshot) {
			snapshot.signature = JSON.stringify(items);
			snapshot.independent = edges.filter(p => !members.has(p.owner));
			snapshot.cutouts = [];
		}
		const parts = [...members].map(id => ({ id, source: sources.get(id) }));
		for (const cutout of (state.owned || []).filter(r => r.kind === 'cutout')) {
			const item = await inspect(cutout);
			if (item)
				parts.push({ source: await readableSource(cutout.source) });
			if (snapshot) {
				if (item)
					snapshot.cutouts.push([cutout.id, recordSource(item, cutout.kind), !!field(item, 'PrimitiveLock')]);
				else snapshot.missing = true;
			}
		}
		const raw = decodeOutline(parts);
		const reduced = parts.map(p => ({ ...p, source: recoverPcbArcs(p.source) }));
		let selected = raw;
		if (reduced.some((p, i) => p.source !== parts[i].source)) {
			// 拟合只作用于可编辑副本。保留原始备份，不能用回弧消除真实的相交警告。
			const candidate = decodeOutline(reduced);
			if ((!raw.error && !candidate.error) || (raw.error?.similarContours && candidate.error?.similarContours
				&& raw.owners.every((id, i) => id && id === candidate.owners[i]))) {
				selected = candidate;
				if (snapshot)
					snapshot.originalDraft = raw.sketch;
			}
		}
		const { sketch, error } = selected;
		const readIssue = structure.issue || error?.message;
		if (readIssue)
			sketch.pcbReadIssue = readIssue;
		sketch.pcbReadReport = `${items.length} 个板框图元 / ${edges.length} 条边 / 导入 ${Object.keys(sketch.entities).length} 个实体`;
		if (selected !== raw)
			sketch.pcbArcsRecovered = true;
		sketch.pcbOutline = outlineSignature(items);
		sketch.pcbReadRevision = state.revision;
		if (snapshot?.originalDraft) {
			snapshot.originalDraft.pcbOutline = sketch.pcbOutline;
			snapshot.originalDraft.pcbReadRevision = sketch.pcbReadRevision;
		}
		return sketch;
	}
	function decodeOutline(parts) {
		const sketch = blank();
		const ends = new Map();
		// 沿用组装闭合轮廓时的端点容差，使相邻的边能联动编辑。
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
		for (const { id, source } of parts) {
			for (const eid of decodeSource(sketch, source, endpoint)) {
				if (id)
					sketch.entities[eid].source = id;
			}
		}
		try {
			boardContours(sketch);
		}
		catch (error) {
			return { sketch, error, owners: error.ids?.map(id => sketch.entities[id]?.source).sort() };
		}
		return { sketch };
	}
	// 这些引用仅在当前窗口有效，不写入草稿或放置日志。
	// 手动保存的恢复点始终与首次读取的快照分开保留。
	let initial, manual, candidate, latest;
	let released = false;
	let sequence = 0;
	function checkpoint(draft, snapshot) {
		if (released)
			throw new Error('板框备份已释放');
		if (state.cleanup?.length)
			throw new Error('有未清理的 PCB 图元');
		if (!draft)
			throw new Error('PCB 没有板框');
		if (draft.pcbReadIssue || snapshot.missing)
			throw new Error(draft.pcbReadIssue || '板框内槽无法回读');
		draft = snapshot.originalDraft ?? draft;
		// 导入时，旋转过的 SDK 矩形与三次曲线路径采用近似几何。
		const approximate = path => Array.isArray(path[0]) ? path.some(approximate) : (path[0] === 'R' && path[5]) || path.includes('C');
		if (JSON.parse(draft.pcbOutline).some(([, , path]) => approximate(path)))
			throw new Error('板框包含只能离散读取的曲线');
		const segments = pcbOutputs(draft).flatMap(loop => loop.segments);
		return { draft: copy(draft), segments, independent: snapshot.independent, createdAt: Date.now() };
	}
	const summary = point => point?.draft ? { segments: copy([...point.segments, ...point.independent]), createdAt: point.createdAt } : null;
	const checkpoints = () => ({ initial: summary(initial), manual: summary(manual) });
	const selected = which => which === 'manual' ? manual : which === 'initial' ? initial : null;
	function recoveryState(which = 'initial') {
		const point = selected(which);
		let reason = '';
		if (released)
			reason = '板框备份已释放';
		else if (!point?.draft)
			reason = point?.reason || (which === 'manual' ? '尚未保存手动备份' : '尚未读取初始板框');
		else if (state.cleanup?.length)
			reason = '有未完成的 PCB 清理，请先核对板框';
		else if (!latest || point.waiting)
			reason = '下次放置板框后可恢复';
		else if (latest.restored === which)
			reason = '已恢复此板框';
		return { available: !!point?.draft, canRestore: !reason, reason };
	}
	async function readCurrent() {
		if (initial || released)
			return readOutline();
		const snapshot = {};
		const draft = await readOutline(null, snapshot);
		try {
			initial = checkpoint(draft, snapshot);
		}
		catch (error) {
			initial = { reason: `无法备份初始板框：${error.message}` };
		}
		return draft;
	}
	async function captureBaseline() {
		if (!initial && !released) {
			try {
				await readCurrent();
			}
			catch (error) {
				initial = { reason: `无法备份初始板框：${error.message}` };
			}
		}
		return recoveryState();
	}
	async function currentCheckpoint() {
		const snapshot = {};
		const draft = await readOutline(null, snapshot);
		await check();
		const point = checkpoint(draft, snapshot);
		return { point, signature: snapshot.signature, cutouts: JSON.stringify(snapshot.cutouts) };
	}
	async function previewCheckpoint() {
		candidate = null;
		await captureBaseline();
		candidate = await currentCheckpoint();
		return { id: ++sequence, ...summary(candidate.point) };
	}
	async function commitCheckpoint(preview) {
		const pending = candidate;
		if (!pending || preview?.id !== sequence || preview.createdAt !== pending.point.createdAt
			|| JSON.stringify(preview.segments) !== JSON.stringify(summary(pending.point).segments)) {
			throw new Error('板框备份预览已失效，请重新读取');
		}
		candidate = null;
		const current = await currentCheckpoint();
		if (pending.signature !== current.signature || pending.cutouts !== current.cutouts)
			throw new Error('预览后 PCB 板框或内槽已变化，请重新读取');
		if (latest && (latest.signature !== current.signature || JSON.stringify(latest.cutouts.map(r => [r.id, r.source, false])) !== current.cutouts))
			latest = null;
		manual = { ...current.point, waiting: true };
		return checkpoints();
	}
	function recoveryPreview(which = 'initial') {
		if (!recoveryState(which).canRestore)
			return null;
		return copy({ before: [...latest.segments, ...latest.retained], after: [...selected(which).segments, ...latest.retained] });
	}
	async function checkCutouts(records) {
		for (const r of records) {
			const item = await inspect(r);
			if (!item || field(item, 'PrimitiveLock') || JSON.stringify(recordSource(item, r.kind)) !== JSON.stringify(r.source))
				throw new Error('板框内槽已变化、锁定或无法回读，已停止恢复');
		}
	}
	async function restoreBaseline(book, locate, which) {
		const status = recoveryState(which);
		if (!status.canRestore)
			throw new Error(status.reason);
		const source = sheets(book).find(s => sheetId(s) === latest.sheet);
		const target = copy(selected(which).draft);
		target.sheetId = latest.sheet;
		target.pcbOutline = state.placedOutline;
		target.pcbReadRevision = source?.pcbOutline === state.placedOutline ? source.pcbReadRevision : state.placedFromRevision;
		return apply(target, latest, book, locate, which);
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
		const artwork = outputs.some(output => !output.board);
		if (active.length && sketch.pcbOutline && (artwork || sketch.pcbArcsRecovered)) {
			const draft = await readOutline(active);
			const original = draft.pcbReadIssue ? [] : pcbOutputs(draft).filter(output => output.board);
			if ((artwork || draft.pcbArcsRecovered) && original.length === loops.length && loops.every((loop, i) => same(loop.source, original[i].source))) {
				return { replace: [], preserved: 0, signature: JSON.stringify(active), artworkOnly: true };
			}
		}
		const foreign = active.filter(r => !ownedIds.has(r.id));
		if (!foreign.length)
			return { replace: [], preserved: 0, signature: JSON.stringify(active) };
		// 单个 SDK 矩形本身就是完整外框，即使旧客户端没有 discretize() 也可识别。
		if (active.length === 1 && foreign[0].source[0] === 'R') {
			if (foreign[0].locked)
				throw new Error('已有外框包含锁定图元，请先在 PCB 中解锁');
			return { replace: foreign, preserved: 0, signature: JSON.stringify(active) };
		}
		const geometry = await collectEdges(active);
		const { rings, members, issue } = boardStructure(geometry);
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
			// 保留的内槽须位于新外框内，且与其他内槽互不相交。
			const combined = classifyContours([...loops.flatMap((l, i) => l.segments.map(p => ({ ...p, replacementOuter: i === 0 }))), ...kept.flatMap(l => l.segments)]);
			if (!combined[0].segments.every(p => p.replacementOuter))
				throw new Error('新外框无法包含原有内槽');
		}
		const plan = {
			replace,
			preserved: kept.length,
			signature: JSON.stringify(active),
			before: geometry.edges,
			retained: kept.flatMap(l => l.segments),
		};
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
	// 导入的原图元不进入创建或删除队列。单独记录上次确认的源数据，
	// 使撤销草图编辑时仍能正确追踪 PCB 图元。
	async function readOriginal(edit) {
		await check();
		const item = await getItem(edit.kind, edit.id, edit.layer);
		if (!item || itemId(item) !== edit.id)
			throw new Error('原图元已删除或无法回读');
		if (field(item, 'PrimitiveLock'))
			throw new Error('原图元已锁定');
		if (Number(field(item, 'Layer')) !== edit.layer || !sameProperties(item, edit))
			throw new Error('原图层、规则或样式已改变');
		return editSource(item, edit.kind);
	}
	function sameProperties(item, edit) {
		return JSON.stringify(editProperties(item, edit.kind)) === JSON.stringify(edit.properties);
	}
	function editError(edit, error) {
		const label = edit.kind === 'text' ? `「${edit.original[3].slice(0, 25)}」` : '图元';
		return Object.assign(new Error(`${layerLabel(edit.key, edit.layer)}${label} ${edit.id}：${error.message}。请重新读取后核对`), { ids: edit.members, entityIds: edit.members });
	}
	async function prepareEdits(outputs, sketch) {
		const edits = [];
		const last = new Map((state.inPlace || []).map(r => [r.stamp, r]));
		for (const output of outputs) {
			const edit = output.inPlace;
			if (!edit)
				continue;
			try {
				const committed = last.get(edit.stamp);
				if (!edit.stamp || edit.document !== info.uuid || (committed && committed.id !== edit.id)
					|| state.owned?.some(r => r.id === edit.id && (isBoard(r) || r.sheet !== sheetId(sketch)
						|| r.layer !== edit.layer || !sketch.pcbRetained?.includes(r.id))) || state.cleanup?.some(r => r.id === edit.id)) {
					throw new Error('原图元归属已改变');
				}
				if (same(output.source, committed?.intent ?? edit.baseline))
					continue;
				if (editableLayers && !editableLayers.has(readLayerKey(edit.key)))
					throw new Error('该层未开启原位编辑');
				const before = committed?.source ?? edit.original;
				if (!same(await readOriginal(edit), before))
					throw new Error('原图元已被外部修改');
				const after = nativeEditSource(output, await frame(), same, polygonCoordinates);
				if (!engine(edit.kind)?.modify)
					throw new Error('当前 EDA 缺少原位修改接口');
				edits.push({ edit, output, before, after });
			}
			catch (error) {
				throw editError(edit, error);
			}
		}
		return edits;
	}
	const editSignature = edits => JSON.stringify(edits.map(({ edit, before, after }) => [edit.id, edit.stamp, before, after]));
	async function modifyOriginal(change, rollback = false) {
		const { edit, before, after } = change;
		const from = rollback ? after : before;
		const to = rollback ? before : after;
		try {
			const patch = await editPatch(api.pcb_MathPolygon, edit.kind, from, to);
			const current = await readOriginal(edit);
			if (rollback && same(current, to))
				return;
			if (!same(current, from))
				throw new Error('原图元已在放置期间被外部修改');
			await check();
			change.attempted = true;
			const result = await engine(edit.kind).modify(edit.id, patch);
			if (result && itemId(result) && itemId(result) !== edit.id)
				throw new Error('修改返回了不同图元编号');
			const actual = await readOriginal(edit);
			if (!same(actual, to))
				throw new Error('修改后回读与预期不符');
			return actual;
		}
		catch (error) {
			throw editError(edit, error);
		}
	}
	async function apply(sketch, approval, book, locate, restoring = '') {
		const outputs = pcbOutputs(sketch);
		const tracksBoard = outputs.some(output => output.board);
		if (!restoring)
			await cleanup();
		const items = tracksBoard ? await boardItems() : [];
		if (restoring && approval.signature !== JSON.stringify(items))
			throw new Error('放置后 PCB 板框或锁定状态已变化，已停止恢复');
		if (!approval && !sketch.pcbOutline && items.some(r => !(state.owned || []).some(o => o.id === r.id && same(o.source, r.source))))
			throw new Error('该 PCB 已有其他板框，请预览并确认替换现有外框');
		const plan = await placementPlan(sketch, items, outputs);
		const edits = await prepareEdits(outputs, sketch);
		if (approval && !restoring && editSignature(edits) !== (approval.editSignature ?? '[]'))
			throw new Error('待原位更新的图元已变化，请重新预览');
		const hasBoard = tracksBoard && !plan.artworkOnly;
		// 重新读入的原件只做原位编辑。保留归属，撤销读取后仍可匹配旧草图，避免重复放置。
		const retained = new Set(sketch.pcbRetained);
		const scope = r => isBoard(r) ? hasBoard : !restoring && r.sheet === sheetId(sketch) && !retained.has(r.id);
		const old = (state.owned || []).filter(scope);
		if (restoring) {
			if (!hasBoard || plan.replace.length || plan.repair || old.some(r => r.kind !== 'cutout' && nativeLayer(r) !== 11))
				throw new Error('无法单独恢复本窗口放置的板框');
			await checkCutouts(approval.cutouts);
		}
		if (!approval && hasBoard && items.some(r => !old.some(o => o.id === r.id && same(o.source, r.source))))
			throw new Error('该 PCB 已有其他板框，请预览并确认替换现有外框');
		if (plan.repair && (!approval || approval.repair !== plan.repair || approval.repairTarget !== plan.repairTarget))
			throw new Error('请重新预览并确认修复原板框');
		if (approval && (approval.signature !== plan.signature || !!approval.artworkOnly !== !!plan.artworkOnly))
			throw new Error('已有板框在预览后发生变化，请重新确认放置');
		const loops = outputs.filter(output => !output.inPlace && (!plan.artworkOnly || !output.board));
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
			if (restoring && (!item || field(item, 'PrimitiveLock')))
				throw new Error('当前板框图元已锁定或无法回读，已停止恢复');
			if (!item)
				continue;
			if (field(item, 'PrimitiveLock') && !queue.some(loop => loop.kind === r.kind && loop.layer === nativeLayer(r) && same(loop.source, r.sketchSource ?? r.source)))
				throw new Error('原板框或内槽已锁定，请先在 PCB 中解锁');
			existing.push(r);
		}
		const next = [];
		const fresh = [];
		let placed;
		let boardChanged = false;
		try {
			for (let i = 0; i < queue.length; i++) {
				if (restoring && latest !== approval)
					throw new Error('初始板框备份已释放');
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
			const changed = [];
			for (const change of edits) {
				const source = await modifyOriginal(change);
				const { id, stamp } = change.edit;
				changed.push({ id, stamp, source, intent: change.output.source });
			}
			const live = new Set(sheets(book).flatMap(s => (s.pcbEdits || []).map(e => e.stamp)));
			const inPlace = [...(state.inPlace || []).filter(r => live.has(r.stamp) && !changed.some(c => c.id === r.id)), ...changed];
			const freshIds = new Set(fresh.map(r => r.id));
			const all = tracksBoard ? await boardItems() : [];
			const atCommit = all.filter(r => !freshIds.has(r.id));
			if (tracksBoard && JSON.stringify(atCommit) !== plan.signature)
				throw new Error('已有板框在放置期间发生变化，已取消放置');
			if (restoring) {
				await checkCutouts(approval.cutouts);
				if (latest !== approval)
					throw new Error('初始板框备份已释放');
			}
			const removed = [...existing.filter(r => !next.some(n => n.id === r.id)), ...plan.replace];
			placed = all.filter(r => !removed.some(q => q.id === r.id));
			if (restoring && next.some(r => nativeLayer(r) === 11 && !placed.some(p => p.id === r.id && same(p.source, r.source))))
				throw new Error('无法从 PCB 板框列表核对恢复结果，已停止恢复');
			boardChanged = hasBoard && (fresh.some(isBoard) || removed.some(isBoard));
			const updated = new Map(changed.map(c => [c.id, c.source]));
			const preserved = (state.owned || []).filter(r => !scope(r)).map((r) => {
				if (!updated.has(r.id))
					return r;
				const { sketchSource, ...record } = r;
				return { ...record, source: updated.get(r.id) };
			});
			await write({
				...state,
				owned: [...preserved, ...next],
				inPlace,
				placedOutline: hasBoard ? outlineSignature(placed) : state.placedOutline,
				placedFromRevision: hasBoard ? sketch.pcbReadRevision : state.placedFromRevision,
				sketch: copy(book),
				cleanup: removed,
			});
		}
		catch (error) {
			const unrestored = [];
			for (const change of edits.slice().reverse()) {
				if (!change.attempted)
					continue;
				try {
					await modifyOriginal(change, true);
				}
				catch {
					unrestored.push(change.edit.id);
				}
			}
			for (const r of fresh.filter(r => !state.cleanup?.some(q => q.id === r.id))) {
				const item = await inspect(r);
				await check();
				if (!item || field(item, 'PrimitiveLock') || await engine(r.kind).delete(r.id) !== true)
					throw new Error(`放置中断，图元 ${r.id} 未能回滚，请在 PCB 中核对`);
			}
			await cleanup();
			if (unrestored.length)
				throw Object.assign(new Error(`${error.message}。以下原图元无法确认已恢复，请在 PCB 中核对：${unrestored.join('、')}`), { pcbState: 'verifyPCB' });
			// 这里只统计已记录的新增图元。若创建失败且未返回图元 ID，
			// 仍需在编辑器内核查实际结果。
			if (error instanceof Error)
				error.pcbState = fresh.length ? 'trackedAdditionsRemoved' : 'verifyPCB';
			throw error;
		}
		try {
			await cleanup();
		}
		catch (error) {
			throw Object.assign(new Error(`新图元已提交，清理旧图元时出错。请核对 PCB。${error.message}`), { pcbState: 'committedCleanupPending' });
		}
		if ((restoring || boardChanged) && (initial?.draft || manual)) {
			const signature = JSON.stringify(placed);
			const cutouts = next.filter(r => r.kind === 'cutout');
			if (restoring) {
				latest = null;
				try {
					if (JSON.stringify(await boardItems()) !== signature)
						throw new Error('板框回读不一致');
					await checkCutouts(cutouts);
				}
				catch (error) {
					throw Object.assign(new Error(`恢复已提交，最终回读失败，请核对 PCB。${error.message}`), { pcbState: 'verifyPCB' });
				}
			}
			else if (manual) {
				manual.waiting = false;
			}
			if (!released) {
				latest = {
					signature,
					restored: restoring,
					sheet: sheetId(sketch),
					cutouts: copy(cutouts),
					segments: outputs.filter(l => l.board).flatMap(l => l.segments),
					retained: plan.retained || [],
				};
			}
		}
		let viewWarning = '';
		if (locate && (loops.length || edits.length)) {
			try {
				await reveal([...loops, ...edits.map(change => change.output)]);
			}
			catch {
				viewWarning = '。图元已写入，EDA 未能切换视图';
			}
		}
		return { total: next.length + edits.length, updated: edits.length, holes: next.filter(r => r.kind === 'cutout' || r.kind === 'slot').length, viewWarning };
	}
	return {
		name: info.name || info.title || 'PCB',
		projectId: info.parentProjectUuid ?? 'local',
		documentId: info.uuid,
		checkTarget: () => serial(check),
		hasPendingCleanup: () => !!state.cleanup?.length,
		hasArtwork: id => (state.owned || []).some(r => r.sheet === id && !isBoard(r) && r.kind !== 'slot'),
		layoutKey: `${key}:window-transition`,
		get revision() { return state.revision; },
		sketch: opened,
		hasDraft: !!raw,
		readOutline: () => serial(readCurrent),
		setEditableLayers(keys) { editableLayers = new Set(keys); },
		readLayers: (keys, currentSheetId = 'main', editKeys = [], current) => serial(() => readLayers(keys, currentSheetId, editKeys, current)),
		captureBaseline: () => serial(captureBaseline),
		checkpoints,
		previewCheckpoint: () => serial(previewCheckpoint),
		commitCheckpoint: preview => serial(() => commitCheckpoint(preview)),
		recoveryState,
		recoveryPreview,
		restoreBaseline: (book, locate = false, which = 'initial') => serial(() => restoreBaseline(book, locate, which)),
		releaseBaseline() {
			released = true;
			initial = manual = candidate = latest = null;
		},
		save: d => serial(() => write({ ...state, sketch: copy(d) })),
		preview: d => serial(async () => {
			const outputs = pcbOutputs(d);
			const board = outputs.some(l => l.board);
			const items = board ? await boardItems() : [];
			const plan = await placementPlan(d, items, outputs);
			const edits = await prepareEdits(outputs, d);
			if (edits.length) {
				plan.editSignature = editSignature(edits);
				plan.updates = edits.map(({ edit }) => ({
					id: edit.id,
					layer: edit.key,
					...(edit.key === 'keepout' && edit.layer >= 15 ? { pcbLayerId: edit.layer } : {}),
				}));
				const sketches = [{ edges: [], text: [] }, { edges: [], text: [] }];
				for (const { edit, before, after, output } of edits) {
					if (edit.kind === 'text') {
						for (const [i, [, x, y, value, height, rotation]] of [before, after].entries())
							sketches[i].text.push({ x: x * factor, y: y * factor, value, height, rotation });
					}
					else {
						sketches[0].edges.push(...(await collectEdges([{ ...edit, source: before }])).edges);
						sketches[1].edges.push(...output.segments);
					}
				}
				plan.editPreview = sketches;
			}
			const slots = (state.owned || []).filter(r => r.kind === 'cutout' || r.kind === 'slot');
			if (!board && !edits.length && !outputs.some(l => l.kind === 'slot') && !slots.some(r => r.kind === 'slot' && r.sheet === sheetId(d)))
				return plan;
			const keepBoard = !board || plan.artworkOnly;
			const keepSlot = r => r.kind === 'cutout' ? keepBoard : r.sheet !== sheetId(d) || d.pcbRetained?.includes(r.id);
			try {
				// 放置方案已对复杂外框解码。按简化流程处理的外框（如单个 SDK 矩形）
				// 只需在生成缩略图时做这一步转换。
				if (!plan.before) {
					const active = (board ? items : await boardItems()).filter(r => !state.cleanup?.some(q => q.id === r.id));
					plan.before = (await collectEdges(active)).edges;
					plan.retained = keepBoard ? [...plan.before] : [];
				}
				// 第 12 层的挖槽区域与第 11 层的板框分开枚举。
				for (const r of slots) {
					if (!await inspect(r))
						continue;
					const { edges } = await collectEdges([r]);
					plan.before.push(...edges);
					if (keepSlot(r))
						plan.retained.push(...edges);
				}
			}
			catch {
				// 缩略图无法生成时，仍允许放置已通过验证的图形。
				plan.before = null;
				if (keepBoard || slots.some(keepSlot))
					plan.retained = null;
			}
			await check();
			return plan;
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
