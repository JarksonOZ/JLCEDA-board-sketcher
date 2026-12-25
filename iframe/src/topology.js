import {
	add,
	chains,
	cross,
	dir,
	dist,
	dot,
	edgeAt,
	edgeParams,
	EPS,
	intersections,
	L,
	lengthOf,
	mul,
	nearestPiece,
	outlines,
	perp,
	polar,
	positive,
	sub,
	TAU,
	unit,
	validate,
} from './geometry.js';

const MIL = 0.0254;
function pointInside(p, ring) {
	if (ring[0].k === 'C')
		return dist(p, ring[0].c) < ring[0].r;
	let inside = false;
	for (const edge of ring) {
		const { a, b } = edge;
		if (edge.k === 'L') {
			if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y))
				inside = !inside;
			continue;
		}
		// 相邻两个纵向极值点之间的弧段与水平射线最多相交一次。
		const start = dir(sub(a, edge.c));
		const end = start + edge.sw;
		const lo = Math.min(start, end);
		const hi = Math.max(start, end);
		const cuts = [lo];
		for (let t = Math.PI / 2 + Math.ceil((lo - Math.PI / 2) / Math.PI) * Math.PI; t < hi; t += Math.PI) {
			if (t > lo)
				cuts.push(t);
		}
		cuts.push(hi);
		const r = dist(a, edge.c);
		const dy = p.y - edge.c.y;
		for (let i = 1; i < cuts.length; i++) {
			const lowY = i === 1 ? (start <= end ? a.y : b.y) : edge.c.y + r * Math.sin(cuts[i - 1]);
			const highY = i === cuts.length - 1 ? (start <= end ? b.y : a.y) : edge.c.y + r * Math.sin(cuts[i]);
			if ((lowY > p.y) === (highY > p.y))
				continue;
			const side = Math.sign(Math.cos((cuts[i - 1] + cuts[i]) / 2));
			if (p.x < edge.c.x + side * Math.sqrt(Math.max(0, r * r - dy * dy)))
				inside = !inside;
		}
	}
	return inside;
}
function loopInfo(segments) {
	const first = segments[0];
	const probe = first.k === 'C' ? add(first.c, polar(0, first.r)) : first.a;
	const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
	let area = 0;
	for (const p of segments) {
		const b = physicalBox(p);
		box.minX = Math.min(box.minX, b.minX);
		box.minY = Math.min(box.minY, b.minY);
		box.maxX = Math.max(box.maxX, b.maxX);
		box.maxY = Math.max(box.maxY, b.maxY);
		if (p.k === 'C')
			area += 2 * Math.PI * p.r ** 2;
		else if (p.k === 'L')
			area += cross(sub(p.a, probe), sub(p.b, probe));
		else
			area += cross(sub(p.c, probe), sub(p.b, p.a)) + dist(p.a, p.c) ** 2 * p.sw;
	}
	if (Math.abs(area) < EPS)
		throw Object.assign(new Error('零面积轮廓'), { ids: segments.map(p => p.owner) });
	return { segments, probe, box, area };
}
function physicalBox(p) {
	if (p.k === 'C')
		return { minX: p.c.x - p.r, maxX: p.c.x + p.r, minY: p.c.y - p.r, maxY: p.c.y + p.r };
	const pts = [p.a, p.b];
	if (p.k === 'A') {
		const r = dist(p.a, p.c);
		for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
			const q = add(p.c, polar(a, r));
			if (dist(nearestPiece(p, q), q) < 1e-5)
				pts.push(q);
		}
	}
	return {
		minX: Math.min(...pts.map(q => q.x)),
		maxX: Math.max(...pts.map(q => q.x)),
		minY: Math.min(...pts.map(q => q.y)),
		maxY: Math.max(...pts.map(q => q.y)),
	};
}
function overlapPoint(a, b) {
	if (a.k === 'L' && b.k === 'L') {
		const u = unit(sub(a.b, a.a));
		if (Math.abs(cross(u, sub(b.a, a.a))) > 1e-6 || Math.abs(cross(u, sub(b.b, a.a))) > 1e-6)
			return null;
		const l = dist(a.a, a.b);
		const s = dot(u, sub(b.a, a.a));
		const e = dot(u, sub(b.b, a.a));
		const lo = Math.max(0, Math.min(s, e));
		const hi = Math.min(l, Math.max(s, e));
		return hi - lo > 1e-6 ? add(a.a, mul(u, (lo + hi) / 2)) : null;
	}
	if (
		a.k !== 'L'
		&& b.k !== 'L'
		&& dist(a.c, b.c) < 1e-6
		&& Math.abs((a.r ?? dist(a.c, a.a)) - (b.r ?? dist(b.c, b.a))) < 1e-6
	) {
		if (a.k === 'C' || b.k === 'C')
			return edgeAt(a.k === 'C' ? b : a, 0.5);
		// 将圆弧起点统一到逆时针方向，跨越零度的公共区间也取完整弧段的中点。
		const start = p => positive(dir(sub(p.sw < 0 ? p.b : p.a, p.c)));
		const x = start(a);
		const y = start(b);
		let span = EPS;
		let point = null;
		for (const shift of [-TAU, 0, TAU]) {
			const lo = Math.max(x, y + shift);
			const hi = Math.min(x + Math.abs(a.sw), y + shift + Math.abs(b.sw));
			if (hi - lo > span) {
				span = hi - lo;
				point = add(a.c, polar((lo + hi) / 2, dist(a.a, a.c)));
			}
		}
		return point;
	}
	return null;
}
// 短边的叉积和判别式会随边长缩小。临时扩展至单位长度求交，再用原线段裁掉延长线上的交点。
function extendShortEdge(p) {
	return p.k === 'L' && dist(p.a, p.b) < 1 ? L(p.a, add(p.a, unit(sub(p.b, p.a)))) : p;
}
function contourHits(a, b) {
	const u = extendShortEdge(a);
	const v = extendShortEdge(b);
	const hits = intersections(u, v);
	if (u === a && v === b)
		return hits;
	return hits.filter(q => [a, b].every((p) => {
		if (p.k !== 'L')
			return Math.abs(dist(q, p.c) - (p.r ?? dist(p.a, p.c))) <= EPS;
		const t = edgeParams(p, q);
		return t >= -EPS && t <= 1 + EPS;
	}));
}
function atEnd(p, q, tol = EPS) {
	return p.k !== 'C' && (dist(q, p.a) < tol || dist(q, p.b) < tol);
}
function crosses(a, b, q) {
	if (atEnd(a, q) || atEnd(b, q))
		return false;
	const tangent = p => p.k === 'L' ? unit(sub(p.b, p.a)) : perp(unit(sub(q, p.c)));
	return Math.abs(cross(tangent(a), tangent(b))) > 1e-6;
}
// 只在已检出接触后提示整圈疑似重复。沿周长双向采样，避免将局部共边当成两份外框。
// 这个容差不参与闭合检查，也不能据此自动合并或删除图形。
function similarRings(a, b) {
	const length = ring => ring.reduce((sum, p) => sum + lengthOf(p), 0);
	const la = length(a);
	const lb = length(b);
	const tolerance = Math.min(0.01, la * 0.001);
	if (!la || !lb || Math.abs(la - lb) > tolerance * 8)
		return false;
	function follows(from, to, total) {
		let i = 0;
		let start = 0;
		for (let j = 0; j < 64; j++) {
			const offset = j * total / 64;
			while (i + 1 < from.length && start + lengthOf(from[i]) < offset)
				start += lengthOf(from[i++]);
			const q = edgeAt(from[i], (offset - start) / lengthOf(from[i]));
			if (!to.some(edge => dist(q, nearestPiece(edge, q)) <= tolerance))
				return false;
		}
		return true;
	}
	return follows(a, b, la) && follows(b, a, lb);
}
function inspect(rings) {
	const list = rings
		.flatMap((ring, ri) => ring.map((p, idx) => ({ p, ri, idx, b: physicalBox(p) })))
		.sort((a, b) => a.b.minX - b.b.minX);
	const tol = 1e-6;
	let touch;
	for (let i = 0; i < list.length; i++) {
		const a = list[i];
		for (let j = i + 1; j < list.length && list[j].b.minX <= a.b.maxX + tol; j++) {
			const b = list[j];
			if (b.b.minY > a.b.maxY + tol || b.b.maxY < a.b.minY - tol)
				continue;
			const adjacency
				= a.ri === b.ri
					&& (Math.abs(a.idx - b.idx) === 1 || Math.abs(a.idx - b.idx) === rings[a.ri].length - 1);
			const hits = contourHits(a.p, b.p);
			// 共线直线的求交结果为空，仍需检查不同轮廓或非相邻边共用端点的情况。
			if (!adjacency && !hits.length && a.p.k === 'L' && b.p.k === 'L') {
				const endpoint = [a.p.a, a.p.b].find(q => atEnd(b.p, q));
				if (endpoint)
					hits.push(endpoint);
			}
			if (a.p.k === 'A' && b.p.k === 'A' && dist(a.p.c, b.p.c) < 1e-7) {
				for (const q of [a.p.a, a.p.b]) {
					if (dist(nearestPiece(b.p, q), q) < 1e-7)
						hits.push(q);
				}
			}
			const contacts = adjacency ? hits.filter(q => !atEnd(a.p, q, 0.00004) || !atEnd(b.p, q, 0.00004)) : hits;
			const overlap = overlapPoint(a.p, b.p);
			if (!overlap && !contacts.length)
				continue;
			const crossing = contacts.find(q => crosses(a.p, b.p, q));
			const point = overlap || crossing || contacts[0];
			const kind = overlap ? 'overlap' : crossing ? 'cross' : 'touch';
			// 同一段重边常先碰到邻边端点，优先标出交叉点或重叠区间。
			if (kind === 'touch' && touch)
				continue;
			const detail = { overlap: '重叠', cross: '交叉', touch: '相切或端点接触' }[kind];
			const ids = [a.p.owner, b.p.owner];
			const err = new Error(`轮廓相交（${detail}）：${ids.join('、')}`);
			err.ids = ids;
			err.at = point;
			err.contact = { kind, point };
			if (a.ri !== b.ri && similarRings(rings[a.ri], rings[b.ri])) {
				err.similarContours = [a.ri, b.ri].map(ri => [...new Set(rings[ri].map(p => p.owner))]);
			}
			if (kind !== 'touch')
				throw err;
			touch = err;
		}
	}
	if (touch)
		throw touch;
}
function pcbPoint(p) {
	return [p.x, p.y].map(n => Number((n / MIL).toFixed(5)));
}
function pcbSource(ring) {
	if (ring.length === 1 && ring[0].k === 'C') {
		const p = ring[0];
		return ['CIRCLE', ...pcbPoint(p.c), Number((p.r / MIL).toFixed(5))];
	}
	const source = [...pcbPoint(ring[0].a)];
	let op = '';
	for (const p of ring) {
		if (p.k === 'L') {
			if (op !== 'L')
				source.push('L');
			source.push(...pcbPoint(p.b));
			op = 'L';
		}
		else {
			source.push('ARC', Number(((p.sw * 180) / Math.PI).toFixed(8)), ...pcbPoint(p.b));
			op = 'ARC';
		}
	}
	return source;
}
function boardContours(d) {
	validate(d);
	const lost = d.constraints.filter(c => c.dangling && !c.reference);
	if (lost.length)
		throw new Error(`请先修复或删除失去引用的驱动尺寸 ${lost.map(c => c.id).join('、')}`);
	const edges = outlines(d, false, 0.004).flatMap(g => g.pieces.map(p => ({ ...p, owner: g.id })));
	if (!edges.length)
		throw new Error('请先绘制闭合板框');
	return classifyContours(edges);
}
function classifyContours(edges) {
	const rings = chains(edges, true);
	inspect(rings);
	const loops = rings.map(loopInfo);
	const roots = [];
	for (const loop of loops) {
		const parents = loops.filter(other => other !== loop
			&& other.box.minX <= loop.box.minX + EPS && other.box.maxX >= loop.box.maxX - EPS
			&& other.box.minY <= loop.box.minY + EPS && other.box.maxY >= loop.box.maxY - EPS
			&& pointInside(loop.probe, other.segments));
		if (parents.length > 1)
			throw Object.assign(new Error('内槽包含孤岛，请检查嵌套轮廓'), { ids: loop.segments.map(p => p.owner) });
		if (!parents.length)
			roots.push(loop);
	}
	if (roots.length !== 1)
		throw Object.assign(new Error(`存在 ${roots.length} 个独立外轮廓，请保留一个外框并检查内槽位置`), { ids: roots.flatMap(l => l.segments.map(p => p.owner)) });
	return [roots[0], ...loops.filter(l => l !== roots[0])].map((l, i) => ({
		kind: i ? 'cutout' : 'outline',
		source: pcbSource(l.segments),
		segments: l.segments,
	}));
}

export { boardContours, classifyContours, inspect as inspectRings, loopInfo, pcbPoint, pcbSource, physicalBox, pointInside };
