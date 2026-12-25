import { dimensionInputValue, dimensionSymbol, dimensionUnit, dimText, labelWidth, visibleDimensions } from './dimension-layout.js';
import {
	add,
	clamp,
	curvatureFrame,
	curvePieces,
	dist,
	dot,
	entityPoints,
	EPS,
	format,
	mix,
	mul,
	nearestPiece,
	nearLine,
	outlines,
	perp,
	polar,
	sub,
	unit,
	units,
	xy,
} from './geometry.js';
import { brightness, layerColor, layerRim } from './layer-colors.js';
import { textPlacement } from './pcb-layers.js';
import { canProject } from './sheets.js';
import { pictureCorners } from './sketch-picture.js';
import { markers, snapLabel } from './snaps.js';
import { angleGeometry, ctr, ends, measure, rad, radians } from './solver.js';
import { lettering, outlineText, resolvedText } from './text-layout.js';
import { loopInfo, pointInside } from './topology.js';

const screen = (q, v) => xy(v.ox + q.x * v.s, v.oy - q.y * v.s);
const world = (q, v) => xy((q.x - v.ox) / v.s, (v.oy - q.y) / v.s);
function svgLine(x1, y1, x2, y2, attrs = '') {
	return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${attrs}/>`;
}
const line = (a, b, attr = '') => svgLine(a.x, a.y, b.x, b.y, attr);
function label(p, s, col, size = 11, align = 'middle') {
	return `<text class="drawing-text" x="${p.x}" y="${p.y}" text-anchor="${align}" fill="${col}" stroke="none" font-size="${size}">${s}</text>`;
}
const escapeSvg = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[ch]);
function sketchText(d, group, v, color, attrs) {
	const t = textPlacement(d, group);
	const p = screen(t.a, v);
	const style = lettering(group.e);
	if (style.mode === 'outline') {
		try {
			const shapes = outlineText(d, group).map((rings) => {
				const path = rings.map(ring => `M${ring.map((pt) => {
					const q = screen(pt, v);
					return `${q.x.toFixed(3)} ${q.y.toFixed(3)}`;
				}).join('L')}Z`).join('');
				return `<path d="${path}" fill-rule="nonzero"/>`;
			}).join('');
			return `<g ${attrs} fill="${color}" stroke="none" data-lettering="outline">${shapes}</g>`;
		}
		catch (error) {
			return `<g ${attrs} data-lettering-error="${escapeSvg(error.message)}"><title>${escapeSvg(error.message)}</title>${label(p, escapeSvg(resolvedText(d, group.e)), 'var(--error)', 12, 'start')}</g>`;
		}
	}
	const height = t.height * v.s;
	const align = ['start', 'middle', 'end'][Math.floor((style.align - 1) / 3)];
	const dy = (2 - ((style.align - 1) % 3)) * height / 2;
	const value = resolvedText(d, group.e);
	const font = style.font !== 'default' ? `font-family="${escapeSvg(style.font)},monospace"` : 'font-family="monospace"';
	const stroke = style.lineWidth === null ? '' : `stroke="${color}" stroke-width="${style.lineWidth * v.s * 0.25}"`;
	const text = value.split(/\r?\n/).map((s, i) => `<tspan x="0" y="${dy + i * height * 1.2}">${escapeSvg(s)}</tspan>`).join('');
	const width = Math.max(...value.split(/\r?\n/).map(s => [...s].length)) * height * 0.65;
	const expansion = style.expansion * v.s;
	const back = style.reverse ? `<rect x="${(align === 'start' ? 0 : align === 'middle' ? -width / 2 : -width) - expansion}" y="${dy - height - expansion}" width="${Math.max(0, width + expansion * 2)}" height="${Math.max(0, height + expansion * 2)}" fill="${color}"/>` : '';
	return `<g ${attrs} transform="translate(${p.x} ${p.y}) rotate(${-t.angle}) scale(${t.mirror ? -1 : 1} 1)">${back}<text text-anchor="${align}" ${font} font-size="${height}" fill="${style.reverse ? 'var(--paper)' : color}" ${style.reverse ? '' : stroke}>${text}</text></g>`;
}
function axes(x, y, k, small) {
	const xCol = 'var(--axisX)';
	const yCol = 'var(--axisY)';
	const sw = small ? 1.4 : 1.8;
	return `<g pointer-events="none">${svgLine(x, y, x + k, y, `stroke="${xCol}" stroke-width="${sw}"`)}${svgLine(x, y, x, y - k, `stroke="${yCol}" stroke-width="${sw}"`)}
  <path d="M${x + k} ${y}l-6 -3v6z" fill="${xCol}"/><path d="M${x} ${y - k}l-3 6h6z" fill="${yCol}"/>
  ${label(xy(x + k + 4, y + 4), 'X', xCol, 12, 'start')}${label(xy(x, y - k - 4), 'Y', yCol, 12)}
  ${small ? `<rect x="${x - 2.3}" y="${y - 2.3}" width="4.6" height="4.6" fill="var(--paper)" stroke="${xCol}"/>` : `<circle cx="${x}" cy="${y}" r="3.2" fill="var(--paper)" stroke="${xCol}"/>${label(xy(x - 6, y + 14), 'O', xCol, 12, 'end')}`}</g>`;
}
function pathOf(parts, v) {
	let path = '';
	let prev = null;
	const coord = (q) => {
		const p = screen(q, v);
		return `${p.x} ${p.y}`;
	};
	for (const p of parts) {
		if (p.k === 'C') {
			const c = screen(p.c, v);
			const r = p.r * v.s;
			path += `M${c.x + r} ${c.y}a${r} ${r} 0 1 0 ${-2 * r} 0a${r} ${r} 0 1 0 ${2 * r} 0`;
			prev = null;
			continue;
		}
		if (!prev || dist(prev, p.a) > 1e-6)
			path += `M${coord(p.a)}`;
		if (p.k === 'L') {
			path += `L${coord(p.b)}`;
		}
		else {
			const r = dist(p.a, p.c) * v.s;
			path += `A${r} ${r} 0 ${Math.abs(p.sw) > Math.PI ? 1 : 0} ${p.sw < 0 ? 1 : 0} ${coord(p.b)}`;
		}
		prev = p.b;
	}
	return path;
}
const ellipseDimensions = ['semiMajor', 'semiMinor', 'major', 'minor'];
function limitEllipseDimensionOffset(v, ends, normal, want) {
	let min = -Infinity;
	let max = Infinity;
	const limits = [['x', v.w, normal.x * v.s], ['y', v.h, -normal.y * v.s]];
	for (const point of ends.map(p => screen(p, v))) {
		for (const [axis, size, scale] of limits) {
			if (Math.abs(scale) < 1e-7)
				continue;
			const a = (18 - point[axis]) / scale;
			const b = (size - 18 - point[axis]) / scale;
			min = Math.max(min, Math.min(a, b));
			max = Math.min(max, Math.max(a, b));
		}
	}
	return min <= max ? clamp(want, min, max) : want;
}
const radialStyles = {
	radius: [['', '引至圆心'], ['leader', '单引线']],
	diameter: [['', '双箭头'], ['leader', '单箭头'], ['linear', '线性标注']],
};
function radialDimension(part, anchor, v, h, type, style, arrow) {
	const S = q => screen(q, v);
	const tip = nearestPiece(part, anchor);
	const start = `marker-start="url(#${arrow})"`;
	const both = `${start} marker-end="url(#${arrow})"`;
	if (style === 'leader')
		return line(S(tip), h, start);
	const { c } = part;
	const r = part.r ?? dist(c, part.a);
	if (type === 'diameter' && style === 'linear') {
		const a = world(h, v);
		const upright = Math.abs(a.x - c.x) > Math.abs(a.y - c.y);
		const direction = upright ? xy(0, r) : xy(r, 0);
		const lo = sub(c, direction);
		const hi = add(c, direction);
		const project = p => upright ? xy(a.x, p.y) : xy(p.x, a.y);
		return line(S(lo), S(project(lo))) + line(S(hi), S(project(hi))) + line(S(project(lo)), S(project(hi)), both);
	}
	const end = type === 'radius' ? c : sub(c, sub(tip, c));
	const base = line(S(tip), S(end), type === 'radius' ? start : both);
	const join = nearLine(world(h, v), tip, end);
	return base + (dist(S(join), h) > 1.5 ? line(S(join), h) : '');
}
function dimensionSVG(d, c, v, selected, decimals, fit = false) {
	const { type, refs } = c;
	let { anchor } = c;
	if (!anchor || c.dangling)
		return '';
	let h = screen(anchor, v);
	const [a, b] = refs;
	const pts = ends(d, a);
	const u = pts[0];
	const w = b ? ctr(d, b) : pts[1];
	const S = q => screen(q, v);
	const color = selected ? 'var(--sel)' : 'var(--dim)';
	const arrow = selected ? 'mark-selected' : 'mark';
	const sym = `marker-start="url(#${arrow})" marker-end="url(#${arrow})"`;
	const text = dimText(d, c, decimals);
	const width = labelWidth(text);
	// 缩放视图或调整侧栏后，已保存的标注位置可能落在视口外。
	// 仅将当前关注的标注移回可视区域，保留模型中的标注位置。
	if (fit && c.autoDefined && ends(d, b || a).some((point) => {
		const p = S(point);
		return p.x >= 0 && p.x <= v.w && p.y >= 0 && p.y <= v.h;
	})) {
		h = xy(clamp(h.x, width / 2 + 3, Math.max(width / 2 + 3, v.w - width / 2 - 3)), clamp(h.y, 18, Math.max(18, v.h - 4)));
		if (type === 'hdist' || type === 'vdist')
			anchor = world(h, v);
	}
	let body = '';
	if (radialStyles[type]) {
		if (h.x > -width / 2 && h.x < v.w + width / 2 && h.y > -4 && h.y < v.h + 15)
			h = xy(clamp(h.x, width / 2 + 3, Math.max(width / 2 + 3, v.w - width / 2 - 3)), clamp(h.y, 18, Math.max(18, v.h - 4)));
		const [part] = curvePieces(d, d.entities[a]);
		body = radialDimension(part, anchor, v, h, type, c.radialStyle, arrow);
	}
	else if (ellipseDimensions.includes(type)) {
		const major = sub(pts[1], u);
		const dirMajor = unit(major);
		const full = type === 'major' || type === 'minor';
		const along = type === 'major' || type === 'semiMajor' ? major : mul(perp(dirMajor), rad(d, a));
		const axis = unit(along);
		const normal = perp(axis);
		const delta = sub(anchor, u);
		const side = Math.sign(dot(delta, axis)) || 1;
		const p = full ? sub(u, along) : u;
		const q = add(u, mul(along, full ? 1 : side));
		const offset = mul(normal, limitEllipseDimensionOffset(v, [p, q], normal, dot(delta, normal)));
		const p2 = add(p, offset);
		const q2 = add(q, offset);
		body = line(S(p), S(p2)) + line(S(q), S(q2)) + line(S(p2), S(q2), sym);
		const middle = add(p2, mul(sub(q2, p2), 0.5));
		h = S(middle);
		h = xy(clamp(h.x, width / 2 + 3, Math.max(width / 2 + 3, v.w - width / 2 - 3)), clamp(h.y, 18, Math.max(18, v.h - 4)));
	}
	else if (['arcLength', 'width', 'conicRho', 'pathLength'].includes(type)) {
		const ed = refs.flatMap(id => curvePieces(d, d.entities[id]));
		const tip
			= ed.map(p => nearestPiece(p, anchor)).sort((p, q) => dist(p, anchor) - dist(q, anchor))[0] || u;
		body = line(S(tip), h, `marker-start="url(#${arrow})"`);
	}
	else if (type === 'orientation' && c.groupDriver && Math.abs(measure(d, c)) < EPS) {
		// 扫角为零时没有圆弧。将引线指向构造半径，
		// 避开两个箭头会重叠的原点。
		body = line(S(mix(u, w, 0.45)), h, `marker-start="url(#${arrow})"`);
	}
	else if (radians(type)) {
		const { vertex = u, start: ang1, sweep: sw } = angleGeometry(d, refs, c.rays);
		const radius = Math.max(6 / v.s, dist(vertex, anchor));
		// 自动生成的方向标注可能离顶点较远。
		// 角度圆弧保持在顶点附近，避免随标注距离增大。
		const r = c.autoDefined && type === 'orientation' ? Math.min(radius, 36 / v.s) : radius;
		const p = add(vertex, polar(ang1, r));
		const q = add(vertex, polar(ang1 + sw, r));
		const bisector = S(add(vertex, polar(ang1 + sw / 2, r)));
		if (c.rays)
			h = bisector;
		body
			= `${line(S(vertex), S(p))
			+ line(S(vertex), S(q))
			}<path d="${pathOf([{ k: 'A', a: p, b: q, c: vertex, sw }], v)}" ${sym}/>`;
		if (c.autoDefined && dist(bisector, h) > 1.5)
			body += line(bisector, h);
	}
	else {
		let a0 = u;
		let b0 = w;
		if (type === 'gap' || type === 'doubleGap' || type === 'lineGap') {
			const ps = ends(d, b);
			b0 = nearLine(u, ...ps, false);
			if (type === 'doubleGap')
				b0 = sub(mul(b0, 2), u);
		}
		if (type === 'nearGap' || type === 'farGap') {
			const n = unit(sub(w, u));
			const k = type === 'nearGap' ? 1 : -1;
			a0 = add(u, mul(n, k * rad(d, a)));
			b0 = sub(w, mul(n, k * rad(d, b)));
		}
		let p, q;
		if (type === 'hdist') {
			p = xy(a0.x, anchor.y);
			q = xy(b0.x, anchor.y);
		}
		else if (type === 'vdist') {
			p = xy(anchor.x, a0.y);
			q = xy(anchor.x, b0.y);
		}
		else {
			const n = perp(unit(sub(b0, a0)));
			const off = mul(n, dot(sub(anchor, a0), n));
			p = add(a0, off);
			q = add(b0, off);
		}
		body = line(S(a0), S(p)) + line(S(b0), S(q)) + line(S(p), S(q), sym);
		if (c.autoDefined) {
			const onLine = nearLine(h, S(p), S(q));
			if (dist(onLine, h) > 1.5)
				body += line(onLine, h);
		}
	}
	return `<g data-dim="${c.id || ''}" fill="none" stroke="${color}" stroke-width="1">${body}<rect class="dimension-label" data-dim="${c.id || ''}" x="${h.x - width / 2}" y="${h.y - 17}" width="${width}" height="19" stroke="none" fill="var(--paper)"/>${label(xy(h.x, h.y - 3), text, color, 14)}</g>`;
}
// 参考层保留不同的线型，顶底层重合时也能分辨。
const pcbDashes = {
	silkTop: 'none',
	silkBottom: '6 3',
	maskTop: '3 2',
	maskBottom: '2 3',
	cutout: '9 3',
	keepoutTop: '8 3',
	keepoutBottom: '4 3',
	keepout: '6 2 1 2',
};

// 浅色纸面上的白色丝印等情况只加衬边，保留用户选定的原色。
function scenePalette(prefs) {
	const paper = brightness(prefs.colors?.[prefs.theme]?.paper || (prefs.theme === 'dark' ? '#30353b' : '#f0f1f2'));
	const cache = new Map();
	return (layer = 'board') => {
		if (!cache.has(layer)) {
			const color = layerColor(layer, prefs);
			cache.set(layer, { color, rim: layerRim(color, paper) });
		}
		return cache.get(layer);
	};
}

function textRim(rim, under = false) {
	const contrast = rim ? `drop-shadow(0 0 1px ${rim}) drop-shadow(0 0 .5px ${rim})` : '';
	const state = under ? 'drop-shadow(0 0 1.5px var(--under))' : '';
	return contrast || state ? ` filter="${[contrast, state].filter(Boolean).join(' ')}"` : '';
}
function pathRim(path, rim, dash = 'none') {
	return path && rim ? `<path d="${path}" fill="none" stroke="${rim}" stroke-opacity=".75" stroke-width="3.5" stroke-dasharray="${dash}" pointer-events="none"/>` : '';
}

function referenceSVG(key, { sheet, group }, v, selected, selectable, centers, paint) {
	const { e, map, pieces } = group;
	const pcbColor = paint?.color;
	const rim = !selected && paint?.rim;
	const attrs = selectable && (canProject(group) || (pcbColor && e.kind === 'text')) ? `data-reference="${escapeSvg(key)}"` : 'pointer-events="none"';
	const pcb = pcbColor ? `data-pcb-reference="${escapeSvg(e.id)}" data-pcb-layer="${e.layer}" style="--guide:${pcbColor}"` : '';
	if (e.kind === 'text') {
		if (pcbColor)
			return sketchText(sheet, group, v, selected ? 'var(--sel)' : pcbColor, `${pcb} ${attrs}${textRim(rim)} opacity="${selected ? 1 : 0.78}"`);
		return sketchText(sheet, group, v, 'var(--guide)', 'class="sheet-reference" pointer-events="none"');
	}
	const path = pathOf(pieces, v);
	const classes = `sheet-reference${selected ? ' picked' : ''}`;
	const hit = path && selectable ? `<path d="${path}" fill="none" stroke="transparent" stroke-width="12"/>` : '';
	const dash = pcbDashes[e.layer] || 'none';
	const edge = pcbColor && !selected ? `stroke-width="1.25" stroke-dasharray="${dash}"` : 'class="reference-edge"';
	let body = path ? `${pathRim(path, rim, dash)}<path d="${path}" fill="none" ${edge}/>` : '';
	if (e.kind === 'point' || (centers && ['circle', 'arc', 'ellipse', 'ellipseArc', 'arcslot'].includes(e.kind))) {
		const p = sheet.points[e.p[0]];
		const c = screen(map ? map(p) : p, v);
		body += e.kind === 'point'
			? `<circle cx="${c.x}" cy="${c.y}" r="4" fill="var(--paper)" class="reference-edge"/>`
			: `<path d="M${c.x - 5} ${c.y}h10m-5-5v10" fill="none" stroke-width="1" pointer-events="none"/>`;
	}
	return `<g class="${classes}" ${attrs} ${pcb}>${hit}${body}</g>`;
}
function pictureHandles(v, { pic, calibration }) {
	const corners = pictureCorners(pic).map(p => screen(p, v));
	const path = `M${corners.map(p => `${p.x} ${p.y}`).join('L')}Z`;
	const edge = `<path d="${path}" stroke="var(--sel)" stroke-width="1.5" fill="transparent"`;
	if (calibration) {
		const [a, b] = calibration.map(p => screen(p, v));
		let markers = a && b ? line(a, b, 'stroke="var(--sel)" stroke-width="1.5" stroke-dasharray="5 3"') : '';
		for (const [i, p] of [a, b].entries()) {
			if (!p)
				continue;
			markers += `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--sel)" stroke="var(--shell)" stroke-width="1.5"/>
				<circle cx="${p.x + 12}" cy="${p.y - 13}" r="9" fill="var(--shell)" stroke="var(--sel)"/>${label(xy(p.x + 12, p.y - 9), i + 1, 'var(--ink)')}`;
		}
		return `<g pointer-events="none">${edge} stroke-dasharray="5 3"/>${markers}</g>`;
	}
	const handles = corners.map((p, i) => {
		const q = corners[(i + 2) % 4];
		const cursor = (q.x - p.x) * (q.y - p.y) > 0 ? 'nwse-resize' : 'nesw-resize';
		return `<g data-picture-handle="${i}" transform="translate(${p.x} ${p.y})" cursor="${cursor}">
			<rect x="-7" y="-7" width="14" height="14" fill="transparent"/>
			<rect x="-4" y="-4" width="8" height="8" fill="var(--shell)" stroke="var(--sel)" stroke-width="1.5"/>
		</g>`;
	});
	return `${edge} data-picture-handle="move" cursor="move"/>${handles.join('')}`;
}

function transformGuide(v, { center, op, angle, factor, picking }) {
	const p = screen(center, v);
	const rotating = op === 'rotate';
	const r = rotating ? 64 : clamp(factor * 56, 26, 158);
	const theta = rotating ? -angle * Math.PI / 180 : (p.y < v.h / 2 ? 1 : -1) * (p.x < v.w / 2 ? 1 : 3) * Math.PI / 4;
	const h = add(p, polar(theta, r));
	const path = rotating && angle % 360
		? `<path d="M${p.x + r} ${p.y} A${r} ${r} 0 ${Math.abs(angle % 360) > 180 ? 1 : 0} ${angle > 0 ? 0 : 1} ${h.x} ${h.y}"/>`
		: '';
	const knob = rotating ? '<circle r="5"/>' : '<rect x="-5" y="-5" width="10" height="10" rx="1"/>';
	return `<g stroke="var(--sel)" fill="none" stroke-width="1.4" pointer-events="none">
		${path}${line(p, h, 'stroke-dasharray="4 3"')}
		<circle cx="${p.x}" cy="${p.y}" r="5" fill="var(--paper)"/>
		<path d="M${p.x - 8} ${p.y}h16 M${p.x} ${p.y - 8}v16"/>
		<g data-transform-handle="${op}" transform="translate(${h.x} ${h.y})" pointer-events="${picking ? 'none' : 'all'}" cursor="grab" fill="var(--sel)" stroke="var(--paper)">
			<title>${rotating ? '拖动旋转，Shift 按 15° 步进' : '拖动缩放，Shift 按 0.1 步进'}</title>
			<circle r="10" fill="transparent" stroke="none"/>${knob}
		</g></g>`;
}

function drawScene(canvas, v, d, prefs, ctx) {
	const { w, h, s, ox, oy } = v;
	const chosen = ctx.selection;
	const unitStep = units[d.unit];
	const rough = 10 / (s * unitStep);
	const scale = 10 ** Math.floor(Math.log10(rough));
	const tick = [1, 2, 5, 10].find(n => n * scale >= rough) * scale * unitStep;
	const g = tick * s;
	const arrows = [['mark', '--dim'], ['mark-selected', '--sel']].map(([id, color]) =>
		`<marker id="${id}" viewBox="0 0 7 6" refX="7" refY="3" markerWidth="7" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L7 3 0 6z" fill="var(${color})"/></marker>`).join('');
	let svg = `<defs><pattern id="g1" x="${ox}" y="${oy}" width="${g}" height="${g}" patternUnits="userSpaceOnUse"><path d="M0 ${g}V0H${g}" fill="none" stroke="var(--fine)"/></pattern><pattern id="g5" x="${ox}" y="${oy}" width="${g * 5}" height="${g * 5}" patternUnits="userSpaceOnUse"><path d="M0 ${g * 5}V0H${g * 5}" fill="none" stroke="var(--major)"/></pattern>${arrows}</defs>`;
	if (prefs.grid) {
		svg
			+= '<rect width="100%" height="100%" fill="url(#g1)"/><rect width="100%" height="100%" fill="url(#g5)"/>';
	}
	svg
		+= svgLine(0, oy, w, oy, 'stroke="var(--axisX)" opacity=".21"')
			+ svgLine(ox, 0, ox, h, 'stroke="var(--axisY)" opacity=".21"');
	for (const pic of d.pictures || []) {
		if (pic.visible === false || !/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(pic.data))
			continue;
		const p = screen(pic, v);
		const height = pic.width * pic.ratio * s;
		svg += `<image data-sketch-picture="${pic.id}" href="${pic.data}" x="${p.x}" y="${p.y - height}" width="${pic.width * s}" height="${height}" opacity="${pic.opacity}" transform="rotate(${-pic.angle * 180 / Math.PI} ${p.x} ${p.y})" pointer-events="none"/>`;
	}
	const rings = (ctx.contours || []).flatMap((parts) => {
		try {
			return [loopInfo(parts)];
		}
		catch {
			return [];
		}
	});
	for (const ring of rings) {
		const parents = rings.filter(r => r !== ring && Math.abs(r.area) > Math.abs(ring.area) && pointInside(ring.probe, r.segments));
		const inside = rings.filter(r => r !== ring && Math.abs(r.area) < Math.abs(ring.area) && pointInside(r.probe, ring.segments));
		const holes = inside.filter(r => !inside.some(q => q !== r && Math.abs(q.area) > Math.abs(r.area) && pointInside(r.probe, q.segments)));
		const owner = [...new Set(ring.segments.map(p => p.owner))];
		const path = [ring, ...holes].map(r => pathOf(r.segments, v)).join(' ');
		svg += `<path data-contour="${owner.join(' ')}" d="${path}" fill="var(--sel)" fill-opacity="${owner.every(id => chosen.includes(id)) ? 0.27 : parents.length % 2 ? 0.055 : 0.11}" fill-rule="evenodd"/>`;
	}
	let overlay = '';
	let pcbOverlay = '';
	const paintFor = scenePalette(prefs);
	for (const [key, ref] of ctx.sheetReferences || []) {
		const selected = ctx.referenceSelection?.includes(key);
		if (ref.pcb || ref.sheet === ctx.pcbReference) {
			const paint = paintFor(ref.group.e.layer);
			if (paint.color)
				pcbOverlay += referenceSVG(key, ref, v, selected, ctx.selectReferences, prefs.centers, paint);
		}
		else {
			overlay += referenceSVG(key, ref, v, selected, ctx.selectReferences, prefs.centers);
		}
	}
	if (ctx.pcbReference && !pcbOverlay) {
		for (const group of outlines(ctx.pcbReference, true)) {
			const paint = paintFor(group.e.layer);
			if (paint.color)
				pcbOverlay += referenceSVG('', { sheet: ctx.pcbReference, group }, v, false, false, prefs.centers, paint);
		}
	}
	overlay = pcbOverlay + overlay;
	if (!ctx.selectReferences)
		svg += overlay;
	const groups = outlines(d, true, Math.max(0.002, 0.2 / s));
	if (ctx.previous && ctx.previous !== d) {
		const old = outlines(ctx.previous, true, Math.max(0.002, 0.2 / s));
		for (const { pieces } of old)
			svg += `<path d="${pathOf(pieces, v)}" fill="none" stroke="var(--muted)" stroke-width="1.3" stroke-dasharray="5 4" pointer-events="none"/>`;
	}
	for (const group of groups) {
		const { id, e, pieces } = group;
		const hover = ctx.dimensionHover === id || ctx.dimensionHoverOwner === id;
		const measured = ctx.dimensionSources?.has(id);
		const high = hover || (chosen.includes(id) && !measured);
		const paint = paintFor(e.layer);
		const base = ctx.overDefined.has(id) || e.p.some(p => ctx.overDefined.has(p))
			? 'var(--over)'
			: paint.color || 'var(--edge)';
		const col = ctx.conflicts?.includes(id) || e.p.some(p => ctx.conflicts?.includes(p))
			? 'var(--error)'
			: measured ? 'var(--dim-source)' : high ? 'var(--sel)' : e.construction ? 'var(--guide)' : base;
		const path = pathOf(pieces, v);
		const rim = col === paint.color && paint.rim;
		// 欠定义只加外沿，保留实际图层色和低对比度图层的衬边。
		const under = prefs.showDefinitionColors && col === paint.color
			&& !ctx.fullyDefined.has(id) && !(group.key && ctx.fullyDefined.has(e.id));
		if (e.kind === 'text')
			svg += sketchText(d, group, v, col, `data-hit="${id}"${textRim(rim, under)}`);
		if (e.kind === 'point') {
			let q = d.points[e.p[0]];
			if (group.map)
				q = group.map(q);
			const p = screen(q, v);
			svg += `<circle data-hit="${id}" cx="${p.x}" cy="${p.y}" r="3.3" fill="var(--paper)" stroke="${col}"${textRim(rim, under)}/>`;
		}
		if (under && path)
			svg += `<path d="${path}" fill="none" stroke="var(--under)" stroke-width="5" stroke-opacity=".35" pointer-events="none"/>`;
		if (path)
			svg += `<g data-hit="${id}"${group.key ? ` data-instance="${group.key}"` : ''}${hover || measured ? ` data-dimension-target="${hover ? 'hover' : 'picked'}"` : ''}><path d="${path}" fill="none" stroke="transparent" stroke-width="12"/>${pathRim(path, rim)}<path d="${path}" stroke-width="${high ? 2.4 : 1.9}" fill="none" stroke="${col}" ${measured ? 'stroke-dasharray="5 3"' : e.construction ? 'stroke-dasharray="8 3 2 3"' : ''}/></g>`;
		if (id === ctx.mirrorAxis && e.kind === 'line') {
			const [a, b] = e.p.map(pid => screen(d.points[pid], v));
			svg += line(a, b, 'data-mirror-axis stroke="var(--sel)" stroke-dasharray="5 3" pointer-events="none"');
			for (const p of [a, b])
				svg += `<path d="M${p.x - 6} ${p.y + 3}l3 -6m4 0 3 6" stroke="var(--sel)" fill="none" pointer-events="none"/>`;
		}
		if (e.comb && !group.key) {
			const frame = curvatureFrame(d, e);
			if (frame) {
				const tips = [];
				let teeth = '';
				const count = clamp(Math.round(e.comb.density), 8, 160);
				for (let i = 0; i <= count; i++) {
					const { p, v: tangent, curv } = frame(i / count);
					const q = screen(p, v);
					const tip = screen(add(p, mul(perp(tangent), clamp(curv * e.comb.scale, -140, 140) / s)), v);
					teeth += `M${q.x} ${q.y}L${tip.x} ${tip.y}`;
					tips.push(`${tip.x},${tip.y}`);
				}
				svg += `<g data-curvature-comb="${id}" pointer-events="none" fill="none" stroke="var(--dim)"><path d="${teeth}" opacity=".56"/><polyline points="${tips.join(' ')}" stroke-width="1.25"/></g>`;
			}
		}
		if (prefs.centers && ['circle', 'arc', 'ellipse', 'arcslot'].includes(e.kind)) {
			let loc = d.points[e.p[0]];
			if (group.map)
				loc = group.map(loc);
			const c = screen(loc, v);
			svg += `<path data-center-for="${id}" d="M${c.x - 6} ${c.y}h12M${c.x} ${c.y - 6}v12" fill="none" stroke="var(--guide)" stroke-width=".8" pointer-events="none"/>`;
		}
		if ((e.kind === 'ellipse' || e.kind === 'ellipseArc') && !group.key && (high || measured)) {
			const center = d.points[e.p[0]];
			const major = sub(d.points[e.p[1]], center);
			const minor = mul(perp(unit(major)), e.r);
			const guide = 'stroke="var(--guide)" stroke-dasharray="4 3" pointer-events="none"';
			for (const p of [major, minor])
				svg += line(screen(sub(center, p), v), screen(add(center, p), v), guide);
		}
		if (e.kind === 'spline' && high && !group.key) {
			for (const [index, pid] of Object.entries(e.handles || {})) {
				svg += line(
					screen(d.points[e.p[index]], v),
					screen(d.points[pid], v),
					'stroke="var(--guide)" stroke-dasharray="3 3"',
				);
			}
			const ps = e.p.map(id => screen(d.points[id], v));
			if (e.style === 'through' && (e.handles || e.curvatures)) {
				const frame = curvatureFrame(d, e);
				for (const end of [0, 1]) {
					const { p, v: tangent, curv } = frame(end);
					const normal = perp(tangent);
					const offset = 18 + clamp(curv * 110, -110, 110);
					const a = screen(p, v);
					const b = screen(add(p, mul(normal, offset / s)), v);
					svg += line(a, b, 'stroke="var(--dim)" stroke-dasharray="3 3" pointer-events="none"');
					svg += `<circle data-curvature-handle="${id}:${end}" cx="${b.x}" cy="${b.y}" r="4.5" fill="var(--paper)" stroke="var(--dim)"/>`;
				}
			}
			if (e.style === 'control') {
				svg
					+= `<polyline points="${
						ps.map(q => `${q.x},${q.y}`).join(' ')
					}" fill="none" stroke="var(--guide)" stroke-dasharray="3 4"/>`;
			}
		}
	}
	if (ctx.selectReferences)
		svg += overlay;
	if (ctx.issueAt) {
		const q = screen(ctx.issueAt, v);
		svg += `<g data-contour-issue="" transform="translate(${q.x} ${q.y})" fill="none" stroke="var(--error)" stroke-width="2" pointer-events="none">
			<circle r="11" stroke="white" stroke-width="4"/><circle r="11"/>
			<path d="M-17 0h9M8 0h9M0 -17v9M0 8v9"/><circle r="2" fill="var(--error)" stroke="white" stroke-width="1"/>
		</g>`;
	}
	svg += axes(ox, oy, 29, false);
	const visible = new Set([
		'O',
		...(d.points[ctx.dimensionHover] ? [ctx.dimensionHover] : []),
		...chosen.filter(id => d.points[id]),
		...Object.values(d.entities)
			.filter(e => chosen.includes(e.id) || e.kind === 'point')
			.flatMap(entityPoints),
	]);
	for (const id of visible) {
		const q = screen(d.points[id], v);
		const hover = ctx.dimensionHover === id;
		const measured = ctx.dimensionSources?.has(id);
		const fill = measured ? 'var(--dim-source)' : chosen.includes(id) || hover ? 'var(--sel)' : 'var(--paper)';
		const stroke = measured ? 'var(--dim-source)' : hover ? 'var(--sel)' : ctx.conflicts?.includes(id) ? 'var(--error)' : ctx.overDefined.has(id) ? 'var(--over)' : ctx.fullyDefined.has(id) ? 'var(--edge)' : 'var(--sel)';
		svg += `<circle data-hit="${id}"${hover || measured ? ` data-dimension-target="${hover ? 'hover' : 'picked'}"` : ''} cx="${q.x}" cy="${q.y}" r="3.5" fill="${fill}" stroke="${stroke}"/>`;
	}
	if (ctx.motion) {
		for (const { id, dof, direction } of ctx.motion) {
			if (!dof || !d.points[id])
				continue;
			const q = screen(d.points[id], v);
			svg += '<g data-motion="true" pointer-events="none" stroke="var(--sel)" stroke-width="1.3" fill="none">';
			for (const { x, y } of direction ? [direction] : [xy(1, 0), xy(0, 1)]) {
				for (const sign of [-1, 1])
					svg += svgLine(q.x + 6 * sign * x, q.y - 6 * sign * y, q.x + 20 * sign * x, q.y - 20 * sign * y, 'marker-end="url(#mark-selected)"');
			}
			svg += '</g>';
		}
	}
	if (prefs.dimensions) {
		const visible = visibleDimensions(d, prefs.dimensionMode, chosen);
		const focus = visible.length <= 8 && prefs.dimensionMode !== 'all';
		for (const c of visible)
			svg += dimensionSVG(d, c, v, chosen.includes(c.id), prefs.dimensionDecimals, focus || chosen.includes(c.id));
	}
	if (ctx.tempDim)
		svg += `<g pointer-events="none">${dimensionSVG(d, ctx.tempDim, v, true, prefs.dimensionDecimals)}</g>`;
	if (ctx.trim?.length)
		svg += `<path d="${pathOf(ctx.trim, v)}" fill="none" stroke="var(--trim)" stroke-width="3.4" stroke-linecap="round" pointer-events="none"/>`;
	if (ctx.trail?.length > 1) {
		svg += `<polyline points="${ctx.trail.map((pt) => {
			const s = screen(pt, v);
			return `${s.x},${s.y}`;
		}).join(' ')}" fill="none" stroke="var(--sel)" stroke-width="1.5" stroke-dasharray="3 2" pointer-events="none"/>`;
	}
	if (ctx.ink?.length > 1) {
		const coordinates = ctx.ink.map(p => screen(p, v)).map(p => `${p.x},${p.y}`).join(' ');
		svg += `<polyline data-ink-preview points="${coordinates}" fill="none" stroke="var(--sel)" stroke-width="1.8" pointer-events="none"/>`;
	}
	if (ctx.snap?.guides?.length) {
		const stop = screen(ctx.snap, v);
		const attrs = 'stroke="var(--sel)" stroke-width="1" stroke-dasharray="5 4"';
		for (const { axis, anchor } of ctx.snap.guides) {
			const source = screen(anchor, v);
			const horizontal = axis === 'horizontal';
			const along = horizontal ? 'x' : 'y';
			const extent = horizontal ? w : h;
			const left = anchor.world ? 0 : Math.max(0, Math.min(source[along], stop[along]) - 15);
			const right = anchor.world ? extent : Math.min(extent, Math.max(source[along], stop[along]) + 15);
			const guide = horizontal ? svgLine(left, source.y, right, source.y, attrs) : svgLine(source.x, left, source.x, right, attrs);
			const cross = horizontal ? svgLine(source.x, source.y - 14, source.x, source.y + 14, attrs) : svgLine(source.x - 14, source.y, source.x + 14, source.y, attrs);
			svg += `<g data-snap-guide="${axis}" pointer-events="none">${guide}${cross}<path d="${markers[anchor.snapType][1]}" transform="translate(${source.x} ${source.y})" stroke="var(--sel)" fill="none"/></g>`;
		}
	}
	if (ctx.clipboard) {
		const { doc, delta, target } = ctx.clipboard;
		const moved = { ...v, ox: ox + delta.x * s, oy: oy - delta.y * s };
		svg += '<g data-clipboard-preview pointer-events="none" opacity=".83">';
		if (doc) {
			for (const group of outlines(doc, true, Math.max(0.002, 0.2 / s))) {
				if (group.e.kind === 'text') {
					svg += sketchText(doc, group, moved, 'var(--sel)', '');
				}
				else if (group.e.kind === 'point') {
					const point = doc.points[group.e.p[0]];
					const p = screen(group.map ? group.map(point) : point, moved);
					svg += `<circle cx="${p.x}" cy="${p.y}" r="3.3" fill="var(--sel)"/>`;
				}
				else {
					svg += `<path d="${pathOf(group.pieces, moved)}" fill="none" stroke="var(--sel)" stroke-width="1.7" stroke-dasharray="6 3"/>`;
				}
			}
		}
		if (!ctx.snap) {
			const p = screen(target, v);
			svg += `<path d="M${p.x - 7} ${p.y}h14 M${p.x} ${p.y - 7}v14" stroke="var(--sel)" stroke-width="1.5"/>`;
		}
		svg += '</g>';
	}
	if (ctx.preview?.length)
		svg += `<path d="${pathOf(ctx.preview, v)}" stroke="var(--sel)" stroke-width="1.5" stroke-dasharray="6 3" fill="none" pointer-events="none"/>`;
	if (ctx.previewText) {
		const { doc, ids } = ctx.previewText;
		for (const id of ids)
			svg += sketchText(doc, { e: doc.entities[id] }, v, 'var(--sel)', 'data-text-preview opacity=".65" pointer-events="none"');
	}
	if (ctx.transform) {
		for (const group of ctx.transform.texts)
			svg += sketchText(ctx.transform.doc, group, v, 'var(--sel)', 'data-text-preview opacity=".7" pointer-events="none"');
		svg += transformGuide(v, ctx.transform);
	}
	for (const q of [...ctx.picks, ...(ctx.previewPoints || [])]) {
		const m = screen(q, v);
		svg += `<circle cx="${m.x}" cy="${m.y}" r="2.8" fill="var(--sel)" pointer-events="none"/>`;
	}
	if (ctx.snap) {
		const p = screen(ctx.snap, v);
		const snap = ctx.snap;
		const caption = escapeSvg(snapLabel(snap)) + (snap.candidateCount > 1 ? `  ${snap.candidateIndex + 1}/${snap.candidateCount}  Tab` : '');
		const width = 12 + Array.from(caption).reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 12 : 7), 0);
		const left = Math.max(2, p.x + width + 13 < w ? p.x + 11 : p.x - width - 11);
		const top = Math.min(h - 22, p.y > 31 ? p.y - 27 : p.y + 10);
		const glyph = markers[snap.snapType][1];
		svg += `<g data-snap-type="${snap.snapType}" role="img" aria-label="${caption}" pointer-events="none"><g transform="translate(${p.x} ${p.y})" fill="none" stroke-linejoin="round" stroke-linecap="round"><path d="${glyph}" stroke="var(--paper)" stroke-width="4"/><path d="${glyph}" stroke="var(--sel)" stroke-width="1.8"/></g><rect x="${left}" y="${top}" width="${width}" height="19" rx="3" fill="var(--shell)" stroke="var(--line)"/><text x="${left + 6}" y="${top + 13}" font-size="12" fill="var(--ink)">${caption}</text></g>`;
	}
	if (ctx.box) {
		const [a, b] = ctx.box;
		svg += `<rect x="${Math.min(a.x, b.x)}" y="${Math.min(a.y, b.y)}" width="${Math.abs(a.x - b.x)}" height="${Math.abs(a.y - b.y)}" fill="var(--sel)" fill-opacity=".08" stroke="var(--sel)" ${b.x < a.x ? 'stroke-dasharray="4 3"' : ''}/>`;
	}
	if (ctx.picture?.pic.visible)
		svg += pictureHandles(v, ctx.picture);
	svg += axes(23, h - 23, 22, true);
	if (w > 300) {
		const l = 5 * g;
		const x = w - 18;
		const y = h - 18;
		svg
			+= `<path d="M${x - l} ${y - 4}v4h${l}v-4" stroke="var(--guide)" fill="none"/>${
				label(xy(x - l / 2, y - 7), `${format(5 * tick, d.unit)} ${d.unit}`, 'var(--guide)', 12)}`;
	}
	canvas.innerHTML = svg;
}

// 仅对已渲染的 SVG 播放动画。任何重绘（包括撤销）都会立即结束动画。
export function revealAdditions(canvas, added) {
	if (!added.length || !canvas.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches)
		return;
	const order = new Map(added.map((id, index) => [id, index]));
	const step = Math.min(125, 1600 / added.length);
	for (const node of canvas.querySelectorAll('[data-hit], [data-center-for]')) {
		const index = order.get(node.dataset.hit || node.dataset.centerFor);
		if (index === undefined)
			continue;
		const timing = { delay: step * index, duration: Math.max(60, step), fill: 'backwards' };
		const path = node.querySelector('path[stroke-width]:last-child:not([stroke-dasharray])');
		if (path) {
			path.setAttribute('pathLength', '1');
			path.animate({ strokeDasharray: ['0 1', '1 1'] }, timing);
		}
		else {
			node.animate({ opacity: [0, 1] }, timing);
		}
	}
}

export { dimensionInputValue, dimensionSymbol, dimensionUnit, dimText, drawScene, pathOf, radialStyles, screen, world };
