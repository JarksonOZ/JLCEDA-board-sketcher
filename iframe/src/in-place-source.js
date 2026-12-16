function anchor(source) {
	const path = Array.isArray(source[0]) ? source[0] : source;
	const i = typeof path[0] === 'number' ? 0 : 1;
	return [path[i], path[i + 1]];
}

// 只移动坐标对。保留 SDK 原路径的顺序和命令写法，以及圆弧扫角、
// 贝塞尔曲线控制柄、矩形旋转角度和圆角。
function shifted(source, dx, dy, axes) {
	if (Array.isArray(source[0]))
		return source.map(path => shifted(path, dx, dy, axes));
	const path = source.slice();
	const y = dy * (axes?.y ?? 1);
	if (['R', 'TEXT', 'CIRCLE'].includes(path[0])) {
		path[1] += dx;
		path[2] += path[0] === 'R' ? dy * (axes?.rectangleY ?? 1) : y;
		return path;
	}
	path[0] += dx;
	path[1] += y;
	let op = 'L';
	for (let i = 2; i < path.length;) {
		if (typeof path[i] === 'string')
			op = path[i++];
		if (op === 'ARC' || op === 'CARC')
			i++;
		for (let n = 0; n < (op === 'C' ? 3 : 1); n++) {
			path[i++] += dx;
			path[i++] += y;
		}
	}
	return path;
}

function approximate(source) {
	if (Array.isArray(source[0]))
		return source.some(approximate);
	return source.includes('C') || (source[0] === 'R' && !!source[5]);
}

export function nativeEditSource(output, axes, same, polygonCoordinates) {
	const { original, baseline, members } = output.inPlace;
	const { source, kind } = output;
	if (!original?.length || !baseline?.length)
		throw Object.assign(new Error('缺少原图元或导入基准，请重新读取'), { ids: members });
	if (same(source, baseline))
		return original;
	const direct = kind === 'text' || kind === 'line' || kind === 'arc';
	const [x, y] = anchor(source);
	const [x0, y0] = anchor(baseline);
	const dx = x - x0;
	const dy = y - y0;
	// 判断平移时，两份输入都采用 Y 轴向上的草图坐标，单位为 mil。
	if (same(shifted(baseline, dx, dy), source))
		return shifted(original, dx, dy, direct ? null : axes);
	if (direct)
		return source;
	if (approximate(original))
		throw Object.assign(new Error('含贝塞尔曲线或旋转矩形的原图元仅支持整体平移'), { ids: members });
	return polygonCoordinates(source, axes);
}
