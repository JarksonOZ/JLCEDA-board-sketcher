import { dist, format, numberInput, xy } from './geometry.js';
import { fitPictureScale, measureTargets, nearestTarget } from './picture-measure.js';

const $ = id => document.getElementById(`trace${id}`);

// 量取过程只改预览。关闭时把已确认的比例一次交还给原有的建图流程。
export function measurePicture(trace, unit, saved, message, done) {
	const svg = $('Canvas');
	const group = $('Measures');
	const targets = measureTargets(trace);
	const rows = saved.map(s => ({ ...s }));
	const display = n => format(n, unit);
	const scale = () => svg.getScreenCTM().a;
	let diameter = false;
	let pending = [];
	let result;
	let hover;
	function draw() {
		const size = 1 / scale();
		group.replaceChildren();
		function add(tag, attrs, text) {
			const node = document.createElementNS(group.namespaceURI, tag);
			for (const [k, v] of Object.entries(attrs))
				node.setAttribute(k, v);
			if (text)
				node.textContent = text;
			group.append(node);
		}
		function mark(p, active = false) {
			add('circle', { cx: p.x, cy: p.y, r: size * (active ? 6 : 4), class: active ? 'target' : '' });
		}
		function line([a, b], i, check) {
			if (!a)
				return;
			mark(a);
			if (b) {
				mark(b);
				add('path', { 'd': `M${a.x} ${a.y}L${b.x} ${b.y}`, 'stroke-dasharray': i ? '5 3' : 'none', 'class': check ? 'check' : '' });
				if (i)
					add('text', { 'x': (a.x + b.x) / 2, 'y': (a.y + b.y) / 2 - size * 6, 'font-size': size * 14 }, String(i));
			}
		}
		rows.forEach((s, i) => line(s.points, i + 1, s.check));
		line(pending);
		if (hover) {
			mark(hover.point, true);
			add('text', { 'x': hover.point.x + size * 10, 'y': hover.point.y - size * 10, 'font-size': size * 12 }, diameter ? '直径' : hover.type);
		}
	}
	function evaluate() {
		$('UseScale').disabled = true;
		$('Estimate').textContent = '';
		result = null;
		for (const o of $('Samples').querySelectorAll('output'))
			o.textContent = '';
		if (!rows.length)
			return;
		try {
			result = fitPictureScale(rows.map(r => ({ ...r, actual: numberInput(r.input, unit) })));
			const { scale, results } = result;
			for (const [i, { value, residual }] of results.entries()) {
				const node = $('Samples').children[i];
				node.dataset.check = rows[i].check;
				node.querySelector('output').textContent = `计算 ${display(value)} · 偏差 ${residual > 0 ? '+' : ''}${display(residual)} ${unit}`;
			}
			const value = pending.length === 2 ? `\n当前${diameter ? '直径' : '距离'} ${display(dist(...pending) * scale)} ${unit}` : '';
			$('Estimate').textContent = `外框 ${display(trace.span * scale)} × ${display(trace.rise * scale)} ${unit}\n${display(scale)} ${unit}/px${value}`;
			$('UseScale').disabled = pending.length > 0;
		}
		catch (error) {
			message(error.message, true);
		}
	}
	function refresh() {
		$('Record').disabled = pending.length !== 2;
		$('Reselect').disabled = !pending.length;
		const tip = diameter ? '点选圆心或圆周，量取识别直径' : pending.length ? '选取第二点' : '选取第一点，按住 Alt 可暂停吸附';
		message(pending.length === 2 ? '输入实际尺寸，按 Enter 添加基准' : rows.length && !pending.length ? '可继续量取。勾选「复核」的尺寸只计算偏差，不参与拟合' : tip);
		draw();
		evaluate();
	}
	function list() {
		$('Samples').replaceChildren();
		rows.forEach((r, i) => {
			const node = document.createElement('div');
			node.className = 'sample';
			node.innerHTML = '<div><b></b><input type="text" autocomplete="off"><label class="trace-check"><input type="checkbox">复核</label><button aria-label="删除基准">×</button></div><output></output>';
			const name = `${i + 1} · ${r.diameter ? 'Ø' : '距离'}`;
			node.querySelector('b').textContent = name;
			const [input, check] = node.querySelectorAll('input');
			input.setAttribute('aria-label', `${name} 实测值 ${unit}`);
			input.value = r.input;
			input.oninput = () => {
				r.input = input.value;
				refresh();
			};
			check.checked = r.check;
			check.onchange = () => {
				r.check = check.checked;
				refresh();
			};
			node.querySelector('button').onclick = () => {
				rows.splice(i, 1);
				list();
			};
			$('Samples').append(node);
		});
		refresh();
	}
	function reset(byDiameter) {
		diameter = byDiameter;
		pending = [];
		hover = null;
		$('ByLength').setAttribute('aria-pressed', String(!diameter));
		$('ByDiameter').setAttribute('aria-pressed', String(diameter));
		$('KnownName').textContent = diameter ? '实际直径' : '实际距离';
		$('Known').value = '';
		list();
	}
	function target(p, alt) {
		if (diameter || ($('Snap').checked && !alt))
			return nearestTarget(targets, p, 9 / scale(), diameter);
	}
	function pick(p, index, alt) {
		if (pending.length === 2 || p.x < 0 || p.x > trace.width || p.y < 0 || p.y > trace.height)
			return;
		const hit = target(p, alt);
		if (diameter) {
			if (!hit)
				return message('请选择已识别的圆孔，或切换两点距离选取直径两端', true);
			const { point, radius } = hit;
			pending = [xy(point.x - radius, point.y), xy(point.x + radius, point.y)];
		}
		else {
			const q = hit?.point ?? xy(p.x, p.y);
			if (pending.length && dist(q, pending[0]) < 0.01)
				return message('两个点不能重合', true);
			pending.push(q);
		}
		hover = null;
		refresh();
		if (pending.length === 2)
			$('Known').focus();
	}
	$('ByLength').onclick = () => reset(false);
	$('Snap').onchange = () => {
		hover = null;
		draw();
	};
	$('ByDiameter').onclick = () => reset(true);
	$('Reselect').onclick = () => reset(diameter);
	$('Record').onclick = () => {
		try {
			const input = $('Known').value.trim();
			if (!(numberInput(input, unit) > 0))
				throw new Error('请输入大于零的实测尺寸');
			rows.push({ points: pending, pixels: dist(...pending), diameter, input, check: false });
			pending = [];
			$('Known').value = '';
			list();
			$('Record').scrollIntoView({ block: 'nearest' });
		}
		catch (error) {
			message(error.message, true);
		}
	};
	$('Known').onkeydown = (e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			$('Record').click();
		}
	};
	$('UseScale').onclick = () => {
		if (result && !pending.length)
			done({ rows, scale: result.scale });
	};
	$('ExitRuler').onclick = () => done();
	$('Snap').checked = true;
	reset(false);
	return {
		pick,
		draw,
		move(p, alt) {
			const next = p && pending.length < 2 ? target(p, alt) : null;
			if (next !== hover) {
				hover = next;
				draw();
			}
		},
	};
}
