import {
	add,
	chains,
	cross,
	dir,
	dist,
	dot,
	EPS,
	intersections,
	nearestPiece,
	outlines,
	polar,
	sub,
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
		// Each span between vertical extrema crosses a horizontal ray at most once.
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
function overlap(a, b) {
	if (a.k === 'L' && b.k === 'L') {
		const u = unit(sub(a.b, a.a));
		if (Math.abs(cross(u, sub(b.a, a.a))) > 1e-6 || Math.abs(cross(u, sub(b.b, a.a))) > 1e-6)
			return false;
		const l = dist(a.a, a.b);
		const s = dot(u, sub(b.a, a.a));
		const e = dot(u, sub(b.b, a.a));
		return Math.min(l, Math.max(s, e)) - Math.max(0, Math.min(s, e)) > 1e-6;
	}
	if (
		a.k !== 'L'
		&& b.k !== 'L'
		&& dist(a.c, b.c) < 1e-6
		&& Math.abs((a.r ?? dist(a.c, a.a)) - (b.r ?? dist(b.c, b.a))) < 1e-6
	) {
		if (a.k === 'C' || b.k === 'C')
			return true;
		const turn = 2 * Math.PI;
		const intervals = (p) => {
			const q = p.sw < 0 ? p.b : p.a;
			const start = (dir(sub(q, p.c)) + turn) % turn;
			const end = start + Math.abs(p.sw);
			return end > turn
				? [
						[start, turn],
						[0, end - turn],
					]
				: [[start, end]];
		};
		return intervals(a).some(x =>
			intervals(b).some(y => Math.min(x[1], y[1]) - Math.max(x[0], y[0]) > 1e-7),
		);
	}
	return false;
}
function inspect(rings) {
	const list = rings
		.flatMap((ring, ri) => ring.map((p, idx) => ({ p, ri, idx, b: physicalBox(p) })))
		.sort((a, b) => a.b.minX - b.b.minX);
	const tol = 1e-6;
	for (let i = 0; i < list.length; i++) {
		const a = list[i];
		for (let j = i + 1; j < list.length && list[j].b.minX <= a.b.maxX + tol; j++) {
			const b = list[j];
			if (b.b.minY > a.b.maxY + tol || b.b.maxY < a.b.minY - tol)
				continue;
			const adjacency
				= a.ri === b.ri
					&& (Math.abs(a.idx - b.idx) === 1 || Math.abs(a.idx - b.idx) === rings[a.ri].length - 1);
			const hits = intersections(a.p, b.p);
			if (a.p.k === 'A' && b.p.k === 'A' && dist(a.p.c, b.p.c) < 1e-7) {
				for (const q of [a.p.a, a.p.b]) {
					if (dist(nearestPiece(b.p, q), q) < 1e-7)
						hits.push(q);
				}
			}
			const touching = hits.some(
				p =>
					!adjacency
					|| ![a.p, b.p].every(s => s.k !== 'C' && (dist(p, s.a) < 0.00004 || dist(p, s.b) < 0.00004)),
			);
			if (touching || overlap(a.p, b.p)) {
				const err = new Error(`轮廓相交、相切或重叠：${[a.p.owner, b.p.owner].join('、')}`);
				err.ids = [a.p.owner, b.p.owner];
				throw err;
			}
		}
	}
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
