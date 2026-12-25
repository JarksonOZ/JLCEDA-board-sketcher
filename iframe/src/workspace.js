import { relationTypes } from './auto-relations.js';
import { createAutomation } from './automation.js';
import { dimensionInputValue, dimensionSymbol, dimensionUnit, drawScene, radialStyles, revealAdditions, world } from './canvas.js';
import { attachChrome } from './chrome.js';
import {
	clicksRequired,
	corner,
	cut,
	drawEntity,
	drawingTools,
	erase,
	extend,
	merge,
	mirror,
	segmentGeometry,
	splineWeight,
	transform,
	variants,
	wrapTextRotation,
} from './commands.js';
import { locksForRound, problems, solveEdit, validateDerivedGeometry } from './constraint-review.js';
import { detectDefinitionGroups } from './definition-groups.js';
import { previewDefinition } from './definition-preview.js';
import { definitionScope } from './definition-scope.js';
import { detachGeometry, dissolveGeometry, independentMove, insertBlock, makeGroup, relocateSketch, repairDimension, repairRelation, replaceGeometry, shadeContours, sketchStroke } from './draft-tools.js';
import { curveDomain, equationSymbols, sketchExpression } from './equations.js';
import { openFeatures } from './feature-dialog.js';
import { bindFullscreen, legacyViewport } from './fullscreen.js';
import { applyGeometryParameters, geometryParameters, parameterDisplay, readParameter } from './geometry-parameters.js';
/* global eda */
import {
	add,
	blank,
	clamp,
	copy,
	curvatureFrame,
	curvePieces,
	dir,
	dist,
	dot,
	entity,
	entityPoints,
	format,
	intersections,
	L,
	mix,
	mul,
	nearestPiece,
	nearLine,
	numberInput,
	outlines,
	patternTransforms,
	perp,
	point,
	polar,
	rule,
	samples,
	sub,
	unit,
	validate,
	xy,
} from './geometry.js';
import { bindMouseGestures } from './gestures.js';
import { decodeSource, openHost } from './host.js';
import { inferPCBRelations } from './import-relations.js';
import { refName, relationTools, renderPanel, setSectionOpen } from './inspector.js';
import { layerRole } from './layer-colors.js';
import { loadNative } from './native.js';
import { drawNumericEntity, numericDrawingFields, numericFamilies } from './numeric-drawing.js';
import { layerLabel, layers, pcbOutputs, readLayerName, textLayer } from './pcb-layers.js';
import { openPictureTrace } from './picture-dialog.js';
import { newTraceSheet } from './picture-trace.js';
import { placementSummary } from './placement-summary.js';
import { featureCandidates } from './reconstruction.js';
import { reviewConstraints } from './repair-dialog.js';
import {
	activateSheet,
	addSheet,
	deleteSheet,
	importPCBEdits,
	projectEntities,
	referenceSnapSketch,
	replaceBoardGeometry,
	reserveSheetIds,
	setSheetVisible,
	sheetId,
	sheetName,
	sheets,
	sheetVisible,
	syncSketchReferences,
	visibleReferences,
} from './sheets.js';
import { keyChord, shortcutAction, shortcutLabel, viewActions } from './shortcuts.js';
import { copySketchSelection, cutSketchSelection, pasteSketchSelection } from './sketch-clipboard.js';
import { calibratePicture, dragPicture, pictureContains, pictureCorners } from './sketch-picture.js';
import { transformSketch } from './sketch-transform.js';
import { nearestSketchPoint, pointSnapPixels, snapCandidates, snapLabel } from './snaps.js';
import {
	addConcentricGroup,
	angleGeometry,
	createRelation,
	ctr,
	dimensionTypes,
	dimNames,
	ends,
	entityMobility,
	makeDimension,
	measure,
	rad,
	radians,
	relationNames,
	selectionDof,
	setDimensionValue,
	smartDimensionType,
	solveModel,
	vector,
} from './solver.js';
import { importTextFont, loadTextFonts } from './text-fonts.js';
import { outlineText, setTextDocumentName, textEditorFields, textFromFields, textPath } from './text-layout.js';
import { physicalBox } from './topology.js';
import { applyTrimRanges, buildTrimIndex, chooseTrim, nearestTrimTarget, previewTrim, sweepTrim } from './trim.js';

