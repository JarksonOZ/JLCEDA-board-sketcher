import { corner, drawEntity } from './commands.js';
import { problems, validateDerivedGeometry } from './constraint-review.js';
import { add, copy, curvePieces, dist, entity, entityPoints, point, polar, xy } from './geometry.js';
import { keepoutLayer, layers, pcbOutputs, textLayer } from './pcb-layers.js';
import { featureCandidates, featureList, previewFeatures } from './reconstruction.js';
import { maxTransformCopies, transformSketch } from './sketch-transform.js';
import { measure, radians, setDimensionValue } from './solver.js';
import { classifyContours, loopInfo } from './topology.js';

export const automationLimits = { maxOperations: 64, maxVertices: 128, maxEntities: 256, maxCoordinate: 10000, maxTransformCopies };
const fields = {
	rectangle: 'x y width height layer',
	roundedRectangle: 'x y width height radius layer',
	circularCutout: 'x y diameter',
	circle: 'x y diameter layer',
	line: 'x1 y1 x2 y2 layer',
	arc: 'x y radius start span layer',
	polygon: 'points layer',
	slot: 'x y length width angle layer',
	text: 'x y text height angle layer',
	fillet: 'edgeIds radius preserve',
	setDimension: 'dimensionId value preserve',
	rebuildFeatures: 'featureIds',
	setFeature: 'featureId values',
	rotate: 'entityIds center angle copies keepRelations',
	scale: 'entityIds center factor copies keepRelations',
};
export const automationOperations = Object.keys(fields);
export const featureOperation = op => op === 'rebuildFeatures' || op === 'setFeature';

export function transformParameters(access) {
	if (!access.preview)
		return {};
	const shared = {
		entityIds: `从 getSketch 选择 1 至 256 个已有${access.dimensions ? '' : '无约束'}实体 ID，同批每个实体只允许原位变换一次`,
		center: '{x,y}，单位 mm',
		copies: access.scope === 'selection' ? '仅允许 0（原位）' : `默认 0 原位，1 至 ${maxTransformCopies} 保留原件并创建副本`,
		keepRelations: access.dimensions ? '布尔值，默认 true。false 解除与未选实体间已授权的关联' : '仅允许 true（默认）',
	};
	return {
		rotate: { ...shared, angle: '角度 °，正数逆时针，副本依次累加' },
		scale: { ...shared, factor: '正数，等比缩放，副本依次连乘' },
	};
}

const degree = Math.PI / 180;
const tolerance = 1e-6;
const boardLayer = layer => layer === 'board' || layer === 'cutout';
const editable = c => !!c.dimension && !c.reference && !c.internal && !c.expression && !c.dangling && !c.broken;
const invalid = 'INVALID_PARAMETERS';
const denied = 'PERMISSION_DENIED';
class GeometryError extends Error {
	constructor(message, code, field, ids) {
		super(message);
		this.code = code;
		this.field = field;
		this.ids = ids;
	}
}
function check(ok, message, code = invalid, field, ids) {
	if (!ok)
		throw new GeometryError(message, code, field, ids);
}

function access(d, selection, scope, dimensions) {
	check(['all', 'board', 'selection'].includes(scope), '草图访问范围无效', denied, 'scope');
	const selected = new Set(selection);
	const visible = Object.values(d.entities).filter(e => scope === 'all'
		|| (scope === 'selection' ? selected.has(e.id) : boardLayer(e.layer || 'board') && !e.construction));
	const ids = new Set(visible.map(e => e.id));
	const refs = new Set(['O', ...ids, ...visible.flatMap(entityPoints)]);
	const constraints = dimensions ? d.constraints.filter(c => c.refs.every(ref => refs.has(ref))) : [];
	return { visible, ids, selected, constraints, scope, dimensions };
}

function describeConstraint(d, c) {
	const result = { id: c.id, type: c.type, refs: c.refs.slice(), dimension: !!c.dimension, editable: editable(c) };
	if (c.dimension) {
		result.unit = radians(c.type) ? 'deg' : c.type === 'conicRho' ? 'ratio' : 'mm';
		result.reference = !!c.reference;
		if (!c.dangling && !c.broken)
			result.value = (c.reference ? measure(d, c) : c.value) / (radians(c.type) ? degree : 1);
	}
	return result;
}

