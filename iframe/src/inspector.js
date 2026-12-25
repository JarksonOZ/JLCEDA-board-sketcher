import { relationTypes } from './auto-relations.js';
import { dimensionInputValue, dimensionUnit, dimText, radialStyles } from './canvas.js';
import { clicksRequired, drawingTools, variants } from './commands.js';
import { geometryParameters, parameterDisplay, readParameter } from './geometry-parameters.js';
import { dist, format } from './geometry.js';
import { layerRole } from './layer-colors.js';
import { numericDrawingFields, numericFamilies, numericFieldKey, numericFieldValue } from './numeric-drawing.js';
import { layerLabel, layers, textLayer } from './pcb-layers.js';
import { fixedSketchDecimal } from './precision.js';
import { sheetId, sheetName, sheets } from './sheets.js';
import {
	applicable,
	dimensionTypes,
	dimNames,
	radians,
	relationNames,
} from './solver.js';
import { vectorFonts } from './text-fonts.js';
import { textAlignments, textEditorFields, textParameterType } from './text-layout.js';

function esc(v) {
	return String(v ?? '').replace(
		/[&<>"']/g,
		c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c],
	);
}
const collapsedSections = new Set(['自动几何关系', '尺寸基准与位置']);
function sectionKey(title) {
	return String(title).replace(/\s*·\s*\d+$/, '');
}
function swatch(key) {
	const role = Object.hasOwn(layers, key) ? layerRole(key) : 'muted';
	return `<i class="layer-swatch" aria-hidden="true" style="background-color:var(--${role})"></i>`;
}
function section(title, body, layer) {
	// 采用 SOLIDWORKS 属性管理器式分区，每一组都可通过标题栏折叠。
	// 选区改变触发面板重建时，保留各组的折叠状态。
	const key = sectionKey(title);
	const open = collapsedSections.has(key) ? '' : ' open';
	const caption = layer ? `<span>${swatch(layer)}${title}</span>` : title;
	return `<details class="section" data-section="${esc(key)}"${open}><summary>${caption}</summary><div class="section-body">${body}</div></details>`;
}
export function setSectionOpen(key, open) {
	if (open)
		collapsedSections.delete(key);
	else
		collapsedSections.add(key);
}
function glyph(key) {
	const id = { arcslot: 'slot', ellipseArc: 'ellipse', equalRadius: 'equal', centerPair: 'symmetric', equalArcLength: 'equal', pathTangent: 'tangent' }[key] || key;
	return `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-${esc(id)}"/></svg>`;
}
const fieldUnit = (type, unit) => type === 'angle' ? '°' : ['length', 'inner'].includes(type) ? unit : '';
function field(k, title, val, unit = '') {
	const suffix = unit || title.match(/ (°|%|1\/mm)$/)?.[1] || '';
	const label = title.replace(/ (?:°|%|1\/mm)$/, '');
	const plain = ['groupName', 'formulaX', 'formulaY', 'domainStart', 'domainEnd', 'skip'].includes(k);
	return `<label class="field"><span>${esc(label)}</span><span class="inspector-value${plain ? '' : ' mono'}"><input data-field="${esc(k)}" value="${esc(val)}" autocomplete="off" spellcheck="false">${suffix ? `<small class="field-unit">${esc(suffix)}</small>` : ''}</span></label>`;
}
function choice(k, title, options, val) {
	const layersIcon = k === 'entityLayer' ? swatch(val) : '';
	return `<label class="field"><span>${title}</span>${layersIcon}<select data-field="${k}">${options.map(([id, name]) => `<option value="${esc(id)}" ${String(id) === String(val) ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>`;
}
function check(k, title, v) {
	return `<label class="checkline"><input type="checkbox" data-field="${k}" ${v ? 'checked' : ''}>${title}</label>`;
}
function btn(id, name, primary = false) {
	const symbol = id.startsWith('rel-') ? id.slice(4) : { smart: 'dim', toggleConstruction: 'constructionToggle', checkContours: 'fit', fullyDefine: 'fullyDefine', tracePicture: 'trace' }[id];
	return `<button type="button" data-act="${esc(id)}" class="${primary ? 'confirm' : 'standard'}">${symbol ? glyph(symbol) : ''}${name}</button>`;
}
const buttons = (...items) => `<div class="buttons">${items.join('')}</div>`;
const splineDegrees = [['0', 'Bézier'], ['3', '3 阶 B 样条'], ['5', '5 阶 B 样条'], ['7', '7 阶 B 样条']];
const weights = (count, value) => Array.from({ length: count }, (_, i) => field(`splineWeight-${i}`, `控制点 ${i + 1} 权重`, value(i))).join('');
const combKinds = ['spline', 'circle', 'arc', 'ellipse', 'ellipseArc', 'conic'];
function displayParameter(value, unit, type, decimals) {
	if (!type || decimals == null || !String(value ?? '').trim())
		return value;
	try {
		return parameterDisplay(readParameter(value, unit, type), unit, type, decimals);
	}
	catch {
		return value;
	}
}
function textControls(d, values, editing, w) {
	const key = id => editing ? `edit${id[0].toUpperCase()}${id.slice(1)}` : id;
	const f = (id, title) => field(key(id), title, values.entered?.[id]
		? values[id]
		: displayParameter(values[id], values.textUnit, textParameterType(id), w.dimensionDecimals), fieldUnit(textParameterType(id), values.textUnit));
	const c = (id, title) => check(key(id), title, values[id]);
	const options = (id, title, list) => choice(key(id), title, list, values[id]);
	const textarea = (id, title, rows) => `<label class="field text-area"><span>${title}</span><textarea rows="${rows}" data-field="${key(id)}" spellcheck="false">${esc(values[id])}</textarea></label>`;
	const vector = values.textMode === 'outline';
	let html = section('草图文字', textarea('text', '内容', 3)
		+ options('textMode', 'PCB 输出', [['native', '原生文字'], ['outline', '轮廓填充']])
		+ options('textUnit', '长度单位', [['mm', 'mm'], ['mil', 'mil']])
		+ f('textAngle', '旋转角 °') + options('textAlign', '对齐基准', textAlignments));
	if (vector) {
		const fonts = vectorFonts();
		if (!fonts.some(([id]) => id === values.textFace))
			fonts.push([values.textFace, '未导入的字体']);
		html += section('字形与排版', `${options('textFace', '轮廓字体', fonts)
		+ buttons(btn('textImportFont', '导入字体文件…'))
		}<input type="file" id="sketchTextFontFile" accept=".ttf,.otf,.woff" hidden>${
			f('textHeight', '字高')}${f('textWidth', '字宽比例 %')}${f('textSpacing', '字距比例 %')}${f('textLineSpacing', '行距比例 %')
		}${c('textBold', '整段加粗')}${c('textItalic', '整段斜体')}${f('textCharAngle', '字符旋转 °')
		}${c('textMirror', '水平翻转')}${c('textFlipY', '垂直翻转')
		}${buttons(btn('textRunBold', '选区粗体'), btn('textRunItalic', '选区斜体'), btn('textRunRotate', '选区旋转'))
		}${values.textRich ? c('textRich', '解析字符样式') : ''}`);
		const ids = values.textPath;
		html += section('文字路径', buttons(w.special === 'textPath' ? btn('textPathDone', '完成选取', true) : btn('textPathPick', '拾取连续实体'), ...(ids.length ? [btn('textPathClear', '清除')] : []))
		+ (ids.length
			? `<div class="section-text">${ids.map(i => esc(name(d, i))).join('、')}</div>
				${c('textPathReverse', '反向沿路径')}${c('textJustified', '沿路径两端对齐')}
				${f('textAdvance', '沿路径起始偏移')}${f('textBaseline', '基线偏移')}`
			: ''));
	}
	else {
		const known = w.nativeFonts.includes(values.textFont);
		html += section('字体与丝印', `<label class="field"><span>字体名称</span><select data-field="${key('textFont')}">${
			[...(known ? [] : [[values.textFont, `${values.textFont}（未在 EDA 中配置）`]]), ...w.nativeFonts.map(font => [font, font])]
				.map(([id, label]) => `<option value="${esc(id)}" ${String(id) === String(values.textFont) ? 'selected' : ''}>${esc(label)}</option>`)
				.join('')
		}</select></label>${
			buttons(btn('addFontName', '添加字体…'), btn('refreshFonts', '刷新列表'))}${
			f('textHeight', '字高')}${f('textLineWidth', '线宽（留空自动）')}${c('textMirror', '水平镜像')
		}${c('textReverse', 'PCB 反相')}${values.textReverse ? f('textExpansion', '反相扩展量') : ''}
		<div class="section-text">字体列表来自嘉立创 EDA 已配置的字体。要使用本机字体，请先点「添加字体…」按系统字体名登记，或改用轮廓填充模式并导入字体文件。</div>`);
	}
	html += section('关联属性', c('textLinked', '解析属性引用')
	+ buttons(btn('textLinkPcb', '插入 PCB 名称'), btn('textLinkSheet', '插入草图名称'), btn('textLinkCustom', '插入自定义属性'))
	+ (values.textLinked ? textarea('textProperties', '每行填写 属性名=值', 2) : ''));
	if (editing)
		html += buttons(btn('textCcw', '逆时针 90°'), btn('textCw', '顺时针 90°'), btn('applyText', '更新文本', true));
	else if (vector && values.textPath.length && w.special !== 'textPath')
		html += buttons(btn('textPlaceAlongPath', '创建路径文字', true));
	return html;
}
const shapes = {
	point: '点',
	text: '文本',
	line: '直线',
	circle: '圆',
	arc: '圆弧',
	slot: '直槽',
	arcslot: '圆弧槽',
	polygon: '正多边形',
	ellipse: '椭圆',
	ellipseArc: '椭圆弧',
	parabola: '抛物线',
	conic: '圆锥曲线',
	equation: '方程曲线',
	spline: '样条',
	polar: '圆周阵列',
	linear: '线性阵列',
	offset: '偏移',
};
function name(d, id) {
	if (id === 'O')
		return '原点';
	const e = d.entities[id] || d.patterns.find(k => k.id === id);
	const c = !e && !d.points[id] && d.constraints.find(k => k.id === id);
	return (
		`${(e
			? shapes[e.kind]
			: c
				? dimNames[c.type] || relationNames[c.type] || '关系'
				: d.points[id]
					? '定义点'
					: '对象') || '对象'
		} ${
			id.slice(1)}`
	);
}
const pointRoles = {
	arc: ['圆心', '起点', '终点'],
	circle: ['圆心'],
	arcslot: ['圆心', '起点', '终点'],
	line: ['起点', '终点'],
	text: ['锚点'],
};
export function refName(d, id) {
	if (id !== 'O' && d.points[id]) {
		const owner = Object.values(d.entities).find(e => pointRoles[e.kind] && e.p.includes(id));
		if (owner)
			return `${name(d, owner.id)} ${pointRoles[owner.kind][owner.p.indexOf(id)]}`;
	}
	return name(d, id);
}
export function relationLabel(d, id) {
	const c = d.constraints.find(item => item.id === id);
	return c ? `${name(d, id)} · ${c.refs.map(ref => refName(d, ref)).join('、')}` : name(d, id);
}
function mobilityPanel(w) {
	const { d, mobility, motionOpen, sel } = w;
	const e = d.entities[sel[0]];
	const summary = mobility ? (mobility.dof ? `所选 · ${mobility.dof} 自由度` : '所选 · 完全定义') : '草图自由度';
	let body = '';
	if (motionOpen && mobility?.items) {
		body = `<div class="section-text" title="共用的运动在选区内只计一次">整张草图 · ${w.health.dof} 自由度</div>`;
		for (const [id, dof] of mobility.items) {
			const state = dof ? `${dof} 自由度` : '完全定义';
			body += `<button class="motion-target" data-act="pick-${esc(id)}">${glyph(d.entities[id]?.kind || 'point')}${esc(refName(d, id))}<small>${state}</small></button>`;
		}
	}
	else if (motionOpen && mobility) {
		const rows = mobility.points.map(({ id, dof, direction }, i) => {
			const role = pointRoles[e?.kind]?.[i] || name(d, id);
			const state = !dof
				? '已定位'
				: dof === 2
					? '平面内可动'
					: Math.abs(direction.x) < 1e-6 ? '竖直可动' : Math.abs(direction.y) < 1e-6 ? '水平可动' : '沿箭头可动';
			const fix = d.constraints.find(c => c.type === 'fix' && !c.internal && !c.sketchReference && c.refs[0] === id);
			const action = fix ? btn(`unlock-${fix.id}`, '解除固定') : dof ? btn(`lockPoint-${id}`, '固定') : '';
			return `<div class="motion-point"><button data-act="pick-${esc(id)}" title="选中${esc(role)}">${esc(role)}</button><small>${state}</small>${action}</div>`;
		});
		if (mobility.radiusFree != null)
			rows.push(`<div class="motion-point"><span>半径</span><small>${mobility.radiusFree ? '可变' : '已限制'}</small></div>`);
		body = `<div class="section-text">草图共 ${w.health.dof} 自由度 · 箭头表示当前可动方向</div>${rows.join('')}`;
	}
	else if (motionOpen) {
		const defined = new Set(w.health.fullyDefined);
		const free = Object.values(d.entities).filter(item => !defined.has(item.id));
		body = `<div class="section-text">草图共 ${w.health.dof} 自由度 · ${free.length} 个未完全定义的实体</div>${free.map(item =>
			`<button class="motion-target" data-act="pick-${esc(item.id)}">${glyph(item.kind)}${esc(name(d, item.id))}</button>`).join('')}`;
	}
	if (!mobility && !motionOpen)
		return '';
	return `<div class="mobility"><button type="button" class="motion-head" data-act="motion" aria-expanded="${!!motionOpen}">${summary}<small>${motionOpen ? '收起' : mobility?.items ? '查看明细' : '查看可动方向'}</small></button>${body}</div>`;
}
const relationTools = ['relations', 'hv', ...Object.keys(relationNames)];
const fieldLengths = new Set(['x', 'y', 'cx', 'cy', 'pitch', 'pitch2', 'length', 'second', 'dx', 'dy']);
const panels = new WeakMap();
function inspectorPanels(root) {
	if (panels.has(root))
		return panels.get(root);
	const title = root.parentElement.querySelector('#inspectorTitle');
	title.hidden = true;
	const tabs = document.createElement('div');
	tabs.className = 'inspector-tabs';
	tabs.setAttribute('role', 'tablist');
	tabs.setAttribute('aria-label', '草图面板');
	title.before(tabs);
	const state = { active: 0, next: null };
	const pages = ['Properties', 'Entities'].map((name, i) => {
		const button = document.createElement('button');
		button.type = 'button';
		button.id = `inspector${name}Tab`;
		button.setAttribute('role', 'tab');
		button.textContent = i ? '草图实体' : '属性';
		const page = document.createElement('div');
		page.id = `inspector${name}`;
		page.className = 'inspector-panel';
		page.setAttribute('role', 'tabpanel');
		page.setAttribute('aria-labelledby', button.id);
		button.setAttribute('aria-controls', page.id);
		tabs.append(button);
		root.append(page);
		button.addEventListener('click', () => activate(i));
		return { button, page };
	});
	function activate(index) {
		state.active = index;
		pages.forEach(({ page, button }, i) => {
			page.hidden = i !== index;
			button.setAttribute('aria-selected', String(i === index));
			button.tabIndex = i === index ? 0 : -1;
		});
	}
	tabs.addEventListener('keydown', (event) => {
		const key = event.key;
		if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key))
			return;
		event.preventDefault();
		const next = key === 'Home' ? 0 : key === 'End' ? 1 : 1 - state.active;
		activate(next);
		pages[next].button.focus();
	});
	const [props, tree] = pages.map(item => item.page);
	tree.addEventListener('click', (event) => {
		const button = event.target.closest('[data-act]');
		if (!button)
			return;
		const action = button.dataset.act;
		const stay = action.startsWith('drop-') || (action.startsWith('pick-') && (event.ctrlKey || event.metaKey));
		state.next = Number(stay);
		if (stay && !event.detail) {
			const buttons = [...tree.querySelectorAll('[data-act^="pick-"]')];
			state.focusRow = buttons.indexOf(button.parentElement.querySelector('[data-act^="pick-"]'));
		}
	});
	// 保留用户输入的原文。若已输入单位，暂时隐藏字段自带的单位后缀，
	// 等数值转换并重新显示后再恢复。
	function syncUnits() {
		for (const unit of props.querySelectorAll('.field-unit')) {
			const value = unit.previousElementSibling.value;
			unit.hidden = /[\d.]\s*(?:mm|mil|dm|inch|in|deg|rad|[m°%])\s*$/i.test(value);
		}
	}
	root.addEventListener('input', syncUnits);
	const panel = (w, properties, entities) => {
		const context = [sheetId(w.d), w.tool, w.variant, w.picks.length, ...w.sel].join('/');
		const changed = state.context !== context || state.fields !== w.f;
		const next = state.next ?? (changed ? 0 : state.active);
		state.next = null;
		state.context = context;
		state.fields = w.f;
		props.innerHTML = properties;
		if (changed)
			props.scrollTop = 0;
		if (state.tree !== entities) {
			tree.innerHTML = entities;
			state.tree = entities;
		}
		activate(next);
		if (state.focusRow != null && next === 1) {
			const buttons = tree.querySelectorAll('[data-act^="pick-"]');
			(buttons[Math.min(state.focusRow, buttons.length - 1)] || pages[1].button).focus();
		}
		state.focusRow = null;
		syncUnits();
	};
	panels.set(root, panel);
	return panel;
}
function heading(icon, title, caption, clear = '') {
	return `<div class="inspector-object">${glyph(icon)}<strong class="inspector-object-title" title="${esc(title)}">${esc(title)}</strong><small title="${esc(caption)}">${esc(caption)}</small>${clear ? `<button type="button" class="rem" data-act="unpick-${esc(clear)}" aria-label="从选择中移除${esc(title)}" title="取消选择">${glyph('close')}</button>` : ''}</div>`;
}
function listItem(id, text, icon, meta = '', pressed = null) {
	const label = esc(text);
	const full = esc([text, meta].filter(Boolean).join(' '));
	return `<div class="item"><button type="button" class="standard" data-act="pick-${esc(id)}" title="${full}"${pressed === null ? '' : ` aria-pressed="${pressed}"`}>${glyph(icon)}<span>${label}</span>${meta ? `<small>${esc(meta)}</small>` : ''}</button><button type="button" class="standard rem" data-act="drop-${esc(id)}" aria-label="删除${label}" title="删除${label}">${glyph('close')}</button></div>`;
}
function entityTree(d, selected) {
	const entities = Object.values(d.entities);
	const groups = new Map();
	for (const e of entities) {
		const layer = e.layer || 'board';
		const title = e.construction ? '构造几何' : layerLabel(layer, e.pcbLayerId) || '其他';
		if (!groups.has(title))
			groups.set(title, { layer: e.construction ? null : layer, rows: [] });
		groups.get(title).rows.push(listItem(e.id, name(d, e.id), e.kind, '', selected.has(e.id)));
	}
	let tree = heading('board', sheetName(d), `${entities.length} 个实体`);
	if (!entities.length)
		tree += '<div class="section-text inspector-empty">选择绘制工具开始草图</div>';
	for (const [title, { layer, rows }] of groups)
		tree += section(title, rows.join(''), layer);
	if (d.patterns.length)
		tree += section('阵列与偏移', d.patterns.map(k => listItem(k.id, name(d, k.id), k.kind, '', selected.has(k.id))).join(''));
	if (selected.size > 1)
		tree += buttons(btn('delete', '删除所选'));
	return tree;
}
function patternDrivers(d, pattern) {
	const seed = d.entities[pattern?.seeds[0]];
	if (seed?.kind !== 'circle')
		return [];
	const drivers = [];
	for (const c of d.constraints) {
		if (!c.groupDriver || !c.dimension || c.dangling || c.reference)
			continue;
		const e = d.entities[c.refs[0]];
		if (e === seed) {
			drivers.push(['孔径', c]);
		}
		else if (pattern.kind === 'polar' && e?.construction && e.p[0] === pattern.centerRef) {
			if (e.kind === 'line' && e.p[1] === seed.p[0])
				drivers.push(['起始角', c]);
			if (e.kind === 'circle' && d.constraints.some(r => r.type === 'coincident' && r.refs.includes(seed.p[0]) && r.refs.includes(e.id)))
				drivers.push(['节圆直径', c]);
		}
	}
	return drivers;
}

function definitionOptions(w) {
	const { f, d, special } = w;
	if (f.defineMode === 'quick')
		return '';
	const picking = special === 'defineDatum';
	const datum = axis => f[`defineDatum${axis}`];
	const rows = ['X', 'Y'].map((axis) => {
		const active = picking && f.defineAxis === axis;
		const id = datum(axis);
		const label = id === 'O' ? '原点' : refName(d, id);
		const cmd = axis === 'X' ? 'defineDatum' : 'defineDatumY';
		const pos = axis === 'X' ? [['top', '上方'], ['bottom', '下方']] : [['left', '左侧'], ['right', '右侧']];
		return `<div class="define-axis"><label class="field"><span>${axis} 基准</span><button type="button" class="standard" data-act="${cmd}" aria-pressed="${active}" title="拾取${axis} 基准点 · ${esc(label)}">${active ? '取消拾取' : esc(label)}${glyph('point')}</button></label>${
			choice(`defineSide${axis}`, `${axis} 标注`, [['auto', '自动'], ...pos], f[`defineSide${axis}`])}</div>`;
	}).join('');
	const custom = [datum('X'), datum('Y')].some(id => id !== 'O');
	const hint = picking
		? '点选端点、圆心或原点。'
		: custom && [datum('X'), datum('Y')].some(id => id !== 'O' && !w.health.fullyDefined.includes(id))
			? '可动基准会从原点补足定位尺寸。'
			: '';
	const position = section('尺寸基准与位置', rows + (hint ? `<div class="section-text">${hint}</div>` : '') + (custom ? buttons(btn('defineOrigin', '重置为原点')) : ''));
	if (f.defineMode === 'dimensions')
		return position;
	const filters = relationTypes.map(type => check(`defineRelation-${type}`, relationNames[type], f.defineRelations.includes(type))).join('');
	return section('自动几何关系', `<div class="define-relation-grid">${filters}</div>${
		buttons(btn('defineToggleRelations', f.defineRelations.length === relationTypes.length ? '全不选' : '全选'))}`) + position;
}
function definitionGroups(w) {
	if (w.f.defineMode !== 'parametric' || !w.definition?.candidates)
		return '';
	const candidates = w.definition.candidates;
	const options = candidates.map(group => `<label class="define-group" data-group-preview="${esc(group.id)}">
		<input type="checkbox" data-field="defineGroup-${esc(group.id)}" ${w.f.defineGroups.includes(group.id) ? 'checked' : ''}>
		<span>${esc(group.title)}<small>${esc(group.summary)}</small></span></label>`).join('');
	const hint = candidates.length
		? candidates.some(group => group.kind !== 'equal') ? '勾选后联动孔径。阵列保留首孔，其余孔转为实例。' : '勾选后共享孔径，孔位独立。'
		: '未找到可合并的独立同径圆，可改用局部选区。';
	return section('识别孔组', `${options}<div class="section-text">${hint}</div>`);
}

function definitionPanel(w) {
	const { f } = w;
	const settings = choice('defineScope', '范围', [
		['all', '整张草图'],
		['selection', '所选实体'],
		['under', '仅欠定义实体'],
		['loop', '指定闭合轮廓'],
	], f.defineScope) + choice('defineMode', '方式', [
		['smart', '智能定义'],
		['parametric', '参数化定义'],
		['dimensions', '仅尺寸定义'],
		['quick', '快速固定'],
	], f.defineMode);
	const hint = {
		smart: '优先建立几何关系，再补驱动尺寸。',
		parametric: '识别圆周阵列、线性阵列和同径孔组。',
		dimensions: '只添加驱动尺寸，保留已有关系。',
		quick: '优先固定实体和定义点，剩余自由度用尺寸约束。',
	}[f.defineMode];
	let body = `${settings}<div class="section-text">${hint}</div>`;
	if (f.defineScope === 'loop')
		body += '<div class="section-text">在画布上点选一条轮廓边。</div>';
	if (f.defineScope === 'selection')
		body += '<div class="section-text">点选实体可加入或移出选区。</div>';
	return section('定义选项', body) + definitionGroups(w) + definitionResult(w) + definitionOptions(w);
}

function definitionResult(w) {
	const { d, definition, special } = w;
	const picking = special === 'defineDatum';
	const plan = definition?.plan;
	let summary = definition?.error
		? `<div class="inspector-result inspector-warning">${esc(definition.error)}</div>`
		: '<div class="section-text" role="status">正在校验约束…</div>';
	let detail = '';
	if (plan) {
		const dims = plan.added.filter(c => c.dimension).length;
		const row = (title, value) => `<div class="definition-row"><span>${title}</span><strong>${value}</strong></div>`;
		summary = row('范围内实体', plan.sourceCount ?? plan.ids.length)
			+ row('范围内自由度', `${plan.before} → ${plan.after}`)
			+ row('整图自由度', `${plan.initial.dof} → ${plan.health.dof}`)
			+ row('新增关系 / 尺寸', `${plan.added.length - dims} / ${dims}`);
		if (plan.converted)
			summary += row('新增阵列', plan.converted);
		if (plan.after)
			summary += '<div class="inspector-result inspector-warning">仍有自由度，请更换方式或手动约束。</div>';
		else if (!plan.added.length)
			summary += `<div class="section-text">${Object.keys(d.entities).length ? '范围内已完全定义' : '当前草图没有实体'}</div>`;
		else
			summary += `<div class="inspector-result">${glyph('check')}${esc(plan.health.backend)} · 几何位置不变</div>`;
		if (plan.added.length) {
			const changes = plan.added.map((c) => {
				const title = c.dimension ? dimText(plan.d, c, w.dimensionDecimals) : relationNames[c.type];
				const refs = c.refs.map(id => refName(plan.d, id)).join('、');
				return `<div class="definition-row" data-rule-preview="${esc(c.id)}"><span>${esc(title)}</span><strong>${esc(refs)}</strong></div>`;
			}).join('');
			detail = `<details class="definition-list"><summary>新增明细 · ${plan.added.length}</summary>${changes}</details>`;
		}
	}
	const apply = plan?.added.length && !plan.after && !picking ? btn('apply', '应用', true) : '';
	return section('预览', summary + buttons(apply, btn('recalculateDefinition', '重新计算'), btn('cancel', '取消')) + detail);
}

function renderPanel(root, w, refreshResult = false) {
	const { d, tool, sel, f, variant, picks } = w;
	// 异步求解结束时，用户可能还在操作原生下拉框。
	// 保留这些控件，孔组选项只插入一次。
	if (refreshResult && tool === 'fullyDefine') {
		const preview = root.querySelector('[data-section="预览"]');
		if (preview) {
			if (w.definition.candidates && !root.querySelector('[data-section="识别孔组"]'))
				preview.insertAdjacentHTML('beforebegin', definitionGroups(w));
			preview.outerHTML = definitionResult(w);
			return;
		}
	}
	const fmt = v => parameterDisplay(v, d.unit, 'length', w.dimensionDecimals);
	const fieldF = (k, title, type = title.endsWith('°') ? 'angle' : fieldLengths.has(k) ? 'length' : null) => field(k, title, f.entered[k]
		? f[k]
		: displayParameter(f[k], d.unit, type, w.dimensionDecimals), fieldUnit(type, d.unit));
	const checkF = (k, title) => check(k, title, f[k]);
	const chooseF = (k, title, opts) => choice(k, title, opts, f[k]);
	if (w.special === 'copyBase' || w.special === 'paste') {
		const paste = w.special === 'paste';
		const title = paste ? '粘贴' : w.sketchClipboard.cut ? '剪切' : '复制';
		const { base } = w.sketchClipboard;
		const layer = layers[d.drawLayer || 'board'];
		let body = heading('copy', title, sheetName(d));
		if (paste) {
			const options = chooseF('pasteLayer', '图层', [['keep', '保留原层'], ['current', `当前 · ${layer}`]]);
			const coord = v => w.dimensionDecimals == null ? format(v, d.unit) : fmt(v);
			body += section('目标', `${options}<div class="section-text">基点 (${coord(base.x)}, ${coord(base.y)}) ${d.unit}</div>`);
		}
		const guide = paste ? '单击画布或输入坐标。Enter 原位粘贴。' : w.pasteKey ? `单击拾取基点，或直接按 ${esc(w.pasteKey)}。` : '单击拾取基点。请在设置中绑定粘贴快捷键。';
		const inputs = fieldF('pasteX', 'X', 'length') + fieldF('pasteY', 'Y', 'length');
		const actions = buttons(
			btn('clipboardPosition', paste ? '按坐标粘贴' : '设置基点', true),
			paste ? btn('clipboardOriginal', '原位粘贴') : '',
			btn('clipboardCancel', paste ? '取消' : '默认基点'),
		);
		body += section(paste ? '指定落点' : '复制基点', `<div class="section-text">${guide}</div>${inputs}${actions}`);
		return inspectorPanels(root)(w, body, entityTree(d, new Set(sel)));
	}
	const ids = sel.filter(id => d.entities[id] || d.points[id]);
	const chips = sel.length
		? `<div class="chips">${
			sel.map(id => `<span class="chip"><button type="button" class="chip-name" data-act="only-${id}" title="只保留此项">${esc(tool === 'dim' ? refName(d, id) : name(d, id))}</button><button type="button" class="chip-remove" data-act="unpick-${id}" aria-label="从选择中移除${esc(name(d, id))}" title="移除">×</button></span>`).join('')
		}</div>${
			sel.length > 1 ? buttons(btn('invertSelection', '反选'), btn('clearSelection', '取消选择')) : ''}`
		: '<div class="section-text">请在草图中选择</div>';
	const dim = d.constraints.find(c => c.id === sel[0] && c.dimension && !c.internal);
	const k = sel.length === 1 ? d.patterns.find(k => k.id === sel[0]) : null;
	const e = sel.length === 1 ? d.entities[sel[0]] : null;
	const link = e && d.constraints.find(c => c.sketchReference && c.refs[0] === e.id);
	const options = applicable(d, ids);
	const rels = options.filter(
		o =>
			tool === 'relations'
			|| tool === 'select'
			|| { hv: ['horizontal', 'vertical'], coincident: ['coincident'] }[tool]?.includes(o.type)
			|| o.type === tool,
	);
	const single = ids.length === 1 && d.entities[ids[0]];
	const round = ['arc', 'circle'].includes(single?.kind);
	const actions = rels.map((o) => {
		if (o.type === 'fix') {
			const fixed = d.constraints.find(c => c.type === 'fix' && c.refs[0] === ids[0] && !c.internal && !c.sketchReference);
			if (fixed)
				return btn(`unlock-${fixed.id}`, '解除固定');
			if (w.mobility?.dof === 0)
				return '';
		}
		return btn(`rel-${o.type}`, o.type === 'fix' && single?.kind === 'arc' ? '固定整弧' : relationNames[o.type]);
	});
	if (ids.length > 2 && ['select', 'relations', 'concentric'].includes(tool) && ids.every(id => ['circle', 'arc'].includes(d.entities[id]?.kind)))
		actions.push(btn('rel-concentric', '同心'));
	if (round && rels.some(o => o.type === 'fix')) {
		const centerFree = w.mobility?.points[0]?.dof ?? (single.p[0] !== 'O');
		const radiusFree = w.mobility?.radiusFree !== false;
		if (centerFree)
			actions.push(btn('round-center', '固定圆心'));
		if (radiusFree)
			actions.push(btn('round-radius', '锁定半径'));
		if (single.kind === 'arc' && centerFree && radiusFree)
			actions.push(btn('round-both', '固定圆心和半径'));
	}
	const relationSection = actions.some(Boolean)
		? section('添加关系', buttons(...actions))
		: '';
	const selected = new Set(sel);
	const current = sel.length === 1 && d.constraints.find(c => c.id === sel[0]);
	const icon = e?.kind || k?.kind || (current ? (current.dimension ? 'dim' : current.type) : 'point');
	let s = tool !== 'select'
		? heading(tool, w.cmds[tool].name, sheetName(d))
		: sel.length === 1
			? heading(icon, name(d, sel[0]), sheetName(d), sel[0])
			: sel.length ? heading('select', '所选对象', `${sel.length} 项`) : heading('board', sheetName(d), `${Object.keys(d.entities).length} 个实体`);
	let extra = '';
	const issue = w.geometryIssue;
	if (issue?.at && tool === 'select') {
		const x = format(issue.at.x, d.unit);
		const y = format(issue.at.y, d.unit);
		const choices = issue.contours?.map((ids, i) => btn(`pickContour-${i}`, `选中 ${i ? 'B' : 'A'} · ${ids.length} 项`)) || [];
		s += `<div class="contour-warning">
			<strong class="inspector-warning">${esc(issue.title || issue.message)}</strong>
			${issue.detail ? `<div>${esc(issue.detail)}</div>` : ''}
			<div class="section-text">X ${x} &nbsp; Y ${y} ${esc(d.unit)}</div>
			${buttons(btn('locateContour', '定位冲突'))}
			${choices.length ? `<div>存在几乎重合的两圈轮廓，请核对。</div>${buttons(...choices)}` : ''}
		</div>`;
	}
	const partial = w.health?.partiallyRedundant || [];
	const redundant = (w.health?.redundant || []).filter(id => !partial.includes(id));
	if (redundant.length || partial.length) {
		const rows = [...redundant, ...partial].map((id) => {
			const title = esc(relationLabel(d, id));
			const action = partial.includes(id)
				? '<span class="short">部分冗余</span>'
				: `<button class="standard rem" data-act="forget-${id}" aria-label="放弃${title}" title="放弃">×</button>`;
			return `<div class="item"><button class="standard" data-act="pick-${id}">${title}</button>${action}</div>`;
		});
		s += section(
			'过定义 · 诊断',
			`<div class="section-text">整张草图剩余 ${w.health.dof} 自由度${partial.length ? '，部分冗余的关系仍限制几何。' : ''}</div>${rows.join('')}${buttons(btn('reviewConstraints', '预览修复方案', true))}`,
		);
	}
	s += mobilityPanel(w);
	const variantsList = variants[tool] || [];
	if (variantsList.length) {
		s += section(
			'绘制方式',
			choice(
				'variant',
				'方式',
				variantsList.map((v, i) => [i, v]),
				variant,
			),
		);
	}
	if (drawingTools.includes(tool)) {
		if (tool === 'text') {
			s += textControls(d, f, false, w);
		}
		if (tool === 'polygon')
			s += section('多边形', fieldF('sides', '边数'));
		if (tool === 'spline' && variant) {
			s += section('样式样条', `${chooseF('splineDegree', '曲线类型', splineDegrees)
			+ checkF('splineRational', '有理样条')
			}<div data-spline-weights ${f.splineRational ? '' : 'hidden'}>${weights(picks.length, i => f[`splineWeight-${i}`] ?? 1)}</div>`);
		}
		if (tool === 'conic')
			s += section('形状', fieldF('rho', '形状参数 ρ'));
		if (tool === 'rect')
			s += section('构造线', chooseF('rectGuides', '中心线', [['none', '无'], ['corners', '连接对角'], ['midpoints', '连接对边中点']]));
		if (tool === 'slot' && variant < 2)
			s += section('长度基准', chooseF('slotLength', '按', [['centers', '圆心距'], ['overall', '总长']]));
		if (numericFamilies.includes(tool)) {
			const prescribed = numericDrawingFields(tool, variant, picks, f);
			s += section('参数绘制', prescribed.map(spec =>
				field(numericFieldKey(tool, spec.key), spec.label, numericFieldValue(spec, f, d.unit, w.dimensionDecimals), fieldUnit(spec.type, d.unit))).join('')
			+ buttons(btn(tool === 'ellipse' ? 'exactEllipse' : 'drawNumeric', '按参数绘制', true)));
		}
		if (['arc', 'ellipse', 'slot'].includes(tool))
			s += section('方向', checkF('clockwise', '顺时针'));
		if (tool !== 'text' || f.textMode !== 'outline' || !f.textPath.length) {
			s += section(
				tool === 'parabola'
					? ['焦点', '顶点', '范围起点', '范围终点'][picks.length] || '定义点'
					: tool === 'conic'
						? ['起点', '终点', '切线交点'][picks.length] || '定义点'
						: picks.length === 0 && ['line', 'construction'].includes(tool) && variant === 2 ? '中点' : '定义点',
				`<div class="section-text">${picks.length} / ${tool === 'spline' ? '…' : clicksRequired(tool, variant)}</div>${
					fieldF('x', 'X')
				}${fieldF('y', 'Y')
				}${buttons(btn('coord', '输入点', true))}`,
			);
		}
		if (picks.length && ['line', 'construction'].includes(tool)) {
			s += section(
				'极坐标',
				fieldF('length', variant === 2 ? '总长度' : '长度') + fieldF('angle', '角度 °') + buttons(btn('length', '确定端点')),
			);
		}
		if (tool === 'spline' && picks.length >= 2)
			s += buttons(btn('finish', '完成样条', true));
		s += section(
			'选项',
			checkF('infer', '自动几何关系')
			+ (tool !== 'construction' && tool !== 'point' ? checkF('construction', '构造几何') : ''),
		);
	}
	else if (tool === 'variables') {
		const ids = d.constraints.filter(c => c.dimension && !c.reference && !c.dangling && !c.internal)
			.map(c => `${c.id}  ${dimText(d, c, w.dimensionDecimals)}`);
		s += section('变量', `<label class="field text-area"><span>每行一个 名称=公式</span><textarea data-field="variables" rows="6" spellcheck="false">${esc(f.variables)}</textarea></label>${
			ids.length ? `<div class="section-text">${ids.map(esc).join('<br>')}</div>` : ''
		}${buttons(btn('apply', '应用方程', true), btn('cancel', '取消'))}`);
	}
	else if (tool === 'picture') {
		const pictures = d.pictures || [];
		const pic = pictures.find(p => p.id === f.pictureId);
		const size = n => w.dimensionDecimals == null ? format(n, d.unit) : fmt(n);
		const length = (k, name) => field(k, name, f.entered[k] ? f[k] : size(readParameter(f[k], d.unit, 'length')), d.unit);
		if (w.special === 'calibratePicture' && pic) {
			const hint = ['在图片上选取第一个点，缩放时此点固定。', '选取第二个点，例如另一个孔的圆心。', '输入实际距离，预览缩放结果。'];
			let body = `<div class="section-text">${hint[picks.length]}</div>`;
			if (picks.length === 2) {
				body += `<div class="definition-row"><span>当前距离</span><strong>${size(dist(...picks))} ${d.unit}</strong></div>
					${fieldF('length', '实际距离')}
					<div class="section-text" data-calibration-result aria-live="polite"></div>`;
			}
			s += section(`两点校准 · ${picks.length}/2`, body)
				+ buttons(picks.length === 2 ? btn('apply', '应用校准', true) : '', picks.length ? btn('calibratePicture', '重选') : '', btn('cancelCalibration', '取消'));
		}
		else {
			const picker = pic ? chooseF('pictureId', '图片', pictures.map(pic => [pic.id, pic.name])) : '';
			s += section('参考图片', `${picker}<input type="file" id="sketchPictureFile" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
				${buttons(btn('importPicture', '导入图片', !pic), pic ? btn('locatePicture', '定位图片') : '')}`);
			if (pic) {
				const dims = length('pictureWidth', '宽度') + length('pictureHeight', '高度') + fieldF('pictureScale', '比例 %');
				s += buttons(btn('tracePicture', '识别板框…'));
				s += section('等比缩放', `${dims}<div class="section-text">100% 对应宽度 ${size(pic.initialWidth ?? pic.width)} ${d.unit}</div>
					${buttons(btn('calibratePicture', '两点校准'))}
					<div class="section-text">选取已知距离的两点，按实际尺寸缩放。</div>`);
				const origin = length('cx', '左下角 X') + length('cy', '左下角 Y');
				s += section('位置与显示', origin + fieldF('angle', '旋转 °') + fieldF('pictureOpacity', '不透明度 %') + checkF('pictureVisible', '可见'));
				s += buttons(btn('apply', '更新图片', true), btn('deletePicture', '删除图片'));
			}
		}
	}
	else if (tool === 'ink') {
		s += section('笔迹转换', chooseF('inkMode', '输出', [['auto', '自动识别'], ['guide', '构造笔迹'], ['spline', '样条'], ['line', '直线'], ['circle', '圆'], ['arc', '圆弧'], ['polyline', '折线']])
		+ checkF('construction', '构造几何'));
	}
	else if (['path', 'block', 'insertBlock', 'dissolve', 'replace', 'modifySketch', 'noSolveMove', 'detach'].includes(tool)) {
		if (!['insertBlock', 'modifySketch'].includes(tool))
			s += section('选择对象', chips);
		if (tool === 'path' || tool === 'block')
			s += section('组合', fieldF('groupName', '名称'));
		if (tool === 'insertBlock')
			s += section('草图块', chooseF('groupId', '来源', (d.groups || []).filter(g => g.kind === 'block').map(g => [g.id, g.name])) + fieldF('scale', '比例'));
		if (['block', 'insertBlock', 'modifySketch'].includes(tool))
			s += section('基点', fieldF('cx', 'X') + fieldF('cy', 'Y') + btn('center', '在画布拾取'));
		if (tool === 'modifySketch' || tool === 'noSolveMove')
			s += section('平移', fieldF('dx', 'ΔX') + fieldF('dy', 'ΔY'));
		if (tool === 'modifySketch' || tool === 'insertBlock')
			s += section('旋转', fieldF('angle', '角度 °'));
		if (tool === 'noSolveMove')
			s += section('跨选区关系', chooseF('freeCopy', '处理方式', [['false', '解除关系并移动'], ['true', '保留原实体并复制']]));
		if (tool === 'replace')
			s += section('旧实体', checkF('keepOld', '保留为构造几何'));
		s += buttons(btn('apply', '确定', true), btn('cancel', '取消'));
	}
	else if (tool === 'equation') {
		s += section('方程', (variant ? fieldF('formulaX', 'x(t)') : '')
		+ fieldF('formulaY', variant ? 'y(t)' : 'y(x)') + fieldF('domainStart', '区间起值') + fieldF('domainEnd', '区间终值'));
		s += section('定位', fieldF('cx', '原点 X') + fieldF('cy', '原点 Y') + fieldF('angle', 'X 轴方向 °')
		+ checkF('construction', '构造几何') + buttons(btn('apply', w.editing ? '更新曲线' : '绘制曲线', true)));
	}
	else if (tool === 'segment') {
		s += section('选择曲线', chips) + section('等分', fieldF('n', '等分数') + checkF('segmentPoints', '生成草图点')
		+ buttons(btn('apply', '等分', true)));
	}
	else if (tool === 'linear' || tool === 'polar' || tool === 'offset') {
		s += section('种子实体', chips);
		if (tool === 'linear') {
			s += section(
				'方向一',
				fieldF('n', '实例数')
				+ fieldF('pitch', '间距')
				+ fieldF('angle', '方向角 °')
				+ btn('axis1', '拾取方向线')
				+ checkF('reverse', '反向'),
			);
			s += section(
				'方向二',
				checkF('two', '启用方向二')
				+ (f.two
					? fieldF('n2', '实例数')
					+ fieldF('pitch2', '间距')
					+ fieldF('angle2', '方向角 °')
					+ btn('axis2', '拾取方向线')
					+ checkF('reverse2', '反向')
					: ''),
			);
		}
		if (tool === 'polar') {
			const pattern = d.patterns.find(item => item.id === w.editing);
			const linked = patternDrivers(d, pattern).some(([, c]) => d.entities[c.refs[0]]?.construction);
			s += section(
				'旋转中心',
				linked
					? `<div class="definition-row"><span>节圆圆心</span><strong>(${esc(f.cx)}, ${esc(f.cy)}) ${d.unit}</strong></div>`
					: fieldF('cx', 'X') + fieldF('cy', 'Y') + buttons(btn('center', '在画布拾取'), btn('origin', '模型原点')),
			);
			s += section(
				'分布',
				fieldF('n', '实例数')
				+ chooseF('stepMode', '方式', [
					['total', '总角度等分'],
					['step', '逐例角间距'],
				])
				+ fieldF('span', f.stepMode === 'step' ? '角间距 °' : '总角度 °')
				+ checkF('reverse', '反向'),
			);
		}
		if (tool === 'offset') {
			s += section(
				'偏移',
				fieldF('pitch', '有符号距离')
				+ checkF('two', '双向偏移')
				+ (f.two
					? chooseF('cap', '端部', [
							['none', '开放'],
							['line', '直线封端'],
							['round', '圆弧封端'],
						])
					: ''),
			);
		}
		else {
			s += section(
				'跳过实例',
				fieldF('skip', tool === 'linear' ? '列,行' : '序号') + buttons(btn('skip', '在预览中点选')),
			);
		}
		s += buttons(btn('apply', w.editing ? '更新' : '创建', true), btn('cancel', '取消'));
	}
	else if (tool === 'fullyDefine') {
		s += definitionPanel(w);
	}
	else if (tool === 'dim') {
		const types = dimensionTypes(d, ids);
		const type = types.includes(f.dimType) ? f.dimType : types[0];
		s += section('选择对象', chips);
		if (types.length) {
			s += section(
				'尺寸',
				choice('dimType', '类型', [['', '随落点判断'], ...types.map(t => [t, dimNames[t]])], f.dimType)
				+ (radialStyles[type] ? choice('radialStyle', '标注样式', radialStyles[type], f.radialStyle) : '')
				+ checkF('reference', '参考尺寸')
				+ fieldF('dimValue', radians(type) ? '角度 °' : '数值', radians(type) ? 'angle' : type === 'conicRho' ? null : 'length')
				+ buttons(btn('apply', '放置尺寸', true)),
			);
		}
	}
	else if (tool === 'constructionToggle') {
		s += section('选择实体', chips + buttons(btn('apply', '互转', true)));
	}
	else if (relationTools.includes(tool)) {
		s += section('选择对象', chips) + relationSection;
	}
	else if (tool === 'select') {
		if (dim?.dangling) {
			s += section(
				'尺寸失去引用',
				`<div class="section-text">${
					esc(dimNames[dim.type])
				}  ${
					esc(dimText(d, dim, w.dimensionDecimals))
				}</div>${
					buttons(btn('autoRepair', '自动匹配引用', true), btn('repair', '重新选择引用'), btn('delete', '删除'))}`,
			);
		}
		else if (dim) {
			const refs = `<div class="section-text dimension-refs">${dim.reference ? '参考尺寸' : '驱动尺寸'} · ${esc(dim.refs.map(id => refName(d, id)).join(' ↔ '))}</div>`;
			s += section(
				dimNames[dim.type],
				refs + field(
					'editDim',
					'数值',
					dim.expression
						? `=${dim.expression}`
						: w.dimensionDecimals == null
							? dimensionInputValue(d, dim)
							: fixedSketchDecimal(Number(dimensionInputValue(d, dim)), w.dimensionDecimals),
					dimensionUnit(d, dim),
				)
				+ (radialStyles[dim.type] ? choice('editRadialStyle', '标注样式', radialStyles[dim.type], dim.radialStyle || '') : '')
				+ check('editRef', '参考尺寸', dim.reference)
				+ buttons(btn('applyDim', '更新尺寸', true), btn('delete', '删除')),
			);
		}
		else if (k) {
			const drivers = patternDrivers(d, k);
			s += section(
				name(d, k.id),
				`<div class="section-text">${k.seeds.map(i => esc(name(d, i))).join('、')}</div>${
					buttons(btn('editPattern', '编辑参数', true), btn('delete', '删除'))}`,
			);
			if (drivers.length) {
				s += section('孔组尺寸', drivers.map(([title, c]) =>
					`<button type="button" class="definition-row driver-link" data-act="pick-${esc(c.id)}"><span>${title}</span><strong>${esc(dimText(d, c, w.dimensionDecimals))}</strong></button>`).join(''));
			}
		}
		else if (ids.length) {
			if (sel.length > 1)
				s += section('选择对象', chips);
			if (link) {
				const source = sheets(d).find(sheet => sheetId(sheet) === link.sketchReference.sheet);
				const caption = link.broken ? '源几何已失效，保留最近一次的形状。' : `引用 ${source ? sheetName(source) : '其他草图'}`;
				s += section('草图关联', `<div class="section-text">${esc(caption)}</div>${buttons(btn('unlinkSketch', '解除关联'))}`);
			}
			const objects = ids.map(id => d.entities[id]).filter(Boolean);
			if (objects.length) {
				const keys = Object.entries(layers).filter(([key]) => !objects.some(o => o.kind === 'text') || textLayer(key));
				const current = objects[0].layer || 'board';
				const caption = layerLabel(current, objects[0].pcbLayerId);
				const mixed = objects.some(o => layerLabel(o.layer || 'board', o.pcbLayerId) !== caption);
				const linked = d.pcbEdits?.some(edit => edit.members.some(id => ids.includes(id)));
				const placeholder = mixed ? '多个图层' : caption !== layers[current] ? caption : '';
				s += linked
					? `<div class="inspector-layer"><div class="field"><span>原位编辑</span><strong>${mixed ? '多个图层' : swatch(current) + esc(caption)}</strong></div></div>`
					: `<div class="inspector-layer">${choice('entityLayer', '输出层', placeholder ? [['', placeholder], ...keys] : keys, placeholder ? '' : current)}</div>`;
			}
			if (e?.kind === 'text') {
				s += textControls(d, w.textEditing?.id === e.id ? w.textEditing.fields : textEditorFields(d, e), true, w);
				if (e.textStyle?.mode === 'outline')
					s += buttons(btn('dissolveGroup', '解散文字轮廓'));
			}
			const pointEntity = e?.kind === 'point' || (e?.kind === 'text' && !e.textStyle?.path?.length);
			const onlyPoint = ids.length === 1 && (d.points[ids[0]] || (pointEntity && d.points[e.p[0]]));
			if (onlyPoint) {
				s += section(
					'位置',
					field('pointX', 'X', fmt(onlyPoint.x), d.unit)
					+ field('pointY', 'Y', fmt(onlyPoint.y), d.unit)
					+ (ids[0] !== 'O' ? buttons(btn('applyPoint', '更新位置')) : ''),
				);
			}
			if (e && combKinds.includes(e.kind)) {
				extra += section('曲率梳', buttons(btn('toggleComb', e.comb ? '隐藏曲率梳' : '显示曲率梳'))
				+ (e.comb
					? field('combScale', '比例', e.comb.scale) + field('combDensity', '密度', e.comb.density)
					+ buttons(btn('applyComb', '更新曲率梳'))
					: ''));
			}
			if (e?.kind === 'spline' && e.style === 'control' && !link) {
				s += section('样式样条', `${choice('editSplineDegree', '曲线类型', splineDegrees, e.degree ?? 0)
				+ check('editSplineRational', '有理样条', !!e.weights)
				}<div data-spline-weights ${e.weights ? '' : 'hidden'}>${weights(e.p.length, i => e.weights?.[i] ?? 1)}</div>${
					check('editSplineLocal', '局部编辑', e.localEdit)
				}${buttons(btn('applySpline', '更新样条', true))}`);
			}
			if (e?.kind === 'spline' && e.style !== 'control' && !link) {
				const n = e.p.length - 1;
				s += section('端点与连续性', (!e.handles ? buttons(btn('tangents', '编辑端点切线')) : '')
				+ check('splineContinuous', '保持内部曲率连续', e.curvatureContinuous)
				+ field('startCurvature', '起点曲率 1/mm', e.curvatures?.[0] ?? '')
				+ field('endCurvature', '终点曲率 1/mm', e.curvatures?.[n] ?? '')
				+ buttons(btn('applyCurvature', '更新曲率'))
				+ (e.handles
					? buttons(btn('reverseStartTangent', '反转起点切线'), btn('reverseEndTangent', '反转终点切线'), btn('flipStartTangent', '翻转起点切线'), btn('flipEndTangent', '翻转终点切线'), btn('resetTangents', '重置端点切线'))
					: ''));
			}
			if (e?.kind === 'equation')
				s += buttons(btn('editEquation', '编辑方程'));
			if (e?.source)
				s += section('几何来源', `<div class="section-text">PCB 图元 ${esc(e.source)} · 独立副本</div>`);
			const parameters = e && geometryParameters(d, e);
			if (parameters && !link) {
				const circle = e.kind === 'circle';
				const fields = circle ? [...parameters.fields].sort((a, b) => Number(a.key === 'radius') - Number(b.key === 'radius')) : parameters.fields;
				s += section(circle ? '几何参数' : parameters.title, fields.map(({ key, label, value, type }) => field(
					e.kind === 'circle' && key === 'radius' ? 'radius' : `geom-${key}`,
					label,
					parameterDisplay(value, d.unit, type, w.dimensionDecimals),
					fieldUnit(type, d.unit),
				)).join('')
				+ (parameters.summary ? `<p class="section-text">${esc(parameters.summary)}</p>` : '')
				+ buttons(btn(e.kind === 'circle' ? 'applyRadius' : 'applyGeometry', '更新参数', true)));
			}
			extra = buttons(btn('smart', '智能尺寸'), btn('toggleConstruction', '构造 / 轮廓'), btn('delete', '删除'))
				+ relationSection + extra;
		}
	}
	else if (tool === 'dynamicMirror') {
		s += section('镜像轴', `<div class="section-text">在画布中选择直线或中心线。</div>${buttons(btn('cancel', '取消'))}`);
	}
	else if (tool === 'convert') {
		const fromPCB = w.references.some(ref => ref.pcb);
		const references = w.references.map(({ sheet, group, pcb }) => {
			const e = group.e;
			const source = pcb ? layerLabel(e.layer, e.pcbLayerId) : sheetName(sheet);
			return `${source} · ${name(sheet, e.id)}`;
		});
		s += section('转换来源', references.length
			? `<div class="section-text">${references.map(esc).join('、')}</div>`
			: chips);
		s += section('当前草图', checkF('projectConstruction', fromPCB ? '转为构造几何' : '关联几何设为构造几何')
		+ buttons(btn('apply', fromPCB ? '转换到当前草图' : references.length ? '建立关联' : '复制为构造几何', true), btn('cancel', '取消')));
		s += buttons(btn('convertHost', '转换 PCB 中的选择'));
	}
	else {
		const transforming = tool === 'rotate' || tool === 'scale';
		s += section('选择对象', transforming && sel.length > 6 ? `<div class="section-text">已选 ${sel.length} 项</div>` : chips);
		if (tool === 'fillet' || tool === 'chamfer') {
			s += section(
				'参数',
				fieldF('length', tool === 'fillet' ? '半径' : '距离一')
				+ (tool === 'chamfer' && variant === 1
					? fieldF('second', '距离二')
					: tool === 'chamfer' && variant === 2
						? fieldF('angle', '角度 °')
						: ''),
			);
		}
		if (['move', 'copy', 'stretch'].includes(tool))
			s += section('位移', fieldF('dx', 'ΔX') + fieldF('dy', 'ΔY') + buttons(btn('base', '拾取基点和目标')));
		if (transforming) {
			const rotate = tool === 'rotate';
			s += section(rotate ? '旋转中心' : '缩放基点', fieldF('cx', 'X') + fieldF('cy', 'Y')
			+ buttons(btn('center', rotate ? '拾取中心' : '拾取基点'), btn('origin', '模型原点'), btn('selectionCenter', '选区中心')));
			s += section('变换参数', (rotate ? fieldF('angle', '角度 °') : fieldF('scale', '比例因子'))
			+ (f.transformCopy ? '' : checkF('keepRelations', '保持外部关系'))
			+ checkF('transformCopy', '保留原件并复制')
			+ (f.transformCopy ? fieldF('transformCopies', '副本数') : ''));
		}
		if (tool === 'mirror') {
			s += section(
				'镜像轴',
				`<div class="section-text">${w.pickedAxis ? esc(name(d, w.pickedAxis)) : '请选择直线或中心线'}</div>${
					buttons(btn('axis', '拾取镜像轴'))}`,
			);
		}
		if (!['extend', 'split'].includes(tool) && (tool !== 'trim' || variant === 2))
			s += buttons(btn('apply', '确定', true), btn('cancel', '取消'));
	}
	if (tool === 'trim' && variant !== 2)
		s += section('剪裁选项', checkF('protectConstruction', '保留现有构造线') + checkF('keepAsConstruction', '剪掉的部分转为构造线'));
	if (w.issue && tool === 'dim' && !f.reference)
		s += section('尺寸冲突', buttons(btn('makeReference', '改为参考尺寸')));
	const selectedRefs = new Set([...selected, ...ids.flatMap(id => d.entities[id]?.p || [])]);
	const relevant = d.constraints.filter(
		c =>
			!c.internal
			&& (selected.has(c.id)
				|| c.refs.some(id => selectedRefs.has(id))
				|| (!sel.length && ['select', 'relations'].includes(tool))),
	);
	if (relevant.length && tool !== 'fullyDefine') {
		s += section(
			'尺寸与关系',
			relevant.map((c) => {
				const status = c.dangling ? ' · 引用失效' : partial.includes(c.id) ? ' · 部分冗余' : redundant.includes(c.id) ? ' · 冗余' : c.dimension && c.reference ? ' · 参考' : '';
				const refs = c.refs.filter(id => !selected.has(id));
				const pointLabel = id => e && pointRoles[e.kind] && e.p.includes(id) ? pointRoles[e.kind][e.p.indexOf(id)] : refName(d, id);
				const value = c.dimension ? dimText(d, c, w.dimensionDecimals) : refs.map(pointLabel).join('、');
				return listItem(c.id, (dimNames[c.type] || relationNames[c.type] || '几何关系') + status, c.dimension ? 'dim' : c.type, value, selected.has(c.id));
			}).join(''),
		);
	}
	if (tool === 'select' && d.groups?.length) {
		const found = d.groups.some(g => g.seeds.some(id => sel.includes(id)));
		s += section('草图块与路径', d.groups.map(g => buttons(btn(`group-${g.id}`, esc(g.name)))).join('')
		+ (found ? buttons(btn('dissolveGroup', '解散所选组合')) : ''));
	}
	if (['select', 'relations'].includes(tool) && d.repairQueue?.length) {
		s += section('待修复关系', d.repairQueue.map(c =>
			`<div class="section-text">${esc(relationNames[c.type] || c.type)} · ${esc(c.id)}</div>${
				buttons(btn(`repairRelation-${c.id}`, '自动匹配'), btn(`discardRelation-${c.id}`, '忽略'))}`).join(''));
	}
	if (tool === 'select') {
		const entities = Object.values(d.entities);
		if (entities.length) {
			const count = w.contourReport?.doc === d && !w.geometryIssue ? w.contourReport.count : null;
			const message = count === null ? '' : count ? `${count} 个闭合轮廓或区域` : '无需闭合的图层';
			const result = w.geometryIssue && !w.geometryIssue.at
				? `<div class="inspector-result inspector-warning">${esc(w.geometryIssue.message)}</div>`
				: message ? `<div class="inspector-result">${glyph('check')}${message}</div>` : '';
			s += section('草图检查', result + buttons(btn('checkContours', '检查轮廓是否闭合'), btn('fullyDefine', '完全定义草图')));
		}
		else {
			s += '<div class="section-text inspector-empty">选择绘制工具开始草图</div>';
		}
	}
	inspectorPanels(root)(w, s + extra, entityTree(d, selected));
}

export { name, relationTools, renderPanel };
