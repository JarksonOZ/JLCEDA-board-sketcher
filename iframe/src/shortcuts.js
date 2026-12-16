// 命令 ID 独立于界面语言和工具栏显隐状态。
export const isMac = /Mac/i.test(globalThis.navigator?.platform || globalThis.navigator?.userAgent || '');
const primary = isMac ? 'Meta' : 'Ctrl';
export const defaultShortcuts = {
	select: 'V',
	line: 'L',
	rect: 'R',
	circle: 'C',
	arc: 'A',
	dim: 'D',
	text: 'T',
	fit: 'F',
	snapToggle: 'F3',
	fullscreen: 'F11',
	undo: `${primary}+Z`,
	redo: isMac ? 'Shift+Meta+Z' : 'Ctrl+Y',
	selectAll: `${primary}+A`,
	invertSelection: `${primary}+I`,
	copySelection: `${primary}+C`,
	cutSelection: `${primary}+X`,
	paste: `${primary}+V`,
	deleteSelection: isMac ? 'Backspace' : 'Delete',
};
export const viewActions = {
	fit: '适合窗口',
	snapToggle: '切换对象捕捉',
	fullscreen: '全屏草图',
	locateOrigin: '定位原点',
	grid: '切换网格',
	dimVis: '显示已创建的尺寸',
};
export const editActions = {
	undo: '撤销',
	redo: '重做',
	selectAll: '全选当前草图',
	invertSelection: '反选当前草图',
	copySelection: '复制到剪贴板',
	cutSelection: '剪切到剪贴板',
	paste: '粘贴',
	deleteSelection: '删除所选实体',
};
const fallbackKeys = isMac ? { Delete: 'deleteSelection' } : { 'Ctrl+Shift+Z': 'redo', 'Backspace': 'deleteSelection' };
const binding = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Delete|Backspace)$/;
const systemKeys = new Set(isMac ? ['Meta+Q', 'Meta+H', 'Meta+M', 'Meta+W'] : ['Alt+F4', 'Ctrl+Alt+Delete']);
const macLabels = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘', Delete: '⌦', Backspace: '⌫' };

export function shortcutLabel(key) {
	return isMac && key ? key.split('+').map(k => macLabels[k] || k).join('') : key;
}

export function keyChord(event) {
	if (event.isComposing || event.keyCode === 229 || (!isMac && (event.metaKey || event.getModifierState?.('AltGraph'))))
		return '';
	// 在 macOS 上按住 Option 可能将字母键变成符号键或组合字符的前导键。
	const key = event.key === 'Delete' || event.key === 'Backspace'
		? event.key
		: /^Digit\d$/.test(event.code)
			? event.code.slice(5)
			: isMac && event.altKey && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key.toUpperCase();
	if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Delete|Backspace)$/.test(key))
		return '';
	return [event.ctrlKey ? 'Ctrl' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', event.metaKey ? 'Meta' : '', key].filter(Boolean).join('+');
}

export function shortcutAction(keys, chord) {
	if (!chord)
		return;
	return fallbackKeys[chord] ?? Object.keys(keys).find(id => keys[id] === chord);
}

export function loadShortcuts(raw, commands) {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw))
		return { ...defaultShortcuts };
	const keys = {};
	for (const [id, key] of Object.entries(raw)) {
		if (![commands, viewActions, editActions].some(group => Object.hasOwn(group, id)))
			continue;
		if (typeof key === 'string' && binding.test(key) && (isMac || !key.includes('Meta+')) && !systemKeys.has(key) && !shortcutAction(keys, key))
			keys[id] = key;
	}
	return keys;
}

export function shortcutEditor(root, keys, cmds) {
	const names = { ...editActions, ...viewActions, ...Object.fromEntries(Object.entries(cmds).map(([id, c]) => [id, c.name])) };
	const common = ['select', 'dim', 'rotate', 'scale', 'line', 'arc', 'rect', 'circle', 'text', 'trim'];
	const groups = { 常用工具: common, 编辑操作: Object.keys(editActions), 视图与捕捉: Object.keys(viewActions) };
	for (const [id, cmd] of Object.entries(cmds)) {
		if (!common.includes(id))
			(groups[cmd.group] ??= []).push(id);
	}
	root.innerHTML = `<div class="shortcut-head"><div class="pref-line"><h3>键盘快捷键</h3>
		<input id="shortcutFilter" type="search" placeholder="搜索命令或按键" aria-label="搜索命令或按键" autocomplete="off"></div>
		<div id="shortcutNotice" role="status" aria-live="polite"></div></div>
		${Object.entries(groups).map(([group, ids]) => `<section><h4>${group}</h4><div class="shortcut-list">
			${ids.map(id => `<div class="key-row"><span>${names[id]}</span>
				<button type="button" data-shortcut="${id}" aria-label="录入${names[id]}快捷键"></button>
				<button type="button" data-clear-shortcut="${id}" aria-label="清除${names[id]}快捷键" title="清除快捷键">×</button>
			</div>`).join('')}</div></section>`).join('')}
		<div class="pref-hint" id="noShortcuts" hidden>没有匹配的命令</div>`;
	const filter = root.querySelector('#shortcutFilter');
	const notice = root.querySelector('#shortcutNotice');
	const buttons = [...root.querySelectorAll('[data-shortcut]')];
	let recording;
	function update(button) {
		const key = keys[button.dataset.shortcut];
		button.textContent = recording === button ? '请按键' : shortcutLabel(key) || '未设置';
		button.setAttribute('aria-pressed', String(recording === button));
		button.nextElementSibling.disabled = !key;
	}
	function record(button) {
		const old = recording;
		recording = button;
		if (old)
			update(old);
		if (button)
			update(button);
		notice.textContent = '';
	}
	filter.oninput = () => {
		const term = filter.value.trim().toLowerCase().replace(/cmd|command/, 'meta').replace('option', 'alt').replace('control', 'ctrl');
		for (const button of buttons) {
			const id = button.dataset.shortcut;
			button.parentElement.hidden = !`${names[id]} ${id} ${keys[id] || '未设置'} ${shortcutLabel(keys[id]) || ''}`.toLowerCase().includes(term);
		}
		for (const section of root.querySelectorAll('section'))
			section.hidden = !section.querySelector('.key-row:not([hidden])');
		root.querySelector('#noShortcuts').hidden = !!root.querySelector('section:not([hidden])');
	};
	for (const button of buttons) {
		const id = button.dataset.shortcut;
		update(button);
		button.onclick = () => {
			button.focus();
			record(button === recording ? null : button);
		};
		button.onblur = () => {
			if (button === recording)
				record(null);
		};
		button.nextElementSibling.onclick = () => {
			delete keys[id];
			record(null);
			update(button);
			button.focus();
		};
		button.onkeydown = (event) => {
			if (button !== recording || event.key === 'Tab')
				return;
			event.preventDefault();
			event.stopPropagation();
			if (event.repeat || ['Control', 'Meta', 'Shift', 'Alt'].includes(event.key))
				return;
			if (event.key === 'Escape')
				return record(null);
			const key = keyChord(event);
			const owner = shortcutAction(keys, key);
			if (owner && owner !== id) {
				notice.textContent = `${shortcutLabel(key)} 已用于「${names[owner]}」`;
				return;
			}
			if (!binding.test(key) || systemKeys.has(key) || fallbackKeys[key]) {
				notice.textContent = systemKeys.has(key) ? `${shortcutLabel(key)} 是系统保留键` : '请使用字母、数字、F1–F12 或其组合键';
				return;
			}
			keys[id] = key;
			record(null);
		};
	}
}
