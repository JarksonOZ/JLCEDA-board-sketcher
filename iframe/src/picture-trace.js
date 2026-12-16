import { layoutDefinitionDimensions } from './auto-dimensions.js';
import { applyDefinitionGroups, detectDefinitionGroups } from './definition-groups.js';
import { add, blank, C, dir, dist, entity, mul, point, polar, rule, sub, TAU, xy } from './geometry.js';
import { pcbOutputs } from './pcb-layers.js';
import { photoHoles } from './photo-holes.js';
import { silverCenters } from './photo-landmarks.js';
import { photoOutline } from './photo-outline.js';
import { fitPictureContour } from './picture-fit.js';
import { tracePicture } from './picture-outline.js';
import { detectRing } from './picture-ring.js';
import { addSheet } from './sheets.js';
import { createRelation, makeDimension } from './solver.js';
import { loopInfo } from './topology.js';

// 栅格以左上角为原点。识别结果统一在图片左下角、Y 轴向上的像素坐标中编辑。
export function readPictureContours(image, options = {}) {
	const { width, height } = image;
	const flip = p => xy(p.x, height - p.y);
	const ring = ['outline', 'photo'].includes(options.mode) ? null : detectRing(image);
	const result = { width, height, skipped: 0, holes: [] };
	if (!ring && !['outline', 'ring'].includes(options.mode)) {
		let photo;
		try {
			photo = photoOutline(image, options);
		}
		catch (error) {
			if (options.mode === 'photo')
				throw error;
		}
		if (photo) {
			result.photo = true;
			result.outer = photo.outer;
			result.inferred = photo.inferred;
			result.holes = photoHoles(image, photo);
			result.landmarks = silverCenters(image);
		}
		else if (options.mode === 'photo') {
			throw new Error('未分离出彩色板面，请改用通用轮廓或更换背景清晰的照片');
		}
	}
	if (ring) {
		const center = flip(ring.outer);
		result.outer = { segments: [C(center, ring.outer.r)], error: ring.error };
		result.ring = {
			diameter: 2 * ring.holes[0].r,
			pitch: 2 * ring.pitchRadius,
			angle: dir(sub(flip(ring.holes[0]), center)),
			count: ring.holes.length,
		};
		result.holes = ring.holes.map(h => ({ segments: [C(flip(h), h.r)], error: ring.error, member: true }));
	}
	if (!ring && options.mode === 'ring')
		throw new Error('未找到完整的圆板和等分孔，请切换到通用轮廓');
	const fit = (contour) => {
		const fitted = fitPictureContour(contour.points.map(flip), options.tolerance);
		const box = loopInfo(fitted.segments).box;
		const error = Math.max(fitted.error, contour.error || 0);
		return { segments: fitted.segments, error, uncertain: error > 1.6 || Math.min(box.maxX - box.minX, box.maxY - box.minY) < 6 };
	};
	// 圆板专项只提取外圆和等分孔。自动模式还检查是否有独立的中心孔等轮廓。
	if (!result.photo && (!ring || options.mode !== 'ring')) {
		let contours;
		try {
			contours = tracePicture(image, options);
		}
		catch (error) {
			if (!ring)
				throw error;
		}
		if (!ring)
			result.outer = fit(contours.outer);
		result.threshold = contours?.threshold;
		for (const raw of contours?.holes || []) {
			let hole;
			try {
				hole = fit(raw);
			}
			catch {
				result.skipped++;
				continue;
			}
			if (ring) {
				const { minX, maxX, minY, maxY } = loopInfo(hole.segments).box;
				const center = xy((minX + maxX) / 2, (minY + maxY) / 2);
				const radius = hole.segments[0].k === 'C' ? hole.segments[0].r : Math.hypot(maxX - minX, maxY - minY) / 2;
				if (radius < 3 || dist(center, result.outer.segments[0].c) + radius >= ring.outer.r - 1)
					continue;
				if (ring.holes.some(h => dist(flip(h), center) <= h.r + radius + 1))
					continue;
				// 标注、辅助线和真实内孔可能重叠，额外候选由用户确认。
				hole.uncertain = true;
			}
			result.holes.push(hole);
		}
	}
	const box = loopInfo(result.outer.segments).box;
	result.span = box.maxX - box.minX;
	result.rise = box.maxY - box.minY;
	result.center = xy((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2);
	if (!(result.span > 0))
		throw new Error('无法确定外框宽度');
	return result;
}

// 参数以毫米输入，预览与最终输出使用同一份轮廓，避免缩放后偏移。
export function pictureContours(trace, { width, diameter, pitch, angle }) {
	const scale = width / trace.span;
	if (!(scale > 0 && Number.isFinite(scale)))
		throw new Error('外框尺寸须大于零');
	if (!trace.ring)
		return trace.holes;
	const { count } = trace.ring;
	const r = diameter / (2 * scale);
	const radius = pitch / (2 * scale);
	if (!(r > 0 && radius > 0 && Number.isFinite(angle)))
		throw new Error('请检查孔径、节圆直径和起始角');
	return trace.holes.map((hole, i) => {
		if (!hole.member)
			return hole;
		const center = add(trace.center, polar(angle + i * TAU / count, radius));
		return { ...hole, segments: [C(center, r)] };
	});
}

function addContour(d, segments, map, scale) {
	const first = segments[0];
	if (first.k === 'C')
		return [entity(d, 'circle', [point(d, map(first.c))], { r: first.r * scale })];
	// 相邻图元共享端点，修改时轮廓保持连接。
	const vertices = segments.map(s => point(d, map(s.a)));
	return segments.map((s, i) => {
		const a = vertices[i];
		const b = vertices[(i + 1) % vertices.length];
		if (dist(s.b, segments[(i + 1) % segments.length].a) > 1e-5)
			throw new Error('轮廓未闭合，请调整断口修复或拟合公差');
		return s.k === 'L' ? entity(d, 'line', [a, b]) : entity(d, 'arc', [point(d, map(s.c)), a, b], { cw: s.sw < 0 });
	});
}

export function traceSketch(pic, trace, settings, selected) {
	const holes = pictureContours(trace, settings);
	const scale = settings.width / trace.span;
	const d = blank();
	const u = polar(pic.angle, scale);
	const map = (p) => {
		const q = settings.centered ? sub(p, trace.center) : p;
		const delta = add(mul(u, q.x), xy(-u.y * q.y, u.x * q.y));
		return settings.centered ? delta : add(xy(pic.x, pic.y), delta);
	};
	const outer = addContour(d, trace.outer.segments, map, scale);
	const members = [];
	for (const i of selected) {
		const ids = addContour(d, holes[i].segments, map, scale);
		if (holes[i].member)
			members.push(...ids);
	}
	if (settings.link && trace.ring && members.length === trace.ring.count) {
		const [group] = detectDefinitionGroups(d, members);
		if (group?.kind !== 'circular')
			throw new Error('无法建立完整阵列，请核对孔径与孔距');
		const offset = settings.width * 0.05;
		const { patterns } = applyDefinitionGroups(d, [group], { offset });
		// 圆板与整圈孔共用一个圆心，外径仍可独立双击修改。
		const center = d.entities[outer[0]].p[0];
		createRelation(d, 'coincident', [center, patterns[0].centerRef]);
		const anchor = add(d.points[center], polar(Math.PI / 4, settings.width * 0.6));
		const diameter = makeDimension(d, 'diameter', outer, anchor);
		rule(d, 'diameter', outer, { ...diameter, autoDefined: true });
		layoutDefinitionDimensions(d, d.constraints, { offset });
	}
	const outputs = pcbOutputs(d);
	const outline = outputs.find(o => o.kind === 'outline');
	if (!outline || !outline.segments.every(s => outer.includes(s.owner)) || outputs.length !== selected.size + 1)
		throw new Error('内孔超出外框或孔数不符，请核对预览');
	return d;
}

export function newTraceSheet(book, sketch) {
	const next = addSheet(book);
	return { ...next, ...sketch, unit: book.unit };
}
