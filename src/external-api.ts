import { methodDetail, methodHelp } from '../iframe/src/automation-methods.js';
import { externalNamespace, transportId, transportTopic } from '../iframe/src/automation-transport.js';

type Method = keyof typeof methodHelp;
const failure = (code: string, message: string) => ({ ok: false, code, message });

function routeRequest(bus: SYS_MessageBus, method: Method, args: unknown) {
	const invalid = failure('INVALID_PARAMETERS', '请提供一个有效的 JSON 请求对象');
	let input;
	try {
		const json = JSON.stringify(args, (_, value) => {
			if (typeof value === 'number' && !Number.isFinite(value))
				throw new TypeError('Invalid number');
			return value;
		});
		if (json.length > 1024 * 1024)
			return invalid;
		input = JSON.parse(json);
	}
	catch {
		return invalid;
	}
	if (!input || typeof input !== 'object' || Array.isArray(input))
		return invalid;
	const target = input.target?.workspaceId ?? input.workspaceId;
	if (target !== undefined && (typeof target !== 'string' || !target || (input.workspaceId && input.workspaceId !== target)))
		return invalid;

	return new Promise((resolve) => {
		const id = transportId();
		const candidates = new Map<string, string | null | undefined>();
		let selected: string | undefined;
		let collecting = true;
		let finished = false;
		let task: ISYS_MessageBusTask | undefined;
		let timer: ReturnType<typeof setTimeout>;
		const finish = (value: unknown) => {
			if (finished)
				return;
			finished = true;
			clearTimeout(timer);
			try {
				task?.cancel();
			}
			catch { /* 扩展可能正在卸载。 */ }
			resolve(value);
		};
		const unavailable = failure('NOT_READY', '请打开目标 PCB 的草图并启用外部调用');
		const deliver = () => {
			if (finished || selected || collecting || [...candidates.values()].includes(undefined))
				return;
			const ready = [...candidates].filter(([, workspace]) => workspace && (!target || target === workspace));
			if (!ready.length)
				return finish(target ? failure('TARGET_CHANGED', '目标草图已关闭、切换或停用') : unavailable);
			if (ready.length > 1)
				return finish({ ...failure('AMBIGUOUS_TARGET', '有多个草图窗口，请指定目标窗口'), workspaceIds: ready.map(([, workspace]) => workspace) });
			selected = ready[0][0];
			clearTimeout(timer);
			const wait = method === 'placePCB' || method === 'restorePCB' ? 45000 : 10000;
			timer = setTimeout(() => finish(failure('REQUEST_TIMEOUT', '未收到草图响应，请先查询状态，避免重复操作')), wait);
			try {
				bus.publish(`${transportTopic}call/${selected}`, { id, method, input, workspaceId: ready[0][1], deadline: Date.now() + wait });
			}
			catch {
				finish(failure('REQUEST_FAILED', '无法确认请求结果，请先核对操作状态'));
			}
		};
		try {
			task = bus.subscribe(`${transportTopic}reply/${id}`, (reply) => {
				if (finished || !reply?.route)
					return;
				if (selected) {
					if (reply.route === selected && typeof reply.result?.ok === 'boolean')
						finish(reply.result);
					return;
				}
				if (reply.pending && !candidates.has(reply.route))
					candidates.set(reply.route, undefined);
				else if (reply.workspaceId === null || typeof reply.workspaceId === 'string')
					candidates.set(reply.route, reply.workspaceId);
				deliver();
			});
			timer = setTimeout(() => {
				collecting = false;
				timer = setTimeout(() => finish(unavailable), 3000);
				deliver();
			}, 150);
			bus.publish(`${transportTopic}discover`, { id, workspaceId: target });
		}
		catch {
			finish(unavailable);
		}
	});
}

let registered = false;
let registering = false;

export async function registerExternalApis(api: EDA) {
	if (registered || registering)
		return;
	registering = true;
	const installed: Method[] = [];
	try {
		const registry = api.sys_ExternalApi;
		const bus = api.sys_MessageBus;
		if (!registry?.register || !registry.unregister || !bus?.subscribe || !bus.publish)
			return;
		// 宿主遇到重名接口时会调用最早注册的接口。
		// 如果命名空间已被占用，整组新命令都不注册。
		if (api.sys_Help?.help) {
			const overview = await api.sys_Help.help() as { external?: Record<string, unknown> };
			if (overview?.external?.[externalNamespace])
				return;
		}
		for (const method of Object.keys(methodHelp) as Method[]) {
			const info = methodDetail(method);
			const description = Object.entries(info.params)
				.map(([key, text]) => `${key}（${info.required.includes(key) ? '必填' : '可选'}）${text}`)
				.join('。');
			registry.register(externalNamespace, method, (input: unknown = {}) => routeRequest(bus, method, input), {
				title: info.title,
				description: '板框草图。先用 getCapabilities 核对权限，传 help 查询单个方法或操作。示例编号为虚构值，返回值仅列部分字段。',
				params: [{ name: 'input', type: 'object', required: info.required.length > 0, description }],
				returns: { type: 'Promise<object>', description: `${info.returns} 失败时检查 ok=false、code 和 message。` },
				example: `await external.${externalNamespace}.${method}(__CLI__.args)\n// input ${JSON.stringify(info.example.input)}\n// output ${JSON.stringify(info.example.output)}`,
			});
			installed.push(method);
		}
		registered = true;
	}
	catch {
		for (const method of installed) {
			try {
				api.sys_ExternalApi.unregister(externalNamespace, method);
			}
			catch { /* 卸载扩展时也会自动注销这些接口。 */ }
		}
	}
	finally {
		registering = false;
	}
}
