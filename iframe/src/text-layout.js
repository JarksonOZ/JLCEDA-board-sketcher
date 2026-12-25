import {
	A,
	add,
	chains,
	curvePieces,
	dir,
	flattenBezier,
	lengthOf,
	mix,
	mul,
	numberInput,
	perp,
	polar,
	reverse,
	sub,
	TAU,
	units,
	xy,
} from './geometry.js';
import { applySketchPrecision } from './precision.js';
import { letterFont } from './text-fonts.js';

export const textAlignments = [
	[1, '左上'],
	[2, '左中'],
	[3, '左下'],
	[4, '中上'],
	[5, '居中'],
	[6, '中下'],
	[7, '右上'],
	[8, '右中'],
	[9, '右下'],
];
export const textDefaults = {
	mode: 'native',
	font: 'default',
	face: 'builtin',
	align: 3,
	width: 100,
	spacing: 100,
	lineSpacing: 125,
	bold: false,
	italic: false,
	charAngle: 0,
	flipY: false,
	rich: false,
	linked: false,
	path: [],
	pathReverse: false,
	justified: false,
	advance: 0,
	baseline: 0,
	reverse: false,
	expansion: 0,
	lineWidth: null,
};
let pcbName = 'PCB';
export function setTextDocumentName(name) {
	pcbName = name;
}
export const lettering = e => ({ ...textDefaults, ...e.textStyle });
const textLengths = ['textHeight', 'textLineWidth', 'textExpansion', 'textAdvance', 'textBaseline'];
export function textParameterType(key) {
	return textLengths.includes(key) ? 'length' : ['textAngle', 'textCharAngle'].includes(key) ? 'angle' : null;
}
export function textEditorFields(d, e = {}) {
	const textUnit = e.textUnit || 'mm';
	const style = lettering(e);
	const length = value => String(value / units[textUnit]);
	return {
		...Object.fromEntries(Object.entries(style).map(([name, value]) => [`text${name[0].toUpperCase()}${name.slice(1)}`, value])),
		text: e.text || '',
		textHeight: length(e.height ?? 1),
		textUnit,
		textAngle: String(e.rotation || 0),
		textMirror: !!e.flipped,
		textCharAngle: style.charAngle * 180 / Math.PI,
		textLineWidth: style.lineWidth === null ? '' : length(style.lineWidth),
		textExpansion: length(style.expansion),
		textAdvance: length(style.advance),
		textBaseline: length(style.baseline),
		textProperties: d.textProperties || '',
	};
}
function percent(value, min, max, name) {
	const n = Number(value);
	if (String(value).trim() === '' || !Number.isFinite(n) || n < min || n > max)
		throw new Error(`${name}须在 ${min}% 至 ${max}% 内`);
	return n;
}
export function textFromFields(values) {
	const text = String(values.text || '').trim();
	const textUnit = values.textUnit === 'mil' ? 'mil' : 'mm';
	const read = (key, defaultValue) => {
		const type = textParameterType(key);
		const value = numberInput(values[key] || defaultValue, textUnit, type === 'angle');
		return values.entered?.[key] ? applySketchPrecision(value, textUnit, type, values.precision) : value;
	};
	const height = read('textHeight');
	const rotation = read('textAngle', '0');
	if (!text || !(height > 0))
		throw new Error('请输入文本内容和大于零的字高');
	if (text.length > 2048)
		throw new Error('草图文字最多支持 2048 个字符');
	const data = { text, height, rotation: Math.atan2(Math.sin(rotation), Math.cos(rotation)) * 180 / Math.PI, textUnit };
	if (!values.textMode)
		return data;
	const mode = values.textMode === 'outline' ? 'outline' : 'native';
	let align = Number(values.textAlign);
	if (!textAlignments.some(([key]) => key === align))
		align = 3;
	const textStyle = { mode, align, linked: !!values.textLinked };
	if (mode === 'native') {
		const lineWidth = String(values.textLineWidth ?? '').trim();
		const expansion = read('textExpansion', '0');
		Object.assign(textStyle, {
			font: String(values.textFont || 'default').trim() || 'default',
			lineWidth: lineWidth ? read('textLineWidth') : null,
			reverse: !!values.textReverse,
			expansion,
		});
		if (lineWidth && !(textStyle.lineWidth > 0))
			throw new Error('线宽须大于零，也可以留空使用默认线宽');
	}
	else {
		Object.assign(textStyle, {
			face: values.textFace || 'builtin',
			width: percent(values.textWidth, 10, 500, '字宽比例'),
			spacing: percent(values.textSpacing, 10, 500, '字距比例'),
			lineSpacing: percent(values.textLineSpacing, 50, 500, '行距比例'),
			bold: !!values.textBold,
			italic: !!values.textItalic,
			charAngle: read('textCharAngle', '0'),
			flipY: !!values.textFlipY,
			rich: !!values.textRich,
			path: [...(values.textPath || [])],
			pathReverse: !!values.textPathReverse,
			justified: !!values.textJustified,
			advance: read('textAdvance', '0'),
			baseline: read('textBaseline', '0'),
		});
		if (textStyle.advance < 0)
			throw new Error('沿路径起始偏移须大于或等于零');
		if (textStyle.path.length && Number.isFinite(values.textPathStartAngle))
			textStyle.pathStartAngle = values.textPathStartAngle;
		if (textStyle.path.length && values.textPathOpposite)
			textStyle.pathOpposite = true;
	}
	return { ...data, flipped: !!values.textMirror, textStyle };
}
export function resolvedText(d, e) {
	if (!e.textStyle?.linked)
		return e.text;
	const properties = Object.fromEntries(String(d.textProperties || '').split(/\r?\n/).filter(line => line.includes('=')).map((line) => {
		const i = line.indexOf('=');
		return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
	}));
	Object.assign(properties, { PCB名称: pcbName, 草图名称: d.sheetName || '草图 1', 单位: d.unit });
	return e.text.replace(/\{\{([^{}\r\n]+)\}\}/g, (token, key) => Object.hasOwn(properties, key.trim()) ? properties[key.trim()] : token);
}
function richCharacters(text, style) {
	let bold = 0;
	let italic = 0;
	const angles = [style.charAngle];
	const parts = style.rich ? text.split(/(\[\/?[bi]\]|\[r=[+-]?(?:\d+(?:\.\d*)?|\.\d+)\]|\[\/r\])/gi) : [text];
	const result = [];
	for (const part of parts) {
		const tag = style.rich ? part.toLowerCase() : '';
		if (tag === '[b]' || tag === '[/b]') {
			bold = Math.max(0, bold + (tag === '[b]' ? 1 : -1));
		}
		else if (tag === '[i]' || tag === '[/i]') {
			italic = Math.max(0, italic + (tag === '[i]' ? 1 : -1));
		}
		else if (tag === '[/r]') {
			if (angles.length > 1)
				angles.pop();
		}
		else if (tag.startsWith('[r=') && tag.endsWith(']') && Number.isFinite(Number(tag.slice(3, -1)))) {
			angles.push(angles.at(-1) + Number(tag.slice(3, -1)) * Math.PI / 180);
		}
		else {
			result.push(...Array.from(part, ch => ({ ch, bold: style.bold || bold > 0, italic: style.italic || italic > 0, rotation: angles.at(-1) })));
		}
	}
	return result;
}
export function mirrorTextPath(d, style, direction) {
	// 翻转文字已经使取点距离反向。若镜像路径的参数顺序不变，要把路径也反向。
	const kind = d.entities[style.path[0]].kind;
	if (kind === 'circle')
		style.pathStartAngle = dir(direction(style.pathStartAngle || 0));
	if (kind === 'slot' || kind === 'parabola')
		style.pathOpposite = !style.pathOpposite;
	if (!['circle', 'slot', 'ellipse', 'polygon'].includes(kind))
		style.pathReverse = !style.pathReverse;
}
export function textPath(d, ids, backwards, style = {}) {
	const curves = ids.flatMap((id) => {
		const e = d.entities[id];
		if (!e || !e.p?.length || ['point', 'text'].includes(e.kind))
			throw new Error('文字路径已失效，请重新选择连续曲线');
		let pieces = curvePieces(d, e, 0.002);
		// 抛物线反射后参数区间反向。组链前恢复首段顺序，闭合路径才从同一个接缝起排。
		if (style.pathOpposite && id === ids[0] && e.kind === 'parabola')
			pieces = pieces.reverse().map(reverse);
		return pieces.map(p => ({ ...p, owner: id }));
	});
	const paths = chains(curves);
	if (paths.length !== 1)
		throw new Error('请选择一条连续的文字路径');
	// 直槽的默认起点在轴线左侧，镜像后对应右侧圆弧的起点。
	if (style.pathOpposite && d.entities[ids[0]].kind === 'slot')
		paths[0].unshift(paths[0].pop());
	const order = backwards ? paths[0].slice().reverse().map(reverse) : paths[0];
	const parts = [];
	let total = 0;
	for (const piece of order) {
		const first = piece.k === 'C' ? add(piece.c, polar(style.pathStartAngle || 0, piece.r)) : null;
		const p = first ? A(first, first, piece.c, backwards ? -TAU : TAU) : piece;
		const length = lengthOf(p);
		parts.push({ p, length, from: total });
		total += length;
	}
	return { parts, total };
}
function pathAt(path, distance) {
	const { parts } = path;
	const { p, length, from } = parts.find(s => distance <= s.from + s.length) || parts.at(-1);
	const t = Math.max(0, Math.min(1, (distance - from) / length));
	if (p.k === 'L')
		return { position: mix(p.a, p.b, t), angle: dir(sub(p.b, p.a)) };
	const ray = sub(p.a, p.c);
	const angle = dir(ray) + p.sw * t;
	return { position: add(p.c, polar(angle, Math.hypot(ray.x, ray.y))), angle: angle + Math.sign(p.sw) * Math.PI / 2 };
}
const rotate = (p, a) => xy(p.x * Math.cos(a) - p.y * Math.sin(a), p.x * Math.sin(a) + p.y * Math.cos(a));
function glyphContours(glyph, height) {
	const contours = [];
	let ring = [];
	let previous;
	const finish = () => {
		if (ring.length > 2) {
			if (ring.at(-1).x === ring[0].x && ring.at(-1).y === ring[0].y)
				ring.pop();
			if (ring.length > 2)
				contours.push(ring);
		}
		ring = [];
	};
	for (const c of glyph.getPath(0, 0, height).commands) {
		if (c.type === 'Z') {
			finish();
			continue;
		}
		const p = xy(c.x, -c.y);
		if (c.type === 'M') {
			finish();
			ring.push(p);
		}
		else if (c.type === 'L') {
			ring.push(p);
		}
		else {
			const controls = [previous, xy(c.x1, -c.y1)];
			if (c.type === 'C')
				controls.push(xy(c.x2, -c.y2));
			controls.push(p);
			const segments = [];
			flattenBezier(controls, 0.0005, segments);
			ring.push(...segments.map(line => line.b));
		}
		previous = p;
	}
	finish();
	return contours;
}
const outlinesCache = new WeakMap();
export function outlineText(d, group) {
	const e = group.e;
	const style = lettering(e);
	const text = resolvedText(d, e);
	if (!text.trim())
		throw new Error('文字内容为空');
	const row = [];
	const lines = [row];
	for (const ch of richCharacters(text, style)) {
		if (ch.ch === '\n') {
			lines.push([]);
			continue;
		}
		if (ch.ch !== '\r')
			lines.at(-1).push(ch);
	}
	const path = style.path.length ? textPath(d, style.path, style.pathReverse, style) : null;
	const anchor = d.points[e.p[0]];
	const mirror = !!e.flipped !== ['silkBottom', 'maskBottom'].includes(e.layer);
	const map = group.map || (p => p);
	const height = e.height;
	const globalAngle = (e.rotation || 0) * Math.PI / 180;
	const align = Math.floor((style.align - 1) / 3) / 2;
	const vert = ((style.align - 1) % 3) / 2;
	const polygons = [];
	for (const [index, chars] of lines.entries()) {
		let advance = 0;
		const glyphs = chars.map((item) => {
			const font = letterFont(style.face, item.bold);
			const glyph = font.charToGlyph(item.ch);
			if (glyph.index === 0 && item.ch.trim())
				throw new Error(`当前字体缺少字形「${item.ch}」`);
			const width = glyph.advanceWidth * height / font.unitsPerEm * style.width / 100;
			const word = { ...item, font, glyph, width, at: advance };
			advance += width * style.spacing / 100;
			return word;
		});
		const width = glyphs.length ? glyphs.at(-1).at + glyphs.at(-1).width : 0;
		const available = (path?.total ?? 0) - style.advance;
		if (path && width > available + 1e-7)
			throw new Error('文字长于路径，请减小字高、字宽或增加路径长度');
		const spread = path && style.justified && glyphs.length > 1 ? (available - width) / (glyphs.length - 1) : 0;
		const start = path ? style.advance + (spread ? 0 : Math.max(0, available - width) * align) : -width * align;
		const y = -(1 - vert) * height + (vert * (lines.length - 1) - index) * height * style.lineSpacing / 100 + style.baseline;
		for (const [i, item] of glyphs.entries()) {
			if (!item.ch.trim())
				continue;
			let cache = outlinesCache.get(item.glyph);
			if (!cache) {
				cache = new Map();
				outlinesCache.set(item.glyph, cache);
			}
			if (!cache.has(height)) {
				if (cache.size >= 4)
					cache.clear();
				cache.set(height, glyphContours(item.glyph, height));
			}
			const rings = cache.get(height);
			const distance = start + item.at + item.width / 2 + spread * i;
			const leg = path && pathAt(path, mirror ? path.total - distance : distance);
			const word = (point) => {
				const x = point.x * style.width / 100 + (item.italic ? point.y * 0.22 : 0) - item.width / 2;
				const glyph = rotate(xy(x, style.flipY ? -point.y : point.y), item.rotation);
				if (leg) {
					const direction = polar(leg.angle, 1);
					return map(add(add(leg.position, mul(perp(direction), y)), rotate(xy(mirror ? -glyph.x : glyph.x, glyph.y), leg.angle + globalAngle)));
				}
				const offset = xy(distance + glyph.x, y + glyph.y);
				return map(add(anchor, rotate(xy(mirror ? -offset.x : offset.x, offset.y), globalAngle)));
			};
			if (rings.length) {
				polygons.push(rings.map(ring => ring.map(word)));
				if (item.bold && style.face !== 'builtin') {
					const shift = xy(height * 0.025, 0);
					polygons.push(rings.map(ring => ring.map(p => word(add(p, shift)))));
				}
			}
		}
	}
	if (!polygons.length)
		throw new Error('文字没有可绘制的字形');
	return polygons;
}
