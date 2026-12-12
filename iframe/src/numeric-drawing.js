import { drawEntity } from './commands.js';
import { exactEllipse, parameterDisplay, readParameter } from './geometry-parameters.js';
import { add, dir, dist, entity, mul, norm, perp, point, polar, sub, TAU, unit, xy } from './geometry.js';
import { createRelation } from './solver.js';

const length = (key, label, value) => ({ key, label, value, type: 'length' });
const angle = (key, label, value = 0) => ({ key, label: `${label} °`, value, type: 'angle' });
function positive(value, title) {
	if (!(value > 1e-7))
		throw new Error(`${title}须大于零`);
	return value;
}
export const numericFamilies = ['line', 'construction', 'rect', 'circle', 'arc', 'slot', 'polygon', 'ellipse'];
export function numericDrawingFields(tool, variant, picks, f) {
	const midpoint = ['line', 'construction'].includes(tool) && variant === 2;
	let base = '中心';
	if (['line', 'construction'].includes(tool))
		base = midpoint ? '中点' : '起点';
	else if (tool === 'rect')
		base = variant === 1 || variant === 3 ? '中心' : '角点';
	else if (tool === 'slot' && variant === 0)
		base = '起端圆心';
	else if (tool === 'arc' && variant === 2)
		return [length('radius', '半径 R', 5), angle('span', '带符号扫掠角', Math.PI / 2)];
	const takeFirst = !(tool === 'circle' && variant > 0) && !(['slot', 'arc'].includes(tool) && variant === (tool === 'slot' ? 2 : 1));
	const origin = takeFirst && picks[0] ? picks[0] : xy(0, 0);
	const fields = [length('x', `${base} X`, origin.x), length('y', `${base} Y`, origin.y)];
	const axis = takeFirst && picks[1] ? sub(picks[1], origin) : null;
	const along = key => angle(key, '方向角', axis ? dir(axis) : 0);
	if (['line', 'construction'].includes(tool))
		return [...fields, length('length', midpoint ? '总长度' : '长度', 10), along('angle')];
	if (tool === 'rect') {
		return [...fields, length('width', variant === 4 ? '第一边长' : '宽度', 20), length('height', variant === 4 ? '第二边长' : '高度', 12), ...(variant >= 2 ? [along('angle')] : []), ...(variant === 4 ? [angle('turn', '带符号夹角', Math.PI * 2 / 3)] : [])];
	}
	if (tool === 'circle') {
		const r = axis ? norm(axis) : 5;
		return [...fields, length('diameter', '直径 Ø', 2 * r), length('radius', '半径 R', r)];
	}
	if (tool === 'arc' || (tool === 'slot' && variant >= 2)) {
		return [...fields, length('radius', tool === 'slot' ? '中心线半径 R' : '半径 R', axis ? norm(axis) : 10), angle('start', '起点角', axis ? dir(axis) : 0), angle('span', '带符号扫掠角', f.clockwise ? -Math.PI / 2 : Math.PI / 2), ...(tool === 'slot' ? [length('width', '槽宽', 2)] : [])];
	}
	if (tool === 'slot') {
		const distance = axis ? norm(axis) * (variant === 1 ? 2 : 1) : 16;
		const span = f.slotLength === 'overall' ? length('overall', '总长', distance + 4) : length('length', '圆心距', distance);
		return [...fields, span, length('width', '槽宽', 4), along('angle')];
	}
	if (tool === 'polygon') {
		return [...fields, length('diameter', variant === 1 ? '内切圆直径 Ø' : '外接圆直径 Ø', axis ? norm(axis) * 2 : 14), along('angle')];
	}
	if (tool === 'ellipse') {
		return [...fields, length('a', '长半轴 a', axis ? norm(axis) : 10), length('b', '短半轴 b', 5), along('angle'), ...(variant ? [angle('start', '起始参数角'), angle('span', '带符号扫掠角', Math.PI)] : [])];
	}
	return [];
}

export function numericFieldKey(tool, key) {
	return tool === 'ellipse' ? `ellipse${key[0].toUpperCase()}${key.slice(1)}` : `num-${key}`;
}

export function numericFieldValue(field, f, unitName, places) {
	if (field.key === 'radius' && f.numericBasis === 'diameter' && f.numeric?.diameter !== undefined) {
		try {
			return parameterDisplay(readParameter(f.numeric.diameter, unitName, 'length', places) / 2, unitName, 'length', places);
		}
		catch { return ''; }
	}
	if (field.key === 'diameter' && f.numericBasis === 'radius' && f.numeric?.radius !== undefined) {
		try {
			return parameterDisplay(readParameter(f.numeric.radius, unitName, 'length', places) * 2, unitName, 'length', places);
		}
		catch { return ''; }
	}
	return f.numeric?.[field.key] ?? parameterDisplay(field.value, unitName, field.type, places);
}

export function numericDrawingValues(d, tool, variant, picks, f, places) {
	return Object.fromEntries(numericDrawingFields(tool, variant, picks, f).map(field => [
		field.key,
		Object.hasOwn(f.numeric ?? {}, field.key) ? readParameter(f.numeric[field.key], d.unit, field.type, places) : field.value,
	]));
}

