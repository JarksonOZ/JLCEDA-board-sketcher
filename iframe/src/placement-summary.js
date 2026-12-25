import { pathOf } from './canvas.js';
import { clamp, format } from './geometry.js';
import { keepoutLayer, layerLabel } from './pcb-layers.js';
import { physicalBox } from './topology.js';

// 两幅预览图共用 PCB 原点和比例尺，便于看出平移量。
// null 表示源数据无法解码，[] 表示没有外框。
export function boardComparison(before, after, labels = ['放置前', '放置后'], changes = []) {
	const pair = document.createElement('div');
	pair.className = 'board-comparison';
	if (changes.length)
		pair.classList.add('with-edits');
	const paths = [before, after];
	let left = Infinity;
	let right = -Infinity;
	let top = -Infinity;
	let bottom = Infinity;
	for (const [index, parts] of paths.entries()) {
		const { edges = [], text = [] } = changes[index] || {};
		for (const p of [...(parts || []), ...edges, ...text.map(c => ({ k: 'C', c, r: 1 }))]) {
			const box = physicalBox(p);
			left = Math.min(left, box.minX);
			right = Math.max(right, box.maxX);
			top = Math.max(top, box.maxY);
			bottom = Math.min(bottom, box.minY);
		}
	}
	const s = Math.min(108 / (right - left), 70 / (top - bottom));
	const view = { s, ox: 62 - (left + right) * s / 2, oy: 43 + (bottom + top) * s / 2 };
	const ns = 'http://www.w3.org/2000/svg';
	for (const [i, parts] of paths.entries()) {
		const figure = document.createElement('figure');
		const caption = document.createElement('figcaption');
		caption.textContent = labels[i];
		figure.append(caption);
		const { edges = [], text = [] } = changes[i] || {};
		if ((parts?.length || edges.length || text.length) && Number.isFinite(s) && s > 0) {
			const svg = document.createElementNS(ns, 'svg');
			svg.setAttribute('viewBox', '0 0 124 86');
			svg.setAttribute('role', 'img');
			svg.setAttribute('aria-label', `${labels[i]}的板框与图元`);
			const path = document.createElementNS(ns, 'path');
			path.setAttribute('d', pathOf(parts || [], view));
			path.setAttribute('vector-effect', 'non-scaling-stroke');
			svg.append(path);
			if (edges.length) {
				const edited = document.createElementNS(ns, 'path');
				edited.setAttribute('d', pathOf(edges, view));
				edited.setAttribute('stroke', 'var(--guide)');
				svg.append(edited);
			}
			for (const point of text) {
				const x = view.ox + point.x * s;
				const y = view.oy - point.y * s;
				const anchor = document.createElementNS(ns, 'circle');
				anchor.setAttribute('cx', x);
				anchor.setAttribute('cy', y);
				anchor.setAttribute('r', text.length > 30 ? 1 : text.length > 1 ? 1.5 : 2);
				anchor.setAttribute('stroke', 'none');
				anchor.setAttribute('fill', 'currentColor');
				svg.append(anchor);
				if (text.length === 1 && !edges.length) {
					const label = document.createElementNS(ns, 'text');
					const chars = [...point.value].slice(0, 5);
					const size = clamp(10 * (point.height / changes[0]?.text?.[0]?.height || 1), 7, 14);
					const angle = -(point.rotation || 0);
					// 保持定位点不动，让旋转后的文字完整显示在缩略图内。
					const half = chars.reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 0.5 : 0.36), 0) * size;
					const cos = Math.abs(Math.cos(angle * Math.PI / 180));
					const sin = Math.abs(Math.sin(angle * Math.PI / 180));
					const dx = half * cos + size * sin / 2 + 2;
					const dy = half * sin + size * cos / 2 + 2;
					const cx = clamp(x + (x > 62 ? -1 : 1) * (dx + 2), dx, 124 - dx);
					label.setAttribute('transform', `translate(${cx} ${clamp(y, dy, 86 - dy)}) rotate(${angle})`);
					label.setAttribute('text-anchor', 'middle');
					label.setAttribute('dominant-baseline', 'central');
					label.setAttribute('stroke', 'none');
					label.setAttribute('fill', 'currentColor');
					label.setAttribute('font-size', size);
					label.setAttribute('font-weight', '600');
					label.textContent = chars.join('');
					svg.append(label);
				}
			}
			figure.append(svg);
		}
		else {
			const placeholder = document.createElement('span');
			placeholder.textContent = parts?.length === 0 ? '无板框' : '无法预览';
			figure.append(placeholder);
		}
		pair.append(figure);
	}
	return pair;
}

