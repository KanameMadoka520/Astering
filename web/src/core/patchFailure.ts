// .81 reports failed JSON Patch tests as 422. Other 422s (e.g. validation
// and payload limits) cannot safely be retried as an overwrite.
export function patchConflict(status: number, problem: unknown): boolean {
	if (status === 409) return true
	if (status !== 422 || !problem || typeof problem !== 'object') return false
	const value = problem as { detail?: unknown; errors?: unknown }
	return (
		value.detail === 'Unable to apply patch' &&
		Array.isArray(value.errors) &&
		value.errors.some(
			(row) =>
				typeof row?.message === 'string' &&
				/^testing value \/(?:description|comment|updated|default_bucket_id|done_bucket_id) failed: test failed$/.test(
					row.message,
				),
		)
	)
}
