import { clamp, cross, dist, sub, xy } from './geometry.js';

// 透视展开后的三角形留白沿用原图边缘的典型底色，避免引入新的外框。
function backdrop({ width, height, data }) {
	const channels = [[], [], [], []];
	function sample(x, y) {
		const i = 4 * (x + y * width);
		for (let c = 0; c < 4; c++)
			channels[c].push(data[i + c]);
	}
	for (let x = 0; x < width; x++) {
		sample(x, 0);
		sample(x, height - 1);
	}
	for (let y = 1; y < height - 1; y++) {
		sample(0, y);
		sample(width - 1, y);
	}
	return channels.map(values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]);
}

// 按像素中心双线性采样。先乘透明度，避免透明像素的隐藏颜色渗入板边。
function samplePixel({ data, width, height }, x, y, out, i) {
	const u = clamp(x - 0.5, 0, width - 1);
	const v = clamp(y - 0.5, 0, height - 1);
	const left = Math.floor(u);
	const top = Math.floor(v);
	const dx = u - left;
	const dy = v - top;
	const a = 4 * (left + top * width);
	const b = left + 1 < width ? a + 4 : a;
	const c = top + 1 < height ? a + 4 * width : a;
	const d = c + b - a;
	const wa = (1 - dx) * (1 - dy) * data[a + 3];
	const wb = dx * (1 - dy) * data[b + 3];
	const wc = (1 - dx) * dy * data[c + 3];
	const wd = dx * dy * data[d + 3];
	const alpha = wa + wb + wc + wd;
	out[i + 3] = alpha;
	if (alpha > 0) {
		for (let k = 0; k < 3; k++)
			out[i + k] = (wa * data[a + k] + wb * data[b + k] + wc * data[c + k] + wd * data[d + k]) / alpha;
	}
}

// 将四角映射到单位正方形，供估算宽高比和整图校正共用。
export function picturePlane(corners) {
	// 以左上角相邻两条边为基底。右下角在此基底中的坐标决定两个方向的透视缩放。
	const [a, b, c, d] = corners;
	const u = sub(b, a);
	const v = sub(d, a);
	const area = cross(u, v);
	const basis = p => xy(cross(sub(p, a), v) / area, cross(u, sub(p, a)) / area);
	const corner = basis(c);
	const k = corner.x / (corner.x + corner.y - 1);
	const l = corner.y / (corner.x + corner.y - 1);
	const depth = p => 1 + p.x * (1 / k - 1) + p.y * (1 / l - 1);
	function unit(p) {
		const t = basis(p);
		const z = depth(t);
		return xy(t.x / (k * z), t.y / (l * z));
	}
	return { unit, depth, basis, k, l, u, v };
}

// 四点围成已知宽高比的矩形，可以取板内孔心。坐标从原图左上角起，向下为正。
export function rectifyPicture(image, corners, aspect) {
	const { width: w, height: h, data: source } = image || {};
	if (![w, h].every(n => Number.isInteger(n) && n >= 8 && n <= 4096) || w * h > 4194304 || source?.length !== w * h * 4)
		throw new Error('请选择清晰的板框图片，分辨率不超过 400 万像素');
	if (!(Number.isFinite(aspect) && aspect > 0))
		throw new Error('校正矩形的宽和高须大于零');
	if (!Array.isArray(corners) || corners.length !== 4 || !Array.from(corners).every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h))
		throw new Error('请在图片内选取四个校正点');
	for (const [i, p] of corners.entries()) {
		const next = corners[(i + 1) % 4];
		const prev = corners[(i + 3) % 4];
		if (dist(p, next) < 2 || cross(sub(next, p), sub(prev, p)) <= 0.01 * dist(p, next) * dist(p, prev))
			throw new Error('请按左上、右上、右下、左下依次选择四个分开的角点');
	}

	// 以整幅图片的四角求展开范围，避免只留下校正矩形而裁去周围的板边。
	const [a] = corners;
	const { unit, depth, basis, k, l, u, v } = picturePlane(corners);
	const frame = [xy(0, 0), xy(w, 0), xy(w, h), xy(0, h)];
	const depths = frame.map(p => depth(basis(p)));
	if (Math.min(...depths) <= 0.05 * Math.max(...depths))
		throw new Error('透视过强，请扩大校正范围或选择更接近正视的照片');
	const bounds = frame.map(unit);
	const xs = bounds.map(p => p.x);
	const ys = bounds.map(p => p.y);
	const left = Math.min(...xs);
	const top = Math.min(...ys);
	const spanX = Math.max(...xs) - left;
	const spanY = Math.max(...ys) - top;
	// 小图斜边和孔缘多留一倍采样点。已是正视且比例正确时尽量逐像素原样保留。
	const frontal = [u.y, v.x, k - 1, l - 1, u.x - v.y * aspect].every(n => Math.abs(n) < 1e-8);
	const limit = Math.min(1600, Math.max(w, h) * (frontal ? 1 : 2));
	const referenceWidth = Math.min(limit / spanX, limit * aspect / spanY);
	const referenceHeight = referenceWidth / aspect;
	const width = Math.ceil(spanX * referenceWidth - 1e-9);
	const height = Math.ceil(spanY * referenceHeight - 1e-9);
	if (!(width >= 8 && height >= 8 && referenceWidth >= 1 && referenceHeight >= 1))
		throw new Error('校正范围过小或宽高比异常，请重新选点并检查尺寸');
	function project(p) {
		const q = unit(p);
		return xy((q.x - left) * referenceWidth, (q.y - top) * referenceHeight);
	}
	const data = new Uint8ClampedArray(width * height * 4);
	const bg = backdrop(image);
	let sampled = 0;
	for (let y = 0; y < height; y++) {
		const t = top + (y + 0.5) / referenceHeight;
		for (let x = 0; x < width; x++) {
			const s = left + (x + 0.5) / referenceWidth;
			const z = 1 + s * (k - 1) + t * (l - 1);
			const px = a.x + (s * k * u.x + t * l * v.x) / z;
			const py = a.y + (s * k * u.y + t * l * v.y) / z;
			const i = (x + y * width) * 4;
			if (px >= 0 && px <= w && py >= 0 && py <= h) {
				samplePixel(image, px, py, data, i);
				sampled++;
			}
			else {
				data.set(bg, i);
			}
		}
	}
	return { width, height, data, sampled, referenceWidth, referenceHeight, referenceOrigin: project(a), project };
}