function tangentAtEndpoint(d, pos) {
	const hit = Object.values(d.entities).find(e => ['line', 'arc'].includes(e.kind)
		&& (e.kind === 'arc' ? e.p.slice(1) : e.p).some(id => dist(d.points[id], pos) < 0.00003));
	if (!hit)
		throw new Error('先拾取已有直线或圆弧的端点');
	const [a, b, c] = hit.p.map(p => d.points[p]);
	if (hit.kind === 'line')
		return { entity: hit.id, vector: unit(dist(pos, a) < dist(pos, b) ? sub(a, b) : sub(b, a)) };
	const end = dist(pos, c) < dist(pos, b);
	return { entity: hit.id, vector: mul(unit(perp(sub(pos, a))), (hit.cw ? -1 : 1) * (end ? 1 : -1)) };
}

export function drawNumericEntity(d, tool, variant, picks, f, places) {
	const values = numericDrawingValues(d, tool, variant, picks, f, places);
	const origin = xy(values.x, values.y);
	const anchor = picks[0] && dist(origin, picks[0]) < 1e-7 ? picks[0] : origin;
	const { angle: direction = 0 } = values;
	if (['line', 'construction'].includes(tool)) {
		const delta = polar(direction, positive(values.length, '长度') / (variant === 2 ? 2 : 1));
		return drawEntity(d, tool, variant, [anchor, add(anchor, delta)], f);
	}
	if (tool === 'rect') {
		const u = polar(direction, positive(values.width, '宽度'));
		const v = polar(direction + (values.turn ?? Math.PI / 2), positive(values.height, '高度'));
		if (Math.abs(Math.sin(values.turn ?? Math.PI / 2)) < 1e-7)
			throw new Error('两边夹角不能使四边形退化');
		const scale = variant === 1 || variant === 3 ? 0.5 : 1;
		const b = add(anchor, mul(u, scale));
		const c = add(b, mul(v, scale));
		return drawEntity(d, tool, variant, [anchor, variant < 2 ? c : b, c], f);
	}
	if (tool === 'circle') {
		const r = f.numericBasis === 'radius' ? values.radius : values.diameter / 2;
		return drawEntity(d, tool, 0, [anchor, add(anchor, xy(positive(r, '半径'), 0))], f);
	}
	if (tool === 'arc' || (tool === 'slot' && variant >= 2)) {
		const r = positive(values.radius, '半径');
		const span = values.span;
		if (Math.abs(span) < 1e-7 || Math.abs(span) >= TAU - 1e-7)
			throw new Error('扫掠角的绝对值须大于零且小于 360°');
		let center = anchor;
		let start = values.start;
		let tied = null;
		let first;
		if (tool === 'arc' && variant === 2) {
			if (!picks.length)
				throw new Error('先拾取切线弧起点');
			first = picks[0];
			tied = tangentAtEndpoint(d, first);
			center = add(first, mul(perp(tied.vector), Math.sign(span) * r));
			start = dir(sub(first, center));
		}
		first ??= add(center, polar(start, r));
		const last = add(center, polar(start + span, r));
		const options = { ...f, clockwise: span < 0 };
		if (tool === 'slot') {
			const width = positive(values.width, '槽宽');
			if (width >= r * 2)
				throw new Error('槽宽须小于中心线直径');
			return drawEntity(d, tool, 3, [center, first, last, add(center, polar(start, r + width / 2))], options);
		}
		const ids = drawEntity(d, tool, 0, [center, first, last], options);
		if (tied)
			createRelation(d, 'tangent', [tied.entity, ids[0]]);
		return ids;
	}
	if (tool === 'slot') {
		const width = positive(values.width, '槽宽');
		const distance = positive(values.length ?? values.overall - width, '总长减槽宽后的圆心距') / (variant === 1 ? 2 : 1);
		const last = add(anchor, polar(direction, distance));
		return drawEntity(d, tool, variant, [anchor, last, add(last, polar(direction + Math.PI / 2, width / 2))], f);
	}
	if (tool === 'polygon') {
		const sides = Number(f.sides);
		const azimuth = direction - (variant === 1 ? Math.PI / sides : 0);
		return drawEntity(d, tool, variant, [anchor, add(anchor, polar(azimuth, positive(values.diameter, '直径') / 2))], f);
	}
	if (tool === 'ellipse') {
		const spec = exactEllipse(k => values[k], variant === 1);
		if (variant === 0)
			return drawEntity(d, tool, 0, [anchor, spec.points[1], add(anchor, polar(direction + Math.PI / 2, spec.r))], f);
		const ids = [point(d, anchor), point(d, spec.points[1])];
		if (anchor.ref && d.points[anchor.ref] && f.infer !== false)
			createRelation(d, 'coincident', [ids[0], anchor.ref]);
		return [entity(d, 'ellipseArc', ids, { r: spec.r, t0: spec.t0, span: spec.span, construction: f.construction })];
	}
	throw new Error('该绘制方式需要拾取定义点');
}
