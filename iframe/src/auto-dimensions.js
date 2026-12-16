import { dimText, labelWidth, visibleDimensions } from './dimension-layout.js';
import { add, curvePieces, dir, dist, dot, entityPoints, EPS, mix, mul, patternTransforms, perp, polar, sub, sweep, TAU, unit, xy } from './geometry.js';
import { physicalBox } from './topology.js';

// 用粗网格记录屏幕空间的占用情况，自动标注的标准偏移量为 26 像素。
// 在高倍缩放下，避免沿延伸到远处的基准线逐格遍历。
function layoutSpace(offset) {
	const cell = offset / 4;
	const rows = new Map();
	function visit(x, y, mark) {
		const row = Math.floor(y / cell);
		const col = Math.floor(x / cell);
		let cells = rows.get(row);
		const current = cells?.get(col) || 0;
		if (mark > current) {
			if (!cells) {
				cells = new Map();
				rows.set(row, cells);
			}
			cells.set(col, mark);
		}
		return current;
	}
	function box(p, width, mark = 0) {
		let score = 0;
		const left = p.x - width / 2;
		const bottom = p.y - 0.5 * cell;
		for (let i = 0; i <= Math.ceil(width / cell); i++) {
			for (let j = 0; j < 4; j++)
				score += visit(left + i * cell, bottom + j * cell, mark);
		}
		return score;
	}
	function segment(a, b, mark = 0) {
		const count = Math.min(64, Math.ceil(dist(a, b) / cell));
		let score = 0;
		for (let i = 0; i < count; i++) {
			const p = mix(a, b, i / count);
			score += visit(p.x, p.y, mark) > 8 ? 4 : 0;
		}
		return score;
	}
	function arc(center, radius, start = 0, span = TAU) {
		const count = Math.min(72, Math.ceil(8 * radius / offset));
		for (let i = 0; i < count; i++) {
			const p = add(center, polar(start + span * i / count, radius));
			visit(p.x, p.y, 8);
		}
	}
	return { box, segment, visit, arc };
}

// 节圆标注的箭头应落在两孔之间，避让时也要算上阵列的虚拟孔。
function pitchGaps(d, e) {
	if (!e?.construction || e.kind !== 'circle')
		return;
	const center = d.points[e.p[0]];
	for (const k of d.patterns) {
		if (k.kind !== 'polar' || k.centerRef !== e.p[0] || k.n < 3)
			continue;
		const seed = d.points[d.entities[k.seeds[0]].p[0]];
		if (Math.abs(dist(seed, center) - e.r) <= EPS)
			return { start: dir(sub(seed, center)), step: TAU / k.n };
	}
}

