// 图层默认色跟随画布明暗，手动选择或从 PCB 取色后保存在当前主题中。
export const layerDefaults = {
	light: {
		edge: '#25303a',
		silkTop: '#85551c',
		silkBottom: '#215f98',
		maskTop: '#176c45',
		maskBottom: '#7547a1',
		cutout: '#006e7b',
		keepoutTop: '#bd4a0a',
		keepoutBottom: '#aa2382',
		keepout: '#ad273e',
	},
	dark: {
		edge: '#e1e6ea',
		silkTop: '#f5c879',
		silkBottom: '#80beff',
		maskTop: '#7adcab',
		maskBottom: '#c8a0fa',
		cutout: '#65d9e6',
		keepoutTop: '#ff9a54',
		keepoutBottom: '#ed87e9',
		keepout: '#ff8393',
	},
};

// 沿用原来的轮廓颜色，保留用户已设置的板框色。
export const layerRole = layer => layer === 'board' ? 'edge' : layer;

export function brightness(hex) {
	return [0.299, 0.587, 0.114].reduce((sum, weight, i) => sum + weight * Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16), 0);
}

// 低对比度时只加衬边，画布和设置预览保留原色。
export function layerRim(color, paperBrightness) {
	return color && Math.abs(brightness(color) - paperBrightness) < 58 ? (paperBrightness > 128 ? '#26313a' : '#edf1f5') : '';
}

export function layerColor(layer, prefs = {}) {
	const key = layerRole(layer);
	if (!Object.hasOwn(layerDefaults.light, key))
		return null;
	const colors = prefs.colors?.[prefs.theme];
	if (colors?.[key])
		return colors[key];
	const paper = colors?.paper;
	const dark = paper ? brightness(paper) < 128 : prefs.theme === 'dark';
	return layerDefaults[dark ? 'dark' : 'light'][key];
}

// 挖槽与多层禁止区域都在第 12 层，取色时挖槽保留独立颜色。
const pcbRoles = { 1: 'keepoutTop', 2: 'keepoutBottom', 3: 'silkTop', 4: 'silkBottom', 5: 'maskTop', 6: 'maskBottom', 11: 'edge', 12: 'keepout' };
export function pcbLayerColors(items) {
	const colors = {};
	for (const item of Array.isArray(items) ? items : []) {
		if (!['number', 'string'].includes(typeof item?.id) || !Object.hasOwn(pcbRoles, item.id) || typeof item.color !== 'string')
			continue;
		const hex = item.color.trim().replace(/^#/, '');
		if (/^[0-9a-f]{6}$/i.test(hex))
			colors[pcbRoles[item.id]] = `#${hex.toLowerCase()}`;
	}
	return colors;
}