const $ = id => document.getElementById(id);
const canvas = $('drawing');
const stage = $('stage');
const detail = $('detail');
const dimensionEditor = $('dimensionEditor');
const dimensionEditValue = $('dimensionEditValue');
const dimensionEditError = $('dimensionEditError');
const recentVariants = new Map();
const w = {
	d: blank(),
	tool: 'select',
	sel: [],
	referenceSelection: [],
	nativeFonts: ['default'],
	textEditing: null,
	f: {},
	variant: 0,
	picks: [],
	editing: null,
	mirrorAxis: null,
	detachTarget: null,
	sketchClipboard: null,
	special: '',
	health: { dof: 0, redundant: [] },
};
const undo = [];
const redo = [];
let ui;
let automation;
let host;
let native;
let edaApi = null;
let dimensionEdit = null;
let dimensionTap = null;
let ready = false;
let placing = false;
let placementApproval = null;
let placementBook = null;
let placementDraft = null;
let previewSerial = 0;
let drag = null;
let cursor = null;
let snapMark = null;
let pointerRaw = null;
let overDimension = false;
let dimensionCurves;
let dimensionPoints;
let referenceCache;
let pcbReference;
let referenceSheet;
let layerRequest = 0;
const pointPickTools = new Set(['dim', ...relationTools, 'stretch', 'fillet', 'chamfer']);
let altHeld = false;
let snapGroupKey = '';
let snapIndex = 0;
let heldGuides = [];
let trimHighlight = null;
let trimIndex = null;
function trimGeometry() {
	if (trimIndex?.d !== w.d || trimIndex.protectConstruction !== w.f.protectConstruction)
		trimIndex = buildTrimIndex(w.d, w.f.protectConstruction);
	return trimIndex;
}
let space = false;
let previewDoc = null;
let motionCache;
let repairPreview = null;
let zoom = 1;
let center = xy(32, 19);
const current = () => previewDoc || w.d;
function view() {
	const width = stage.clientWidth || 650;
	const h = stage.clientHeight || 440;
	const s = Math.min(width / 100, h / 64) * zoom;
	return { w: width, h, s, ox: width / 2 - center.x * s, oy: h / 2 + center.y * s };
}
function local(e) {
	const b = canvas.getBoundingClientRect();
	return xy(e.clientX - b.left, e.clientY - b.top);
}
const val = n => format(n, w.d.unit);
const entered = (value, type = 'length', u = w.d.unit) => readParameter(value, u, type, ui?.prefs.dimensionDecimals);
const mm = k => readParameter(w.f[k], w.d.unit, 'length', w.f.entered?.[k] ? ui.prefs.dimensionDecimals : null);
const angle = k => readParameter(w.f[k], w.d.unit, 'angle', w.f.entered?.[k] ? ui.prefs.dimensionDecimals : null);
const selectedEntities = () => w.sel.filter(id => w.d.entities[id]);
function pickedMirrorAxis() {
	if (w.tool !== 'mirror')
		return null;
	const ids = selectedEntities();
	const guides = ids.filter(id => w.d.entities[id].kind === 'line' && w.d.entities[id].construction);
	const axis = w.f.axis || (guides.length === 1 ? guides[0] : ids.length > 1 ? ids.at(-1) : null);
	return w.d.entities[axis]?.kind === 'line' ? axis : null;
}
const geometryRefs = () => w.sel.filter(id => w.d.entities[id] || w.d.points[id]);
const transforming = () => w.tool === 'rotate' || w.tool === 'scale';
const transformRefs = () => w.sel.filter(id => w.d.entities[id] || w.d.points[id] || w.d.patterns.some(k => k.id === id));
function mergeSelection(base, ids, toggle) {
	if (!toggle)
		return [...new Set([...base, ...ids])];
	const next = base.slice();
	for (const id of ids) {
		const at = next.indexOf(id);
		if (at >= 0)
			next.splice(at, 1);
		else
			next.push(id);
	}
	return next;
}
function loopMembers(d, id, rings) {
	// 按住 Shift 点击时，沿当前边选择所在闭环，操作与 SOLIDWORKS 的相切链和闭环选择一致。
	// 若该边不属于任何闭环，则只选中该边。
	if (!d.entities[id] && !d.patterns.some(p => p.id === id))
		return [id];
	try {
		const ring = (rings || shadeContours(d)).find(parts => parts.some(p => p.owner === id));
		if (ring)
			return [...new Set(ring.map(p => p.owner))];
	}
	catch { /* 遇到分叉或开放的连通图形时，没有可选闭环。 */ }
	return [id];
}
function allSelectable(d) {
	// 只列出实体、阵列和独立草图点。实体所属的点可通过该实体访问，
	// 无需将每个点单独列为选中项。
	const owned = new Set(Object.values(d.entities).flatMap(entityPoints));
	for (const c of d.constraints) {
		if (c.pasteOrigin)
			owned.add(c.refs[0]);
	}
	return [
		...Object.keys(d.entities),
		...d.patterns.map(pattern => pattern.id),
		...Object.keys(d.points).filter(id => id !== 'O' && !owned.has(id)),
	];
}
const aval = n => Number(((n * 180) / Math.PI).toFixed(7));
function say(s, error = false) {
	$('hint').textContent = s;
	$('hint').title = s;
	$('hint').classList.toggle('error', error);
}
let previewError = '';
let previewErrorAt = 0;
async function readNativeFonts(api) {
	const fonts = await Promise.resolve()
		.then(() => api?.sys_FontManager?.getFontsList?.())
		.catch(() => null);
	if (!Array.isArray(fonts))
		return null;
	return ['default', ...new Set(fonts.filter((font) => {
		return typeof font === 'string' && font !== 'default';
	}))];
}
let fontsCheckedAt = 0;
let fontsBusy = false;
async function ensureNativeFonts(force = false) {
	// 每次绘制面板都检查会频繁调用客户端，而每次检查又重绘会形成循环。
	// 限制检查频率，并仅在列表实际变化时重绘。
	if (fontsBusy || (!force && Date.now() - fontsCheckedAt < 3000))
		return;
	fontsBusy = true;
	fontsCheckedAt = Date.now();
	try {
		const next = await readNativeFonts(edaApi);
		if (!next)
			return;
		const changed = next.length !== w.nativeFonts.length || next.some((font, i) => font !== w.nativeFonts[i]);
		w.nativeFonts = next;
		if (changed)
			panel();
	}
	finally {
		fontsBusy = false;
	}
}
async function refreshNativeFonts() {
	fontsCheckedAt = Date.now();
	const fonts = await readNativeFonts(edaApi);
	if (!fonts)
		throw new Error('无法读取 EDA 字体列表，已保留原字体列表');
	w.nativeFonts = fonts;
	panel();
	say(`已读取 ${w.nativeFonts.length} 个 EDA 字体`);
}
function reportPreviewError(error) {
	// 每次指针事件都会调用 draw()。仅在错误原因变化时提示，并保留上次消息，
	// 避免预览反复变化时状态栏和弹出通知不断刷新。
	const message = error?.message || String(error);
	if (message === previewError)
		return;
	previewError = message;
	previewErrorAt = Date.now();
	say(message, true);
	ui?.toast?.(message, 'error');
}
function clearPreviewError() {
	// 短暂保留提示，防止预览交替变化时提示栏逐帧闪烁。
	if (!previewError || Date.now() - previewErrorAt < 900)
		return;
	previewError = '';
	say(ui.cmds[w.tool]?.name || '');
}
function logFailure(error) {
	try {
		edaApi?.sys_Log?.add?.(`板框草图：${error?.message || error}`, 'error');
	}
	catch { /* 记录日志失败时仍须保留原始错误。 */ }
	fail(error);
}
function geometryDetails(error) {
	const ids = new Set(error.ids.filter(Boolean));
	for (const e of Object.values(w.d.entities)) {
		if (e.p.some(id => ids.has(id)))
			ids.add(e.id);
	}
	const issue = { ids: [...ids], at: error.at, message: error.message };
	if (!error.contact)
		return issue;
	const first = w.d.entities[error.ids[0]];
	const layer = first ? layerLabel(first.layer || 'board', first.pcbLayerId) : '轮廓';
	const type = { cross: '交叉', touch: '相切或端点接触', overlap: '重叠' }[error.contact.kind];
	const pair = error.similarContours;
	issue.title = `${layer} · ${pair ? '疑似重复轮廓' : type}`;
	issue.detail = error.ids.map(id => refName(w.d, id)).join(' 与 ') + (pair ? ` ${type}` : '');
	issue.message = `${issue.title}，${issue.detail}，X ${val(issue.at.x)}，Y ${val(issue.at.y)} ${w.d.unit}`;
	// 阵列实例、共用实体不能作为两条独立闭环交给删除命令。
	if (pair && pair.flat().every(id => w.d.entities[id]) && !pair[0].some(id => pair[1].includes(id)))
		issue.contours = pair.slice().sort((a, b) => a.length - b.length);
	return issue;
}
function reviewContours() {
	try {
		pcbOutputs(canvasSketch(w.d));
	}
	catch (error) {
		if (error.ids)
			return geometryDetails(error);
	}
	return null;
}
function fail(error) {
	if (error?.review)
		return showRepair(error.review, error.message);
	if (error?.conflicts) {
		const ids = error.conflicts;
		const refs = ids.flatMap(id => w.d.constraints.find(c => c.id === id)?.refs || []);
		w.conflicts = [...new Set([...w.sel, ...refs])];
		w.issue = '约束冲突';
		panel();
		draw();
		$('dof').textContent = '约束冲突';
		$('dof').dataset.state = 'over';
	}
	let message = error?.message || String(error);
	if (error?.ids) {
		w.geometryIssue = geometryDetails(error);
		message = w.geometryIssue.message;
		panel();
		draw();
	}
	say(message, true);
	ui?.toast?.(message, 'error');
}
function guard(fn) {
	try {
		const r = fn();
		if (r?.catch)
			r.catch(logFailure);
		return r;
	}
	catch (e) {
		logFailure(e);
	}
}
function remember(d) {
	undo.push(d);
	if (undo.length > 80)
		undo.shift();
	redo.length = 0;
}
let saveTimer = 0;
let savePending = false;
let saveRevision = 0;
let savedRevision = 0;
function flushSave(retry = true) {
	if (saveTimer) {
		clearTimeout(saveTimer);
		saveTimer = 0;
	}
	if (!savePending || !host)
		return;
	savePending = false;
	const revision = ++saveRevision;
	host.save(copy(w.d)).then(() => {
		savedRevision = Math.max(savedRevision, revision);
		if (revision === saveRevision && $('hint').textContent === '草图保存失败')
			say('草图已重新保存');
	}).catch((error) => {
		if (revision !== saveRevision)
			return;
		if (error?.message === '草图保存失败') {
			savePending = true;
			if (retry) {
				saveTimer = setTimeout(() => flushSave(false), 400);
				return;
			}
		}
		logFailure(error);
	});
}
function save() {
	automation.changed();
	if (!host)
		return;
	// save() 只在每次提交编辑后执行，无需逐帧调用，因此可以立即写入。
	// host.save 已将写入操作串行化。若推迟保存，而客户端又在触发 pagehide 前
	// 就销毁了 iframe，最后一次编辑可能丢失。
	savePending = true;
	flushSave();
}
let drawFrame = 0;
function scheduleDraw() {
	if (drawFrame)
		return;
	drawFrame = requestAnimationFrame(() => {
		drawFrame = 0;
		draw();
	});
}
function validSelection(d, ids) {
	if (!sheetVisible(d))
		return [];
	return ids.filter(
		id =>
			d.entities[id]
			|| d.points[id]
			|| d.patterns.some(k => k.id === id)
			|| d.constraints.some(c => c.id === id),
	);
}
function resetSheetTargets(next) {
	if (sheetId(w.d) !== sheetId(next) || !sheetVisible(next)) {
		w.mirrorAxis = null;
		w.detachTarget = null;
	}
	else {
		w.mirrorAxis = activeMirror(next);
		if (!next.entities[w.detachTarget])
			w.detachTarget = null;
	}
}
function accept(d, result, nextSelection, tag, { recordHistory = true, synchronized = false } = {}) {
	if (!synchronized) {
		const synced = syncSketchReferences(d, s => solveModel(s, null, native));
		d = synced.book;
		result = synced.health || result;
	}
	if (recordHistory)
		remember(w.d);
	w.conflicts = [];
	w.issue = '';
	const checkGeometry = w.geometryIssue && sheetId(w.d) === sheetId(d);
	w.geometryIssue = null;
	resetSheetTargets(d);
	w.d = d;
	if (checkGeometry && Object.keys(d.entities).length)
		w.geometryIssue = reviewContours();
	w.health = result;
	w.sel = validSelection(d, nextSelection || w.sel);
	save();
	render();
	say(tag);
}
function change(tag, fn, { select = null, move = null, verify = null, review = false } = {}) {
	if (!ready || placing)
		throw new Error('请等待当前操作完成');
	const d = copy(w.d);
	const result = fn(d);
	const health = review ? solveEdit(d, w.health, [result].flat(), native, w.d) : solveModel(d, move, native);
	if (verify)
		verify(d);
	validateDerivedGeometry(d);
	accept(d, health, typeof select === 'function' ? select(result) : select, tag);
	return result;
}
function restore(back) {
	if (placing || !ready)
		return;
	const from = back ? undo : redo;
	const to = back ? redo : undo;
	if (!from.length)
		return;
	const d = reserveSheetIds(from.at(-1), [w.d.sheetSeq]);
	const health = solveModel(d, null, native);
	from.pop();
	to.push(w.d);
	resetSheetTargets(d);
	w.d = d;
	w.geometryIssue = d.pcbReadIssue || w.geometryIssue ? reviewContours() : null;
	w.health = health;
	resetTool('select', []);
	ui.prefs.unit = d.unit;
	save();
	render();
	say(back ? '已撤销' : '已重做');
}
function defaults() {
	return {
		...textEditorFields(w.d),
		x: '0',
		y: '0',
		cx: '0',
		cy: '0',
		n: '4',
		n2: '2',
		pitch: val(10),
		pitch2: val(10),
		angle: '0',
		angle2: '90',
		span: '360',
		stepMode: 'total',
		two: false,
		reverse: false,
		reverse2: false,
		skip: '',
		cap: 'none',
		sides: '6',
		splineDegree: '0',
		splineRational: false,
		rectGuides: 'none',
		slotLength: 'centers',
		rho: '0.5',
		formulaX: 't',
		formulaY: 'sin(x)',
		domainStart: '0',
		domainEnd: '2*pi',
		segmentPoints: false,
		numeric: {},
		entered: {},
		clockwise: false,
		infer: true,
		construction: false,
		protectConstruction: true,
		keepAsConstruction: false,
		reference: false,
		dimType: '',
		dimValue: '',
		radialStyle: '',
		groupName: '',
		groupId: '',
		keepOld: true,
		freeCopy: false,
		inkMode: 'auto',
		pictureId: '',
		projectConstruction: true,
		length: val(5),
		second: val(3),
		dx: val(10),
		dy: '0',
		scale: '2',
		keepRelations: true,
		transformCopy: false,
		transformCopies: '1',
		axis: null,
	};
}
function resetTool(id, sel = w.sel) {
	w.definition = null;
	w.conflicts = [];
	w.issue = '';
	w.tool = id;
	if (id !== 'select' && !relationTools.includes(id))
		w.motionOpen = false;
	w.sel = sel;
	w.referenceSelection = [];
	w.textEditing = null;
	w.variant = id === 'trim' ? 1 : 0;
	trimHighlight = null;
	w.picks = [];
	w.special = '';
	w.editing = null;
	w.repair = null;
	w.dimAnchor = null;
	w.f = defaults();
	if (id === 'rotate' || id === 'chamfer')
		w.f.angle = '45';
	if (id === 'offset')
		w.f.pitch = val(1);
	previewDoc = null;
	snapMark = null;
	snapGroupKey = '';
	dimensionPoints = null;
	heldGuides = [];
	previewError = '';
}
function begin(id, preset = recentVariants.get(id)) {
	if (!ready || placing)
		return;
	if (id !== 'select' && !sheetVisible(w.d)) {
		w.d = setSheetVisible(w.d, sheetId(w.d), true);
		save();
	}
	if (id === 'constructionToggle' && constructionTargets().length) {
		toggleConstruction();
		resetTool('select', w.sel);
		render();
		return;
	}
	if (id === 'dynamicMirror') {
		if (activeMirror(w.d)) {
			w.mirrorAxis = null;
			render();
			say('动态镜像已关闭');
			return;
		}
		if (w.sel.length === 1 && w.d.entities[w.sel[0]]?.kind === 'line') {
			enableDynamicMirror(w.sel[0]);
			return;
		}
		resetTool('dynamicMirror', []);
		render();
		say('拾取用作动态镜像轴的直线或中心线');
		return;
	}
	if (id === 'shaded') {
		change(w.d.shaded ? '已关闭轮廓着色' : '已开启轮廓着色', (d) => {
			d.shaded = !d.shaded;
		});
		return;
	}
	if (id === 'text' && !textLayer(w.d.drawLayer)) {
		w.d = { ...w.d, drawLayer: 'silkTop' };
	}
	resetTool(
		id,
		id === 'select' || drawingTools.includes(id) ? [] : ['rotate', 'scale'].includes(id) ? transformRefs() : geometryRefs(),
	);
	if (id === 'fullyDefine') {
		w.sel = selectedEntities();
		w.f.defineScope = w.sel.length ? 'selection' : 'all';
		w.f.defineMode = 'smart';
		w.f.defineDatumX = w.f.defineDatumY = 'O';
		w.f.defineSideX = w.f.defineSideY = 'auto';
		w.f.defineRelations = [...relationTypes];
		w.f.defineGroups = [];
		ui.prefs.rightOpen = true;
	}
	if (id === 'variables')
		w.f.variables = w.d.variables || '';
	if (transforming())
		ui.prefs.rightOpen = true;
	if (id === 'insertBlock')
		w.f.groupId = w.d.groups?.find(g => g.kind === 'block')?.id || '';
	if (id === 'picture') {
		w.sel = [];
		ui.prefs.rightOpen = true;
		pictureFields(w.d.pictures?.[0]);
	}
	if (preset !== undefined && variants[id]?.[preset]) {
		w.variant = preset;
		recentVariants.set(id, preset);
	}
	if (id === 'equation' && w.variant === 1)
		w.f.formulaY = 'sin(t)';
	render();
	showToolStep(preset !== undefined);
}
function showToolStep(showVariant) {
	const id = w.tool;
	const mode = showVariant && variants[id]?.[w.variant];
	say(['line', 'construction'].includes(id) && w.variant === 2
		? '先指定中点，再指定任一端点或输入总长度。'
		: mode ? `${mode} · ${ui.cmds[id].step}` : ui.cmds[id].step);
}
function updateSheetOptions(select, book, selected) {
	const all = sheets(book);
	select.replaceChildren(...all.map(s => new Option(sheetName(s), sheetId(s))));
	select.value = selected;
}
function renderSheetMenu() {
	const menu = $('sheetMenu');
	const id = sheetId(w.d);
	const all = sheets(w.d);
	const toggle = $('sheetVisibility');
	toggle.innerHTML = ui.icon(sheetVisible(w.d) ? 'eye' : 'eyeOff');
	$('sheetPickerName').textContent = sheetName(w.d);
	$('sheetPicker').title = `切换草图 · ${sheetName(w.d)}`;
	toggle.title = sheetVisible(w.d) ? '隐藏当前草图' : '显示当前草图';
	toggle.setAttribute('aria-label', toggle.title);
	toggle.setAttribute('aria-pressed', String(sheetVisible(w.d)));
	const rows = all.map((sheet) => {
		const visible = sheetVisible(sheet);
		const row = document.createElement('div');
		row.className = 'sheet-row';
		const eye = document.createElement('button');
		eye.className = 'compact sm';
		eye.dataset.sheetEye = sheetId(sheet);
		eye.innerHTML = ui.icon(visible ? 'eye' : 'eyeOff');
		eye.title = `${visible ? '隐藏' : '显示'} ${sheetName(sheet)}`;
		eye.setAttribute('aria-label', eye.title);
		eye.setAttribute('aria-pressed', String(visible));
		const open = document.createElement('button');
		open.className = 'sheet-open';
		open.dataset.sheetOpen = sheetId(sheet);
		open.textContent = sheetName(sheet);
		open.title = `${sheetName(sheet)}（右键重命名或删除）`;
		open.setAttribute('aria-current', String(sheetId(sheet) === id));
		row.dataset.sheetRow = sheetId(sheet);
		row.append(eye, open);
		return row;
	});
	menu.replaceChildren(...rows);
}
function deleteSheetNow(id) {
	const all = sheets(w.d);
	const target = all.find(sheet => sheetId(sheet) === id);
	if (!target)
		throw new Error('草图不存在');
	if (all.length < 2)
		throw new Error('至少保留一张草图，可清空内容或隐藏它');
	const wasActive = sheetId(w.d) === id;
	// deleteSheet 返回新文档，不能按 change() 的原地修改流程处理。
	// 这里沿用切换草图时接收新文档的流程。
	const next = deleteSheet(copy(w.d), id);
	const health = solveModel(next, null, native);
	resetTool('select', []);
	accept(next, health, [], `已删除草图 ${sheetName(target)}`);
	if (wasActive)
		fit();
}
function showSheetRowMenu(event, id, title) {
	const menu = $('sheetRowMenu');
	menu.dataset.sheet = id;
	const remove = menu.querySelector('[data-sheet-action=delete]');
	remove.disabled = sheets(w.d).length < 2;
	remove.title = remove.disabled ? '至少保留一张草图' : `删除 ${title}`;
	menu.style.left = '0px';
	menu.style.top = '0px';
	menu.showPopover();
	const rect = menu.getBoundingClientRect();
	menu.style.left = `${Math.max(4, Math.min(event.clientX, innerWidth - rect.width - 4))}px`;
	menu.style.top = `${Math.max(4, Math.min(event.clientY, innerHeight - rect.height - 4))}px`;
	menu.querySelector('[data-sheet-action=rename]').focus();
}
function promptSheetName() {
	$('sheetNameInput').value = sheetName(w.d);
	$('dialogSheetName').returnValue = '';
	$('dialogSheetName').showModal();
	$('sheetNameInput').select();
}
function requestDeleteSheet(id) {
	const all = sheets(w.d);
	if (all.length < 2)
		throw new Error('至少保留一张草图，可清空内容或隐藏它');
	const target = all.find(sheet => sheetId(sheet) === id);
	if (!target)
		throw new Error('草图不存在');
	$('sheetDeleteName').textContent = sheetName(target);
	const dialog = $('dialogSheetDelete');
	dialog.dataset.sheet = id;
	dialog.returnValue = '';
	dialog.showModal();
}
function switchSheet(next) {
	if (placing || !ready)
		return;
	const id = sheetId(next);
	const recordHistory = !sheets(w.d).some(sheet => sheetId(sheet) === id && sheetVisible(sheet));
	next = copy(setSheetVisible(next, id, true));
	const health = solveModel(next, null, native);
	resetTool('select', []);
	accept(next, health, [], sheetName(next), { recordHistory });
	fit();
}
function canvasSketch(d) {
	return sheetVisible(d) ? d : { ...d, points: { O: d.points.O }, entities: {}, constraints: [], patterns: [], pictures: [], groups: [] };
}
const editKeys = () => ui.prefs.readLayersEnabled ? ui.prefs.editLayers : [];
// 只有显式绑定的原图元才进入当前草图。叠加显示的 PCB 数据保持独立，
// 撤销编辑或切换草图时也不例外。
async function reloadLayers(action = 'refresh') {
	const request = ++layerRequest;
	const page = sheetId(w.d);
	const previous = w.d;
	referenceSheet = page;
	const selected = ui.prefs.readLayersEnabled ? ui.prefs.readLayers : [];
	const editing = editKeys();
	w.referenceSelection = w.referenceSelection.filter(key => !key.startsWith('pcb/'));
	if (!host)
		return;
	host.setEditableLayers(editing);
	const currentRequest = () => request === layerRequest && sheetId(w.d) === page;
	try {
		const { draft, warnings } = selected.length || action === 'reread'
			? await host.readLayers(selected, page, action === 'refresh' ? [] : editing, previous)
			: { draft: null, warnings: [] };
		if (!currentRequest())
			return;
		pcbReference = draft;
		referenceCache = null;
		if (warnings.length) {
			const more = warnings.length > 3 ? `（另有 ${warnings.length - 3} 条提示）` : '';
			ui.toast(warnings.slice(0, 3).join('。') + more, 'warn', 9000);
		}
		if (action === 'settings' && previous === w.d && !placing && (editing.length || w.d.pcbEdits?.length || draft?.pcbRetained?.length)) {
			const next = copy(w.d);
			if (importPCBEdits(next, draft, editing)) {
				inferPCBRelations(next, Object.keys(next.entities).filter(id => !previous.entities[id]), native);
				const health = solveModel(next, null, native);
				resetTool('select', []);
				accept(next, health, [], '图层读取模式已更新');
			}
		}
	}
	catch (error) {
		if (action === 'reread')
			throw error;
		if (currentRequest())
			ui.toast(`读取 PCB 参考层失败：${error.message}`, 'warn', 9000);
	}
	if (ready && currentRequest())
		draw();
	return pcbReference;
}
function referenceView() {
	if (referenceCache?.book !== w.d) {
		const references = visibleReferences(w.d);
		if (pcbReference) {
			const active = new Set((w.d.pcbEdits || []).map(e => e.id));
			for (const group of outlines(pcbReference, true)) {
				if (!active.has(group.e.source))
					references.set(`pcb/${encodeURIComponent(group.id)}`, { sheet: pcbReference, group, pcb: true });
			}
		}
		referenceCache = { book: w.d, references, snapping: referenceSnapSketch(canvasSketch(w.d), references) };
	}
	return referenceCache;
}
function scheduleDefinition() {
	const { defineMode: mode, defineScope: scope, defineDatumX: datumX, defineDatumY: datumY, defineSideX: sideX, defineSideY: sideY } = w.f;
	const selection = scope === 'selection' || scope === 'loop' ? selectedEntities() : [];
	const groupKey = JSON.stringify([mode, scope, selection]);
	const previous = w.definition;
	const reuse = previous?.doc === w.d && previous.groupKey === groupKey;
	if (!reuse && previous)
		w.f.defineGroups = [];
	const confirmed = [...w.f.defineGroups];
	const options = { scope, mode, selection, datumX, datumY, sideX, sideY, dimensionDecimals: ui.prefs.dimensionDecimals, relations: w.f.defineRelations };
	const key = JSON.stringify([options, confirmed]);
	if (w.definition?.doc === w.d && w.definition.key === key)
		return;
	const request = { doc: w.d, key, groupKey, candidates: reuse ? previous.candidates : null };
	w.definition = request;
	const stale = () => w.definition !== request || w.tool !== 'fullyDefine' || request.doc !== w.d;
	setTimeout(async () => {
		if (stale())
			return;
		try {
			const ids = definitionScope(request.doc, scope, selection, w.health);
			if (mode === 'parametric' && !request.candidates) {
				request.candidates = detectDefinitionGroups(request.doc, ids);
				panel(request);
			}
			const groups = request.candidates?.filter(group => confirmed.includes(group.id)) || [];
			options.viewport = view();
			options.offset = 26 / options.viewport.s;
			request.plan = await previewDefinition(request.doc, w.health, options, ids, groups, native, stale);
		}
		catch (error) {
			request.error = error.message;
		}
		if (!stale()) {
			panel(request);
			draw();
		}
	}, 55);
}
function panel(completed) {
	if (w.tool === 'fullyDefine' && ready) {
		scheduleDefinition();
		const plan = w.definition.plan;
		const badge = $('dof');
		const count = plan?.health.dof ?? w.health.dof;
		badge.textContent = plan && plan.added.length
			? `预览 · ${count ? `剩余 ${count} 自由度` : '完全定义'}`
			: `原草图 · ${w.health.dof} 自由度`;
		badge.dataset.state = plan ? (count ? 'under' : 'full') : sketchState();
		badge.title = badge.textContent;
	}
	w.cmds = ui.cmds;
	$('inspectorTitle').textContent = w.tool === 'select' ? '属性' : ui.cmds[w.tool].name;
	const references = w.referenceSelection.map(key => referenceView().references.get(key)).filter(Boolean);
	const health = sheetVisible(w.d) ? w.health : { redundant: [] };
	const targets = sheetVisible(w.d) && (w.tool === 'select' || relationTools.includes(w.tool)) ? geometryRefs() : [];
	const key = targets.join(',');
	if (key && (motionCache?.doc !== w.d || motionCache.key !== key)) {
		if (targets.length === 1) {
			motionCache = { doc: w.d, key, motion: entityMobility(w.d, targets[0]) };
		}
		else {
			const items = new Map();
			const dof = selectionDof(w.d, targets, items);
			motionCache = { doc: w.d, key, motion: { dof, items } };
		}
	}
	w.mobility = key ? motionCache.motion : null;
	renderPanel(detail, { ...w, health, d: canvasSketch(w.d), pickedAxis: pickedMirrorAxis(), references, dimensionDecimals: ui.prefs.dimensionDecimals, pasteKey: shortcutLabel(ui.prefs.shortcuts.paste) }, !!completed && completed === w.definition);
	for (const item of detail.querySelectorAll('[data-act^="pick-"]')) {
		item.classList.toggle('has-error', [...(w.conflicts || []), ...(w.geometryIssue?.ids || [])].includes(item.dataset.act.slice(5)));
	}
	// 自动更新 EDA 字体列表，避免用户反复点击刷新。
	if (w.tool === 'text' || w.d.entities[w.sel[0]]?.kind === 'text')
		void ensureNativeFonts();
}
function render() {
	if (!ui)
		return;
	if (ready && host && referenceSheet !== sheetId(w.d))
		void reloadLayers();
	ui.prefs.unit = w.d.unit;
	ui.applyStyle();
	ui.refreshControls();
	for (const button of document.querySelectorAll('[data-tool="dynamicMirror"]'))
		button.setAttribute('aria-pressed', String(!!activeMirror(w.d) || w.tool === 'dynamicMirror'));
	for (const button of document.querySelectorAll('[data-tool="shaded"]'))
		button.setAttribute('aria-pressed', String(!!w.d.shaded));
	renderSheetMenu();
	$('drawLayer').value = w.d.drawLayer || 'board';
	$('drawLayerSwatch').style.backgroundColor = `var(--${layerRole($('drawLayer').value || 'board')})`;
	for (const id of ['sheetVisibility', 'sheetPicker', 'drawLayer', 'newSheet', 'deleteSheet', 'renameSheet']) $(id).disabled = !ready || placing;
	$('undo').disabled = !undo.length || placing;
	$('redo').disabled = !redo.length || placing;
	$('place').disabled = !ready || placing;
	$('readBoard').disabled = !ready || placing || !host;
	$('keyParameters').disabled = !ready || placing || !sheetVisible(w.d);
	$('featureCount').hidden = w.lastRecognition?.doc !== w.d || !w.lastRecognition?.count;
	$('restoreBoard').disabled = !ready || placing || !host;
	$('fullscreen').disabled = !ready || placing;
	const stateBadge = $('dof');
	const partial = w.health.partiallyRedundant?.length || 0;
	const redundant = w.health.redundant.length;
	const notes = [redundant && `${redundant} 项冗余`, partial && `${partial} 项部分冗余`].filter(Boolean);
	stateBadge.textContent
		= w.issue
			|| (notes.length
				? `过定义 · ${w.health.dof} 自由度 · ${notes.join('，')}`
				: !Object.keys(w.d.entities).length
						? '空草图'
						: w.health.dof
							? `欠定义 · ${w.health.dof} 自由度`
							: '完全定义');
	stateBadge.dataset.state = sketchState();
	stateBadge.title = `整张草图 · ${stateBadge.textContent} · 点击查看约束诊断`;
	stateBadge.setAttribute('aria-expanded', String(!!w.motionOpen));
	$('solverMode').textContent = w.health.backend ?? '';
	$('solverMode').title = w.health.detail ? `使用补充求解的约束 ${w.health.detail}` : '几何约束求解器';
	$('solverMode').setAttribute('aria-label', `${$('solverMode').textContent} ${w.health.detail ?? ''}`);
	canvas.classList.toggle('tool', w.tool !== 'select' || positioningClipboard());
	panel();
	draw();
}
function activeMirror(d) {
	return d.entities[w.mirrorAxis]?.kind === 'line' ? w.mirrorAxis : null;
}
function enableDynamicMirror(id) {
	w.mirrorAxis = id;
	if (w.tool === 'dynamicMirror')
		resetTool('select', []);
	render();
	say('动态镜像已开启，选择绘制工具开始');
}
function mirrorNew(d, ids) {
	const axis = activeMirror(d);
	return axis ? mirror(d, ids, axis, true) : [];
}
function dissolveSelected() {
	const ids = selectedEntities();
	const groups = w.d.groups?.filter(g => g.seeds.some(id => ids.includes(id))) || [];
	if (!groups.length)
		return change('已解散为独立几何', d => dissolveGeometry(d, w.sel), { select: ids => ids });
	change('已解散组合', (d) => {
		d.groups = d.groups.filter(g => !groups.some(q => q.id === g.id));
		d.constraints = d.constraints.filter(c => c.type !== 'pathLength' || !groups.some(g => g.seeds.every(id => c.refs.includes(id))));
	});
	resetTool('select', ids);
	render();
}
function pictureValues(pic, precision = null) {
	const length = value => parameterDisplay(value, w.d.unit, 'length', precision);
	return {
		cx: length(pic.x),
		cy: length(pic.y),
		pictureWidth: length(pic.width),
		pictureHeight: length(pic.width * pic.ratio),
		pictureScale: String(Number((100 * pic.width / (pic.initialWidth ?? pic.width)).toFixed(5))),
	};
}
function pictureFields(picture) {
	w.special = '';
	w.picks = [];
	w.f.pictureId = picture?.id || '';
	w.f.pictureSizeKey = '';
	if (picture) {
		Object.assign(w.f, {
			...pictureValues(picture),
			angle: aval(picture.angle),
			pictureOpacity: String(Number((picture.opacity * 100).toFixed(5))),
			pictureVisible: picture.visible !== false,
			length: '',
		});
	}
	for (const key of ['cx', 'cy', 'pictureWidth', 'pictureHeight', 'pictureScale', 'angle', 'length'])
		delete w.f.entered[key];
}
function locatePicture(pic, onlyIfClipped = false) {
	if (!pic.visible)
		throw new Error('请先显示图片');
	const [a, b, c, d] = pictureCorners(pic);
	const v = view();
	const width = Math.abs(b.x - a.x) + Math.abs(d.x - a.x);
	const height = Math.abs(b.y - a.y) + Math.abs(d.y - a.y);
	const midpoint = mix(a, c, 0.5);
	if (onlyIfClipped && (Math.abs(midpoint.x - center.x) + width / 2) * v.s < v.w / 2 - 10
		&& (Math.abs(midpoint.y - center.y) + height / 2) * v.s < v.h / 2 - 10) {
		return;
	}
	center = midpoint;
	zoom = clamp(zoom / v.s * 0.8 * Math.min(v.w / width, v.h / height), 0.005, 1000);
}
async function importPicture(file) {
	if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 6000000)
		throw new Error('请选择 6 MB 以内的 PNG、JPEG、WebP 或 GIF 图片');
	const origin = w.d;
	const bitmap = await createImageBitmap(file);
	const ratio = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
	const preview = document.createElement('canvas');
	preview.width = Math.max(1, Math.round(bitmap.width * ratio));
	preview.height = Math.max(1, Math.round(bitmap.height * ratio));
	preview.getContext('2d').drawImage(bitmap, 0, 0, preview.width, preview.height);
	bitmap.close();
	// 线稿优先无损存储，保留细线和孔边缘。照片仍沿用原有的存储上限。
	const lossless = preview.toDataURL('image/png');
	const data = lossless.length <= 600000 && (origin.pictures || []).reduce((sum, pic) => sum + pic.data.length, lossless.length) <= 1000000
		? lossless
		: preview.toDataURL('image/webp', 0.82);
	if (data.length > 600000 || origin !== w.d || w.tool !== 'picture')
		throw new Error('图片超过草图存储限制，或草图已切换');
	const placed = change('已导入草图图片', (d) => {
		d.pictures ??= [];
		if (d.pictures.reduce((sum, p) => sum + p.data.length, data.length) > 1000000)
			throw new Error('本草图图片总大小超出存储限制');
		const picture = { id: `i${++d.seq}`, name: file.name, data, x: 0, y: 0, width: 30, initialWidth: 30, ratio: preview.height / preview.width, angle: 0, opacity: 0.5, visible: true };
		d.pictures.push(picture);
		return picture;
	});
	pictureFields(placed);
	locatePicture(placed, true);
	panel();
	draw();
	say('拖动图片移动，拖动角点等比缩放');
}
function draftPicture() {
	const source = w.d.pictures?.find(pic => pic.id === w.f.pictureId);
	if (!source)
		throw new Error('请先导入草图图片');
	const initialWidth = source.initialWidth ?? source.width;
	let width = source.width;
	if (w.f.pictureSizeKey === 'pictureScale')
		width = initialWidth * readParameter(w.f.pictureScale, w.d.unit, 'ratio') / 100;
	else if (w.f.pictureSizeKey === 'pictureHeight')
		width = mm('pictureHeight') / source.ratio;
	else if (w.f.pictureSizeKey === 'pictureWidth')
		width = mm('pictureWidth');
	const opacity = readParameter(w.f.pictureOpacity, w.d.unit, 'ratio') / 100;
	if (!(width > 1e-7 && Number.isFinite(width * source.ratio) && opacity >= 0 && opacity <= 1))
		throw new Error('图片尺寸须大于零，不透明度须在 0% 至 100%');
	return {
		...source,
		initialWidth,
		width,
		opacity,
		visible: w.f.pictureVisible,
		x: mm('cx'),
		y: mm('cy'),
		angle: w.f.entered.angle ? angle('angle') : source.angle,
	};
}
function commitPicture(pic, message) {
	const d = copy(w.d);
	const i = d.pictures.findIndex(p => p.id === pic.id);
	if (i < 0)
		throw new Error('请重新选择图片');
	d.pictures[i] = pic;
	pictureFields(pic);
	accept(d, w.health, [], message);
}
function applyPicture() {
	const pic = draftPicture();
	if (w.special === 'calibratePicture') {
		if (w.picks.length !== 2)
			throw new Error('请先在图片上选取两个点');
		commitPicture(calibratePicture(pic, ...w.picks, mm('length')), '已校准图片，首点位置保持不变');
	}
	else {
		commitPicture(pic, '已更新草图图片');
	}
}
function picturePreview() {
	let pic = drag?.picturePreview || draftPicture();
	if (w.special !== 'calibratePicture')
		return { pic };
	const [a, b] = w.picks;
	if (!a || !b)
		return { pic, calibration: a && pointerRaw ? [a, pointerRaw] : w.picks };
	if (!w.f.length.trim())
		return { pic, calibration: [a, b] };
	const length = mm('length');
	pic = calibratePicture(pic, a, b, length);
	return { pic, calibration: [a, add(a, mul(unit(sub(b, a)), length))] };
}
function drawingPreview(d, ids) {
	return [...ids, ...mirrorNew(d, ids)].flatMap(id => curvePieces(d, d.entities[id]));
}
function params() {
	const f = w.f;
	const seeds = selectedEntities();
	if (!seeds.length)
		throw new Error('请先选择种子实体');
	const k = { id: w.editing || 'preview', kind: w.tool, seeds };
	if (k.kind === 'offset') {
		const distance = mm('pitch');
		if (Math.abs(distance) < 1e-7)
			throw new Error('偏移距离不能为零');
		return { ...k, distance, both: f.two, cap: f.cap };
	}
	Object.assign(k, { n: Number(f.n), reverse: f.reverse, skip: [] });
	if (k.kind === 'linear') {
		Object.assign(k, {
			pitch: mm('pitch'),
			angle: angle('angle'),
			axisRef: f.axisRef,
			axisRef2: f.axisRef2,
			n2: Number(f.n2),
			two: f.two,
			pitch2: mm('pitch2'),
			angle2: angle('angle2'),
			reverse2: f.reverse2,
		});
	}
	else {
		Object.assign(k, {
			span: angle('span'),
			stepMode: f.stepMode === 'step',
			center: xy(mm('cx'), mm('cy')),
			centerRef: f.centerRef || null,
		});
	}
	const skips = String(f.skip || '')
		.trim()
		.split(/[;；\s]+/)
		.filter(Boolean);
	for (const tok of skips) {
		const parts = tok.replace('，', ',').split(',').map(Number);
		if (
			!parts.every(n => Number.isInteger(n) && n >= 1)
			|| parts.length !== (k.kind === 'linear' ? 2 : 1)
			|| parts[0] > k.n
			|| parts[1] > (k.two ? k.n2 : 1)
			|| parts.every(n => n === 1)
		) {
			throw new Error('跳过实例使用从 1 开始的序号，种子须保留');
		}
		k.skip.push(parts.map(n => n - 1).join(','));
	}
	patternTransforms(k, w.d);
	return k;
}
function patternPreview() {
	if (!['linear', 'polar', 'offset'].includes(w.tool))
		return null;
	try {
		const k = params();
		const d = { ...w.d, patterns: [k] };
		return outlines(d, true).filter(g => g.id === k.id);
	}
	catch {
		return null;
	}
}
function sketchState() {
	if (w.issue === '约束冲突' || w.health.redundant?.length || w.health.partiallyRedundant?.length)
		return 'over';
	if (!Object.keys(w.d.entities).length)
		return 'full';
	return w.health.dof ? 'under' : 'full';
}
function checkSketchContours() {
	w.contourReport = null;
	const d = canvasSketch(w.d);
	// 沿用放置时的分层规则。开放的丝印线段不能用来闭合板框。
	const output = pcbOutputs(d);
	const rings = output.filter(o => o.board || ['slot', 'keepout', 'mask'].includes(o.kind));
	const message = rings.length
		? `轮廓检查通过：${rings.length} 个闭合轮廓或区域`
		: '图层检查通过，当前草图没有需要闭合的轮廓';
	w.geometryIssue = null;
	w.contourReport = { doc: w.d, count: rings.length };
	panel();
	draw();
	say(message);
	ui.toast(message);
}
function draw() {
	if (!ui)
		return;
	if (repairPreview) {
		const { d, result, refs } = repairPreview;
		drawScene(canvas, view(), d, { ...ui.prefs, dimensions: true }, {
			selection: refs,
			conflicts: repairPreview.error ? refs : [],
			fullyDefined: new Set(result.fullyDefined),
			overDefined: new Set(),
			previous: w.d,
			picks: [],
		});
		return;
	}
	const definition = w.tool === 'fullyDefine' && w.definition?.doc === w.d ? w.definition.plan : null;
	const d = canvasSketch(definition?.d || dimensionEdit?.preview || current());
	const v = view();
	if (!drag) {
		let picked = null;
		if (pointerRaw && w.special === 'defineDatum') {
			picked = nearestSketchPoint(d, pointerRaw, 9 / v.s);
		}
		else if (pointerRaw && !altHeld && ui.prefs.snapEnabled) {
			if (snappingNow())
				picked = snap(pointerRaw);
			else if (w.tool !== 'dim' && !overDimension && pointPickTools.has(w.tool))
				picked = nearestSketchPoint(d, pointerRaw, 6 / v.s, undefined, ui.prefs.snap);
		}
		if (!picked?.guides)
			heldGuides = [];
		snapMark = picked?.snapType ? picked : null;
		if (pointerRaw)
			cursor = snapMark || pointerRaw;
	}
	const textFields = w.tool === 'text' ? w.f : w.textEditing?.fields;
	const health = definition?.health || drag?.stats || w.health;
	const redundant = new Set([...(health.redundant || []), ...(health.partiallyRedundant || [])]);
	const related = d.constraints.filter(c => w.sel.includes(c.id)).flatMap(c => c.refs);
	const previewSelection = w.definition?.highlight ?? (definition && w.f.defineScope === 'loop' ? definition.ids : w.sel);
	const ctx = {
		selection: [...previewSelection, ...related, ...(textFields?.textPath || [])],
		definitionPreview: !!definition,
		motion: w.motionOpen && !drag && !dimensionEdit ? w.mobility?.points : null,
		sheetReferences: referenceView().references,
		referenceSelection: w.referenceSelection,
		selectReferences: w.tool === 'convert',
		dimensionSources: w.tool === 'dim' ? new Set(geometryRefs()) : null,
		conflicts: [...(w.conflicts || []), ...(w.geometryIssue?.ids || []), ...d.constraints.filter(c => c.sketchReference && c.broken).map(c => c.refs[0])],
		issueAt: w.geometryIssue?.at,
		picks: w.picks,
		mirrorAxis: w.tool === 'mirror' ? pickedMirrorAxis() : activeMirror(d),
		contours: d.shaded ? shadeContours(d) : [],
		fullyDefined: new Set(health.fullyDefined),
		overDefined: new Set(d.constraints.filter(c => redundant.has(c.id)).flatMap(c => c.refs)),
		ink: drag?.type === 'ink' ? drag.trail : null,
		snap: snapMark,
		trim: w.tool === 'trim' && !drag ? trimHighlight : null,
		trail: drag?.trail,
		box: drag?.type === 'box' && drag.moved ? [drag.start, drag.last] : null,
	};
	try {
		if (positioningClipboard()) {
			const base = w.sketchClipboard.base;
			const paste = w.special === 'paste';
			if (pointerRaw && cursor && !drag && !w.f.pastePinned) {
				w.f.pastePoint = xy(cursor.x, cursor.y);
				for (const [key, value] of [['pasteX', cursor.x], ['pasteY', cursor.y]]) {
					const input = detail.querySelector(`[data-field="${key}"]`);
					w.f[key] = val(value);
					if (input && input !== document.activeElement)
						input.value = ui.prefs.dimensionDecimals == null ? w.f[key] : parameterDisplay(value, d.unit, 'length', ui.prefs.dimensionDecimals);
				}
			}
			let target = w.f.pastePoint;
			try {
				target = clipboardCoordinates();
			}
			catch { /* 用户输入过程中，坐标可能尚未填完整。 */ }
			ctx.clipboard = {
				doc: paste || w.sketchClipboard.cut ? clipboardModel() : null,
				delta: paste ? sub(target, base) : xy(0, 0),
				target,
			};
		}
		if (drawingTools.includes(w.tool) && w.picks.length && cursor) {
			const picks = [...w.picks, localPick(cursor)];
			const n = clicksRequired(w.tool, w.variant);
			if (picks.length === n || w.tool === 'spline') {
				try {
					const draft = copy(d);
					const ids = drawEntity(draft, w.tool, w.variant, picks, w.f);
					ctx.preview = drawingPreview(draft, ids);
				}
				catch {}
			}
			if (!ctx.preview)
				ctx.preview = [L(w.picks.at(-1), cursor)];
		}
		if (numericFamilies.includes(w.tool) && Object.keys(w.f.numeric).length) {
			try {
				const draft = copy(d);
				const ids = drawNumericEntity(draft, w.tool, w.variant, w.picks, w.f, ui.prefs.dimensionDecimals);
				ctx.preview = drawingPreview(draft, ids);
			}
			catch { /* 输入不完整或无效时，等用户应用后再提示。 */ }
		}
		if (w.tool === 'dim' && cursor && !drag) {
			const refs = geometryRefs();
			const next = pointerRaw ? closestDimensionTarget(d, pointerRaw, refs, v.s) : null;
			ctx.dimensionHover = next && !ctx.dimensionSources.has(next) ? next : null;
			if (d.points[ctx.dimensionHover] && ui.prefs.snapEnabled && !altHeld) {
				ctx.snap = nearestSketchPoint(d, pointerRaw, 6 / v.s, id => id === ctx.dimensionHover, ui.prefs.snap);
				if (ctx.snap && dimensionPoints) {
					const { choices, index } = dimensionPoints;
					const owner = choices[index].owner;
					ctx.snap.candidateCount = choices.length;
					ctx.snap.candidateIndex = index;
					if (owner) {
						ctx.dimensionHoverOwner = owner.id;
						ctx.snap.snapName = `${refName(d, ctx.dimensionHover)} · ${layers[owner.layer || 'board']}`;
					}
				}
			}
			for (const e of Object.values(d.entities)) {
				if (['circle', 'arc'].includes(e.kind) && refs.includes(e.p[0]))
					ctx.dimensionSources.add(e.id);
			}
			const types = dimensionTypes(d, refs);
			if (types.length && !next) {
				ctx.tempDim = makeDimension(
					d,
					smartDimensionType(d, refs, cursor, w.f.dimType),
					refs,
					cursor,
					w.f.reference,
				);
				ctx.tempDim.radialStyle = w.f.radialStyle;
			}
		}
		if (w.tool === 'text' && (cursor || w.f.textPath.length) && w.f.text.trim()) {
			try {
				const draft = copy(d);
				const [id] = drawEntity(draft, 'text', 0, [localPick(cursor ?? d.points.O)], w.f);
				ctx.previewText = { doc: draft, ids: [id, ...mirrorNew(draft, [id])] };
			}
			catch {}
		}
		const preview = patternPreview();
		if (preview) {
			ctx.preview = preview.flatMap(g => g.pieces);
			ctx.previewPoints = preview.filter(g => g.e.kind === 'point').map(g => g.map(d.points[g.e.p[0]]));
		}
		if (
			['move', 'copy', 'rotate', 'scale', 'stretch', 'mirror', 'fillet', 'chamfer', 'merge'].includes(
				w.tool,
			)
			&& w.sel.length
			&& (w.tool !== 'mirror' || (ctx.mirrorAxis && w.sel.some(id => id !== ctx.mirrorAxis)))
		) {
			try {
				const trial = copy(w.d);
				if (transforming()) {
					const options = transformOptions();
					const out = transformSketch(trial, transformRefs(), options).ids;
					const groups = transformGroups(trial, out);
					ctx.transform = { ...options, doc: trial, texts: groups.filter(g => g.e.kind === 'text'), picking: !!w.special };
					ctx.preview = groups.flatMap(g => g.pieces);
					ctx.previewPoints = out.map(id => trial.points[id]).filter(Boolean);
					for (const g of groups) {
						if (g.e.kind === 'point') {
							const p = trial.points[g.e.p[0]];
							ctx.previewPoints.push(g.map ? g.map(p) : p);
						}
					}
				}
				else {
					const out = editGeometry(trial);
					const ids = ['fillet', 'chamfer'].includes(w.tool) ? [...selectedEntities(), ...out] : out;
					ctx.preview = ids.flatMap(id => (trial.entities[id] ? curvePieces(trial, trial.entities[id]) : []));
					if (w.tool === 'mirror') {
						ctx.previewText = { doc: trial, ids: ids.filter(id => trial.entities[id].kind === 'text') };
						ctx.previewPoints = ids.filter(id => trial.entities[id].kind === 'point').map(id => trial.points[trial.entities[id].p[0]]);
					}
				}
			}
			catch (error) {
				// 如果编辑无法得到有效结果，例如为圆角选了三条边或半径超出边长，
				// 应告知用户原因，避免预览无故消失。
				if (!transforming() || !detail.contains(document.activeElement))
					reportPreviewError(error);
			}
			clearPreviewError();
		}
		if (w.tool === 'extend' && pointerRaw && !drag) {
			const id = nearestTrimTarget(trimGeometry(), pointerRaw, 7 / v.s);
			if (id) {
				try {
					const draft = copy(w.d);
					extend(draft, id, pointerRaw);
					ctx.preview = curvePieces(draft, draft.entities[id]);
				}
				catch { /* 当前悬停方向上没有相交的边界。 */ }
			}
		}
		let scene = w.editing ? { ...d, patterns: d.patterns.filter(k => k.id !== w.editing) } : d;
		if (w.tool === 'picture' && w.f.pictureId && d.pictures?.length) {
			try {
				ctx.picture = picturePreview();
				const pic = ctx.picture.pic;
				scene = { ...scene, pictures: d.pictures.map(p => p.id === pic.id ? pic : p) };
				ctx.picks = [];
			}
			catch { /* 数值尚未输完时保留原先保存的图片。 */ }
		}
		if (w.textEditing && d.entities[w.textEditing.id]) {
			try {
				const props = textFromFields(w.textEditing.fields);
				const e = { ...d.entities[w.textEditing.id], ...props };
				scene = { ...scene, entities: { ...scene.entities, [e.id]: e }, textProperties: w.textEditing.fields.textProperties };
			}
			catch { /* 用户输入期间保留上次有效的显示效果。 */ }
		}
		drawScene(canvas, v, scene, ui.prefs, ctx);
		if (dimensionEdit)
			positionDimensionEditor();
		$('zoom').textContent = `${Math.round(zoom * 100)}%`;
		showCoords();
	}
	catch (err) {
		fail(err);
	}
}
function showCoords() {
	for (const [id, axis] of [['coordX', 'x'], ['coordY', 'y']]) {
		const full = !cursor ? '—' : ui.prefs.dimensionDecimals == null ? val(cursor[axis]) : parameterDisplay(cursor[axis], w.d.unit, 'length', ui.prefs.dimensionDecimals);
		const compact = full.length > 10 ? String(Number(Number(full).toPrecision(7))) : full;
		$(id).textContent = compact.length > 10 ? Number(full).toExponential(3) : compact;
		$(id).title = full;
	}
}
function fit() {
	const d = canvasSketch(w.d);
	const active = outlines(d, true);
	const ps = active.flatMap(g => g.pieces.map(physicalBox));
	const references = [...referenceView().references.values()];
	for (const { group } of references)
		ps.push(...group.pieces.map(physicalBox));
	for (const { sheet, group } of [...active.map(group => ({ sheet: d, group })), ...references]) {
		if (group.e.kind !== 'text' || group.e.textStyle?.mode !== 'outline')
			continue;
		try {
			for (const rings of outlineText(sheet, group)) {
				const vertices = rings.flat();
				ps.push({
					minX: Math.min(...vertices.map(p => p.x)),
					maxX: Math.max(...vertices.map(p => p.x)),
					minY: Math.min(...vertices.map(p => p.y)),
					maxY: Math.max(...vertices.map(p => p.y)),
				});
			}
		}
		catch { /* 文字引用无法解析时，继续显示草图中的其他内容。 */ }
	}
	for (const pic of d.pictures || []) {
		if (pic.visible !== false) {
			for (const { x, y } of pictureCorners(pic))
				ps.push({ minX: x, maxX: x, minY: y, maxY: y });
		}
	}
	const coords = [...Object.values(d.points), ...references.flatMap(({ sheet, group }) =>
		group.e.p.map(id => group.map ? group.map(sheet.points[id]) : sheet.points[id]))]
		.filter((p, i) => i || !ps.length)
		.map(p => ({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }));
	if (!ps.length && coords.length <= 1) {
		zoom = 1;
		center = xy(32, 19);
	}
	else {
		const boxes = ps.concat(coords);
		const lo = boxes.reduce(
			(b, q) => ({ x: Math.min(b.x, q.minX), y: Math.min(b.y, q.minY) }),
			xy(Infinity, Infinity),
		);
		const hi = boxes.reduce(
			(b, q) => ({ x: Math.max(b.x, q.maxX), y: Math.max(b.y, q.maxY) }),
			xy(-Infinity, -Infinity),
		);
		center = mix(lo, hi, 0.5);
		const v = view();
		const base = v.s / zoom;
		zoom = clamp(
			Math.min((v.w * 0.8) / Math.max(2, hi.x - lo.x), (v.h * 0.76) / Math.max(2, hi.y - lo.y)) / base,
			0.005,
			1000,
		);
	}
	draw();
}
function setSelection(id, toggle = false) {
	const sel = toggle ? w.sel.slice() : [];
	if (id) {
		const i = sel.indexOf(id);
		if (i >= 0)
			sel.splice(i, 1);
		else sel.push(id);
	}
	w.sel = sel;
	if (sel.length !== 1 || w.textEditing?.id !== sel[0])
		w.textEditing = null;
	if (!w.repair) {
		w.f.dimType = '';
		w.f.dimValue = '';
		w.f.radialStyle = '';
	}
	panel();
	draw();
}
const dimensionQuantity = type => type === 'conicRho' ? 'ratio' : radians(type) ? 'angle' : 'length';
function updateDimension(id, text, reference) {
	const current = w.d.constraints.find(c => c.id === id && c.dimension && !c.internal && !c.dangling);
	if (!current)
		throw new Error('尺寸已失效');
	const input = text === undefined ? null : String(text).trim();
	const formula = !reference && input?.startsWith('=') ? input.slice(1).trim() : null;
	const value = reference || formula !== null ? null : input === null ? measure(w.d, current) : entered(input, dimensionQuantity(current.type));
	if (!!current.reference === reference && (reference || (formula !== null ? current.expression === formula : !current.expression && current.value === value)))
		return;
	change('尺寸已更新', (d) => {
		const constraint = d.constraints.find(c => c.id === id);
		constraint.reference = reference;
		if (formula !== null) {
			if (!formula)
				throw new Error('请输入尺寸公式');
			constraint.expression = formula;
		}
		else {
			delete constraint.expression;
		}
		if (!reference && formula === null)
			setDimensionValue(d, constraint, value);
		return constraint;
	}, { review: !reference });
}
const formatDimensionInput = (number, suffix) => `${number}${suffix && suffix !== '°' ? ' ' : ''}${suffix}`;
function closeDimensionEditor(focus = false) {
	const hadPreview = !!dimensionEdit?.preview;
	if (!dimensionEdit)
		return;
	dimensionEdit = null;
	dimensionEditor.hidden = true;
	if (hadPreview)
		draw();
	if (focus)
		canvas.focus({ preventScroll: true });
}
function positionDimensionEditor() {
	const label = canvas.querySelector(`g[data-dim="${CSS.escape(dimensionEdit.id)}"] > .dimension-label`);
	if (w.d !== dimensionEdit.doc || !label) {
		closeDimensionEditor();
		return;
	}
	const viewport = stage.getBoundingClientRect();
	const rect = label.getBoundingClientRect();
	const width = dimensionEditor.offsetWidth;
	const height = dimensionEditor.offsetHeight;
	const left = rect.left + (rect.width - width) / 2 - viewport.left;
	const top = rect.top + (rect.height - height) / 2 - viewport.top;
	dimensionEditor.style.left = `${clamp(left, 4, Math.max(4, viewport.width - width - 4))}px`;
	dimensionEditor.style.top = `${clamp(top, 4, Math.max(4, viewport.height - height - 4))}px`;
}
function openDimensionEditor(id) {
	const constraint = w.d.constraints.find(c => c.id === id && c.dimension && !c.internal && !c.dangling);
	if (!constraint)
		return;
	setSelection(id);
	if (constraint.reference) {
		say('参考尺寸随几何变化。取消属性栏中的「参考尺寸」后可编辑数值。');
		detail.querySelector('[data-field=editRef]')?.focus();
		return;
	}
	const value = dimensionInputValue(w.d, constraint);
	const suffix = dimensionUnit(w.d, constraint);
	const initial = constraint.expression ? `=${constraint.expression}` : formatDimensionInput(value, suffix);
	const symbol = $('dimensionEditSymbol');
	symbol.textContent = dimensionSymbol(constraint.type);
	symbol.hidden = !symbol.textContent;
	dimensionEdit = { id, doc: w.d, initial, number: Number(value), suffix, type: constraint.type };
	$('dimensionRuler').value = '0';
	dimensionEditValue.value = initial;
	dimensionEditValue.setAttribute('aria-label', `${dimNames[constraint.type]}数值 (${suffix})`);
	dimensionEditValue.removeAttribute('aria-invalid');
	dimensionEditError.hidden = true;
	dimensionEditor.hidden = false;
	positionDimensionEditor();
	if (dimensionEdit) {
		dimensionEditValue.focus({ preventScroll: true });
		dimensionEditValue.setSelectionRange(0, constraint.expression ? initial.length : value.length);
	}
}
dimensionEditor.addEventListener('submit', (e) => {
	e.preventDefault();
	const edit = dimensionEdit;
	if (!edit || placing || edit.doc !== w.d) {
		closeDimensionEditor(true);
		return;
	}
	try {
		const text = dimensionEditValue.value.trim();
		if (text !== edit.initial)
			updateDimension(edit.id, text, false);
		closeDimensionEditor();
		canvas.focus({ preventScroll: true });
	}
	catch (error) {
		if (error.review) {
			closeDimensionEditor();
			return fail(error);
		}
		dimensionEditError.textContent = error.message;
		dimensionEditError.hidden = false;
		dimensionEditValue.setAttribute('aria-invalid', 'true');
		positionDimensionEditor();
		dimensionEditValue.focus({ preventScroll: true });
	}
});
dimensionEditValue.addEventListener('input', () => {
	if (!dimensionEditError.hidden) {
		dimensionEditError.hidden = true;
		dimensionEditValue.removeAttribute('aria-invalid');
		positionDimensionEditor();
	}
});
$('dimensionRuler').addEventListener('input', (event) => {
	if (!dimensionEdit)
		return;
	const { number, suffix, type } = dimensionEdit;
	const fraction = Number(event.target.value) / 100;
	let next = number + fraction * Math.max(Math.abs(number) * 0.75, type === 'conicRho' ? 0.1 : 0.01);
	if (type === 'conicRho')
		next = clamp(next, 0.001, 0.999);
	else if (type === 'angle')
		next = clamp(next, 0, 180);
	dimensionEditValue.value = formatDimensionInput(Number(next.toPrecision(9)), suffix);
	dimensionEditValue.dispatchEvent(new Event('input'));
	try {
		const draft = copy(w.d);
		const target = draft.constraints.find(c => c.id === dimensionEdit.id);
		delete target.expression;
		setDimensionValue(draft, target, entered(dimensionEditValue.value, dimensionQuantity(type)));
		solveModel(draft, null, native);
		dimensionEdit.preview = draft;
		draw();
	}
	catch (error) {
		dimensionEdit.preview = null;
		draw();
		dimensionEditError.textContent = error.message;
		dimensionEditError.hidden = false;
	}
});
$('dimensionRuler').addEventListener('keydown', (event) => {
	if (event.key === 'Enter')
		dimensionEditor.requestSubmit();
});
$('dimensionEditCancel').onclick = () => closeDimensionEditor(true);
function closestDimensionTarget(d, q, refs, scale) {
	const accepts = (id) => {
		if (refs.includes(id))
			return true;
		if (!refs.length)
			return d.points[id] || dimensionTypes(d, [id]).length;
		return refs.length === 1 && dimensionTypes(d, [...refs, id]).length > 0;
	};
	const point = nearestSketchPoint(d, q, 6 / scale, accepts);
	if (point) {
		// 小孔的圆周也在圆心拾取范围内。首次标注时比较距离，避免点在圆周上却选中圆心。
		if (!refs.length && dist(point, q) * scale > 1) {
			let nearest = dist(point, q);
			let rim;
			for (const e of Object.values(d.entities)) {
				if (e.kind !== 'circle' || dist(point, d.points[e.p[0]]) > 0.000005)
					continue;
				const gap = Math.abs(dist(q, d.points[e.p[0]]) - e.r);
				if (gap < nearest) {
					nearest = gap;
					rim = e.id;
				}
			}
			if (rim) {
				dimensionPoints = null;
				return rim;
			}
		}
		// 同一位置可以有多个独立的圆心。只在实际重叠时切换，不扩大拾取半径。
		const choices = [{ ref: point.ref }];
		for (const e of Object.values(d.entities)) {
			if (!['circle', 'arc'].includes(e.kind))
				continue;
			const ref = e.p[0];
			if (ref === point.ref) {
				if (ref !== 'O')
					choices[0].owner ??= e;
			}
			else if (dist(point, d.points[ref]) <= 0.000005 && accepts(ref) && !choices.some(entry => entry.ref === ref)) {
				choices.push({ ref, owner: e });
			}
		}
		const key = choices.map(entry => entry.ref).join(',');
		if (dimensionPoints?.d !== d || dimensionPoints.key !== key)
			dimensionPoints = { d, key, choices, index: 0 };
		return dimensionPoints.choices[dimensionPoints.index].ref;
	}
	dimensionPoints = null;
	if (dimensionCurves?.d !== d) {
		const curves = Object.values(d.entities).filter(e => !['text', 'point'].includes(e.kind)).map(e => ({ id: e.id, pieces: curvePieces(d, e, 0.002) }));
		dimensionCurves = { d, curves };
	}
	let distance = 7 / scale;
	let hit;
	for (const { id, pieces } of dimensionCurves.curves) {
		if (!accepts(id))
			continue;
		for (const piece of pieces) {
			const error = dist(q, nearestPiece(piece, q));
			if (error < distance) {
				hit = id;
				distance = error;
			}
		}
	}
	return hit;
}
let pickCurves;
function curveCandidates(d, q, scale, tolerance = 8) {
	if (pickCurves?.d !== d) {
		pickCurves = {
			d,
			curves: Object.values(d.entities)
				.filter(e => !['text', 'point'].includes(e.kind))
				.map(e => ({ id: e.id, pieces: curvePieces(d, e, 0.002) })),
		};
	}
	const limit = tolerance / scale;
	const found = [];
	for (const { id, pieces } of pickCurves.curves) {
		let best = Infinity;
		for (const piece of pieces)
			best = Math.min(best, dist(q, nearestPiece(piece, q)));
		if (best <= limit)
			found.push({ id, distance: best });
	}
	return found.sort((a, b) => a.distance - b.distance).map(item => item.id);
}
let clipboardPreview;
function positioningClipboard() {
	return w.special === 'copyBase' || w.special === 'paste';
}
function clipboardModel() {
	const { textProperties, sheetName, unit } = w.d;
	if (clipboardPreview?.source !== w.sketchClipboard) {
		const doc = blank();
		pasteSketchSelection(doc, w.sketchClipboard);
		clipboardPreview = { source: w.sketchClipboard, doc };
	}
	return Object.assign(clipboardPreview.doc, { textProperties, sheetName, unit });
}
function clipboardCoordinates() {
	const { pastePoint, entered } = w.f;
	return xy(entered.pasteX ? mm('pasteX') : pastePoint.x, entered.pasteY ? mm('pasteY') : pastePoint.y);
}
function beginClipboard(phase) {
	if (!w.sketchClipboard)
		throw new Error('请先复制草图对象');
	resetTool('select', phase === 'copyBase' ? w.sel : []);
	w.special = phase;
	const { base } = w.sketchClipboard;
	Object.assign(w.f, { pastePoint: base, pasteX: val(base.x), pasteY: val(base.y), pasteLayer: 'keep' });
	render();
	canvas.focus({ preventScroll: true });
}
function pasteHint() {
	const key = shortcutLabel(ui.prefs.shortcuts.paste);
	return key ? `按 ${key} 粘贴` : '请在设置中绑定粘贴快捷键';
}
function cancelClipboard() {
	const paste = w.special === 'paste';
	resetTool('select');
	render();
	canvas.focus({ preventScroll: true });
	say(paste ? '已取消粘贴' : `已保留默认基点，${pasteHint()}`);
}
function placeClipboard(target) {
	if (w.special === 'copyBase') {
		w.sketchClipboard.base = xy(target.x, target.y);
		resetTool('select');
		say(`已设基点 (${val(target.x)}, ${val(target.y)}) ${w.d.unit} · ${pasteHint()}`);
	}
	else if (w.special === 'paste') {
		const empty = !Object.keys(w.d.entities).length;
		const layer = w.f.pasteLayer === 'current' ? w.d.drawLayer || 'board' : null;
		let expected;
		const ids = change('已粘贴草图对象及尺寸与关系', (d) => {
			d.visible = true;
			const added = pasteSketchSelection(d, w.sketchClipboard, { at: target, layer });
			expected = Object.entries(d.points).filter(([id]) => !w.d.points[id]).map(([id, p]) => [id, { ...p }]);
			return added;
		}, {
			select: ids => ids,
			verify(d) {
				if (expected.some(([id, p]) => dist(d.points[id], p) > 0.0001))
					throw new Error('粘贴位置与已有约束冲突，请检查尺寸与关系');
			},
		});
		resetTool('select', ids);
		if (empty)
			fit();
	}
	render();
	canvas.focus({ preventScroll: true });
}
function snappingNow() {
	return drawingTools.includes(w.tool)
		|| ['base', 'center'].includes(w.special) || (positioningClipboard() && !w.f.pastePinned);
}
function snap(q, advance = 0, options = {}) {
	if (!ui.prefs.snapEnabled)
		return q;
	const sketch = w.special === 'copyBase' && w.sketchClipboard.cut ? clipboardModel() : referenceView().snapping;
	const list = snapCandidates(sketch, q, pointSnapPixels / view().s, options.snap ?? ui.prefs.snap, options.prev ?? w.picks.at(-1), w.tool, {
		held: options.held ?? heldGuides,
		width: ui.prefs.guideWidth,
		exclude: options.exclude,
	});
	if (options.shared === false) {
		if (!list.length)
			return q;
		return list[0];
	}
	const key = list.map(p => [p.snapType, p.ref, p.mid, p.on, p.intersection, p.degrees].join('/')).join('|');
	if (key !== snapGroupKey) {
		snapIndex = 0;
		snapGroupKey = key;
	}
	if (!list.length) {
		heldGuides = [];
		return q;
	}
	snapIndex = (snapIndex + advance + list.length) % list.length;
	heldGuides = list[snapIndex].guides ?? [];
	const picked = list[snapIndex];
	const external = [picked.ref, picked.on, picked.mid, ...(picked.intersection || [])].some(id => id?.includes('/'));
	return { ...picked, ...(external ? { snapName: `参考${snapLabel(picked)}` } : {}), candidateCount: list.length, candidateIndex: snapIndex };
}
function localPick(p) {
	const local = id => id?.includes('/') ? undefined : id;
	return {
		...p,
		ref: local(p.ref),
		mid: local(p.mid),
		on: local(p.on),
		tangent: local(p.tangent),
		intersection: p.intersection?.every(local) ? p.intersection : undefined,
	};
}
function finishStroke(force = false) {
	if (w.tool === 'spline' && !force)
		return;
	const n = clicksRequired(w.tool, w.variant);
	if (w.picks.length < (w.tool === 'spline' ? 2 : n))
		return;
	const picks = w.picks.slice();
	const id = w.tool;
	try {
		const ids = change(`已创建${ui.cmds[id].name}`, (d) => {
			const result = drawEntity(d, id, w.variant, picks, w.f);
			if (id === 'text' && d.entities[result[0]].textStyle?.mode === 'outline')
				outlineText(d, { e: d.entities[result[0]] });
			mirrorNew(d, result);
			return result;
		});
		w.picks = ['line', 'construction'].includes(id) && w.variant === 1 ? [{ ...picks.at(-1), ref: w.d.entities[ids[0]].p[1] }] : [];
		w.sel = [];
		panel();
		draw();
	}
	catch (error) {
		w.picks.pop();
		panel();
		draw();
		throw error;
	}
}
function addPick(p) {
	w.picks.push(p);
	w.f.x = parameterDisplay(p.x, w.d.unit);
	w.f.y = parameterDisplay(p.y, w.d.unit);
	delete w.f.entered.x;
	delete w.f.entered.y;
	panel();
	draw();
	finishStroke();
}
function createDim(anchor, defaultType) {
	const refs = geometryRefs();
	const type = defaultType || smartDimensionType(w.d, refs, anchor, w.f.dimType);
	if (!type)
		throw new Error('请先选择可以标注的实体或点');
	w.dimAnchor = anchor;
	const made = change(`已放置${dimNames[type]}`, (d) => {
		const c = makeDimension(d, type, refs, anchor, w.f.reference);
		if (radialStyles[type]?.some(([style]) => style === w.f.radialStyle))
			c.radialStyle = w.f.radialStyle;
		const input = String(w.f.dimValue).trim();
		if (!c.reference && input) {
			if (input.startsWith('=')) {
				c.expression = input.slice(1).trim();
				setDimensionValue(d, c, sketchExpression(c.expression, undefined, equationSymbols(d).lookup)(0));
			}
			else {
				setDimensionValue(d, c, entered(input, dimensionQuantity(type), d.unit));
			}
		}
		if (!w.repair)
			return rule(d, type, c.refs, c);
		const old = d.constraints.find(k => k.id === w.repair);
		Object.assign(old, c, { dangling: false });
		return old;
	}, { review: !w.f.reference });
	ui.prefs.dimensions = true;
	ui.storePrefs();
	resetTool('select', [made.id]);
	render();
}
function editPattern(id) {
	const k = w.d.patterns.find(k => k.id === id);
	if (!k)
		return;
	resetTool(k.kind, k.seeds.slice());
	w.editing = id;
	const f = w.f;
	if (k.kind === 'offset') {
		Object.assign(f, { pitch: val(k.distance), two: k.both, cap: k.cap });
	}
	else {
		Object.assign(f, {
			n: String(k.n),
			reverse: !!k.reverse,
			skip: k.skip
				.map(s =>
					s
						.split(',')
						.map(n => Number(n) + 1)
						.join(','),
				)
				.join('; '),
		});
		if (k.kind === 'linear') {
			Object.assign(f, {
				pitch: val(k.pitch),
				angle: aval(k.axisRef ? dir(vector(w.d, k.axisRef)) : k.angle),
				axisRef: k.axisRef,
				axisRef2: k.axisRef2,
				two: k.two,
				n2: String(k.n2),
				pitch2: val(k.pitch2),
				angle2: aval(k.axisRef2 ? dir(vector(w.d, k.axisRef2)) : k.angle2),
				reverse2: k.reverse2,
			});
		}
		else {
			const p = k.centerRef ? w.d.points[k.centerRef] : k.center;
			Object.assign(f, {
				cx: val(p.x),
				cy: val(p.y),
				centerRef: k.centerRef,
				span: aval(k.span),
				stepMode: k.stepMode ? 'step' : 'total',
			});
		}
	}
	render();
}
function apply() {
	const { tool, variant } = w;
	const ids = selectedEntities();
	const refs = geometryRefs();
	if (transforming()) {
		const options = transformOptions();
		let result;
		change(`已完成${ui.cmds[tool].name}`, (d) => {
			result = transformSketch(d, transformRefs(), options);
		}, { verify: d => result.verify(d) });
		resetTool('select', result.ids);
		render();
		return;
	}
	if (tool === 'fullyDefine') {
		const plan = w.definition?.plan;
		if (!ready || placing || w.special || !plan?.added.length || plan.after || w.definition.doc !== w.d)
			throw new Error('请先完成定义预览');
		resetTool('select', []);
		accept(plan.d, plan.health, [], `已完全定义 ${plan.sourceCount ?? plan.ids.length} 个实体 · 新增 ${plan.added.length} 项`);
		return;
	}
	if (tool === 'replace') {
		if (ids.length !== 2)
			throw new Error('依次选择旧实体和新实体');
		return change('已替换实体并迁移引用', d => replaceGeometry(d, ...ids, w.f.keepOld), { select: id => [id] });
	}
	if (tool === 'modifySketch') {
		const all = change('已变换整张草图', d => relocateSketch(d, xy(mm('cx'), mm('cy')), xy(mm('dx'), mm('dy')), angle('angle')));
		resetTool('select', all);
		render();
		return;
	}
	if (tool === 'noSolveMove') {
		const d = copy(w.d);
		const moved = independentMove(d, ids, xy(mm('dx'), mm('dy')), w.f.freeCopy === 'true');
		validate(d);
		const health = solveModel(copy(d), null, native);
		resetTool('select', moved);
		accept(d, health, moved, '已完成免求解移动');
		return;
	}
	if (tool === 'detach') {
		if (ids.length !== 1)
			throw new Error('请选择一条待分离的边');
		w.detachTarget = ids[0];
		resetTool('select', ids);
		render();
		say('分离拖动已开启，拖动选中的边或其端点');
		return;
	}
	if (tool === 'path' || tool === 'block') {
		change(tool === 'path' ? '已创建路径' : '已创建草图块', d =>
			makeGroup(d, ids, tool, w.f.groupName, xy(mm('cx'), mm('cy'))));
		resetTool('select', ids);
		render();
		return;
	}
	if (tool === 'insertBlock') {
		const created = change('已插入草图块', d => insertBlock(d, d.groups?.find(g => g.id === w.f.groupId), xy(mm('cx'), mm('cy')), angle('angle'), numberInput(w.f.scale)));
		resetTool('select', created);
		render();
		return;
	}
	if (tool === 'dissolve')
		return dissolveSelected();
	if (tool === 'picture')
		return applyPicture();
	if (tool === 'variables') {
		const result = change('已更新草图方程', (d) => {
			d.variables = w.f.variables.trim();
		});
		resetTool('select', []);
		render();
		return result;
	}
	if (tool === 'segment') {
		const created = change('已等分曲线', d => segmentGeometry(d, ids, Number(w.f.n), w.f.segmentPoints));
		resetTool('select', created);
		render();
		return;
	}
	if (tool === 'equation') {
		const [domainStart, domainEnd] = curveDomain(w.f.domainStart, w.f.domainEnd, equationSymbols(w.d).lookup);
		const center = xy(mm('cx'), mm('cy'));
		const old = w.editing && w.d.entities[w.editing];
		const scale = old ? dist(...old.p.map(p => w.d.points[p])) : 1;
		const target = [center, add(center, polar(angle('angle'), scale))];
		const data = { formulaX: w.f.formulaX, formulaY: w.f.formulaY, domainStart, domainEnd, domainFormulaStart: w.f.domainStart, domainFormulaEnd: w.f.domainEnd, parametric: variant === 1, construction: w.f.construction };
		const result = change(old ? '已更新方程曲线' : '已绘制方程曲线', (d) => {
			const id = old ? old.id : entity(d, 'equation', target.map(p => point(d, p)), data);
			const e = d.entities[id];
			if (old) {
				Object.assign(e, data);
				e.p.forEach((pid, i) => {
					d.points[pid] = target[i];
				});
			}
			const pieces = curvePieces(d, e, 0.004);
			if (dist(pieces[0].a, pieces.at(-1).b) < 0.00003)
				throw new Error('闭合方程轮廓请拆成至少两段曲线');
			if (!old)
				mirrorNew(d, [id]);
			return id;
		}, {
			verify: (d) => {
				if (old?.p.some((id, i) => dist(d.points[id], target[i]) > 1e-6))
					throw new Error('方程曲线的定位与已有几何约束冲突');
			},
		});
		resetTool('select', [result]);
		render();
		return;
	}
	if (tool === 'convert') {
		const entries = w.referenceSelection.map(key => referenceView().references.get(key)).filter(Boolean);
		if (!entries.length && !ids.length)
			throw new Error('请先选择要转换的几何');
		const result = change('已转换草图几何', (d) => {
			const localIds = ids.length ? editGeometry(d) : [];
			return [...localIds, ...projectEntities(d, entries, w.f.projectConstruction)];
		});
		resetTool('select', result);
		render();
		return;
	}
	if (['linear', 'polar', 'offset'].includes(tool)) {
		const k = params();
		const id = change(`已保存${ui.cmds[tool].name}`, (d) => {
			k.id = w.editing || `k${++d.seq}`;
			d.patterns = d.patterns.filter(p => p.id !== k.id);
			d.patterns.push(k);
			return k.id;
		});
		resetTool('select', [id]);
		render();
		return;
	}
	if (tool === 'dim') {
		const refs = geometryRefs();
		if (!refs.length)
			throw new Error('请先选择对象');
		const type = smartDimensionType(w.d, refs, null, w.f.dimType);
		const start = ctr(w.d, refs[0]);
		const end = refs[1] ? ctr(w.d, refs[1]) : ends(w.d, refs[0])[1];
		const sameTargets = w.d.constraints.filter(c => c.dimension && !c.internal && refs.length === c.refs.length && refs.every(id => c.refs.includes(id))).length;
		const offset = (26 + 19 * sameTargets) / view().s;
		let anchor = add(start, xy(offset, offset));
		if (type === 'angle') {
			const g = angleGeometry(w.d, refs);
			anchor = add(g.vertex || start, polar(g.start + g.sweep / 2, offset));
		}
		else if (end && ['length', 'distance', 'hdist', 'vdist', 'centerDist'].includes(type)) {
			const normal = type === 'hdist' ? xy(0, 1) : type === 'vdist' ? xy(1, 0) : perp(unit(sub(end, start)));
			anchor = add(mix(start, end, 0.5), mul(normal, offset));
		}
		else if (w.d.entities[refs[0]]?.kind === 'circle') {
			anchor = add(start, polar(Math.PI / 4, w.d.entities[refs[0]].r + offset));
		}
		else if (['major', 'minor', 'semiMajor', 'semiMinor'].includes(type)) {
			const axis = vector(w.d, refs[0]);
			const major = type === 'major' || type === 'semiMajor';
			const along = major ? unit(axis) : perp(unit(axis));
			const clearance = major ? rad(w.d, refs[0]) : dist(start, end);
			anchor = add(add(start, mul(along, offset)), mul(perp(along), clearance + offset));
		}
		createDim(anchor, type);
		return;
	}
	if (tool === 'trim' && variant === 2) {
		change('已修剪边角', d => corner(d, ids, 'corner'));
		return;
	}
	if (tool === 'constructionToggle') {
		toggleConstruction();
		resetTool('select', w.sel);
		render();
		return;
	}
	let result = [];
	let targets = [];
	change(
		`已完成${ui.cmds[tool].name}`,
		(d) => {
			result = editGeometry(d);
			if (['move', 'stretch'].includes(tool)) {
				const pts = [
					...new Set(refs.flatMap(id => (d.entities[id] ? entityPoints(d.entities[id]) : [id]))),
				].filter(id => id !== 'O');
				targets = pts.map(id => [id, { ...d.points[id] }]);
			}
		},
		{
			verify: (d) => {
				if (targets.some(([id, p]) => dist(d.points[id], p) > 0.0001))
					throw new Error('变换与已有约束冲突，请检查固定关系或驱动尺寸');
			},
		},
	);
	resetTool('select', result);
	render();
}
function transformOptions() {
	const { f, tool } = w;
	const copies = f.transformCopy ? readParameter(f.transformCopies, w.d.unit, 'count') : 0;
	if (f.transformCopy && copies < 1)
		throw new Error('副本数须为正整数');
	return {
		op: tool,
		center: xy(mm('cx'), mm('cy')),
		...(tool === 'rotate' ? { angle: angle('angle') * 180 / Math.PI } : { factor: readParameter(f.scale, w.d.unit, 'ratio') }),
		copies,
		keepRelations: f.keepRelations,
	};
}
function transformGroups(d, ids) {
	const selected = new Set(ids);
	for (const pattern of d.patterns) {
		if (selected.has(pattern.id))
			pattern.seeds.forEach(id => selected.add(id));
	}
	return outlines(d, true).filter(g => selected.has(g.id));
}
function selectionCenter() {
	const d = w.d;
	const ids = transformRefs();
	const pointBox = p => ({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y });
	const boxes = ids.map(id => d.points[id]).filter(Boolean).map(pointBox);
	for (const g of transformGroups(d, ids)) {
		for (const piece of g.pieces)
			boxes.push(physicalBox(piece));
		if (!g.pieces.length && g.e.p.length) {
			const p = d.points[g.e.p[0]];
			boxes.push(pointBox(g.map ? g.map(p) : p));
		}
	}
	if (!boxes.length)
		throw new Error('请先选择要变换的实体');
	return xy((Math.min(...boxes.map(b => b.minX)) + Math.max(...boxes.map(b => b.maxX))) / 2, (Math.min(...boxes.map(b => b.minY)) + Math.max(...boxes.map(b => b.maxY))) / 2);
}
function setTransformCenter(p) {
	for (const axis of ['x', 'y']) {
		const key = `c${axis}`;
		delete w.f.entered[key];
		w.f[key] = parameterDisplay(p[axis], w.d.unit);
	}
	w.special = '';
}
function editGeometry(d) {
	const { tool, variant } = w;
	const ids = selectedEntities();
	const refs = geometryRefs();
	let result = [];
	if (tool === 'merge') {
		return [merge(d, ids)];
	}
	if (tool === 'mirror') {
		const axis = pickedMirrorAxis();
		if (!axis)
			throw new Error('请拾取直线或中心线作为镜像轴');
		if (!ids.some(id => id !== axis))
			throw new Error('请选中镜像轴以外的实体');
		return mirror(d, ids, axis);
	}
	if (tool === 'fillet' || tool === 'chamfer') {
		const out = corner(d, refs, tool, mm('length'), variant === 2 ? angle('angle') : mm('second'), variant);
		return out.length ? out : ids;
	}
	if (tool === 'convert') {
		const m = transform(d, ids, p => p, { duplicate: true });
		result = [...m.entities.values()];
		result.forEach((k) => {
			d.entities[k].construction = true;
		});
		return result;
	}
	const offset = xy(mm('dx'), mm('dy'));
	const m = transform(d, refs, p => add(p, offset), { duplicate: tool === 'copy' });
	result = m.entities.size ? [...m.entities.values()] : refs;
	return result;
}
function constructionTargets() {
	return selectedEntities().filter(id => !['point', 'text'].includes(w.d.entities[id].kind));
}
function toggleConstruction() {
	const ids = constructionTargets();
	if (!ids.length)
		throw new Error('请选择要转换的实体');
	change('已转换线型', (d) => {
		for (const id of ids) {
			d.entities[id].construction = !d.entities[id].construction;
		}
	});
}
function remove(ids) {
	if (!ids.length || !sheetVisible(w.d))
		return;
	const edits = w.d.pcbEdits?.filter(edit => edit.members.some(id => ids.includes(id) || w.d.entities[id]?.p.some(p => ids.includes(p))));
	if (edits?.some(edit => edit.members.some(id => w.d.entities[id] && !ids.includes(id) && !w.d.entities[id].p.some(p => ids.includes(p)))))
		throw new Error('请选中同一原图元的全部线段再移出草图');
	change(edits?.length ? '已从草图移除，PCB 原图元保留' : '已删除', d => erase(d, ids));
}
function relation(type) {
	const refs = geometryRefs();
	if (type === 'concentric')
		return change('已添加同心关系', d => addConcentricGroup(d, refs), { review: true });
	if (
		w.d.constraints.some(
			c => c.type === type && c.refs.length === refs.length && c.refs.every(id => refs.includes(id)),
		)
	) {
		throw new Error('该关系已存在');
	}
	change(`已添加${relationNames[type]}`, d => createRelation(d, type, refs), { review: true });
}
function showRepair(review, message) {
	const original = w.d;
	reviewConstraints({
		original,
		health: w.health,
		...review,
		message,
		native,
		offset: 30 / view().s,
		preview(option, refs) {
			repairPreview = refs
				? {
						d: option?.d || original,
						result: option?.result || w.health,
						refs: [...new Set([...refs, ...(option?.refs || [])])],
						error: !option,
					}
				: null;
			try {
				draw();
			}
			catch (error) {
				repairPreview = null;
				throw error;
			}
		},
		commit(option) {
			guard(() => {
				if (placing || !ready || w.d !== original)
					throw new Error('草图已改变，请重新诊断');
				const ids = review.ids.filter(id => option.d.constraints.some(c => c.id === id));
				change('已应用约束修复', d => Object.assign(d, option.d), { select: ids.length ? ids : option.refs });
				if (option.d.constraints.some(c => c.dimension && !original.constraints.some(item => item.id === c.id))) {
					ui.prefs.dimensions = true;
					ui.storePrefs();
				}
				resetTool('select', w.sel);
				render();
			});
		},
	});
}
function toggleMotion() {
	if (!ready || placing || !sheetVisible(w.d))
		return;
	w.motionOpen = !w.motionOpen;
	if (w.motionOpen) {
		ui.prefs.rightOpen = true;
		setSectionOpen('过定义 · 诊断', true);
	}
	render();
	if (w.motionOpen) {
		$('inspectorPropertiesTab').click();
		$('inspectorProperties').scrollTop = 0;
	}
}
function activeTextFields() {
	if (w.tool === 'text')
		return w.f;
	const id = w.sel[0];
	const e = w.d.entities[id];
	if (e?.kind !== 'text')
		throw new Error('请先选择一个文字实体');
	if (w.textEditing?.id !== id)
		w.textEditing = { id, fields: textEditorFields(w.d, e) };
	return w.textEditing.fields;
}
function textAction(id) {
	const fields = activeTextFields();
	if (id === 'textImportFont') {
		detail.querySelector('#sketchTextFontFile')?.click();
		return;
	}
	if (id === 'textPathPick') {
		w.special = 'textPath';
		say('在画布上点选相连的路径，再点击完成选取');
		panel();
		draw();
		return;
	}
	if (id === 'textPathDone' || id === 'textPathClear') {
		if (id === 'textPathClear')
			fields.textPath = [];
		if (fields.textPath.length)
			textPath(w.d, fields.textPath, fields.textPathReverse);
		w.special = '';
		panel();
		draw();
		return;
	}
	if (id === 'textPlaceAlongPath') {
		textPath(w.d, fields.textPath, fields.textPathReverse);
		return addPick(w.d.points[w.d.entities[fields.textPath[0]].p[0]]);
	}
	const input = detail.querySelector(`[data-field="${w.tool === 'text' ? 'text' : 'editText'}"]`);
	const from = input.selectionStart;
	const to = input.selectionEnd;
	const selected = input.value.slice(from, to);
	const tags = { textRunBold: ['[b]', '[/b]'], textRunItalic: ['[i]', '[/i]'], textRunRotate: ['[r=30]', '[/r]'] };
	if (tags[id]) {
		if (from === to)
			throw new Error('请先在内容框中选取要设置样式的字符');
		const [start, end] = tags[id];
		fields.text = input.value.slice(0, from) + start + selected + end + input.value.slice(to);
		fields.textRich = true;
	}
	else {
		const key = { textLinkPcb: 'PCB名称', textLinkSheet: '草图名称', textLinkCustom: selected.trim() || '属性名' }[id];
		fields.text = `${input.value.slice(0, from)}{{${key}}}${input.value.slice(to)}`;
		fields.textLinked = true;
	}
	panel();
	draw();
}
function act(id, event = null) {
	if (id === 'clipboardCancel')
		return cancelClipboard();
	if (id === 'clipboardOriginal')
		return placeClipboard(w.sketchClipboard.base);
	if (id === 'clipboardPosition')
		return placeClipboard(clipboardCoordinates());
	if (id === 'fullyDefine')
		return begin(id);
	if (id === 'defineDatum' || id === 'defineDatumY' || id === 'defineOrigin' || id === 'recalculateDefinition' || id === 'defineToggleRelations') {
		const axis = id === 'defineDatumY' ? 'Y' : 'X';
		const pick = (id === 'defineDatum' || id === 'defineDatumY') && !(w.special === 'defineDatum' && w.f.defineAxis === axis);
		w.special = pick ? 'defineDatum' : '';
		w.f.defineAxis = axis;
		if (id === 'defineOrigin')
			w.f.defineDatumX = w.f.defineDatumY = 'O';
		if (id === 'defineToggleRelations')
			w.f.defineRelations = w.f.defineRelations.length === relationTypes.length ? [] : [...relationTypes];
		if (id === 'recalculateDefinition')
			w.definition = null;
		panel();
		draw();
		return;
	}
	if (id.startsWith('repairRelation-'))
		return change('已修复关系引用', d => repairRelation(d, id.slice(15)));
	if (id.startsWith('discardRelation-')) {
		return change('已移除待修复关系', (d) => {
			d.repairQueue = d.repairQueue.filter(c => c.id !== id.slice(16));
		});
	}
	if (id.startsWith('group-')) {
		const group = w.d.groups?.find(g => g.id === id.slice(6));
		if (!group)
			return;
		w.sel = [...group.seeds];
		render();
		return;
	}
	if (id === 'dissolveGroup')
		return dissolveSelected();
	if (id === 'autoRepair') {
		const c = w.d.constraints.find(c => c.id === w.sel[0] && c.dimension && c.dangling);
		if (!c)
			throw new Error('请先选择失去引用的尺寸');
		return change('已自动重新匹配尺寸引用', (d) => {
			const repaired = d.constraints.find(item => item.id === c.id);
			repaired.refs = repairDimension(d, c);
			repaired.dangling = false;
		});
	}
	if (id === 'importPicture') {
		detail.querySelector('#sketchPictureFile').click();
		return;
	}
	if (id === 'tracePicture') {
		const source = w.d;
		return openPictureTrace(draftPicture(), source.unit, (sketch) => {
			if (source !== w.d || !ready || placing)
				throw new Error('草图已变化，请重新识别');
			const next = newTraceSheet(source, sketch);
			const health = solveModel(next, null, native);
			validateDerivedGeometry(next);
			pcbOutputs(next);
			resetTool('select', []);
			accept(next, health, [], `已从图片生成${sheetName(next)}，可在关键参数中继续编辑`);
			recognizeBoard(w.d);
			fit();
		});
	}
	if (id === 'deletePicture') {
		change('已删除草图图片', (d) => {
			d.pictures = d.pictures.filter(pic => pic.id !== w.f.pictureId);
		});
		pictureFields(w.d.pictures[0]);
		panel();
		draw();
		return;
	}
	if (id === 'locatePicture') {
		locatePicture(draftPicture());
		draw();
		return;
	}
	if (id === 'cancelCalibration') {
		w.special = '';
		w.picks = [];
		panel();
		draw();
		say('已取消校准');
		return;
	}
	if (id === 'calibratePicture') {
		const pic = draftPicture();
		if (!pic.visible || !pic.opacity)
			throw new Error('请先显示图片，并将不透明度设为大于零');
		w.special = 'calibratePicture';
		w.picks = [];
		w.f.length = '';
		panel();
		draw();
		canvas.focus({ preventScroll: true });
		say('选取第一个点，校准后该点保持原位');
		return;
	}
	if (id === 'toggleComb' || id === 'applyComb') {
		const entity = w.d.entities[w.sel[0]];
		if (!entity || !curvatureFrame(w.d, entity))
			throw new Error('请选择可分析曲率的曲线');
		return change('已更新曲率梳', (d) => {
			const e = d.entities[entity.id];
			if (id === 'toggleComb') {
				if (e.comb)
					delete e.comb;
				else
					e.comb = { scale: 130, density: 30 };
				return;
			}
			const scale = Number(detail.querySelector('[data-field=combScale]').value);
			const density = Number(detail.querySelector('[data-field=combDensity]').value);
			if (!(scale >= 1 && scale <= 2000 && Number.isInteger(density) && density >= 8 && density <= 160))
				throw new Error('比例可设为 1–2000，密度须为 8–160 的整数');
			e.comb = { scale, density };
		});
	}
	if (['applySpline', 'applyCurvature', 'reverseStartTangent', 'reverseEndTangent', 'flipStartTangent', 'flipEndTangent', 'resetTangents'].includes(id)) {
		const value = key => detail.querySelector(`[data-field="${key}"]`);
		return change('已更新样条几何', (d) => {
			const e = d.entities[w.sel[0]];
			const peer = d.entities[e.mirrorPeer];
			if (id === 'applySpline') {
				e.degree = Number(value('editSplineDegree').value);
				e.localEdit = value('editSplineLocal').checked;
				if (value('editSplineRational').checked)
					e.weights = e.p.map((_, i) => splineWeight(value(`splineWeight-${i}`).value));
				else
					delete e.weights;
				if (peer?.kind === 'spline') {
					peer.degree = e.degree;
					peer.weights = e.weights?.slice();
				}
				return;
			}
			const n = e.p.length - 1;
			if (id === 'applyCurvature') {
				const inputs = [[0, value('startCurvature').value.trim()], [n, value('endCurvature').value.trim()]];
				const curvatures = Object.fromEntries(inputs.filter(([, text]) => text !== '').map(([i, text]) => [i, Number(text)]));
				if (Object.values(curvatures).some(k => !Number.isFinite(k) || Math.abs(k) > 1000))
					throw new Error('曲率须在 -1000 至 1000 1/mm 之间，留空为自动');
				e.curvatureContinuous = value('splineContinuous').checked;
				if (Object.keys(curvatures).length)
					e.curvatures = curvatures;
				else
					delete e.curvatures;
				if (peer?.kind === 'spline') {
					peer.curvatureContinuous = e.curvatureContinuous;
					peer.curvatures = e.curvatures && Object.fromEntries(Object.entries(e.curvatures).map(([i, k]) => [i, -k]));
				}
				return;
			}
			const points = e.p.map(pid => d.points[pid]);
			const end = id.includes('End') ? n : 0;
			const indices = id === 'resetTangents' ? [0, n] : [end];
			for (const i of indices) {
				const p = points[i];
				const adjacent = points[i === 0 ? 1 : n - 1];
				const handle = e.handles[i];
				const h = d.points[handle];
				let q = sub(mul(p, 2), h);
				if (id === 'resetTangents')
					q = mix(p, adjacent, 1 / 6);
				else if (id.startsWith('flip'))
					q = sub(mul(nearLine(h, p, adjacent, false), 2), h);
				d.points[handle] = q;
			}
		});
	}
	if (placing || !ready)
		return;
	if (id.startsWith('rel-'))
		return relation(id.slice(4));
	if (id === 'motion')
		return toggleMotion();
	if (id === 'reviewConstraints')
		return showRepair({ pending: w.d, ids: [], hits: problems(w.health) }, '过定义 · 预览修复方案');
	if (id.startsWith('unlock-')) {
		const fixed = w.d.constraints.find(c => c.id === id.slice(7) && c.type === 'fix' && !c.internal && !c.sketchReference);
		if (fixed)
			change('已解除固定', d => erase(d, [fixed.id]));
		return;
	}
	if (id.startsWith('lockPoint-'))
		return change('已固定定义点', d => createRelation(d, 'fix', [id.slice(10)]), { review: true });
	if (id.startsWith('round-')) {
		const tag = { 'round-center': '已固定圆心', 'round-radius': '已锁定半径', 'round-both': '已固定圆心和半径' }[id];
		const added = change(tag, d => locksForRound(d, geometryRefs()[0], id.slice(6), 30 / view().s), { review: true });
		if (added.some(c => c.dimension)) {
			ui.prefs.dimensions = true;
			ui.storePrefs();
			render();
		}
		return;
	}
	if (id.startsWith('pick-')) {
		if (!sheetVisible(w.d))
			return;
		const picked = id.slice(5);
		const toggle = !!(event?.ctrlKey || event?.metaKey);
		if (w.tool === 'fullyDefine' && w.d.entities[picked])
			return setSelection(picked, toggle && w.f.defineScope !== 'loop');
		const ids = event?.shiftKey ? loopMembers(w.d, picked) : [picked];
		if (toggle) {
			if (w.tool !== 'select')
				resetTool('select', w.sel);
			w.sel = mergeSelection(w.sel, ids, true);
			panel();
			draw();
			return;
		}
		resetTool('select', ids);
		render();
		return;
	}
	if (id.startsWith('unpick-')) {
		w.sel = w.sel.filter(item => item !== id.slice(7));
		panel();
		draw();
		return;
	}
	if (id.startsWith('only-')) {
		w.sel = [id.slice(5)];
		panel();
		draw();
		return;
	}
	if (id === 'clearSelection') {
		resetTool('select', []);
		render();
		return;
	}
	if (id.startsWith('forget-')) {
		const target = id.slice(7);
		if (!sheetVisible(w.d) || !w.health.redundant.includes(target) || w.health.partiallyRedundant?.includes(target))
			throw new Error('仅能放弃完全冗余的关系');
		return change('已放弃过定义的关系', (d) => {
			d.constraints = d.constraints.filter(c => c.id !== target);
		}, { select: [] });
	}
	if (id === 'checkContours')
		return guard(checkSketchContours);
	if (id === 'locateContour' && w.geometryIssue?.at) {
		const v = view();
		center = { ...w.geometryIssue.at };
		zoom = clamp(zoom * Math.max(1, Math.min(v.w, v.h) / (4 * v.s)), 0.005, 1000);
		draw();
		say(w.geometryIssue.message, true);
		return;
	}
	if (id.startsWith('pickContour-') && w.geometryIssue?.contours && sheetVisible(w.d)) {
		const ids = w.geometryIssue.contours[Number(id.slice('pickContour-'.length))];
		resetTool('select', ids.slice());
		render();
		say(`已选中整圈（${ids.length} 个实体），核对后可按 Delete 删除，Esc 取消选择`);
		return;
	}
	if (id === 'addFontName') {
		$('fontNameInput').value = '';
		$('dialogFontName').returnValue = '';
		$('dialogFontName').showModal();
		return;
	}
	if (id === 'refreshFonts')
		return guard(refreshNativeFonts);
	if (id === 'invertSelection') {
		const chosen = new Set(w.sel);
		resetTool('select', allSelectable(canvasSketch(w.d)).filter(item => !chosen.has(item)));
		render();
		return;
	}
	if (id.startsWith('drop-'))
		return remove([id.slice(5)]);
	if (id === 'cancel') {
		begin('select');
		return;
	}
	if (id === 'smart') {
		begin('dim');
		return;
	}
	if (id === 'delete') {
		remove(w.sel.filter(i => i !== 'O'));
		return;
	}
	if (id === 'coord') {
		const q = xy(mm('x'), mm('y'));
		const entry = Object.entries(w.d.points).find(([, p]) => dist(p, q) < 1e-9);
		return addPick(entry && w.f.infer && ui.prefs.snapEnabled ? { ...q, ref: entry[0] } : q);
	}
	if (id === 'repair') {
		const c = w.d.constraints.find(c => c.id === w.sel[0]);
		begin('dim');
		w.repair = c.id;
		Object.assign(w.f, {
			dimType: c.type,
			dimValue: c.type === 'conicRho' ? String(c.value) : radians(c.type) ? aval(c.value) : val(c.value),
			reference: c.reference,
		});
		panel();
		say('重新选择尺寸的引用，再点画布放置');
		return;
	}
	if (id === 'tangents') {
		return change('已显示样条端点切线手柄', (d) => {
			const e = d.entities[w.sel[0]];
			const ps = e.p.map(id => d.points[id]);
			const n = ps.length - 1;
			e.handles = { 0: point(d, mix(ps[0], ps[1], 1 / 6)), [n]: point(d, mix(ps[n], ps[n - 1], 1 / 6)) };
			for (const c of d.constraints.filter(c => c.type === 'fix' && c.refs[0] === e.id))
				c.fixed.pts.push(...Object.values(e.handles).map(id => ({ ...d.points[id] })));
		});
	}
	if (id === 'length') {
		const distance = mm('length') / (w.variant === 2 ? 2 : 1);
		return addPick(add(w.picks.at(-1), polar(angle('angle'), distance)));
	}
	if (id === 'finish')
		return finishStroke(true);
	if (id === 'apply')
		return apply();
	if (id === 'makeReference') {
		w.f.reference = true;
		w.f.dimValue = '';
		return w.dimAnchor ? createDim(w.dimAnchor) : apply();
	}
	if (id === 'toggleConstruction')
		return toggleConstruction();
	if (id === 'editPattern')
		return editPattern(w.sel[0]);
	if (id === 'editEquation') {
		const e = w.d.entities[w.sel[0]];
		resetTool('equation', []);
		w.editing = e.id;
		w.variant = Number(e.parametric);
		const [a, b] = e.p.map(id => w.d.points[id]);
		Object.assign(w.f, {
			cx: parameterDisplay(a.x, w.d.unit),
			cy: parameterDisplay(a.y, w.d.unit),
			angle: aval(dir(sub(b, a))),
			formulaX: e.formulaX,
			formulaY: e.formulaY,
			domainStart: e.domainFormulaStart ?? String(e.domainStart),
			domainEnd: e.domainFormulaEnd ?? String(e.domainEnd),
			construction: e.construction,
		});
		render();
		return;
	}
	if (transforming() && ['selectionCenter', 'origin'].includes(id)) {
		setTransformCenter(id === 'origin' ? w.d.points.O : selectionCenter());
		panel();
		draw();
		return;
	}
	if (id === 'origin') {
		Object.assign(w.f, { cx: '0', cy: '0', centerRef: 'O' });
		panel();
		draw();
		return;
	}
	if (['center', 'axis', 'axis1', 'axis2', 'base', 'skip'].includes(id)) {
		w.special = id;
		w.picks = [];
		say(
			{
				center: w.tool === 'scale' ? '点选缩放基点' : '点选旋转中心',
				axis: '点选镜像轴',
				axis1: '点选方向一直线',
				axis2: '点选方向二直线',
				base: '依次点选基点、目标点',
				skip: '点击阵列预览实例以跳过或恢复；Esc 结束',
			}[id],
		);
		return;
	}
	if (id === 'applyDim') {
		const input = detail.querySelector('[data-field=editDim]');
		updateDimension(w.sel[0], input.dataset.entered ? input.value : undefined, detail.querySelector('[data-field=editRef]').checked);
		return;
	}
	if (id === 'unlinkSketch') {
		const entity = w.sel[0];
		change('已解除草图关联', (d) => {
			d.constraints = d.constraints.filter(c => !c.sketchReference || c.refs[0] !== entity);
		});
		return;
	}
	if (['textImportFont', 'textPathPick', 'textPathDone', 'textPathClear', 'textPlaceAlongPath', 'textRunBold', 'textRunItalic', 'textRunRotate', 'textLinkPcb', 'textLinkSheet', 'textLinkCustom'].includes(id)) {
		return textAction(id);
	}
	if (['applyText', 'textCcw', 'textCw'].includes(id)) {
		const fields = activeTextFields();
		const step = id === 'textCcw' ? Math.PI / 2 : id === 'textCw' ? -Math.PI / 2 : 0;
		const data = textFromFields({ ...fields, textAngle: String(wrapTextRotation(numberInput(fields.textAngle, 'mm', true) + step)) });
		change('已更新文本', (d) => {
			const e = d.entities[w.sel[0]];
			d.textProperties = fields.textProperties;
			Object.assign(e, data);
			if (e.textStyle?.mode === 'outline')
				outlineText(d, { e });
		});
		w.textEditing = null;
		w.special = '';
		render();
		return;
	}
	if (id === 'applyPoint') {
		const ref = w.sel[0];
		const pid = w.d.entities[ref]?.p[0] || ref;
		const [x, y] = ['X', 'Y'].map((axis) => {
			const input = detail.querySelector(`[data-field=point${axis}]`);
			return input.dataset.entered ? entered(input.value) : w.d.points[pid][axis.toLowerCase()];
		});
		const target = xy(x, y);
		const d = copy(w.d);
		const stats = solveModel(d, { [pid]: target }, native);
		if (dist(d.points[pid], target) > 0.0001)
			throw new Error('该位置与已有约束冲突');
		accept(d, stats, null, '已更新点坐标');
		return;
	}
	if (id === 'drawNumeric' || id === 'exactEllipse') {
		const ids = change(`已按参数绘制${ui.cmds[w.tool].name}`, (d) => {
			const created = drawNumericEntity(d, w.tool, w.variant, w.picks, w.f, ui.prefs.dimensionDecimals);
			mirrorNew(d, created);
			return created;
		});
		const endpoint = ['line', 'construction'].includes(w.tool) && w.variant === 1 ? w.d.entities[ids[0]].p[1] : null;
		w.picks = endpoint ? [{ ...w.d.points[endpoint], ref: endpoint }] : [];
		delete w.f.numeric.x;
		delete w.f.numeric.y;
		const places = ui.prefs.dimensionDecimals;
		if (places != null) {
			for (const spec of numericDrawingFields(w.tool, w.variant, w.picks, w.f)) {
				if (Object.hasOwn(w.f.numeric, spec.key)) {
					const value = readParameter(w.f.numeric[spec.key], w.d.unit, spec.type, places);
					w.f.numeric[spec.key] = parameterDisplay(value, w.d.unit, spec.type, places);
				}
			}
		}
		panel();
		draw();
		return;
	}
	if (id === 'applyRadius' || id === 'applyGeometry') {
		const ref = w.sel[0];
		const values = {};
		for (const { key } of geometryParameters(w.d, w.d.entities[ref]).fields) {
			const input = detail.querySelector(`[data-field="${id === 'applyRadius' && key === 'radius' ? 'radius' : `geom-${key}`}"]`);
			if (input.dataset.entered)
				values[key] = input.value;
		}
		if (Object.keys(values).length)
			change('已更新几何参数', d => applyGeometryParameters(d, ref, values, doc => solveModel(doc, null, native), ui.prefs.dimensionDecimals));
		return;
	}
	if (id === 'convertHost') {
		return (async () => {
			if (!host)
				throw new Error('请从 PCB 文档打开插件');
			const sources = await host.selectedSources();
			const ids = change('已转换 PCB 参考几何', d =>
				sources.flatMap((s) => {
					const ids = decodeSource(d, s.source);
					ids.forEach((id) => {
						d.entities[id].source = s.id;
					});
					return ids;
				}));
			resetTool('select', ids);
			render();
		})();
	}
}
function special(q, hit, alt) {
	const f = w.f;
	const which = w.special;
	if (which === 'defineDatum') {
		const p = nearestSketchPoint(w.d, q, 9 / view().s);
		if (!p)
			throw new Error('请靠近一个已有的定义点');
		f[`defineDatum${f.defineAxis}`] = p.ref;
		w.special = '';
		panel();
		draw();
		return;
	}
	if (which === 'calibratePicture') {
		if (w.picks.length === 2)
			return;
		if (!pictureContains(draftPicture(), q))
			throw new Error('请在选中的图片范围内拾取校准点');
		if (w.picks.length && dist(q, w.picks[0]) < 1e-7)
			throw new Error('两个校准点不能重合');
		w.picks.push(q);
		panel();
		if (w.picks.length === 2) {
			say('输入两点间的实际距离，按 Enter 确认');
			detail.querySelector('[data-field="length"]')?.focus();
		}
		else {
			say('选取第二个点');
		}
		draw();
		return;
	}
	if (which === 'textPath') {
		const e = w.d.entities[hit];
		if (!e || ['point', 'text'].includes(e.kind))
			throw new Error('请选择直线、圆弧、圆、椭圆或样条等路径实体');
		const fields = activeTextFields();
		const path = w.d.groups?.find(g => g.kind === 'path' && g.seeds.includes(hit))?.seeds ?? [hit];
		fields.textPath = path.every(id => fields.textPath.includes(id))
			? fields.textPath.filter(id => !path.includes(id))
			: [...new Set([...fields.textPath, ...path])];
		panel();
		draw();
		return;
	}
	const p = alt ? q : localPick(snap(q));
	if (positioningClipboard())
		return placeClipboard(w.f.pastePinned ? clipboardCoordinates() : p);
	if (which === 'center' && transforming()) {
		setTransformCenter(p);
	}
	else if (which === 'center') {
		Object.assign(f, { cx: val(p.x), cy: val(p.y), centerRef: p.ref || null });
	}
	else if (['axis', 'axis1', 'axis2'].includes(which)) {
		if (w.d.entities[hit]?.kind !== 'line')
			throw new Error('请选择直线或中心线');
		if (which === 'axis') {
			f.axis = hit;
		}
		else {
			f[which === 'axis1' ? 'angle' : 'angle2'] = aval(dir(vector(w.d, hit)));
			f[which === 'axis1' ? 'axisRef' : 'axisRef2'] = hit;
		}
	}
	else if (which === 'base') {
		if (!w.picks.length) {
			w.picks = [p];
			say('点选目标点');
			return;
		}
		const delta = sub(p, w.picks[0]);
		f.dx = val(delta.x);
		f.dy = val(delta.y);
		w.picks = [];
	}
	else if (which === 'skip') {
		const previous = f.skip;
		f.skip = '';
		let all;
		try {
			all = patternPreview() || [];
		}
		finally {
			f.skip = previous;
		}
		const best = all
			.flatMap(g => g.pieces.map(s => ({ key: g.key, d: dist(q, nearestPiece(s, q)) })))
			.sort((a, b) => a.d - b.d)[0];
		if (!best || best.d > 9 / view().s)
			throw new Error('请点选预览实例的边');
		const key = best.key
			.split(',')
			.map(n => Number(n) + 1)
			.join(',');
		const set = new Set(
			String(previous)
				.split(/[;；\s]+/)
				.filter(Boolean),
		);
		if (set.has(key))
			set.delete(key);
		else set.add(key);
		f.skip = [...set].join('; ');
		panel();
		draw();
		return;
	}
	w.special = '';
	panel();
	draw();
	say(ui.cmds[w.tool].name);
}
function clickModel(q, hit, dim, event, reference) {
	if (w.tool === 'dynamicMirror') {
		if (w.d.entities[hit]?.kind !== 'line')
			throw new Error('请选择直线或中心线作为动态镜像轴');
		return enableDynamicMirror(hit);
	}
	if (w.special)
		return special(q, hit, event.altKey);
	if (w.tool === 'picture')
		return;
	if (w.tool === 'fullyDefine') {
		if (w.d.entities[hit])
			setSelection(hit, w.f.defineScope === 'selection');
		return;
	}
	if (drawingTools.includes(w.tool)) {
		const p = event.altKey ? q : localPick(snap(q));
		return addPick(p);
	}
	if (w.tool === 'convert' && reference) {
		w.referenceSelection = w.referenceSelection.includes(reference)
			? w.referenceSelection.filter(key => key !== reference)
			: [...w.referenceSelection, reference];
		panel();
		draw();
		return;
	}
	if (w.tool === 'dim') {
		const p = hit;
		const ready = dimensionTypes(w.d, geometryRefs()).length;
		if (p && (!w.sel.includes(p) || event.ctrlKey || event.metaKey)) {
			setSelection(p, true);
			return;
		}
		if (ready && !p) {
			createDim(q);
			return;
		}
		return;
	}
	if ((w.tool === 'dissolve' || transforming()) && w.d.patterns.some(k => k.id === hit)) {
		setSelection(hit, true);
		return;
	}
	if (w.tool === 'select') {
		if (!sheetVisible(w.d))
			return;
		const mod = !!(event.ctrlKey || event.metaKey);
		if (event.altKey && !dim) {
			// 按住 Alt 点击，依次选中指针下方相互重叠的曲线。
			const candidates = curveCandidates(w.d, q, view().s);
			if (candidates.length) {
				const at = candidates.findIndex(id => w.sel.length === 1 && w.sel[0] === id);
				w.sel = [candidates[(at + 1) % candidates.length]];
				panel();
				draw();
				return;
			}
		}
		if (event.shiftKey && !dim && hit) {
			w.sel = mergeSelection(w.sel, loopMembers(w.d, hit), mod);
			panel();
			draw();
			return;
		}
		const group = w.d.groups?.find(g => g.seeds.includes(hit));
		if (group && !mod) {
			w.sel = [...group.seeds];
			panel();
			draw();
			return;
		}
		setSelection(dim || hit, mod);
		return;
	}
	if (w.tool === 'extend' || w.tool === 'split' || (w.tool === 'trim' && w.variant !== 2)) {
		if (w.tool === 'trim' && w.d.patterns.some(k => k.id === hit))
			throw new Error('副本可作为剪裁边界。要更新整组阵列，请剪裁种子曲线');
		if (!hit || !w.d.entities[hit])
			return;
		if (w.tool === 'split' && w.d.entities[hit].kind === 'circle') {
			if (!w.picks.length) {
				w.picks = [{ ...q, on: hit }];
				say('在同一个圆上拾取第二个分割点');
				draw();
				return;
			}
			if (w.picks[0].on !== hit)
				throw new Error('请选择同一个圆');
			change('已分割圆', d => cut(d, hit, q, 'split', [], w.picks[0]));
			w.picks = [];
			render();
			return;
		}
		if (w.tool === 'trim' && [3, 4].includes(w.variant) && w.sel.length < 2) {
			setSelection(hit, true);
			say(w.sel.length < 2 ? '选择第二条边界' : '点击要剪裁的对象');
			return;
		}
		change(`已完成${ui.cmds[w.tool].name}`, d =>
			w.tool === 'extend'
				? extend(d, hit, q)
				: cut(
						d,
						hit,
						q,
						w.tool === 'split' ? 'split' : w.variant === 4 ? 'outside' : 'inside',
						w.variant >= 3 ? selectedEntities().filter(id => id !== hit) : [],
						null,
						w.f,
					));
		return;
	}
	if (dim || !hit)
		return;
	if (
		['linear', 'polar', 'offset', 'mirror', 'copy', 'move', 'scale', 'rotate', 'convert'].includes(w.tool)
		&& w.d.points[hit]
	) {
		hit = Object.values(w.d.entities).find(e => e.kind === 'point' && e.p[0] === hit)?.id ?? hit;
	}
	const refsOnly = relationTools.includes(w.tool) || ['stretch', 'fillet', 'chamfer'].includes(w.tool);
	if (!refsOnly && !w.d.entities[hit])
		return;
	if (w.tool === 'constructionToggle' && ['point', 'text'].includes(w.d.entities[hit].kind))
		return;
	setSelection(hit, true);
}
function fitSelect(boxStart, boxEnd, extendSelection, loop = false) {
	if (!sheetVisible(w.d))
		return;
	const v = view();
	const a = world(boxStart, v);
	const b = world(boxEnd, v);
	const min = xy(Math.min(a.x, b.x), Math.min(a.y, b.y));
	const max = xy(Math.max(a.x, b.x), Math.max(a.y, b.y));
	const inside = p => p.x >= min.x && p.x <= max.x && p.y >= min.y && p.y <= max.y;
	let ids;
	if (w.tool === 'stretch') {
		ids = Object.keys(w.d.points).filter(i => i !== 'O' && inside(w.d.points[i]));
	}
	else {
		const crossing = boxEnd.x < boxStart.x;
		const boxEdges = [min, xy(max.x, min.y), max, xy(min.x, max.y)].map((p, i, arr) => L(p, arr[(i + 1) % 4]));
		ids = outlines(w.d, true)
			.filter(g =>
				g.pieces.length
					? crossing
						? g.pieces.some(
								p => boxEdges.some(e => intersections(p, e).length) || samples(p, 0.1).some(inside),
							)
						: g.pieces.every((p) => {
								const b = physicalBox(p);
								return inside(xy(b.minX, b.minY)) && inside(xy(b.maxX, b.maxY));
							})
					: ['point', 'text'].includes(g.e.kind) && inside(g.map ? g.map(w.d.points[g.e.p[0]]) : w.d.points[g.e.p[0]]),
			)
			.map(g => g.id);
		if (loop) {
			const rings = shadeContours(w.d);
			ids = [...new Set(ids.flatMap(id => loopMembers(w.d, id, rings)))];
		}
	}
	w.sel = [...new Set([...(extendSelection ? w.sel : []), ...ids])];
	panel();
	draw();
	if (w.tool === 'select')
		say(w.sel.length ? `已选择 ${w.sel.length} 个对象（${w.tool === 'stretch' ? '点' : boxEnd.x < boxStart.x ? '交叉' : '窗口'}${loop ? ' · 整条轮廓' : ''}）` : '框内没有可选对象');
}
function hitAt(q, event) {
	if (!sheetVisible(w.d) && w.tool === 'select')
		return {};
	const el = event.target.closest?.('[data-hit],[data-dim]');
	const reference = event.target.closest?.('[data-reference]')?.dataset.reference;
	const dim = el?.dataset.dim;
	if (w.tool === 'dim')
		return { hit: closestDimensionTarget(w.d, q, geometryRefs(), view().s), dim };
	let hit = el?.dataset.hit;
	if (!dim && ((w.tool === 'select' && !hit) || [...relationTools, 'stretch', 'fillet', 'chamfer'].includes(w.tool))) {
		const p = nearestSketchPoint(w.d, q, 6 / view().s);
		if (p)
			hit = p.ref;
	}
	if (w.tool === 'trim' && !w.d.entities[hit])
		hit = nearestTrimTarget(trimGeometry(), q, 7 / view().s) ?? hit;
	const region = w.tool === 'select' && !w.special && !hit && !dim && !event.altKey
		? event.target.closest?.('[data-contour]')?.dataset.contour.split(' ')
		: undefined;
	return { hit, dim, reference, region };
}
function updateSweep(g, event) {
	const events = event.getCoalescedEvents?.() || [];
	let changed = false;
	for (const sample of [...events, event]) {
		const q = world(local(sample), view());
		const { count, reason } = sweepTrim(g.index, g.from, q, g.marked);
		if (count) {
			g.count += count;
			changed = true;
		}
		if (reason)
			g.reason = reason;
		if (dist(g.from, q) > 0.00001)
			g.trail.push(q);
		g.from = q;
	}
	if (changed) {
		const d = copy(w.d);
		applyTrimRanges(d, g.index, g.marked, erase, w.f.keepAsConstruction);
		previewDoc = d;
	}
}
canvas.addEventListener('pointerdown', e =>
	guard(() => {
		if (!ready || placing || e.button === 2)
			return;
		e.preventDefault();
		canvas.focus({ preventScroll: true });
		const start = local(e);
		const q = world(start, view());
		const { hit, dim, reference, region } = hitAt(q, e);
		const curveHandle = e.target.closest?.('[data-curvature-handle]')?.dataset.curvatureHandle;
		const pan = e.button === 1 || space;
		let mode = pan
			? 'pan'
			: curveHandle && w.tool === 'select'
				? 'curvature'
				: w.tool === 'ink'
					? 'ink'
					: region && !e.ctrlKey && !e.metaKey && !e.shiftKey
						? 'entity'
						: dim && w.tool === 'select'
							? 'label'
							: w.tool === 'trim' && w.variant === 1
								? 'power'
								: w.tool === 'select'
									&& !w.special
									&& hit
									&& hit !== 'O'
									&& !e.ctrlKey
									&& !e.metaKey
									&& !e.shiftKey
									&& !w.d.entities[hit]?.textStyle?.path?.length
									&& (w.d.points[hit] || w.d.entities[hit])
									? 'entity'
									: !hit && !dim && !w.special && ['select', 'stretch', 'rotate', 'scale'].includes(w.tool)
											? 'box'
											: 'click';
		if (!pan && positioningClipboard())
			mode = 'click';
		if (!pan && transforming() && !w.special && e.target.closest('[data-transform-handle]'))
			mode = 'transform';
		const handle = !pan && w.tool === 'picture' && !w.special && e.target.closest('[data-picture-handle]')?.dataset.pictureHandle;
		const picture = handle ? draftPicture() : null;
		drag = {
			type: picture ? 'picture' : mode,
			start,
			last: start,
			world: q,
			base: center,
			moved: false,
			hit: hit ?? region?.[0],
			reference,
			region,
			dim,
			sel: region && !hit ? region : w.sel.slice(),
			ctrl: e.ctrlKey || e.metaKey,
			shift: e.shiftKey,
			pointer: e.pointerId,
		};
		if (picture)
			Object.assign(drag, { picture, handle: handle === 'move' ? handle : Number(handle), doc: w.d });
		if (mode === 'transform') {
			const options = transformOptions();
			const field = w.tool === 'rotate' ? 'angle' : 'scale';
			Object.assign(drag, { options, field, old: w.f[field], entered: w.f.entered[field] });
		}
		if (mode === 'power') {
			drag.index = trimGeometry();
			drag.marked = new Map();
			drag.trail = [q];
			drag.count = 0;
			drag.from = q;
		}
		if (mode === 'ink')
			drag.trail = [q];
		if (mode === 'curvature') {
			const [id, end] = curveHandle.split(':');
			const e = w.d.entities[id];
			const frame = curvatureFrame(w.d, e)(Number(end));
			drag.curve = { id, index: Number(end) ? e.p.length - 1 : 0, normal: perp(frame.v), curvature: frame.curv };
		}
		canvas.setPointerCapture(e.pointerId);
	}));