function exposedFeatures(d, items, grant, originals) {
	return items.filter(f => f.ids.every(id => grant.ids.has(id) || d.entities[id]?.definitionGuide))
		.map(f => ({
			id: f.id,
			kind: f.kind,
			title: f.title,
			params: { ...f.params },
			entityIds: f.ids.filter(id => grant.ids.has(id)),
			inPlace: f.ids.some(id => originals.has(id)),
		}));
}

// 仅返回几何字段。禁止序列化完整模型、图片、字体数据、
// 属性、方程以及指向授权范围外实体的引用。
export function sketchGeometry(d, selection = [], scope = 'board', dimensions = false) {
	const { visible, ids, selected, constraints } = access(d, selection, scope, dimensions);
	const originals = new Set((d.pcbEdits || []).flatMap(edit => edit.members));
	const entities = visible.map((e) => {
		const points = entityPoints(e).map(id => ({ id, x: d.points[id].x, y: d.points[id].y }));
		const data = { id: e.id, kind: e.kind, layer: e.layer || 'board', construction: !!e.construction, points };
		if (data.layer === 'keepout' && e.singleLayerKeepout && keepoutLayer(e.pcbLayerId))
			data.pcbLayerId = e.pcbLayerId;
		if (originals.has(e.id))
			data.inPlace = true;
		if (e.r !== undefined)
			data.radius = e.r;
		if (e.kind === 'arc' || e.kind === 'arcslot') {
			if (e.kind === 'arc')
				data.radius = dist(points[0], points[1]);
			else
				data.centerlineRadius = dist(points[0], points[1]);
			data.clockwise = !!e.cw;
		}
		if (e.kind === 'polygon')
			data.sides = e.n;
		if (e.kind === 'text')
			Object.assign(data, { text: e.text, height: e.height, angle: e.rotation || 0 });
		return data;
	});
	const result = { unit: 'mm', entities, selected: [...selected].filter(id => ids.has(id)) };
	if (dimensions && scope !== 'selection') {
		result.featureCandidates = exposedFeatures(d, featureCandidates(d), { ids }, originals);
		result.features = exposedFeatures(d, featureList(d), { ids }, originals);
	}
	if (dimensions) {
		result.constraints = constraints.map((c) => {
			try {
				return describeConstraint(d, c);
			}
			catch {
				return { id: c.id, type: c.type, refs: c.refs.slice(), dimension: !!c.dimension, editable: false, invalid: true };
			}
		});
	}
	if (scope !== 'selection') {
		try {
			result.contours = pcbOutputs(d).filter(o => o.board || o.kind === 'slot').map(o => ({
				kind: o.kind,
				edgeIds: [...new Set(o.segments.map(p => p.owner))],
				bounds: loopInfo(o.segments).box,
			}));
		}
		catch {
			// 尚未绘制完成的草图也允许读取。
			result.contours = [];
		}
	}
	return result;
}

const coordinate = n => Number.isFinite(n) && Math.abs(n) <= automationLimits.maxCoordinate;
export const preservedFields = ['outerBounds', 'cutoutCenters', 'minX', 'maxX', 'minY', 'maxY', 'width', 'height'];
function validateTransform({ op, entityIds, center, angle, factor, copies = 0, keepRelations = true }, grant) {
	check(Array.isArray(entityIds) && entityIds.length && entityIds.length <= automationLimits.maxEntities
		&& new Set(entityIds).size === entityIds.length && entityIds.every(id => typeof id === 'string' && id), '请提供 1 至 256 个不重复的实体编号', invalid, 'entityIds');
	check(entityIds.every(id => grant.ids.has(id)), '只能变换授权范围内的已有实体', denied, 'entityIds');
	check(center && typeof center === 'object' && !Array.isArray(center) && Object.keys(center).length === 2
		&& coordinate(center.x) && coordinate(center.y), '基点须为有效的 {x,y} 坐标', invalid, 'center');
	if (op === 'rotate')
		check(coordinate(angle), '旋转角度须为绝对值不超过 10000 的有限数值', invalid, 'angle');
	else
		check(coordinate(factor) && factor > 0, '缩放系数须为不超过 10000 的正数', invalid, 'factor');
	check(Number.isInteger(copies) && copies >= 0 && copies <= maxTransformCopies, `副本数须为 0 至 ${maxTransformCopies} 的整数`, invalid, 'copies');
	check(!copies || grant.scope !== 'selection', '仅选中实体权限不允许新增副本', denied, 'copies');
	check(typeof keepRelations === 'boolean', '保留关系须为布尔值', invalid, 'keepRelations');
	check(keepRelations || grant.dimensions, '解除关联需要尺寸和几何关系权限', denied, 'keepRelations');
}

