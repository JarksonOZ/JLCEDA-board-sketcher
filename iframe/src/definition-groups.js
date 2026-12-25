import { add, dir, dist, entity, entityPoints, EPS, format, mul, patternTransforms, point, polar, positive, rule, sub, TAU, xy } from './geometry.js';
import { sheetId } from './sheets.js';
import { createRelation, makeDimension } from './solver.js';

// 重建阵列时，种子孔、形心和原始孔心的坐标误差会叠加。
const positionTolerance = 1e-6;

// 将圆转换为虚拟阵列实例时会删除原圆及其圆心。
// 即使只处理选区，也只能转换与其他图元无关联的圆。
function unavailable(d) {
	const busy = new Set(['O']);
	const used = new Set();
	for (const e of Object.values(d.entities)) {
		for (const id of entityPoints(e)) {
			if (used.has(id))
				busy.add(id);
			used.add(id);
		}
		for (const id of e.textStyle?.path || [])
			busy.add(id);
		if (e.mirrorPeer) {
			busy.add(e.id);
			busy.add(e.mirrorPeer);
		}
	}
	for (const c of d.constraints) {
		for (const id of c.refs)
			busy.add(id);
	}
	for (const k of [...d.patterns, ...(d.groups || [])]) {
		for (const id of [...k.seeds, k.centerRef, k.axisRef, k.axisRef2])
			busy.add(id);
	}
	for (const edit of d.pcbEdits || []) {
		for (const id of edit.members)
			busy.add(id);
	}
	for (const sheet of d.otherSheets || []) {
		for (const c of sheet.constraints) {
			if (c.sketchReference?.sheet === sheetId(d))
				busy.add(c.sketchReference.entity);
		}
	}
	return busy;
}

function matches(d, pattern, members) {
	const seed = members[0];
	// 回读的孔心可能已舍入到 0.0001 mil 或 0.00001 mm。仅圆周阵列的孔位
	// 允许最多 5 纳米误差，逐孔校验角度和半径，孔径仍按原精度判断。
	const tolerance = d.pcbOutline && pattern.kind === 'polar' ? 0.000005 : positionTolerance;
	return patternTransforms(pattern, d).every(({ map }, i) =>
		dist(map(seed.p), members[i].p) <= tolerance && Math.abs(seed.r - members[i].r) <= EPS);
}

// 仅识别完整的矩形阵列。若无关孔组中恰好有几个孔对齐，
// 避免将这几个孔单独提取为一排。
function grid(d, circles, diameter) {
	if (circles.length < 4 || circles.length > 4000)
		return;
	const sorted = [...circles].sort((a, b) => a.p.y - b.p.y);
	const n = sorted.findIndex(e => e.p.y - sorted[0].p.y > EPS);
	if (n < 2 || n > 1000 || sorted.length % n)
		return;
	const n2 = sorted.length / n;
	const members = [];
	for (let i = 0; i < sorted.length; i += n)
		members.push(...sorted.slice(i, i + n).sort((a, b) => a.p.x - b.p.x));
	const pitch = (members[n - 1].p.x - members[0].p.x) / (n - 1);
	const pitch2 = (members.at(-1).p.y - members[0].p.y) / (n2 - 1);
	const pattern = { kind: 'linear', n, pitch, angle: 0, reverse: false, two: true, n2, pitch2, angle2: Math.PI / 2, reverse2: false, skip: [] };
	if (Math.min(pitch, pitch2) > diameter + EPS && matches(d, pattern, members))
		return { kind: 'linear', members, pattern, pitch, pitch2 };
}

function recognize(d, circles) {
	const n = circles.length;
	const diameter = circles[0].r * 2;
	const rectangular = grid(d, circles, diameter);
	if (rectangular)
		return rectangular;
	const mean = mul(circles.reduce((p, e) => add(p, e.p), xy(0, 0)), 1 / n);
	const center = dist(mean, d.points.O) <= EPS ? xy(0, 0) : mean;
	const base = { n, reverse: false, skip: [] };
	if (n >= 3 && n <= 1000) {
		// 逐个检查变换后的实例。仅凭节圆半径相同，
		// 无法确认圆周阵列是否完整，也无法确定缺孔位置。
		const angle = (e) => {
			const v = sub(e.p, center);
			return v.x > 0 && Math.abs(v.y) <= EPS ? 0 : positive(dir(v));
		};
		// 完整圆周阵列的形心处可能另有一个独立孔。
		// 即便孔径相同，也应保留该孔的独立性。
		const middle = circles.find(e => dist(e.p, center) <= positionTolerance);
		const radial = circles.filter(e => e !== middle).sort((a, b) => angle(a) - angle(b));
		const radius = dist(radial[0].p, center);
		const polarPattern = { ...base, n: radial.length, kind: 'polar', center, span: TAU, stepMode: false };
		if (radial.length >= 3 && (!middle || radius > diameter + EPS)
			&& 2 * radius * Math.sin(Math.PI / radial.length) > diameter + EPS && matches(d, polarPattern, radial)) {
			return { kind: 'circular', members: radial, pattern: polarPattern, pitchDiameter: 2 * radius };
		}

		// 沿坐标跨度较大的轴投影排序，使近乎竖直或向下倾斜的孔列
		// 也具有明确的排列方向。
		const range = axis => Math.max(...circles.map(e => e.p[axis])) - Math.min(...circles.map(e => e.p[axis]));
		const axis = range('x') >= range('y') ? 'x' : 'y';
		const row = [...circles].sort((a, b) => a.p[axis] - b.p[axis]);
		const v = sub(row.at(-1).p, row[0].p);
		const pitch = dist(row.at(-1).p, row[0].p) / (n - 1);
		const linear = { ...base, kind: 'linear', pitch, angle: dir(v), two: false, n2: 1, pitch2: pitch, angle2: dir(v) + Math.PI / 2, reverse2: false };
		if (pitch > diameter + EPS && matches(d, linear, row))
			return { kind: 'linear', members: row, pattern: linear, pitch };
	}
	return { kind: 'equal', members: circles };
}

