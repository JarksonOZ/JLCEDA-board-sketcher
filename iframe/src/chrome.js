import { variants } from './commands.js';
import { format, units } from './geometry.js';
import { defaultGestures, gestureDirections } from './gestures.js';
import { fixedSketchDecimal } from './precision.js';
import { defaultGuideWidth, guideWidths, markers } from './snaps.js';

export const toolKeys = { v: 'select', l: 'line', r: 'rect', c: 'circle', a: 'arc', d: 'dim', t: 'text' };
const minLibraryWidth = 48;
const dimensionPlaces = Array.from({ length: 9 }, (_, index) => index);
const keyByTool = Object.fromEntries(Object.entries(toolKeys).map(([key, tool]) => [tool, key.toUpperCase()]));

// Choose black or white by contrast against the actual canvas, even if the
// user has swapped light and dark paper within one theme.
function contrastInk(hex) {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const value = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
}

// Two solid pixels per arm and a small gap keep the snap marker visible.
const crosshair = 'M13 1h2v9h-2zM13 18h2v9h-2zM1 13h9v2H1zM18 13h9v2h-9zM13 13h2v2h-2z';
const arrow = 'M2 2v18l5-5 4 8 4-2-4-8h7z';
function pointerImage(path, ink, outline) {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><path d="${path}" stroke="${outline}" stroke-width="2" stroke-linejoin="round"/><path d="${path}" fill="${ink}"/></svg>`;
	return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export function attachChrome(api) {
	let focusReturn = null;
	const draw = () => api.draw();
	const fullRender = () => api.render();
	const $ = id => document.getElementById(id);
	const p = d => `<path d="${d}"/>`;
	const ring = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
	const pt = (x, y) =>
		`<rect x="${x - 1.15}" y="${y - 1.15}" width="2.3" height="2.3" fill="currentColor" stroke="none"/>`;
	const box = (x, y, w, h, r = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
	const icons = {
		prefSearch: ring(10, 10, 6.5) + p('M15 15l6 6'),
		prefKeys: box(2, 5, 20, 14, 2) + p('M6 9h.5M10 9h.5M14 9h.5M18 9h.5M6 12h.5M10 12h.5M14 12h.5M18 12h.5M8 15h8'),
		merge: p('m3 17 6-5m2-1 10-7m-12 8 3-1') + pt(9, 12) + pt(12, 11),
		undo: p('M9 5 3 11l6 6M4 11h10a6 6 0 0 1 6 6'),
		redo: p('m15 5 6 6-6 6m5-6H10a6 6 0 0 0-6 6'),
		board: p('M3.5 6h8l2-2h5l2 2v5l-2 2v5l-2 2h-13z') + ring(7, 10, 1.4) + p('M9 15h6'),
		select: p('m5 3 14 9-6.4 1.2-2.4 6.7z'),
		line: p('m4 18 15-13') + pt(4, 18) + pt(19, 5),
		construction: '<path d="m3 17 18-10" stroke-dasharray="6 2 1 2"/>',
		constructionToggle: `<path d="M3 7h18" stroke-dasharray="4 2"/>${p('M3 17h18M12 10v4m-2-2 2 2 2-2')}`,
		eye: p('M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z') + ring(12, 12, 2.7),
		eyeOff: p('M3.5 3.5l17 17M9.9 6.2C16.5 4.6 21.5 12 21.5 12a16 16 0 0 1-3.1 3.4M14.1 17.8C7.5 19.4 2.5 12 2.5 12a16 16 0 0 1 3.1-3.4'),
		rect: box(3.5, 5.5, 17, 13) + pt(3.5, 18.5) + pt(20.5, 5.5),
		circle: ring(12, 12, 7.5) + pt(12, 12),
		arc: p('M3 17A9.5 9.5 0 0 1 21 13') + pt(3, 17) + pt(21, 13),
		slot: p('M6.5 9.5 15 6a4 4 0 0 1 3 7.5l-8.5 3.5a4 4 0 0 1-3-7.5z') + p('m7 14 9-4'),
		polygon: p('m7 4.5 9.5-.2 4.7 7.6-4.7 7.6H7l-4.5-7.6z') + pt(12, 12),
		ellipse: `<ellipse cx="12" cy="12" rx="9" ry="5.5" transform="rotate(-28 12 12)"/>${pt(12, 12)}`,
		spline: p('M3 18C7 20 5 6 11 9s6 9 10-5') + pt(3, 18) + pt(11, 9) + pt(21, 4),
		dynamicMirror: `<path d="M12 2v20" stroke-dasharray="3 2"/>${p('M3 16l4-9 2 9M21 16l-4-9-2 9M6 21l2-2m10 2-2-2')}`,
		path: p('M4 18l7-10 9 4') + pt(4, 18) + pt(11, 8) + pt(20, 12),
		block: box(4, 4, 16, 16, 2) + box(8, 8, 8, 8, 1),
		insertBlock: box(4, 4, 13, 13, 2) + p('M17 14v8m-4-4h8'),
		dissolve: `<path d="M3 10V3h7m4 0h7v7m0 4v7h-7m-4 0H3v-7" stroke-dasharray="3 2"/>${pt(8, 8)}${pt(16, 16)}`,
		replace: p('M3 6h10m-3-3 3 3-3 3M21 18H11m3-3-3 3 3 3M4 17l4-5m8 0 4-5'),
		modifySketch: p('M4 20V4m0 16h16M10 15l7-7m-5 0h5v5') + pt(4, 20),
		noSolveMove: p('M3 12h18m-4-4 4 4-4 4M9 6l4 12'),
		detach: p('M3 8h6m6 8h6m-7-9-4 10') + pt(9, 8) + pt(15, 16),
		picture: box(3, 4, 18, 16, 2) + ring(8, 9, 1.5) + p('m4 17 5-4 3 3 4-6 4 6'),
		ink: p('m5 14 10-11 5 4-10 11-6 2 1-6m8-9 5 4'),
		shaded: `<path d="M4 17 7 5h11l2 14H6z" fill="currentColor" fill-opacity=".20"/>${p('m8 16 6-9m-2 10 4-6')}`,
		variables: p('M4 8h16M4 15h16M9 5v6m6 1v6') + pt(9, 8) + pt(15, 15),
		parabola: p('M4 5Q12 29 20 5') + pt(12, 17) + ring(12, 12, 1.2),
		conic: `<path d="M3 17 13 4l8 13" stroke-dasharray="2 2"/>${p('M3 17Q14 0 21 17')}${pt(13, 4)}`,
		equation: p('M3 18c5 0 4-12 10-12m-7 7h8m3 1 5 5m-5 0 5-5'),
		segment: p('M3 18 21 6') + pt(9, 14) + pt(15, 10),
		add: p('M12 4v16M4 12h16'),
		remove: `<g transform="rotate(45 12 12)">${p('M12 4v16M4 12h16')}</g>`,
		rename: p('m4 16 12-12 4 4L8 20H4zM14 6l4 4'),
		text: p('M4 7V4h16v3M12 4v16m-4 0h8'),
		point: p('M4.5 12H9m6 0h4.5M12 4.5V9m0 6v4.5') + ring(12, 12, 1.5),
		dim: p('M3 5v14m18-14v14M4 11h16m-12-3-4 3 4 3m8-6 4 3-4 3'),
		fullscreen: p('M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6'),
		magnet: p('M4 5v9a8 8 0 0 0 16 0V5h-4v9a4 4 0 0 1-8 0V5zM4 9h4m8 0h4'),
		trim: ring(6.3, 16.8, 2.8) + ring(17.6, 16.8, 2.8) + p('M8.2 14.7 18.8 3.5M15.7 14.7 5.4 3.5'),
		extend: p('M3 18 11 12m2.5-2.2 6-4.2M16 5h4v4M20 14v6') + pt(11, 12),
		split: p('M2.8 17.8 9 13.2m5.5-3.5 6.5-4.5M10.5 8.3l2.8 6.8'),
		fillet: `${p('M3 5h8a8 8 0 0 1 8 8v7')}<path d="M14 5h5v5" stroke-dasharray="2 2"/>`,
		chamfer: `${p('M3 5h10l6 6v9')}<path d="M16 5h3v4" stroke-dasharray="2 2"/>`,
		offset: p('M3 16V6h12m-7 14V11h12m-4 3 4 4m-4 0h4v-4'),
		mirror: `${p('m3 17 5-8v8zm18 0-5-8v8z')}<path d="M12 3v18" stroke-dasharray="3 2"/>`,
		move: p('M3 12h18M12 3v18m-3-14 3-4 3 4m-6 10 3 4 3-4M7 9l-4 3 4 3m10-6 4 3-4 3'),
		copy: box(3, 3, 12, 12, 1) + p('M9 17v3h12V9h-4'),
		rotate: p('M5 12a7.6 7.6 0 1 1 5 7m-5-9v4l4-1') + pt(12, 12),
		scale: box(3, 13, 7, 7) + p('M3 10V4h16v16h-6M10 13l5-5m-4 0h4v4'),
		convert: p('M3.5 17.5v-12h11M8 20v-9h12M15.5 4.5l4 3.5-4 3.5'),
		linear: box(3.5, 4, 5, 5) + box(15, 4, 5, 5) + box(3.5, 14.5, 5, 5) + box(15, 14.5, 5, 5),
		polar:
			ring(12, 4.5, 2)
			+ ring(18.8, 15.5, 2)
			+ ring(5.2, 15.5, 2)
			+ pt(12, 12)
			+ p('M6 7q1.2-2 3-2m7 .5q2 1 3 4m-3 9q-3 2-7 0'),
		relations: ring(8, 14, 3.7) + ring(16, 9, 3.7) + p('m9.3 13.5 5.5-4'),
		coincident: ring(12, 12, 5.2) + pt(12, 12) + p('m3.5 3.5 5 5m8 8 4 4'),
		hv: p('M3 17h17M6 3v14m0-4h4v4'),
		parallel: p('m3 16 10-11M10 19 20 8'),
		perpendicular: p('m4 17 15 2M12.2 4l-1.7 13.8M11 13l4 .5-.5 4.4'),
		tangent: ring(10.3, 10, 5.5) + p('m3 20 17-10'),
		equal: p('m3 11 14-6M7 20l14-6M9 6l2 5m2 3 2 5'),
		concentric: ring(12, 12, 8) + ring(12, 12, 4),
		horizontal: p('M3 12h18') + pt(3, 12) + pt(21, 12),
		vertical: p('M12 3v18') + pt(12, 3) + pt(12, 21),
		collinear: p('m3 18 6-4m6-4 6-4m-10 7 2-2'),
		midpoint: p('M3 16h18m-12 0 3-6 3 6') + pt(3, 16) + pt(21, 16),
		intersection: p('m3 17 17-11m-14-3 12 18') + pt(12, 11),
		symmetric: p('M12 3v18M3 12h6m6 0h6') + ring(5, 12, 2) + ring(19, 12, 2),
		coradial: p('M3 12a9 9 0 0 1 9-9m9 9a9 9 0 0 1-9 9m0-9 6-6') + pt(12, 12),
		curvature: p('M2 18c5 0 5-12 10-12s5 12 10 12m-12-8h4') + pt(12, 6),
		fix: box(5, 10, 14, 10, 1.5) + p('M8 10V7a4 4 0 0 1 8 0v3m-4 4v3'),
		fullyDefine: box(4, 9, 16, 11, 1) + p('M4 6V2m16 4V2M4 4h16M9 14.5l2.3 2.3 4.4-5'),
		grid: p('M4 7h16M4 12h16M4 17h16M7 4v16m5-16v16m5-16v16'),
		fit: p('M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5') + box(8.5, 8.5, 7, 7, 0.5),
		grip: [7.5, 12.5, 17.5].map(y => [9, 15].map(x => ring(x, y, 0.65)).join('')).join(''),
		sliders: p('M3 7h6m4 0h8M3 17h10m4 0h4') + ring(11, 7, 2) + ring(15, 17, 2),
		settings:
			p(
				'm10 3-.6 2.4-2.4.9-2-.9-2 3.2 1.6 1.7-.3 2.6L3 14.5l1.8 3.3 2.4-.7 2.1 1.4.6 2.1h4.1l.6-2.2 2.2-1.2 2.1.7 2-3.4-1.6-1.6.1-2.6L21 8.7l-2-3.3-2.1.8-2.2-1L14 3z',
			) + ring(12, 12, 3),
		moon: p('M19.5 14.7A8 8 0 0 1 9.6 4a8.1 8.1 0 1 0 9.9 10.7z'),
		sun: ring(12, 12, 3.5) + p('M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2'),
		collapse: p('m14.5 6-6 6 6 6'),
		expand: p('m9.5 6 6 6-6 6'),
		down: p('m6 9 6 6 6-6'),
		up: p('m6 15 6-6 6 6'),
		close: p('m6 6 12 12M18 6 6 18'),
		check: p('m4 12 5 5L20 6'),
		cursor: p('M4 12h16m-8-8v16') + ring(12, 12, 2.5),
		stretch: p('M4 7v11h10M4 7l9-2m2 7 5-6m-4 0h4v4'),
	};
	$('icons').innerHTML = Object.entries(icons)
		.map(([id, s]) => `<symbol id="i-${id}" viewBox="0 0 24 24">${s}</symbol>`)
		.join('');
	const icon = id => `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-${id}"/></svg>`;
	const dashed = d => `<path d="${d}" stroke-dasharray="2 2"/>`;
	const variantsGlyphs = {
		line: [
			p('M4 19 20 5') + pt(4, 19) + pt(20, 5),
			p('M4 18 9 7l7 9 5-11') + pt(4, 18) + pt(9, 7) + pt(16, 16) + pt(21, 5),
			p('M3 18 21 6') + pt(3, 18) + pt(12, 12) + pt(21, 6),
		],
		rect: [
			box(3.5, 5.5, 17, 13) + dashed('M3.5 18.5 20.5 5.5') + pt(3.5, 18.5) + pt(20.5, 5.5),
			box(3.5, 5.5, 17, 13) + p('M9.5 12h5m-2.5-2.5v5') + pt(20.5, 5.5),
			p('M2.5 14 16.5 4 21.5 10 7.5 20Z') + pt(2.5, 14) + pt(16.5, 4) + pt(21.5, 10),
			p('M2.5 14 16.5 4 21.5 10 7.5 20Z') + p('M9.5 12h5m-2.5-2.5v5') + pt(19, 7) + pt(9.5, 9),
			p('M3 18 8 6h13l-5 12Z') + pt(3, 18) + pt(8, 6) + pt(21, 6),
		],
		circle: [
			ring(12, 12, 7.5) + dashed('M12 12h7.5') + pt(12, 12) + pt(19.5, 12),
			ring(12, 12, 7.5) + pt(12, 4.5) + pt(5.5, 15.75) + pt(18.5, 15.75),
			ring(12, 12, 7.5) + dashed('M4.5 12h15') + pt(4.5, 12) + pt(19.5, 12),
		],
		arc: [
			p('M4 17A8 8 0 0 1 20 17') + dashed('M4 17h16') + p('M12 15v4') + pt(4, 17) + pt(20, 17),
			p('M4 17A8 8 0 0 1 20 17') + pt(4, 17) + pt(12, 9) + pt(20, 17),
			p('M3 19h5a11 11 0 0 0 11-11') + pt(8, 19) + pt(19, 8),
		],
		slot: [
			box(3, 8, 18, 8, 4) + dashed('M7 12h10') + pt(7, 12) + pt(17, 12) + pt(17, 8),
			box(3, 8, 18, 8, 4) + p('M9.5 12h5m-2.5-2.5v5') + pt(17, 12) + pt(17, 8),
			p('M3 15a10 10 0 0 1 17-7 3 3 0 0 1-4 4 4.5 4.5 0 0 0-8 3 2.5 2.5 0 0 1-5 0Z') + pt(5.5, 15) + pt(11.5, 8.8) + pt(18, 10),
			p('M3 15a10 10 0 0 1 17-7 3 3 0 0 1-4 4 4.5 4.5 0 0 0-8 3 2.5 2.5 0 0 1-5 0Z') + p('M9.5 16h4m-2-2v4'),
		],
		polygon: [
			p('M7 5h10l4 7-4 7H7l-4-7Z') + ring(12, 12, 7),
			ring(12, 12, 9) + p('M7.5 4.2h9L21 12l-4.5 7.8h-9L3 12Z'),
		],
		ellipse: [
			`<ellipse cx="12" cy="12" rx="9" ry="5.5"/>${dashed('M12 6.5V12h9')}${pt(12, 6.5)}${pt(12, 12)}${pt(21, 12)}`,
			p('M4 16a9 5.5-28 1 1 15-8') + dashed('M4 16 12 12l7-4') + pt(4, 16) + pt(12, 12) + pt(19, 8),
		],
		equation: [p('M5 4v15h15M6 16c4-1 8-5 13-12'), p('M5 4v15h15M7 15c-1-7 12-12 12-5s-6 6-8 1')],
		spline: [
			p('M3 18Q7 3 12 10t9-4') + pt(3, 18) + pt(12, 10) + pt(21, 6),
			p('M3 18C6 3 17 4 21 16') + dashed('M3 18 6 3l11 1 4 12') + pt(3, 18) + pt(6, 3) + pt(17, 4) + pt(21, 16),
		],
		construction: [
			dashed('M4 19 20 5') + pt(4, 19) + pt(20, 5),
			dashed('M3 18 10 8l6 7 5-9') + pt(3, 18) + pt(10, 8) + pt(16, 15) + pt(21, 6),
			dashed('M4 19 20 5') + pt(4, 19) + ring(12, 12, 2) + pt(20, 5),
		],
		chamfer: [
			p('M3 5h9l7 7v8M12 3h2m7 9v2'),
			p('M3 5h8l8 4v11M11 3v4m6 2h4'),
			p('M3 5h9l7 7v8M13 12a5 5 0 0 1 4-4'),
		],
		trim: [
			p('M3 12h18M9 5v14m8-7 3-4') + pt(21, 12),
			p('M3 17h18M7 14V6m5 8V4m5 10V7') + dashed('M5 4 10 11l9-6'),
			p('M4 5h8v8h8M8 17l4-4 4 4'),
			p('M5 4v16m14-16v16') + dashed('M5 12h14') + p('M2 12h3m14 0h3'),
			p('M5 4v16m14-16v16M5 12h14') + dashed('M2 12h3m14 0h3'),
		],
	};
	const variantIcon = (id, index) => `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24">${variantsGlyphs[id][index]}</svg>`;
	document.querySelectorAll('[data-icon]').forEach((el) => {
		el.innerHTML = icon(el.dataset.icon);
	});

	const cmds = {};
	function add(group, data) {
		for (const [id, name, variants, step] of data) cmds[id] = { id, name, variants, step, group };
	}
	add('绘制', [
		['select', '选择', [], '选择实体或定义点。'],
		['line', '直线', ['端点线', '连续线', '中点线'], '确定起点，再指定终点或输入长度和角度。'],
		['arc', '圆弧', ['圆心弧', '三点弧', '切线弧'], '选择圆弧定义方式。切线弧从现有边的端点起笔。'],
		[
			'rect',
			'矩形',
			['角点', '中心', '三点角点', '三点中心', '平行四边形'],
			'选择起点或中心，再确定对角、方向及尺寸。',
		],
		['circle', '圆', variants.circle, '选择圆心和圆周点、三个圆周点或直径的两个端点。'],
		['slot', '槽口', ['直槽', '中心直槽', '三点圆弧槽', '中心圆弧槽'], '确定槽中心路径，再输入槽宽。'],
		['polygon', '多边形', ['内切', '外接'], '设定边数，指定中心、大小和旋转方向。'],
		['ellipse', '椭圆', ['完整椭圆', '部分椭圆'], '依次指定中心、长轴和短轴。'],
		['parabola', '抛物线', [], '依次拾取焦点、顶点和曲线的两个端点位置。'],
		['conic', '圆锥曲线', [], '先指定两个端点，再指定端点切线的交点。用 ρ 调整形状。'],
		['spline', '样条', ['通过点', '控制点'], '指定曲线点，结束后通过控制点或切线手柄调整。'],
		['equation', '方程曲线', variants.equation, '定义显式或参数方程与取值区间。公式输出采用创建时的草图单位。'],
		['construction', '构造线', variants.construction, '绘制用于捕捉、镜像和尺寸标注的参考线。'],
		['text', '文本', [], '输入内容和字高，指定文本左下角。'],
		['point', '点', [], '指定位置，可用作孔位、尺寸或阵列中心。'],
		['ink', '手绘草图', [], '在画布按住绘制，松开后识别或转换笔迹。'],
		['picture', '草图图片', [], '导入可缩放、校准和旋转的参考图片。'],
	]);
	add('编辑', [
		['constructionToggle', '构造/实体', [], '选择几何，在构造线与普通实体之间切换。'],
		['trim', '剪裁', ['强劲', '边角', '内部', '外部', '最近端'], '指向曲线预览剪裁范围，点击移除，或按住左键划过多段。'],
		['extend', '延伸', [], '选定需要延伸的一端并预览下一交点。'],
		['merge', '合并', [], '选择首尾相接的共线直线或同圆弧。'],
		['split', '分割', [], '选择实体及其上的分割位置。'],
		['segment', '等分', [], '选取曲线，生成等距草图点或等长线段与圆弧。'],
		['fillet', '圆角', [], '选择顶点或两条边，输入半径并预览相切连接。'],
		['chamfer', '倒角', ['等距', '双距', '距离与角度'], '选择顶点或两条边并输入倒角参数。'],
		['offset', '偏移', ['单边', '双向', '封闭端部'], '选择单边或连续链，输入偏移距离及方向。'],
		['mirror', '镜像', [], '选择种子和镜像轴，建立对应实体之间的对称关系。'],
		['dynamicMirror', '动态镜像', [], '拾取直线或中心线，随后绘制的实体同步镜像。再次点击关闭。'],
		['path', '创建路径', [], '选择一条首尾相接的曲线链。'],
		['block', '创建草图块', [], '选取组内实体，设置插入基点。'],
		['insertBlock', '插入草图块', [], '选草图块后指定位置、方向和缩放比例。'],
		['dissolve', '解散组合', [], '选取属于草图块或路径的实体。'],
		['replace', '替换实体', [], '依次选旧实体和新实体，迁移几何引用。'],
		['modifySketch', '修改草图', [], '整体平移或绕指定基点旋转草图。'],
		['noSolveMove', '免求解移动', [], '移动时解除跨选区的关系，或保留原图元并复制。'],
		['detach', '分离拖动', [], '选中实体后拖动端点或整条边，分开共用端点。'],
		['shaded', '着色轮廓', [], '为闭合区域着色，再点击区域选择轮廓。'],
		['move', '移动', [], '选择对象，指定基点及目标。'],
		['copy', '复制', [], '选择对象和位移基点，指定新位置。'],
		['rotate', '旋转', [], '选择对象，指定中心和角度。'],
		['scale', '缩放', [], '选择对象，指定基点和比例。'],
		['stretch', '伸展', [], '框选待移动的端点，再设定位移。'],
		['convert', '转换实体', [], '点选可见的其他草图几何，转换到当前草图。'],
	]);
	add('尺寸与关系', [
		['dim', '智能尺寸', ['距离', '角度', '半径', '直径', '弧长'], '选择实体或点，再点画布放置尺寸。'],
		['relations', '几何关系', ['显示', '添加', '删除'], '选择实体后，查看适用的关系和现有关系。'],
		['fullyDefine', '完全定义', [], '选择定义范围和方式，检查预览后应用。'],
		['coincident', '重合', ['两点', '点在对象上'], '选择两个点，或点和一条实体。'],
		['hv', '水平/竖直', ['水平', '竖直'], '选择一条线或两个点。'],
		['parallel', '平行', [], '选择两条直线。'],
		['horizontal', '水平', [], '选择直线或两个点。'],
		['vertical', '竖直', [], '选择直线或两个点。'],
		['collinear', '共线', [], '选择两条直线。'],
		['midpoint', '中点', [], '选择一个点和一条直线。'],
		['intersection', '交点', [], '选择一个点和两条曲线。'],
		['symmetric', '对称', [], '选择两个对象及对称轴。'],
		['coradial', '同圆弧', [], '选择两个圆或圆弧。'],
		['curvature', '曲率连续', [], '选择样条和相接的线、圆弧或样条。'],
		['perpendicular', '垂直', [], '选择两条直线。'],
		['tangent', '相切', [], '选择直线与曲线，或两条曲线。'],
		['equal', '相等', ['等长', '等半径'], '选择两条线、两个圆或两段圆弧。'],
		['concentric', '同心', [], '选择两只圆或两段圆弧。'],
		['fix', '固定', [], '选择需要固定或解除固定的草图实体。'],
		['variables', '草图方程', [], '定义可供方程曲线和驱动尺寸引用的变量。'],
	]);
	add('阵列', [
		['linear', '线性阵列', ['方向一', '方向二'], '选择种子，分别设定方向、数量和间距。'],
		['polar', '圆周阵列', ['等间距', '角间距'], '选择种子和中心，设定数量、覆盖角和旋转方向。'],
	]);
	const initialQuick = ['select', 'dim', 'construction', 'constructionToggle', 'trim', 'offset', 'mirror', 'linear', 'polar'];
	const gestureTools = ['select', 'line', 'arc', 'rect', 'circle', 'slot', 'polygon', 'ellipse', 'spline', 'construction', 'point', 'text', 'dim', 'relations', 'trim', 'extend', 'fillet', 'chamfer', 'offset', 'mirror', 'linear', 'polar'];
	const previousSide = [
		'line',
		'arc',
		'rect',
		'circle',
		'slot',
		'polygon',
		'ellipse',
		'parabola',
		'conic',
		'spline',
		'equation',
		'construction',
		'point',
		'text',
		'trim',
		'extend',
		'segment',
		'fillet',
		'chamfer',
		'offset',
		'mirror',
		'dynamicMirror',
		'path',
		'block',
		'insertBlock',
		'dissolve',
		'replace',
		'modifySketch',
		'noSolveMove',
		'detach',
		'shaded',
		'picture',
		'ink',
		'variables',
		'convert',
		'dim',
		'relations',
		'linear',
		'polar',
	];
	const initialSide = Object.keys(cmds).filter(id => previousSide.includes(id) || id === 'fullyDefine');
	const defaultColors = {
		light: {
			shell: '#ffffff',
			paper: '#f0f1f2',
			cursorInk: null,
			edge: '#25303a',
			under: '#4a7fb5',
			over: '#b5430f',
			sel: '#195ead',
			axisX: '#000000',
			axisY: '#000000',
			fine: '#e1e4e6',
			major: '#d3d8dc',
			guide: '#6a7985',
			dim: '#695b93',
		},
		dark: {
			shell: '#202328',
			paper: '#30353b',
			cursorInk: null,
			edge: '#e1e6ea',
			under: '#6f9ecb',
			over: '#ff9a6b',
			sel: '#88bcff',
			axisX: '#ffffff',
			axisY: '#ffffff',
			fine: '#373d44',
			major: '#434a52',
			guide: '#a0acb8',
			dim: '#c7b4ef',
		},
	};
	const roleNames = {
		shell: '外壳',
		paper: '画布',
		edge: '轮廓',
		under: '欠定义',
		over: '过定义',
		sel: '选择',
		axisX: 'X 轴',
		axisY: 'Y 轴',
		fine: '细网格',
		major: '主网格',
		guide: '构造线',
		dim: '尺寸',
		cursorInk: '画布光标',
	};
	const clone = v => JSON.parse(JSON.stringify(v));
	const snapOptions = {
		points: '端点与定义点',
		midpoints: '中点',
		centers: '圆心',
		quadrants: '象限点',
		crossings: '交点',
		nearest: '最近点',
		tangents: '切点',
		orthogonal: '水平与竖直',
		guides: '关键点与世界轴延长线',
		angles: '15° 角度增量',
	};
	const defaults = {
		toolVersion: 9,
		gesturesEnabled: true,
		gestures: defaultGestures,
		snapEnabled: true,
		snap: Object.fromEntries(Object.keys(snapOptions).map(k => [k, k !== 'angles'])),
		guideWidth: defaultGuideWidth,
		theme: 'light',
		colors: defaultColors,
		quick: initialQuick,
		side: initialSide,
		left: 86,
		right: 258,
		bar: 43,
		leftOpen: true,
		rightOpen: true,
		grid: true,
		dimensions: true,
		showDefinitionColors: false,
		dimensionDecimals: null,
		centers: true,
		unit: 'mm',
	};
	const prefKey = 'board-sketch.workspace.beta1';
	const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
	const minBarHeight = 38;
	function loadPrefs() {
		const valid = clone(defaults);
		try {
			const data = JSON.parse(localStorage.getItem(prefKey) || '{}');
			for (const k of Object.keys(snapOptions)) {
				if (typeof data.snap?.[k] === 'boolean')
					valid.snap[k] = data.snap[k];
			}
			if (typeof data.snap?.centers !== 'boolean')
				valid.snap.centers = valid.snap.points;
			if (Object.hasOwn(guideWidths, data.guideWidth))
				valid.guideWidth = Number(data.guideWidth);
			if (dimensionPlaces.includes(data.dimensionDecimals))
				valid.dimensionDecimals = data.dimensionDecimals;
			if (['light', 'dark'].includes(data.theme))
				valid.theme = data.theme;
			for (const t of ['light', 'dark']) {
				for (const k of Object.keys(roleNames)) {
					const v = data.colors?.[t]?.[k];
					if (/^#[0-9a-f]{6}$/i.test(v || ''))
						valid.colors[t][k] = v;
				}
			}
			for (const name of ['quick', 'side']) {
				if (Array.isArray(data[name])) {
					valid[name] = [
						...new Set(data[name].filter(x => typeof x === 'string' && Object.hasOwn(cmds, x))),
					];
				}
			}
			if (Array.isArray(data.side) && !data.toolVersion && !valid.side.includes('text'))
				valid.side.splice(valid.side.includes('point') ? valid.side.indexOf('point') + 1 : valid.side.length, 0, 'text');
			if (Number(data.toolVersion || 0) < 4 && !valid.quick.includes('constructionToggle'))
				valid.quick.splice(valid.quick.indexOf('construction') + 1, 0, 'constructionToggle');
			if (Number(data.toolVersion || 0) < 5 && !valid.side.includes('convert'))
				valid.side.splice(valid.side.includes('mirror') ? valid.side.indexOf('mirror') + 1 : valid.side.length, 0, 'convert');
			if (Number(data.toolVersion || 0) < 6) {
				for (const [id, after] of [['parabola', 'ellipse'], ['conic', 'parabola'], ['equation', 'spline'], ['segment', 'extend']]) {
					if (!valid.side.includes(id))
						valid.side.splice(valid.side.includes(after) ? valid.side.indexOf(after) + 1 : valid.side.length, 0, id);
				}
			}
			if (Number(data.toolVersion || 0) < 7 && !valid.side.includes('dynamicMirror'))
				valid.side.splice(valid.side.indexOf('mirror') + 1, 0, 'dynamicMirror');
			if (Number(data.toolVersion || 0) < 7) {
				for (const id of ['path', 'block', 'insertBlock', 'dissolve', 'replace', 'modifySketch', 'noSolveMove', 'detach', 'shaded', 'picture', 'ink', 'variables']) {
					if (!valid.side.includes(id))
						valid.side.push(id);
				}
			}
			for (const direction of Object.keys(defaultGestures)) {
				if (gestureTools.includes(data.gestures?.[direction]))
					valid.gestures[direction] = data.gestures[direction];
			}
			for (const [k, lo, hi] of [
				['left', minLibraryWidth, 330],
				['right', 155, 390],
				['bar', minBarHeight, 78],
			]) {
				if (Number.isFinite(data[k]))
					valid[k] = clamp(data[k], lo, hi);
			}
			if (Number(data.toolVersion || 0) < 8) {
				// Migrate only old defaults. Preserve customized widths, palettes and tool order.
				for (const [key, old] of Object.entries({ left: 184, right: 230, bar: 52 })) {
					if (data[key] === old)
						valid[key] = defaults[key];
				}
				if (valid.side.join() === previousSide.join())
					valid.side = [...initialSide];
				valid.showDefinitionColors = ['light', 'dark'].some(t => valid.colors[t].under !== defaultColors[t].under);
			}
			if (Number(data.toolVersion || 0) < 9 && valid.side.join() === initialSide.filter(id => id !== 'fullyDefine').join())
				valid.side = [...initialSide];
			for (const k of ['leftOpen', 'rightOpen', 'snapEnabled', 'grid', 'dimensions', 'centers', 'gesturesEnabled', 'showDefinitionColors']) {
				if (typeof data[k] === 'boolean')
					valid[k] = data[k];
			}
			if (['dm', 'mm', 'm', 'inch', 'mil'].includes(data.unit))
				valid.unit = data.unit;
		}
		catch {}
		return valid;
	}
	let prefs = loadPrefs();
	function storePrefs() {
		try {
			localStorage.setItem(prefKey, JSON.stringify(prefs));
		}
		catch {}
	}
	function press(el, v) {
		el.setAttribute('aria-pressed', String(!!v));
	}
	function toolButton(id, place) {
		const c = cmds[id];
		const quick = place === 'quick';
		const key = keyByTool[id];
		const active = api.variant(id);
		const mode = variants[id]?.[active];
		const title = c.name + (mode ? ` · ${mode}` : '') + (key ? ` (${key})` : '');
		const main = `<button class="${quick ? 'quick-btn' : 'tile'}" data-tool="${id}" aria-pressed="${api.tool() === id}" aria-label="${c.name}" ${key ? `aria-keyshortcuts="${key}"` : ''} title="${title}">${mode ? variantIcon(id, active) : icon(id)}<span class="${quick ? 'caption' : ''}">${c.name}</span></button>`;
		if (!variants[id]?.length)
			return main;
		return `<div class="tool-split">${main}<button class="tool-variants" type="button" data-variants="${id}" aria-label="${c.name}绘制方式" title="${c.name}绘制方式" popovertarget="variantMenu" popovertargetaction="show"></button></div>`;
	}
	const variantMenu = $('variantMenu');
	document.addEventListener('click', (event) => {
		const anchor = event.target.closest('[data-variants]');
		if (!anchor)
			return;
		const id = anchor.dataset.variants;
		variantMenu.innerHTML = variants[id].map((name, index) => (
			`<button type="button" data-variant-tool="${id}" data-variant-index="${index}" title="${name}" aria-label="${name}" aria-pressed="${api.variant(id) === index}">${variantIcon(id, index)}</button>`
		)).join('');
		const r = anchor.parentElement.getBoundingClientRect();
		const width = variants[id].length * 40 + 10;
		variantMenu.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - width - 4))}px`;
		variantMenu.style.top = `${r.bottom + 50 < window.innerHeight ? r.bottom + 3 : Math.max(4, r.top - 50)}px`;
	});
	const snapGroup = $('snapGroup');
	const snapMenu = $('snapMenu');
	const snapList = $('snapOptions');
	const snapSymbols = { points: 'endpoint', centers: 'center', midpoints: 'midpoint', quadrants: 'quadrant', crossings: 'crossing', nearest: 'nearest', orthogonal: 'horizontal', guides: 'guidePair', angles: 'angle', tangents: 'tangent' };
	const snapIcon = type => `<svg class="ico" viewBox="-9 -9 18 18" aria-hidden="true"><path d="${markers[type][1]}"/></svg>`;
	for (const [k, label] of Object.entries(snapOptions)) {
		const row = document.createElement('label');
		const input = document.createElement('input');
		input.type = 'checkbox';
		input.dataset.quickSnap = k;
		const icons = document.createElement('span');
		icons.className = 'snap-key';
		icons.innerHTML = snapIcon(snapSymbols[k]) + (k === 'orthogonal' ? snapIcon('vertical') : '');
		row.append(input, icons, document.createTextNode(label));
		snapList.append(row);
	}
	snapList.title = '多个点重叠时，按 Tab 切换，Shift+Tab 反向切换';
	function snapMenuOpen(open) {
		snapList.hidden = !open;
		snapMenu.setAttribute('aria-expanded', String(open));
		if (open)
			snapList.querySelector('input').focus();
	}
	snapMenu.onclick = () => snapMenuOpen(snapList.hidden);
	$('snapToggle').onclick = () => {
		prefs.snapEnabled = !prefs.snapEnabled;
		storePrefs();
		fullRender();
	};
	snapList.onchange = (e) => {
		const k = e.target.dataset.quickSnap;
		if (k) {
			prefs.snap[k] = e.target.checked;
			storePrefs();
			fullRender();
		}
	};
	document.addEventListener('pointerdown', (e) => {
		if (!snapList.hidden && !snapGroup.contains(e.target))
			snapMenuOpen(false);
	});
	snapGroup.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !snapList.hidden) {
			e.stopPropagation();
			snapMenuOpen(false);
			snapMenu.focus();
		}
	});
	const closed = new Set();
	function refreshControls() {
		const quickHTML = [];
		for (let i = 0; i < prefs.quick.length; i++) {
			const id = prefs.quick[i];
			const next = prefs.quick[i + 1];
			if (i && id === 'construction' && prefs.quick[i - 1] === 'dim')
				quickHTML.push('<span class="sep"></span>');
			if ((id === 'linear' && next === 'polar') || (id === 'polar' && next === 'linear')) {
				quickHTML.push(
					`<div class="array-pair" role="group" aria-label="草图阵列">${
						toolButton(id, 'quick')
					}${toolButton(next, 'quick')
					}</div>`,
				);
				i++;
			}
			else {
				quickHTML.push(toolButton(id, 'quick'));
			}
		}
		$('quickTools').innerHTML = quickHTML.join('');
		let sections = [];
		for (const id of prefs.side) {
			const group = cmds[id].group;
			if (sections.at(-1)?.name !== group)
				sections.push({ name: group, ids: [] });
			sections.at(-1).ids.push(id);
		}
		if (new Set(sections.map(s => s.name)).size < sections.length)
			sections = [{ name: '自定义顺序', ids: prefs.side }];
		$('families').innerHTML = sections
			.map(
				({ name, ids }) =>
					`<details class="family" data-family="${name}" ${closed.has(name) ? '' : 'open'}><summary title="${name}" aria-label="${name}">${icon('down')}<span>${name}</span></summary><div class="tile-list">${ids.map(id => toolButton(id, 'side')).join('')}</div></details>`,
			)
			.join('');
		$('families')
			.querySelectorAll('details')
			.forEach((d) => {
				d.ontoggle = () => {
					if (!d.isConnected)
						return;
					if (d.open)
						closed.delete(d.dataset.family);
					else closed.add(d.dataset.family);
				};
			});
		document
			.querySelectorAll('[data-theme-choice]')
			.forEach(el => press(el, el.dataset.themeChoice === prefs.theme));
		press($('snapToggle'), prefs.snapEnabled);
		for (const input of snapList.querySelectorAll('input')) input.checked = prefs.snap[input.dataset.quickSnap];
		press($('grid'), prefs.grid);
		press($('dimVis'), prefs.dimensions);
		$('units').value = prefs.unit;
	}
	function applyStyle() {
		const root = document.documentElement;
		root.dataset.theme = prefs.theme;
		const colors = prefs.colors[prefs.theme];
		const ink = colors.cursorInk || contrastInk(colors.paper);
		const outline = contrastInk(ink);
		for (const [k, v] of Object.entries(colors)) root.style.setProperty(`--${k}`, v ?? ink);
		root.style.setProperty('--cursor-tool', `${pointerImage(crosshair, ink, outline)} 14 14, crosshair`);
		root.style.setProperty('--cursor-select', `${pointerImage(arrow, ink, outline)} 2 2, default`);
		root.style.setProperty('--cursor-outline', outline);
		const budget = Math.max((prefs.leftOpen ? minLibraryWidth : 0) + (prefs.rightOpen ? 155 : 0), ($('app').clientWidth || window.innerWidth) - 250);
		const lw = prefs.leftOpen ? prefs.left : 0;
		const rw = prefs.rightOpen ? prefs.right : 0;
		const ratio = Math.min(1, budget / Math.max(1, lw + rw));
		const left = lw ? clamp(lw * ratio, minLibraryWidth, budget - (rw ? 155 : 0)) : 0;
		for (const [k, n] of [
			['left', left],
			['right', rw ? clamp(rw * ratio, 155, budget - left) : 0],
			['bar', clamp(prefs.bar, minBarHeight, 78)],
		])
			root.style.setProperty(`--${k}`, `${n}px`);
		$('showLeft').hidden = prefs.leftOpen;
		$('showRight').hidden = prefs.rightOpen;
		for (const [id, k, min, max] of [
			['leftGrip', 'left', minLibraryWidth, 330],
			['rightGrip', 'right', 155, 390],
			['barGrip', 'bar', minBarHeight, 78],
		]) {
			const el = $(id);
			el.setAttribute('aria-valuemin', min);
			el.setAttribute('aria-valuemax', max);
			el.setAttribute('aria-valuenow', Math.round(prefs[k]));
		}
	}
	function bindGrip(id, key, lo, hi, sign, vertical) {
		const el = $(id);
		let start, base;
		const coord = e => (vertical ? e.clientY : e.clientX);
		el.addEventListener('pointerdown', (e) => {
			if (e.button !== 0)
				return;
			e.preventDefault();
			start = coord(e);
			base = prefs[key];
			el.setPointerCapture(e.pointerId);
		});
		el.addEventListener('pointermove', (e) => {
			if (start === undefined)
				return;
			prefs[key] = clamp(base + sign * (coord(e) - start), lo, hi);
			applyStyle();
			draw();
		});
		el.addEventListener('pointerup', () => {
			start = undefined;
			storePrefs();
		});
		el.addEventListener('pointercancel', () => {
			if (start !== undefined) {
				prefs[key] = base;
				start = undefined;
				applyStyle();
				draw();
			}
		});
		el.addEventListener('keydown', (e) => {
			const positive = vertical ? 'ArrowDown' : 'ArrowRight';
			const negative = vertical ? 'ArrowUp' : 'ArrowLeft';
			if (e.key !== positive && e.key !== negative)
				return;
			e.preventDefault();
			prefs[key] = clamp(prefs[key] + sign * (e.key === positive ? 8 : -8), lo, hi);
			applyStyle();
			draw();
			storePrefs();
		});
	}
	bindGrip('leftGrip', 'left', minLibraryWidth, 330, 1, false);
	bindGrip('rightGrip', 'right', 155, 390, -1, false);
	bindGrip('barGrip', 'bar', minBarHeight, 78, 1, true);

	// The tool strip scrolls horizontally when the tools no longer fit; a normal wheel gesture
	// over it should push it sideways instead of doing nothing.
	$('quickTools').addEventListener('wheel', (event) => {
		const strip = event.currentTarget;
		if (strip.scrollWidth <= strip.clientWidth || event.shiftKey)
			return;
		const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
		if (!delta)
			return;
		event.preventDefault();
		strip.scrollLeft += delta;
	}, { passive: false });

	const modal = $('prefs');
	const pages = {
		colors: ['sun', '外观与主题'],
		view: ['dim', '尺寸与单位'],
		snap: ['magnet', '绘图与捕捉'],
		tools: ['sliders', '工具栏'],
		shortcuts: ['prefKeys', '快捷键与手势'],
	};
	const displayOptions = { dimensions: '已创建的尺寸标注', centers: '中心线与中心标记', grid: '网格', showDefinitionColors: '按定义状态着色' };
	const shortcutGroups = [
		['工具', Object.entries(toolKeys).map(([key, tool]) => [key.toUpperCase(), cmds[tool].name])],
		['选择', [
			['单击', '选择实体或定义点'],
			['Ctrl+单击', '增加或移除选择'],
			['Shift+单击', '选择整条闭合轮廓'],
			['Alt+单击', '穿透选择重叠的下层几何'],
			['拖框（左→右）', '窗口选择'],
			['拖框（右→左）', '交叉选择'],
			['Ctrl+拖框', '追加到当前选择'],
			['Shift+拖框', '按整条轮廓选择'],
			['Ctrl+A', '全选当前草图'],
			['Ctrl+I', '反选当前草图'],
			['Esc', '清空选择，再按退出当前工具'],
			['Del / Backspace', '删除所选实体'],
		]],
		['绘制与捕捉', [
			['Tab / Shift+Tab', '切换重叠的捕捉候选'],
			['Tab', '绘制时跳到主要尺寸输入'],
			['Alt', '按住暂时禁用捕捉'],
			['Enter', '结束样条，应用当前编辑'],
		]],
		['视图', [
			['F', '适合窗口'],
			['F3', '切换对象捕捉'],
			['F11', '全屏草图'],
			['空格 + 拖动', '平移画布'],
		]],
		['编辑', [
			['Ctrl+Z', '撤销'],
			['Ctrl+Y / Ctrl+Shift+Z', '重做'],
			['Ctrl+C / Ctrl+V', '复制粘贴草图对象、尺寸及关系'],
			['Ctrl+X', '剪切草图对象、尺寸及关系'],
		]],
	];
	modal.innerHTML = `<header class="pref-head"><h1 id="prefsTitle">设置</h1>
		<label class="pref-search">${icon('prefSearch')}<input type="search" id="prefsQuery" placeholder="搜索设置或命令" aria-label="搜索设置或命令" autofocus autocomplete="off"></label>
		<button id="closePrefs" title="取消设置" aria-label="取消设置">${icon('close')}</button></header>
		<div class="pref-middle"><nav id="prefsNav" aria-label="设置分类">${Object.entries(pages).map(([id, [symbol, name]]) =>
			`${id === 'colors' ? '<p>草图</p>' : id === 'tools' ? '<p>操作</p>' : ''}<button data-tab="${id}">${icon(symbol)}${name}</button>`).join('')}</nav>
		<div id="prefsBody"></div></div>
		<footer class="pref-foot"><button id="resetPrefs">恢复本组默认</button><button id="cancelPrefs">取消</button><button id="savePrefs">应用设置</button></footer>`;
	const bodyPrefs = $('prefsBody');
	const query = $('prefsQuery');
	let beforePrefs = null;
	let tab = 'colors';
	let zone = 'quick';
	let role = 'paper';
	let moving = null;
	let pendingUnit;
	let widerLeft;
	function launchPrefs(next, where, el) {
		beforePrefs = clone(prefs);
		pendingUnit = prefs.unit;
		widerLeft = prefs.left >= 80 ? prefs.left : defaults.left;
		focusReturn = el;
		zone = where || 'quick';
		showPage(next);
		modal.showModal();
	}
	function finishPrefs(save) {
		if (save && pendingUnit !== prefs.unit) {
			// The status bar also converts unfinished numeric input. Only commit it on Apply.
			$('units').value = pendingUnit;
			$('units').dispatchEvent(new Event('change'));
			if (prefs.unit !== pendingUnit) {
				$('units').value = prefs.unit;
				showPage('view');
				const warning = document.createElement('p');
				warning.setAttribute('role', 'alert');
				warning.textContent = '无法切换单位，请先检查草图属性栏中的数值。';
				bodyPrefs.append(warning);
				return;
			}
		}
		if (!save && beforePrefs)
			prefs = beforePrefs;
		if (save)
			storePrefs();
		modal.close();
		beforePrefs = null;
		fullRender();
		focusReturn?.focus();
		focusReturn = null;
	}
	function showPage(next) {
		tab = next;
		query.value = '';
		moving = null;
		$('resetPrefs').disabled = false;
		modal.querySelectorAll('[data-tab]').forEach(b => press(b, b.dataset.tab === tab));
		buildPrefs();
	}
	const checked = value => value ? 'checked' : '';
	const checkbox = (k, name) => `<label class="pref-check"><input type="checkbox" data-view="${k}" ${checked(prefs[k])}>${name}</label>`;
	function sampleLength(value) {
		const places = prefs.dimensionDecimals;
		const number = places == null ? format(value, pendingUnit) : fixedSketchDecimal(value / units[pendingUnit], places);
		return `${number} ${pendingUnit}`;
	}
	function appearance() {
		const rgb = ['R', 'G', 'B'];
		const colors = prefs.colors[prefs.theme];
		const currentColor = () => colors[role] ?? contrastInk(colors.paper);
		bodyPrefs.innerHTML = `<div class="pref-line"><h2>外观与主题</h2><div class="pref-segment" aria-label="主题">${
			[['light', 'sun', '浅色'], ['dark', 'moon', '深色']].map(([id, glyph, name]) =>
				`<button data-palette="${id}" aria-pressed="${prefs.theme === id}">${icon(glyph)}${name}</button>`).join('')}</div></div>
			<svg class="pref-sample" viewBox="0 0 600 126" role="img" aria-label="草图配色预览">
				<g stroke="var(--edge)" stroke-width="2" fill="none"><path d="M97 95V58A26 26 0 0 1 123 32H377L404 59V95Z"/><circle cx="143" cy="64" r="16"/><rect x="226" y="53" width="84" height="22" rx="11"/></g>
				<path d="M65 64H428M143 13V113M367 18V113" stroke="var(--guide)" stroke-dasharray="13 3 2 3"/>
				<circle cx="367" cy="64" r="15" stroke="var(--sel)" stroke-width="2.5" fill="var(--sel)" fill-opacity=".08"/>
				<path d="M378 53L411 20H545" stroke="var(--dim)" fill="none"/><text class="mono" x="418" y="16" fill="var(--dim)">Ø${sampleLength(6)}</text>
				<path stroke="var(--axisX)" d="M34 99h24M58 99l-6-3v6z" fill="var(--axisX)"/><path stroke="var(--axisY)" fill="var(--axisY)" d="M34 75v24M34 75l-3 6h6z"/>
				<g transform="translate(478 56)" fill="var(--cursorInk)" stroke="var(--cursor-outline)" stroke-width="2" paint-order="stroke" stroke-linejoin="round"><path d="${crosshair}"/><path transform="translate(43 5)" d="${arrow}"/></g>
			</svg>
			<h3>界面与图元颜色</h3><div class="pref-swatches">${Object.entries(roleNames).map(([id, name]) =>
				`<button data-role="${id}" aria-pressed="${id === role}" title="调整${name}颜色"><i style="background:var(--${id})"></i>${name}</button>`).join('')}
				<label class="pref-check"><input id="autoCursor" type="checkbox" ${checked(!colors.cursorInk)}>根据画布自动切换黑白光标</label></div>
			<div class="pref-picker"><b>${roleNames[role]}</b><input id="wheel" type="color" aria-label="${roleNames[role]}色盘"><span id="hex" class="mono"></span>
			<div class="pref-rgb">${rgb.map(k => `<label>${k}<input class="mono" id="rgb${k}" type="number" min="0" max="255" step="1" required></label>`).join('')}</div></div>`;
		function shade(hex, fromRGB) {
			$('wheel').value = hex;
			$('hex').textContent = hex.toUpperCase();
			if (!fromRGB)
				rgb.forEach((k, i) => { $(`rgb${k}`).value = Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16); });
		}
		function useColor(hex, fromRGB = false) {
			colors[role] = hex;
			if (role === 'cursorInk')
				$('autoCursor').checked = !hex;
			applyStyle();
			draw();
			shade(currentColor(), fromRGB);
		}
		shade(currentColor());
		$('autoCursor').onchange = (e) => {
			colors.cursorInk = e.target.checked ? null : contrastInk(colors.paper);
			applyStyle();
			shade(currentColor());
		};
		$('wheel').oninput = e => useColor(e.target.value);
		for (const k of rgb) {
			const input = $(`rgb${k}`);
			input.oninput = () => {
				const parts = rgb.map(key => $(`rgb${key}`).valueAsNumber);
				if (parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255))
					useColor(`#${parts.map(n => n.toString(16).padStart(2, '0')).join('')}`, true);
			};
			input.onblur = () => {
				if (!input.validity.valid && input.isConnected)
					shade(currentColor());
			};
		}
	}
	function buildPrefs() {
		bodyPrefs.scrollTop = 0;
		if (tab === 'colors') {
			appearance();
		}
		else if (tab === 'view') {
			bodyPrefs.innerHTML = `<h2>尺寸与单位</h2><div class="pref-pair"><label class="pref-line">长度单位
				<select id="prefUnit">${['dm', 'mm', 'm', 'inch', 'mil'].map(u => `<option ${u === pendingUnit ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
				<label class="pref-line">小数位<select id="dimensionDecimals"><option value="">自动</option>${dimensionPlaces.map(places =>
					`<option value="${places}" ${places === prefs.dimensionDecimals ? 'selected' : ''}>${places} 位</option>`).join('')}</select></label></div>
				<div class="pref-examples mono" id="unitSamples" aria-live="polite"></div>
				<hr><h3>画布显示</h3><div class="pref-pair">${Object.entries(displayOptions).map(([k, label]) => checkbox(k, label)).join('')}</div>`;
			const examples = () => {
				$('unitSamples').innerHTML = `<span>${sampleLength(36)}</span><span>Ø${sampleLength(6)}</span><span>R${sampleLength(18)}</span>`;
			};
			examples();
			$('prefUnit').onchange = (e) => {
				pendingUnit = e.target.value;
				examples();
			};
			$('dimensionDecimals').onchange = (e) => {
				prefs.dimensionDecimals = e.target.value === '' ? null : Number(e.target.value);
				examples();
				fullRender();
			};
		}
		else if (tab === 'snap') {
			bodyPrefs.innerHTML = `<div class="pref-line"><h2>绘图与捕捉</h2><kbd>F3</kbd></div>
				<div class="pref-master">${checkbox('snapEnabled', '启用对象捕捉')}</div>
				<hr><h3>几何捕捉</h3><div class="pref-pair">${Object.entries(snapOptions).map(([k, label]) =>
					`<label class="pref-check"><input type="checkbox" data-snap="${k}" ${checked(prefs.snap[k])}>${snapIcon(snapSymbols[k])}${label}</label>`).join('')}</div>
				<hr><div class="pref-line pref-guide"><h3>延长线吸附范围</h3><div class="pref-segment" id="guideWidth">${Object.entries(guideWidths).map(([width, label]) =>
					`<button data-width="${width}" title="${label}" aria-pressed="${prefs.guideWidth === Number(width)}">${width} px</button>`).join('')}</div></div>
				<p class="pref-hint">按住 Alt 暂停捕捉，按 Tab 切换重叠的候选点。</p>`;
		}
		else if (tab === 'tools') {
			bodyPrefs.innerHTML = `<h2>工具栏</h2><div class="pref-line"><select id="zone" aria-label="编辑位置"><option value="quick">顶部工具栏</option><option value="side">左侧工具栏</option></select>
				<label class="pref-check"><input id="prefThin" type="checkbox" ${checked(prefs.left < 80)}>左侧使用单列</label></div>
				<div id="configList"><section><div class="pref-line"><span id="shownCount"></span></div><div class="pref-catalog" id="shownTools"></div></section>
				<section><div class="pref-line">可添加<input type="search" id="toolFilter" placeholder="筛选工具" aria-label="筛选可添加的工具"></div><div class="pref-catalog" id="availableTools"></div></section></div>`;
			$('zone').value = zone;
			$('zone').onchange = (e) => {
				zone = e.target.value;
				$('toolFilter').value = '';
				renderList();
				$('shownTools').scrollTop = 0;
				$('availableTools').scrollTop = 0;
			};
			$('toolFilter').oninput = renderList;
			$('prefThin').onchange = (e) => {
				prefs.left = e.target.checked ? minLibraryWidth : widerLeft;
				fullRender();
			};
			renderList();
		}
		else if (tab === 'shortcuts') {
			bodyPrefs.innerHTML = `<div class="pref-line"><h2>快捷键与手势</h2><label class="pref-check"><input id="gesturesEnabled" type="checkbox" ${checked(prefs.gesturesEnabled)}>启用四向手势</label></div>
				<div class="pref-pair pref-directions">${Object.entries(gestureDirections).map(([direction, label]) =>
					`<label class="pref-line">向${label}<select data-gesture-binding="${direction}">${gestureTools.map(id =>
						`<option value="${id}" ${prefs.gestures[direction] === id ? 'selected' : ''}>${cmds[id].name}</option>`).join('')}</select></label>`).join('')}</div>
				<p class="pref-hint">按住右键划向命令并松开，回到圆环中央松开可取消。</p>
				<hr><h3>键盘操作</h3>${shortcutGroups.map(([name, rows]) =>
					`<h4>${name}</h4><div class="shortcut-list">${rows.map(([key, action]) => `<div class="pref-line"><span>${action}</span><kbd>${key}</kbd></div>`).join('')}</div>`).join('')}`;
			$('gesturesEnabled').onchange = (e) => {
				prefs.gesturesEnabled = e.target.checked;
			};
			bodyPrefs.querySelectorAll('[data-gesture-binding]').forEach((select) => {
				select.onchange = () => {
					prefs.gestures[select.dataset.gestureBinding] = select.value;
				};
			});
		}
	}
	function renderList() {
		const chosen = prefs[zone];
		const term = $('toolFilter').value.trim().toLowerCase();
		const options = Object.keys(cmds).filter(id => !chosen.includes(id) && `${cmds[id].name} ${id}`.toLowerCase().includes(term));
		const row = (id, selected) => {
			const name = cmds[id].name;
			const action = `${selected ? '移出' : '添加'}${name}`;
			const index = chosen.indexOf(id);
			const arrows = (selected ? [-1, 1] : []).map((dir) => {
				const label = `${dir === -1 ? '上移' : '下移'}${name}`;
				return `<button data-reorder="${id}" data-dir="${dir}" aria-label="${label}" title="${label}" ${index + dir < 0 || index + dir >= chosen.length ? 'disabled' : ''}>${icon(dir === -1 ? 'up' : 'down')}</button>`;
			}).join('');
			return `<div class="pref-row" data-row="${id}">${selected ? `<span class="drag-icon" draggable="true" title="拖动排序，也可按 Alt 和上、下键">${icon('grip')}</span>` : ''}
				<label for="tool-${id}" title="${name}">${icon(id)}<span>${name}</span></label>${arrows}
				<input type="checkbox" id="tool-${id}" data-toggle="${id}" ${checked(selected)} title="${action}" aria-label="${action}"></div>`;
		};
		$('shownCount').textContent = `已显示 · ${chosen.length}`;
		$('shownTools').innerHTML = chosen.map(id => row(id, true)).join('') || '<p class="pref-hint">尚未添加工具</p>';
		$('availableTools').innerHTML = options.map(id => row(id, false)).join('') || `<p class="pref-hint">${term ? '没有匹配的工具' : '已添加全部工具'}</p>`;
	}
	function updateOrder(id, pos) {
		const list = prefs[zone];
		const i = list.indexOf(id);
		if (i < 0 || pos < 0 || pos >= list.length || pos === i)
			return;
		list.splice(i, 1);
		list.splice(pos, 0, id);
		refreshControls();
		renderList();
		$(`tool-${id}`).focus();
	}
	const topics = [
		...Object.entries(pages).map(([page, [, label]]) => ({ page, label })),
		...['浅色', '深色', '色盘与 RGB 颜色'].map(label => ({ page: 'colors', label })),
		...Object.entries(roleNames).map(([color, label]) => ({ page: 'colors', color, label })),
		...['长度单位', '小数位', ...Object.values(displayOptions)].map(label => ({ page: 'view', label })),
		...['启用对象捕捉', '延长线吸附范围', ...Object.values(snapOptions)].map(label => ({ page: 'snap', label })),
		...['顶部工具栏', '左侧工具栏', '单列与双列'].map(label => ({ page: 'tools', label })),
		...Object.entries(cmds).map(([tool, command]) => ({ page: 'tools', tool, label: command.name })),
		{ page: 'shortcuts', label: '鼠标四向手势' },
		...shortcutGroups.flatMap(([, list]) => list.map(([key, action]) => ({ page: 'shortcuts', label: `${action}  ${key}`, shortcut: key }))),
	];
	query.oninput = () => {
		const term = query.value.trim().toLowerCase();
		if (!term)
			return showPage(tab);
		$('resetPrefs').disabled = true;
		bodyPrefs.scrollTop = 0;
		bodyPrefs.innerHTML = topics.map(({ page, label, tool }, i) => {
			if (!label.toLowerCase().includes(term) && !tool?.toLowerCase().includes(term))
				return '';
			return `<button class="pref-result" data-result="${i}">${icon(tool || pages[page][0])}<span>${label}</span><small>${pages[page][1]}</small>${icon('expand')}</button>`;
		}).join('') || '<p class="pref-hint">没有匹配的设置</p>';
	};
	query.onkeydown = (e) => {
		if (e.key === 'Enter' && !e.isComposing)
			bodyPrefs.querySelector('[data-result]')?.click();
	};
	function openResult({ page, color, tool, label, shortcut }) {
		if (color)
			role = color;
		if (label === '左侧工具栏' || label === '顶部工具栏')
			zone = label === '左侧工具栏' ? 'side' : 'quick';
		showPage(page);
		if (tool) {
			if (!prefs[zone].includes(tool)) {
				$('toolFilter').value = label;
				renderList();
			}
			$(`tool-${tool}`)?.focus();
		}
		else if (shortcut) {
			const row = [...bodyPrefs.querySelectorAll('kbd')].find(k => k.textContent === shortcut)?.parentElement;
			row?.classList.add('pref-match');
			row?.scrollIntoView({ block: 'nearest' });
		}
		else {
			const target = [...bodyPrefs.querySelectorAll('label, [data-role], [data-palette]')].find(el => el.textContent.trim().startsWith(label));
			(target?.querySelector('input, select') || target || bodyPrefs.querySelector('button,input,select'))?.focus();
		}
	}
	bodyPrefs.addEventListener('change', (e) => {
		const { snap, view: setting, toggle } = e.target.dataset;
		if (snap || setting) {
			if (snap)
				prefs.snap[snap] = e.target.checked;
			else prefs[setting] = e.target.checked;
			refreshControls();
			draw();
		}
		if (toggle) {
			const column = e.target.closest('.pref-catalog');
			const index = [...column.querySelectorAll('[data-toggle]')].indexOf(e.target);
			if (e.target.checked)
				prefs[zone].push(toggle);
			else prefs[zone] = prefs[zone].filter(id => id !== toggle);
			refreshControls();
			renderList();
			const inputs = column.querySelectorAll('[data-toggle]');
			(inputs[Math.min(index, inputs.length - 1)] || $(`tool-${toggle}`))?.focus({ preventScroll: true });
		}
	});
	bodyPrefs.addEventListener('click', (e) => {
		const el = e.target.closest('button');
		if (!el)
			return;
		if (el.dataset.result != null)
			return openResult(topics[Number(el.dataset.result)]);
		if (el.dataset.role) {
			role = el.dataset.role;
			appearance();
			bodyPrefs.querySelector(`[data-role="${role}"]`)?.focus();
		}
		if (el.dataset.palette) {
			prefs.theme = el.dataset.palette;
			fullRender();
			appearance();
			bodyPrefs.querySelector(`[data-palette="${prefs.theme}"]`)?.focus();
		}
		if (el.dataset.width) {
			prefs.guideWidth = Number(el.dataset.width);
			bodyPrefs.querySelectorAll('[data-width]').forEach(b => press(b, b === el));
			draw();
		}
		if (el.dataset.reorder) {
			const id = el.dataset.reorder;
			updateOrder(id, prefs[zone].indexOf(id) + Number(el.dataset.dir));
		}
	});
	bodyPrefs.addEventListener('keydown', (e) => {
		const row = e.target.closest('#shownTools [data-row]');
		if (row && e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
			e.preventDefault();
			const id = row.dataset.row;
			updateOrder(id, prefs[zone].indexOf(id) + (e.key === 'ArrowUp' ? -1 : 1));
		}
	});
	bodyPrefs.addEventListener('dragstart', (e) => {
		if (!e.target.closest('[draggable=true]'))
			return;
		moving = e.target.closest('[data-row]').dataset.row;
		e.dataTransfer.setData('text/plain', moving);
		e.dataTransfer.effectAllowed = 'move';
	});
	bodyPrefs.addEventListener('dragover', (e) => {
		const rowEl = e.target.closest('[data-row]');
		if (!moving || !rowEl || !prefs[zone].includes(rowEl.dataset.row))
			return;
		e.preventDefault();
		bodyPrefs.querySelector('.drop')?.classList.remove('drop');
		rowEl.classList.add('drop');
	});
	bodyPrefs.addEventListener('drop', (e) => {
		const rowEl = e.target.closest('[data-row]');
		if (!moving || !rowEl)
			return;
		e.preventDefault();
		updateOrder(moving, prefs[zone].indexOf(rowEl.dataset.row));
		moving = null;
	});
	bodyPrefs.addEventListener('dragend', () => {
		moving = null;
		bodyPrefs.querySelector('.drop')?.classList.remove('drop');
	});
	$('settings').onclick = e => launchPrefs('colors', '', e.currentTarget);
	$('quickEdit').onclick = e => launchPrefs('tools', 'quick', e.currentTarget);
	$('sideEdit').onclick = e => launchPrefs('tools', 'side', e.currentTarget);
	modal.querySelectorAll('[data-tab]').forEach((b) => {
		b.onclick = () => showPage(b.dataset.tab);
	});
	$('resetPrefs').onclick = () => {
		if (tab === 'shortcuts') {
			prefs.gesturesEnabled = defaults.gesturesEnabled;
			prefs.gestures = clone(defaultGestures);
		}
		if (tab === 'colors') {
			prefs.colors = clone(defaultColors);
			prefs.theme = defaults.theme;
		}
		if (tab === 'tools') {
			for (const k of ['quick', 'side', 'left', 'right', 'leftOpen', 'rightOpen', 'bar'])
				prefs[k] = clone(defaults[k]);
			widerLeft = defaults.left;
		}
		if (tab === 'snap') {
			prefs.snap = clone(defaults.snap);
			prefs.guideWidth = defaults.guideWidth;
			prefs.snapEnabled = defaults.snapEnabled;
		}
		if (tab === 'view') {
			pendingUnit = defaults.unit;
			for (const k of [...Object.keys(displayOptions), 'dimensionDecimals'])
				prefs[k] = defaults[k];
		}
		fullRender();
		buildPrefs();
	};
	$('savePrefs').onclick = () => finishPrefs(true);
	$('cancelPrefs').onclick = $('closePrefs').onclick = () => finishPrefs(false);
	modal.addEventListener('cancel', (e) => {
		e.preventDefault();
		finishPrefs(false);
	});

	let toastHost = null;
	const toastSeen = new Map();
	function toast(text, kind = 'info', ms = 4200) {
		if (!text)
			return;
		// A failing preview can fire on every pointer event. One identical message per window
		// is enough, and only a few may stack up at once.
		const now = Date.now();
		const last = toastSeen.get(text);
		if (last && now - last < 6000)
			return;
		toastSeen.set(text, now);
		if (toastSeen.size > 40) {
			for (const [key, at] of toastSeen) {
				if (now - at > 60000)
					toastSeen.delete(key);
			}
		}
		toastHost ??= (() => {
			const host = document.createElement('div');
			host.className = 'toast-host';
			host.setAttribute('role', 'status');
			host.setAttribute('aria-live', 'polite');
			document.body.append(host);
			return host;
		})();
		while (toastHost.childElementCount >= 3)
			toastHost.firstElementChild.remove();
		const item = document.createElement('div');
		item.className = `toast ${kind}`;
		item.textContent = text;
		toastHost.append(item);
		setTimeout(() => item.remove(), ms);
	}

	return {
		get prefs() {
			return prefs;
		},
		icon,
		cmds,
		refreshControls,
		applyStyle,
		storePrefs,
		toast,
	};
}
