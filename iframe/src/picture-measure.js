import { dist, xy } from './geometry.js';

// 最小化所有参与基准的毫米残差平方和。只拟合统一比例，避免把圆孔拉成椭圆。
export function fitPictureScale(samples) {
	let numerator = 0;
	let denominator = 0;
	for (const s of samples) {
		if (!Number.isFinite(s.pixels) || s.pixels <= 0 || !Number.isFinite(s.actual) || s.actual <= 0)
			throw new Error('基准距离和实测尺寸须为正数');
		if (s.check)
			continue;
		numerator += s.pixels * s.actual;
		denominator += s.pixels ** 2;
	}
	const scale = numerator / denominator;
	if (!(scale > 0 && Number.isFinite(scale)))
		throw new Error('至少保留一项参与拟合的基准');
	const results = samples.map((s) => {
		const value = scale * s.pixels;
		return { value, residual: value - s.actual };
	});
	return { scale, results };
}

// 预览视口使用图片左上角坐标。候选孔也允许用作定位，取点不改变勾选状态。
export function measureTargets(trace) {
	const targets = (trace.landmarks || []).map(point => ({ point, type: '焊盘中心' }));
	const flip = p => xy(p.x, trace.height - p.y);
	for (const contour of [trace.outer, ...trace.holes]) {
		const arcs = contour.segments.filter(s => s.k === 'A');
		if (arcs.length === 2 && dist(arcs[0].c, arcs[1].c) < 0.01)
			targets.push({ point: flip(arcs[0].c), type: '孔心' });
		for (const s of contour.segments) {
			if (s.k === 'C')
				targets.push({ point: flip(s.c), radius: s.r, type: '圆心' });
			else
				targets.push({ point: flip(s.a), type: '端点' });
		}
	}
	return targets;
}

export function nearestTarget(targets, p, reach, diameter = false) {
	let distance = Infinity;
	let hit;
	for (const target of targets) {
		const d = dist(p, target.point);
		if (diameter && !target.radius)
			continue;
		const delta = diameter ? Math.min(d, Math.abs(d - target.radius)) : d;
		if (delta <= reach && delta < distance) {
			hit = target;
			distance = delta;
		}
	}
	return hit;
}
