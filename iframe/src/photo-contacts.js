import { A, C, dist, L, nearestPiece, polar, sweep, TAU, xy } from './geometry.js';
import { pointInside } from './topology.js';

const directions = Array.from({ length: 72 }, (_, i) => polar(TAU * i / 72));

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const i = Math.floor(sorted.length / 2);
	return (sorted[i] + sorted[sorted.length - 1 - i]) / 2;
}

// 只把近白色透光区当作种子。铜环和孔壁阴影留给后续径向采样，避免粘连到相邻焊盘。
function brightRegions({ width, height, data }) {
	const bright = new Uint8Array(width * height);
	let copper = 0;
	for (let i = 0; i < bright.length; i++) {
		const j = 4 * i;
		if (data[j + 3] < 128)
			continue;
		const r = data[j];
		const g = data[j + 1];
		const b = data[j + 2];
		const low = Math.min(r, g, b);
		if (low >= 140 && Math.max(r, g, b) - low < 50)
			bright[i] = 1;
		if (isCopper(data, j))
			copper++;
	}
	if (copper < 50)
		return [];
	const queue = new Uint32Array(bright.length);
	const regions = [];
	for (let start = 0; start < bright.length; start++) {
		if (!bright[start])
			continue;
		bright[start] = 0;
		queue[0] = start;
		let n = 1;
		let sx = 0;
		let sy = 0;
		let x0 = width;
		let y0 = height;
		let x1 = 0;
		let y1 = 0;
		for (let k = 0; k < n; k++) {
			const i = queue[k];
			const x = i % width;
			const y = Math.floor(i / width);
			sx += x + 0.5;
			sy += y + 0.5;
			x0 = Math.min(x0, x);
			x1 = Math.max(x1, x);
			y0 = Math.min(y0, y);
			y1 = Math.max(y1, y);
			for (const next of [i - width, i + width, x ? i - 1 : i, x < width - 1 ? i + 1 : i]) {
				if (bright[next]) {
					bright[next] = 0;
					queue[n++] = next;
				}
			}
		}
		const w = x1 - x0 + 1;
		const h = y1 - y0 + 1;
		if (x0 && y0 && x1 < width - 1 && y1 < height - 1 && n >= 24 && Math.min(w, h) >= 5 && Math.max(w, h) < Math.min(w, h) * 2.2)
			regions.push({ x: sx / n, y: sy / n, r: Math.sqrt(n / Math.PI), w, h, fill: n / (w * h) });
	}
	return regions;
}

function sample(image, x, y, dir, d) {
	const i = Math.floor(x + dir.x * d);
	const j = Math.floor(y + dir.y * d);
	if (i < 0 || j < 0 || i >= image.width || j >= image.height)
		return -4;
	return (i + j * image.width) * 4;
}

function isCopper(data, i) {
	const red = data[i] - data[i + 1];
	return data[i + 3] >= 128 && red > 20 && data[i + 1] - data[i + 2] < red * 0.9;
}

function isLight(data, i) {
	const low = Math.min(data[i], data[i + 1], data[i + 2]);
	return data[i + 3] >= 128 && low > 123 && Math.max(data[i], data[i + 1], data[i + 2]) - low < 50;
}

// 亮区质心受阴影影响，先从铜环外侧的板色过渡估计中心。外半径只用作搜索尺度。
function copperCenter(image, { x, y, r }) {
	const { data } = image;
	let copper = 0;
	const distances = directions.map((dir) => {
		let first = 0;
		let metal = false;
		for (let k = 0; k < 50; k++) {
			const d = (0.5 + k * 0.03) * r;
			const i = sample(image, x, y, dir, d);
			metal ||= isCopper(data, i);
			if (!first && data[i + 3] >= 128 && Math.max(data[i + 1], data[i + 2]) - data[i] > 30)
				first = d;
		}
		if (metal)
			copper++;
		return first || r / 2;
	});
	const outer = median(distances);
	if (copper < directions.length * 0.45 || outer < r)
		return;
	let dx = 0;
	let dy = 0;
	let inliers = 0;
	for (const [i, d] of distances.entries()) {
		const delta = d - outer;
		if (Math.abs(delta) < outer * 0.32) {
			dx += directions[i].x * delta;
			dy += directions[i].y * delta;
			inliers++;
		}
	}
	if (inliers >= directions.length * 0.55)
		return { x: x + 2 * dx / inliers, y: y + 2 * dy / inliers, outer };
}

