import { dist, intersections, L, mix, nearLine, TAU, xy } from './geometry.js';
import { metalRings } from './photo-bores.js';
import { photoBoundary } from './photo-outline.js';
import { picturePlane } from './photo-perspective.js';
import { fitPictureContour } from './picture-fit.js';

// 只拟合边的中间部分，避开拐角处的模糊像素。再剔除孤立的标注、文字和锯齿。
function support(points, edge, vertical) {
	const u = vertical ? 'y' : 'x';
	const v = vertical ? 'x' : 'y';
	const a = mix(edge.a, edge.b, 0.06);
	const b = mix(edge.a, edge.b, 0.94);
	let line = L(a, b);
	for (const tolerance of [2.5, 1.2]) {
		const group = points.filter(p => dist(p, nearLine(p, line.a, line.b)) < tolerance);
		if (group.length < 8)
			return edge;
		const n = group.length;
		const x = group.reduce((s, p) => s + p[u], 0) / n;
		const y = group.reduce((s, p) => s + p[v], 0) / n;
		const m = group.reduce((s, p) => s + (p[u] - x) * (p[v] - y), 0) / group.reduce((s, p) => s + (p[u] - x) ** 2, 0);
		const project = p => ({ [u]: p[u], [v]: y + m * (p[u] - x) });
		line = L(project(a), project(b));
	}
	return line;
}

// 四条直线只能校正平行关系。用圆形金属环的外缘估计矩形宽高比，跳过遮挡和离群的射线。
function ringAspect({ width, height, data }, unit, hole) {
	const points = [];
	for (let i = 0; i < 96; i++) {
		const t = i * TAU / 96;
		let last;
		for (let r = 0.6 * hole.outer; r < 1.35 * hole.outer; r += 0.5) {
			const x = Math.floor(hole.x + r * Math.cos(t));
			const y = Math.floor(hole.y + r * Math.sin(t));
			if (x < 0 || y < 0 || x >= width || y >= height)
				break;
			const k = 4 * (y * width + x);
			if (data[k] - data[k + 2] > 65 && data[k + 1] - data[k + 2] > 40)
				last = unit(xy(x + 0.5, y + 0.5));
		}
		if (last)
			points.push(last);
	}
	if (points.length < 70)
		return;
	const bound = (key) => {
		const values = points.map(p => p[key]).sort((a, b) => a - b);
		const low = values[4];
		const high = values.at(-5);
		return { center: (high + low) / 2, size: high - low };
	};
	const x = bound('x');
	const y = bound('y');
	const errors = points.map(p => Math.abs(Math.hypot((p.x - x.center) / x.size, (p.y - y.center) / y.size) - 0.5));
	if (errors.filter(e => e < 0.055).length >= points.length * 0.85)
		return y.size / x.size;
}

// 近矩形或单台阶的板面才提供建议。裁切图以顶边两端相邻的直线为准，不能把左下角外伸部分拉成矩形。
export function suggestPlane(image) {
	const raw = photoBoundary(image);
	if (!raw)
		return;
	const { points } = raw;
	const { segments } = fitPictureContour(points, Math.max(3, Math.max(image.width, image.height) * 0.014));
	if (![4, 6].includes(segments.length) || segments.some(s => s.k !== 'L'))
		return;
	const horizontal = segments.filter(s => Math.abs(s.a.y - s.b.y) < dist(s.a, s.b) * 0.32)
		.sort((a, b) => a.a.y + a.b.y - b.a.y - b.b.y);
	if (horizontal.length !== segments.length / 2)
		return;
	const top = horizontal[0];
	const bottom = horizontal.at(-1);
	if (dist(top.a, top.b) < dist(bottom.a, bottom.b) * 0.5)
		return;
	const i = segments.indexOf(top);
	const sides = [segments.at(i - 1), segments[(i + 1) % segments.length]].sort((a, b) => a.a.x + a.b.x - b.a.x - b.b.x);
	if (sides.some(s => Math.abs(s.a.x - s.b.x) > dist(s.a, s.b) * 0.55))
		return;
	const [upper, lower] = [top, bottom].map(s => support(points, s, false));
	const [left, right] = sides.map(s => support(points, s, true));
	const cross = (s, t) => intersections(s, t, false)[0];
	const corners = [cross(upper, left), cross(upper, right), cross(lower, right), cross(lower, left)];
	if (corners.some(p => !p || !(p.x >= 0 && p.x <= image.width && p.y >= 0 && p.y <= image.height)))
		return;
	const [a, b, c, d] = corners;
	const ratio = dist(a, b) / dist(c, d);
	if (Math.abs(1 - ratio) < 0.055 && Math.abs(1 - dist(a, d) / dist(b, c)) < 0.055)
		return;
	const { unit } = picturePlane(corners);
	const largest = metalRings(image).filter(h => h.outer >= 10).sort((m, n) => n.outer - m.outer)[0];
	if (largest) {
		const aspect = ringAspect(image, unit, largest);
		const estimate = (dist(a, b) + dist(c, d)) / (dist(a, d) + dist(b, c));
		if (aspect > estimate * 0.6 && aspect < estimate * 1.6)
			return { corners, aspect };
	}
}
