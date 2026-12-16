// 用类间方差最大的分组估计前景和背景，阈值取两组均值的中点。
// 纯黑白图中最优分割值可以是 0，直接用它插值会把轮廓推向黑色像素中心。
function estimate(histogram, count) {
	let total = 0;
	for (let i = 0; i < 256; i++)
		total += i * histogram[i];
	let sum = 0;
	let n = 0;
	let best = 0;
	let threshold = 0;
	for (let i = 0; i < 255; i++) {
		n += histogram[i];
		sum += i * histogram[i];
		if (!n || n === count)
			continue;
		const a = sum / n;
		const b = (total - sum) / (count - n);
		const score = n * (count - n) * (a - b) ** 2;
		if (score > best) {
			best = score;
			threshold = Math.round((a + b) / 2);
		}
	}
	return Math.min(254, Math.max(1, threshold));
}

function binary({ width, height, data }, threshold) {
	const stride = width + 2;
	const values = new Uint8Array(stride * (height + 2));
	const mask = new Uint8Array(values.length);
	const histogram = new Uint32Array(256);
	const border = new Uint32Array(256);
	const perimeter = 2 * (width + height) - 4;
	let transparent = 0;
	for (let i = 3; i < data.length; i += 4) {
		if (data[i] < 32)
			transparent++;
	}
	// 透明图底色的 RGB 没有实际意义。透明背景上的黑线和白线都按覆盖率处理。
	const alpha = transparent > width * height * 0.05;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			const value = alpha ? data[i + 3] : (54 * data[i] + 183 * data[i + 1] + 19 * data[i + 2]) >> 8;
			values[(y + 1) * stride + x + 1] = value;
			histogram[value]++;
			if (!x || !y || x === width - 1 || y === height - 1)
				border[value]++;
		}
	}
	threshold ||= estimate(histogram, width * height);
	// 只用边缘样本判断底色，避免实心板占据大部分画面时把前景和背景颠倒。
	let dark = 0;
	for (let i = 0; i <= threshold; i++)
		dark += border[i];
	const lightInk = dark > perimeter / 2;
	for (let y = 1; y <= height; y++) {
		const row = y * stride;
		for (let x = 1; x <= width; x++)
			mask[row + x] = Number((values[row + x] > threshold) === lightInk);
	}
	return { mask, stride, values, threshold };
}

// 矩形结构元闭运算，补合短断线。保留一圈空白边界供轮廓跟踪。
function closeGaps(mask, stride, gap) {
	const temp = new Uint8Array(mask.length);
	for (const target of [1, 0]) {
		for (let n = 0; n < gap; n++) {
			for (const step of [1, stride]) {
				for (let row = stride; row < mask.length - stride; row += stride) {
					for (let x = 1; x < stride - 1; x++) {
						const i = row + x;
						temp[i] = mask[i] === target || mask[i - step] === target || mask[i + step] === target ? target : 1 - target;
					}
				}
				mask.set(temp);
			}
		}
	}
}

function complexImage() {
	throw new Error('图中边界过多，请裁剪到单个板框，或调整阈值以去除网格和噪点');
}

// 沿前景与背景之间的像素边走一圈，前景始终在右侧。
// 横向边记录轮廓编号，从上到下扫描时即可同时得到轮廓的嵌套关系。
function boundaries({ mask, stride, values, threshold }) {
	const labels = new Uint16Array(mask.length);
	const active = new Uint16Array(stride);
	const step = [1, stride, -1, -stride];
	const right = [0, -1, -stride - 1, -stride];
	const left = [-stride, 0, -1, -stride - 1];
	const dx = [1, 0, -1, 0];
	const dy = [0, 1, 0, -1];
	const loops = [{ children: [] }];
	let length = 0;
	function walk(start, first, parent) {
		const index = loops.length;
		const points = [];
		let vertex = start;
		let dir = first;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		let area = 0;
		do {
			if (++length > 160000 || index > 12000)
				complexImage();
			if (!(dir % 2))
				labels[dir ? vertex - 1 : vertex] = index;
			const a = values[vertex + right[dir]];
			const b = values[vertex + left[dir]];
			const shift = (a > threshold) === (b > threshold) ? 0 : (threshold - a) / (b - a) - 0.5;
			const x = vertex % stride - 1 + 0.5 * dx[dir] + shift * dy[dir];
			const y = Math.floor(vertex / stride) - 1 + 0.5 * dy[dir] - shift * dx[dir];
			const p = points.at(-1);
			if (p)
				area += p.x * y - p.y * x;
			points.push({ x, y });
			minX = Math.min(minX, x);
			maxX = Math.max(maxX, x);
			minY = Math.min(minY, y);
			maxY = Math.max(maxY, y);
			vertex += step[dir];
			// 对角相接时优先连通前景，保留一个像素宽的斜线。
			if (mask[vertex + left[dir]])
				dir = (dir + 3) % 4;
			else if (!mask[vertex + right[dir]])
				dir = (dir + 1) % 4;
		} while (vertex !== start || dir !== first);
		area += points.at(-1).x * points[0].y - points.at(-1).y * points[0].x;
		if (area < 0)
			points.reverse();
		const path = { parent, children: [], points, minX, minY, maxX, maxY, area: Math.abs(area) / 2 };
		loops.push(path);
		if (path.area >= 5)
			loops[parent].children.push(path);
	}
	for (let p = stride; p < mask.length; p++) {
		if (mask[p] === mask[p - stride])
			continue;
		const x = p % stride;
		if (!labels[p])
			walk(mask[p] ? p : p + 1, mask[p] ? 0 : 2, active[x]);
		const id = labels[p];
		active[x] = active[x] === id ? loops[id].parent : id;
	}
	return loops[0].children;
}