function validateOperation(o, grant, names) {
	check(o && typeof o === 'object' && !Array.isArray(o) && automationOperations.includes(o.op), '不支持的草图操作', 'UNSUPPORTED_OPERATION', 'op');
	const keys = fields[o.op].split(' ');
	check(Object.keys(o).every(k => k === 'id' || k === 'op' || keys.includes(k)), '操作包含未声明的字段');
	if (o.id !== undefined) {
		check(typeof o.id === 'string' && /^[a-z][\w-]{0,63}$/i.test(o.id) && !(o.id in Object.prototype) && !names.has(o.id), '操作别名无效或重复', invalid, 'id');
		names.add(o.id);
	}
	if (keys.includes('entityIds'))
		return validateTransform(o, grant);
	if (featureOperation(o.op)) {
		check(grant.dimensions && grant.scope !== 'selection', '重建和修改特征需要板框范围及尺寸和几何关系权限', denied);
		if (o.op === 'rebuildFeatures') {
			check(Array.isArray(o.featureIds) && o.featureIds.length > 0 && o.featureIds.length <= 64
				&& o.featureIds.every(id => typeof id === 'string') && new Set(o.featureIds).size === o.featureIds.length, '请选择 1 至 64 个不重复的待重建特征', invalid, 'featureIds');
		}
		else {
			check(typeof o.featureId === 'string', '请使用 getSketch 返回的特征编号', invalid, 'featureId');
			check(o.values && typeof o.values === 'object' && !Array.isArray(o.values) && Object.keys(o.values).length
				&& Object.values(o.values).every(coordinate), '请提供有效的参数名和数值', invalid, 'values');
		}
		return;
	}
	if (keys.includes('layer') || o.op === 'circularCutout') {
		const layer = o.layer === undefined ? (o.op === 'text' ? 'silkTop' : 'board') : o.layer;
		check(typeof layer === 'string' && Object.hasOwn(layers, layer), '未识别的 PCB 输出层', invalid, 'layer');
		check(grant.scope === 'all' || (grant.scope === 'board' && boardLayer(layer)), '未授权在该范围新增图元', denied, grant.scope === 'selection' ? 'scope' : 'layer');
		if (o.op === 'text') {
			check(textLayer(layer), '文字仅支持丝印或阻焊层', invalid, 'layer');
			check(typeof o.text === 'string' && o.text.trim() && o.text.length <= 256, '文字长度须为 1 至 256', invalid, 'text');
		}
	}
	for (const key of keys) {
		if (['id', 'text', 'layer', 'points', 'edgeIds', 'dimensionId', 'preserve'].includes(key) || (key === 'angle' && o.angle === undefined))
			continue;
		check(coordinate(o[key]), `${key} 必须是绝对值不超过 10000 的有限数值`, invalid, key);
		if (['radius', 'width', 'height', 'length', 'diameter'].includes(key))
			check(o[key] > tolerance, `${key} 须大于 0.000001 mm`, invalid, key);
	}
	if (o.preserve !== undefined)
		check(Array.isArray(o.preserve) && o.preserve.length <= preservedFields.length && o.preserve.every(key => preservedFields.includes(key)), '保留条件无效', invalid, 'preserve');
	if (o.op === 'roundedRectangle') {
		const maxExclusive = Math.min(o.width, o.height) / 2;
		if (o.radius >= maxExclusive)
			throw Object.assign(new GeometryError(`此矩形的圆角半径须小于 ${maxExclusive} mm`, invalid, 'radius'), { maxExclusive });
	}
	if (o.op === 'arc')
		check(Math.abs(o.span) > tolerance && Math.abs(o.span) < 360, '圆弧扫掠角绝对值须在 0° 与 360° 之间', invalid, 'span');
	if (o.op === 'line')
		check(Math.hypot(o.x2 - o.x1, o.y2 - o.y1) > tolerance, '直线起点与终点不能重合');
	if (o.op === 'polygon') {
		check(Array.isArray(o.points) && o.points.length >= 3 && o.points.length <= automationLimits.maxVertices
			&& o.points.every(p => Array.isArray(p) && p.length === 2 && p.every(coordinate)), '多边形须提供 3 至 128 个 [x,y] 顶点', invalid, 'points');
	}
	if (o.op === 'fillet') {
		check(Array.isArray(o.edgeIds) && o.edgeIds.length >= 2 && o.edgeIds.length <= automationLimits.maxVertices
			&& new Set(o.edgeIds).size === o.edgeIds.length && o.edgeIds.every(id => grant.ids.has(id)), '请选择范围内的外框直线', invalid, 'edgeIds');
	}
	if (o.op === 'setDimension')
		check(grant.constraints.some(c => c.id === o.dimensionId && editable(c)), '只能修改授权范围内的独立驱动尺寸', denied, 'dimensionId', [o.dimensionId]);
}

