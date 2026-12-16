import { automationLimits, automationOperations, featureOperation, previewGeometry, sketchGeometry } from './automation-geometry.js';
import { methodDetail, methodHelp } from './automation-methods.js';
import { operationDetail, operationParameters } from './automation-operations.js';
import { attachTransport, externalNamespace, transportId } from './automation-transport.js';
import { defaultAccess, reviewAutomation, showConnection } from './automation-ui.js';
import { pathOf } from './canvas.js';
import { validateDerivedGeometry } from './constraint-review.js';
import { layers, pcbOutputs } from './pcb-layers.js';
import { addSheet, sheetId, sheetName, sheets, sheetVisible, syncSketchReferences } from './sheets.js';
import { physicalBox } from './topology.js';

const extensionUuid = 'd6f3c56d90ab4f7fac0005441b3009a8';

function requireValid(ok, code = 'INVALID_PARAMETERS', message = '请检查请求格式和参数') {
	if (!ok)
		throw Object.assign(new Error(message), { code });
}
const permission = ok => requireValid(ok, 'PERMISSION_DENIED', '当前窗口未授权此操作');

function capabilities(access, workspaceId, help) {
	const operations = access.preview
		? automationOperations.filter(op => (access.dimensions || (op !== 'setDimension' && !featureOperation(op)))
			&& (access.scope !== 'selection' || ['fillet', 'setDimension', 'rotate', 'scale'].includes(op)) && (access.scope === 'all' || op !== 'text'))
		: [];
	if (access.preview && access.scope !== 'selection')
		operations.unshift('createSheet');
	const result = {
		protocol: 1,
		extensionUuid,
		workspaceId,
		permissions: { ...access },
		methods: Object.keys(methodHelp),
		operations,
		units: ['mm', 'deg'],
		limits: { ...automationLimits },
		layers: access.scope === 'all' ? { ...layers } : access.scope === 'board' ? { board: layers.board, cutout: layers.cutout } : {},
		help: '传 help 查询单项，例如 getCapabilities({help:"slot"})。methods 为注册方法，执行权限见 permissions。绘图操作限 operations。detail 含必填项和示例，示例编号为虚构值，返回值为节选。',
	};
	if (help === undefined)
		return { ...result, operationParameters: operationParameters(access, operations) };
	const known = typeof help === 'string' && (Object.hasOwn(methodHelp, help) || help === 'createSheet' || automationOperations.includes(help));
	if (!known)
		throw Object.assign(new Error('help 须为一个方法名或操作名，请核对拼写和大小写'), { code: 'INVALID_PARAMETERS', field: 'help' });
	if (Object.hasOwn(methodHelp, help))
		return { ...result, detail: methodDetail(help) };
	permission(operations.includes(help));
	return { ...result, detail: operationDetail(help, access) };
}

