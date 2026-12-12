let menuRegistered = false;
let menuPending = false;

// The right-click menu API is newer than the rest of the host surface, so it is described
// locally instead of relying on the ambient enum (which has no runtime value).
interface RightClickMenuApi {
	insertMenuItem: (target: string, item: unknown, position: unknown) => Promise<boolean>;
}

export async function activate(): Promise<void> {
	if (menuRegistered || menuPending)
		return;
	menuPending = true;
	// Board outlines are edited on the PCB canvas, so the entry point belongs on its
	// right-click menu. Hosts without the menu API keep the header menu from extension.json.
	try {
		const menu = (eda as unknown as { pcb_RightClickMenu?: RightClickMenuApi }).pcb_RightClickMenu;
		menuRegistered = await menu?.insertMenuItem(
			'canvasBlank',
			{
				id: 'board-sketcher-open',
				title: '板框草图',
				action: { type: 'extensionCommand', registerFn: 'openBoardSketcher' },
			},
			{ mode: 'end' },
		) === true;
	}
	catch {
		// Nothing to recover from: the header menu entry still opens the sketcher.
	}
	finally {
		menuPending = false;
	}
}

export async function openBoardSketcher(): Promise<void> {
	const document = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (!document || document.documentType !== 3) {
		eda.sys_Dialog.showInformationMessage('请先打开 PCB 文档', '板框草图');
		return;
	}

	let width = 1180;
	let height = 760;
	try {
		const viewport = await eda.sys_Window?.getViewportSize?.();
		if (viewport?.width > 16 && viewport?.height > 48) {
			width = Math.min(width, viewport.width - 16);
			height = Math.min(height, viewport.height - 48);
		}
	}
	catch {
		// Some earlier clients expose the viewport API but cannot execute it.
	}
	try {
		const opened = await eda.sys_IFrame.openIFrame('/iframe/index.html', width, height, 'board-sketcher', {
			title: '板框草图',
			maximizeButton: false,
			minimizeButton: true,
			grayscaleMask: false,
		});
		if (opened === false)
			eda.sys_Dialog.showInformationMessage('未能打开草图窗口，请检查是否已有窗口最小化。', '板框草图');
	}
	catch {
		eda.sys_Dialog.showInformationMessage('打开草图失败，请检查扩展安装及 EDA 版本。', '板框草图');
	}
}