function create(d, o, endpoints) {
	const center = xy(o.x, o.y);
	const layer = o.layer || (o.op === 'text' ? 'silkTop' : 'board');
	const at = (angle, length) => add(center, polar(angle * degree, length));
	// 仅在本批次明确提供的线段之间共用端点。
	function end(p) {
		const key = `${layer}/${Math.round(p.x * 1e8)}/${Math.round(p.y * 1e8)}`;
		if (!endpoints.has(key))
			endpoints.set(key, point(d, p));
		return endpoints.get(key);
	}
	let ids;
	switch (o.op) {
		case 'rectangle':
		case 'roundedRectangle':
			ids = drawEntity(d, 'rect', 0, [center, add(center, xy(o.width, o.height))]);
			if (o.op === 'roundedRectangle')
				ids.push(...corner(d, ids, 'fillet', o.radius, o.radius));
			break;
		case 'circle':
		case 'circularCutout':
			ids = drawEntity(d, 'circle', 0, [center, at(0, o.diameter / 2)]);
			break;
		case 'line':
			ids = [entity(d, 'line', [end(xy(o.x1, o.y1)), end(xy(o.x2, o.y2))])];
			break;
		case 'arc':
			ids = [entity(d, 'arc', [point(d, center), end(at(o.start, o.radius)), end(at(o.start + o.span, o.radius))], { cw: o.span < 0 })];
			break;
		case 'polygon': {
			const vertices = o.points.map(([x, y]) => point(d, xy(x, y)));
			ids = vertices.map((p, i) => entity(d, 'line', [p, vertices[(i + 1) % vertices.length]]));
			break;
		}
		case 'slot':
			ids = drawEntity(d, 'slot', 0, [center, at(o.angle || 0, o.length), at((o.angle || 0) + 90, o.width / 2)]);
			break;
		case 'text':
			ids = drawEntity(d, 'text', 0, [center], { text: o.text, textHeight: o.height, textAngle: o.angle || 0 });
			break;
	}
	for (const id of ids)
		d.entities[id].layer = layer;
	return ids;
}

function contours(d) {
	const output = pcbOutputs(d);
	const outer = output.find(o => o.kind === 'outline');
	const holes = output.filter(o => o.kind === 'cutout' || o.kind === 'slot');
	// pcbOutputs 会逐层校验。若当前草图已有外框，
	// 还要检查挖槽层的槽孔是否全部位于外框内。
	if (outer && holes.some(o => o.kind === 'slot')) {
		const [combined] = classifyContours([outer, ...holes].flatMap(o => o.segments));
		const owners = new Set(outer.segments.map(p => p.owner));
		check(combined.segments.every(p => owners.has(p.owner)), '挖槽区域须在外框内', 'INVALID_CONTOUR');
	}
	const bounds = outer ? loopInfo(outer.segments).box : null;
	return { bounds, segments: outer?.segments || [], holes };
}

