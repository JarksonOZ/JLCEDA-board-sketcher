const functions = { sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, ln: Math.log, log: Math.log10, sinh: Math.sinh, cosh: Math.cosh, floor: Math.floor, ceil: Math.ceil };
const equationToken = /(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|"[a-z_]\w*"|[a-z_]\w*|[+\-*/^()]/gi;

export function mapEquationNames(source, remap) {
	return source.replace(equationToken, token => /^"?[a-z_]/i.test(token)
		? remap(token.replaceAll('"', '').toLowerCase()) ?? token
		: token);
}

export function sketchExpression(source, variable, lookup) {
	const input = String(source).replace(/\s+/g, '').toLowerCase();
	if (!input || input.length > 300)
		throw new Error('请输入不超过 300 个字符的曲线公式');
	const tokens = input.match(equationToken) ?? [];
	if (tokens.join('') !== input)
		throw new Error('公式包含不支持的字符');
	let i = 0;
	const need = (ch) => {
		if (tokens[i++] !== ch)
			throw new Error(`公式中需要 ${ch}`);
	};
	function primary() {
		const token = tokens[i++];
		if (token === '(') {
			const item = sum();
			need(')');
			return item;
		}
		if (token && Number.isFinite(Number(token)))
			return () => Number(token);
		if (token && token === variable)
			return t => t;
		if (token === 'pi' || token === 'e')
			return () => token === 'pi' ? Math.PI : Math.E;
		if (Object.hasOwn(functions, token)) {
			need('(');
			const item = sum();
			need(')');
			return t => functions[token](item(t));
		}
		if (lookup && token && /^"?[a-z_][a-z0-9_]*"?$/.test(token)) {
			const name = token.replaceAll('"', '');
			return () => lookup(name);
		}
		throw new Error(`公式项无效或缺少运算符 ${token ?? ''}`);
	}
	function unary() {
		if (tokens[i] === '+' || tokens[i] === '-') {
			const sign = tokens[i++] === '+' ? 1 : -1;
			const item = unary();
			return t => sign * item(t);
		}
		const base = primary();
		if (tokens[i] !== '^')
			return base;
		i++;
		const exponent = unary();
		return t => base(t) ** exponent(t);
	}
	function multiply() {
		let item = unary();
		while (tokens[i] === '*' || tokens[i] === '/') {
			const op = tokens[i++];
			const a = item;
			const b = unary();
			item = op === '*' ? t => a(t) * b(t) : t => a(t) / b(t);
		}
		return item;
	}
	function sum() {
		let item = multiply();
		while (tokens[i] === '+' || tokens[i] === '-') {
			const op = tokens[i++];
			const a = item;
			const b = multiply();
			item = op === '+' ? t => a(t) + b(t) : t => a(t) - b(t);
		}
		return item;
	}
	const evaluate = sum();
	if (i !== tokens.length)
		throw new Error('公式缺少运算符或括号不匹配');
	return (t) => {
		const value = evaluate(t);
		if (!Number.isFinite(value) || Math.abs(value) > 1e7)
			throw new Error('公式在指定区间内无有限解');
		return value;
	};
}

export function curveDomain(start, end, lookup) {
	const a = sketchExpression(start, undefined, lookup)(0);
	const b = sketchExpression(end, undefined, lookup)(0);
	if (b <= a)
		throw new Error('区间终值须大于起值');
	return [a, b];
}

export function equationSymbols(d, readDimension = c => c.value) {
	const dimensions = new Map(d.constraints.filter(c => c.dimension && !c.reference && !c.dangling && !c.internal).map(c => [c.id.toLowerCase(), c]));
	const variables = new Map();
	for (const text of String(d.variables || '').split(/\r?\n/)) {
		if (!text.trim())
			continue;
		const split = text.indexOf('=');
		const name = text.slice(0, split).trim().toLowerCase();
		const formula = text.slice(split + 1).trim();
		if (split < 0 || !/^[a-z_]\w*$/.test(name) || !formula || variables.has(name) || dimensions.has(name) || ['pi', 'e', 't', 'x'].includes(name) || Object.hasOwn(functions, name))
			throw new Error('变量须按每行 名称=公式 定义，且名称唯一');
		variables.set(name, formula);
	}
	const visiting = new Set();
	function lookup(name) {
		if (visiting.has(name))
			throw new Error(`草图方程存在循环引用 ${name}`);
		if (!variables.has(name) && !dimensions.has(name))
			throw new Error(`未定义的草图变量或尺寸 ${name}`);
		visiting.add(name);
		try {
			return variables.has(name)
				? sketchExpression(variables.get(name), undefined, lookup)(0)
				: readDimension(dimensions.get(name), lookup);
		}
		finally {
			visiting.delete(name);
		}
	}
	return { lookup, variables, dimensions };
}
