import { transform } from './commands.js';
import { add, dir, dist, entityPoints, point, sub, validate, xy } from './geometry.js';
import { copySketchSelection, pasteSketchSelection } from './sketch-clipboard.js';
import { measure, vector } from './solver.js';

export const maxTransformCopies = 50;

// 只断开跨越选区边界的关联。选中的边仍须共用原来的公共角点，
// 未选中的边则继续使用原来的点。
function detach(d, selected, owned, patterns) {
	const outside = new Set(['O', ...Object.values(d.entities).filter(e => !selected.has(e.id)).flatMap(entityPoints)]);
	const split = new Map();
	for (const id of owned) {
		if (outside.has(id) && selected.has(id) && ![...selected].some(ref => d.entities[ref] && entityPoints(d.entities[ref]).includes(id)))
			throw new Error('要分离定义点，请选择对应实体');
		if (outside.has(id))
			split.set(id, point(d, d.points[id]));
	}
	const remap = id => split.get(id) ?? id;
	for (const k of patterns) {
		if (k.centerRef && k.centerRef !== 'O')
			k.centerRef = remap(k.centerRef);
	}
	for (const id of selected) {
		const e = d.entities[id];
		if (!e)
			continue;
		e.p = e.p.map(remap);
		for (const key of Object.keys(e.handles || {}))
			e.handles[key] = remap(e.handles[key]);
		if (e.mirrorPeer && !selected.has(e.mirrorPeer)) {
			const peer = d.entities[e.mirrorPeer];
			if (peer)
				delete peer.mirrorPeer;
			delete e.mirrorPeer;
		}
	}
	d.constraints = d.constraints.filter((c) => {
		if (!c.refs.some(id => selected.has(id) || (owned.has(id) && !outside.has(id))))
			return true;
		if (!c.refs.every(id => selected.has(id) || owned.has(id)))
			return false;
		c.refs = c.refs.map(remap);
		return true;
	});
	return [...selected].map(remap);
}

function updatePattern(d, k, all, map, turn, scale, preserve) {
	if (k.kind === 'offset') {
		k.distance *= scale;
		return;
	}
	if (k.kind === 'linear') {
		for (const suffix of k.two ? ['', '2'] : ['']) {
			const axis = `axisRef${suffix}`;
			const angle = `angle${suffix}`;
			k[`pitch${suffix}`] *= scale;
			if (turn && k[axis] && !all.has(k[axis])) {
				if (preserve)
					throw new Error('请同时选择线性阵列的参考轴，或取消保留关系');
				k[angle] = dir(vector(d, k[axis]));
				delete k[axis];
			}
			if (!k[axis])
				k[angle] += turn;
		}
		return;
	}
	if (k.centerRef && !all.has(k.centerRef)) {
		const center = d.points[k.centerRef];
		if (preserve && dist(center, map(center)) > 1e-7)
			throw new Error('请同时选择圆周阵列的中心点，或取消保留关系');
		k.center = center;
		if (!preserve)
			delete k.centerRef;
	}
	if (k.center)
		k.center = map(k.center);
}

function updateRelation(d, c, map, turn, factor, duplicate) {
	if (c.type === 'fix') {
		if (duplicate) {
			c.fixed.pts = c.fixed.pts.map(map);
			if (c.fixed.r !== undefined)
				c.fixed.r *= factor;
		}
		return;
	}
	if (c.dimension) {
		if (c.anchor)
			c.anchor = map(c.anchor);
		if (c.type === 'hdist' || c.type === 'vdist') {
			if (Math.abs(Math.cos(turn)) < 1e-9) {
				c.type = c.type === 'hdist' ? 'vdist' : 'hdist';
			}
			else if (Math.abs(Math.sin(turn)) > 1e-9 && !c.reference) {
				// 标注整条边长的尺寸随边旋转。
				// 投影尺寸保留原投影方式，并重新计算数值。
				const type = c.refs.length === 1 ? 'length' : c.refs.every(id => ['circle', 'arc'].includes(d.entities[id]?.kind)) ? 'centerDist' : 'distance';
				if (Math.abs(measure(d, { type, refs: c.refs }) - Math.abs(c.value)) < 1e-7)
					c.type = type;
			}
			if (measure(d, c) < 0)
				c.sign = -(c.sign ?? 1);
		}
		// 保留表达式交由求解器计算，再核对实际求解所得的几何形状，
		// 包括由其他位置的尺寸驱动的部分。
		if (!c.expression && !c.reference && (factor !== 1 || ['hdist', 'vdist', 'orientation'].includes(c.type)))
			c.value = measure(d, c);
		return;
	}
	if (!turn)
		return;
	if (['horizontal', 'vertical', 'axisAlignment'].includes(c.type)) {
		const direction = turn + (c.type === 'axisAlignment' ? c.direction : c.type === 'vertical' ? Math.PI / 2 : 0);
		if (Math.abs(Math.sin(direction)) < 1e-9)
			c.type = 'horizontal';
		else if (Math.abs(Math.cos(direction)) < 1e-9)
			c.type = 'vertical';
		else if (c.refs.length === 1)
			Object.assign(c, { type: 'orientation', dimension: true, internal: true, sign: 1, value: measure(d, { type: 'orientation', refs: c.refs }) });
		else
			Object.assign(c, { type: 'axisAlignment', direction });
	}
}

