import { circle3, dist, positive, TAU } from './geometry.js';

// 在原始像素上识别整圈等分孔。亮底、暗底和透明底共用相对背景的对比度。
// 位于网格线和标注线上的孔仍要有完整的圆周证据。
function strokes({ width, height, data }) {
	const pixels = width * height;
	const bins = new Uint32Array(256);
	const contrast = new Uint8Array(pixels);
	let bg = 0;
	for (let i = 0; i < pixels; i++) {
		const j = i * 4;
		const light = (data[j] * 3 + data[j + 1] * 6 + data[j + 2]) / 10;
		contrast[i] = Math.round(light * data[j + 3] / 255);
		const bin = (contrast[i] >> 4) + (data[j + 3] & 240);
		if (++bins[bin] > bins[bg])
			bg = bin;
	}
	const light = (bg & 15) * 16 + 8;
	const alpha = (bg & 240) + 8;
	bins.fill(0);
	for (let i = 0; i < pixels; i++) {
		contrast[i] = Math.max(Math.abs(contrast[i] - light), Math.abs(data[4 * i + 3] - alpha));
		bins[contrast[i]]++;
	}
	let peak = 255;
	let count = 0;
	while (peak > 0) {
		count += bins[peak];
		if (count >= pixels * 0.002)
			break;
		peak--;
	}
	const cutoff = Math.max(32, peak * 0.35);
	const ink = [];
	for (let i = 0; i < pixels; i++) {
		if (contrast[i] < cutoff)
			continue;
		ink.push({ x: i % width + 0.5, y: Math.floor(i / width) + 0.5, weight: contrast[i] });
		if (ink.length > Math.min(70000, pixels * 0.22))
			return null;
	}
	return { ink, contrast, cutoff };
}

// 每段圆弧用笔画的加权中线参与拟合，避免十字线、箭头和线宽改变半径。
function fit(points, x, y, r) {
	const n = Math.min(256, Math.max(12, Math.floor(r * 2)));
	const sums = new Float64Array(n);
	const weights = new Float64Array(n);
	for (let pass = 0; pass < 5; pass++) {
		sums.fill(0);
		weights.fill(0);
		const tol = Math.min(r * 0.65, pass < 2 ? 3.5 : 2);
		for (const p of points) {
			const dx = p.x - x;
			const dy = p.y - y;
			const dr = Math.sqrt(dx * dx + dy * dy) - r;
			if (Math.abs(dr) > tol)
				continue;
			const i = Math.floor((Math.atan2(dy, dx) / TAU + 1) * n) % n;
			sums[i] += p.weight * dr;
			weights[i] += p.weight;
		}
		let sx = 0;
		let sy = 0;
		let sr = 0;
		let squared = 0;
		let samples = 0;
		for (let i = 0; i < n; i++) {
			if (!weights[i])
				continue;
			const mean = sums[i] / weights[i];
			sx += mean * Math.cos((i + 0.5) * TAU / n);
			sy += mean * Math.sin((i + 0.5) * TAU / n);
			sr += mean;
			squared += mean * mean;
			samples++;
		}
		if (samples < n * (pass < 2 ? 0.6 : 0.91))
			return null;
		if (pass === 4)
			return { x, y, r, error: Math.sqrt(squared / samples) };
		x += 2 * sx / samples;
		y += 2 * sy / samples;
		r += sr / samples;
	}
}

// 固定抽样序列保证同一图片重试结果一致。先稀疏验证圆周，再细化最大完整圆。
function outerCircle(width, height, { ink, contrast, cutoff }) {
	const size = Math.min(width, height);
	let seed = 1;
	const pick = () => ink[(seed = seed * 16807 % 2147483647) % ink.length];
	let best = null;
	for (let trial = 0; trial < 900; trial++) {
		const a = pick();
		let center;
		try {
			center = circle3(a, pick(), pick());
		}
		catch {
			continue;
		}
		const { x, y } = center;
		const r = dist(center, a);
		if (r <= (best?.r ?? size * 0.19) || r > Math.min(x, y, width - x, height - y) + 2)
			continue;
		let missed = 0;
		for (let i = 0; i < 72 && missed <= 4; i++) {
			const dx = Math.cos(i * TAU / 72);
			const dy = Math.sin(i * TAU / 72);
			let delta = -2;
			for (; delta <= 2; delta++) {
				const at = Math.floor(y + (r + delta) * dy) * width + Math.floor(x + (r + delta) * dx);
				if (contrast[at] >= cutoff)
					break;
			}
			if (delta > 2)
				missed++;
		}
		if (missed <= 4)
			best = { x, y, r };
	}
	return best && fit(ink, best.x, best.y, best.r);
}