function movePointer(e, altKey = e.altKey) {
	guard(() => {
		if (!ready || (!drag && (e.buttons & 2)) || (drag && drag.pointer !== e.pointerId))
			return;
		const now = local(e);
		const q = world(now, view());
		cursor = q;
		pointerRaw = q;
		overDimension = !!e.target.closest?.('[data-dim]');
		altHeld = altKey;
		if (!drag) {
			if (w.tool === 'trim' && w.variant !== 2) {
				const index = trimGeometry();
				const id = nearestTrimTarget(index, q, 7 / view().s);
				trimHighlight = null;
				if (id && (w.variant < 3 || w.sel.length === 2)) {
					try {
						const marked = chooseTrim(index, id, q, w.variant === 4 ? 'outside' : 'inside', w.variant >= 3 ? w.sel : []);
						trimHighlight = previewTrim(index.targets.get(id), marked);
					}
					catch { /* 不能裁剪的区段不显示高亮。 */ }
				}
				draw();
				return;
			}
			if (!snappingNow() && !pointPickTools.has(w.tool) && w.tool !== 'extend' && w.special !== 'defineDatum' && !(w.special === 'calibratePicture' && w.picks.length === 1)) {
				showCoords();
				return;
			}
			draw();
			return;
		}
		const g = drag;
		g.last = now;
		if (dist(g.start, now) > 3)
			g.moved = true;
		if (!g.moved)
			return;
		const dragDelta = sub(q, g.world);
		let delta = dragDelta;
		if (g.type === 'pan') {
			center = xy(g.base.x - (now.x - g.start.x) / view().s, g.base.y + (now.y - g.start.y) / view().s);
		}
		else if (g.type === 'transform') {
			const { center: pivot, angle, factor } = g.options;
			let value;
			if (g.field === 'angle') {
				const turn = dir(sub(q, pivot)) - dir(sub(g.world, pivot));
				const degrees = angle + Math.atan2(Math.sin(turn), Math.cos(turn)) * 180 / Math.PI;
				value = e.shiftKey ? Math.round(degrees / 15) * 15 : Number(degrees.toFixed(3));
			}
			else {
				const ratio = factor * dist(q, pivot) / dist(g.world, pivot);
				value = Math.max(e.shiftKey ? 0.1 : 0.0001, Number(ratio.toFixed(e.shiftKey ? 1 : 4)));
			}
			delete w.f.entered[g.field];
			w.f[g.field] = String(value);
			const input = detail.querySelector(`[data-field="${g.field}"]`);
			if (input)
				input.value = w.f[g.field];
		}
		else if (g.type === 'picture') {
			g.picturePreview = dragPicture(g.picture, g.handle, dragDelta);
			for (const [k, value] of Object.entries(pictureValues(g.picturePreview, ui.prefs.dimensionDecimals))) {
				const input = detail.querySelector(`[data-field="${k}"]`);
				if (input)
					input.value = value;
			}
		}
		else if (g.type === 'label') {
			previewDoc = copy(w.d);
			const c = previewDoc.constraints.find(c => c.id === g.dim);
			if (c)
				c.anchor = q;
		}
		else if (g.type === 'entity') {
			g.lastMove = e;
			const d = copy(w.d);
			const detaching = d.entities[w.detachTarget];
			const hit = detaching && (g.hit === detaching.id || detaching.p.includes(g.hit))
				? detachGeometry(d, detaching.id, g.hit === detaching.id ? null : g.hit).get(g.hit) ?? g.hit
				: g.hit;
			const group = d.groups?.find(group => group.seeds.includes(g.hit));
			const refs = g.sel.includes(g.hit) && hit === g.hit ? g.sel : group && !g.ctrl ? group.seeds : [hit];
			const pts = [
				...new Set(refs.flatMap(id => (d.entities[id] ? entityPoints(d.entities[id]) : [id]))),
			].filter(id => id !== 'O' && d.points[id]);
			// 直接捕捉被拖动的几何。以最靠近按下位置的点为锚点，
			// 整体调整位移，使锚点准确落在候选捕捉点上。
			if (!g.anchor || !d.points[g.anchor] || !pts.includes(g.anchor))
				g.anchor = pts.length ? pts.reduce((best, id) => (dist(d.points[id], g.world) < dist(d.points[best], g.world) ? id : best), pts[0]) : null;
			if (g.anchor) {
				const exclude = new Set([...pts, ...refs]);
				const target = add(d.points[g.anchor], dragDelta);
				// 拖动时只捕捉离散点和对齐线。若捕捉沿途曲线上的最近点，移动时会有黏滞感。
				// 此处与 SOLIDWORKS 的拖动行为保持一致。
				const landed = altKey ? null : snap(target, 0, { exclude, shared: false, snap: { ...ui.prefs.snap, nearest: false, tangents: false, angles: false, orthogonal: false } });
				if (landed?.snapType) {
					delta = sub(landed, d.points[g.anchor]);
					snapMark = landed;
				}
				else {
					snapMark = null;
				}
				g.anchorRef = landed?.snapType ? landed : null;
			}
			const move = Object.fromEntries(pts.map(id => [id, add(d.points[id], delta)]));
			try {
				const local = Object.values(d.entities).find(e => e.localEdit && e.p.includes(hit));
				const count = d.constraints.length;
				if (local) {
					const lock = new Set(Object.values(d.entities).filter(e => e.id !== local.id && e.kind === 'spline').flatMap(entityPoints));
					for (const id of lock)
						rule(d, 'fix', [id], { internal: true, fixed: { pts: [d.points[id]] } });
				}
				g.stats = solveModel(d, move, native);
				d.constraints.length = count;
				if (local)
					g.stats = solveModel(copy(d), null, native);
				g.selected = refs;
				for (const g of d.groups || []) {
					if (g.seeds.every(id => refs.includes(id)))
						g.base = add(g.base, delta);
				}
				previewDoc = d;
			}
			catch (error) {
				say(error.message, true);
			}
		}
		else if (g.type === 'power') {
			updateSweep(g, e);
		}
		else if (g.type === 'ink' && g.trail.length < 2000) {
			if (dist(q, g.trail.at(-1)) * view().s >= 2)
				g.trail.push(q);
		}
		else if (g.type === 'curvature') {
			const d = copy(w.d);
			const curve = d.entities[g.curve.id];
			const value = g.curve.curvature + dot(delta, g.curve.normal) * view().s / 110;
			curve.curvatures = { ...curve.curvatures, [g.curve.index]: value };
			const peer = d.entities[curve.mirrorPeer];
			if (peer?.kind === 'spline')
				peer.curvatures = { ...peer.curvatures, [g.curve.index]: -value };
			g.stats = solveModel(d, null, native);
			previewDoc = d;
		}
		scheduleDraw();
	});
}
canvas.addEventListener('pointermove', movePointer);
function refreshSnapPreview() {
	// 松开鼠标前，即使指针未移动，Alt 或 F3 的状态也可能改变。
	if (drag?.lastMove)
		movePointer(drag.lastMove, altHeld);
	else
		draw();
}
function endDrag(e, cancel = false) {
	if (!drag)
		return;
	const g = drag;
	if (!cancel && e.pointerId !== g.pointer)
		return;
	if (!cancel && g.lastMove && e.altKey !== altHeld)
		movePointer(e);
	if (!cancel && g.type === 'power' && (g.moved || dist(g.start, local(e)) > 3)) {
		g.moved = true;
		updateSweep(g, e);
	}
	trimHighlight = null;
	const d = previewDoc;
	drag = null;
	previewDoc = null;
	snapMark = null;
	if (canvas.hasPointerCapture(g.pointer))
		canvas.releasePointerCapture(g.pointer);
	if (g.type === 'transform') {
		if (cancel) {
			w.f[g.field] = g.old;
			w.f.entered[g.field] = g.entered;
		}
		panel();
		draw();
		return;
	}
	if (g.type === 'picture') {
		if (!cancel && g.doc === w.d && w.tool === 'picture' && g.picture.id === w.f.pictureId && dist(g.start, local(e)) > 3) {
			const pic = dragPicture(g.picture, g.handle, sub(world(local(e), view()), g.world));
			commitPicture(pic, g.handle === 'move' ? '已移动图片' : '已等比缩放图片');
		}
		else {
			panel();
			draw();
		}
		return;
	}
	if (cancel) {
		dimensionTap = null;
		if (g.type === 'pan')
			center = g.base;
		draw();
		return;
	}
	if (g.type === 'label' && !g.moved && !g.ctrl && e.button === 0) {
		const previous = dimensionTap;
		dimensionTap = { id: g.dim, doc: w.d, at: e.timeStamp, p: g.start };
		// 选中后重绘 SVG 会替换浏览器原先的点击目标。
		if (previous?.id === g.dim && previous.doc === w.d && e.timeStamp - previous.at <= 500 && dist(previous.p, g.start) <= 5) {
			dimensionTap = null;
			openDimensionEditor(g.dim);
			return;
		}
	}
	else {
		dimensionTap = null;
	}
	if (g.type === 'ink') {
		if (dist(g.trail.at(-1), world(local(e), view())) * view().s >= 2)
			g.trail.push(world(local(e), view()));
		change('已转换手绘笔迹', (d) => {
			const ids = sketchStroke(d, g.trail, w.f.inkMode, 3 / view().s, w.f);
			mirrorNew(d, ids);
		});
	}
	else if (!g.moved) {
		if (g.region && g.type !== 'pan') {
			w.sel = g.ctrl || g.shift ? mergeSelection(w.sel, g.region, g.ctrl) : g.region;
			w.textEditing = null;
			return render();
		}
		if (g.type !== 'pan')
			clickModel(g.world, g.hit, g.dim, e, g.reference);
	}
	else if (g.type === 'box') {
		fitSelect(g.start, g.last, g.ctrl, g.shift);
	}
	else if (g.type === 'entity' && d) {
		if (JSON.stringify(d.points) !== JSON.stringify(w.d.points)) {
			accept(d, g.stats, g.selected || [g.hit], g.anchorRef ? `已拖动 · 捕捉${snapLabel(g.anchorRef)}` : '已拖动');
		}
	}
	else if (g.type === 'label' && d) {
		accept(d, w.health, [g.dim], '已移动标注');
	}
	else if (g.type === 'curvature' && d) {
		accept(d, g.stats, [g.curve.id], '已调整端点曲率');
	}
	else if (g.type === 'power' && d && g.count) {
		accept(d, solveModel(d, null, native), [], `已剪裁 ${g.count} 段`);
	}
	else if (g.type === 'power' && g.moved && !g.count) {
		say(g.reason || '笔迹未穿过可剪裁的曲线');
	}
	draw();
}
canvas.addEventListener('pointerleave', () => {
	if (!drag) {
		pointerRaw = null;
		snapMark = null;
		snapGroupKey = '';
		heldGuides = [];
		draw();
	}
});
canvas.addEventListener('pointerup', e => guard(() => endDrag(e)));
canvas.addEventListener('pointercancel', e => endDrag(e, true));
canvas.addEventListener('dblclick', e =>
	guard(() => {
		if (!ready || placing)
			return;
		if (w.tool === 'spline') {
			if (w.picks.length > 1 && dist(w.picks.at(-1), w.picks.at(-2)) < 1e-6)
				w.picks.pop();
			return finishStroke(true);
		}
		if (w.tool !== 'select')
			return;
		const q = world(local(e), view());
		const { hit, dim } = hitAt(q, e);
		const targetDim = dim || document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-dim]')?.dataset.dim;
		if (targetDim)
			return;
		if (w.d.patterns.some(k => k.id === hit)) {
			editPattern(hit);
			return;
		}
		if (w.d.entities[hit]) {
			const group = new Set([hit]);
			const loc = id =>
				w.d.entities[id].p
					.filter((_, i) => w.d.entities[id].kind !== 'arc' || i > 0)
					.map(p => w.d.points[p]);
			const queue = [hit];
			while (queue.length) {
				const pts = loc(queue.pop());
				for (const e of Object.values(w.d.entities)) {
					if (
						!group.has(e.id)
						&& ['line', 'arc', 'spline'].includes(e.kind)
						&& loc(e.id).some(p => pts.some(q => dist(p, q) < 1e-5))
					) {
						group.add(e.id);
						queue.push(e.id);
					}
				}
			}
			w.sel = [...group];
			panel();
			draw();
		}
	}));
