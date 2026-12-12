import { dimensionInputValue, dimensionSymbol, dimensionUnit, drawScene, radialStyles, world } from './canvas.js';
import { attachChrome, toolKeys } from './chrome.js';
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
import { detachGeometry, dissolveGeometry, independentMove, insertBlock, makeGroup, relocateSketch, repairDimension, repairRelation, replaceGeometry, shadeContours, sketchStroke } from './draft-tools.js';
import { curveDomain, equationSymbols, sketchExpression } from './equations.js';
import { bindFullscreen, legacyViewport } from './fullscreen.js';
import { planDefinition } from './fully-define.js';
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
import { relationTools, renderPanel, setSectionOpen } from './inspector.js';
import { loadNative } from './native.js';
import { drawNumericEntity, numericDrawingFields, numericFamilies } from './numeric-drawing.js';
import { layers, pcbOutputs, textLayer } from './pcb-layers.js';
import { reviewConstraints } from './repair-dialog.js';
import {
	activateSheet,
	addSheet,
	deleteSheet,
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
import { copySketchSelection, cutSketchSelection, pasteSketchSelection } from './sketch-clipboard.js';
import { nearestSketchPoint, pointSnapPixels, snapCandidates, snapLabel } from './snaps.js';
import {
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
let referenceCache;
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
const geometryRefs = () => w.sel.filter(id => w.d.entities[id] || w.d.points[id]);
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
	// Shift+click: the closed ring that contains this edge, matching the tangent/loop chain in
	// SolidWorks. An edge that belongs to no closed ring selects on its own.
	if (!d.entities[id] && !d.patterns.some(p => p.id === id))
		return [id];
	try {
		const ring = (rings || shadeContours(d)).find(parts => parts.some(p => p.owner === id));
		if (ring)
			return [...new Set(ring.map(p => p.owner))];
	}
	catch { /* A branched or open component simply has no loop to offer. */ }
	return [id];
}
function allSelectable(d) {
	// Entities, patterns and stand-alone sketch points. Points that belong to an entity are
	// reached through that entity, so listing them separately would only flood the chip list.
	const owned = new Set(Object.values(d.entities).flatMap(entityPoints));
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
	// Checking on every panel render would hammer the host, and re-rendering on every check
	// would loop. Throttle, and only repaint when the list actually changed.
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
	// draw() runs on every pointer event. Only speak up when the reason changes, and keep the
	// message latched so a flickering preview cannot spam the status bar or the toast stack.
	const message = error?.message || String(error);
	if (message === previewError)
		return;
	previewError = message;
	previewErrorAt = Date.now();
	say(message, true);
	ui?.toast?.(message, 'error');
}
function clearPreviewError() {
	// Held for a moment so an alternating preview does not flash the hint bar every frame.
	if (!previewError || Date.now() - previewErrorAt < 900)
		return;
	previewError = '';
	say(ui.cmds[w.tool]?.name || '');
}
function logFailure(error) {
	try {
		edaApi?.sys_Log?.add?.(`板框草图：${error?.message || error}`, 'error');
	}
	catch { /* Logging must never mask the original failure. */ }
	fail(error);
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
	if (error?.ids) {
		const ids = new Set(error.ids.filter(Boolean));
		for (const e of Object.values(w.d.entities)) {
			if (e.p.some(id => ids.has(id)))
				ids.add(e.id);
		}
		w.geometryIssue = { ids: [...ids], at: error.at };
		panel();
		draw();
	}
	say(error?.message || String(error), true);
	ui?.toast?.(error?.message || String(error), 'error');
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
	if (!host)
		return;
	// save() runs once per committed edit, not per frame, so it is written straight away.
	// host.save already serialises the writes. Deferring it risked losing the last edit when
	// the host tears the iframe down without a pagehide.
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
function accept(d, result, nextSelection, tag, { recordHistory = true } = {}) {
	const synced = syncSketchReferences(d, s => solveModel(s, null, native));
	d = synced.book;
	result = synced.health || result;
	if (recordHistory)
		remember(w.d);
	w.conflicts = [];
	w.issue = '';
	const checkGeometry = w.geometryIssue && sheetId(w.d) === sheetId(d);
	w.geometryIssue = null;
	resetSheetTargets(d);
	w.d = d;
	if (checkGeometry && Object.keys(d.entities).length) {
		try {
			pcbOutputs(d);
		}
		catch (error) {
			if (error.ids)
				w.geometryIssue = { ids: error.ids, at: error.at };
		}
	}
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
	w.geometryIssue = null;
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
		id === 'select' || drawingTools.includes(id) ? [] : geometryRefs(),
	);
	if (id === 'fullyDefine') {
		w.sel = selectedEntities();
		w.f.defineScope = w.sel.length ? 'selection' : 'all';
		w.f.defineMode = 'smart';
		w.f.defineDatum = 'O';
		ui.prefs.rightOpen = true;
	}
	if (id === 'variables')
		w.f.variables = w.d.variables || '';
	if (id === 'insertBlock')
		w.f.groupId = w.d.groups?.find(g => g.kind === 'block')?.id || '';
	if (id === 'picture')
		pictureFields(w.d.pictures?.[0]);
	if (preset !== undefined && variants[id]?.[preset]) {
		w.variant = preset;
		recentVariants.set(id, preset);
	}
	if (id === 'equation' && w.variant === 1)
		w.f.formulaY = 'sin(t)';
	render();
	const mode = variants[id]?.[w.variant];
	say(['line', 'construction'].includes(id) && w.variant === 2
		? '先指定中点，再指定任一端点或输入总长度。'
		: mode && preset !== undefined ? `${mode} · ${ui.cmds[id].step}` : ui.cmds[id].step);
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
	// deleteSheet returns a fresh document rather than mutating, so it cannot go through
	// change(); it follows the same accept-the-next-document route as switching sheets.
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
function referenceView() {
	if (referenceCache?.book !== w.d) {
		const references = visibleReferences(w.d);
		referenceCache = { book: w.d, references, snapping: referenceSnapSketch(canvasSketch(w.d), references) };
	}
	return referenceCache;
}
function scheduleDefinition() {
	const { defineMode: mode, defineScope: scope, defineDatum: datum } = w.f;
	const selection = selectedEntities();
	const key = [scope, mode, datum, ...selection].join('/');
	if (w.definition?.doc === w.d && w.definition.key === key)
		return;
	const request = { doc: w.d, key };
	w.definition = request;
	const stale = () => w.definition !== request || w.tool !== 'fullyDefine' || request.doc !== w.d;
	setTimeout(async () => {
		if (stale())
			return;
		try {
			request.plan = await planDefinition(request.doc, { scope, mode, datum, selection, offset: 26 / view().s }, native, stale);
		}
		catch (error) {
			request.error = error.message;
		}
		if (!stale()) {
			panel();
			draw();
		}
	}, 0);
}
function panel() {
	if (w.tool === 'fullyDefine' && ready)
		scheduleDefinition();
	w.cmds = ui.cmds;
	$('inspectorTitle').textContent = w.tool === 'select' ? '属性' : ui.cmds[w.tool].name;
	const references = w.referenceSelection.map(key => referenceView().references.get(key)).filter(Boolean);
	const health = sheetVisible(w.d) ? w.health : { redundant: [] };
	const target = sheetVisible(w.d) && w.sel.length === 1 && (w.tool === 'select' || relationTools.includes(w.tool)) ? geometryRefs()[0] : null;
	if (target && (motionCache?.doc !== w.d || motionCache.id !== target))
		motionCache = { doc: w.d, id: target, motion: entityMobility(w.d, target) };
	w.mobility = target ? motionCache.motion : null;
	renderPanel(detail, { ...w, health, d: canvasSketch(w.d), references, dimensionDecimals: ui.prefs.dimensionDecimals });
	for (const item of detail.querySelectorAll('[data-act^="pick-"]')) {
		item.classList.toggle('has-error', [...(w.conflicts || []), ...(w.geometryIssue?.ids || [])].includes(item.dataset.act.slice(5)));
	}
	// Keep the EDA font list current without making the user press 刷新 every time.
	if (w.tool === 'text' || w.d.entities[w.sel[0]]?.kind === 'text')
		void ensureNativeFonts();
}
function render() {
	if (!ui)
		return;
	ui.prefs.unit = w.d.unit;
	ui.applyStyle();
	ui.refreshControls();
	for (const button of document.querySelectorAll('[data-tool="dynamicMirror"]'))
		button.setAttribute('aria-pressed', String(!!activeMirror(w.d) || w.tool === 'dynamicMirror'));
	for (const button of document.querySelectorAll('[data-tool="shaded"]'))
		button.setAttribute('aria-pressed', String(!!w.d.shaded));
	renderSheetMenu();
	$('drawLayer').value = w.d.drawLayer || 'board';
	for (const id of ['sheetVisibility', 'sheetPicker', 'drawLayer', 'newSheet', 'deleteSheet', 'renameSheet']) $(id).disabled = !ready || placing;
	$('undo').disabled = !undo.length || placing;
	$('redo').disabled = !redo.length || placing;
	$('place').disabled = !ready || placing;
	$('readBoard').disabled = !ready || placing || !host;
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
	stateBadge.title = `${stateBadge.textContent} · 点击查看约束诊断`;
	stateBadge.setAttribute('aria-expanded', String(!!w.motionOpen));
	$('solverMode').textContent = w.health.backend ?? '';
	$('solverMode').title = w.health.detail ? `使用补充求解的约束 ${w.health.detail}` : '几何约束求解器';
	$('solverMode').setAttribute('aria-label', `${$('solverMode').textContent} ${w.health.detail ?? ''}`);
	canvas.classList.toggle('tool', w.tool !== 'select');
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
function pictureFields(picture) {
	w.picks = [];
	w.f.pictureId = picture?.id || '';
	if (picture) {
		Object.assign(w.f, {
			cx: parameterDisplay(picture.x, w.d.unit),
			cy: parameterDisplay(picture.y, w.d.unit),
			pictureWidth: parameterDisplay(picture.width, w.d.unit),
			angle: aval(picture.angle),
			pictureOpacity: String(picture.opacity * 100),
			pictureVisible: picture.visible !== false,
		});
	}
	for (const key of ['cx', 'cy', 'pictureWidth', 'angle'])
		delete w.f.entered[key];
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
	const data = preview.toDataURL('image/webp', 0.82);
	if (data.length > 600000 || origin !== w.d || w.tool !== 'picture')
		throw new Error('图片超过草图存储限制，或草图已切换');
	const placed = change('已导入草图图片', (d) => {
		d.pictures ??= [];
		if (d.pictures.reduce((sum, p) => sum + p.data.length, data.length) > 1000000)
			throw new Error('本草图图片总大小超出存储限制');
		const picture = { id: `i${++d.seq}`, name: file.name, data, x: 0, y: 0, width: 30, ratio: preview.height / preview.width, angle: 0, opacity: 0.5, visible: true };
		d.pictures.push(picture);
		return picture;
	});
	pictureFields(placed);
	panel();
}
function applyPicture() {
	const source = w.d.pictures?.find(pic => pic.id === w.f.pictureId);
	if (!source)
		throw new Error('请先导入草图图片');
	const [first, second] = w.picks;
	let p = xy(mm('cx'), mm('cy'));
	let width = mm('pictureWidth');
	const opacity = Number(w.f.pictureOpacity) / 100;
	const rotation = angle('angle');
	if (first && second) {
		const draftLength = dist(first, second);
		if (draftLength < 1e-7 || !(mm('length') > 0))
			throw new Error('校准距离须大于零，并拾取两个不同位置');
		const scale = mm('length') / draftLength;
		p = add(first, mul(sub(p, first), scale));
		width *= scale;
	}
	if (!(width > 0 && opacity >= 0 && opacity <= 1))
		throw new Error('图片宽度须大于零，透明度须在 0% 至 100%');
	const picture = change('已更新草图图片', (d) => {
		const e = d.pictures.find(pic => pic.id === source.id);
		return Object.assign(e, p, { width, opacity, angle: rotation, visible: w.f.pictureVisible });
	});
	pictureFields(picture);
	panel();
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
	// Use the same per-layer rules as placement. Open silkscreen strokes cannot close a board.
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
	const previewSelection = definition && w.f.defineScope === 'loop' ? definition.ids : w.sel;
	const ctx = {
		selection: [...previewSelection, ...related, ...(textFields?.textPath || []), ...(definition?.added.map(c => c.id) || [])],
		motion: w.motionOpen && !drag && !dimensionEdit ? w.mobility?.points : null,
		sheetReferences: referenceView().references,
		referenceSelection: w.referenceSelection,
		selectReferences: w.tool === 'convert',
		dimensionSources: w.tool === 'dim' ? new Set(geometryRefs()) : null,
		conflicts: [...(w.conflicts || []), ...(w.geometryIssue?.ids || []), ...d.constraints.filter(c => c.sketchReference && c.broken).map(c => c.refs[0])],
		issueAt: w.geometryIssue?.at,
		picks: w.picks,
		mirrorAxis: activeMirror(d),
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
		if (drawingTools.includes(w.tool) && w.picks.length && cursor) {
			const picks = [...w.picks, cursor];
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
			catch { /* Invalid or unfinished input is handled when the user applies it. */ }
		}
		if (w.tool === 'dim' && cursor && !drag) {
			const refs = geometryRefs();
			const next = pointerRaw ? closestDimensionTarget(d, pointerRaw, refs, v.s) : null;
			ctx.dimensionHover = next && !ctx.dimensionSources.has(next) ? next : null;
			if (d.points[ctx.dimensionHover] && ui.prefs.snapEnabled && !altHeld)
				ctx.snap = nearestSketchPoint(d, pointerRaw, 6 / v.s, id => id === ctx.dimensionHover, ui.prefs.snap);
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
				const [id] = drawEntity(draft, 'text', 0, [cursor ?? d.points.O], w.f);
				ctx.previewText = { doc: draft, entity: draft.entities[id] };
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
		) {
			try {
				const trial = copy(w.d);
				const out = editGeometry(trial);
				const ids = ['fillet', 'chamfer'].includes(w.tool) ? [...selectedEntities(), ...out] : out;
				ctx.preview = ids.flatMap(id => (trial.entities[id] ? curvePieces(trial, trial.entities[id]) : []));
			}
			catch (error) {
				// An edit with no valid result (three edges picked for a corner, a radius that
				// overruns the edges…) must say why instead of silently drawing nothing.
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
				catch { /* No intersecting boundary in the hovered direction. */ }
			}
		}
		let scene = w.editing ? { ...d, patterns: d.patterns.filter(k => k.id !== w.editing) } : d;
		if (w.textEditing && d.entities[w.textEditing.id]) {
			try {
				const props = textFromFields(w.textEditing.fields);
				const e = { ...d.entities[w.textEditing.id], ...props };
				scene = { ...scene, entities: { ...scene.entities, [e.id]: e }, textProperties: w.textEditing.fields.textProperties };
			}
			catch { /* Keep the last valid appearance while the user types. */ }
		}
		drawScene(canvas, v, scene, definition ? { ...ui.prefs, dimensions: true } : ui.prefs, ctx);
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
		catch { /* Keep the rest of the sketch visible if a text reference is unresolved. */ }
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
	if (point)
		return point.ref;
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
function snappingNow() {
	return drawingTools.includes(w.tool)
		|| ['base', 'center'].includes(w.special);
}
function snap(q, advance = 0, options = {}) {
	if (!ui.prefs.snapEnabled)
		return q;
	const list = snapCandidates(referenceView().snapping, q, pointSnapPixels / view().s, options.snap ?? ui.prefs.snap, options.prev ?? w.picks.at(-1), w.tool, {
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
	if (tool === 'fullyDefine') {
		const plan = w.definition?.plan;
		if (!ready || placing || w.special || !plan?.added.length || plan.after || w.definition.doc !== w.d)
			throw new Error('请先完成定义预览');
		resetTool('select', []);
		if (plan.added.some(c => c.dimension)) {
			ui.prefs.dimensions = true;
			ui.storePrefs();
		}
		accept(plan.d, plan.health, [], `已完全定义 ${plan.ids.length} 个实体 · 新增 ${plan.added.length} 项`);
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
			if (['move', 'rotate', 'scale', 'stretch'].includes(tool)) {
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
function editGeometry(d) {
	const { tool, variant } = w;
	const ids = selectedEntities();
	const refs = geometryRefs();
	const f = w.f;
	let result = [];
	if (tool === 'merge') {
		return [merge(d, ids)];
	}
	if (tool === 'mirror') {
		const axis = f.axis || (ids.length > 1 ? ids.at(-1) : null);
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
	const c = xy(mm('cx'), mm('cy'));
	const offset = xy(mm('dx'), mm('dy'));
	const a = angle('angle');
	const scale = tool === 'scale' ? numberInput(f.scale, 'mm') : 1;
	if (!(scale > 0))
		throw new Error('缩放比例须大于零');
	const fn = p =>
		tool === 'rotate'
			? add(c, polar(dir(sub(p, c)) + a, dist(p, c)))
			: tool === 'scale'
				? add(c, mul(sub(p, c), scale))
				: add(p, offset);
	const m = transform(d, refs, fn, { duplicate: tool === 'copy', scale });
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
	change('已删除', d => erase(d, ids));
}
function relation(type) {
	const refs = geometryRefs();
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
	if (id === 'fullyDefine')
		return begin(id);
	if (id === 'defineDatum' || id === 'defineOrigin' || id === 'recalculateDefinition') {
		w.special = id === 'defineDatum' && !w.special ? id : '';
		if (id === 'defineOrigin')
			w.f.defineDatum = 'O';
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
	if (id === 'deletePicture') {
		change('已删除草图图片', (d) => {
			d.pictures = d.pictures.filter(pic => pic.id !== w.f.pictureId);
		});
		pictureFields(w.d.pictures[0]);
		panel();
		return;
	}
	if (id === 'calibratePicture') {
		if (!w.f.pictureId)
			throw new Error('请先导入草图图片');
		w.special = 'calibratePicture';
		w.picks = [];
		say('在图片上选取两个已知距离的点');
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
				center: '点选阵列或变换中心',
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
		f.defineDatum = p.ref;
		w.special = '';
		panel();
		draw();
		return;
	}
	if (which === 'calibratePicture') {
		w.picks.push(q);
		if (w.picks.length === 2) {
			w.special = '';
			say('输入这两个点的实际距离，再更新图片');
			panel();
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
	if (which === 'center') {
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
		if (p && (!w.sel.includes(p) || event.ctrlKey)) {
			setSelection(p, true);
			return;
		}
		if (ready && !p) {
			createDim(q);
			return;
		}
		return;
	}
	if (w.tool === 'dissolve' && w.d.patterns.some(k => k.id === hit)) {
		setSelection(hit, true);
		return;
	}
	if (w.tool === 'select') {
		if (!sheetVisible(w.d))
			return;
		const mod = !!(event.ctrlKey || event.metaKey);
		if (event.altKey && !dim) {
			// Alt+click cycles through the curves stacked under the pointer.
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
		const mode = pan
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
									: !hit && !dim && ['select', 'stretch'].includes(w.tool)
											? 'box'
											: 'click';
		drag = {
			type: mode,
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
					catch { /* An uncuttable span has no highlight. */ }
				}
				draw();
				return;
			}
			if (!snappingNow() && !pointPickTools.has(w.tool) && w.tool !== 'extend' && w.special !== 'defineDatum') {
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
			// Snap the dragged geometry itself: the point nearest the grab position becomes the
			// anchor, and the whole move is offset so that anchor lands exactly on the candidate.
			if (!g.anchor || !d.points[g.anchor] || !pts.includes(g.anchor))
				g.anchor = pts.length ? pts.reduce((best, id) => (dist(d.points[id], g.world) < dist(d.points[best], g.world) ? id : best), pts[0]) : null;
			if (g.anchor) {
				const exclude = new Set([...pts, ...refs]);
				const target = add(d.points[g.anchor], dragDelta);
				// Dragging snaps to discrete points and alignments only; snapping onto the nearest
				// point of a passing curve feels sticky and SolidWorks does not do it while moving.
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
	// Alt or F3 can change while the pointer stays still, just before release.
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
		// Redrawing the SVG on selection replaces the original browser click target.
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
function controlChange(e) {
	const input = e.target;
	const k = input.dataset.field;
	if (!k)
		return;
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
			catch { /* The field may contain a partially typed number. */ }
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
		catch { /* An unfinished number will be validated when the parameters are applied. */ }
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
			for (const id of selectedEntities()) d.entities[id].layer = input.value;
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
	if (k === 'defineScope' || k === 'defineMode') {
		w.special = '';
		if (w.f.defineMode === 'quick')
			w.f.defineDatum = 'O';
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
	if (['two', 'stepMode', 'dimType', 'reference', 'slotLength'].includes(k))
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
	if (e.key !== 'Enter' || !e.target.dataset.field)
		return;
	if (e.target.tagName === 'TEXTAREA' && !e.ctrlKey)
		return;
	e.preventDefault();
	guard(() => {
		const k = e.target.dataset.field;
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
		w.f = next;
		w.d = { ...w.d, unit: u };
		ui.prefs.unit = u;
		ui.storePrefs();
		save();
		render();
	});
async function rereadBoard() {
	const previous = w.d;
	const draft = await host.readOutline();
	if (previous !== w.d || placing)
		throw new Error('草图已改变，请再次读取板框');
	if (!draft) {
		change('已确认 PCB 板框为空，可以放置当前草图', (d) => {
			d.pcbOutline = '[]';
			d.pcbReadRevision = host.revision;
		});
		return;
	}
	const merged = replaceBoardGeometry(previous, draft);
	const health = solveModel(merged, null, native);
	resetTool('select', []);
	const issue = draft.pcbReadIssue;
	accept(merged, health, [], issue ? `已读取板框，但有警告：${issue}` : '已从 PCB 原坐标读取板框');
	if (issue)
		ui.toast(`板框已导入（${draft.pcbReadReport}），但${issue}。修复后再放置到 PCB。`, 'warn', 9000);
	fit();
}
$('readBoard').onclick = () => guard(() => {
	if (Object.keys(w.d.entities).length)
		return $('dialogRead').showModal();
	return rereadBoard();
});
$('cancelRead').onclick = () => $('dialogRead').close();
$('confirmRead').onclick = () => guard(() => {
	$('dialogRead').close();
	return rereadBoard();
});
async function previewSheet() {
	const request = ++previewSerial;
	const book = w.d;
	const chosen = $('placementSheet').value;
	const draft = sheets(book).find(s => sheetId(s) === chosen);
	placementApproval = null;
	$('confirmPlace').disabled = true;
	$('placementBody').textContent = '正在读取 PCB…';
	try {
		const outputs = pcbOutputs(draft);
		const plan = await host.preview(draft);
		if (request !== previewSerial || book !== w.d)
			return;
		const planned = plan.artworkOnly ? outputs.filter(output => !output.board) : outputs;
		const board = planned.find(l => l.kind === 'outline');
		const holes = planned.filter(l => l.kind === 'cutout' || l.kind === 'slot').length;
		const other = planned.filter(l => !['outline', 'cutout', 'slot'].includes(l.kind)).length;
		const summary = [];
		if (board)
			summary.push('1 个外轮廓');
		if (board || holes)
			summary.push(`${holes} 个内槽`);
		if (other)
			summary.push(`${other} 个图层图元`);
		let message = `${host.name} · ${summary.join('、')}。`;
		if (plan.artworkOnly)
			message += ' 沿用现有板框。';
		if (board) {
			const b = board.segments.map(physicalBox);
			for (const axis of ['X', 'Y']) {
				const lo = Math.min(...b.map(box => box[`min${axis}`]));
				const hi = Math.max(...b.map(box => box[`max${axis}`]));
				message += ` ${axis} ${format(lo, draft.unit)} 至 ${format(hi, draft.unit)} ${draft.unit}。`;
			}
		}
		const bound = planned.reduce((n, l) => (l.segments || []).reduce((m, p) => Math.max(m, p.errorBound || 0), n), 0);
		if (bound)
			message += ` 曲线离散的最大偏差上限 ${Number(bound.toPrecision(3))} mm。`;
		placementBook = book;
		placementDraft = draft;
		placementApproval = plan;
		$('confirmPlace').textContent = plan.repair ? '确认修复并替换' : plan.artworkOnly ? '放置图层图元' : plan.replace.length ? '替换现有外框' : '放置到 PCB';
		if (plan.repair)
			message += ` 原板框诊断：${plan.repair}。将替换原板框及孤立边在内的全部 ${plan.replace.length} 个待修复图元。`;
		else if (plan.replace.length)
			message += ` 将替换现有外框的 ${plan.replace.length} 个图元。`;
		if (plan.preserved)
			message += ` 保留已有的 ${plan.preserved} 个内轮廓。`;
		$('placementBody').textContent = message;
		$('confirmPlace').disabled = false;
		if (!$('dialogPlacement').open)
			$('dialogPlacement').showModal();
	}
	catch (error) {
		if (request !== previewSerial)
			return;
		$('placementBody').textContent = error.message;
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
$('cancelPlace').onclick = () => $('dialogPlacement').close();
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
		const allBoard = pcbOutputs(placementDraft).every(l => l.board);
		const message = allBoard ? `已放置 1 个外轮廓、${result.holes} 个内槽` : `${sheetName(placementDraft)} 已放置到 PCB，共 ${result.total} 个图元`;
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
	const clipboardKey = mod && ['c', 'v', 'x'].includes(key) && !e.shiftKey && !e.altKey && !e.isComposing;
	const historyKey = mod && ['z', 'y'].includes(key) && !e.altKey && !e.isComposing;
	if (
		$('prefs').open
		|| $('constraintReview')?.open
		|| $('dialogSheetName').open
		|| $('dialogFontName').open
		|| $('dialogSheetDelete').open
		|| $('dialogRead').open
		|| $('dialogPlacement').open
		|| $('variantMenu').matches(':popover-open')
		|| e.target.closest('input,textarea')
		|| (!clipboardKey && !historyKey && e.target.closest('select'))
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
	if (key === 'tab' && pointerRaw && !drag && snapMark?.candidateCount > 1) {
		e.preventDefault();
		snap(pointerRaw, e.shiftKey ? -1 : 1);
		canvas.focus({ preventScroll: true });
		draw();
		return;
	}
	if (key === 'f3') {
		e.preventDefault();
		if (!e.repeat) {
			$('snapToggle').click();
			if (drag?.lastMove)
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
			if (key !== 'v') {
				const cut = key === 'x';
				const fragment = cut
					? change('已剪切草图对象', d => cutSketchSelection(d, sheetVisible(d) ? w.sel : []), { select: [] })
					: copySketchSelection(canvasSketch(w.d), w.sel);
				w.sketchClipboard = fragment;
				if (cut) {
					resetTool('select', []);
					render();
					canvas.focus({ preventScroll: true });
				}
				const count = fragment.entities.length + fragment.standalone.length + fragment.patterns.length;
				const relations = fragment.constraints.filter(c => !c.internal).length;
				say(`已${cut ? '剪切' : '复制'} ${count} 个草图对象、${relations} 项尺寸与关系`);
				return;
			}
			if (!w.sketchClipboard)
				throw new Error('请先复制草图对象');
			const empty = !Object.keys(w.d.entities).length;
			const ids = change('已粘贴草图对象及尺寸与关系', (d) => {
				d.visible = true;
				return pasteSketchSelection(d, w.sketchClipboard);
			}, { select: ids => ids });
			resetTool('select', ids);
			render();
			if (empty)
				fit();
			canvas.focus({ preventScroll: true });
		});
		return;
	}
	if (mod && key === 'a' && !e.shiftKey && !e.altKey && !e.isComposing) {
		e.preventDefault();
		if (e.repeat)
			return;
		if (drag)
			endDrag(e, true);
		const ids = allSelectable(canvasSketch(w.d));
		window.getSelection()?.removeAllRanges();
		resetTool('select', ids);
		render();
		canvas.focus({ preventScroll: true });
		say(ids.length ? `已全选 ${ids.length} 个草图对象` : '当前草图没有可选对象');
		return;
	}
	if (mod && key === 'i' && !e.shiftKey && !e.altKey && !e.isComposing) {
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
		guard(() => restore(key === 'z' && !e.shiftKey));
		return;
	}
	if (mod || e.altKey || e.isComposing)
		return;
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
		if (drag)
			endDrag(e, true);
		if (w.special) {
			w.special = '';
			w.picks = [];
			render();
			return;
		}
		if (w.tool === 'fullyDefine') {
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
	if (key === 'delete' || key === 'backspace') {
		e.preventDefault();
		guard(() => act('delete'));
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
		return;
	}
	if (key === 'f')
		guard(fit);
	const id = toolKeys[key];
	if (id) {
		e.preventDefault();
		guard(() => begin(id));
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
	altHeld = false;
	space = false;
	pointerRaw = null;
	snapMark = null;
	draw();
});
window.addEventListener('pagehide', () => flushSave(false));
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
async function start() {
	ui = attachChrome({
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
		const synced = syncSketchReferences(w.d, s => solveModel(s, null, native));
		w.d = synced.book;
		w.health = synced.health || solveModel(w.d, null, native);
		w.f = defaults();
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
		render();
		say(importNote || (Object.keys(w.d.entities).length ? '已载入草图' : '选择绘制工具开始草图'), importError);
	}
	catch (err) {
		fail(err);
	}
}
void start();
