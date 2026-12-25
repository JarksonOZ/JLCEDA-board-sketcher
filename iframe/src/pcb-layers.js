import { add, blank, chains, cross, curvePieces, dir, dist, entityPoints, L, outlines, polar, reverse, sub, validate } from './geometry.js';
import { lettering, outlineText, resolvedText } from './text-layout.js';
import { classifyContours, inspectRings, loopInfo, pcbPoint, pcbSource, pointInside } from './topology.js';

export const layers = {
	board: '板框',
	silkTop: '顶层丝印',
	silkBottom: '底层丝印',
	maskTop: '顶层阻焊',
	maskBottom: '底层阻焊',
	cutout: '挖槽区域',
	keepoutTop: '顶层禁止区域',
	keepoutBottom: '底层禁止区域',
	keepout: '多层禁止区域',
};
const layerIds = { board: 11, silkTop: 3, silkBottom: 4, maskTop: 5, maskBottom: 6, cutout: 12, keepoutTop: 1, keepoutBottom: 2, keepout: 12 };
// 禁止区域共用一个读取权限，原位编辑另行保留实际铜层编号。
export const readLayerKey = key => key === 'keepoutTop' || key === 'keepoutBottom' ? 'keepout' : key;
export const readLayerName = key => readLayerKey(key) === 'keepout' ? '禁止区域' : layers[key];
export function keepoutLayer(layer) {
	if (layer === 1 || layer === 2)
		return layer === 1 ? 'keepoutTop' : 'keepoutBottom';
	if (layer === 12 || (Number.isInteger(layer) && layer >= 15 && layer <= 44))
		return 'keepout';
}
export function layerLabel(key, pcbLayerId) {
	if (key === 'keepout' && Number.isInteger(pcbLayerId) && pcbLayerId >= 15 && pcbLayerId <= 44)
		return `内层${pcbLayerId - 14}禁止区域`;
	return layers[key];
}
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
function nativeTextOutput(d, g, layer, style) {
	const t = textPlacement(d, g);
	const height = t.height / 0.0254;
	const lineWidth = style.lineWidth === null ? null : style.lineWidth * t.height / (g.e.height * 0.0254);
	const options = nativeTextStyle(style.font, lineWidth, style.align, style.reverse, style.expansion / 0.0254, height);
	return { kind: 'text', layer, owner: g.id, source: ['TEXT', ...pcbPoint(t.a), resolvedText(d, g.e), height, t.angle, t.mirror, ...options] };
}
function validEditLayer({ kind, key, layer }) {
	if (kind === 'keepout') {
		const scope = keepoutLayer(layer);
		return !!scope && (key === 'keepout' || key === scope);
	}
	if (kind === 'slot')
		return key === 'cutout' && layer === 12;
	return ['text', 'stroke', 'line', 'arc', 'mask'].includes(kind) && textLayer(key) && layerIds[key] === layer;
}
function originalOutput(d, edit, members) {
	const { kind, layer } = edit;
	const first = members[0];
	const item = { kind, layer, owner: first.id, inPlace: edit };
	if (!validEditLayer(edit) || members.some(e => e.layer !== edit.key))
		throw new Error('原位编辑不能更换 PCB 图层');
	if (members.some(e => e.construction))
		throw new Error('原位编辑不能改为构造几何');
	if (['text', 'line', 'arc'].includes(kind) && (members.length !== 1 || first.kind !== kind))
		throw new Error('原位编辑不能更换原图元类型');
	if (kind === 'text') {
		const style = lettering(first);
		if (style.mode !== 'native')
			throw new Error('原位文本不能改为轮廓文字');
		return { ...nativeTextOutput(d, { id: first.id, e: first }, layer, style), inPlace: edit };
	}
	const edges = members.flatMap((e) => {
		const parts = curvePieces(d, e, 0.004);
		if (!parts.length)
			throw new Error('原位图元包含无法输出的成员');
		return parts.map(p => ({ ...p, owner: e.id }));
	});
	if (kind === 'line' || kind === 'arc')
		return { ...item, segments: edges, source: pcbSource(edges) };
	if (kind === 'stroke') {
		const paths = chains(edges);
		if (paths.length !== 1)
			throw new Error('原多段线必须保持为一条连续路径');
		return { ...item, segments: paths[0], source: pcbSource(paths[0]) };
	}
	// 同一个 SDK 填充图元或区域可能包含多个分离的外轮廓和内孔。
	const groups = areaGroups(chains(edges, true));
	const loops = groups.flat();
	const source = loops.length === 1 ? pcbSource(loops[0].segments) : groups.flatMap(group => group.map((loop, i) => areaPath(loop, i === 0)));
	return { ...item, segments: loops.flatMap(loop => loop.segments), source };
}
export function inPlaceOutputs(d) {
	const items = [];
	const used = new Set();
	const originals = new Set();
	for (const edit of d.pcbEdits || []) {
		const ids = edit.members;
		if (!edit.id || !Array.isArray(ids) || !ids.length)
			throw new Error('原位编辑记录不完整');
		const members = ids.map(id => d.entities[id]).filter(Boolean);
		if (!members.length)
			continue;
		try {
			if (members.length !== ids.length)
				throw new Error('原位编辑仅剩部分成员，请撤销删除或解除关联');
			if (originals.has(edit.id))
				throw new Error('同一个 PCB 图元有多个原位编辑记录');
			originals.add(edit.id);
			// 导入图元组时，其他无关轮廓可能尚未闭合。
			const part = blank();
			for (const e of members) {
				if (used.has(e.id))
					throw new Error('原位编辑成员重复');
				used.add(e.id);
				part.entities[e.id] = e;
				for (const id of entityPoints(e)) {
					if (!d.points[id])
						throw new Error('原位编辑成员缺少定义点');
					part.points[id] = d.points[id];
				}
			}
			validate(part);
			items.push(originalOutput(d, edit, members));
		}
		catch (error) {
			error.ids ??= ids;
			throw error;
		}
	}
	return items;
}
export function pcbOutputs(d) {
	validate(d);
	const lost = d.constraints.filter(c => c.dangling && !c.reference);
	if (lost.length)
		throw Object.assign(new Error(`请先修复或删除失去引用的驱动尺寸 ${lost.map(c => c.id).join('、')}`), { ids: lost.flatMap(c => [c.id, ...c.refs]) });
	const items = inPlaceOutputs(d);
	const direct = new Set(items.flatMap(item => item.inPlace.members));
	const areas = new Map();
	for (const g of outlines(d, false, 0.004)) {
		// 变换生成的阵列副本有各自独立的输出标识。
		if (!g.map && direct.has(g.id))
			continue;
		const key = g.e.layer || 'board';
		// 旧版单层区域的副本及内层阵列没有原位绑定，仍按原层输出。
		const retained = key === 'keepout' && g.e.singleLayerKeepout;
		const layer = retained ? g.e.pcbLayerId : layerIds[key];
		if (retained && (!keepoutLayer(layer) || layer === 12))
			throw Object.assign(new Error('单层禁止区域缺少有效的原始层号'), { ids: [g.id] });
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
				items.push(nativeTextOutput(d, g, layer, style));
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
			// 只在同一层的同类区域中判断内外环，挖槽与多层禁止区域都用 12。
			const group = readLayerKey(key) === 'keepout' ? layer : key;
			if (!areas.has(group))
				areas.set(group, { key, layer, edges: [] });
			areas.get(group).edges.push(...edges);
		}
	}
	for (const { key, layer, edges } of areas.values()) {
		if (key === 'board') {
			items.unshift(...classifyContours(edges).map(loop => ({ ...loop, layer: loop.kind === 'outline' ? 11 : 12, board: true })));
			continue;
		}
		const mask = key === 'maskTop' || key === 'maskBottom';
		const rings = chains(edges, !mask);
		const closed = ring => ring[0].k === 'C' || dist(ring[0].a, ring.at(-1).b) < 0.00003;
		for (const ring of rings.filter(r => !closed(r)))
			items.push({ kind: 'stroke', layer, owner: ring[0].owner, segments: ring, source: pcbSource(ring) });
		for (const group of areaGroups(rings.filter(closed))) {
			const segments = group.flatMap(l => l.segments);
			const source = group.length === 1 ? pcbSource(segments) : group.map((loop, i) => areaPath(loop, i === 0));
			const kind = mask ? 'mask' : key === 'cutout' ? 'slot' : 'keepout';
			items.push({ kind, layer, owner: segments[0].owner, segments, source });
		}
	}
	if (!items.length)
		throw new Error('请先绘制可放置的草图实体');
	return items;
}