canvas.addEventListener(
	'wheel',
	(e) => {
		e.preventDefault();
		const p = local(e);
		const before = world(p, view());
		zoom = clamp(zoom * Math.exp(-e.deltaY * 0.0015), 0.005, 1000);
		center = add(center, sub(before, world(p, view())));
		draw();
	},
	{ passive: false },
);
function showEntityMenu(e, id) {
	if (!ready || placing || !sheetVisible(w.d) || (!w.d.entities[id] && !w.d.patterns.some(k => k.id === id)))
		return;
	e.preventDefault();
	if (!w.sel.includes(id))
		setSelection(id);
	const menu = $('entityMenu');
	const curve = w.d.entities[id];
	const comb = $('contextComb');
	comb.hidden = !curve || !curvatureFrame(w.d, curve);
	comb.textContent = curve?.comb ? '隐藏曲率梳' : '显示曲率梳';
	menu.hidden = false;
	menu.style.left = `${Math.max(0, Math.min(e.clientX, innerWidth - menu.offsetWidth))}px`;
	menu.style.top = `${Math.max(0, Math.min(e.clientY, innerHeight - menu.offsetHeight))}px`;
	$('contextDelete').focus();
}
$('contextComb').onclick = () => guard(() => {
	$('entityMenu').hidden = true;
	act('toggleComb');
});
$('contextDelete').onclick = () => guard(() => {
	$('entityMenu').hidden = true;
	remove(w.sel.slice());
	canvas.focus();
});
document.addEventListener('pointerdown', (e) => {
	if (!e.target.closest('#entityMenu'))
		$('entityMenu').hidden = true;
	if (dimensionEdit && !dimensionEditor.contains(e.target))
		closeDimensionEditor();
});
document.addEventListener('keydown', (e) => {
	if (e.key === 'Escape' && $('sheetRowMenu').matches(':popover-open')) {
		e.preventDefault();
		e.stopImmediatePropagation();
		$('sheetRowMenu').hidePopover();
		return;
	}
	if (e.key === 'Escape' && !$('entityMenu').hidden) {
		e.preventDefault();
		e.stopImmediatePropagation();
		$('entityMenu').hidden = true;
		canvas.focus();
	}
});
detail.addEventListener('contextmenu', (e) => {
	const item = e.target.closest('[data-act^="pick-"]');
	if (item)
		showEntityMenu(e, item.dataset.act.slice(5));
});
function rightClick(e, hit) {
	if (positioningClipboard())
		return cancelClipboard();
	if (w.tool === 'spline' && w.picks.length >= 2) {
		finishStroke(true);
	}
	else if (w.picks.length) {
		w.picks = [];
		panel();
		draw();
	}
	else {
		const id = w.d.points[hit] ? Object.values(w.d.entities).find(o => o.p.includes(hit))?.id : hit;
		showEntityMenu(e, id);
	}
}
const mouseGestures = bindMouseGestures(canvas, {
	canStart: () => ready && !placing && !drag,
	enabled: () => ui.prefs.gesturesEnabled,
	mapping: () => ui.prefs.gestures,
	name: id => ui.cmds[id].name,
	target: e => hitAt(world(local(e), view()), e).hit,
	tap: (e, hit) => guard(() => rightClick(e, hit)),
	command: id => guard(() => {
		begin(id);
		canvas.focus({ preventScroll: true });
	}),
});
document.addEventListener('click', (e) => {
	const variant = e.target.closest('[data-variant-tool]');
	if (variant) {
		$('variantMenu').hidePopover();
		guard(() => begin(variant.dataset.variantTool, Number(variant.dataset.variantIndex)));
		canvas.focus({ preventScroll: true });
		return;
	}
	const b = e.target.closest('[data-tool]');
	if (b)
		guard(() => begin(b.dataset.tool));
	const theme = e.target.closest('[data-theme-choice]');
	if (theme) {
		ui.prefs.theme = theme.dataset.themeChoice;
		ui.storePrefs();
		render();
	}
});
detail.addEventListener('toggle', (event) => {
	const block = event.target;
	if (block?.matches?.('details[data-section]'))
		setSectionOpen(block.dataset.section, block.open);
}, true);
detail.addEventListener('click', (e) => {
	const b = e.target.closest('[data-act]');
	if (b)
		guard(() => act(b.dataset.act, e));
});
function highlightDefinition(row) {
	const request = w.definition;
	if (!request)
		return;
	const group = request.candidates?.find(g => g.id === row?.dataset.groupPreview);
	const rule = request.plan?.added.find(c => c.id === row?.dataset.rulePreview);
	if (group) {
		const patterns = request.plan?.d.patterns.filter(k => k.seeds.includes(group.ids[0])) || [];
		request.highlight = [...group.ids, ...patterns.map(k => k.id)];
	}
	else {
		request.highlight = rule ? [rule.id, ...rule.refs] : null;
	}
	draw();
}
for (const event of ['pointerover', 'pointerout']) {
	detail.addEventListener(event, (e) => {
		if (!w.definition)
			return;
		const row = e.target.closest('[data-group-preview],[data-rule-preview]');
		if (row && !row.contains(e.relatedTarget))
			highlightDefinition(event === 'pointerover' ? row : null);
	});
}
function controlChange(e) {
	const input = e.target;
	const k = input.dataset.field;
	if (!k)
		return;
	if (k.startsWith('defineRelation-') || k.startsWith('defineGroup-')) {
		const list = k.startsWith('defineGroup-') ? 'defineGroups' : 'defineRelations';
		const id = k.slice(k.indexOf('-') + 1);
		w.f[list] = input.checked ? [...w.f[list], id] : w.f[list].filter(key => key !== id);
		panel();
		draw();
		return;
	}
	if (k === 'pictureId') {
		pictureFields(w.d.pictures?.find(pic => pic.id === input.value));
		panel();
		draw();
		return;
	}
	if (k === 'editSplineRational' || k === 'splineRational') {
		detail.querySelector('[data-spline-weights]').hidden = !input.checked;
		if (k === 'splineRational')
			w.f.splineRational = input.checked;
		draw();
		return;
	}
	if (k.startsWith('num-') || (w.tool === 'ellipse' && k.startsWith('ellipse'))) {
		const key = k.startsWith('num-') ? k.slice(4) : k[7].toLowerCase() + k.slice(8);
		w.f.numeric[key] = input.value;
		if (w.tool === 'circle' && ['radius', 'diameter'].includes(key)) {
			w.f.numericBasis = key;
			const other = key === 'radius' ? 'diameter' : 'radius';
			delete w.f.numeric[other];
			try {
				const size = entered(input.value) * (key === 'radius' ? 2 : 0.5);
				detail.querySelector(`[data-field="num-${other}"]`).value = parameterDisplay(size, w.d.unit, 'length', ui.prefs.dimensionDecimals);
			}
			catch { /* 输入框中的数字可能尚未输完。 */ }
		}
		draw();
		return;
	}
	if (k.startsWith('geom-') || k === 'radius') {
		const get = key => detail.querySelector(`[data-field="geom-${key}"]`);
		const { fields } = geometryParameters(w.d, w.d.entities[w.sel[0]]);
		const exact = key => fields.find(f => f.key === key)?.value;
		const length = key => get(key).dataset.entered ? entered(get(key).value) : exact(key);
		const derived = (target, value, type = 'length') => {
			delete target.dataset.entered;
			target.value = parameterDisplay(value, w.d.unit, type, ui.prefs.dimensionDecimals);
		};
		input.dataset.entered = 'true';
		try {
			if (k === 'radius')
				derived(get('diameter'), 2 * entered(input.value));
			if (k === 'geom-diameter')
				derived(detail.querySelector('[data-field=radius]'), length('diameter') / 2);
			if (k === 'geom-ratio')
				derived(get('b'), length('a') * readParameter(input.value, w.d.unit, 'ratio'));
			if (k === 'geom-a' && get('ratio').dataset.entered)
				derived(get('b'), length('a') * readParameter(get('ratio').value, w.d.unit, 'ratio'));
			else if (k === 'geom-a' || k === 'geom-b')
				derived(get('ratio'), length('b') / length('a'), 'ratio');
			if (k === 'geom-inner' || ((k === 'geom-radius' || k === 'geom-sides') && get('inner'))) {
				const n = Number(get('sides').value);
				if (Number.isInteger(n) && n >= 3) {
					const factor = Math.cos(Math.PI / n);
					if (k === 'geom-inner' || (k === 'geom-sides' && get('inner').dataset.entered))
						derived(get('radius'), length('inner') / factor);
					else
						derived(get('inner'), length('radius') * factor);
				}
			}
			if (get('overall') && ['geom-length', 'geom-width', 'geom-overall'].includes(k)) {
				const width = length('width');
				if (k === 'geom-overall' || (k === 'geom-width' && get('overall').dataset.entered))
					derived(get('length'), length('overall') - width);
				else
					derived(get('overall'), length('length') + width);
			}
		}
		catch { /* 应用参数时再校验尚未输完的数字。 */ }
		return;
	}
	if (['editDim', 'pointX', 'pointY'].includes(k)) {
		input.dataset.entered = 'true';
		return;
	}
	if (k === 'entityLayer') {
		if (!input.value || !(input.value in layers))
			return;
		return change('已更改输出层', (d) => {
			for (const id of selectedEntities()) {
				const entity = d.entities[id];
				entity.layer = input.value;
				// 副本主动改层后不再沿用来源铜层，原位编辑对象在属性栏锁定。
				delete entity.singleLayerKeepout;
				delete entity.pcbLayerId;
			}
		});
	}
	if (k.startsWith('text') || k.startsWith('editText')) {
		const key = k.startsWith('editText') ? `text${k.slice(8)}` : k;
		const fields = activeTextFields();
		if (key === 'textUnit') {
			const lengths = ['textHeight', 'textLineWidth', 'textExpansion', 'textAdvance', 'textBaseline'];
			for (const id of lengths) {
				if (String(fields[id]).trim())
					fields[id] = format(numberInput(fields[id], fields.textUnit), input.value);
			}
		}
		fields[key] = input.type === 'checkbox' ? input.checked : input.value;
		fields.entered ??= {};
		fields.entered[key] = true;
		fields.precision = ui.prefs.dimensionDecimals;
		if (['textMode', 'textUnit', 'textLinked', 'textReverse'].includes(key))
			panel();
		draw();
		return;
	}
	if (k === 'variant') {
		w.variant = Number(input.value);
		if (w.tool === 'equation' && ['sin(x)', 'sin(t)'].includes(w.f.formulaY))
			w.f.formulaY = w.variant === 1 ? 'sin(t)' : 'sin(x)';
		recentVariants.set(w.tool, w.variant);
		w.picks = [];
		panel();
		draw();
		showToolStep(true);
		return;
	}
	if (k === 'editRadialStyle') {
		return change('已修改标注样式', (d) => {
			const c = d.constraints.find(c => c.id === w.sel[0]);
			c.radialStyle = input.value;
		});
	}
	if (['editDim', 'editRef', 'editText', 'editTextHeight', 'editTextAngle', 'pointX', 'pointY', 'radius'].includes(k))
		return;
	w.f[k] = input.type === 'checkbox' ? input.checked : input.value;
	w.f.entered[k] = true;
	if (k === 'pasteX' || k === 'pasteY') {
		w.f.pastePinned = true;
		say('坐标已锁定 · 输入框内按 Enter 确认 · Esc 取消');
	}
	if (w.tool === 'picture' && ['pictureWidth', 'pictureHeight', 'pictureScale'].includes(k)) {
		w.f.pictureSizeKey = k;
		try {
			const values = pictureValues(draftPicture(), ui.prefs.dimensionDecimals);
			for (const other of ['pictureWidth', 'pictureHeight', 'pictureScale']) {
				if (other === k)
					continue;
				delete w.f.entered[other];
				w.f[other] = values[other];
				detail.querySelector(`[data-field="${other}"]`).value = values[other];
			}
		}
		catch { /* 允许暂时保留未完成的输入，直到用户应用。 */ }
	}
	if (w.special === 'calibratePicture' && k === 'length') {
		const output = detail.querySelector('[data-calibration-result]');
		try {
			const { pic } = picturePreview();
			const size = n => ui.prefs.dimensionDecimals == null ? val(n) : parameterDisplay(n, w.d.unit, 'length', ui.prefs.dimensionDecimals);
			output.textContent = input.value.trim() ? `校准后 ${size(pic.width)} × ${size(pic.width * pic.ratio)} ${w.d.unit}` : '';
			say('按 Enter 应用校准，Esc 取消');
		}
		catch { output.textContent = '请输入大于零的实际距离'; }
	}
	if (k === 'pasteLayer')
		canvas.focus({ preventScroll: true });
	if (['defineScope', 'defineMode', 'defineSideX', 'defineSideY'].includes(k)) {
		w.special = '';
		panel();
	}
	if (k === 'angle')
		w.f.axisRef = null;
	if (k === 'angle2')
		w.f.axisRef2 = null;
	if (k === 'cx' || k === 'cy')
		w.f.centerRef = null;
	if (k === 'dimType') {
		w.f.dimValue = '';
		w.f.radialStyle = '';
	}
	if (k === 'reference' && w.f.reference) {
		w.issue = '';
		w.conflicts = [];
	}
	if (['two', 'stepMode', 'dimType', 'reference', 'slotLength', 'transformCopy'].includes(k))
		panel();
	draw();
}
detail.addEventListener('input', (e) => {
	if (!['checkbox', 'select-one'].includes(e.target.type))
		guard(() => controlChange(e));
});
detail.addEventListener('change', (e) => {
	if (e.target.id === 'sketchPictureFile' && e.target.files[0]) {
		guard(() => importPicture(e.target.files[0]));
		return;
	}
	if (e.target.id === 'sketchTextFontFile' && e.target.files[0]) {
		const fields = activeTextFields();
		const file = e.target.files[0];
		guard(async () => {
			fields.textFace = await importTextFont(file);
			panel();
			draw();
		});
		return;
	}
	if (['checkbox', 'select-one'].includes(e.target.type))
		guard(() => controlChange(e));
});
detail.addEventListener('keydown', (e) => {
	if (e.key === 'Escape' && transforming()) {
		e.preventDefault();
		e.stopPropagation();
		begin('select');
		return;
	}
	if (e.key === 'Escape' && w.special === 'calibratePicture') {
		e.preventDefault();
		e.stopPropagation();
		act('cancelCalibration');
		canvas.focus({ preventScroll: true });
		return;
	}
	if (e.key === 'Escape' && positioningClipboard()) {
		e.preventDefault();
		e.stopPropagation();
		cancelClipboard();
		return;
	}
	if (e.key !== 'Enter' || !e.target.dataset.field)
		return;
	if (e.target.tagName === 'TEXTAREA' && !e.ctrlKey && !e.metaKey)
		return;
	e.preventDefault();
	guard(() => {
		const k = e.target.dataset.field;
		if (w.tool === 'picture')
			return act('apply');
		if (k === 'pasteX' || k === 'pasteY')
			return act('clipboardPosition');
		if (['x', 'y'].includes(k))
			return act('coord');
		if (k === 'length' && ['line', 'construction'].includes(w.tool))
			return act('length');
		if (k === 'editDim')
			return act('applyDim');
		if (k?.startsWith('editText'))
			return act('applyText');
		if (k === 'radius')
			return act('applyRadius');
		if (k === 'geom-diameter')
			return act('applyRadius');
		if (k?.startsWith('geom-'))
			return act('applyGeometry');
		if (k?.startsWith('num-') || k?.startsWith('ellipse'))
			return act('drawNumeric');
		if (['pointX', 'pointY'].includes(k))
			return act('applyPoint');
		if (
			['linear', 'polar', 'offset', 'rotate', 'scale', 'move', 'copy', 'fillet', 'chamfer', 'dim', 'equation', 'segment'].includes(
				w.tool,
			)
		) {
			return act('apply');
		}
	});
});
$('drawLayer').replaceChildren(...Object.entries(layers).map(([id, name]) => new Option(name, id)));
$('drawLayer').onchange = () => guard(() => {
	const layer = $('drawLayer').value;
	w.d = { ...w.d, drawLayer: layer };
	if (w.special === 'paste') {
		w.f.pasteLayer = 'current';
		canvas.focus({ preventScroll: true });
	}
	if (w.tool === 'text' && !textLayer(layer))
		resetTool('select', []);
	save();
	render();
});
$('sheetVisibility').onclick = () => guard(() => {
	const id = sheetId(w.d);
	const next = !sheetVisible(w.d);
	if (!next)
		resetTool('select', []);
	accept(setSheetVisible(w.d, id, next), w.health, null, `${next ? '已显示' : '已隐藏'} ${sheetName(w.d)}`);
});
$('sheetMenu').addEventListener('beforetoggle', (e) => {
	if (e.newState === 'open') {
		const rect = $('sheetPicker').getBoundingClientRect();
		e.currentTarget.style.left = `${rect.left}px`;
		e.currentTarget.style.top = `${rect.bottom + 3}px`;
	}
});
$('sheetMenu').addEventListener('click', e => guard(() => {
	const button = e.target.closest('[data-sheet-eye],[data-sheet-open]');
	if (!button || !ready || placing)
		return;
	if (button.dataset.sheetOpen) {
		$('sheetMenu').hidePopover();
		switchSheet(activateSheet(w.d, button.dataset.sheetOpen));
		return;
	}
	const id = button.dataset.sheetEye;
	const sheet = sheets(w.d).find(s => sheetId(s) === id);
	const visible = !sheetVisible(sheet);
	if (id === sheetId(w.d) && !visible)
		resetTool('select', []);
	accept(setSheetVisible(w.d, id, visible), w.health, null, `${visible ? '已显示' : '已隐藏'} ${sheetName(sheet)}`);
	[...$('sheetMenu').querySelectorAll('[data-sheet-eye]')].find(b => b.dataset.sheetEye === id)?.focus();
}));
$('sheetMenu').addEventListener('contextmenu', e => guard(() => {
	const row = e.target.closest('[data-sheet-row]');
	if (!row || !ready || placing)
		return;
	e.preventDefault();
	const id = row.dataset.sheetRow;
	const sheet = sheets(w.d).find(s => sheetId(s) === id);
	showSheetRowMenu(e, id, sheet ? sheetName(sheet) : '');
}));
$('sheetRowMenu').addEventListener('click', e => guard(() => {
	const item = e.target.closest('[data-sheet-action]');
	if (!item || item.disabled)
		return;
	const id = $('sheetRowMenu').dataset.sheet;
	$('sheetRowMenu').hidePopover();
	if (!id)
		return;
	$('sheetMenu').hidePopover();
	if (item.dataset.sheetAction === 'rename') {
		if (sheetId(w.d) !== id)
			switchSheet(activateSheet(w.d, id));
		return promptSheetName();
	}
	return requestDeleteSheet(id);
}));
document.addEventListener('pointerdown', (e) => {
	if (!$('sheetRowMenu').matches(':popover-open'))
		return;
	if (!e.target.closest('#sheetRowMenu'))
		$('sheetRowMenu').hidePopover();
}, true);
$('newSheet').onclick = () => guard(() => {
	switchSheet(addSheet(w.d));
	// 新建后立刻给一次命名机会，取消则保留默认名称
	promptSheetName();
});
$('deleteSheet').onclick = () => guard(() => requestDeleteSheet(sheetId(w.d)));
$('renameSheet').onclick = () => promptSheetName();
$('cancelSheetName').onclick = () => $('dialogSheetName').close('cancel');
$('dialogSheetName').addEventListener('close', () => guard(() => {
	const name = $('sheetNameInput').value.trim();
	if ($('dialogSheetName').returnValue === 'save' && name)
		change('已更改草图名称', (d) => { d.sheetName = name; });
	$('dialogSheetName').returnValue = '';
}));
$('cancelFontName').onclick = () => $('dialogFontName').close('cancel');
$('dialogFontName').addEventListener('close', () => guard(async () => {
	const name = $('fontNameInput').value.trim();
	const accepted = $('dialogFontName').returnValue === 'save' && name;
	$('dialogFontName').returnValue = '';
	if (!accepted)
		return;
	if (typeof edaApi?.sys_FontManager?.addFont !== 'function')
		throw new Error('当前 EDA 不支持添加字体');
	const added = await edaApi.sys_FontManager.addFont(name);
	if (added !== true)
		throw new Error(`EDA 未能添加字体 ${name}`);
	await refreshNativeFonts();
	if (!w.nativeFonts.includes(name))
		throw new Error(`EDA 字体列表暂未包含 ${name}，请稍后刷新`);
	say(`已添加字体 ${name}`);
}));
$('cancelSheetDelete').onclick = () => $('dialogSheetDelete').close('cancel');
$('dialogSheetDelete').addEventListener('close', () => guard(() => {
	const id = $('dialogSheetDelete').dataset.sheet;
	const accepted = $('dialogSheetDelete').returnValue === 'delete' && id;
	$('dialogSheetDelete').returnValue = '';
	delete $('dialogSheetDelete').dataset.sheet;
	if (!accepted)
		return;
	deleteSheetNow(id);
}));
$('undo').onclick = () => guard(() => restore(true));
$('redo').onclick = () => guard(() => restore(false));
$('fit').onclick = () => guard(fit);
$('locateOrigin').onclick = () => {
	center = xy(0, 0);
	draw();
};
for (const [id, key] of [
	['grid', 'grid'],
	['dimVis', 'dimensions'],
]) {
	$(id).onclick = () => {
		ui.prefs[key] = !ui.prefs[key];
		ui.storePrefs();
		render();
	};
}
for (const [id, key, val] of [
	['hideLeft', 'leftOpen', false],
	['showLeft', 'leftOpen', true],
	['hideRight', 'rightOpen', false],
	['showRight', 'rightOpen', true],
]) {
	$(id).onclick = () => {
		ui.prefs[key] = val;
		ui.storePrefs();
		render();
	};
}
$('dof').onclick = () => guard(toggleMotion);
$('units').onchange = e =>
	guard(() => {
		const u = e.target.value;
		const old = w.d.unit;
		if (old === u)
			return;
		const keys = ['x', 'y', 'cx', 'cy', 'pitch', 'pitch2', 'length', 'second', 'dx', 'dy'];
		if (dimensionQuantity(w.f.dimType) === 'length')
			keys.push('dimValue');
		const next = { ...w.f };
		next.numeric = { ...w.f.numeric };
		for (const spec of numericDrawingFields(w.tool, w.variant, w.picks, w.f)) {
			if (spec.type === 'length' && Object.hasOwn(next.numeric, spec.key) && String(next.numeric[spec.key]).trim())
				next.numeric[spec.key] = parameterDisplay(numberInput(next.numeric[spec.key], old), u);
		}
		for (const k of keys) {
			if (String(next[k] ?? '').trim())
				next[k] = format(numberInput(next[k], old), u);
		}
		if (positioningClipboard()) {
			next.pastePoint = clipboardCoordinates();
			next.pasteX = format(next.pastePoint.x, u);
			next.pasteY = format(next.pastePoint.y, u);
			next.entered = {};
		}
		if (w.tool === 'picture' && w.f.pictureId) {
			next.entered = { ...w.f.entered };
			for (const k of ['cx', 'cy', 'pictureWidth', 'pictureHeight', 'length']) {
				if (String(w.f[k] ?? '').trim()) {
					next[k] = parameterDisplay(mm(k), u);
					delete next.entered[k];
				}
			}
		}
		w.f = next;
		w.d = { ...w.d, unit: u };
		ui.prefs.unit = u;
		ui.storePrefs();
		save();
		render();
	});