function size(path) {
	return Math.min(path.maxX - path.minX, path.maxY - path.minY);
}

// 同一笔描边有外边和内边。只有内外边界近似平行、间隔较小时才合并。
// 用分块索引查找内边上的最近采样点，避免两条长轮廓逐点两两匹配。
function centered(outer, stroke = 0) {
	const solid = { points: outer.points, error: 0 };
	if (outer.children.length !== 1)
		return { contour: solid, children: outer.children };
	const [inner] = outer.children;
	const widths = [inner.minX - outer.minX, inner.minY - outer.minY, outer.maxX - inner.maxX, outer.maxY - inner.maxY];
	const width = widths.reduce((sum, n) => sum + n, 0) / 4;
	// 小孔常与外框使用同一线宽，线宽占孔径的比例可能很大。
	const limit = Math.max(6.5, stroke + 1, Math.min(24, size(outer) * (inner.children.length ? 0.18 : 0.09)));
	if (width > limit || widths.some(n => Math.abs(n - width) > 1 + width * 0.25))
		return { contour: solid, children: outer.children };
	const cell = Math.ceil(width * 1.5) + 2;
	const buckets = new Map();
	const key = (x, y) => x + y * 10000;
	for (const [index, p] of inner.points.entries()) {
		const i = key(Math.floor(p.x / cell), Math.floor(p.y / cell));
		if (!buckets.has(i))
			buckets.set(i, []);
		buckets.get(i).push(index);
	}
	const matches = [];
	let error = 0;
	for (const a of outer.points) {
		const x = Math.floor(a.x / cell);
		const y = Math.floor(a.y / cell);
		let best = cell * cell;
		let match;
		for (let i = x - 1; i <= x + 1; i++) {
			for (let j = y - 1; j <= y + 1; j++) {
				for (const index of buckets.get(key(i, j)) || []) {
					const b = inner.points[index];
					const distance = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
					if (distance < best) {
						best = distance;
						match = index;
					}
				}
			}
		}
		if (match === undefined)
			return { contour: solid, children: outer.children };
		error += (Math.sqrt(best) - width) ** 2;
		matches.push(match);
	}
	// 凹角的内边比外边长。补回跨过的内边采样点，避免折角被误拟合成倒角。
	const points = [];
	const n = inner.points.length;
	for (let i = 0; i < matches.length; i++) {
		const next = (i + 1) % matches.length;
		const span = (matches[next] - matches[i] + n) % n;
		const count = span > 2 && span < cell * 3 ? span : 1;
		for (let j = 0; j < count; j++) {
			const a = outer.points[j < count / 2 ? i : next];
			const b = inner.points[(matches[i] + j) % n];
			points.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
		}
	}
	return { contour: { points, error: Math.sqrt(error / matches.length) / 2 }, children: inner.children, stroke: width };
}

export function tracePicture({ width, height, data }, { threshold = 0, gap = 1 } = {}) {
	if (![width, height].every(n => Number.isInteger(n) && n >= 8 && n <= 4096) || width * height > 4194304 || data?.length !== width * height * 4)
		throw new Error('请选择清晰的板框图片，分辨率不超过 400 万像素');
	if (!Number.isInteger(threshold) || threshold < 0 || threshold > 254 || !Number.isInteger(gap) || gap < 0 || gap > 3)
		throw new Error('请检查识别阈值和补缝强度');
	const raster = binary({ width, height, data }, threshold);
	if (gap)
		closeGaps(raster.mask, raster.stride, gap);
	const roots = boundaries(raster);
	roots.sort((a, b) => b.area - a.area);
	const first = roots[0];
	if (!first || first.area < 64 || size(first) < 8 || first.area < 0.12 * (first.maxX - first.minX) * (first.maxY - first.minY))
		throw new Error('未检测到完整外框，请检查轮廓是否闭合或调整识别阈值');
	if (first.minX < gap + 0.5 || first.minY < gap + 0.5 || first.maxX > width - gap - 0.5 || first.maxY > height - gap - 0.5)
		throw new Error('请在板框四周留出空白，避免裁掉边缘');
	// 若外圈断开，其面积可能反而小于里面的孔。不可把幸存的内孔当外框。
	if (roots.some(p => p.minX < first.minX && p.maxX > first.maxX && p.minY < first.minY && p.maxY > first.maxY))
		throw new Error('疑似外框断开，请补齐轮廓或调整识别阈值');
	const { contour: outer, children, stroke } = centered(first);
	const holes = [];
	for (const path of children) {
		if (path.area < 12 || size(path) < 3)
			continue;
		if (holes.length === 256)
			complexImage();
		holes.push(centered(path, stroke).contour);
	}
	return { outer, holes, threshold: raster.threshold };
}
