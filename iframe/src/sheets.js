import { erase } from './commands.js';
import { curveDomain, equationSymbols, mapEquationNames } from './equations.js';
import { blank, copy, entity, entityPoints, outlines, patternTransforms, point, rule } from './geometry.js';
import { readLayerKey, textLayer } from './pcb-layers.js';

export const sheetId = sheet => sheet.sheetId || 'main';
export const sheetName = sheet => sheet.sheetName || '草图 1';
export const sheetVisible = sheet => sheet.visible !== false;
function detached(sheet) {
	const { otherSheets, sheetSeq, ...current } = sheet;
	return current;
}
export function sheets(book) {
	return [detached(book), ...(book.otherSheets || [])].sort((a, b) => (a.sheetOrder || 1) - (b.sheetOrder || 1));
}
// 草图页 ID 也用于标识 PCB 输出。计数器保存在草图集上，
// 删除最大编号页、切换草图或撤销后继续编辑时都保留原计数。
export function reserveSheetIds(book, used = []) {
	let seq = 1;
	function reserve(id) {
		const value = typeof id === 'number' ? id : Number(/^s(\d+)$/.exec(id)?.[1]);
		if (Number.isSafeInteger(value) && value > seq)
			seq = value;
	}
	reserve(book.sheetSeq);
	for (const sheet of sheets(book)) {
		reserve(sheetId(sheet));
		for (const c of sheet.constraints) {
			if (c.sketchReference)
				reserve(c.sketchReference.sheet);
		}
	}
	for (const id of used)
		reserve(id);
	return { ...book, sheetSeq: seq };
}
export function activateSheet(book, id) {
	const all = sheets(book);
	const chosen = all.find(sheet => sheetId(sheet) === id);
	if (!chosen)
		throw new Error('草图不存在');
	return { ...chosen, sheetSeq: reserveSheetIds(book).sheetSeq, otherSheets: all.filter(sheet => sheet !== chosen) };
}
export function addSheet(book) {
	const all = sheets(book);
	const order = Math.max(...all.map(s => s.sheetOrder || 1)) + 1;
	const sheetSeq = reserveSheetIds(book).sheetSeq + 1;
	if (!Number.isSafeInteger(sheetSeq))
		throw new Error('草图编号超过上限');
	return { ...blank(), unit: book.unit, sheetId: `s${sheetSeq}`, sheetSeq, sheetOrder: order, sheetName: `草图 ${order}`, otherSheets: all };
}
export function setSheetVisible(book, id, visible) {
	if (id === sheetId(book))
		return { ...book, visible };
	return { ...book, otherSheets: book.otherSheets.map(sheet => sheetId(sheet) === id ? { ...sheet, visible } : sheet) };
}
export function deleteSheet(book, id) {
	const all = sheets(book);
	const target = all.find(sheet => sheetId(sheet) === id);
	if (!target)
		throw new Error('草图不存在');
	if (all.length < 2)
		throw new Error('至少保留一张草图，可清空内容或隐藏它');
	const rest = all.filter(sheet => sheet !== target).map((sheet) => {
		if (!sheet.constraints.some(c => c.sketchReference?.sheet === id))
			return sheet;
		// 其他草图中指向已删除页的几何引用保留最后的形状，并标记为失效，
		// 与后续重新读取时的处理一致。
		const next = copy(sheet);
		for (const c of next.constraints) {
			if (c.sketchReference?.sheet === id)
				c.broken = true;
		}
		return next;
	});
	const active = rest.find(sheet => sheetId(sheet) === sheetId(book)) ?? rest[0];
	return { ...active, sheetSeq: reserveSheetIds(book).sheetSeq, otherSheets: rest.filter(sheet => sheet !== active) };
}
export function visibleReferences(book) {
	const entries = new Map();
	for (const sheet of (book.otherSheets || []).filter(sheetVisible)) {
		for (const group of outlines(sheet, true)) {
			const key = [sheetId(sheet), group.id, group.key || '', group.e.id].map(encodeURIComponent).join('/');
			entries.set(key, { sheet, group });
		}
	}
	return entries;
}
export function canProject(group) {
	return !['offset', 'text'].includes(group.e.kind);
}
// 在源草图中解析依赖，每次同步都获取新快照。
// 投影解除关联或源图元缺失时，保留最后一组有效的几何数值。
function referenceShape(sheet, e) {
	if (e.kind !== 'equation')
		return e;
	const { lookup, variables, dimensions } = equationSymbols(sheet);
	const result = { ...e };
	const freeze = name => variables.has(name) || dimensions.has(name) ? `(${lookup(name)})` : undefined;
	result.formulaY = mapEquationNames(e.formulaY, freeze);
	if (e.parametric)
		result.formulaX = mapEquationNames(e.formulaX, freeze);
	if (e.domainFormulaStart !== undefined) {
		[result.domainStart, result.domainEnd] = curveDomain(e.domainFormulaStart, e.domainFormulaEnd, lookup);
		delete result.domainFormulaStart;
		delete result.domainFormulaEnd;
	}
	return result;
}
export function referenceSnapSketch(book, references) {
	if (!references.size)
		return book;
	const points = { ...book.points };
	const entities = { ...book.entities };
	for (const [key, { sheet, group }] of references) {
		if (!canProject(group))
			continue;
		const mapped = id => `${key}/${id}`;
		for (const id of entityPoints(group.e))
			points[mapped(id)] = group.map ? group.map(sheet.points[id]) : sheet.points[id];
		const e = { ...referenceShape(sheet, group.e), id: key, p: group.e.p.map(mapped) };
		if (e.handles)
			e.handles = Object.fromEntries(Object.entries(e.handles).map(([k, id]) => [k, mapped(id)]));
		entities[key] = e;
	}
	return { ...book, entities, points };
}
const shapeFields = ['r', 'cw', 'n', 'style', 'degree', 'weights', 'curvatures', 'curvatureContinuous', 'range', 't0', 'span', 'rho', 'domainStart', 'domainEnd', 'formulaX', 'formulaY', 'domainFormulaStart', 'domainFormulaEnd', 'parametric', 'reversed'];
export function projectEntities(doc, entries, construction = true) {
	return entries.map(({ sheet, group, pcb }) => {
		const src = referenceShape(sheet, group.e);
		if (pcb && src.singleLayerKeepout && !construction && doc.drawLayer === 'keepout')
			throw new Error('单层禁止区域不能直接转为多层禁止区域，请先转为构造几何');
		const source = { sheet: sheetId(sheet), entity: src.id, kind: src.kind };
		if (group.key) {
			source.pattern = group.id;
			source.instance = group.key;
		}
		const ids = new Map(entityPoints(src).map(id => [id, point(doc, group.map ? group.map(sheet.points[id]) : sheet.points[id])]));
		const geometry = Object.fromEntries(shapeFields.filter(k => k in src).map(k => [k, src[k]]));
		if (src.handles)
			geometry.handles = Object.fromEntries(Object.entries(src.handles).map(([k, id]) => [k, ids.get(id)]));
		if (pcb && src.kind === 'text') {
			const { text, height, textUnit, rotation, textStyle } = src;
			const layer = textLayer(doc.drawLayer) ? doc.drawLayer : src.layer;
			const flipped = !!src.flipped !== (src.layer.endsWith('Bottom') !== layer.endsWith('Bottom'));
			Object.assign(geometry, { text, height, textUnit, rotation, textStyle: copy(textStyle ?? {}), flipped, layer });
		}
		const id = entity(doc, src.kind, src.p.map(pid => ids.get(pid)), { ...geometry, construction: construction || src.kind === 'point' });
		if (pcb)
			return id;
		rule(doc, 'fix', [id], {
			internal: true,
			fixed: { pts: entityPoints(doc.entities[id]).map(pid => ({ ...doc.points[pid] })), r: src.r },
			sketchReference: source,
		});
		return id;
	});
}
function sourceGeometry(sheet, ref, target) {
	const e = sheet?.entities[ref.entity];
	if (!e || e.kind !== ref.kind || e.kind !== target.kind || e.p.length !== target.p.length
		|| Object.keys(e.handles || {}).join(',') !== Object.keys(target.handles || {}).join(',')) {
		return null;
	}
	if (sheet.constraints.some(c => c.sketchReference && c.broken && c.refs[0] === e.id))
		return null;
	let map;
	if (ref.pattern) {
		const pattern = sheet.patterns.find(k => k.id === ref.pattern && k.seeds.includes(e.id));
		const instance = pattern && patternTransforms(pattern, sheet).find(t => t.key === ref.instance && !t.skipped);
		if (!instance)
			return null;
		map = instance.map;
	}
	const pts = entityPoints(e).map(id => (map ? map(sheet.points[id]) : { ...sheet.points[id] }));
	return { e: referenceShape(sheet, e), pts };
}
export function syncSketchReferences(book, solve) {
	const all = new Map(sheets(book).map(sheet => [sheetId(sheet), sheet]));
	const resolved = new Map();
	const resolving = new Set();
	function visit(id) {
		if (resolved.has(id))
			return resolved.get(id);
		if (resolving.has(id))
			throw new Error('草图关联会形成循环，请先断开反向关联');
		const original = all.get(id);
		if (!original)
			return null;
		resolving.add(id);
		let next = original;
		for (const relation of original.constraints.filter(c => c.sketchReference)) {
			const target = next.entities[relation.refs[0]];
			if (!target)
				continue;
			const source = sourceGeometry(visit(relation.sketchReference.sheet)?.next, relation.sketchReference, target);
			const updated = source && (
				shapeFields.some(k => JSON.stringify(source.e[k]) !== JSON.stringify(target[k]))
				|| source.pts.some((p, i) => p.x !== relation.fixed.pts[i]?.x || p.y !== relation.fixed.pts[i]?.y)
			);
			if (!updated && !!relation.broken === !source)
				continue;
			if (next === original)
				next = copy(original);
			const fixed = next.constraints.find(c => c.id === relation.id);
			fixed.broken = !source;
			if (!source)
				continue;
			const revised = next.entities[target.id];
			for (const k of shapeFields) {
				if (k in source.e)
					revised[k] = source.e[k];
				else
					delete revised[k];
			}
			for (const [index, pid] of entityPoints(revised).entries())
				next.points[pid] = { ...source.pts[index] };
			fixed.fixed = { pts: source.pts, r: source.e.r };
		}
		let health = null;
		if (next !== original) {
			try {
				health = solve(next);
			}
			catch (error) {
				throw new Error(`${sheetName(original)}的关联几何更新失败。 ${error.message}`);
			}
		}
		resolving.delete(id);
		const record = { next, changed: next !== original, health };
		resolved.set(id, record);
		return record;
	}
	for (const id of all.keys())
		visit(id);
	if (![...resolved.values()].some(s => s.changed))
		return { book, health: null };
	const active = resolved.get(sheetId(book));
	return {
		book: { ...active.next, sheetSeq: reserveSheetIds(book).sheetSeq, otherSheets: [...resolved.entries()].filter(([id]) => id !== sheetId(book)).map(([, s]) => s.next) },
		health: active.health,
	};
}
// 绑定 ID 保存在草图页上，避免随实体复制。每条 PCB 路径可拆为多段共用端点的边，
// 但只对应一个写回目标。
export function importPCBEdits(doc, draft, keys, reread = false) {
	const recovered = draft?.pcbRetained?.some(id => !doc.pcbRetained?.includes(id));
	if (recovered)
		doc.pcbRetained = [...draft.pcbRetained];
	const old = doc.pcbEdits || [];
	const keep = old.filter(e => !reread && keys.includes(readLayerKey(e.key)));
	const remove = old.filter(e => !keep.includes(e)).flatMap(e => e.members).filter(id => doc.entities[id]);
	const visible = new Set(keep.map(e => e.id));
	const add = (draft?.pcbEdits || []).filter(e => keys.includes(readLayerKey(e.key)) && !visible.has(e.id));
	if (!add.length && old.length === keep.length)
		return !!recovered;
	if (remove.length)
		erase(doc, remove, { keepMissingReferences: false });
	const points = new Map();
	const mapped = (pid) => {
		if (!points.has(pid))
			points.set(pid, point(doc, draft.points[pid]));
		return points.get(pid);
	};
	doc.pcbEdits = keep;
	for (const binding of add) {
		const members = binding.members.map((key) => {
			const e = copy(draft.entities[key]);
			const id = `e${++doc.seq}`;
			doc.entities[id] = { ...e, id, p: e.p.map(mapped) };
			return id;
		});
		doc.pcbEdits.push({ ...copy(binding), members });
	}
	return true;
}
export function replaceBoardGeometry(book, imported) {
	const result = copy(book);
	// PCB 上只保存实际孔位。自动生成的节圆和径向构造线需随孔组一起刷新，
	// 保留手绘的构造几何。
	const remove = Object.values(result.entities).filter(e => (!e.construction || e.definitionGuide) && (e.layer || 'board') === 'board').map(e => e.id);
	const alreadyDangling = new Set(book.constraints.filter(c => c.dangling).map(c => c.id));
	if (remove.length) {
		erase(result, remove, { queueAutomatic: false });
		result.constraints = result.constraints.filter(c => !c.dangling || alreadyDangling.has(c.id));
	}
	result.pcbOutline = imported.pcbOutline;
	result.pcbReadRevision = imported.pcbReadRevision;
	for (const key of ['pcbReadIssue', 'pcbArcsRecovered', 'pcbReadReport']) {
		if (imported[key])
			result[key] = imported[key];
		else
			delete result[key];
	}
	const ids = new Map([['O', 'O']]);
	for (const [id, p] of Object.entries(imported.points)) {
		if (id === 'O')
			continue;
		const mapped = `p${++result.seq}`;
		result.points[mapped] = p;
		ids.set(id, mapped);
	}
	for (const e of Object.values(imported.entities)) {
		const id = `e${++result.seq}`;
		result.entities[id] = { ...e, id, p: e.p.map(p => ids.get(p)) };
	}
	return result;
}