function close(a, b) {
	return Math.abs(a - b) < tolerance;
}
function sameBox(a, b) {
	return ['minX', 'maxX', 'minY', 'maxY'].every(key => close(a[key], b[key]));
}
function preserves(key, before, after) {
	if (key === 'cutoutCenters') {
		const boxes = after.holes.map(o => loopInfo(o.segments).box);
		return boxes.length === before.holes.length && before.holes.every((o) => {
			const box = loopInfo(o.segments).box;
			const i = boxes.findIndex(other => sameBox(box, other));
			return i >= 0 && boxes.splice(i, 1).length;
		});
	}
	const a = before.bounds;
	const b = after.bounds;
	if (!a || !b)
		return false;
	if (key === 'outerBounds')
		return sameBox(a, b);
	if (key === 'width')
		return close(a.maxX - a.minX, b.maxX - b.minX);
	if (key === 'height')
		return close(a.maxY - a.minY, b.maxY - b.minY);
	return close(a[key], b[key]);
}

function editDimension(d, o) {
	const c = d.constraints.find(c => c.id === o.dimensionId);
	if (c.type !== 'orientation')
		check(o.value > 0, '驱动尺寸必须为正值', invalid, 'value', [c.id]);
	if (c.type === 'angle')
		check(o.value <= 180, '夹角不能超过 180°', invalid, 'value', [c.id]);
	if (c.type === 'conicRho')
		check(o.value < 1, '圆锥曲线形状参数须小于 1', invalid, 'value', [c.id]);
	setDimensionValue(d, c, o.value * (radians(c.type) ? degree : 1));
	return [c.id];
}

function changedEntities(original, candidate) {
	const changed = Object.values(original.entities).filter((e) => {
		const next = candidate.entities[e.id];
		if (!next)
			return false;
		if (next.kind !== e.kind)
			return true;
		const points = entityPoints(next);
		if (e.kind === 'equation' && JSON.stringify(curvePieces(original, e)) !== JSON.stringify(curvePieces(candidate, next)))
			return true;
		return entityPoints(e).some((id, i) => {
			const target = points[i];
			return id !== target || !close(dist(original.points[id], candidate.points[target]), 0);
		}) || ['r', 'rho', 'height', 'rotation'].some(key => !close(e[key] ?? 0, next[key] ?? 0))
		|| e.mirrorPeer !== next.mirrorPeer || (e.kind === 'text' && JSON.stringify(e.textStyle) !== JSON.stringify(next.textStyle));
	}).map(e => e.id);
	for (const e of Object.values(original.entities)) {
		if (e.textStyle?.path?.some(id => changed.includes(id)) && !changed.includes(e.id))
			changed.push(e.id);
	}
	return changed;
}

function guardPatterns(d, grant, changed) {
	if (grant.scope === 'all' || !changed.length)
		return;
	const affected = new Set([...changed, ...changed.flatMap(id => entityPoints(d.entities[id]))]);
	for (const k of d.patterns) {
		if (![k.centerRef, k.axisRef, k.axisRef2, ...k.seeds].some(id => affected.has(id)))
			continue;
		const allowed = grant.scope === 'selection'
			? grant.selected.has(k.id)
			: k.layer ? boardLayer(k.layer) : k.seeds.every(id => grant.ids.has(id));
		check(allowed, '修改会影响授权范围外的阵列或关联偏移', denied);
	}
}

function applyFillet(d, segments, o) {
	const edges = segments.map(p => p.owner);
	for (const id of o.edgeIds) {
		const index = edges.indexOf(id);
		check(index >= 0 && d.entities[id].kind === 'line', '圆角仅支持同一外框上的直线', invalid, 'edgeIds', [id]);
		check(o.edgeIds.includes(edges.at(index - 1)) || o.edgeIds.includes(edges[(index + 1) % edges.length]), '圆角需指定相邻的直线', invalid, 'edgeIds', [id]);
	}
	return corner(d, o.edgeIds, 'fillet', o.radius, o.radius);
}

function applyTransform(d, o, grant, added) {
	const { op, entityIds, center, angle, factor, copies = 0, keepRelations = true } = o;
	check(added.length + copies * entityIds.length <= automationLimits.maxEntities, '每批新增图元不得超过 256 个', invalid, 'copies');
	if (!grant.dimensions) {
		const targets = new Set([...entityIds, ...entityIds.flatMap(id => entityPoints(d.entities[id]))]);
		check(!d.constraints.some(c => c.refs.some(id => targets.has(id))), '变换约束实体需要尺寸和几何关系权限', denied, 'entityIds');
	}
	// 解除选区关联时，即使另一端没有移动，也可能删除隐藏的几何关系。
	// 只检查几何位置变化会漏掉这种情况。
	const allowed = new Set(grant.constraints.map(c => c.id));
	const protectedRows = d.constraints.filter(c => !allowed.has(c.id)).map(c => [c.id, JSON.stringify(c)]);
	const result = transformSketch(d, entityIds, { op, center, angle, factor, copies, keepRelations });
	const rows = new Map(d.constraints.map(c => [c.id, c]));
	check(protectedRows.every(([id, saved]) => JSON.stringify(rows.get(id)) === saved), '变换会修改未授权的关系', denied, 'keepRelations');
	if (copies)
		added.push(...result.ids);
	return result;
}

