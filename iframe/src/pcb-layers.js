import { add, chains, cross, dir, dist, L, outlines, polar, reverse, sub, validate } from './geometry.js';
import { lettering, outlineText, resolvedText } from './text-layout.js';
import { classifyContours, inspectRings, loopInfo, pcbPoint, pcbSource, pointInside } from './topology.js';

export const layers = {
	board: '板框',
	silkTop: '顶层丝印',
	silkBottom: '底层丝印',
	maskTop: '顶层阻焊',
	maskBottom: '底层阻焊',
	cutout: '挖槽区域',
	keepout: '禁止区域',
};
const layerIds = { board: 11, silkTop: 3, silkBottom: 4, maskTop: 5, maskBottom: 6, cutout: 12, keepout: 12 };
export const textLayer = key => ['silkTop', 'silkBottom', 'maskTop', 'maskBottom'].includes(key);
export function textPlacement(d, group) {
	const e = group.e;
	const anchor = d.points[e.p[0]];
	const map = group.map || (q => q);
	const a = map(anchor);
	const b = map(add(anchor, polar((e.rotation || 0) * Math.PI / 180, 1)));
	return { a, angle: dir(sub(b, a)) * 180 / Math.PI, height: e.height * dist(a, b), mirror: !!e.flipped !== ['silkBottom', 'maskBottom'].includes(e.layer) };
}
export function nativeTextStyle(font, lineWidth, align, reverse, expansion, height) {
	const values = [String(font || 'default'), Number(lineWidth ?? height * 0.12), Number(align || 3), !!reverse, Number(expansion || 0)];
	const standard = values[0] === 'default' && Math.abs(values[1] - height * 0.12) < 0.001
		&& values[2] === 3 && !values[3] && values[4] === 0;
	return standard ? [] : values;
}
function areaGroups(rings) {
	inspectRings(rings);
	const loops = rings.map(loopInfo);
	for (const loop of loops)
		loop.containers = loops.filter(other => other !== loop && pointInside(loop.probe, other.segments));
	return loops.filter(l => l.containers.length % 2 === 0).map(outer => [
		outer,
		...loops.filter(l => l.containers.length === outer.containers.length + 1 && l.containers.includes(outer)),
	]);
}
function areaPath(loop, clockwise) {
	let edges = loop.segments;
	if (edges[0].k === 'C') {
		const { c, r } = edges[0];
		const a = add(c, { x: r, y: 0 });
		const b = add(c, { x: -r, y: 0 });
		edges = [{ k: 'A', a, b, c, sw: Math.PI }, { k: 'A', a: b, b: a, c, sw: Math.PI }];
	}
	return pcbSource(clockwise === (loop.area < 0) ? edges : edges.slice().reverse().map(reverse));
}
export function pcbOutputs(d) {
	validate(d);
	const lost = d.constraints.filter(c => c.dangling && !c.reference);
	if (lost.length)
		throw Object.assign(new Error(`请先修复或删除失去引用的驱动尺寸 ${lost.map(c => c.id).join('、')}`), { ids: lost.flatMap(c => [c.id, ...c.refs]) });
	const items = [];
	const areas = new Map();
	for (const g of outlines(d, false, 0.004)) {
		const key = g.e.layer || 'board';
		const layer = layerIds[key];
		if (!layer)
			throw Object.assign(new Error('草图实体的输出层无效'), { ids: [g.id] });
		if (g.e.kind === 'text') {
			if (!textLayer(key))
				throw Object.assign(new Error('文本可放在丝印层或阻焊层'), { ids: [g.id] });
			const style = lettering(g.e);
			if (style.mode === 'outline') {
				try {
					for (const rings of outlineText(d, g)) {
						const areas = rings.map(ring => ring.reduce((area, p, i) => area + cross(p, ring[(i + 1) % ring.length]), 0));
						const largest = areas.reduce((best, area) => Math.abs(area) > Math.abs(best) ? area : best, 0);
						const contours = rings.map((ring) => {
							const points = largest > 0 ? ring.slice().reverse() : ring;
							return points.map((a, i) => ({ ...L(a, points[(i + 1) % points.length]), owner: g.id }));
						});
						const source = contours.map(pcbSource);
						items.push({ kind: 'textFill', layer, owner: g.id, segments: contours.flat(), source: source.length === 1 ? source[0] : source });
					}
				}
				catch (error) {
					throw Object.assign(error, { ids: [g.id] });
				}
			}
			else {
				const t = textPlacement(d, g);
				const height = t.height / 0.0254;
				const lineWidth = style.lineWidth === null ? null : style.lineWidth * t.height / (g.e.height * 0.0254);
				const options = nativeTextStyle(style.font, lineWidth, style.align, style.reverse, style.expansion / 0.0254, height);
				items.push({ kind: 'text', layer, owner: g.id, source: ['TEXT', ...pcbPoint(t.a), resolvedText(d, g.e), height, t.angle, t.mirror, ...options] });
			}
			continue;
		}
		if (!g.pieces.length)
			continue;
		const edges = g.pieces.map(p => ({ ...p, owner: g.id }));
		if (key === 'silkTop' || key === 'silkBottom') {
			for (const path of chains(edges)) items.push({ kind: 'stroke', layer, segments: path, owner: g.id, source: pcbSource(path) });
		}
		else {
			if (!areas.has(key))
				areas.set(key, []);
			areas.get(key).push(...edges);
		}
	}
	for (const [key, edges] of areas) {
		if (key === 'board') {
			items.unshift(...classifyContours(edges).map(loop => ({ ...loop, layer: loop.kind === 'outline' ? 11 : 12, board: true })));
			continue;
		}
		const mask = key === 'maskTop' || key === 'maskBottom';
		const rings = chains(edges, !mask);
		const closed = ring => ring[0].k === 'C' || dist(ring[0].a, ring.at(-1).b) < 0.00003;
		for (const ring of rings.filter(r => !closed(r)))
			items.push({ kind: 'stroke', layer: layerIds[key], owner: ring[0].owner, segments: ring, source: pcbSource(ring) });
		for (const group of areaGroups(rings.filter(closed))) {
			const segments = group.flatMap(l => l.segments);
			const source = group.length === 1 ? pcbSource(segments) : group.map((loop, i) => areaPath(loop, i === 0));
			const kind = mask ? 'mask' : key === 'cutout' ? 'slot' : 'keepout';
			items.push({ kind, layer: layerIds[key], owner: segments[0].owner, segments, source });
		}
	}
	if (!items.length)
		throw new Error('请先绘制可放置的草图实体');
	return items;
}
