// 仅使用扩展内部消息总线。服务发现消息不携带草图或命令。
export const externalNamespace = 'boardSketcher_d6f3c56d';
export const transportTopic = `${externalNamespace}/v1/`;

export function transportId() {
	return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function attachTransport(api, workspaceId, isAvailable, dispatch) {
	const tasks = [];
	let closed = false;
	const close = () => {
		closed = true;
		for (const task of tasks.splice(0)) {
			try {
				task.cancel();
			}
			catch { /* 宿主可能已释放消息总线。 */ }
		}
	};
	try {
		const bus = api?.sys_MessageBus;
		if (!bus?.subscribe || !bus.publish || !workspaceId)
			return null;
		// 重新打开同一窗口时必须分配新的消息接收地址。
		const route = transportId();
		const reply = (id, data) => {
			if (!closed) {
				try {
					bus.publish(`${transportTopic}reply/${id}`, { route, ...data });
				}
				catch { /* 若接收窗口已关闭，调用方将等到超时。 */ }
			}
		};
		const available = async () => {
			try {
				return !closed && await isAvailable() && !closed;
			}
			catch { return false; }
		};
		tasks.push(bus.subscribe(`${transportTopic}discover`, async (probe) => {
			if (!probe?.id || closed || (probe.workspaceId && probe.workspaceId !== workspaceId))
				return;
			// 同步确认收到消息，避免文档检查耗时过长而漏掉另一个符合条件的窗口。
			// 这两种消息均不计入客户端活动。
			reply(probe.id, { pending: true });
			reply(probe.id, { workspaceId: await available() ? workspaceId : null });
		}));
		tasks.push(bus.subscribe(`${transportTopic}call/${route}`, async (request) => {
			if (!request?.id || closed || request.workspaceId !== workspaceId)
				return;
			if (!await available() || Date.now() > request.deadline) {
				reply(request.id, { result: { ok: false, code: 'TARGET_CHANGED', message: '请重新核对草图窗口和权限' } });
				return;
			}
			try {
				reply(request.id, { result: await dispatch(request.method, request.input) });
			}
			catch {
				reply(request.id, { result: { ok: false, code: 'REQUEST_FAILED', message: '草图请求失败，请核对操作状态' } });
			}
		}));
		return close;
	}
	catch {
		close();
		return null;
	}
}
