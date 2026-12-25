import { C, dist, nearestPiece, TAU, xy } from './geometry.js';
import { detectPhotoBores } from './photo-bores.js';
import { photoContacts } from './photo-contacts.js';
import { mountingHoles } from './photo-mount.js';
import { confirmTexturedHoles, photoOpenings, reflectionLimit } from './photo-openings.js';
import { pointInside } from './topology.js';

// 在近中性的透光区域寻找孔心。单独取亮区，避免把金属环外径或旁边的走线算进孔内。
function plainRegions({ width, height, data }, mask, limit) {
	const neutral = new Uint8Array(width * height);
	for (let i = 0; i < neutral.length; i++) {
		const r = data[4 * i];
		const g = data[4 * i + 1];
		const b = data[4 * i + 2];
		const low = Math.min(r, g, b);
		if (data[4 * i + 3] < 64 || (low >= 80 && Math.max(r, g, b) - low < 45))
			neutral[i] = 1;
	}
	const queue = new Uint32Array(neutral.length);
	const regions = [];
	for (let j = 0; j < neutral.length; j++) {
		if (!neutral[j])
			continue;
		neutral[j] = 0;
		queue[0] = j;
		let n = 1;
		let x0 = width;
		let x1 = 0;
		let y0 = height;
		let y1 = 0;
		let sx = 0;
		let sy = 0;
		let bright = 0;
		let reflected = 0;
		for (let k = 0; k < n; k++) {
			const i = queue[k];
			const x = i % width;
			const y = Math.floor(i / width);
			x0 = Math.min(x0, x);
			x1 = Math.max(x1, x);
			y0 = Math.min(y0, y);
			y1 = Math.max(y1, y);
			sx += x + 0.5;
			sy += y + 0.5;
			if (data[4 * i + 3] >= 64 && data[4 * i + 1] > 225)
				bright++;
			if (data[4 * i + 3] >= 64 && Math.min(data[4 * i], data[4 * i + 1], data[4 * i + 2]) > limit)
				reflected++;
			for (const p of [i - width, i + width, x ? i - 1 : i, x + 1 < width ? i + 1 : i]) {
				if (!neutral[p])
					continue;
				neutral[p] = 0;
				queue[n++] = p;
			}
		}
		const w = x1 - x0 + 1;
		const h = y1 - y0 + 1;
		if (x0 === 0 || y0 === 0 || x1 === width - 1 || y1 === height - 1 || Math.min(w, h) < 3 || n < 12 || Math.max(w, h) > 2.5 * Math.min(w, h))
			continue;
		// 正方形反光焊盘的二阶矩也呈各向同性，额外检查它是否几乎填满外接矩形。
		if (n > 0.93 * w * h)
			continue;
		const r = Math.sqrt(n / Math.PI);
		const x = sx / n;
		const y = sy / n;
		let outside = 0;
		let xx = 0;
		let yy = 0;
		let uv = 0;
		for (let k = 0; k < n; k++) {
			const i = queue[k];
			const u = i % width + 0.5 - x;
			const v = Math.floor(i / width) + 0.5 - y;
			xx += u * u;
			yy += v * v;
			uv += u * v;
			if (Math.hypot(u, v) > r + 0.35)
				outside++;
		}
		let surround = 0;
		for (let k = 0; k < 48; k++) {
			const a = k * TAU / 48;
			const u = Math.floor(x + r * 1.34 * Math.cos(a));
			const v = Math.floor(y + r * 1.34 * Math.sin(a));
			if (u >= 0 && u < width && v >= 0 && v < height)
				surround += mask[u + v * width];
		}
		const round = 1 - outside / n;
		const eccentricity = Math.hypot(xx - yy, 2 * uv) / (xx + yy);
		const size = Math.min(r / Math.min(width, height) * 35, 1);
		const rim = surround / 48;
		regions.push({ x, y, r, round, glare: bright / n * (1 - size), reflected: reflected > n / 2, rim, eccentricity, size });
	}
	return regions;
}

// 两张核对图的标注用于拟合无环孔的线性评分。圆度、孔周的板色占比、二阶矩和亮斑共同排除器件与丝印。
function score({ round, rim, eccentricity, size, glare }) {
	return 7.645 * round + 6.676 * rim - 4.115 * eccentricity + 1.06 * size - 6.197 * glare - 12.206;
}