function recognizeBoard(doc) {
	try {
		const count = featureCandidates(doc).length;
		w.lastRecognition = { doc, count };
		$('featureCount').textContent = String(count);
		$('featureCount').hidden = !count;
	}
	catch {
		// 识别失败时仍须允许打开板框进行修复。
		$('featureCount').hidden = true;
		ui.toast('部分特征识别失败，请检查轮廓后再打开关键参数', 'warn');
	}
}
$('keyParameters').onclick = () => guard(() => {
	if (!ready || placing || !sheetVisible(w.d))
		return;
	const doc = w.d;
	openFeatures(doc, selectedEntities(), ui, d => solveModel(d, null, native), ({ candidate, health, updates }) => {
		if (doc !== w.d || placing || !ready)
			throw new Error('草图已改变，请重新打开关键参数');
		resetTool('select', []);
		accept(candidate, health, [], `已更新 ${updates.length} 项板框特征`);
	});
});
async function rereadBoard() {
	const previous = w.d;
	const draft = await host.readOutline();
	const graphics = await reloadLayers('reread');
	if (previous !== w.d || placing)
		throw new Error('草图已改变，请再次读取板框');
	const merged = draft ? replaceBoardGeometry(previous, draft) : copy(previous);
	if (!draft) {
		merged.pcbOutline = '[]';
		merged.pcbReadRevision = host.revision;
		delete merged.pcbReadIssue;
		delete merged.pcbArcsRecovered;
		delete merged.pcbReadReport;
	}
	importPCBEdits(merged, graphics, editKeys(), true);
	const inferred = inferPCBRelations(merged, Object.keys(merged.entities).filter(id => !previous.entities[id]), native);
	const health = solveModel(merged, null, native);
	resetTool('select', []);
	const issue = draft?.pcbReadIssue;
	const message = draft ? '已从 PCB 原坐标读取板框' : '已确认 PCB 板框为空，可以放置当前草图';
	const count = merged.pcbEdits?.length;
	accept(merged, health, [], issue ? `已读取板框，但有警告：${issue}` : message + (count ? `，可原位编辑 ${count} 个图元` : '') + (inferred ? `，识别 ${inferred} 条几何关系` : ''));
	if (draft && !issue)
		recognizeBoard(w.d);
	if (issue) {
		w.geometryIssue = reviewContours();
		const warning = w.geometryIssue?.message || issue;
		panel();
		say(warning, true);
		ui.toast(`板框已导入（${draft.pcbReadReport}）。${warning}。修复后再放置到 PCB。`, 'warn', 9000);
	}
	fit();
}
$('readBoard').onclick = () => guard(() => {
	const summary = $('readReferenceSummary');
	summary.hidden = !ui.prefs.readLayersEnabled;
	const editing = editKeys();
	const names = editing.map(readLayerName).join('、');
	summary.textContent = summary.hidden
		? ''
		: names
			? `重新载入${names}的原图元，覆盖尚未放置的原位修改。可撤销此次读取。`
			: `同时刷新${ui.prefs.readLayers.map(readLayerName).join('、')}的参考图形。`;
	if (Object.keys(w.d.entities).length)
		return $('dialogRead').showModal();
	return rereadBoard();
});
$('cancelRead').onclick = () => $('dialogRead').close();
$('confirmRead').onclick = () => guard(() => {
	$('dialogRead').close();
	return rereadBoard();
});
async function restorePCB(which = 'initial') {
	if (!host || placing || !ready || !host.recoveryState(which).canRestore)
		throw new Error('当前没有可恢复的板框');
	placing = true;
	render();
	say('正在恢复板框…');
	try {
		const result = await host.restoreBaseline(w.d, $('locatePlacement').checked, which);
		void reloadLayers();
		say(`已恢复板框，草图保持不变${result.viewWarning || ''}`);
		return result;
	}
	catch (error) {
		fail(error);
		throw error;
	}
	finally {
		placing = false;
		render();
	}
}
async function previewSheet() {
	const request = ++previewSerial;
	const book = w.d;
	const chosen = $('placementSheet').value;
	const draft = sheets(book).find(s => sheetId(s) === chosen);
	placementApproval = null;
	$('confirmPlace').disabled = true;
	$('confirmPlace').textContent = '放置到 PCB';
	$('placementTarget').textContent = host.name;
	$('placementBody').removeAttribute('data-error');
	$('placementBody').textContent = '正在读取 PCB…';
	try {
		const outputs = pcbOutputs(draft);
		const plan = await host.preview(draft);
		if (request !== previewSerial || book !== w.d)
			return;
		$('placementBody').replaceChildren(placementSummary(outputs, plan, draft.unit));
		placementBook = book;
		placementDraft = draft;
		placementApproval = plan;
		$('confirmPlace').textContent = plan.repair ? '确认修复并替换' : plan.artworkOnly ? (outputs.every(o => o.board) ? '保留原板框' : '放置图层图元') : plan.replace.length ? '替换现有外框' : '放置到 PCB';
		if (plan.updates?.length && (plan.artworkOnly || !outputs.some(o => o.board)) && outputs.every(o => o.board || o.inPlace))
			$('confirmPlace').textContent = '原位更新';
		$('confirmPlace').disabled = false;
		if (!$('dialogPlacement').open)
			$('dialogPlacement').showModal();
	}
	catch (error) {
		if (request !== previewSerial)
			return;
		$('placementBody').dataset.error = 'true';
		$('placementBody').textContent = error.contact && chosen === sheetId(w.d) ? geometryDetails(error).message : error.message;
		if (chosen === sheetId(w.d))
			fail(error);
	}
}
$('place').onclick = () => guard(() => {
	if (!host)
		throw new Error('请在嘉立创 EDA 的 PCB 文档中打开插件后放置');
	updateSheetOptions($('placementSheet'), w.d, sheetId(w.d));
	if (sheets(w.d).length > 1 && !$('dialogPlacement').open)
		$('dialogPlacement').showModal();
	return previewSheet();
});
$('placementSheet').onchange = () => guard(previewSheet);
$('closePlace').onclick = $('cancelPlace').onclick = () => $('dialogPlacement').close();
$('dialogPlacement').addEventListener('close', () => {
	previewSerial++;
});
$('confirmPlace').onclick = () => guard(async () => {
	if (placing || !host || !placementApproval)
		return;
	if (w.d !== placementBook)
		throw new Error('草图已修改，请重新预览');
	placing = true;
	$('confirmPlace').disabled = true;
	$('dialogPlacement').close();
	render();
	say('正在放置草图…');
	try {
		const result = await host.place(placementDraft, placementApproval, placementBook, $('locatePlacement').checked);
		void reloadLayers();
		automation.manualPlacement();
		const allBoard = pcbOutputs(placementDraft).every(l => l.board);
		const message = !result.total
			? '图元无变化，无需重复放置'
			: allBoard
				? `已放置 1 个外轮廓、${result.holes} 个内槽`
				: `${sheetName(placementDraft)} 已放置到 PCB，共 ${result.total} 个图元${result.updated ? `，其中原位更新 ${result.updated} 个` : ''}`;
		say(message + result.viewWarning);
	}
	catch (error) {
		if (sheetId(placementDraft) !== sheetId(w.d))
			say(`${sheetName(placementDraft)}：${error.message}`, true);
		else fail(error);
	}
	finally {
		placing = false;
		$('confirmPlace').disabled = false;
		render();
	}
});
window.addEventListener('keydown', (e) => {
	if (e.key === 'Escape' && mouseGestures.cancel()) {
		e.preventDefault();
		return;
	}
	if (dimensionEdit) {
		if (e.key === 'Escape') {
			e.preventDefault();
			closeDimensionEditor(true);
		}
		return;
	}
	const key = e.key.toLowerCase();
	const mod = e.ctrlKey || e.metaKey;
	const action = ui && shortcutAction(ui.prefs.shortcuts, keyChord(e));
	const clipboardKey = ['copySelection', 'paste', 'cutSelection'].includes(action);
	const historyKey = action === 'undo' || action === 'redo';
	if (
		$('prefs').open
		|| $('constraintReview')?.open
		|| $('dialogSheetName').open
		|| $('dialogFontName').open
		|| $('dialogSheetDelete').open
		|| $('dialogRead').open
		|| $('featureDialog').open
		|| $('traceDialog').open
		|| $('dialogPlacement').open
		|| $('aiReviewDialog')?.open
		|| $('restoreDialog').open
		|| $('variantMenu').matches(':popover-open')
		|| e.target.closest('input,textarea')
		|| (!(mod && (clipboardKey || historyKey)) && e.target.closest('select'))
		|| e.target.isContentEditable
		|| !ready
		|| placing
	) {
		return;
	}
	if (key === 'alt' && pointerRaw && !e.repeat) {
		altHeld = true;
		refreshSnapPreview();
	}
	if (key === 'tab' && w.tool === 'dim' && pointerRaw && !drag && !altHeld && ui.prefs.snapEnabled && dimensionPoints?.choices.length > 1) {
		e.preventDefault();
		const n = dimensionPoints.choices.length;
		dimensionPoints.index = (dimensionPoints.index + (e.shiftKey ? -1 : 1) + n) % n;
		canvas.focus({ preventScroll: true });
		draw();
		return;
	}
	if (key === 'tab' && pointerRaw && !drag && snapMark?.candidateCount > 1) {
		e.preventDefault();
		snap(pointerRaw, e.shiftKey ? -1 : 1);
		canvas.focus({ preventScroll: true });
		draw();
		return;
	}
	if (Object.hasOwn(viewActions, action)) {
		e.preventDefault();
		if (!e.repeat) {
			$(action).click();
			if (action === 'snapToggle' && drag?.lastMove)
				refreshSnapPreview();
		}
		return;
	}
	if (clipboardKey) {
		e.preventDefault();
		if (e.repeat)
			return;
		guard(() => {
			if (drag)
				endDrag(e, true);
			if (action !== 'paste') {
				const cut = action === 'cutSelection';
				const fragment = cut
					? change('已剪切草图对象', d => cutSketchSelection(d, sheetVisible(d) ? w.sel : []), { select: [] })
					: copySketchSelection(canvasSketch(w.d), w.sel);
				w.sketchClipboard = { ...fragment, cut };
				beginClipboard('copyBase');
				const count = fragment.entities.length + fragment.standalone.length + fragment.patterns.length;
				const relations = fragment.constraints.filter(c => !c.internal).length;
				say(`已${cut ? '剪切' : '复制'} ${count} 个对象、${relations} 项尺寸与关系 · 拾取基点或直接${pasteHint()}`);
				return;
			}
			beginClipboard('paste');
			say('单击指定落点 · Enter 原位粘贴 · Esc 取消');
		});
		return;
	}
	if (action === 'selectAll') {
		e.preventDefault();
		if (e.repeat)
			return;
		if (drag)
			endDrag(e, true);
		const ids = allSelectable(canvasSketch(w.d));
		window.getSelection()?.removeAllRanges();
		if (transforming())
			w.sel = ids;
		else
			resetTool('select', ids);
		render();
		canvas.focus({ preventScroll: true });
		say(ids.length ? `已全选 ${ids.length} 个草图对象` : '当前草图没有可选对象');
		return;
	}
	if (action === 'invertSelection') {
		e.preventDefault();
		if (e.repeat)
			return;
		if (drag)
			endDrag(e, true);
		const chosen = new Set(w.sel);
		const ids = allSelectable(canvasSketch(w.d)).filter(id => !chosen.has(id));
		window.getSelection()?.removeAllRanges();
		resetTool('select', ids);
		render();
		canvas.focus({ preventScroll: true });
		say(ids.length ? `已反选 ${ids.length} 个草图对象` : '已取消全部选择');
		return;
	}
	if (historyKey) {
		e.preventDefault();
		guard(() => restore(action === 'undo'));
		return;
	}
	if (action === 'deleteSelection') {
		e.preventDefault();
		if (!e.repeat)
			guard(() => act('delete'));
		return;
	}
	if (action && Object.hasOwn(ui.cmds, action)) {
		e.preventDefault();
		if (!e.repeat && !drag)
			guard(() => begin(action));
		return;
	}
	if (mod || e.altKey || e.isComposing)
		return;
	if (positioningClipboard() && (key === 'escape' || (key === 'enter' && !e.target.closest('button')))) {
		e.preventDefault();
		if (drag)
			endDrag(e, true);
		if (key === 'escape')
			cancelClipboard();
		else if (!e.repeat)
			guard(() => placeClipboard(w.sketchClipboard.base));
		return;
	}
	if (key === 'tab' && !e.shiftKey && e.target === canvas && !drag && numericFamilies.includes(w.tool)) {
		const primary = { line: 'length', construction: 'length', rect: 'width', arc: 'radius', slot: 'width', circle: 'diameter', polygon: 'diameter' };
		const field = w.tool === 'ellipse' ? 'ellipseA' : `num-${primary[w.tool]}`;
		const input = detail.querySelector(`[data-field="${field}"]`);
		if (input) {
			e.preventDefault();
			input.focus();
			input.select();
			return;
		}
	}
	if (key === 'escape') {
		if (drag?.type === 'picture' || drag?.type === 'transform')
			return endDrag(e, true);
		if (drag)
			endDrag(e, true);
		if (w.special === 'calibratePicture')
			return act('cancelCalibration');
		if (w.special) {
			w.special = '';
			w.picks = [];
			render();
			return;
		}
		if (w.tool === 'fullyDefine' || transforming()) {
			begin('select');
			return;
		}
		if (w.tool === 'select' && w.sel.length) {
			resetTool('select', []);
			render();
			return;
		}
		if (w.sel.length || w.referenceSelection.length) {
			w.referenceSelection = [];
			w.dimAnchor = null;
			setSelection(null);
			return;
		}
		if (w.tool !== 'select')
			begin('select');
		return;
	}
	if (key === 'enter' && e.target === canvas && transforming() && !drag && !w.special) {
		e.preventDefault();
		guard(apply);
		return;
	}
	if (key === 'enter' && w.tool === 'spline') {
		e.preventDefault();
		guard(() => finishStroke(true));
		return;
	}
	if (key === 'enter' && e.target === canvas && w.tool === 'select' && w.sel.length === 1 && w.d.constraints.some(c => c.id === w.sel[0] && c.dimension && !c.dangling)) {
		e.preventDefault();
		guard(() => openDimensionEditor(w.sel[0]));
		return;
	}
	if (key === ' ') {
		space = true;
		e.preventDefault();
	}
});
window.addEventListener('keyup', (e) => {
	if (e.key === 'Alt' && altHeld) {
		altHeld = false;
		refreshSnapPreview();
	}
	if (e.code === 'Space')
		space = false;
});
window.addEventListener('blur', () => {
	if (drag?.type === 'picture')
		endDrag(null, true);
	altHeld = false;
	space = false;
	pointerRaw = null;
	snapMark = null;
	draw();
});
window.addEventListener('pagehide', () => {
	automation?.close();
	host?.releaseBaseline();
	flushSave(false);
});
document.addEventListener('visibilitychange', () => {
	if (document.visibilityState === 'hidden')
		flushSave();
});
new ResizeObserver(() => draw()).observe(stage);
window.addEventListener('resize', () => {
	if (ui) {
		ui.applyStyle();
		draw();
	}
});
automation = createAutomation({
	book: () => w.d,
	selection: () => w.sel,
	solve: d => solveModel(d, null, native),
	saved: () => !savePending && savedRevision === saveRevision,
	restore: restorePCB,
	busy: reviewing => !!(!ready || placing || drag || dimensionEdit || w.tool !== 'select' || w.editing || positioningClipboard()
		|| document.querySelector(reviewing ? 'dialog[open]:not(#aiReviewDialog)' : 'dialog[open]')
		|| document.activeElement?.matches('#detail input, #detail textarea')),
	commit({ candidate, health, summary }) {
		resetTool('select', []);
		accept(candidate, health, [], '已应用 AI 修改', { synchronized: true });
		fit();
		if (automation.access.autoApply)
			revealAdditions(canvas, summary.added);
	},
	async place({ candidate, proposal }) {
		placing = true;
		render();
		say('正在放置草图…');
		try {
			const result = await host.place(candidate, proposal, candidate, $('locatePlacement').checked);
			void reloadLayers();
			say(`已放置到 PCB，共 ${result.total} 个图元${result.viewWarning}`);
			return result;
		}
		catch (error) {
			fail(error);
			throw error;
		}
		finally {
			placing = false;
			render();
		}
	},
	fail,
});
async function start() {
	ui = attachChrome({
		automation,
		reloadLayers: () => reloadLayers('settings'),
		host: () => host,
		editor: () => edaApi,
		async restore(which) {
			await restorePCB(which);
			automation.manualPlacement();
		},
		tool: () => w.tool,
		variant: id => w.tool === id ? w.variant : recentVariants.get(id) ?? (id === 'trim' ? 1 : 0),
		render,
		draw,
	});
	resetTool('select', []);
	render();
	const api = typeof eda === 'undefined' ? null : eda;
	edaApi = api;
	let importNote = '';
	let importError = false;
	try {
		if (api) {
			host = await openHost(api);
			w.d = host.sketch;
			if (host.hasDraft)
				await host.captureBaseline();
			if (!host.hasDraft) {
				try {
					const draft = await host.readOutline();
					if (draft) {
						w.d = draft;
						importNote = draft.pcbReadIssue
							? `已读取板框（${draft.pcbReadReport}），但有警告：${draft.pcbReadIssue}`
							: '已从 PCB 原坐标读取板框';
					}
				}
				catch (error) {
					importNote = `读取 PCB 板框失败：${error.message}`;
					importError = true;
				}
			}
			$('documentName').textContent = host.name;
			setTextDocumentName(host.name);
		}
		else {
			w.d.unit = ui.prefs.unit;
			$('documentName').textContent = '本地草图';
		}
		try {
			[native, w.nativeFonts] = await Promise.all([
				loadNative(api),
				readNativeFonts(api).then(fonts => fonts || ['default']),
				loadTextFonts(api).catch(() => null),
			]);
		}
		catch (error) {
			throw new Error(`PlaneGCS 加载失败，草图已保留。${error.message}`);
		}
		if (host && !host.hasDraft && w.d.pcbOutline)
			inferPCBRelations(w.d, Object.keys(w.d.entities), native);
		const synced = syncSketchReferences(w.d, s => solveModel(s, null, native));
		w.d = synced.book;
		w.health = synced.health || solveModel(w.d, null, native);
		w.f = defaults();
		const recover = host?.hasDraft && w.d.pcbRetained?.length;
		const graphics = await reloadLayers(host?.hasDraft && !recover ? 'refresh' : 'initial');
		if (recover && graphics?.pcbEdits)
			graphics.pcbEdits = graphics.pcbEdits.filter(edit => w.d.pcbRetained.includes(edit.id));
		if (graphics && (!host?.hasDraft || graphics.pcbEdits?.length)) {
			const existing = new Set(Object.keys(w.d.entities));
			if (importPCBEdits(w.d, graphics, editKeys())) {
				inferPCBRelations(w.d, Object.keys(w.d.entities).filter(id => !existing.has(id)), native);
				w.health = solveModel(w.d, null, native);
			}
		}
		if (host && !host.hasDraft && w.d.pcbOutline && !w.d.pcbReadIssue)
			recognizeBoard(w.d);
		if (w.d.pcbReadIssue) {
			w.geometryIssue = reviewContours();
			if (w.geometryIssue) {
				importNote = `读取警告 · ${w.geometryIssue.message}`;
				importError = true;
			}
		}
		fit();
		const legacy = host && legacyViewport(api, host, () => ({
			sketch: w.d,
			editor: { tool: w.tool, sel: w.sel, referenceSelection: w.referenceSelection, variant: w.variant, picks: w.picks, f: w.f, editing: w.editing, textEditing: w.textEditing, special: w.special, repair: w.repair, dimAnchor: w.dimAnchor, mirrorAxis: w.mirrorAxis, detachTarget: w.detachTarget, sketchClipboard: w.sketchClipboard, undo, redo, zoom, center },
		}), (state) => {
			const { undo: back, redo: forward, zoom: scale, center: focus, ...editor } = state;
			Object.assign(w, editor);
			undo.splice(0, undo.length, ...back);
			redo.splice(0, redo.length, ...forward);
			zoom = scale;
			center = focus;
		}, (busy) => {
			placing = busy;
			render();
		});
		if (legacy)
			await legacy.receive();
		bindFullscreen($('fullscreen'), api, fail, legacy);
		ready = true;
		automation.start(api, host);
		render();
		say(importNote || (Object.keys(w.d.entities).length ? '已载入草图' : '选择绘制工具开始草图'), importError);
	}
	catch (err) {
		fail(err);
	}
}
void start();