// 在有限范围内尝试不同的标注位置和引线方向。
// 即使找不到空位，也要限制标注与对应图元的距离。
function* placements(c, a, b, offset, width, gaps) {
	const { type, anchor } = c;
	if (type === 'hdist' || type === 'vdist') {
		const horizontal = type === 'hdist';
		const axis = horizontal ? 'y' : 'x';
		const side = Math.sign(anchor[axis] - a[axis]);
		const pitch = horizontal ? 1.1 * offset : width + 0.35 * offset;
		for (let row = 0; row < (horizontal ? 5 : 3); row++) {
			for (const shift of [0, 1, -1, 2, -2]) {
				const delta = horizontal ? xy(shift * width, row * pitch * side) : xy(row * pitch * side, shift * 1.1 * offset);
				const p = add(anchor, delta);
				const q = horizontal ? xy(a.x, p.y) : xy(p.x, a.y);
				const r = horizontal ? xy(b.x, p.y) : xy(p.x, b.y);
				yield { p, lines: [[a, q], [b, r], [q, p], [p, r]] };
			}
		}
		return;
	}
	const radial = type === 'diameter' || type === 'radius' || type === 'arcLength';
	const angle = type === 'orientation';
	const base = radial || angle || type === 'minor' || type === 'major' ? a : type === 'width' ? b : mix(a, b || a, 0.5);
	const direction = dir(sub(anchor, base));
	const initial = dist(base, anchor);
	if (angle && c.groupDriver && Math.abs(c.value) < EPS) {
		const tip = mix(a, b, 0.45);
		for (const side of [1, -1, 2, -2]) {
			const p = add(tip, xy(offset, side * 1.4 * offset));
			yield { p, lines: [[tip, p]] };
		}
		return;
	}
	let length = 0;
	if (radial)
		length = type === 'diameter' ? c.value / 2 : Math.max(0, initial - 1.5 * offset);
	if (angle)
		length = Math.min(initial, 1.4 * offset);
	const turns = type === 'diameter' || angle ? [0, 1, -1, 2, -2, 3, -3, 4] : [0];
	for (const step of [0, 1.1, 2.2, 3.3]) {
		for (const turn of turns) {
			let ray = direction + turn * Math.PI / 4;
			if (gaps)
				ray = gaps.start + (Math.floor((ray - gaps.start) / gaps.step) + 0.5) * gaps.step;
			const p = add(base, polar(ray, initial + step * offset));
			const root = add(base, polar(angle ? direction : ray, length));
			yield { p, lines: [[root, p]] };
		}
	}
}

function clipCost(v, p, width) {
	if (!v)
		return 0;
	const x = v.ox + p.x * v.s;
	const y = v.oy - p.y * v.s;
	const pad = width * v.s / 2;
	const overflow = Math.max(0, pad - x, x + pad - v.w) + Math.max(0, 19 - y, y + 4 - v.h);
	return overflow ? 250 + overflow : 0;
}

// 最终排版时，只为求解器保留的约束预留空间。
export function layoutDefinitionDimensions(d, added, options = {}) {
	const pending = added.filter(c => c.dimension && c.anchor);
	if (!pending.length)
		return;
	const offset = options.offset > 0 ? options.offset : 1;
	const priority = new Set(visibleDimensions(d, 'key'));
	pending.sort((a, b) => Number(priority.has(b)) - Number(priority.has(a)));
	const space = layoutSpace(offset);
	const width = c => (labelWidth(dimText(d, c, options.dimensionDecimals, c.value)) + 6) * offset / 26;
	const newIds = new Set(pending.map(c => c.id));
	for (const c of d.constraints) {
		if (c.dimension && c.anchor && !c.dangling && !c.internal && !newIds.has(c.id))
			space.box(c.anchor, width(c), 100);
	}
	for (const p of Object.values(d.points))
		space.visit(p.x, p.y, 8);
	for (const e of Object.values(d.entities)) {
		if (e.kind === 'line')
			space.segment(d.points[e.p[0]], d.points[e.p[1]], 8);
		if (e.kind === 'circle')
			space.arc(d.points[e.p[0]], e.r);
		if (e.kind === 'arc') {
			const [a, b, c] = e.p.map(id => d.points[id]);
			space.arc(a, dist(a, b), dir(sub(b, a)), sweep(b, c, a, e.cw));
		}
	}
	for (const k of d.patterns) {
		const holes = k.seeds.map(id => d.entities[id]).filter(e => e.kind === 'circle');
		if (holes.length && (k.kind === 'polar' || k.kind === 'linear')) {
			for (const placement of patternTransforms(k, d)) {
				if (!placement.skipped) {
					for (const e of holes)
						space.arc(placement.map(d.points[e.p[0]]), e.r);
				}
			}
		}
	}
	for (const c of pending) {
		const [first, second] = c.refs;
		const ids = d.entities[first]?.p || [first, second];
		const gaps = c.groupDriver && pitchGaps(d, d.entities[first]);
		const w = width(c);
		let best = Infinity;
		let placement;
		for (const candidate of placements(c, d.points[ids[0]], d.points[ids[1]], offset, w, gaps)) {
			const { p, lines } = candidate;
			let score = dist(c.anchor, p) / offset + space.box(p, w) + clipCost(options.viewport, p, w);
			if (score >= best)
				continue;
			for (const [a, b] of lines)
				score += space.segment(a, b);
			if (score < best) {
				best = score;
				placement = candidate;
				if (!score)
					break;
			}
		}
		if (!placement)
			continue;
		c.anchor = placement.p;
		if (c.type === 'diameter' || c.type === 'radius')
			c.radialStyle = 'leader';
		space.box(c.anchor, w, 100);
		for (const [a, b] of placement.lines)
			space.segment(a, b, 1);
	}
}