const fresh = ok => requireValid(ok, 'STALE_REVISION', '草图或预览已变更，请重新读取');
const busy = ok => requireValid(ok, 'BUSY', '草图正在编辑或有待处理的预览');
const requestKey = id => typeof id === 'string' && /^[\w.-]{1,80}$/.test(id);
const fixes = {
	INVALID_PARAMETERS: '按报错字段修正参数，使用新的请求编号重新预览',
	INVALID_CONTOUR: '检查端点闭合、相交和内槽边界',
	CONSTRAINT_CONFLICT: '核对冲突的尺寸和几何关系，保留原驱动约束',
	PRESERVE_FAILED: '核对固定边及求解后的外框范围和内槽位置',
	PERMISSION_DENIED: '通过 getCapabilities 核对当前权限与操作范围',
	UNSUPPORTED_OPERATION: '通过 getCapabilities 核对可用操作',
	TARGET_CHANGED: '重新调用 getContext 核对目标窗口、PCB 与草图',
	STALE_REVISION: '重新读取草图和版本，丢弃旧预览',
	DUPLICATE_REQUEST: '用原请求编号调用 getStatus，避免重复提交',
	BUSY: '当前操作完成后再查询上下文',
	PLACEMENT_FAILED: '先查询 getStatus 并核对 PCB，勿重复写入',
	RECOVERY_FAILED: '核对 PCB 的外框、内槽及锁定状态，勿强制覆盖',
};
function diagnosis(method, input, error) {
	const code = error.code || 'REQUEST_FAILED';
	const stage = error.stage || ({
		PERMISSION_DENIED: 'permission',
		TARGET_CHANGED: 'target',
		STALE_REVISION: 'revision',
		BUSY: 'workspace',
		PLACEMENT_FAILED: 'placement',
		RECOVERY_FAILED: 'recovery',
		REFERENCE_CHANGED: 'references',
	})[code] || 'validation';
	// 禁止向外部暴露调用栈、原始请求或 SDK 异常中的任意数据。
	const text = String(error.message || '').split(/[\r\n]/)[0].slice(0, 240);
	const message = !error.code || /https?:|[a-z]:\\|bearer|authorization|token|cookie|password|api[_ -]?key/i.test(text)
		? '操作失败，请在插件内核对错误详情'
		: text;
	const result = { code, stage, message, hint: fixes[code] };
	if (method === 'getCapabilities' && code === 'INVALID_PARAMETERS')
		result.hint = '先调用不含 help 的 getCapabilities，再从 methods 或 operations 中选择一个名称';
	if (requestKey(input?.requestId))
		result.requestId = input.requestId;
	for (const key of ['field', 'pcbState', 'entityIds', 'constraintIds', 'relatedOperations', 'at', 'maxExclusive']) {
		if (error[key] !== undefined)
			result[key] = error[key];
	}
	const i = error.operationIndex;
	if (method === 'preview' && Number.isInteger(i) && input.operations?.[i]) {
		const { op, id } = input.operations[i];
		result.operationIndex = i;
		result.step = i + 1;
		if (op === 'createSheet' || automationOperations.includes(op))
			result.operation = op;
		if (requestKey(id))
			result.alias = id;
		result.path = `operations[${i}]${error.field ? `.${error.field}` : ''}`;
	}
	return result;
}
const outline = outputs => outputs.filter(o => o.board || o.kind === 'slot').flatMap(o => o.segments);
function outlineSvg(segments) {
	if (!segments?.length)
		return null;
	const boxes = segments.map(physicalBox);
	const lowX = Math.min(...boxes.map(b => b.minX));
	const highX = Math.max(...boxes.map(b => b.maxX));
	const lowY = Math.min(...boxes.map(b => b.minY));
	const highY = Math.max(...boxes.map(b => b.maxY));
	const s = Math.min(760 / (highX - lowX), 560 / (highY - lowY));
	const path = pathOf(segments, { s, ox: 400 - s * (lowX + highX) / 2, oy: 300 + s * (lowY + highY) / 2 });
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><rect width="800" height="600" fill="white"/><path d="${path}" fill="none" stroke="#17283e" stroke-width="2"/></svg>`;
}

function prepare(env, request, access) {
	const base = env.book();
	const selection = [...env.selection()];
	const operations = [...request.operations];
	let source = base;
	if (operations[0]?.op === 'createSheet') {
		const { name, layer = 'board', ...rest } = operations.shift();
		const invalidSheet = (field, message, code = 'INVALID_PARAMETERS') => {
			throw Object.assign(new Error(message), { operationIndex: 0, field, code });
		};
		if (Object.keys(rest).length !== 1 || !operations.length || operations.some(o => featureOperation(o?.op)))
			invalidSheet(undefined, '新建页须紧跟合法的绘制操作，参数仅支持 name 和 layer');
		if (typeof name !== 'string' || !name.trim() || name.length > 60 || /[\r\n\t]/.test(name) || sheets(base).some(s => sheetName(s) === name.trim()))
			invalidSheet('name', '草图名需为 1 至 60 个字符，且不能重复');
		if (typeof layer !== 'string' || !Object.hasOwn(layers, layer))
			invalidSheet('layer', '无法识别该 PCB 输出层');
		if (access.scope === 'selection' || (access.scope !== 'all' && !['board', 'cutout'].includes(layer)))
			invalidSheet('layer', '当前范围不允许创建此草图或图层', 'PERMISSION_DENIED');
		source = addSheet(base);
		source.sheetName = name.trim();
		source.drawLayer = layer;
		for (const [i, op] of operations.entries()) {
			if (op && typeof op === 'object' && !Object.hasOwn(op, 'layer') && !['fillet', 'circularCutout', 'setDimension', 'rotate', 'scale'].includes(op.op))
				operations[i] = { ...op, layer };
		}
	}
	const { solve } = env;
	let trial;
	try {
		trial = previewGeometry(source, { ...request, operations }, { ...access, selection, solve });
	}
	catch (error) {
		if (source !== base && error.operationIndex !== undefined)
			error.operationIndex++;
		if (source !== base && error.relatedOperations)
			error.relatedOperations = error.relatedOperations.map(i => i + 1);
		throw error;
	}
	const { candidate, summary, health } = trial;
	const synced = syncSketchReferences(candidate, solve);
	// 再次求解目标草图会使审阅时确认的边界和校验结果失效。
	requireValid(!synced.health, 'REFERENCE_CHANGED', '当前页关联已变化，请先同步草图');
	summary.affectedSheets = [];
	for (const sheet of synced.book.otherSheets || []) {
		if (candidate.otherSheets?.find(s => sheetId(s) === sheetId(sheet)) !== sheet) {
			validateDerivedGeometry(sheet);
			summary.affectedSheets.push(sheetName(sheet));
		}
	}
	if (source !== base)
		summary.createdSheet = sheetName(source);
	const outputs = pcbOutputs(synced.book);
	let before = Object.keys(source.entities).length ? null : [];
	try {
		before = outline(pcbOutputs(source));
	}
	catch { /* 原轮廓可以尚未闭合。 */ }
	return { base, candidate: synced.book, health, summary, before, after: outline(outputs), outputs, selection };
}

// 每个工作区只在内存中保留一个修改方案。禁止将候选草图、PCB 放置授权
// 或会话权限写入文档、设置或返回给调用方的响应。
export function createAutomation(env) {
	const workspaceId = transportId();
	let access = defaultAccess();
	let revision = 0;
	let host;
	let detach;
	let seen = 0;
	let timer;
	let current;
	let active = false;
	let accepting = false;
	let recoveryId = null;
	const history = new Map();
	const target = () => ({ projectId: host.projectId, documentId: host.documentId, workspaceId, sheetId: sheetId(env.book()) });
	function context() {
		const result = { target: target(), revision, document: host.name, sheet: sheetName(env.book()), busy: env.busy() };
		if (access.scope !== 'selection') {
			result.recovery = host.recoveryState();
			if (access.restore && result.recovery.canRestore) {
				recoveryId ??= transportId();
				result.recoveryId = recoveryId;
			}
		}
		return result;
	}
	function pcbChanged() {
		recoveryId = host.recoveryState().canRestore ? transportId() : null;
	}
	function refresh() {
		const last = seen ? new Date(seen).toLocaleTimeString('zh-CN', { hour12: false }) : '';
		showConnection(access.enabled && !!seen && Date.now() - seen < 45000, !!detach, last);
	}
	function discard(status = 'expired') {
		if (!current)
			return;
		current.close?.();
		clearTimeout(current.expiry);
		if (['previewed', 'awaitingReview'].includes(current.record.status))
			current.record.status = status;
		current = null;
	}
	function disconnect() {
		clearInterval(timer);
		timer = null;
		recoveryId = null;
		seen = 0;
		discard();
		refresh();
	}
	async function available() {
		if (!access.enabled || !host || !detach)
			return false;
		try {
			await host.checkTarget();
			return access.enabled && !!detach;
		}
		catch {
			disconnect();
			return false;
		}
	}
	function linked() {
		seen = Date.now();
		if (!timer) {
			timer = setInterval(() => {
				if (Date.now() - seen >= 45000) {
					clearInterval(timer);
					timer = null;
					refresh();
				}
				else if (!active) {
					void available();
				}
			}, 3000);
		}
		refresh();
	}
	function configure(next) {
		if (Object.keys(access).every(k => next[k] === access[k]))
			return;
		access = { ...next };
		history.clear();
		disconnect();
	}
	function checkTarget(input) {
		const expected = target();
		requireValid(input.target && Object.keys(input.target).length === 4 && Object.keys(expected).every(key => input.target[key] === expected[key]), 'TARGET_CHANGED', '当前 PCB、窗口或草图不匹配');
	}
	function valid(item) {
		fresh(current === item && env.book() === item.base && revision === item.record.baseRevision);
		if (access.scope === 'selection')
			fresh(JSON.stringify(item.selection) === JSON.stringify(env.selection()));
	}
	function apply(item) {
		accepting = true;
		try {
			env.commit(item);
			item.record.status = 'accepted';
			item.record.acceptedRevision = revision;
			item.record.target = target();
			item.record.canPlace = !!item.proposal;
			item.close = null;
			clearTimeout(item.expiry);
			item.expiry = setTimeout(() => discard(), 600000);
		}
		finally {
			accepting = false;
		}
	}
	async function decide(item, accept) {
		if (item !== current)
			return;
		if (!accept)
			return discard('rejected');
		try {
			permission(await available());
			valid(item);
			busy(!env.busy(true));
			apply(item);
		}
		catch (error) {
			if (current === item)
				discard();
			env.fail(error);
		}
	}
	function response(item) {
		const { affectedSheets, ...summary } = item.summary;
		return { ...summary, affectedSheetCount: affectedSheets.length, ...item.record };
	}
	async function request(method, input) {
		requireValid(Object.hasOwn(methodHelp, method) && Object.keys(input).every(k => k === 'workspaceId' || Object.hasOwn(methodHelp[method].params, k)));
		requireValid(!input.workspaceId || input.workspaceId === workspaceId, 'TARGET_CHANGED');
		permission(await available());
		if (method === 'getCapabilities')
			return capabilities(access, workspaceId, input.help);
		if (method === 'getContext')
			return context();
		if (method === 'getStatus') {
			const record = history.get(input.requestId);
			requireValid(record, 'NOT_FOUND', '未找到该请求');
			return { ...record, canPlace: current?.record === record && record.canPlace === true, saved: record.acceptedRevision === revision ? env.saved() : undefined };
		}
		if (method === 'getSketch') {
			checkTarget(input);
			busy(!env.busy());
			return { ...context(), ...sketchGeometry(env.book(), env.selection(), access.scope, access.dimensions) };
		}
		if (method === 'restorePCB') {
			permission(access.restore && access.scope !== 'selection');
			checkTarget(input);
			requireValid(requestKey(input.requestId));
			requireValid(!history.has(input.requestId), 'DUPLICATE_REQUEST', '请查询上次恢复状态');
			fresh(input.baseRevision === revision && recoveryId && input.recoveryId === recoveryId && host.recoveryState().canRestore);
			busy(!env.busy() && env.saved());
			discard();
			const record = { requestId: input.requestId, status: 'restoring' };
			history.set(record.requestId, record);
			if (history.size > 80)
				history.delete(history.keys().next().value);
			recoveryId = null;
			try {
				const result = await env.restore();
				Object.assign(record, { status: 'restored', total: result.total, holes: result.holes, viewWarning: result.viewWarning });
			}
			catch (error) {
				record.status = 'failed';
				record.pcbState = error.pcbState || 'verifyPCB';
				throw Object.assign(error, { code: 'RECOVERY_FAILED', pcbState: record.pcbState });
			}
			return { ...record };
		}
		permission(access.preview);
		if (method === 'preview') {
			checkTarget(input);
			fresh(input.baseRevision === revision);
			requireValid(requestKey(input.requestId));
			if (input.unit !== 'mm')
				throw Object.assign(new Error('长度单位必须为 mm'), { code: 'INVALID_PARAMETERS', field: 'unit' });
			if (!Array.isArray(input.operations) || !input.operations.length || input.operations.length > automationLimits.maxOperations)
				throw Object.assign(new Error('每批需要 1 至 64 项操作'), { code: 'INVALID_PARAMETERS', field: 'operations' });
			const key = JSON.stringify(input);
			if (history.has(input.requestId)) {
				requireValid(current?.key === key, 'DUPLICATE_REQUEST', '请求编号已使用，请查询状态');
				return response(current);
			}
			busy(!env.busy() && current?.record.status !== 'awaitingReview' && sheetVisible(env.book()));
			const item = prepare(env, input, access);
			discard();
			item.key = key;
			item.record = { requestId: input.requestId, previewId: transportId(), baseRevision: revision, status: 'previewed' };
			if (item.summary.transforms)
				item.record.transforms = item.summary.transforms;
			if (item.summary.featureChanges)
				item.record.featureChanges = item.summary.featureChanges;
			current = item;
			history.set(input.requestId, item.record);
			if (history.size > 80)
				history.delete(history.keys().next().value);
			item.expiry = setTimeout(() => discard(), 300000);
			return response(item);
		}
		const item = current;
		fresh(item && input.previewId === item.record.previewId);
		if (method === 'placePCB') {
			permission(access.place && item.proposal && item.record.status === 'accepted' && input.requestId === item.record.requestId);
			checkTarget(input);
			fresh(input.baseRevision === revision && item.record.acceptedRevision === revision && env.book() === item.candidate);
			busy(!env.busy() && env.saved());
			item.record.status = 'placing';
			item.record.canPlace = false;
			try {
				const result = await env.place(item);
				pcbChanged();
				Object.assign(item.record, { status: 'placed', total: result.total, updated: result.updated, holes: result.holes, viewWarning: result.viewWarning });
			}
			catch (error) {
				item.record.status = 'failed';
				item.record.pcbState = error.pcbState || 'verifyPCB';
				throw Object.assign(error, { code: 'PLACEMENT_FAILED', pcbState: item.record.pcbState });
			}
			return { ...item.record };
		}
		if (item.record.status === 'accepted' || item.record.status === 'placed') {
			fresh(item.record.acceptedRevision === revision && env.book() === item.candidate);
		}
		else {
			valid(item);
		}
		if (method === 'getPreview') {
			return {
				...response(item),
				outlineSvg: access.scope === 'selection' ? null : outlineSvg(item.after),
				sketch: sketchGeometry(item.candidate, item.selection, access.scope, access.dimensions),
			};
		}
		requireValid(method === 'requestReview');
		if (item.record.status === 'awaitingReview')
			return { ...item.record };
		fresh(item.record.status === 'previewed');
		busy(!env.busy());
		if (access.place && access.scope !== 'selection') {
			// 审阅中断后可以重试，但必须重新执行 PCB 放置前检查。
			delete item.proposal;
			delete item.block;
			delete item.record.placementBlock;
			delete item.record.placementIssue;
			try {
				// 宿主会写入整张草图，包括之前已由扩展管理的图元。
				if (host.hasPendingCleanup()) {
					item.block = '上次放置有未清理图元，请先手动核对';
				}
				else if (access.scope !== 'all' && (item.outputs.some(o => !o.board && o.kind !== 'slot') || host.hasArtwork(sheetId(item.candidate)))) {
					item.block = '混合图层需手动放置';
				}
				else {
					const plan = await host.preview(item.candidate);
					if (plan.repair)
						item.block = '原板框需手动确认修复';
					else
						item.proposal = plan;
				}
			}
			catch (error) {
				item.block = 'PCB 核对失败，需手动放置';
				item.record.placementIssue = diagnosis('placePCB', item.record, { code: 'PLACEMENT_FAILED', stage: 'placementCheck', message: error.message });
			}
		}
		if (item.block)
			item.record.placementBlock = item.block;
		permission(await available());
		valid(item);
		busy(!env.busy());
		if (access.autoApply) {
			apply(item);
			return { ...item.record };
		}
		item.close = reviewAutomation(item, accept => decide(item, accept));
		item.record.status = 'awaitingReview';
		return { ...item.record };
	}
	async function dispatch(method, input = {}) {
		if (active)
			return { ok: false, code: 'BUSY', stage: 'workspace', message: '正在处理另一个草图请求', hint: fixes.BUSY };
		active = true;
		try {
			const result = await request(method, input);
			linked();
			return { ok: true, ...result };
		}
		catch (error) {
			const details = diagnosis(method, input, error);
			if (method === 'preview' && details.requestId && !history.has(details.requestId)) {
				history.set(details.requestId, { ...details, status: 'failed' });
				if (history.size > 80)
					history.delete(history.keys().next().value);
			}
			else if (['RECOVERY_FAILED', 'PLACEMENT_FAILED'].includes(details.code) && history.has(details.requestId)) {
				Object.assign(history.get(details.requestId), details);
			}
			return { ok: false, ...details };
		}
		finally {
			active = false;
		}
	}
	return {
		namespace: externalNamespace,
		workspaceId,
		get access() { return access; },
		get available() { return !!detach; },
		refresh,
		configure,
		start(api, pcb) {
			host = pcb;
			detach = host && attachTransport(api, workspaceId, available, dispatch);
			refresh();
		},
		changed() {
			revision++;
			if (!accepting)
				discard();
		},
		manualPlacement() {
			discard();
			pcbChanged();
		},
		close() {
			detach?.();
			detach = null;
			configure(defaultAccess());
		},
	};
}
