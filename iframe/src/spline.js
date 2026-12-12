export const homogeneous = (p, w = 1) => ({ x: p.x * w, y: p.y * w, w });
export const project = p => ({ x: p.x / p.w, y: p.y / p.w });
export function blend(a, b, t) {
	return {
		x: a.x + (b.x - a.x) * t,
		y: a.y + (b.y - a.y) * t,
		w: a.w + (b.w - a.w) * t,
	};
}

function bezier(ps, t) {
	let row = ps;
	while (row.length > 1)
		row = row.slice(1).map((p, i) => blend(row[i], p, t));
	return row[0];
}

function derivative(ps) {
	const degree = ps.length - 1;
	return ps.slice(1).map((p, i) => ({
		x: (p.x - ps[i].x) * degree,
		y: (p.y - ps[i].y) * degree,
		w: (p.w - ps[i].w) * degree,
	}));
}

export function bezierDifferential(controls, t) {
	const h = bezier(controls, t);
	const first = derivative(controls);
	const d = bezier(first, t);
	const dd = first.length > 1 ? bezier(derivative(first), t) : { x: 0, y: 0, w: 0 };
	const p = project(h);
	const v = { x: (d.x - p.x * d.w) / h.w, y: (d.y - p.y * d.w) / h.w };
	const a = { x: (dd.x - p.x * dd.w - 2 * v.x * d.w) / h.w, y: (dd.y - p.y * dd.w - 2 * v.y * d.w) / h.w };
	return { p, v, a };
}

export function controlSplineSpans(positions, degree = 0, weights = []) {
	let points = positions.map((p, i) => homogeneous(p, weights[i] ?? 1));
	if (!degree)
		return [points];
	if (![3, 5, 7].includes(degree) || positions.length <= degree)
		throw new Error(`${degree} 阶 B 样条至少需要 ${degree + 1} 个控制点`);
	const count = positions.length - degree;
	const interior = Array.from({ length: count - 1 }, (_, i) => (i + 1) / count);
	let knots = [...Array.from({ length: degree + 1 }, () => 0), ...interior, ...Array.from({ length: degree + 1 }, () => 1)];
	// Raise each internal knot's multiplicity to the degree, exposing exact Bézier spans.
	for (const t of interior) {
		for (let multiplicity = 1; multiplicity < degree; multiplicity++) {
			const k = knots.lastIndexOf(t);
			const local = [];
			for (let i = k - degree + 1; i <= k - multiplicity; i++)
				local.push(blend(points[i - 1], points[i], (t - knots[i]) / (knots[i + degree] - knots[i])));
			points = [...points.slice(0, k - degree + 1), ...local, ...points.slice(k - multiplicity)];
			knots = [...knots.slice(0, k + 1), t, ...knots.slice(k + 1)];
		}
	}
	return Array.from({ length: count }, (_, i) => points.slice(i * degree, (i + 1) * degree + 1));
}

function split(points, t) {
	const left = [points[0]];
	const right = [points.at(-1)];
	let row = points;
	while (row.length > 1) {
		row = row.slice(1).map((p, i) => blend(row[i], p, t));
		left.push(row[0]);
		right.push(row.at(-1));
	}
	return [left, right.reverse()];
}
export function clipBezier(points, start, end) {
	const head = end < 1 ? split(points, end)[0] : points;
	return start > 0 ? split(head, start / end)[1] : head;
}