// 只向调用方返回扩展自行定义的错误信息。根据引擎返回的编号定位本批操作，
// 避免回传任意文本、表达式或隐藏的几何信息。
function diagnostic(cause, stage, operationIndex, grant, owners, added, dimensions, candidate) {
	const input = cause instanceof GeometryError;
	const solver = stage === 'solver';
	const contour = stage === 'contour';
	const message = solver ? '约束冲突或无法求解' : contour ? '请检查轮廓闭合、相交与内槽位置' : '无法按指定参数构造图元';
	const error = new Error(input ? cause.message : message);
	error.stage = stage;
	error.code = input ? cause.code : solver ? 'CONSTRAINT_CONFLICT' : contour ? 'INVALID_CONTOUR' : invalid;
	if (input && cause.field)
		error.field = cause.field;
	if (input && cause.maxExclusive !== undefined)
		error.maxExclusive = cause.maxExclusive;
	const raw = cause?.conflicts ?? cause?.ids;
	const ids = new Set(Array.isArray(raw) ? raw : []);
	const visibleConstraints = new Set(grant?.constraints.map(c => c.id));
	const constraints = dimensions
		? (candidate?.constraints ?? grant?.constraints ?? [])
				.filter(c => ids.has(c.id) && (visibleConstraints.has(c.id) || owners.has(c.id)))
		: [];
	const entities = new Set([...ids, ...constraints.flatMap(c => c.refs)]);
	error.entityIds = [...entities].filter(id => grant?.ids.has(id) || added.includes(id));
	error.constraintIds = constraints.map(c => c.id);
	const related = [...error.entityIds, ...error.constraintIds].filter(id => owners.has(id)).map(id => owners.get(id));
	if (related.length)
		error.relatedOperations = [...new Set(related)].sort((a, b) => a - b);
	if (operationIndex !== undefined)
		error.operationIndex = operationIndex;
	else if (error.relatedOperations?.length === 1)
		error.operationIndex = error.relatedOperations[0];
	if (contour && ids.size && ids.size === error.entityIds.length && coordinate(cause.at?.x) && coordinate(cause.at?.y)) {
		error.at = xy(cause.at.x, cause.at.y);
		error.message = ids.size === 1 ? '轮廓有开口' : '轮廓存在分叉或重复边';
	}
	return error;
}

