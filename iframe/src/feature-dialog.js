import { pathOf } from './canvas.js';
import { format, numberInput, outlines, units } from './geometry.js';
import { layers } from './pcb-layers.js';
import { fixedSketchDecimal } from './precision.js';
import { featureCandidates, featureList, fieldLabels, fieldUnit, overlap, previewFeatures } from './reconstruction.js';
import { sheetName } from './sheets.js';
import { physicalBox } from './topology.js';

const $ = id => document.getElementById(id);
const symbols = { symmetry: 'mirror', circular: 'polar', arcslot: 'slot' };
function element(tag, value) {
	const node = document.createElement(tag);
	if (value != null)
		node.textContent = value;
	return node;
}

function drawing(doc, trial, active, focus, compare) {
	const svg = $('featureDrawing');
	const changed = trial?.updates.find(f => f.sourceId === active?.id);
	const current = trial?.features.find(f => f.id === changed?.id) || active;
	const stage = trial?.candidate || doc;
	const groups = d => outlines(d, true).filter(g => ['board', 'cutout'].includes(g.e.layer || 'board') && g.pieces.length);
	const selected = (entry, f) => f && (f.kind === 'fillet' ? f.ids[0] === entry.id : f.ids.includes(entry.id) || f.pattern?.id === entry.id);
	const next = groups(stage);
	const old = trial ? groups(doc) : [];
	const region = (items, f) => items.filter(g => focus && f ? selected(g, f) : !g.e.construction);
	const bounds = [...region(next, current), ...region(old, active)].flatMap(g => g.pieces.map(physicalBox));
	svg.replaceChildren();
	$('featureScale').textContent = '';
	if (!bounds.length)
		return;
	const box = bounds.reduce((a, b) => ({
		minX: Math.min(a.minX, b.minX),
		maxX: Math.max(a.maxX, b.maxX),
		minY: Math.min(a.minY, b.minY),
		maxY: Math.max(a.maxY, b.maxY),
	}));
	const width = box.maxX - box.minX;
	const height = box.maxY - box.minY;
	const s = Math.min(426 / Math.max(width, 0.01), 322 / Math.max(height, 0.01));
	const v = { s, ox: 250 - s * (box.minX + box.maxX) / 2, oy: 215 + s * (box.minY + box.maxY) / 2 };
	const paths = { original: '', edges: '', guide: '', highlight: '' };
	if (compare) {
		for (const g of old.filter(g => !g.e.construction))
			paths.original += pathOf(g.pieces, v);
	}
	for (const g of next) {
		const kind = g.e.construction ? 'guide' : selected(g, current) ? 'highlight' : 'edges';
		paths[kind] += pathOf(g.pieces, v);
	}
	for (const [key, data] of Object.entries(paths)) {
		if (!data)
			continue;
		const path = document.createElementNS(svg.namespaceURI, 'path');
		path.setAttribute('class', key);
		path.setAttribute('d', data);
		svg.append(path);
	}
	const size = n => Number((n / units[doc.unit]).toFixed(5));
	$('featureScale').textContent = `${focus ? '局部' : '范围'}   ${size(width)} × ${size(height)} ${doc.unit}`;
}