export function* definitionDimensions(d, entityIds, datum = 'O', offset = 1, options = {}) {
	const { datumX = datum, datumY = datum, sideX = 'auto', sideY = 'auto' } = options;
	const entities = [...new Set(entityIds)].map(id => d.entities[id]).filter(Boolean);
	const centers = entities.filter(e => ['circle', 'arc', 'arcslot', 'ellipse', 'ellipseArc', 'polygon'].includes(e.kind));
	const points = new Set([...centers.map(e => e.p[0]), ...entities.flatMap(entityPoints)]);
	if (!points.size)
		return;
	const xs = [...points].map(id => d.points[id].x);
	const ys = [...points].map(id => d.points[id].y);
	const lo = xy(Math.min(...xs), Math.min(...ys));
	const hi = xy(Math.max(...xs), Math.max(...ys));
	// 仅看圆心或两个端点无法确定圆弧类特征的完整范围。
	// 布置坐标标注时要避开实际轮廓。
	for (const e of entities) {
		if (!['circle', 'arc', 'arcslot', 'slot', 'polygon', 'ellipse', 'ellipseArc'].includes(e.kind))
			continue;
		for (const part of curvePieces(d, e, Math.max(0.008, offset / 10))) {
			const box = physicalBox(part);
			lo.x = Math.min(lo.x, box.minX);
			lo.y = Math.min(lo.y, box.minY);
			hi.x = Math.max(hi.x, box.maxX);
			hi.y = Math.max(hi.y, box.maxY);
		}
	}
	const center = mix(lo, hi, 0.5);
	const angles = [];
	const tangentAxis = new Map();
	const key = (type, refs) => {
		const line = refs.length === 1 && d.entities[refs[0]]?.kind === 'line';
		return `${type}:${[...(line ? d.entities[refs[0]].p : refs)].sort().join(',')}`;
	};
	const seen = new Set(d.constraints.filter(c => c.dimension && !c.reference && !c.dangling).map(c => key(c.type, c.refs)));

	function* label(type, refs, base, direction, gap = offset) {
		const id = key(type, refs);
		if (seen.has(id))
			return;
		seen.add(id);
		yield { type, refs, anchor: add(base, mul(direction, gap)) };
	}
	function* projected(type, refs, a, b) {
		const m = mix(a, b, 0.5);
		if (type === 'hdist') {
			const side = sideX === 'top' || (sideX === 'auto' && m.y > center.y) ? 1 : -1;
			yield* label(type, refs, xy(m.x, side > 0 ? Math.max(hi.y, a.y, b.y) : Math.min(lo.y, a.y, b.y)), xy(0, side));
		}
		else {
			const side = sideY === 'right' || (sideY === 'auto' && m.x > center.x) ? 1 : -1;
			yield* label(type, refs, xy(side > 0 ? Math.max(hi.x, a.x, b.x) : Math.min(lo.x, a.x, b.x), m.y), xy(side, 0), 2.2 * offset);
		}
	}
	// 优先标注可直接编辑的尺寸，避免分别标注两端的位置。
	// 半径转动时，优先选择沿切线方向变化更明显的坐标。
	for (const e of entities) {
		const [a, b, c] = e.p.map(id => d.points[id]);
		const refs = [e.id];
		if (e.kind === 'circle') {
			const direction = dist(a, center) < EPS ? polar(Math.PI / 4) : unit(sub(a, center));
			yield* label('diameter', refs, a, direction, e.r + 1.5 * offset);
			continue;
		}
		if (!b || dist(a, b) < EPS)
			continue;
		const axis = unit(sub(b, a));
		const normal = perp(axis);
		const mid = mix(a, b, 0.5);
		const outward = dot(normal, sub(mid, center)) > 0 ? normal : mul(normal, -1);
		if (e.kind === 'line') {
			if (Math.abs(a.y - b.y) < EPS || Math.abs(axis.y) < 1e-5) {
				yield* projected('hdist', refs, a, b);
			}
			else if (Math.abs(a.x - b.x) < EPS || Math.abs(axis.x) < 1e-5) {
				yield* projected('vdist', refs, a, b);
			}
			else {
				yield* label('length', refs, mid, outward);
				angles.push({ refs, a, direction: polar(dir(axis) / 2) });
			}
			continue;
		}
		if (e.kind === 'conic') {
			yield* label('conicRho', refs, b, outward);
			continue;
		}
		if (!['arc', 'arcslot', 'slot', 'ellipse', 'ellipseArc', 'polygon', 'parabola'].includes(e.kind))
			continue;
		const arc = e.kind === 'arc' || e.kind === 'arcslot';
		for (const id of e.p.slice(1)) {
			const v = sub(d.points[id], a);
			const preferred = Math.abs(v.x) > Math.abs(v.y) ? 'vdist' : 'hdist';
			// 以端点为基准时，圆心绕该端点旋转。
			const axisDatum = preferred === 'hdist' ? datumX : datumY;
			tangentAxis.set(id === axisDatum ? e.p[0] : id, preferred);
		}
		if (arc) {
			const span = sweep(b, c, a, e.cw);
			if (e.kind === 'arc') {
				yield* label('radius', refs, a, polar(dir(axis) + span / 3), dist(a, b) + 1.5 * offset);
				yield* label('arcLength', refs, a, polar(dir(axis) + 2 * span / 3), dist(a, b) + 1.5 * offset);
				continue;
			}
			yield* label('width', refs, a, polar(dir(axis) + span / 2), dist(a, b) + e.r + offset);
		}
		if (e.kind === 'ellipse' || e.kind === 'ellipseArc') {
			yield* label('major', refs, a, normal, e.r + offset);
			yield* label('minor', refs, a, axis, dist(a, b) + 2.2 * offset);
		}
		else {
			if (e.kind === 'slot')
				yield* label('width', refs, b, axis, e.r + 2.2 * offset);
			yield* label('distance', e.p.slice(0, 2), mid, outward, offset + (e.r || 0));
		}
	}
	for (const { refs, a, direction } of angles)
		yield* label('orientation', refs, a, direction, 2 * offset);

	// 将两个坐标分别作为候选，点在坐标轴上时也保留差值为零的候选。
	// makeDimension 会保留差值的正负号。
	const positions = [];
	for (const id of points) {
		if (id === 'O')
			continue;
		const b = d.points[id];
		for (const [type, axisDatum, key] of [['hdist', datumX, 'x'], ['vdist', datumY, 'y']]) {
			const origin = id === axisDatum ? 'O' : axisDatum;
			const a = d.points[origin];
			const delta = b[key] - a[key];
			const weak = tangentAxis.has(id) && tangentAxis.get(id) !== type;
			const priority = id === axisDatum ? -1 : weak ? 2 : Math.abs(delta) < EPS ? 1 : 0;
			positions.push({ type, refs: [origin, id], a, b, priority });
		}
	}
	for (const { type, refs, a, b } of positions.sort((u, v) => u.priority - v.priority))
		yield* projected(type, refs, a, b);
}
