import { add, dist, dot, mul, perp, polar, sub } from './geometry.js';

// 草图图片以左下角定位，使用 Y 轴向上的草图坐标系。
export function pictureCorners(pic) {
	const origin = { x: pic.x, y: pic.y };
	const u = polar(pic.angle, pic.width);
	const v = mul(perp(u), pic.ratio);
	return [origin, add(origin, u), add(add(origin, u), v), add(origin, v)];
}

export function pictureContains(pic, p) {
	const delta = sub(p, pic);
	const u = polar(pic.angle, 1);
	const x = dot(delta, u);
	const y = dot(delta, perp(u));
	return x >= -1e-7 && x <= pic.width + 1e-7 && y >= -1e-7 && y <= pic.width * pic.ratio + 1e-7;
}

function scaleFrom(pic, anchor, factor) {
	const width = pic.width * factor;
	const origin = add(anchor, mul(sub(pic, anchor), factor));
	if (!(width > 1e-7 && [origin.x, origin.y, width, width * pic.ratio].every(Number.isFinite)))
		throw new Error('图片尺寸超出范围');
	return { ...pic, ...origin, width };
}

export function dragPicture(pic, handle, delta) {
	if (handle === 'move')
		return { ...pic, ...add(pic, delta) };
	const corners = pictureCorners(pic);
	const anchor = corners[(handle + 2) % 4];
	const diagonal = sub(corners[handle], anchor);
	// 将拖动位置投影到旋转后的对角线上，固定对角顶点。
	const scale = 1 + dot(delta, diagonal) / dot(diagonal, diagonal);
	return scaleFrom(pic, anchor, Math.max(0.001 / pic.width, scale));
}

export function calibratePicture(pic, a, b, length) {
	const measured = dist(a, b);
	if (!(measured > 1e-7 && length > 0))
		throw new Error('请选取两个不同的点，并输入大于零的实际距离');
	return scaleFrom(pic, a, length / measured);
}