export function openFeatures(doc, selected, ui, solve, apply) {
	const dialog = $('featureDialog');
	const status = $('featureStatus');
	const rows = $('featureRows');
	const editor = $('featureEditor');
	const existing = featureList(doc);
	const candidates = featureCandidates(doc, selected.length ? selected : undefined);
	const inputs = new Map();
	const checked = new Set();
	const pending = new Map();
	const unit = doc.unit;
	const places = ui.prefs.dimensionDecimals;
	const icon = f => ui.icon(symbols[f.kind] || f.kind);
	const bound = new Set((doc.pcbEdits || []).flatMap(e => e.members));
	let list = candidates.length ? candidates : existing;
	let current = list.find(f => f.ids.some(id => selected.includes(id))) || list[0];
	let trial;
	let focus = false;
	let compare = true;
	let timer;
	const display = (key, value) => {
		const u = fieldUnit(key, unit);
		if (!u)
			return String(value);
		if (places != null)
			return fixedSketchDecimal(value / (units[u] || 1), places);
		return u === '°' ? String(+value.toFixed(5)) : format(value, unit);
	};
	const formatKey = (key, v) => `${display(key, v)} ${fieldUnit(key, unit)}`;
	const modified = f => checked.has(f.id) || pending.has(f);
	const conflict = f => candidates.some(g => g !== f && checked.has(g.id) && overlap(g, f));
	const candidate = f => candidates.includes(f);
	function repaint() {
		drawing(doc, trial, current, focus, compare);
		const changes = new Map((trial?.updates || []).map(u => [u.sourceId, u]));
		for (const [f, row] of inputs) {
			const params = changes.get(f.id)?.after || f.params;
			const key = ['radius', 'diameter', 'width', 'spacing'].find(k => k in params);
			const title = params.count ? f.title.replace(/\d+ 孔$/, `${params.count * (params.rows || 1)} 孔`) : f.title;
			row.querySelector('button span').textContent = title;
			if (current === f)
				editor.querySelector('h3 span').textContent = title;
			const value = row.querySelector('small');
			value.textContent = (key === 'radius' ? 'R' : key === 'diameter' ? 'Ø' : '') + display(key, params[key]);
			value.title = formatKey(key, params[key]);
		}
		$('focusFeature').setAttribute('aria-pressed', String(focus));
		$('compareFeature').setAttribute('aria-pressed', String(compare));
		$('focusFeature').disabled = !current;
	}
	function notify(message, error = false) {
		status.textContent = message;
		status.dataset.error = String(error);
		status.title = message;
	}
	function updateRows() {
		for (const [f, node] of inputs) {
			const blocked = candidate(f) && conflict(f);
			node.dataset.active = String(current === f);
			node.dataset.edited = String(modified(f));
			node.querySelector('button').disabled = blocked;
			const box = node.querySelector('input');
			if (box) {
				box.checked = checked.has(f.id);
				box.disabled = blocked;
				node.title = blocked ? '与已选特征使用同一组图元' : f.title;
			}
		}
	}
	function preview() {
		clearTimeout(timer);
		trial = null;
		$('applyFeatures').disabled = true;
		$('resetFeatures').disabled = !(checked.size || pending.size);
		updateRows();
		try {
			const changes = [];
			for (const [f, fields] of pending) {
				const values = {};
				for (const [key, raw] of Object.entries(fields)) {
					const u = fieldUnit(key, unit);
					if (!u && !/^\d+$/.test(raw.trim()))
						throw new Error('请输入有效的整数');
					values[key] = !u ? Number(raw) : u === '°' ? numberInput(raw, unit, true) * 180 / Math.PI : numberInput(raw, unit);
				}
				changes.push({ featureId: f.id, values });
			}
			if (checked.size || changes.length) {
				trial = previewFeatures(doc, [...checked], changes, solve, selected.length ? selected : undefined);
				notify(['预览通过', checked.size && `重建 ${checked.size} 项`, changes.length && `修改 ${changes.length} 项`].filter(Boolean).join('  ·  '));
				$('applyFeatures').disabled = false;
			}
			else {
				notify(candidates.length ? '勾选要重建的特征，或直接编辑参数' : existing.length ? '选择特征编辑参数' : '没有可编辑的板框特征');
			}
		}
		catch (error) {
			notify(error.message, true);
		}
		repaint();
	}
	function rowsForTab() {
		$('newFeatures').textContent = `待重建 ${candidates.length}`;
		$('liveFeatures').textContent = `已定义 ${existing.length}`;
		$('newFeatures').setAttribute('aria-pressed', String(list === candidates));
		$('liveFeatures').setAttribute('aria-pressed', String(list === existing));
		inputs.clear();
		rows.replaceChildren();
		if (!list.length)
			rows.append(element('p', list === candidates ? '未识别到可重建特征' : '暂无已定义特征'));
		for (const f of list) {
			const row = element('div');
			row.className = 'feature-row';
			row.dataset.kind = f.kind;
			const choose = () => {
				current = f;
				updateRows();
				renderFields();
				repaint();
			};
			if (list === candidates) {
				const box = element('input');
				box.type = 'checkbox';
				box.setAttribute('aria-label', `重建${f.title}`);
				box.onchange = () => {
					if (box.checked) {
						checked.add(f.id);
					}
					else {
						checked.delete(f.id);
						pending.delete(f);
					}
					choose();
					preview();
				};
				row.append(box);
			}
			const button = element('button');
			button.className = 'sm';
			button.innerHTML = icon(f);
			button.append(element('span', f.title));
			button.onclick = choose;
			row.append(button, element('small'));
			rows.append(row);
			inputs.set(f, row);
		}
		updateRows();
	}
	function renderFields() {
		editor.replaceChildren();
		const f = current;
		if (!f)
			return;
		const heading = element('h3');
		heading.innerHTML = icon(f);
		heading.append(element('span', f.title));
		const source = layers[doc.entities[f.ids[0]].layer || 'board'];
		editor.append(heading, element('small', source + (f.ids.some(id => bound.has(id)) ? '  ·  原位编辑' : '') + (candidate(f) ? '  ·  待重建' : '  ·  已定义')));
		const fields = element('div');
		fields.className = 'feature-fields';
		editor.append(fields);
		const same = element('input');
		same.type = 'checkbox';
		const peers = f.kind === 'fillet'
			? list.filter(other => other.kind === 'fillet'
				&& doc.entities[other.ids[0]].layer === doc.entities[f.ids[0]].layer
				&& Math.abs(other.params.radius - f.params.radius) < 0.000005)
			: [];
		for (const [key, v] of Object.entries(f.params)) {
			const label = element('label');
			const name = key === 'angle' && ['circular', 'arcslot'].includes(f.kind) ? '起始角' : key === 'count' && f.params.rows ? '列数' : key === 'radius' && f.kind === 'arcslot' ? '中心线半径' : fieldLabels[key];
			const input = element('input');
			input.setAttribute('aria-label', name);
			input.autocomplete = 'off';
			input.dataset.param = key;
			input.value = pending.get(f)?.[key] ?? display(key, v);
			input.title = `原值 ${formatKey(key, v)}`;
			input.onfocus = () => input.select();
			input.oninput = () => {
				for (const target of same.checked ? peers : [f]) {
					if (candidate(target))
						checked.add(target.id);
					const values = pending.get(target) || {};
					values[key] = input.value;
					pending.set(target, values);
				}
				updateRows();
				trial = null;
				$('applyFeatures').disabled = true;
				$('resetFeatures').disabled = false;
				notify('正在校验参数…');
				clearTimeout(timer);
				timer = setTimeout(preview, 165);
			};
			label.append(element('span', name), input, element('small', fieldUnit(key, unit)));
			fields.append(label);
		}
		if (peers.length > 1) {
			const label = element('label');
			label.className = 'feature-same';
			label.append(same, element('span', `同步修改同半径圆角（${peers.length}）`));
			same.onchange = () => {
				if (same.checked && pending.has(f))
					fields.querySelector('input').dispatchEvent(new Event('input'));
			};
			editor.append(label);
		}
		const reset = element('button', '还原此项');
		reset.className = 'standard';
		reset.onclick = () => {
			checked.delete(f.id);
			pending.delete(f);
			renderFields();
			preview();
		};
		editor.append(reset);
	}
	function activate(tab) {
		list = tab;
		current = list.find(f => list === existing || !conflict(f));
		rowsForTab();
		renderFields();
		preview();
	}
	$('featureSheet').textContent = sheetName(doc) + (selected.length ? `  /  选中 ${selected.length} 个实体` : '');
	$('newFeatures').onclick = () => activate(candidates);
	$('liveFeatures').onclick = () => activate(existing);
	$('focusFeature').onclick = () => {
		focus = !focus;
		repaint();
	};
	$('compareFeature').onclick = () => {
		compare = !compare;
		repaint();
	};
	$('closeFeatures').onclick = $('cancelFeatures').onclick = () => dialog.close();
	$('resetFeatures').onclick = () => {
		checked.clear();
		pending.clear();
		activate(list);
	};
	$('applyFeatures').onclick = () => {
		if (!trial)
			return;
		try {
			apply(trial);
			dialog.close();
		}
		catch (error) { notify(error.message, true); }
	};
	dialog.onclose = () => {
		clearTimeout(timer);
		rows.replaceChildren();
		editor.replaceChildren();
		for (const button of dialog.querySelectorAll('button'))
			button.onclick = null;
		dialog.onclose = null;
	};
	rowsForTab();
	renderFields();
	preview();
	dialog.showModal();
}