// 编辑器和外部接口均在临时草稿上操作。
// 调用方须在求解后、接受草稿前执行返回的检查函数。
export function transformSketch(d, ids, { op, center, angle, factor, copies = 0, keepRelations = true }) {
	const selection = new Set(ids);
	selection.delete('O');
	const patterns = d.patterns.filter(k => selection.has(k.id));
	for (const k of patterns) {
		selection.delete(k.id);
		for (const id of k.seeds)
			selection.add(id);
	}
	const source = [...selection];
	if (!source.length || source.some(id => !Object.hasOwn(d.entities, id) && !Object.hasOwn(d.points, id)))
		throw new Error('请先选择有效草图实体');
	if (!Number.isFinite(center?.x) || !Number.isFinite(center?.y))
		throw new Error('请指定有效的变换基点');
	if (!['rotate', 'scale'].includes(op))
		throw new Error('不支持的变换');
	if (op === 'rotate' && !Number.isFinite(angle))
		throw new Error('请输入有效旋转角度');
	if (op === 'scale' && (!Number.isFinite(factor) || factor <= 0))
		throw new Error('缩放比例须大于零');
	if (!Number.isInteger(copies) || copies < 0 || copies > maxTransformCopies)
		throw new Error(`复制数量须为 1 至 ${maxTransformCopies} 的整数`);
	if (!copies && d.constraints.some(c => c.sketchReference && c.refs.some(id => selection.has(id))))
		throw new Error('请先解除跨草图关联，或创建副本');
	for (const id of source) {
		if (d.entities[id]?.textStyle?.path?.some(path => !selection.has(path)))
			throw new Error('请同时选择文字和它的路径');
	}

	const clipboard = copies ? copySketchSelection(d, [...source, ...patterns.map(k => k.id)]) : null;
	if (clipboard)
		clipboard.constraints = clipboard.constraints.filter(c => !c.refs.includes('O'));
	const result = [];
	const targets = new Map();
	const sizes = new Map();
	for (let i = 1; i <= (copies || 1); i++) {
		const turn = op === 'rotate' ? ((angle % 360) * i % 360) * Math.PI / 180 : 0;
		const scale = op === 'scale' ? factor ** i : 1;
		if (!Number.isFinite(scale) || scale <= 0)
			throw new Error('连续缩放超出范围，请调整比例或复制数量');
		if (copies && Math.abs(Math.sin(turn / 2)) < 1e-10 && scale === 1)
			throw new Error('副本与原件重合，请调整角度、比例或复制数量');
		const cos = Math.cos(turn) * scale;
		const sin = Math.sin(turn) * scale;
		const map = (p) => {
			const { x, y } = sub(p, center);
			return add(center, xy(cos * x - sin * y, sin * x + cos * y));
		};
		const count = d.patterns.length;
		let refs = copies ? pasteSketchSelection(d, clipboard).filter(id => d.entities[id]) : source;
		const selectedPatterns = copies ? d.patterns.slice(count) : patterns;
		const owned = new Set(refs.flatMap(id => d.entities[id] ? entityPoints(d.entities[id]) : [id]));
		if (copies ? owned.has('O') : !keepRelations)
			refs = detach(d, new Set(refs), owned, selectedPatterns);
		else if (owned.has('O') && dist(map(d.points.O), d.points.O) > 1e-7)
			throw new Error('原点不可移动，请取消保留关系或创建副本');

		const points = new Set(refs.flatMap(id => d.entities[id] ? entityPoints(d.entities[id]) : [id]));
		const all = new Set([...refs, ...points]);
		for (const k of selectedPatterns)
			updatePattern(d, k, all, map, turn, scale, keepRelations && !copies);
		transform(d, refs, map, { scale, preserve: false });
		for (const c of d.constraints) {
			if (!c.dangling && c.refs.every(id => all.has(id)))
				updateRelation(d, c, map, turn, scale, copies > 0);
		}
		for (const group of d.groups || []) {
			if (group.seeds.every(id => all.has(id)))
				group.base = map(group.base);
		}
		for (const pid of points)
			targets.set(pid, { ...d.points[pid] });
		for (const id of refs) {
			const e = d.entities[id];
			if (!e)
				continue;
			if (e.r !== undefined || e.rho !== undefined)
				sizes.set(id, { r: e.r, rho: e.rho });
			if (e.kind === 'text' && e.textStyle) {
				// 由路径本身确定新的切线方向。
				if (e.textStyle.path?.length)
					e.rotation -= turn * 180 / Math.PI;
				if (turn && d.entities[e.textStyle.path?.[0]]?.kind === 'circle')
					e.textStyle.pathStartAngle = (e.textStyle.pathStartAngle || 0) + turn;
				for (const key of ['lineWidth', 'advance', 'baseline', 'expansion']) {
					if (e.textStyle[key] != null)
						e.textStyle[key] *= scale;
				}
			}
		}
		result.push(...refs, ...selectedPatterns.map(k => k.id));
	}
	// 共用端点的相邻圆弧可能需要求解器重新协调两端半径。
	// 求解前只校验本次变换指定的图形。
	validate({ ...d, entities: Object.fromEntries(result.filter(id => d.entities[id]).map(id => [id, d.entities[id]])) });
	function verify(solved) {
		const failed = [];
		for (const [id, p] of targets) {
			if (!solved.points[id] || !(dist(solved.points[id], p) <= 0.0001))
				failed.push(id);
		}
		for (const [id, size] of sizes) {
			for (const key of ['r', 'rho']) {
				if (size[key] !== undefined && !(Math.abs(solved.entities[id]?.[key] - size[key]) <= 0.0001))
					failed.push(id);
			}
		}
		if (failed.length)
			throw Object.assign(new Error('变换与已有约束冲突，请检查固定关系或驱动尺寸'), { ids: failed });
	}
	return { ids: result, verify };
}
