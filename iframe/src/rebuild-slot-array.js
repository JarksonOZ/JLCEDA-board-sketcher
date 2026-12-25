import { add, circle3, cross, dir, dist, dot, EPS, mul, patternTransforms, polar, positive, sub, TAU, wrap, xy } from './geometry.js';
import { listSlots, rebuildSlot, setSlotGeometry, slotFeature } from './rebuild-slot.js';

const degree = Math.PI / 180;
const tolerance = 0.000005;
const centerOf = f => xy(f.params.cx, f.params.cy);
const mean = slots => mul(slots.reduce((v, f) => add(v, centerOf(f)), xy(0, 0)), 1 / slots.length);
const slotKind = k => k.kind === 'polar' ? 'slotCircular' : 'slotLinear';
const slotTitle = (kind, n) => `直槽${kind === 'slotCircular' ? '圆周' : '线性'}阵列 · ${n} 槽`;

// 直槽没有正反方向。以两端半圆的圆心核对每个实例，兼容反向绕行的 PCB 路径。
function ends(f) {
	const { length, width, angle } = f.params;
	const delta = polar(angle * degree, (length - width) / 2);
	return [sub(centerOf(f), delta), add(centerOf(f), delta)];
}
function matches(d, slots, pattern) {
	const first = ends(slots[0]);
	return patternTransforms(pattern, d).every(({ map }, i) => {
		const target = ends(slots[i]);
		if (Math.abs(slots[0].params.width - slots[i].params.width) > tolerance)
			return false;
		const [a, b] = first.map(map);
		return (dist(a, target[0]) <= tolerance && dist(b, target[1]) <= tolerance)
			|| (dist(a, target[1]) <= tolerance && dist(b, target[0]) <= tolerance);
	});
}

function describe(slots, pattern, bound) {
	const seed = slots[0];
	const kind = slotKind(pattern);
	const { width, length } = seed.params;
	const p = centerOf(seed);
	const { x: cx, y: cy } = pattern.center || p;
	const params = { width, length };
	if (!bound)
		params.count = pattern.n;
	if (kind === 'slotCircular') {
		params.pitchDiameter = 2 * dist(p, pattern.center);
		params.angle = dir(sub(p, pattern.center)) / degree;
	}
	else {
		params.pitch = pattern.pitch;
		params.angle = wrap(pattern.angle + (pattern.reverse ? Math.PI : 0)) / degree;
	}
	const axis = seed.params.angle - (pattern.center ? params.angle : 0);
	const tilt = axis - 180 * Math.floor((axis + 90 - 1e-6) / 180);
	params.slotAngle = Math.abs(tilt) < 1e-7 ? 0 : tilt;
	Object.assign(params, { cx, cy });
	return {
		id: `${kind}-${pattern.id || seed.ids[0]}`,
		title: slotTitle(kind, pattern.n),
		kind,
		params,
		layer: seed.layer,
		ids: slots.flatMap(f => f.ids),
		slots,
		bound,
		pattern,
	};
}

function circular(d, slots) {
	const center = mean(slots);
	const radius = dist(center, centerOf(slots[0]));
	if (radius <= tolerance || slots.some(f => Math.abs(dist(center, centerOf(f)) - radius) > tolerance))
		return;
	const angle = (f) => {
		const v = sub(centerOf(f), center);
		return v.x > 0 && Math.abs(v.y) < tolerance ? 0 : positive(dir(v));
	};
	const ordered = [...slots].sort((a, b) => angle(a) - angle(b));
	const pattern = { kind: 'polar', center, n: slots.length, span: TAU, stepMode: false, reverse: false, skip: [] };
	if (matches(d, ordered, pattern))
		return { ordered, pattern };
}

function linear(d, slots) {
	const span = (key) => {
		const values = slots.map(f => f.params[key]);
		return Math.max(...values) - Math.min(...values);
	};
	const axis = span('cx') >= span('cy') ? 'cx' : 'cy';
	const ordered = [...slots].sort((a, b) => a.params[axis] - b.params[axis]);
	const first = centerOf(ordered[0]);
	const last = centerOf(ordered.at(-1));
	const pitch = dist(first, last) / (slots.length - 1);
	const angle = dir(sub(last, first));
	const pattern = { kind: 'linear', n: slots.length, angle, pitch, two: false, reverse: false, skip: [] };
	if (pitch > EPS && matches(d, ordered, pattern))
		return { ordered, pattern };
}

