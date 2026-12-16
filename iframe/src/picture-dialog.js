import { pathOf } from './canvas.js';
import { clamp, dist, format, numberInput, xy } from './geometry.js';
import { rectifyPicture } from './photo-perspective.js';
import { suggestPlane } from './photo-plane.js';
import { measureTargets, nearestTarget } from './picture-measure.js';
import { measurePicture } from './picture-ruler.js';
import { pictureContours, readPictureContours, traceSketch } from './picture-trace.js';

const $ = id => document.getElementById(`trace${id}`);
const degrees = 180 / Math.PI;

// 独立的预览视口。缩放和拖动只影响查看范围，不修改图片和草图的实际比例。
function viewport(svg, width, height, toggle, pick, markers, move) {
	let zoom, x, y, drag;
	const local = e => new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
	function paint() {
		const w = width / zoom;
		const h = height / zoom;
		svg.setAttribute('viewBox', `${x - w / 2} ${y - h / 2} ${w} ${h}`);
		markers?.();
	}
	function fit() {
		zoom = 0.94;
		x = width / 2;
		y = height / 2;
		paint();
	}
	$('Fit').onclick = fit;
	fit();
	svg.onwheel = (e) => {
		e.preventDefault();
		const p = local(e);
		const next = clamp(zoom * (e.deltaY > 0 ? 0.8 : 1.25), 0.5, 32);
		x = p.x + (x - p.x) * zoom / next;
		y = p.y + (y - p.y) * zoom / next;
		zoom = next;
		paint();
	};
	svg.onpointerdown = (e) => {
		if (e.button > 1)
			return;
		svg.setPointerCapture(e.pointerId);
		drag = { x, y, u: e.clientX, v: e.clientY, scale: svg.getScreenCTM().a, index: e.target.dataset.index, corner: e.target.dataset.corner, button: e.button };
	};
	svg.onpointerleave = () => move?.(null);
	svg.onpointermove = (e) => {
		if (!drag) {
			move?.(local(e), e.altKey);
			return;
		}
		const dx = e.clientX - drag.u;
		const dy = e.clientY - drag.v;
		if (!drag.moved && Math.hypot(dx, dy) < 3)
			return;
		drag.moved = true;
		if (drag.corner != null) {
			pick(local(e), Number(drag.corner), e.altKey);
			return;
		}
		x = drag.x - dx / drag.scale;
		y = drag.y - dy / drag.scale;
		paint();
	};
	svg.onpointerup = (e) => {
		if (drag && !drag.moved && drag.button === 0) {
			if (pick && drag.corner == null)
				pick(local(e), undefined, e.altKey);
			else if (drag.index != null)
				toggle(Number(drag.index));
		}
		drag = null;
	};
	svg.onpointercancel = () => {
		drag = null;
	};
}

function outlinePath(segments, height, index, state) {
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', pathOf(segments, { s: 1, ox: 0, oy: height }) + (state === 'inferred' ? '' : 'Z'));
	path.setAttribute('class', state);
	if (index != null)
		path.dataset.index = index;
	return path;
}

