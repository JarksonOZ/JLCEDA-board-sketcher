import { dimText } from './canvas.js';
import { problems, repairOptions } from './constraint-review.js';
import { relationLabel } from './inspector.js';

export function reviewConstraints({ original, health, pending, ids, hits, message, native, offset, preview, commit }) {
	const options = repairOptions(original, health, { pending, ids, hits }, native, offset);
	const dialog = document.createElement('dialog');
	dialog.id = 'constraintReview';
	dialog.setAttribute('aria-labelledby', 'reviewTitle');
	dialog.innerHTML = `<h2 id="reviewTitle"></h2><div class="review-related"></div>
		<div class="review-choices" role="group" aria-label="选择预览方案"></div>
		<div class="review-result" role="status"></div>
		<div class="review-buttons"><button type="button" class="ghost" autofocus>取消</button><button type="button" class="primary">应用方案</button></div>`;
	const find = selector => dialog.querySelector(selector);
	function describe(id) {
		const doc = ids.includes(id) ? pending : original;
		const c = doc.constraints.find(c => c.id === id);
		let text = relationLabel(doc, id);
		if (c?.dimension && !c.dangling) {
			const desired = ids.includes(id) ? c.value : undefined;
			text += ` · ${dimText(doc, c, null, desired)}`;
			if (c.expression)
				text += ` (=${c.expression})`;
		}
		return text;
	}
	const subjects = ids.map(describe);
	const involved = [...new Set(hits)].filter(id => !ids.includes(id)).map(describe);
	find('h2').textContent = message.includes('涉及') ? '约束冲突' : message;
	find('.review-related').textContent = [
		subjects.length ? `待应用 · ${subjects.join('、')}` : '',
		involved.length ? `涉及 ${involved.join('、')}` : '',
	].filter(Boolean).join('\n');
	const choices = find('.review-choices');
	const result = find('.review-result');
	const apply = find('.primary');
	let selected;
	function show(option) {
		const refs = ids.flatMap(id => pending.constraints.find(c => c.id === id)?.refs || []);
		try {
			preview(option, refs);
		}
		catch {
			selected = null;
			apply.disabled = true;
			result.textContent = '该方案无法预览，请选择其他方案或取消。';
			preview(null);
			return;
		}
		selected = option;
		apply.disabled = false;
		for (const [i, button] of [...choices.children].entries())
			button.setAttribute('aria-pressed', String(options[i] === option));
		const count = problems(option.result).length;
		result.textContent = `${option.note ? `${option.note}\n` : ''}预览 · 草图自由度 ${health.dof} → ${option.result.dof} · ${count ? `剩余 ${count} 项冗余` : '无冗余'}`;
	}
	for (const option of options) {
		const button = document.createElement('button');
		button.type = 'button';
		button.textContent = option.note && ids.length ? option.action : `${option.action} · ${describe(option.id)}`;
		button.onclick = () => show(option);
		choices.append(button);
	}
	const cancel = () => {
		dialog.close();
		dialog.remove();
		preview(null);
	};
	dialog.oncancel = (event) => {
		event.preventDefault();
		cancel();
	};
	find('.ghost').onclick = cancel;
	apply.onclick = () => {
		cancel();
		commit(selected);
	};
	document.body.append(dialog);
	dialog.showModal();
	if (options.length) {
		show(options[0]);
	}
	else {
		result.textContent = '未找到可单步应用的方案，请检查相关固定关系和驱动尺寸。';
		apply.hidden = true;
		find('.ghost').textContent = '返回草图';
		preview(null, [...ids, ...hits].flatMap(id => pending.constraints.find(c => c.id === id)?.refs || []));
	}
}