// 同规格的多排或多圈槽可能紧挨在一起。等距阵列的中间槽到两侧邻槽
// 距离相等，但它们未必最近。取路径上的全部同规格槽核对，避免截取局部。
function layouts(d, slots) {
	const whole = circular(d, slots) || linear(d, slots);
	if (whole)
		return [whole];
	const points = slots.map(centerOf);
	const found = [];
	const seen = new Set();
	function tryPath(onPath, verify) {
		const subset = slots.filter((_, i) => onPath(points[i]));
		if (subset.length < 3 || subset.length === slots.length)
			return;
		const key = subset.map(f => f.id).join(',');
		if (seen.has(key))
			return;
		seen.add(key);
		const match = verify(d, subset);
		if (match)
			found.push(match);
	}
	for (const a of points) {
		const neighbors = points.filter(p => p !== a).map(p => ({ p, gap: dist(a, p) })).sort((u, v) => u.gap - v.gap);
		if (neighbors[0].gap < tolerance)
			continue;
		const lines = [];
		for (let i = 0; i < neighbors.length; i++) {
			const { p: b, gap } = neighbors[i];
			const direction = mul(sub(b, a), 1 / gap);
			for (let j = i + 1; j < neighbors.length && neighbors[j].gap - gap <= 2 * tolerance; j++) {
				const c = neighbors[j].p;
				const side = sub(c, a);
				// 等分整圈至少有三槽，相邻两条弦的夹角至少为 60°。
				if (dot(direction, side) > gap / 2 + 2 * tolerance)
					continue;
				const height = Math.abs(cross(direction, side));
				if (height <= Math.max(tolerance, EPS * Math.max(1, neighbors[j].gap) / gap)) {
					if (!lines.some(v => Math.abs(cross(v, sub(b, a))) <= tolerance)) {
						lines.push(direction);
						tryPath(p => Math.abs(cross(direction, sub(p, a))) <= tolerance, linear);
					}
					continue;
				}
				// 相邻弦的转角应能整分一圈，先排除大批无关的等腰三角形。
				const turn = Math.atan2(height, -dot(direction, side));
				const n = Math.round(TAU / turn);
				if (n < 3 || n > slots.length || Math.abs(turn - TAU / n) * gap > 4 * tolerance)
					continue;
				const center = circle3(a, b, c);
				const radius = dist(a, center);
				tryPath(p => Math.abs(dist(p, center) - radius) <= tolerance * 10, circular);
			}
		}
	}
	// 交叉槽列存在多种分组解释时保留独立槽。
	const used = new Map();
	for (const { ordered } of found) {
		for (const f of ordered)
			used.set(f, (used.get(f) || 0) + 1);
	}
	return found.filter(m => m.ordered.every(f => used.get(f) === 1));
}

export function detectSlotArrays(d, contours) {
	const bound = new Set(d.pcbEdits?.flatMap(e => e.members));
	const buckets = [];
	for (const slot of [...contours, ...listSlots(d)]) {
		if (slot.kind !== 'slot' || slot.ids.some(id => d.entities[id].p.includes('O')))
			continue;
		const { width, length } = slot.params;
		const original = bound.has(slot.ids[0]);
		const bucket = buckets.find(b => b.layer === slot.layer && b.bound === original
			&& Math.abs(b.width - width) <= tolerance && Math.abs(b.length - length) <= tolerance);
		if (bucket)
			bucket.slots.push(slot);
		else
			buckets.push({ layer: slot.layer, bound: original, width, length, slots: [slot] });
	}
	const result = [];
	for (const { slots, bound } of buckets) {
		if (slots.length < 3 || slots.length > 1000)
			continue;
		for (const { ordered, pattern } of layouts(d, slots))
			result.push(describe(ordered, pattern, bound));
	}
	return result;
}