export async function openPictureTrace(pic, unit, apply) {
	const dialog = $('Dialog');
	if (dialog.open)
		return;
	const image = $('Image');
	const paths = $('Paths');
	const selected = new Set();
	const number = id => numberInput($(id).value, unit);
	const display = value => format(value, unit);
	let original, raster, trace, candidate, timer, plane;
	let fitted, originalCenters;
	let corners = [];
	let widthEdited = false;
	function message(text, error = false) {
		$('Status').textContent = text;
		$('Status').dataset.error = error;
	}
	function ready(value) {
		$('Calibration').hidden = !value;
		$('Ring').hidden = !value || !trace.ring;
		$('Holes').hidden = !value || !trace.holes.length;
	}
	function invalidate() {
		candidate = null;
		$('Apply').disabled = true;
	}
	function settings() {
		const width = settingsWidth();
		const result = { width, centered: $('Origin').value === 'center' };
		if (trace.ring) {
			result.diameter = number('Diameter');
			result.pitch = number('Pitch');
			result.angle = numberInput($('Angle').value, unit, true);
			result.link = $('Link').checked && !$('Link').disabled;
		}
		return result;
	}
	function preview() {
		invalidate();
		$('Size').textContent = '';
		if (!trace)
			return;
		const total = trace.holes.length;
		$('HoleCount').textContent = `${selected.size} / ${total}`;
		$('All').checked = total > 0 && selected.size === total;
		$('All').indeterminate = selected.size > 0 && selected.size < total;
		const link = $('Link');
		link.disabled = trace.holes.some((h, i) => h.member && !selected.has(i));
		link.indeterminate = link.disabled && link.checked;
		link.title = link.disabled ? '保留全部阵列孔后可建立关联' : '';
		paths.replaceChildren(outlinePath(trace.outer.segments, trace.height, null, trace.outer.uncertain ? 'uncertain' : ''));
		try {
			const values = settings();
			const holes = pictureContours(trace, values);
			const scale = values.width / trace.span;
			$('Size').textContent = `${display(values.width)} × ${display(trace.rise * scale)} ${unit}`;
			const estimated = plane && !plane.width && !widthEdited;
			$('Scale').textContent = estimated ? '透视校正 · 宽度待校准' : `${display(scale)} ${unit}/px`;
			for (const [i, h] of holes.entries()) {
				const active = selected.has(i);
				const row = $('Candidates').children[i];
				row.querySelector('input').checked = active;
				const shape = h.segments[0];
				row.querySelector('small').textContent = shape.k === 'C' ? `Ø${display(shape.r * 2 * scale)} ${unit}` : `${h.segments.length} 段`;
				const state = !active ? trace.photo && h.uncertain ? 'excluded uncertain' : 'excluded' : h.uncertain ? 'uncertain' : '';
				paths.append(outlinePath(h.segments, trace.height, i, state));
			}
			if (trace.inferred?.length)
				paths.append(outlinePath(trace.inferred, trace.height, null, 'inferred'));
			const next = traceSketch(pic, trace, values, selected);
			const info = [`1 个外框 · ${selected.size} 个内轮廓`];
			if (fitted)
				info.push(`${fitted.rows.filter(row => !row.check).length} 项基准校准`);
			if (trace.landmarks?.length)
				info.push(`${trace.landmarks.length} 个焊盘中心可吸附`);
			if (plane)
				info.push(plane.width ? '四点校正' : '自动透视校正');
			else if (!widthEdited && !fitted)
				info.push('按图片比例');
			if (trace.inferred?.length)
				info.push('橙色虚线板边为推测');
			if (trace.ring)
				info.push(`圆周拟合偏差 ${trace.outer.error.toFixed(2)} px`);
			const review = trace.holes.filter(h => h.uncertain).length + Number(!!trace.outer.uncertain);
			if (review)
				info.push(`${review} 项待核对`);
			if (trace.skipped)
				info.push(`${trace.skipped} 项未能拟合`);
			message(info.join(' · '));
			candidate = next;
			$('Apply').disabled = false;
		}
		catch (error) {
			message(error.message, true);
		}
	}
	function toggle(i) {
		if (!trace?.holes[i])
			return;
		if (!selected.delete(i))
			selected.add(i);
		preview();
	}
	function scaleRing() {
		if (!trace)
			return;
		if (trace.ring && $('Width').value.trim()) {
			try {
				const s = settingsWidth() / trace.span;
				$('Diameter').value = display(trace.ring.diameter * s);
				$('Pitch').value = display(trace.ring.pitch * s);
			}
			catch {
				// 数值尚未输入完整时由预览区统一提示。
			}
		}
		preview();
	}
	function settingsWidth() {
		if (fitted)
			return fitted.scale * trace.span;
		if (widthEdited)
			return number('Width');
		if (plane) {
			const [a, b, c, d] = plane.corners;
			const width = plane.width ?? pic.width * (dist(a, b) + dist(c, d)) / (2 * original.width);
			return width * trace.span / raster.referenceWidth;
		}
		return pic.width * trace.span / raster.width;
	}
	function restoreScale() {
		fitted = null;
		widthEdited = false;
		$('Width').value = display(settingsWidth());
		scaleRing();
	}
	function listHoles(previous) {
		selected.clear();
		$('Candidates').replaceChildren();
		for (const [i, h] of trace.holes.entries()) {
			const label = document.createElement('label');
			label.className = 'trace-check';
			const input = document.createElement('input');
			input.type = 'checkbox';
			input.onchange = () => toggle(i);
			const saved = previous?.get(holeKey(h));
			if (saved ?? !h.uncertain)
				selected.add(i);
			const kind = h.kind || (h.member ? '阵列孔' : h.segments[0].k === 'C' ? '圆孔' : '内槽');
			label.append(input, `${kind} ${i + 1}`, document.createElement('small'));
			if (h.uncertain) {
				label.classList.add('uncertain');
				label.title = '候选轮廓，确认后勾选保留';
			}
			label.onmouseenter = () => paths.children[i + 1]?.classList.add('focus');
			label.onmouseleave = () => paths.children[i + 1]?.classList.remove('focus');
			$('Candidates').append(label);
		}
	}
	function holeKey(h) {
		const { x, y } = h.segments[0].c ?? h.segments[0].a;
		return `${h.kind},${x},${y}`;
	}
	function detect(preserve = false) {
		clearTimeout(timer);
		const previous = preserve === true && trace?.photo ? new Map(trace.holes.map((h, i) => [holeKey(h), selected.has(i)])) : null;
		invalidate();
		trace = null;
		ready(false);
		paths.replaceChildren();
		$('Scale').textContent = '';
		$('Options').hidden = $('Mode').value === 'ring';
		if (!raster)
			return;
		message('正在提取轮廓…');
		timer = setTimeout(() => {
			try {
				const mode = $('Mode').value;
				if (mode !== 'ring' && mode !== 'photo' && !$('Threshold').parentElement.hidden && !$('Threshold').validity.valid)
					throw new Error('阈值须为 1 至 254 的整数，留空自动计算');
				trace = readPictureContours(raster, {
					mode,
					edge: $('Edge').value,
					rectified: !!plane,
					threshold: Number($('Threshold').value),
					gap: Number($('Gap').value),
					tolerance: Number($('Tolerance').value) || undefined,
				});
				$('Options').hidden = !!trace.ring;
				$('Threshold').parentElement.hidden = !!trace.photo;
				$('EdgeRow').hidden = !trace.photo;
				$('Threshold').placeholder = trace.threshold ? `自动 · ${trace.threshold}` : '自动';
				$('WidthName').textContent = trace.outer.segments[0].k === 'C' ? '外径' : '外框宽度';
				$('RingTitle').textContent = `圆周阵列 · ${trace.ring?.count || 0} 孔`;
				$('Link').checked = true;
				$('Angle').value = String(+((trace.ring?.angle || 0) * degrees).toFixed(4));
				listHoles(previous);
				ready(true);
				if (fitted) {
					$('Width').value = display(settingsWidth());
					scaleRing();
				}
				else if (widthEdited) {
					scaleRing();
				}
				else {
					restoreScale();
				}
			}
			catch (error) {
				message(error.message, true);
			}
		}, 40);
	}
	function drawRaster(target) {
		let src = pic.data;
		if (target !== original) {
			const canvas = document.createElement('canvas');
			canvas.width = target.width;
			canvas.height = target.height;
			canvas.getContext('2d').putImageData(new ImageData(target.data, target.width, target.height), 0, 0);
			src = canvas.toDataURL();
		}
		image.setAttribute('href', src);
		image.setAttribute('width', target.width);
		image.setAttribute('height', target.height);
		$('Compare').textContent = target === original ? '原图' : '校正图';
	}
	function markers() {
		const group = $('Corners');
		group.replaceChildren();
		if (!corners.length)
			return;
		const scale = $('Canvas').getScreenCTM().a;
		const line = document.createElementNS(group.namespaceURI, 'path');
		line.setAttribute('d', `M${corners.map(p => `${p.x} ${p.y}`).join('L')}${corners.length === 4 ? 'Z' : ''}`);
		group.append(line);
		for (const [i, p] of corners.entries()) {
			const handle = document.createElementNS(group.namespaceURI, 'circle');
			handle.dataset.corner = i;
			handle.setAttribute('r', 9 / scale);
			const label = document.createElementNS(group.namespaceURI, 'text');
			label.setAttribute('text-anchor', 'middle');
			label.setAttribute('dominant-baseline', 'central');
			label.setAttribute('font-size', 11 / scale);
			label.textContent = i + 1;
			const g = document.createElementNS(group.namespaceURI, 'g');
			g.setAttribute('transform', `translate(${p.x} ${p.y})`);
			g.append(handle, label);
			group.append(g);
		}
	}
	function picked() {
		markers();
		$('Back').disabled = corners.length === 0;
		$('RunPlane').disabled = corners.length !== 4;
		message(corners.length < 4 ? `点选${['左上', '右上', '右下', '左下'][corners.length]}角 · ${corners.length} / 4` : '请核对四个角点和基准矩形尺寸');
	}
	function pick(p, index = corners.length, alt = false) {
		if (index > 3 || p.x < 0 || p.y < 0 || p.x > original.width || p.y > original.height)
			return;
		const reach = 8 / $('Canvas').getScreenCTM().a;
		const snap = !alt && $('PlaneSnap').checked && nearestTarget(originalCenters, p, reach);
		corners[index] = snap?.point ?? xy(p.x, p.y);
		picked();
	}
	function editing(active) {
		$('Detection').hidden = active;
		$('Plane').hidden = !active;
		$('Canvas').classList.toggle('picking', active);
		$('Compare').disabled = $('Edges').disabled = active;
		$('Corners').replaceChildren();
		if (active)
			$('Scale').textContent = '';
	}
	function showRaster(next, corrected, resume = false) {
		editing(false);
		raster = next;
		plane = corrected;
		$('UndoPlane').hidden = !plane;
		$('Correct').textContent = plane ? '调整校正' : '透视校正';
		$('Reset').textContent = plane ? '恢复校正比例' : '恢复图片比例';
		$('Origin').options[0].textContent = plane ? '校正图左下角' : '图片左下角';
		drawRaster(raster);
		viewport($('Canvas'), raster.width, raster.height, toggle);
		if (resume && trace) {
			ready(true);
			preview();
		}
		else {
			if (!resume) {
				fitted = null;
				widthEdited = false;
				$('Origin').value = plane ? 'center' : 'picture';
			}
			detect();
		}
	}
	$('Correct').onclick = () => {
		clearTimeout(timer);
		invalidate();
		ready(false);
		paths.replaceChildren();
		if (!originalCenters) {
			try {
				const raw = raster === original && trace ? trace : readPictureContours(original);
				originalCenters = measureTargets(raw).filter(t => t.type !== '端点');
			}
			catch {
				originalCenters = [];
			}
		}
		corners = plane?.corners.slice() || [];
		$('RefW').value = plane?.width ? display(plane.width) : '';
		$('RefH').value = plane?.width ? display(plane.width / plane.aspect) : '';
		if (image.style.display)
			$('Compare').click();
		editing(true);
		drawRaster(original);
		viewport($('Canvas'), original.width, original.height, toggle, pick, markers);
		picked();
	};
	$('Pick').onclick = () => {
		corners = [];
		picked();
	};
	$('Back').onclick = () => {
		corners.pop();
		picked();
	};
	$('RunPlane').onclick = () => {
		try {
			const width = number('RefW');
			const height = number('RefH');
			if (!(width > 0 && height > 0))
				throw new Error('基准矩形的宽和高须大于零');
			const aspect = width / height;
			showRaster(rectifyPicture(original, corners, aspect), { width, aspect, corners });
		}
		catch (error) {
			message(error.message, true);
		}
	};
	$('StopPlane').onclick = () => showRaster(raster, plane, true);
	$('UndoPlane').onclick = () => showRaster(original, null);
	$('Measure').onclick = () => {
		if (!trace)
			return;
		invalidate();
		ready(false);
		$('Detection').hidden = true;
		$('Ruler').hidden = false;
		$('Canvas').classList.add('picking');
		$('Scale').textContent = '';
		const ruler = measurePicture(trace, unit, fitted?.rows || [], message, (next) => {
			$('Ruler').hidden = true;
			$('Detection').hidden = false;
			$('Measures').replaceChildren();
			$('Canvas').classList.remove('picking');
			viewport($('Canvas'), raster.width, raster.height, toggle);
			ready(true);
			if (next) {
				fitted = next;
				widthEdited = true;
				$('Width').value = display(settingsWidth());
				scaleRing();
			}
			else {
				preview();
			}
		});
		viewport($('Canvas'), raster.width, raster.height, toggle, ruler.pick, ruler.draw, ruler.move);
	};
	editing(false);
	$('PlaneSnap').checked = true;
	$('Ruler').hidden = true;
	$('Correct').disabled = true;
	$('EdgeRow').hidden = $('UndoPlane').hidden = true;
	$('Threshold').parentElement.hidden = false;
	$('Edge').value = 'inset';
	ready(false);
	invalidate();
	paths.replaceChildren();
	$('Scale').textContent = '';
	$('Name').textContent = pic.name;
	for (const node of dialog.querySelectorAll('[data-trace-unit]'))
		node.textContent = unit;
	$('Mode').value = 'auto';
	$('Origin').value = 'picture';
	$('Gap').value = '1';
	$('Tolerance').value = '';
	$('Threshold').value = '';
	$('Options').open = false;
	$('Options').hidden = false;
	$('Reset').onclick = restoreScale;
	$('Width').oninput = () => {
		fitted = null;
		widthEdited = true;
		scaleRing();
	};
	for (const key of ['Diameter', 'Pitch', 'Angle', 'Origin', 'Link'])
		$(key).oninput = preview;
	for (const key of ['Edge', 'Gap', 'Tolerance'])
		$(key).onchange = () => detect(true);
	$('Mode').onchange = () => {
		$('Threshold').parentElement.hidden = $('Mode').value === 'photo';
		$('EdgeRow').hidden = $('Mode').value !== 'photo';
		detect();
	};
	$('Threshold').onchange = () => detect();
	$('Threshold').oninput = invalidate;
	$('All').onchange = () => {
		selected.clear();
		if ($('All').checked)
			trace.holes.forEach((_, i) => selected.add(i));
		preview();
	};
	$('Round').onclick = () => {
		try {
			for (const id of ['Diameter', 'Pitch'])
				$(id).value = display(Math.round(number(id) * 10) / 10);
			preview();
		}
		catch (error) {
			message(error.message, true);
		}
	};
	for (const [button, layer] of [[$('Compare'), image], [$('Edges'), paths]]) {
		layer.style.display = '';
		button.setAttribute('aria-pressed', 'true');
		button.onclick = () => {
			layer.style.display = layer.style.display ? '' : 'none';
			button.setAttribute('aria-pressed', String(!layer.style.display));
		};
	}
	$('Apply').onclick = () => {
		if (!candidate)
			return;
		try {
			apply(candidate);
			dialog.close();
		}
		catch (error) {
			message(error.message, true);
		}
	};
	$('Close').onclick = $('Cancel').onclick = () => dialog.close();
	dialog.onclose = () => {
		clearTimeout(timer);
		original = null;
		plane = null;
		raster = null;
		candidate = null;
		trace = null;
		paths.replaceChildren();
		$('Corners').replaceChildren();
		$('Measures').replaceChildren();
		$('Samples').replaceChildren();
		$('Ruler').hidden = true;
		image.removeAttribute('href');
		$('Candidates').replaceChildren();
	};
	message('正在读取图片…');
	dialog.showModal();
	try {
		const source = new Image();
		source.src = pic.data;
		await source.decode();
		if (!dialog.open || $('Reset').onclick !== restoreScale)
			return;
		const canvas = document.createElement('canvas');
		canvas.width = source.naturalWidth;
		canvas.height = source.naturalHeight;
		const ctx = canvas.getContext('2d');
		ctx.drawImage(source, 0, 0);
		original = ctx.getImageData(0, 0, canvas.width, canvas.height);
		$('Correct').disabled = false;
		// 自动校正需要稳定的边线和圆形参照。证据不足时保留原图，可手工拾取四点。
		try {
			const suggested = suggestPlane(original);
			if (suggested) {
				showRaster(rectifyPicture(original, suggested.corners, suggested.aspect), suggested);
				return;
			}
		}
		catch {
			// 校正失败不阻断通用轮廓识别。
		}
		showRaster(original, null);
	}
	catch {
		message('无法读取图片，请重新导入', true);
	}
}
