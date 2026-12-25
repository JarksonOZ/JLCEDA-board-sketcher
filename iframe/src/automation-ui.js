import { layers } from './pcb-layers.js';
import { boardComparison } from './placement-summary.js';
import { fieldLabel, fieldUnit } from './reconstruction.js';
import { sheetName } from './sheets.js';

const $ = id => document.getElementById(id);

export const defaultAccess = () => ({ enabled: false, scope: 'board', dimensions: true, preview: false, autoApply: false, place: false, restore: false });

export function showConnection(active, available, lastSeen) {
	const label = active ? '已连接' : '未连接';
	const header = $('externalStatus');
	header.title = `外部 AI · ${label}${lastSeen ? ` · 最近调用 ${lastSeen}` : ''}`;
	header.setAttribute('aria-label', header.title);
	header.firstElementChild.classList.toggle('connected', active);
	if (!$('aiState'))
		return;
	$('aiLight').classList.toggle('connected', active);
	$('aiState').textContent = available ? label : '当前环境不可用';
	$('aiActivity').textContent = lastSeen || '—';
}

export function accessPanel(body, draft, session) {
	body.innerHTML = `<div id="automation">
		<div class="pref-line"><h2>外部 AI</h2>
			<span class="ai-state"><span class="connection-light" id="aiLight"></span><span id="aiState" role="status"></span></span>
		</div>
		<div class="ai-toggle"><label for="aiEnabled">允许本窗口接受外部调用</label>
			<button type="button" id="aiEnabled" role="switch" aria-label="允许本窗口接受外部调用"></button>
		</div>
		<dl class="ai-data">
			<dt>连接方式</dt><dd>嘉立创 EDA MCP · stdio</dd>
			<dt>接口名称</dt><dd id="aiInterface"></dd>
			<dt>当前目标</dt><dd id="aiTarget"></dd>
			<dt>窗口编号</dt><dd id="aiWindow"></dd>
			<dt>最近调用</dt><dd id="aiActivity"></dd>
		</dl>
		<hr><h3>访问权限</h3>
		<div class="ai-data">
			<label for="aiScope">几何范围</label>
			<select id="aiScope">
				<option value="board">当前草图的板框与内槽</option>
				<option value="selection">仅选中实体</option>
				<option value="all">当前草图的全部图层</option>
			</select>
			<span>允许操作</span>
			<div>
				<label class="pref-check"><input id="aiDims" type="checkbox">读取相关尺寸和几何约束</label>
				<label class="pref-check"><input id="aiReview" type="checkbox">提交修改预览</label>
				<label class="pref-check"><input id="aiAutoApply" type="checkbox">自动应用草图修改</label>
				<label class="pref-check"><input id="aiPlace" type="checkbox">允许自动放置到 PCB</label>
				<label class="pref-check"><input id="aiRestore" type="checkbox">允许恢复初始板框</label>
			</div>
		</div>
	</div>`;
	$('aiInterface').textContent = `external.${session.namespace}`;
	$('aiTarget').textContent = `${$('documentName').textContent} / ${$('sheetPickerName').textContent}`;
	$('aiWindow').textContent = session.workspaceId;
	$('aiEnabled').disabled = !session.available;
	const controls = { aiDims: 'dimensions', aiReview: 'preview', aiAutoApply: 'autoApply', aiPlace: 'place', aiRestore: 'restore' };
	function update() {
		$('aiEnabled').setAttribute('aria-checked', draft.enabled);
		$('aiScope').value = draft.scope;
		$('aiScope').disabled = !draft.enabled;
		for (const [id, key] of Object.entries(controls)) {
			$(id).disabled = !draft.enabled || (['autoApply', 'place'].includes(key) && !draft.preview) || (['place', 'restore'].includes(key) && draft.scope === 'selection');
			$(id).checked = draft[key];
		}
	}
	$('aiEnabled').onclick = () => {
		draft.enabled = !draft.enabled;
		if (!draft.enabled) {
			draft.autoApply = false;
			draft.place = false;
			draft.restore = false;
		}
		update();
	};
	$('aiScope').onchange = (e) => {
		draft.scope = e.target.value;
		draft.autoApply = false;
		draft.place = false;
		draft.restore = false;
		update();
	};
	for (const [id, key] of Object.entries(controls)) {
		$(id).onchange = (e) => {
			draft[key] = e.target.checked;
			if (!draft.preview) {
				draft.autoApply = false;
				draft.place = false;
			}
			update();
		};
	}
	update();
	session.refresh();
}

