// 帮助示例只使用虚构的标识符和部分返回字段，禁止引用实际文档。
const workspaceId = 'demo-window';
const target = { projectId: 'demo-project', documentId: 'demo-pcb', workspaceId, sheetId: 'main' };
const requestId = 'draw-01';
const previewId = 'demo-preview';
const recoveryId = 'demo-recovery';
const targetParam = '原样传回 getContext 或 getSketch 的 target，含 projectId、documentId、workspaceId、sheetId';
const newRequest = '新请求编号，1 至 80 个英文字母、数字、点、下划线或连字符';
const previewParam = '本窗口当前候选的 previewId，由 preview 返回';

export const methodHelp = {
	getCapabilities: {
		title: '读取已授权的操作、变换参数 operationParameters、单位与协议版本',
		params: {
			help: '可选字符串，单个方法名或已授权的操作名，如 getStatus 或 slot，按需读取 detail',
		},
		returns: '返回 protocol、extensionUuid、workspaceId、permissions、methods、operations、layers、units 和 limits。methods 列出已注册接口，实际权限看 permissions。默认附 operationParameters，传 help 时改为单项 detail。',
		example: {
			input: {},
			output: { ok: true, protocol: 1, workspaceId, permissions: { scope: 'board', preview: true, autoApply: false, place: true } },
		},
	},
	getContext: {
		title: '确认目标 PCB、草图页和当前版本',
		params: {},
		returns: '核对 document、sheet、target、revision 和 busy。仅在已授权且有可恢复备份时返回 recoveryId。',
		example: {
			input: { workspaceId },
			output: { ok: true, document: '示例板', sheet: '草图 1', target, revision: 3, busy: false },
		},
	},
	getSketch: {
		title: '读取授权范围内的草图快照',
		params: { target: targetParam },
		returns: '返回 target、revision、unit、entities 和 selected。已有单层禁止区域若标为 keepout，以只读字段 pcbLayerId 为准。新建 keepout 为多层。constraints 与 contours 按权限和范围提供。板框或全部范围且允许尺寸关系时，featureCandidates 为待重建特征，features 为已建立特征。至少 3 个同尺寸直槽可识别为圆周阵列 slotCircular 或单排等距阵列 slotLinear。可编辑字段以各自的 params 为准。读取草图不会重新导入 PCB。',
		example: {
			input: { target },
			output: { ok: true, target, revision: 3, unit: 'mm', entities: [], selected: [], contours: [] },
		},
	},
	preview: {
		title: '在副本上试算操作，保留原草图和 PCB',
		params: {
			requestId: newRequest,
			target: targetParam,
			baseRevision: '整数，取本次 getSketch 返回的 revision',
			unit: '固定为 mm，X 向右、Y 向上，角度用度',
			operations: '1 至 64 个对象，每项用 op 指定授权操作名。rotate、scale 需 entityIds 和 center，分别传 angle 或 factor，可选 copies 和 keepRelations。用 getCapabilities({help: 操作名}) 查参数',
		},
		returns: 'previewed 返回 previewId、added、changed、removed 和 affectedSheetCount。rebuildFeatures 与 setFeature 应单独组批，核对 featureChanges 及新编号。单窗口保留一个候选，有效期 5 分钟。失败时按 code、path、step 和 hint 定位。',
		example: {
			input: { requestId, target, baseRevision: 3, unit: 'mm', operations: [{ op: 'circle', x: 20, y: 20, diameter: 30 }] },
			output: { ok: true, requestId, previewId, status: 'previewed', added: ['e2'], changed: [], removed: [], affectedSheetCount: 0 },
		},
	},
	getPreview: {
		title: '核对候选几何及轮廓，不应用修改',
		params: { previewId: previewParam },
		returns: '返回修改摘要、sketch 和 outlineSvg。仅选区或没有轮廓时 outlineSvg 为 null。只需预览时在此停止。',
		example: {
			input: { workspaceId, previewId },
			output: { ok: true, requestId, previewId, status: 'previewed', sketch: { unit: 'mm', entities: [{ id: 'e2', kind: 'circle', layer: 'board', radius: 15, points: [{ id: 'p1', x: 20, y: 20 }] }] } },
		},
	},
	requestReview: {
		title: '提交候选草图。permissions.autoApply 开启时立即应用，否则等待用户审阅。不会写入 PCB',
		params: { previewId: previewParam },
		returns: '自动应用返回 accepted，人工审阅返回 awaitingReview，等待用户决定。用 getStatus 核对结果。placementBlock 或 placementIssue 表示放置受阻。',
		example: {
			input: { workspaceId, previewId },
			output: { ok: true, requestId, previewId, status: 'awaitingReview' },
		},
	},
	getStatus: {
		title: '按原请求编号查询进度、保存状态和放置资格',
		params: { requestId: '试算或恢复时使用的请求编号，放置沿用试算编号。写入超时先查询，勿重复提交' },
		returns: 'ok 表示查询成功。检查 status，accepted 后核对 target、acceptedRevision、saved、canPlace。rejected 或 expired 时停止，failed 时检查 code、pcbState。',
		example: {
			input: { workspaceId, requestId },
			output: { ok: true, requestId, previewId, status: 'accepted', target, acceptedRevision: 4, saved: true, canPlace: true },
		},
	},
	placePCB: {
		title: '按授权将整张已接受的草图写入 PCB，可能替换现有板框',
		params: {
			requestId: '沿用原试算编号。须有 place 权限，getStatus 为 accepted 且 saved、canPlace 均为 true',
			previewId: previewParam,
			target: '使用 getStatus 接受后的 target，确认仍与 getContext 一致',
			baseRevision: '整数，使用 getStatus 的 acceptedRevision，须与当前 revision 一致',
		},
		returns: 'placed 返回 total、holes、updated 和 viewWarning。草图撤销无法撤销 PCB 写入。结果不明时用原编号查 getStatus。',
		example: {
			input: { requestId, previewId, target, baseRevision: 4 },
			output: { ok: true, requestId, previewId, status: 'placed', total: 1, holes: 0, updated: 0, canPlace: false },
		},
	},
	restorePCB: {
		title: '直接恢复本窗口的初始 PCB 板框及关联内槽，不恢复丝印等其他图层',
		params: {
			requestId: newRequest,
			recoveryId: '须有 restore 权限、草稿已保存且 recovery.canRestore 为 true，取最新 getContext 顶层的 recoveryId',
			target: targetParam,
			baseRevision: '整数，使用同一次 getContext 的 revision',
		},
		returns: '仅在用户明确要求恢复时调用。restored 返回 total、holes 和 viewWarning。结果不明时用恢复请求编号查 getStatus。',
		example: {
			input: { requestId: 'restore-01', recoveryId, target, baseRevision: 4 },
			output: { ok: true, requestId: 'restore-01', status: 'restored', total: 1, holes: 0 },
		},
	},
};

/** @param {keyof typeof methodHelp} name */
export function methodDetail(name) {
	const info = methodHelp[name];
	const params = { ...info.params, workspaceId: '多窗口时用此字段或 target.workspaceId 指定窗口，同时提供时须一致' };
	const required = name === 'getCapabilities' ? [] : Object.keys(info.params);
	const optional = Object.keys(params).filter(key => !required.includes(key));
	return { kind: 'method', name, ...info, params, required, optional };
}