// 金环内等距分布的小孔单独列为候选。只用有像素证据的孔，不补造被遮掉的孔。
function satellites(center, regions) {
	if (center.r < 10)
		return [];
	const near = regions.filter((p) => {
		const radius = dist(p, center) / center.r;
		return radius > 1.35 && radius < 2.4 && p.r < center.r * 0.38 && p.rim < 0.2 && p.round > 0.82;
	});
	if (near.length < 4 || near.length > 16)
		return [];
	const angle = p => Math.atan2(p.y - center.y, p.x - center.x);
	near.sort((a, b) => angle(a) - angle(b));
	const step = TAU / near.length;
	const radii = near.map(p => dist(p, center));
	if (Math.max(...radii) > Math.min(...radii) * 1.15 || near.some((p, i) => Math.abs(angle(p) - angle(near[0]) - i * step) > step * 0.15))
		return [];
	return near.map(p => ({ ...p, uncertain: true, kind: '环周孔' }));
}

export function photoHoles(image, photo) {
	const { mask, outer, dark } = photo;
	const limit = reflectionLimit(image);
	const regions = plainRegions(image, mask, limit);
	const bores = detectPhotoBores(image);
	const mounts = mountingHoles(image, photo);
	const candidates = [...mounts.map(h => ({ ...h, kind: h.uncertain ? '候选孔' : '安装孔', mount: true })), ...bores.map(h => ({ ...h, kind: '金属环孔' }))];
	for (const p of regions) {
		// 深色阻焊表面的小亮斑常为贴片焊盘。无金属环或开窗证据时保守排除。
		if (p.r < 3 || p.round < 0.94 || score(p) < 1 || (dark && p.size < 0.5))
			continue;
		const uncertain = p.reflected || p.r < Math.max(5, Math.min(image.width, image.height) * 0.013) || p.eccentricity > 0.09 || score(p) < 1.5;
		candidates.push({ ...p, uncertain, kind: uncertain ? '候选孔' : '圆孔' });
	}
	for (const bore of bores) {
		if (!bore.uncertain)
			candidates.push(...satellites(bore, regions));
	}
	const holes = [];
	for (const p of candidates) {
		const c = xy(p.x, image.height - p.y);
		if (!pointInside(c, outer.segments) || outer.segments.some(s => dist(c, nearestPiece(s, c)) <= p.r + 0.25))
			continue;
		if (holes.some(({ segments: [s] }) => dist(c, s.c) <= p.r + s.r + 0.25))
			continue;
		holes.push({ segments: [C(c, p.r)], uncertain: p.uncertain, mount: p.mount, kind: p.kind, error: p.error ?? 0 });
		if (holes.length > 256)
			throw new Error('照片孔位过多，请先裁去板外干扰或改用通用轮廓');
	}
	// 异形开口可能同时被亮区筛选为圆孔。保留完整轮廓，普通圆孔优先于补检的小孔。
	const contacts = photoContacts(image, photo);
	const result = [...photoOpenings(image, photo, limit), ...contacts.filter(h => h.segments.length > 1)];
	const openings = result.slice();
	const circles = [];
	for (const hole of [...holes, ...contacts.filter(h => h.segments.length === 1)]) {
		const { c, r } = hole.segments[0];
		if (openings.some(h => pointInside(c, h.segments) || h.segments.some(s => dist(c, nearestPiece(s, c)) <= r + 0.25)))
			continue;
		if (circles.some(s => dist(c, s.c) <= r + s.r + 0.25))
			continue;
		result.push(hole);
		circles.push(hole.segments[0]);
	}
	if (result.length > 256)
		throw new Error('照片孔位过多，请先裁去板外干扰或改用通用轮廓');
	// 孔壁和分组证据独立于外框。弱证据的小焊孔、丝印与反光留给用户核对。
	const trusted = mounts.filter(h => !h.uncertain);
	for (const hole of result) {
		if (hole.throughSlot)
			continue;
		const s = hole.segments[0];
		if (hole.mount) {
			const i = 4 * (Math.floor(s.c.x) + image.width * Math.floor(image.height - s.c.y));
			if (Math.min(image.data[i], image.data[i + 1], image.data[i + 2]) > limit)
				hole.uncertain = true;
			continue;
		}
		if (s.k === 'C' && hole.kind === '候选孔' && trusted.length >= 3) {
			const peers = trusted.filter(h => Math.abs(h.r - s.r) < h.r * 0.16 && dist(xy(h.x, image.height - h.y), s.c) > s.r * 6);
			if (peers.length >= 3 && outer.segments.some(edge => dist(s.c, nearestPiece(edge, s.c)) < 2.5 * s.r)) {
				hole.uncertain = false;
				continue;
			}
		}
		if (photo.hue === null || outer.uncertain || (s.k === 'C' && trusted.some(h => s.r < 0.66 * h.r)))
			hole.uncertain = true;
	}
	confirmTexturedHoles(image, result, outer);
	return result.sort((a, b) => Number(a.uncertain) - Number(b.uncertain) || (b.segments[0].r || 0) - (a.segments[0].r || 0));
}
