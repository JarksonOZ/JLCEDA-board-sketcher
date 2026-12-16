import { boardComparison } from './placement-summary.js';
import { physicalBox } from './topology.js';

const $ = id => document.getElementById(id);
const names = { initial: '初始板框', manual: '手动恢复点' };
function sizeOf(parts) {
	if (!parts?.length)
		return '—';
	const boxes = parts.map(physicalBox);
	const span = axis => +(Math.max(...boxes.map(b => b[`max${axis}`])) - Math.min(...boxes.map(b => b[`min${axis}`]))).toFixed(4);
	return `${span('X')} × ${span('Y')} mm`;
}
function pair(a, b, labels) {
	const result = boardComparison(a, b, labels);
	for (const [index, parts] of [a, b].entries()) {
		if (parts?.length) {
			const size = document.createElement('small');
			size.textContent = sizeOf(parts);
			result.children[index].append(size);
		}
	}
	return result;
}

export function showRecovery(body, host, restore) {
	body.innerHTML = `<section id="recoveryPage">
		<div class="pref-line"><h2>板框恢复</h2><small>仅保留至本窗口关闭</small></div>
		<div class="recovery-target"></div>
		<div id="recoveryImages"></div>
		<div class="recover-actions"><button id="restoreInitial">恢复初始板框</button><button id="restoreManual">恢复手动版本</button></div>
		<hr>
		<div class="pref-line"><h3>手动恢复点</h3><button id="updateBackup"></button></div>
		<div id="recoveryFeedback" role="status"></div>
	</section>`;
	const status = $('recoveryFeedback');
	if (!host) {
		status.textContent = '请在 PCB 文档中打开草图';
		for (const b of body.querySelectorAll('button'))
			b.disabled = true;
		return;
	}
	const { initial, manual } = host.checkpoints();
	body.querySelector('.recovery-target').textContent = host.name;
	const images = pair(initial?.segments || [], manual?.segments || [], Object.values(names));
	const update = $('updateBackup');
	update.textContent = manual ? '从 PCB 更新…' : '从 PCB 保存…';
	for (const [i, key] of ['initial', 'manual'].entries()) {
		const entry = i ? manual : initial;
		const fig = images.children[i];
		const state = host.recoveryState(key);
		const button = i ? $('restoreManual') : $('restoreInitial');
		if (entry) {
			const time = document.createElement('time');
			time.textContent = new Date(entry.createdAt).toLocaleTimeString('zh-CN', { hour12: false });
			fig.querySelector('figcaption').append(time);
		}
		else {
			fig.querySelector('span').textContent = i ? '尚未保存' : '无初始备份';
		}
		button.disabled = !state.canRestore;
		button.title = state.reason || button.textContent;
		button.onclick = () => {
			const view = host.recoveryPreview(key);
			if (view)
				confirm(pair(view.before, view.after, ['当前 PCB', names[key]]), button.textContent, '恢复板框', () => restore(key));
		};
	}
	$('recoveryImages').append(images);
	if (!initial)
		status.textContent = host.recoveryState().reason;
	function confirm(comparison, title, action, run) {
		const dialog = $('restoreDialog');
		const apply = $('confirmRestore');
		const cancel = $('cancelRestore');
		$('restoreTitle').textContent = title;
		$('restoreComparison').replaceChildren(comparison);
		$('restoreTarget').textContent = host.name;
		const writing = action === '恢复板框';
		$('restoreScope').textContent = writing ? '外框及关联内槽' : '保存当前 PCB 的外框及关联内槽';
		$('restoreKept').textContent = writing ? '当前草图、丝印及其他独立图层' : '初始板框和当前草图';
		apply.textContent = action;
		cancel.disabled = apply.disabled = false;
		cancel.onclick = () => dialog.close();
		dialog.oncancel = (e) => {
			if (apply.disabled)
				e.preventDefault();
		};
		dialog.onclose = () => {
			apply.onclick = null;
			$('restoreComparison').replaceChildren();
		};
		apply.onclick = async () => {
			cancel.disabled = apply.disabled = true;
			try {
				await run();
				showRecovery(body, host, restore);
				$('recoveryFeedback').textContent = writing ? '已恢复板框，草图保持不变' : '已保存手动恢复点';
			}
			catch (error) {
				status.textContent = error.message;
				status.dataset.error = 'true';
			}
			finally {
				dialog.close();
			}
		};
		dialog.showModal();
	}
	update.onclick = async () => {
		update.disabled = true;
		status.removeAttribute('data-error');
		status.textContent = '正在读取 PCB…';
		try {
			const preview = await host.previewCheckpoint();
			if (!status.isConnected || !$('prefs').open)
				return;
			status.textContent = '';
			const previous = manual || initial;
			const comparison = pair(previous?.segments || [], preview.segments, [manual ? '原手动恢复点' : '初始板框', '当前 PCB']);
			confirm(comparison, manual ? '更新手动恢复点' : '保存手动恢复点', manual ? '替换手动恢复点' : '保存恢复点', () => host.commitCheckpoint(preview));
		}
		catch (error) {
			status.textContent = error.message;
			status.dataset.error = 'true';
		}
		finally {
			update.disabled = false;
		}
	};
}