export function detectDefinitionGroups(d, ids = Object.keys(d.entities)) {
	const busy = unavailable(d);
	const candidates = [];
	for (const id of new Set(ids)) {
		const e = d.entities[id];
		if (e?.kind !== 'circle' || e.construction || busy.has(id) || busy.has(e.p[0]))
			continue;
		const layer = e.layer || 'board';
		if (!['board', 'cutout'].includes(layer) || (layer === 'board' && e.source))
			continue;
		candidates.push({ id, layer, r: e.r, p: d.points[e.p[0]] });
	}
	const buckets = [];
	for (const e of candidates.sort((a, b) => a.layer.localeCompare(b.layer) || a.r - b.r)) {
		const first = buckets.at(-1)?.[0];
		if (!first || first.layer !== e.layer || e.r - first.r > EPS)
			buckets.push([]);
		buckets.at(-1).push(e);
	}

	const result = [];
	const size = value => `${format(value, d.unit)} ${d.unit}`;
	for (const circles of buckets) {
		if (circles.length < 2)
			continue;
		const { kind, members, ...shape } = recognize(d, circles);
		const groupIds = members.map(e => e.id);
		const title = { circular: '圆周阵列', linear: '线性阵列', equal: '同径孔组' }[kind];
		const diameter = 2 * members[0].r;
		const layer = members[0].layer;
		const details = [layer === 'board' ? '板框' : '挖槽', `Ø${size(diameter)}`];
		if (kind === 'circular')
			details.push(`节圆 Ø${size(shape.pitchDiameter)}`);
		if (kind === 'linear')
			details.push(shape.pitch2 ? `间距 ${size(shape.pitch)} × ${size(shape.pitch2)}` : `间距 ${size(shape.pitch)}`);
		result.push({
			id: `${kind}-${groupIds[0].replace(/[^a-z0-9]/gi, '-')}-${members.length}`,
			title: `${title} · ${members.length} 孔`,
			summary: details.join(' · '),
			ids: groupIds,
			kind,
			diameter,
			layer,
			...shape,
		});
	}
	return result;
}

function drive(d, type, id, anchor) {
	const c = makeDimension(d, type, [id], anchor);
	c.groupDriver = true;
	return rule(d, type, [id], c);
}

function pitchCircle(d, k, seed, created, offset) {
	const atOrigin = dist(k.center, d.points.O) <= EPS;
	k.centerRef = atOrigin ? 'O' : point(d, k.center);
	if (!atOrigin)
		createRelation(d, 'fix', [k.centerRef]);
	const center = d.points[k.centerRef];
	const hole = d.points[seed.p[0]];
	const radius = dist(center, hole);
	const options = { construction: true, definitionGuide: true, layer: seed.layer || 'board' };
	const guide = entity(d, 'circle', [k.centerRef], { ...options, r: radius });
	const spoke = entity(d, 'line', [k.centerRef, seed.p[0]], options);
	created.push(guide, spoke);
	createRelation(d, 'coincident', [seed.p[0], guide]);
	drive(d, 'diameter', guide, add(center, polar(3 * Math.PI / 4, radius + 2 * offset)));
	drive(d, 'orientation', spoke, add(center, polar(dir(sub(hole, center)) / 2, Math.min(radius / 2, 3 * offset))));
}

// 仅在用户明确勾选孔组后，在规划用的草图副本上调用。
export function applyDefinitionGroups(d, groups, { offset = 1 } = {}) {
	const removed = [];
	const removedPoints = [];
	const created = [];
	const patterns = [];
	const start = d.constraints.length;
	const selected = groups.flatMap(g => g.ids);
	const candidates = detectDefinitionGroups(d, selected);
	const valid = groups.map(g => candidates.find(group =>
		group.id === g.id && group.layer === g.layer && group.diameter === g.diameter && group.ids.length === g.ids.length
		&& group.ids.every((id, i) => id === g.ids[i])));
	if (new Set(selected).size !== selected.length || valid.some(g => !g))
		throw new Error('孔组已变化，请重新识别并确认');
	for (const group of valid) {
		const [first, ...others] = group.ids;
		const seed = d.entities[first];
		const center = d.points[seed.p[0]];
		drive(d, 'diameter', first, add(center, polar(Math.PI / 4, seed.r + 1.5 * offset)));
		if (group.kind === 'equal') {
			for (const id of others)
				createRelation(d, 'equal', [first, id]);
			continue;
		}
		const k = { ...group.pattern, id: `k${++d.seq}`, seeds: [first] };
		if (group.kind === 'circular')
			pitchCircle(d, k, seed, created, offset);
		const members = group.ids.map((id) => {
			const e = d.entities[id];
			return { r: e.r, p: d.points[e.p[0]] };
		});
		if (!matches(d, k, members))
			throw new Error('阵列无法保持原孔位置或孔径');
		for (const id of others) {
			const pid = d.entities[id].p[0];
			removed.push(id);
			removedPoints.push(pid);
			delete d.entities[id];
			delete d.points[pid];
		}
		d.patterns.push(k);
		patterns.push(k);
	}
	const added = d.constraints.slice(start);
	for (const c of added)
		c.autoDefined = true;
	return { removed, removedPoints, created, patterns, added };
}
