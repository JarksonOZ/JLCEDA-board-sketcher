// Early Pro clients can open an IFrame at a given size but cannot resize one already on screen.
function legacyViewport(api, host, capture, restore, setBusy) {
	const expanded = document.documentElement.dataset.expanded === 'true';
	const myId = expanded ? 'board-sketcher-full' : 'board-sketcher';
	const targetId = expanded ? 'board-sketcher' : 'board-sketcher-full';
	const read = () => api.sys_Storage.getExtensionUserConfig(host.layoutKey);
	const write = async (value) => {
		if (await api.sys_Storage.setExtensionUserConfig(host.layoutKey, value) === false)
			throw new Error('EDA 无法交接草图窗口');
	};
	let normal = { width: 1180, height: 760 };
	async function receive() {
		const data = read();
		if (data?.target !== myId || !data.state || Date.now() - data.created > 20000 || data.revision !== host.revision)
			return;
		restore(data.state);
		normal = data.normal;
		await write({ serial: data.serial, ready: true });
		const deadline = Date.now() + 2000;
		while (read()?.serial === data.serial && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
	}
	async function switchWindow() {
		setBusy(true);
		const serial = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
		let opened = false;
		try {
			const snapshot = capture();
			await host.save(snapshot.sketch);
			if (!expanded)
				normal = { width: innerWidth, height: innerHeight };
			await write({ target: targetId, created: Date.now(), revision: host.revision, normal, state: snapshot.editor, serial });
			let viewport;
			if (!expanded && typeof api.sys_Window?.getViewportSize === 'function')
				viewport = await api.sys_Window.getViewportSize();
			const width = expanded ? normal.width : Math.max(viewport?.width || 0, window.outerWidth || 0, screen.availWidth, innerWidth);
			const height = expanded ? normal.height : Math.max(viewport?.height || 0, window.outerHeight || 0, screen.availHeight, innerHeight);
			opened = await api.sys_IFrame.openIFrame(expanded ? '/iframe/index.html' : '/iframe/expanded.html', width, height, targetId, { title: '板框草图', maximizeButton: false, minimizeButton: true, grayscaleMask: false });
			if (!opened)
				throw new Error('EDA 未打开目标窗口');
			const deadline = Date.now() + 12000;
			while (Date.now() < deadline) {
				const receipt = read();
				if (receipt?.serial === serial && receipt.ready) {
					await write(null);
					if (!await api.sys_IFrame.closeIFrame(myId))
						throw new Error('目标窗口已打开，请关闭原草图窗口');
					return;
				}
				await new Promise(resolve => setTimeout(resolve, 100));
			}
			if (opened)
				await api.sys_IFrame.closeIFrame(targetId);
			throw new Error('目标窗口未能载入，已保留当前草图');
		}
		finally {
			if (read()?.serial === serial)
				await write(null);
			setBusy(false);
		}
	}
	if (expanded) {
		const probe = document.createElement('div');
		probe.setAttribute('aria-hidden', 'true');
		probe.style.cssText = 'position:fixed;inset:0;pointer-events:none;visibility:hidden';
		document.body.append(probe);
		const app = document.getElementById('app');
		const observe = () => new IntersectionObserver(([entry]) => {
			const r = entry.intersectionRect;
			if (r.width > 0 && r.height > 0)
				Object.assign(app.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px`, right: 'auto', bottom: 'auto' });
		}, { threshold: Array.from({ length: 101 }, (_, i) => i / 100) });
		// Refreshing the observer also detects a small resize within one threshold interval.
		let io = observe();
		io.observe(probe);
		const timer = setInterval(() => {
			io.disconnect();
			io = observe();
			io.observe(probe);
		}, 400);
		window.addEventListener('pagehide', () => {
			clearInterval(timer);
			io.disconnect();
		}, { once: true });
	}
	return { expanded, receive, switchWindow };
}

function bindFullscreen(button, api, report, legacy) {
	let mode = '';
	let ownFrame = null;
	let restoreFrame = null;
	let oldSize = null;
	let previousFocus = null;
	let busy = false;
	let follow = null;
	let fitting = false;
	let lastSize = '';
	function frame() {
		try {
			return window.frameElement;
		}
		catch {
			return null;
		}
	}
	function status(next) {
		mode = next;
		button.setAttribute('aria-pressed', String(!!mode));
		button.title = mode ? '退出全屏 (F11 / Esc)' : '全屏草图 (F11)';
		button.setAttribute('aria-label', mode ? '退出全屏' : '全屏草图');
		document.documentElement.dataset.fullscreen = mode;
	}
	const tick = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	async function fitHost() {
		if (fitting)
			return;
		fitting = true;
		try {
			const viewport = await api.sys_Window.getViewportSize();
			if (!viewport?.width || !viewport?.height)
				throw new Error('EDA 未返回编辑区尺寸');
			const size = `${viewport.width}x${viewport.height}`;
			if (lastSize === size)
				return;
			const resize = height => api.sys_IFrame.modifyIFrame('board-sketcher', { x: 0, y: 0, width: viewport.width, height });
			if (!await resize(viewport.height))
				throw new Error('EDA 未调整草图窗口大小');
			await tick();
			const rect = await new Promise((resolve) => {
				const io = new IntersectionObserver(([entry]) => {
					io.disconnect();
					resolve(entry.intersectionRect);
				});
				io.observe(document.getElementById('app'));
			});
			// The host title bar is outside the IFrame. Measure the visible content in CSS pixels.
			if (rect.height > 0 && Math.abs(rect.height - viewport.height) > 1 && rect.height < viewport.height) {
				if (!await resize(Math.ceil(rect.height)))
					throw new Error('EDA 未调整草图窗口高度');
			}
			lastSize = size;
		}
		finally { fitting = false; }
	}
	function exitLocal() {
		status('');
		previousFocus?.focus?.({ preventScroll: true });
	}
	async function exit() {
		if (mode === 'legacy') {
			await legacy.switchWindow();
			return;
		}
		if (mode === 'browser') {
			const doc = ownFrame?.ownerDocument ?? document;
			if (doc.fullscreenElement)
				await doc.exitFullscreen();
		}
		else if (mode === 'frame') {
			restoreFrame();
		}
		else if (mode === 'host') {
			clearInterval(follow);
			follow = null;
			if (!await api.sys_IFrame.modifyIFrame('board-sketcher', oldSize))
				throw new Error('EDA 未还原草图窗口');
		}
		exitLocal();
	}
	async function toggle() {
		if (busy)
			return;
		busy = true;
		try {
			if (mode) {
				await exit();
				return;
			}
			previousFocus = document.activeElement;
			const f = frame();
			ownFrame = null;
			// Request fullscreen on a plugin-owned element while the click/key still has user activation.
			const target = document.fullscreenEnabled ? document.documentElement : f?.ownerDocument.fullscreenEnabled ? f : null;
			if (target?.requestFullscreen) {
				try {
					await target.requestFullscreen();
					ownFrame = target === f ? f : null;
					const doc = target.ownerDocument;
					doc.addEventListener('fullscreenchange', function onChange() {
						if (doc.fullscreenElement === target)
							return;
						doc.removeEventListener('fullscreenchange', onChange);
						if (mode === 'browser')
							exitLocal();
					});
					status('browser');
					return;
				}
				catch { /* The embedding document can disallow browser fullscreen. */ }
			}
			if (f?.showPopover && !f.hasAttribute('popover')) {
				const style = f.getAttribute('style');
				const restore = () => {
					if (f.matches(':popover-open'))
						f.hidePopover();
					f.removeAttribute('popover');
					if (style === null)
						f.removeAttribute('style');
					else f.setAttribute('style', style);
				};
				try {
					f.setAttribute('popover', 'manual');
					for (const [k, v] of Object.entries({ 'position': 'fixed', 'inset': '0', 'margin': '0', 'padding': '0', 'border': '0', 'width': '100vw', 'height': '100dvh', 'max-width': 'none', 'max-height': 'none', 'box-sizing': 'border-box', 'transform': 'none' })) f.style.setProperty(k, v, 'important');
					f.showPopover();
					restoreFrame = restore;
					status('frame');
					window.focus();
					return;
				}
				catch { restore(); }
			}
			if (typeof api?.sys_IFrame?.modifyIFrame === 'function' && typeof api?.sys_Window?.getViewportSize === 'function') {
				const view = await api.sys_Window.getViewportSize();
				const rect = f?.getBoundingClientRect();
				oldSize = { width: innerWidth, height: innerHeight, x: Math.max(0, Math.round(rect?.left ?? (view.width - innerWidth) / 2)), y: Math.max(0, Math.round((view.height - innerHeight) / 2)) };
				lastSize = '';
				await fitHost();
				status('host');
				follow = setInterval(() => {
					if (mode === 'host')
						fitHost().catch(report);
				}, 650);
				return;
			}
			if (legacy && typeof api?.sys_IFrame?.openIFrame === 'function') {
				await legacy.switchWindow();
				return;
			}
			throw new Error('当前窗口未开放全屏功能');
		}
		catch (e) { report(e); }
		finally { busy = false; }
	}
	if (legacy?.expanded)
		status('legacy');
	button.onclick = toggle;
	window.addEventListener('keydown', (e) => {
		if (e.key === 'F11' || (e.key === 'Escape' && mode && !document.querySelector('dialog[open]'))) {
			e.preventDefault();
			e.stopImmediatePropagation();
			if (!e.repeat)
				void toggle();
		}
	}, true);
	window.addEventListener('pagehide', () => {
		clearInterval(follow);
		if (mode === 'frame')
			restoreFrame();
	});
}

export { bindFullscreen, legacyViewport };