function featureTrial(d, ops, grant, solve, aliases) {
	const originals = new Set((d.pcbEdits || []).flatMap(edit => edit.members));
	const known = items => new Map(exposedFeatures(d, items, grant, originals).map(f => [f.id, f]));
	const available = known(featureCandidates(d));
	const active = known(featureList(d));
	const rebuild = [];
	const changes = [];
	const edited = new Set();
	for (const [i, o] of ops.entries()) {
		try {
			if (o.op === 'rebuildFeatures') {
				check(!i, '重建只能在特征批次首项执行一次', invalid, 'op');
				for (const id of o.featureIds) {
					check(available.has(id), '请从最新 featureCandidates 选择特征', invalid, 'featureIds');
					active.set(id, available.get(id));
					rebuild.push(id);
				}
			}
			else {
				const f = active.get(o.featureId);
				check(f && !edited.has(o.featureId), '请使用已建立且本批未修改的特征编号', invalid, 'featureId');
				check(Object.keys(o.values).every(key => Object.hasOwn(f.params, key)), '参数须来自该特征的 params', invalid, 'values');
				edited.add(o.featureId);
				changes.push(o);
			}
		}
		catch (error) {
			error.operationIndex = i;
			throw error;
		}
	}
	let trial;
	try {
		trial = previewFeatures(d, rebuild, changes, solve);
	}
	catch (cause) {
		const index = cause.featureId ? ops.findIndex(o => o.featureId === cause.featureId) : -1;
		const error = cause.stage === 'solver' || cause.stage === 'contour'
			? cause
			: new GeometryError('特征重建失败，请检查重复选取、参数范围和已有关系', invalid, index >= 0 ? 'values' : undefined);
		if (index >= 0 || ops.length === 1)
			error.operationIndex = Math.max(0, index);
		throw error;
	}
	const { candidate, health, updates } = trial;
	const changed = changedEntities(d, candidate);
	const removed = Object.keys(d.entities).filter(id => !candidate.entities[id]);
	const added = Object.keys(candidate.entities).filter(id => !d.entities[id]);
	check([...removed, ...changed].every(id => grant.ids.has(id)
		|| (d.entities[id].definitionGuide && boardLayer(d.entities[id].layer || 'board'))), '求解会改变授权范围外的实体', denied);
	guardPatterns(d, grant, [...changed, ...removed]);
	for (const id of [...added, ...changed]) {
		const e = candidate.entities[id];
		check(entityPoints(e).every(pid => coordinate(candidate.points[pid].x) && coordinate(candidate.points[pid].y)), '图元坐标超出范围');
	}
	const visible = id => grant.scope === 'all' || !candidate.entities[id].construction;
	const after = contours(candidate);
	check(added.length <= automationLimits.maxEntities && after.holes.length - pcbOutputs(d).filter(o => ['cutout', 'slot'].includes(o.kind)).length <= automationLimits.maxEntities, '每批新增图元或孔槽不得超过 256 个');
	for (const op of ops.filter(o => o.id)) {
		const selected = op.featureIds || [op.featureId];
		aliases[op.id] = updates.filter(f => selected.includes(f.sourceId)).map(f => f.id);
	}
	return { candidate, health, summary: {
		unit: 'mm',
		aliases,
		added: added.filter(visible),
		changed: changed.filter(visible),
		removed,
		conflicts: [],
		warnings: [],
		featureChanges: updates,
		bounds: after.bounds,
		outerContours: after.bounds ? 1 : 0,
		innerContours: after.holes.length,
	} };
}