// 等分孔在角度分布中形成周期，谐波只提供候选孔数，不能凭周期补出缺孔。
function periods(points, radius, pitch) {
	const bins = new Float64Array(2048);
	// 孔的内外两端比左右两侧更能反映孔心角度，且不易受虚线节圆干扰。
	points.sort((a, b) => Math.abs(a.distance - pitch) - Math.abs(b.distance - pitch));
	for (let i = Math.floor(points.length / 2); i < points.length; i++) {
		const p = points[i];
		bins[Math.floor(p.angle * bins.length / TAU)] += p.weight;
	}
	const candidates = [];
	const limit = Math.min(128, Math.floor(radius));
	for (let n = 3; n <= limit; n++) {
		let x = 0;
		let y = 0;
		for (let j = 0; j < bins.length; j++) {
			if (!bins[j])
				continue;
			const a = (j + 0.5) * TAU * n / bins.length;
			x += bins[j] * Math.cos(a);
			y += bins[j] * Math.sin(a);
		}
		candidates.push({ n, start: Math.atan2(y, x) / n, power: Math.hypot(x, y) });
	}
	return candidates.sort((a, b) => b.power - a.power).slice(0, 4);
}

function verify(outer, points, pitch, { n, start }) {
	// 把各个扇区转到首孔方向，估算节圆和孔半径，再独立核对每一个孔。
	const step = TAU / n;
	const sectors = Array.from({ length: n }, () => []);
	for (const p of points) {
		const i = Math.round((p.angle - start) / step);
		const angle = p.angle - start - i * step;
		const x = p.distance * Math.cos(angle);
		sectors[(i + n) % n].push({ x, y: p.distance * Math.sin(angle), weight: p.weight });
	}
	const sizes = new Float64Array(Math.ceil(outer.r));
	for (const sector of sectors) {
		for (const p of sector) {
			const i = Math.round(Math.hypot(p.x - pitch, p.y));
			if (i >= 2 && i < sizes.length)
				sizes[i] += p.weight;
		}
	}
	const radius = sizes.indexOf(Math.max(...sizes));
	if (radius < 2 || radius >= pitch * Math.sin(step / 2))
		return null;
	const observed = sectors.map(pts => fit(pts, pitch, 0, radius));
	if (observed.includes(null))
		return null;
	const average = key => observed.reduce((sum, p) => sum + p[key], 0) / n;
	const x = average('x');
	const y = average('y');
	const r = average('r');
	const pitchRadius = Math.hypot(x, y);
	const deviations = observed.map(p => Math.hypot(p.x - x, p.y - y, p.r - r));
	if (pitchRadius + r >= outer.r || r < 2 || r >= pitchRadius * Math.sin(step / 2) || Math.max(...deviations) > 1)
		return null;
	const phase = Math.atan2(y, x) + start;
	// 首孔从正 X 轴逆时针开始计数，与后续的圆周阵列重建顺序一致。
	const angle = Math.abs(phase * pitchRadius) < 0.25 ? 0 : (phase + step) % step;
	const holes = observed.map((_, i) => ({
		x: outer.x + pitchRadius * Math.cos(angle + i * step),
		y: outer.y - pitchRadius * Math.sin(angle + i * step),
		r,
	}));
	const error = Math.max(outer.error, ...deviations, ...observed.map(p => p.error));
	return { outer: { x: outer.x, y: outer.y, r: outer.r }, holes, pitchRadius, error };
}

export function detectRing(image) {
	const { width, height } = image;
	const source = strokes(image);
	if (!source || source.ink.length < 80)
		return null;
	const outer = outerCircle(width, height, source);
	if (!outer || outer.error > 0.65)
		return null;
	const points = [];
	let outside = 0;
	for (const p of source.ink) {
		const distance = dist(p, outer);
		if (distance > outer.r + 4)
			outside++;
		if (distance > outer.r * 0.1 && distance < outer.r - 3)
			points.push({ angle: positive(Math.atan2(outer.y - p.y, p.x - outer.x)), distance, weight: p.weight });
	}
	if (outside > 0.2 * source.ink.length || points.length < 48)
		return null;
	points.sort((a, b) => a.distance - b.distance);
	const pitch = points[Math.floor(points.length / 2)].distance;
	const candidates = periods(points, outer.r, pitch);
	for (const candidate of candidates) {
		if (candidate.power < candidates[0].power * 0.6)
			break;
		const ring = verify(outer, points, pitch, candidate);
		if (ring)
			return ring;
	}
	return null;
}
