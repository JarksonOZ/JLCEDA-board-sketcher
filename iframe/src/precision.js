import { units } from './geometry.js';

export function truncateSketchNumber(value, places) {
	if (places == null || !Number.isFinite(value))
		return value;
	const factor = 10 ** places;
	const scaled = value * factor;
	// 避免单位换算产生的二进制浮点误差把 1.15 截断成 1.14。
	const nearest = Math.round(scaled);
	const noise = Math.min(1e-6, Math.abs(scaled) * Number.EPSILON * 3);
	return (Math.abs(nearest - scaled) <= noise ? nearest : Math.trunc(scaled)) / factor || 0;
}

export function precisionFactor(unit, type) {
	return type === 'angle' ? Math.PI / 180 : units[unit];
}

export function applySketchPrecision(value, unit, type, places) {
	if (places == null || !['length', 'inner', 'angle'].includes(type))
		return value;
	const factor = precisionFactor(unit, type);
	return truncateSketchNumber(value / factor, places) * factor;
}

export function fixedSketchDecimal(value, places) {
	return truncateSketchNumber(value, places).toFixed(places);
}
