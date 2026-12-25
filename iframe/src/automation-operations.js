import { automationLimits, preservedFields, transformParameters } from './automation-geometry.js';

const layer = '可选，取 layers 中的键，默认 board，同批建页时继承新页图层';
const angle = '可选，默认 0°，从 +X 逆时针为正';
const preserve = `可选，保形条件数组，可用 ${preservedFields.join('、')}。cutoutCenters 同时核对孔槽位置和大小`;
const rectangle = { x: '左下角 X', y: '左下角 Y', width: '宽度', height: '高度', layer };
const center = { x: '圆心 X', y: '圆心 Y' };
const circle = { ...center, diameter: '直径' };
const parameters = {
	createSheet: { name: '不重复的草图名，1 至 60 字符，不能全空白或含换行、制表符', layer: '可选，新页默认输出层，取 layers 中的键，默认 board' },
	rectangle,
	roundedRectangle: { ...rectangle, radius: '圆角半径，须小于短边的一半' },
	circle: { ...circle, layer },
	circularCutout: circle,
	line: { x1: '起点 X', y1: '起点 Y', x2: '终点 X', y2: '终点 Y', layer },
	arc: { ...center, radius: '半径', start: '起始角，从 +X 逆时针为正', span: '有符号扫角，逆时针为正，0.000001° < 绝对值 < 360°', layer },
	polygon: { points: `按轮廓顺序给出 3 至 ${automationLimits.maxVertices} 个 [x,y]，末尾不重复首点`, layer },
	slot: { x: '首端圆心 X', y: '首端圆心 Y', length: '两端圆心距，等于槽总长减槽宽', width: '槽宽，即端圆直径', angle, layer },
	text: { x: '锚点 X', y: '锚点 Y', text: '1 至 256 字符，不能全为空白', height: '字高', angle, layer: '仅 silkTop、silkBottom、maskTop、maskBottom，默认 silkTop，同批建页时继承新页图层' },
	fillet: { edgeIds: `同一外框上 2 至 ${automationLimits.maxVertices} 条不重复的已有直线 ID，在相邻边之间倒圆角`, radius: '圆角半径', preserve },
	setDimension: { dimensionId: 'getSketch 中 editable 为 true 的尺寸 ID，每批只能修改一次', value: '长度用 mm，角度用度。除方向角外须为正，夹角不超过 180°，conicRho 小于 1', preserve },
	rebuildFeatures: { featureIds: 'getSketch.featureCandidates 中 1 至 64 个不重复 ID，仅批首一次。可随后 setFeature，不能混入其他操作' },
	setFeature: {
		featureId: 'getSketch.features 的 ID 或同批重建前的候选 ID，每个特征每批一次',
		values: '仅传 params 中需要改变的数值。长度 mm，角度 deg。直槽 width 为槽宽，length 为含端帽总长。slotCircular 的 cx、cy 为阵列中心，pitchDiameter 为节圆直径，angle 为起始角，slotAngle 为槽轴相对径向的偏角。slotLinear 的 cx、cy 为首槽中心，pitch 为中心距，angle 为排列方向，slotAngle 为槽轴相对 +X 的角度。普通直槽阵列 count 为 2 至 1000 的整数。原位绑定的孔槽阵列不可改数量。',
	},
};

export function operationParameters(access, operations) {
	const transforms = transformParameters(access);
	return Object.fromEntries(operations.map(name => [name, parameters[name] ?? transforms[name]]));
}

const outer = { op: 'rectangle', x: 0, y: 0, width: 80, height: 50 };
const arch = [
	{ op: 'line', x1: -20, y1: 0, x2: 20, y2: 0 },
	{ op: 'line', x1: 20, y1: 0, x2: 20, y2: 30 },
	{ op: 'arc', x: 0, y: 30, radius: 20, start: 0, span: 180 },
	{ op: 'line', x1: -20, y1: 30, x2: -20, y2: 0 },
];
const examples = {
	createSheet: ['新建草图页。只能放在批次首项，后面必须有绘制操作', [{ op: 'createSheet', name: '示例安装板', layer: 'board' }, outer]],
	rectangle: ['绘制轴对齐矩形', [outer]],
	roundedRectangle: ['绘制四角同半径的圆角矩形', [{ ...outer, op: 'roundedRectangle', radius: 3 }]],
	circle: ['绘制完整圆', [{ op: 'circle', x: 20, y: 20, diameter: 30 }]],
	circularCutout: ['在板框层添加圆形内轮廓，须位于外框内', [outer, { op: 'circularCutout', x: 40, y: 25, diameter: 3.2 }]],
	line: ['连接两个不同的端点，板框线段须组成闭合轮廓', arch],
	arc: ['按圆心、半径和扫角绘制圆弧，示例与直线闭合', arch],
	polygon: ['绘制自动闭合的多边形', [{ op: 'polygon', points: [[0, 0], [60, 0], [60, 30], [45, 45], [0, 45]] }]],
	slot: ['绘制两端为半圆的直槽，示例为总长 15 mm、宽 3 mm 的挖槽', [outer, { op: 'slot', x: 20, y: 25, length: 12, width: 3, layer: 'cutout' }]],
	text: ['在丝印或阻焊层添加文字', [{ op: 'text', x: 10, y: 8, text: 'J1', height: 1.5, layer: 'silkTop' }]],
	fillet: ['给已有外框倒圆角，自动保持外框范围及孔槽位置和大小', [{ op: 'fillet', edgeIds: ['e1', 'e2'], radius: 3 }]],
	setDimension: ['修改独立驱动尺寸并重新求解，示例修改直径', [{ op: 'setDimension', dimensionId: 'c1', value: 4 }]],
	rebuildFeatures: ['将识别的板框特征重建成可编辑参数，先核对 featureChanges', [{ op: 'rebuildFeatures', featureIds: ['fillet-e9'] }]],
	setFeature: ['修改已建立的特征，或在同批重建后修改', [{ op: 'setFeature', featureId: 'fillet-e9', values: { radius: 4 } }]],
	rotate: ['绕基点旋转已有实体', [{ op: 'rotate', entityIds: ['e1'], center: { x: 0, y: 0 }, angle: 90 }]],
	scale: ['以基点为中心等比缩放已有实体', [{ op: 'scale', entityIds: ['e1'], center: { x: 0, y: 0 }, factor: 1.25 }]],
};

export function operationDetail(name, access) {
	const [title, example] = examples[name];
	const fields = parameters[name] ?? transformParameters(access)[name];
	const params = { op: name, ...fields };
	if (name !== 'createSheet')
		params.id = '批内唯一别名，1 至 64 位，英文字母开头，仅用字母、数字、下划线或连字符。不能代替已有实体 ID';
	const optional = Object.keys(params).filter(key => ['id', 'layer', 'preserve', 'copies', 'keepRelations'].includes(key) || (key === 'angle' && name !== 'rotate'));
	const required = Object.keys(params).filter(key => !optional.includes(key));
	const usage = '示例为 preview.operations 数组。已有外框时不要重复添加示例外框，用 getSketch 的实际 ID 替换示例编号。长度用 mm，角度用度，数值绝对值不超过 10000，半径、直径、宽、高及槽中心距须大于 0.000001 mm。';
	return { kind: 'operation', name, title, params, required, optional, usage, example };
}
