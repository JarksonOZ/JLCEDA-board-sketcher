import { entityPoints, format, patternTransforms, units } from './geometry.js';
import { fixedSketchDecimal } from './precision.js';
import { listArrays } from './rebuild-array.js';
import { listSlotArrays } from './rebuild-slot-array.js';
import { measure, radians } from './solver.js';

const dimensionSymbols = { radius: 'R', diameter: 'Ø', semiMajor: 'a = ', semiMinor: 'b = ', major: '2a = ', minor: '2b = ', conicRho: 'ρ = ' };
const dimensionSymbol = type => dimensionSymbols[type] || '';
const dimensionUnit = (d, c) => radians(c.type) ? '°' : c.type === 'conicRho' ? '' : d.unit;
function dimensionValue(d, c) {
	return c.dangling ? (c.lastValue ?? c.value) : measure(d, c);
}
function inDimensionUnit(d, c, value) {
	return radians(c.type) ? value * 180 / Math.PI : c.type === 'conicRho' ? value : value / units[d.unit];
}
function dimensionInputValue(d, c) {
	return Number(inDimensionUnit(d, c, dimensionValue(d, c)).toPrecision(15)).toString();
}

// 数量只用于显示。独立孔即使直径相同，也不能自动算入同一组。
function holeCount(d, c) {
	const id = c.refs[0];
	const hole = d.entities[id];
	if (c.dangling || c.broken || !['circle', 'slot', 'arcslot'].includes(hole?.kind) || hole.construction)
		return 1;
	const layer = hole.layer || 'board';
	const members = new Set([id]);
	if (hole.kind === 'slot' && d.groups?.length) {
		const group = listSlotArrays(d).find(f => f.bound && f.ids.includes(id));
		for (const other of group?.ids || [])
			members.add(other);
	}
	// 原位孔组和同径孔组保留了各个实体，普通阵列则只保留种子孔。
	if (hole.kind === 'circle' && (c.groupDriver || d.pcbEdits?.length) && d.constraints.some(r => r.type === 'equal' && r.autoDefined && r.refs.includes(id))) {
		const group = listArrays(d).find(f => f.ids.length > 1 && f.ids.includes(id));
		for (const other of group?.ids || []) {
			const e = d.entities[other];
			if (!e.construction && (e.layer || 'board') === layer)
				members.add(other);
		}
	}
	let count = members.size;
	for (const k of d.patterns || []) {
		if (k.kind !== 'polar' && k.kind !== 'linear')
			continue;
		const seeds = k.seeds.filter(seed => members.has(seed)).length;
		if (!seeds)
			continue;
		// 与轮廓输出一致，首项是已计入的种子，跳过的副本不占孔数。
		const copies = patternTransforms(k, d).slice(1).filter(t => !t.skipped);
		count += seeds * copies.length;
	}
	return count;
}

function dimText(d, c, decimals = null, measured = dimensionValue(d, c)) {
	const value = inDimensionUnit(d, c, measured);
	const suffix = dimensionUnit(d, c);
	let n;
	if (decimals === null) {
		n = !suffix || suffix === '°' ? String(Number(value.toFixed(suffix ? 3 : 6))) : format(measured, d.unit);
	}
	else {
		n = fixedSketchDecimal(value, decimals);
	}
	const count = c.type === 'diameter' || c.type === 'width' ? holeCount(d, c) : 1;
	const s = `${dimensionSymbol(c.type)}${n}${suffix && suffix !== '°' ? ' ' : ''}${suffix}${count > 1 ? ` × ${count}` : ''}`;
	return c.reference ? `(${s})` : s;
}

export { dimensionInputValue, dimensionSymbol, dimensionUnit, dimText };
export const labelWidth = text => Math.max(24, text.length * 8.7 + 6);

// 每类尺寸只选一个代表值，优先显示实际边长，其次才是相对原点的偏移量。
function keyDimensions(d, dimensions) {
	const best = new Map();
	for (const c of dimensions) {
		if (!c.autoDefined || c.groupDriver || !['hdist', 'vdist', 'length', 'radius', 'diameter', 'width', 'major', 'minor'].includes(c.type) || !c.value)
			continue;
		const edge = !!d.entities[c.refs[0]];
		const prev = best.get(c.type);
		if (!prev || (edge && !prev.edge) || (prev.edge === edge && Math.abs(c.value) > Math.abs(prev.c.value)))
			best.set(c.type, { c, edge });
	}
	return new Set(Array.from(best.values(), p => p.c));
}

export function visibleDimensions(d, mode = 'all', selection = []) {
	const dimensions = d.constraints.filter(c => c.dimension && !c.internal && !c.dangling && c.anchor);
	if (mode === 'all')
		return dimensions;
	const keys = mode === 'key' ? keyDimensions(d, dimensions) : null;
	const selected = new Set(selection);
	const related = new Set();
	// 选中尺寸时编辑器也会选中对应几何，避免沿共用原点或轮廓上的所有点扩展选区。
	if ((mode === 'selection' || selected.size === 1) && !dimensions.some(c => selected.has(c.id))) {
		const source = new Set(selected);
		for (const pattern of d.patterns || []) {
			if (selected.has(pattern.id)) {
				for (const id of pattern.seeds)
					source.add(id);
			}
		}
		for (const id of source) {
			if (d.entities[id]) {
				related.add(id);
				for (const p of entityPoints(d.entities[id])) {
					if (p !== 'O')
						related.add(p);
				}
			}
			else if (d.points[id] && id !== 'O') {
				related.add(id);
			}
		}
		if (Array.from(selected).some(id => id !== 'O' && d.points[id])) {
			for (const e of Object.values(d.entities)) {
				if (e.p.some(p => p !== 'O' && selected.has(p)))
					related.add(e.id);
			}
		}
	}
	return dimensions.filter((c) => {
		if (selected.has(c.id) || (mode !== 'selection' && !c.autoDefined) || (keys && (keys.has(c) || c.groupDriver)))
			return true;
		// 多个尺寸可能共用同一个基准，只检查尺寸的目标点。
		if (c.autoDefined && c.refs.length === 2 && (c.type === 'hdist' || c.type === 'vdist'))
			return related.has(c.refs[1]);
		return c.refs.some(r => related.has(r));
	});
}
