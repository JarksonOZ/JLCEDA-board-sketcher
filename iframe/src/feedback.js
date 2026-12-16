import { repository, version } from '../../extension.json';
import { isMac } from './shortcuts.js';

const issuePage = `${repository.url}/issues/new`;
export function feedbackPanel(body, draft, editor) {
	const $ = id => body.querySelector(`#${id}`);
	const kinds = ['报告问题', '功能建议'];
	let edaVersion = '';
	try {
		const value = editor?.sys_Environment?.getEditorCurrentVersion?.(true);
		if (typeof value === 'string')
			edaVersion = /^\d+\.\d+\.\d+/.exec(value)?.[0] || '';
	}
	catch { /* 旧版客户端可能无法提供编辑器版本。 */ }
	const versions = [`参数化板框 v${version}`, edaVersion && `嘉立创 EDA ${edaVersion}`].filter(Boolean).join(' · ');
	body.innerHTML = `<section id="feedbackPage">
		<div class="pref-line"><h2>问题与建议</h2><small>GitHub Issues · 公开仓库</small></div>
		<div id="feedbackEdit">
			<div class="pref-segment"><button data-kind="0">报告问题</button><button data-kind="1">功能建议</button></div>
			<label>标题<input type="text" id="fbTitle" maxlength="100" autocomplete="off" required></label>
			<label><span id="fbPrompt"></span><textarea id="fbBody" rows="4" maxlength="3000" required></textarea></label>
			<label><span id="fbMore"></span><textarea id="fbDetail" rows="2" maxlength="1500"></textarea></label>
			<div class="pref-line"><label class="pref-check"><input type="checkbox" id="fbVersion"><span id="fbVersions"></span></label>
			<button class="fb-action" id="fbGenerate">预览反馈单</button></div>
		</div>
		<div id="feedbackPreview" hidden>
			<textarea rows="10" id="fbReport" readonly aria-label="反馈单全文"></textarea>
			<div class="pref-line"><button id="fbBack">返回编辑</button><button id="fbCopy">复制全文</button>
			<a id="fbIssue" class="fb-action" target="_blank" rel="noopener noreferrer">打开 GitHub ↗</a></div>
			<p id="fbStatus" role="status">复制后粘贴到 GitHub，可在提交前补充截图。</p>
		</div>
	</section>`;
	const edit = $('feedbackEdit');
	const preview = $('feedbackPreview');
	const report = $('fbReport');
	$('fbVersions').textContent = versions;
	$('fbVersion').checked = draft.version !== false;
	$('fbVersion').onchange = e => draft.version = e.target.checked;
	function choose(kind) {
		draft.kind = kind;
		const fields = draft[kind] ??= {};
		for (const button of edit.querySelectorAll('[data-kind]'))
			button.setAttribute('aria-pressed', button.dataset.kind === kind);
		for (const id of ['fbTitle', 'fbBody', 'fbDetail']) {
			$(id).value = fields[id] || '';
			$(id).oninput = (e) => {
				fields[id] = e.target.value;
				e.target.setCustomValidity('');
			};
		}
		$('fbPrompt').textContent = kind === '0' ? '操作步骤与实际结果' : '希望增加或改进什么';
		$('fbMore').textContent = kind === '0' ? '预期结果（选填）' : '使用场景（选填）';
	}
	for (const button of edit.querySelectorAll('[data-kind]'))
		button.onclick = () => choose(button.dataset.kind);
	choose(draft.kind || '0');
	$('fbGenerate').onclick = () => {
		for (const field of [$('fbTitle'), $('fbBody')]) {
			field.setCustomValidity(field.value.trim() ? '' : '请填写此项');
			if (!field.reportValidity())
				return;
		}
		const detail = $('fbDetail').value.trim();
		report.value = [
			`【${kinds[draft.kind]}】${$('fbTitle').value.trim()}`,
			`### ${$('fbPrompt').textContent}\n${$('fbBody').value.trim()}`,
			detail && `### ${$('fbMore').textContent.replace('（选填）', '')}\n${detail}`,
			$('fbVersion').checked && versions,
		].filter(Boolean).join('\n\n');
		edit.hidden = true;
		preview.hidden = false;
		report.focus();
	};
	$('fbBack').onclick = () => {
		preview.hidden = true;
		edit.hidden = false;
		$('fbTitle').focus();
	};
	$('fbCopy').onclick = async () => {
		report.focus();
		report.select();
		try {
			await navigator.clipboard.writeText(report.value);
			$('fbStatus').textContent = '已复制。可在 GitHub 中粘贴、附图后提交。';
		}
		catch {
			if ($('fbStatus'))
				$('fbStatus').textContent = `已选中全文，按 ${isMac ? '⌘C' : 'Ctrl+C'} 复制。`;
		}
	};
	// 只打开空白问题表单，避免反馈内容出现在网址或浏览历史中。
	$('fbIssue').href = issuePage;
	$('fbIssue').onclick = (e) => {
		if (editor?.sys_Window?.open) {
			try {
				editor.sys_Window.open(issuePage, '_blank');
				e.preventDefault();
			}
			catch { /* 改用普通链接。 */ }
		}
	};
}