// 双耳孔在铜环上有两处相对的透光缺口。二倍角求出它们的共轴方向，再分别核对两侧。
function detectEars(image, { x, y, outer }) {
	const { data } = image;
	let cos = 0;
	let sin = 0;
	const gaps = directions.map((dir) => {
		let score = 0;
		for (let k = 8; k <= 14; k++) {
			const i = sample(image, x, y, dir, outer * (0.5 + k * 0.03));
			score += Number(isLight(data, i)) - Number(isCopper(data, i));
		}
		score /= 7;
		cos += score * (dir.x ** 2 - dir.y ** 2);
		sin += score * 2 * dir.x * dir.y;
		return score;
	});
	const n = directions.length;
	if (Math.hypot(sin, cos) < n * 0.29)
		return;
	const angle = Math.atan2(sin, cos) / 2;
	const side = (index) => {
		let total = 0;
		for (let k = -3; k <= 3; k++)
			total += gaps[(index + k + n) % n];
		return total / 7;
	};
	const index = Math.round(angle * n / TAU);
	const left = side(index);
	const right = side(index + n / 2);
	if (Math.min(left, right) < -0.3 || Math.max(left, right) < 0.5 || left + right < 0.55)
		return;

	// 缺口方向取亮区端面，其余方向仅取圆孔内缘。阴影或铜层反光造成的孤立值由中位数排除。
	const radii = [];
	const ends = [];
	for (const dir of directions) {
		const lateral = Math.abs(dir.y * Math.cos(angle) - dir.x * Math.sin(angle));
		if (lateral >= 0.18 && lateral <= 0.65)
			continue;
		const end = lateral < 0.18;
		for (let k = end ? 8 : 0; k <= 26; k++) {
			const d = outer * (0.5 + k * 0.03);
			if (!isLight(data, sample(image, x, y, dir, d))) {
				(end ? ends : radii).push(d);
				break;
			}
		}
	}
	if (radii.length < 20 || ends.length < 6)
		return;
	const radius = median(radii);
	const length = median(ends);
	// 两处透光弧的总角度等于缺口半角的四倍，取采样带中线的弦长作为宽度。
	const halfWidth = 0.83 * outer * Math.sin(Math.PI / 2 * gaps.filter(g => g > 0).length / n);
	if (radius <= outer * 0.5 || length < radius * 1.15 || halfWidth <= 0 || halfWidth >= radius * 0.8)
		return;
	const error = median(radii.map(d => Math.abs(d - radius)));
	return { center: xy(x, image.height - y), angle: -angle, radius, length, halfWidth, error };
}

function earSegments({ center, angle, radius, length, halfWidth }) {
	const axis = polar(angle);
	const point = (u, v) => xy(center.x + axis.x * u - axis.y * v, center.y + axis.y * u + axis.x * v);
	const h = halfWidth;
	const q = Math.sqrt(radius ** 2 - h ** 2);
	const vertices = [
		point(length, -h),
		point(length, h),
		point(q, h),
		point(-q, h),
		point(-length, h),
		point(-length, -h),
		point(-q, -h),
		point(q, -h),
	];
	return vertices.map((a, i) => {
		const b = vertices[(i + 1) % vertices.length];
		return i === 2 || i === 6 ? A(a, b, center, sweep(a, b, center)) : L(a, b);
	});
}

// 有重复双耳孔时才补查小亮孔，检查周围的板色或铜环，剔除丝印和反光。
function smallHole(image, { x, y, r, fill }) {
	if (fill < 0.48 || fill > 0.94)
		return false;
	const { data } = image;
	let brightness = 0;
	let copper = 0;
	let board = 0;
	for (const dir of directions) {
		const m = sample(image, x, y, dir, 0.4 * r);
		brightness += Math.min(data[m], data[m + 1], data[m + 2]);
		if ([1.1, 1.25, 1.4].some(k => isCopper(data, sample(image, x, y, dir, k * r))))
			copper++;
		if ([1.65, 1.85, 2.1].some((k) => {
			const i = sample(image, x, y, dir, k * r);
			return data[i + 3] >= 128 && data[i + 1] - data[i] >= 24;
		})) {
			board++;
		}
	}
	const n = directions.length;
	return (board > n * 0.68 && brightness > n * 160) || (copper > n * 0.5 && brightness > n * 185);
}

export function photoContacts(image, { outer }) {
	const regions = brightRegions(image);
	const holes = [];
	const ears = [];
	const inside = (c, r) => pointInside(c, outer.segments) && outer.segments.every(s => dist(c, nearestPiece(s, c)) > r);
	for (const p of regions) {
		if (p.r < 9)
			continue;
		const ring = copperCenter(image, p);
		const ear = ring && detectEars(image, ring);
		if (!ear || !inside(ear.center, Math.hypot(ear.length, ear.halfWidth)))
			continue;
		ears.push(ear);
		holes.push({ kind: '双耳孔', segments: earSegments(ear), error: ear.error, uncertain: true });
	}
	if (ears.length < 2)
		return holes;
	const size = median(ears.map(e => e.radius));
	for (const p of regions) {
		if (p.r > 0.75 * size || !smallHole(image, p))
			continue;
		const c = xy(p.x, image.height - p.y);
		if (!inside(c, p.r) || ears.some(e => dist(c, e.center) <= p.r + e.length))
			continue;
		holes.push({ kind: '小圆孔', segments: [C(c, p.r)], error: Math.abs(p.w - p.h) / 4, uncertain: true });
	}
	return holes;
}
