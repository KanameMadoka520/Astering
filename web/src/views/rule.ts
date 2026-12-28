export type Rule = { q: string; expression: string; includeNulls: boolean }

export function readRule(params: URLSearchParams): Rule {
	const expression = params.get('filter')?.trim() || ''
	return {
		q: (params.get('q') ?? params.get('s') ?? '').trim().slice(0, 250),
		expression,
		includeNulls: !!expression && ['true', '1'].includes(params.get('filter_include_nulls') || ''),
	}
}

export function writeRule(params: URLSearchParams, rule?: Rule) {
	for (const key of ['q', 's', 'filter', 'filter_include_nulls']) params.delete(key)
	if (rule?.q) params.set('q', rule.q)
	if (rule?.expression) {
		params.set('filter', rule.expression)
		if (rule.includeNulls) params.set('filter_include_nulls', 'true')
	}
}
