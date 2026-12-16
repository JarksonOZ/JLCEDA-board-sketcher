import { registerExternalApis } from './external-api';

let menuRegistered = false;
let menuPending = false;

// 右键菜单接口是宿主后续新增的功能，这里直接声明所需类型。
// 宿主类型声明中的枚举在运行时没有对应的值。
interface RightClickMenuApi {
	insertMenuItem: (target: string, item: unknown, position: unknown) => Promise<boolean>;
}

export async function activate(): Promise<void> {
	void registerExternalApis(eda);
	if (menuRegistered || menuPending)
		return;
	menuPending = true;
	// 在 PCB 画布的右键菜单中添加板框草图入口。
	// 不支持右键菜单接口的客户端仍可通过 extension.json 配置的顶部菜单打开草图。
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
		// 右键菜单注册失败时，仍可通过顶部菜单打开草图。
	}
	finally {
		menuPending = false;
	}
}

export async function openBoardSketcher(): Promise<void> {
	void registerExternalApis(eda);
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
		// 部分旧版客户端提供了视口接口，但调用时会报错。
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
