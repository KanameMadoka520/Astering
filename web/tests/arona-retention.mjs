import { registerHooks } from 'node:module'

// Run the existing journey verbatim, substituting only its measurement seam.
const driver = new URL('./arona-lifecycle.mjs', import.meta.url).href
const probe = new URL('./arona-retention-metrics.mjs', import.meta.url).href
const hooks = registerHooks({
	resolve(specifier, context, next) {
		if (specifier === './arona-lifecycle-metrics.mjs' && context.parentURL === driver)
			return next(probe, context)
		return next(specifier, context)
	},
})
try {
	await import(driver)
} finally {
	hooks.deregister()
}
