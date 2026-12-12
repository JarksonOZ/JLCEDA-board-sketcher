import { add, curvePieces, dir, dist, intersections, mix, nearestPiece, polar, sub, xy } from './geometry.js';

export const markers = {
	origin: ['原点', 'M-6 0H6M0 -6V6M-2 -2H2V2H-2Z'],
	endpoint: ['端点', 'M-5 -5H5V5H-5Z'],
	center: ['圆心', 'M5 0A5 5 0 1 0 -5 0A5 5 0 1 0 5 0ZM-.7 0H.7'],
	point: ['草图点', 'M-5 0H5M0 -5V5'],
	control: ['定义点', 'M-5 3L-2 -4H5L2 3ZM-1 0H1'],
	midpoint: ['中点', 'M0 -6L6 4H-6Z'],
	crossing: ['交点', 'M-5 -5L5 5M5 -5L-5 5'],
	quadrant: ['象限点', 'M0 -6L6 0L0 6L-6 0Z'],
	tangent: ['切点', 'M-6 -4H6M4 0A4 4 0 1 0 -4 0A4 4 0 1 0 4 0Z'],
	nearest: ['最近点', 'M-5 -5H5L-5 5H5Z'],
	horizontal: ['水平对齐', 'M-6 0H6M-6 -3V3M6 -3V3'],
	vertical: ['竖直对齐', 'M0 -6V6M-3 -6H3M-3 6H3'],
	guideHorizontal: ['水平延长线', 'M-7 0H-4M-2 0H2M4 0H7M0 -4V4'],
	guideVertical: ['垂直延长线', 'M0 -7V-4M0 -2V2M0 4V7M-4 0H4'],
	guidePair: ['延长线交点', 'M-7 0H7M0 -7V7M-2 -2H2V2H-2Z'],
	angle: ['角度', 'M6 3H-5L3 -5M0 3Q0 0 -2 0'],
};
export const pointSnapPixels = 7;
export const guideWidths = { 3: '窄 · 3 px', 5: '标准 · 5 px', 8: '宽 · 8 px' };
export const defaultGuideWidth = 5;
const rank = Object.keys(markers);
function pointRoles(d, { points = true, centers = points } = {}) {
	const roles = new Map();
	if (points)
		roles.set('O', { type: 'origin' });
	for (const e of Object.values(d.entities)) {
		for (const [i, id] of e.p.entries()) {
			let role = 'control';
			if (e.kind === 'line' || (e.kind === 'arc' && i > 0) || (e.kind === 'conic' && i !== 1)
				|| (e.kind === 'spline' && (i === 0 || i === e.p.length - 1))) {
				role = 'endpoint';
			}
			else if (e.kind === 'slot' || (i === 0 && ['arc', 'circle', 'arcslot', 'ellipse', 'ellipseArc', 'polygon'].includes(e.kind))) {
				role = 'center';
			}
			else if (e.kind === 'point') {
				role = 'point';
			}
			if (role === 'center' ? !centers : !points)
				continue;
			const existing = roles.get(id);
			if (!existing || rank.indexOf(role) < rank.indexOf(existing.type)) {
				const names = { polygon: '多边形中心', ellipse: '椭圆中心', ellipseArc: '椭圆中心', slot: '端圆圆心' };
				const label = role === 'center' ? names[e.kind] : role === 'control' && e.kind === 'spline' ? (e.style === 'control' ? '控制点' : '通过点') : null;
				roles.set(id, { type: role, label });
			}
		}
	}
	return roles;
}
export function nearestSketchPoint(d, q, tol, accept = () => true, options) {
	let ref;
	const enabled = options && pointRoles(d, options);
	for (const [id, point] of Object.entries(d.points)) {
		if (!accept(id) || (enabled && !enabled.has(id)))
			continue;
		const n = dist(q, point);
		if (n < tol) {
			tol = n;
			ref = id;
		}
	}
	if (!ref)
		return null;
	const role = (enabled || pointRoles(d)).get(ref);
	return { ...d.points[ref], ref, snapType: role?.type || 'control', snapName: role?.label };
}
function guideSnap(q, anchors, pixel, held, width) {
	const guides = [];
	for (const [axis, fixed, along] of [['horizontal', 'y', 'x'], ['vertical', 'x', 'y']]) {
		let best;
		let bestScore = Infinity;
		const previous = held.find(guide => guide.axis === axis)?.anchor;
		for (const anchor of anchors) {
			const across = Math.abs(anchor[fixed] - q[fixed]) / pixel;
			const travel = Math.abs(anchor[along] - q[along]) / pixel;
			if (!anchor.world && travel > 260)
				continue;
			const retained = previous && previous.ref === anchor.ref && previous.mid === anchor.mid;
			if (across > width + (retained ? 2 : 0))
				continue;
			const score = across + Math.min(travel, 260) * 0.008;
			if (retained || score < bestScore) {
				best = anchor;
				bestScore = score;
			}
			if (retained)
				break;
		}
		if (best)
			guides.push({ axis, anchor: best });
	}
	if (!guides.length)
		return null;
	const x = guides.find(guide => guide.axis === 'vertical')?.anchor.x ?? q.x;
	const y = guides.find(guide => guide.axis === 'horizontal')?.anchor.y ?? q.y;
	const snapType = guides.length > 1 ? 'guidePair' : guides[0].axis === 'horizontal' ? 'guideHorizontal' : 'guideVertical';
	return { x, y, snapType, guides };
}
export function snapCandidates(d, q, tol, opts, prev, tool, { held = [], width = defaultGuideWidth, exclude = null } = {}) {
	const points = [];
	const edges = [];
	const anchors = opts.guides ? [{ ...xy(0, 0), ref: 'O', world: true, snapType: 'origin' }] : [];
	let nearest;
	let nearestDistance = tol;
	const offer = (p, type, limit = tol) => {
		const distance = dist(p, q);
		if (distance < limit)
			points.push({ ...p, snapType: type, distance });
	};
	if (opts.points || opts.centers) {
		const roles = pointRoles(d, { points: !!opts.points, centers: opts.centers });
		for (const [id, p] of Object.entries(d.points)) {
			if (exclude?.has(id))
				continue;
			const role = roles.get(id);
			if (!role)
				continue;
			const target = { ...p, ref: id, snapName: role.label, snapType: role.type };
			offer(target, target.snapType);
			if (opts.guides && ['endpoint', 'center', 'point'].includes(target.snapType))
				anchors.push(target);
		}
	}
	for (const e of Object.values(d.entities)) {
		if (exclude?.has(e.id))
			continue;
		const parts = curvePieces(d, e);
		if (opts.points && ['ellipseArc', 'parabola', 'equation'].includes(e.kind) && parts.length) {
			for (const p of [parts[0].a, parts.at(-1).b])
				offer(p, 'endpoint');
		}
		if ((e.kind === 'circle' || e.kind === 'arc') && (opts.quadrants || opts.tangents)) {
			const c = d.points[e.p[0]];
			const r = e.r ?? dist(c, d.points[e.p[1]]);
			const onCurve = (p, type, metadata) => {
				if (dist(p, q) < tol && dist(p, nearestPiece(parts[0], p)) < 1e-6)
					offer({ ...p, on: e.id, ...metadata }, type, tol * 0.85);
			};
			if (opts.quadrants) {
				for (let i = 0; i < 4; i++) onCurve(add(c, polar(i * Math.PI / 2, r)), 'quadrant', { quadrant: i % 2 ? 'vertical' : 'horizontal' });
			}
			if (opts.tangents && prev && ['line', 'construction'].includes(tool) && dist(prev, c) > r) {
				const base = dir(sub(prev, c));
				const angle = Math.acos(r / dist(prev, c));
				for (const t of [base - angle, base + angle]) onCurve(add(c, polar(t, r)), 'tangent', { tangent: e.id });
			}
		}
		if (opts.midpoints && e.kind === 'line') {
			const target = { ...mix(d.points[e.p[0]], d.points[e.p[1]], 0.5), mid: e.id, snapType: 'midpoint' };
			offer(target, 'midpoint', tol * 0.8);
			if (opts.guides)
				anchors.push(target);
		}
		if (!opts.nearest && !opts.crossings)
			continue;
		for (const p of parts) {
			const hit = nearestPiece(p, q);
			const n = dist(hit, q);
			if (n >= tol)
				continue;
			if (opts.crossings)
				edges.push([e.id, p]);
			if (opts.nearest && n < nearestDistance) {
				nearestDistance = n;
				nearest = { ...hit, on: e.id, snapType: 'nearest' };
			}
		}
	}
	for (let i = 0; i < edges.length; i++) {
		for (let j = i + 1; j < edges.length; j++) {
			const [a, first] = edges[i];
			const [b, second] = edges[j];
			if (a !== b) {
				for (const p of intersections(first, second)) offer({ ...p, intersection: [a, b] }, 'crossing');
			}
		}
	}
	if (points.length) {
		// Within a quarter pixel use the same deterministic tie order for preview and click.
		const bucket = p => Math.round(p.distance / (tol / 28));
		points.sort((a, b) => bucket(a) - bucket(b) || rank.indexOf(a.snapType) - rank.indexOf(b.snapType) || a.distance - b.distance);
		const group = [];
		for (const p of points) {
			if (dist(p, points[0]) > tol * 0.5)
				continue;
			if (!group.some(other => other.snapType === p.snapType && dist(other, p) < 1e-7))
				group.push(p);
		}
		return group;
	}
	const pixel = tol / pointSnapPixels;
	if (nearest && nearestDistance < 2.25 * pixel)
		return [nearest];
	const track = anchors.length && guideSnap(q, anchors, pixel, held, width);
	const straight = prev && ['line', 'construction'].includes(tool);
	if (straight && opts.orthogonal) {
		const dx = Math.abs(q.x - prev.x);
		const dy = Math.abs(q.y - prev.y);
		if (Math.min(dx, dy) < tol * 0.65) {
			const axis = dx < dy ? 'vertical' : 'horizontal';
			const fixed = axis === 'vertical' ? 'x' : 'y';
			if (track && track.guides.some(g => g.axis === axis && Math.abs(g.anchor[fixed] - prev[fixed]) < 1e-7))
				return [track];
			return [axis === 'vertical' ? { ...xy(prev.x, q.y), snapType: axis } : { ...xy(q.x, prev.y), snapType: axis }];
		}
	}
	if (track)
		return [track];
	if (nearest)
		return [nearest];
	if (straight && opts.angles) {
		const a = Math.round(dir(sub(q, prev)) / (Math.PI / 12)) * 15;
		const p = add(prev, polar(a * Math.PI / 180, dist(prev, q)));
		if (dist(p, q) < tol * 0.65)
			return [{ ...p, snapType: 'angle', degrees: a }];
	}
	return [];
}
export function snapLabel(p) {
	if (p.guides?.length === 1) {
		const [{ axis, anchor }] = p.guides;
		if (anchor.world)
			return axis === 'horizontal' ? 'X 轴延长线 · Y=0' : 'Y 轴延长线 · X=0';
		return `${markers[p.snapType][0]} · ${snapLabel(anchor)}`;
	}
	return p.snapType === 'angle' ? `角度 ${p.degrees}°` : p.snapName || markers[p.snapType][0];
}