// 客户端可能保留已有板框，只写入图层图形。
export function placementSummary(outputs, plan, unit) {
	const planned = outputs.filter(output => !output.inPlace && (!plan.artworkOnly || !output.board));
	const board = planned.find(item => item.kind === 'outline');
	const holes = planned.filter(item => item.kind === 'cutout' || item.kind === 'slot').length;
	const other = planned.filter(item => !['outline', 'cutout', 'slot', 'keepout'].includes(item.kind)).length;
	const bound = planned.reduce((n, item) => (item.segments || []).reduce((m, p) => Math.max(m, p.errorBound || 0), n), 0);
	const content = document.createDocumentFragment();
	function element(tag, text) {
		const el = document.createElement(tag);
		el.textContent = text;
		return el;
	}
	function section(title, parent = content) {
		const list = document.createElement('dl');
		content.append(element('h3', title));
		parent.append(list);
		return (label, value) => {
			list.append(element('dt', label), element('dd', value));
		};
	}

	const row = document.createElement('div');
	const counts = section('放置内容', row);
	content.append(row);
	if (board)
		counts('外轮廓', '1 个');
	if (board || holes)
		counts('内槽', `${holes} 个`);
	if (other)
		counts('图层图元', `${other} 个`);
	function countLayers(items, getName) {
		const byLayer = new Map();
		for (const item of items) {
			const name = getName(item);
			byLayer.set(name, (byLayer.get(name) || 0) + 1);
		}
		return byLayer;
	}
	const regions = planned.filter(item => item.kind === 'keepout');
	for (const [name, count] of countLayers(regions, item => layerLabel(keepoutLayer(item.layer), item.layer)))
		counts(name, `${count} 个`);
	if (plan.updates?.length) {
		const byLayer = countLayers(plan.updates, item => layerLabel(item.layer, item.pcbLayerId));
		if (byLayer.size > 1)
			counts('原位更新', `共 ${plan.updates.length} 个`);
		for (const [name, count] of byLayer)
			counts(name, byLayer.size > 1 ? `${count} 个` : `原位更新 ${count} 个`);
	}
	else if (!planned.length) {
		counts(plan.artworkOnly ? '板框' : '原位编辑', '无变化');
	}
	if (bound)
		counts('最大离散误差', `≤ ${Number(bound.toPrecision(3))} mm`);
	if (board || plan.before !== undefined) {
		const outlines = planned.filter(item => item.board || item.kind === 'slot').flatMap(item => item.segments);
		const after = plan.retained === null ? null : [...(plan.retained || []), ...outlines];
		row.className = 'placement-counts';
		if (plan.updates?.length)
			row.classList.add('with-edits');
		row.append(boardComparison(plan.before, after, undefined, plan.editPreview));
	}

	if (board) {
		const boxes = board.segments.map(physicalBox);
		const table = document.createElement('table');
		table.setAttribute('aria-label', `外框范围，单位 ${unit}`);
		const head = table.createTHead().insertRow();
		for (const text of ['坐标轴', '最小值', '最大值', '跨度'])
			head.append(element('th', text));
		const body = table.createTBody();
		for (const axis of ['X', 'Y']) {
			const low = Math.min(...boxes.map(b => b[`min${axis}`]));
			const high = Math.max(...boxes.map(b => b[`max${axis}`]));
			const row = body.insertRow();
			row.append(element('th', axis));
			for (const value of [low, high, high - low])
				row.append(element('td', format(value, unit)));
		}
		const title = element('h3', '外框范围');
		title.append(element('small', unit));
		content.append(title, table);
	}

	if (plan.artworkOnly || plan.replace.length || plan.preserved || plan.repair) {
		const existing = section('现有板框');
		if (plan.artworkOnly)
			existing('处理方式', planned.length ? '保留原板框，仅放置图层图元' : '保留原板框');
		if (plan.repair) {
			existing('原板框诊断', plan.repair);
			existing('修复并替换', `${plan.replace.length} 个图元`);
		}
		else if (plan.replace.length) {
			existing('将替换', `${plan.replace.length} 个外框图元`);
		}
		if (plan.preserved)
			existing('将保留', `${plan.preserved} 个已有内轮廓`);
	}
	return content;
}