function nativeSlot(d, id) {
	const e = d.entities[id];
	const layer = e?.layer || 'board';
	if (e?.kind === 'slot' && !e.construction && ['board', 'cutout'].includes(layer))
		return slotFeature('slot', [id], layer, e.p.map(pid => d.points[pid]), e.r);
}

export function listSlotArrays(d) {
	const result = [];
	for (const k of d.patterns) {
		if (k.seeds.length !== 1 || k.skip?.length || k.two || k.axisRef || k.centerRef)
			continue;
		if (k.kind !== 'linear' && !(k.kind === 'polar' && !k.stepMode && Math.abs(k.span - TAU) <= EPS))
			continue;
		const seed = nativeSlot(d, k.seeds[0]);
		if (seed && (k.kind !== 'polar' || dist(centerOf(seed), k.center) > tolerance))
			result.push(describe([seed], k, false));
	}
	for (const g of d.groups || []) {
		if (!['slotCircular', 'slotLinear'].includes(g.kind) || g.seeds.length !== g.n)
			continue;
		const slots = g.seeds.map(id => nativeSlot(d, id));
		if (slots.some(f => !f || f.layer !== slots[0].layer))
			continue;
		const pattern = g.kind === 'slotCircular'
			? { kind: 'polar', center: mean(slots), n: g.n, span: TAU }
			: { kind: 'linear', n: g.n, pitch: dist(centerOf(slots[0]), centerOf(slots[1])), angle: dir(sub(centerOf(slots[1]), centerOf(slots[0]))) };
		if (pattern.pitch <= EPS || !matches(d, slots, pattern))
			continue;
		result.push(describe(slots, pattern, true));
	}
	return result;
}

export function rebuildSlotArray(d, f) {
	const ids = f.slots.map((slot) => {
		if (slot.ids.length > 1)
			rebuildSlot(d, slot);
		return slot.ids[0];
	});
	if (f.bound) {
		// 每个挖槽都有独立的 PCB 原件。保留实体、成员顺序和绑定，绝不生成重复的虚拟副本。
		const base = f.pattern.center || centerOf(f.slots[0]);
		(d.groups ??= []).push({ kind: f.kind, name: f.title, id: `g${++d.seq}`, seeds: ids, base, n: ids.length });
	}
	else {
		// 已经过单槽的外部引用与共享点检查，可将其余槽替换为原生阵列实例。
		for (const id of ids.slice(1)) {
			for (const pid of d.entities[id].p)
				delete d.points[pid];
			delete d.entities[id];
		}
		const id = `k${++d.seq}`;
		d.patterns.push({ ...f.pattern, id, seeds: [ids[0]] });
		return `${f.kind}-${id}`;
	}
	return f.id;
}

export function editSlotArray(d, f, values) {
	const { width, length, count, cx, cy, pitch, pitchDiameter, angle, slotAngle } = { ...f.params, ...values };
	const circular = f.kind === 'slotCircular';
	const origin = xy(cx, cy);
	const direction = angle * degree;
	if (f.bound) {
		const group = d.groups.find(g => g.kind === f.kind && g.seeds[0] === f.ids[0]);
		group.base = origin;
	}
	else {
		const k = d.patterns.find(k => k.id === f.pattern.id);
		if (count < 2)
			throw new Error('直槽阵列至少需要两个槽');
		k.n = count;
		if (circular)
			k.center = origin;
		else
			Object.assign(k, { angle: direction - (k.reverse ? Math.PI : 0), pitch });
	}
	for (const [i, id] of f.ids.entries()) {
		const e = d.entities[id];
		const phase = direction + (circular ? i * TAU / f.ids.length : 0);
		const center = add(origin, polar(phase, circular ? pitchDiameter / 2 : pitch * i));
		let axis = slotAngle + (circular ? phase / degree : 0);
		// 选择与原定义点顺序一致的端部，避免翻转路径产生无意义的写回。
		if (dot(polar(axis * degree), sub(d.points[e.p[1]], d.points[e.p[0]])) < 0)
			axis += 180;
		setSlotGeometry(d, e, { width, length, cx: center.x, cy: center.y, angle: axis });
	}
}