export function previewGeometry(d, request, { solve, selection = [], scope = 'board', dimensions = false }) {
	const ops = request?.operations;
	const names = new Set();
	const dimensionsEdited = new Set();
	const aliases = {};
	const endpoints = new Map();
	const cutouts = [];
	const keep = new Set();
	const added = [];
	const transforms = [];
	const checks = [];
	const transformed = new Set();
	const owners = new Map();
	let grant;
	let candidate;
	let operationIndex;
	let stage = 'validation';
	try {
		check(request?.unit === 'mm', '草图接口仅接受 mm', invalid, 'unit');
		check(Array.isArray(ops) && ops.length && ops.length <= automationLimits.maxOperations, '每批需要 1 至 64 项操作', invalid, 'operations');
		grant = access(d, selection, scope, dimensions);
		for (const [i, o] of ops.entries()) {
			operationIndex = i;
			validateOperation(o, grant, names);
			check(featureOperation(o.op) === featureOperation(ops[0].op), '特征修改请单独提交，不能与其他操作混用', invalid, 'op');
			if (o.op === 'setDimension') {
				check(!dimensionsEdited.has(o.dimensionId), '同一批操作只能修改同一尺寸一次', invalid, 'dimensionId', [o.dimensionId]);
				dimensionsEdited.add(o.dimensionId);
			}
			if (o.entityIds && !o.copies) {
				check(!o.entityIds.some(id => transformed.has(id)), '同一个实体的多次原位变换请分批预览', invalid, 'entityIds');
				for (const id of o.entityIds)
					transformed.add(id);
			}
			for (const key of o.preserve || [])
				keep.add(key);
			if (o.op === 'fillet') {
				keep.add('outerBounds');
				keep.add('cutoutCenters');
			}
		}
		operationIndex = undefined;
		if (featureOperation(ops[0].op))
			return featureTrial(d, ops, grant, solve, aliases);
		candidate = copy(d);
		stage = 'contour';
		const before = keep.size ? contours(d) : null;
		stage = 'solver';
		const previous = new Set(problems(solve(copy(d))));
		stage = 'geometry';
		for (const [i, o] of ops.entries()) {
			operationIndex = i;
			const start = candidate.constraints.length;
			let ids;
			if (o.op === 'setDimension') {
				ids = editDimension(candidate, o);
			}
			else if (o.entityIds) {
				const result = applyTransform(candidate, o, grant, added);
				ids = result.ids;
				checks.push({ index: i, verify: result.verify });
				transforms.push({
					op: o.op,
					count: o.entityIds.length,
					...(o.op === 'rotate' ? { angle: o.angle } : { factor: o.factor }),
					copies: o.copies ?? 0,
					keepRelations: o.keepRelations ?? true,
				});
			}
			else {
				if (o.op === 'fillet') {
					ids = applyFillet(candidate, before.segments, o);
				}
				else {
					ids = create(candidate, o, endpoints);
					if (o.op === 'circularCutout')
						cutouts.push(ids[0]);
				}
				added.push(...ids);
				check(added.length <= automationLimits.maxEntities, '每批新增图元不得超过 256 个');
			}
			for (const id of ids)
				owners.set(id, i);
			for (const c of candidate.constraints.slice(start))
				owners.set(c.id, i);
			if (o.id)
				aliases[o.id] = ids;
		}
		operationIndex = undefined;
		stage = 'solver';
		const health = solve(candidate);
		const conflicts = problems(health).filter(id => !previous.has(id));
		if (conflicts.length)
			throw Object.assign(new Error('预览产生新的冗余约束'), { conflicts });
		for (const { index, verify } of checks) {
			operationIndex = index;
			verify(candidate);
		}
		operationIndex = undefined;
		validateDerivedGeometry(candidate);
		const changed = changedEntities(d, candidate);
		check(changed.every(id => grant.ids.has(id)), '求解会改变未授权的实体', denied);
		guardPatterns(d, grant, changed);
		for (const id of [...added, ...changed]) {
			const e = candidate.entities[id];
			const coords = entityPoints(e).map(pid => candidate.points[pid]);
			check(coords.every(p => coordinate(p.x) && coordinate(p.y)), '图元坐标超出范围', invalid, undefined, [id]);
			if (transforms.length)
				check([e.r, e.height].every(n => n === undefined || (coordinate(n) && n > tolerance)), '图元大小超出范围', invalid, undefined, [id]);
		}
		stage = 'contour';
		const after = contours(candidate);
		for (const id of cutouts)
			check(after.holes.some(o => o.segments.some(p => p.owner === id)), '圆形内槽须位于外框内', 'INVALID_CONTOUR', undefined, [id]);
		stage = 'preserve';
		for (const key of keep) {
			if (!preserves(key, before, after)) {
				const sources = ops.flatMap((o, i) => o.preserve?.includes(key) || (o.op === 'fillet' && ['outerBounds', 'cutoutCenters'].includes(key)) ? [i] : []);
				operationIndex = sources.length === 1 ? sources[0] : undefined;
				throw new GeometryError(`求解未能保持 ${key}，请检查驱动尺寸与固定关系`, 'PRESERVE_FAILED', ops[operationIndex]?.preserve?.includes(key) ? 'preserve' : undefined);
			}
		}
		const summary = { unit: 'mm', aliases, added, changed, removed: [], conflicts: [], warnings: [] };
		if (transforms.length)
			summary.transforms = transforms;
		if (dimensionsEdited.size) {
			summary.dimensions = [...dimensionsEdited].map((id) => {
				const from = describeConstraint(d, grant.constraints.find(c => c.id === id));
				const to = describeConstraint(candidate, candidate.constraints.find(c => c.id === id));
				return { id, unit: from.unit, before: from.value, after: to.value };
			});
		}
		if (scope !== 'selection') {
			summary.bounds = after.bounds;
			summary.outerContours = after.bounds ? 1 : 0;
			summary.innerContours = after.holes.length;
			summary.outerSegments = {
				lines: after.segments.filter(p => p.k === 'L').length,
				arcs: after.segments.filter(p => p.k === 'A').length,
			};
			if (after.segments.some(p => p.k === 'C'))
				summary.outerSegments.circles = 1;
		}
		return { candidate, summary, health };
	}
	catch (cause) {
		throw diagnostic(cause, cause.stage ?? stage, operationIndex ?? cause?.operationIndex, grant, owners, added, dimensions, candidate);
	}
}