// 文档和外部调用提供的所有值都按纯文本插入。
export function reviewAutomation(item, decide) {
	const dialog = document.createElement('dialog');
	dialog.id = 'aiReviewDialog';
	dialog.setAttribute('aria-label', '审阅草图修改');
	dialog.innerHTML = `<header class="modal-head"><h2>审阅草图修改</h2></header>
		<section><dl class="ai-data"></dl></section>
		<footer class="modal-foot"><button class="standard" id="rejectAi">拒绝</button><button class="confirm" id="acceptAi">应用到草图</button></footer>`;
	const { candidate, summary } = item;
	const list = dialog.querySelector('dl');
	const row = (label, value) => {
		const dt = document.createElement('dt');
		const dd = document.createElement('dd');
		dt.textContent = label;
		dd.textContent = value;
		list.append(dt, dd);
	};
	row(summary.createdSheet ? '新建草图' : '目标草图', sheetName(candidate));
	row('修改数量', `新增 ${summary.added.length} · 修改 ${summary.changed.length} · 移除 ${summary.removed.length}`);
	for (const f of summary.featureChanges || []) {
		const label = { circular: '圆周阵列', linear: '线性阵列', slotCircular: '直槽圆周阵列', slotLinear: '直槽线性阵列', equal: '同径孔组', fillet: '圆角', slot: '直槽', arcslot: '圆弧槽', symmetry: '对称' }[f.kind];
		const fields = Object.entries(f.after).filter(([key, value]) => Math.abs(value - f.before[key]) > 0.000005);
		const text = fields.map(([key, value]) => `${fieldLabel(f, key)} ${+f.before[key].toFixed(5)} → ${+value.toFixed(5)} ${fieldUnit(key)}`.trimEnd()).join('，');
		row((f.rebuilt ? '重建' : '修改') + label, text || '保持原有几何');
	}
	for (const t of summary.transforms || []) {
		const value = t.op === 'rotate' ? `${t.angle}°` : `${t.factor} 倍`;
		const mode = t.copies ? `复制 ${t.copies} 份` : t.keepRelations ? '保留关系' : '解除外部关系';
		row(t.op === 'rotate' ? '旋转' : '缩放', `${t.count} 个 · ${value} · ${mode}`);
	}
	for (const d of summary.dimensions || [])
		row(`尺寸 ${d.id}`, `${+d.before.toFixed(5)} → ${+d.after.toFixed(5)} ${d.unit}`);
	row('输出图层', [...new Set(Object.values(candidate.entities).filter(e => !e.construction).map(e => layers[e.layer || 'board']))].join('、'));
	if (summary.affectedSheets.length)
		row('关联更新', summary.affectedSheets.join('、'));
	if (summary.bounds) {
		const b = summary.bounds;
		row('外框尺寸', `${+(b.maxX - b.minX).toFixed(5)} × ${+(b.maxY - b.minY).toFixed(5)} mm`);
	}
	if (item.proposal?.updates?.length)
		row('原位更新', `${item.proposal.updates.length} 个 · ${[...new Set(item.proposal.updates.map(e => layers[e.layer]))].join('、')}`);
	if (item.proposal)
		row('PCB 放置', '已允许本次草图直接放置');
	else if (item.block)
		row('PCB 放置', item.block);
	const pcb = item.proposal && item.proposal.before !== undefined;
	const before = pcb ? item.proposal.before : item.before;
	const after = pcb ? item.proposal.artworkOnly ? before : [...item.after, ...(item.proposal.retained || [])] : item.after;
	dialog.querySelector('section').prepend(boardComparison(before, after, pcb ? ['当前 PCB', '放置后'] : ['修改前', '修改后'], item.proposal?.editPreview));
	let deciding = false;
	async function select(accept) {
		if (deciding)
			return;
		deciding = true;
		await decide(accept);
		dialog.close();
		dialog.remove();
	}
	dialog.oncancel = (event) => {
		event.preventDefault();
		void select(false);
	};
	document.body.append(dialog);
	$('acceptAi').onclick = () => select(true);
	$('rejectAi').onclick = () => select(false);
	dialog.showModal();
	return () => dialog.remove();
}
