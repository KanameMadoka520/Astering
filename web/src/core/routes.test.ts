import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { providerReturn, readEntry } from '../access/entry'
import { invitation } from '../guest/invitation'
import { route } from './navigation.svelte'
import { allowed, canonical, projectEntry } from './projectEntry'

const url = (path: string) => new URL(path, 'https://routes.example.test')
const examples = new Map([
	['/lists:pathMatch(.*)*', '/lists/12/76?task=4'],
	['/:pathMatch(.*)*', '/not/a/route'],
	['/:pathMatch(.*)', '/not-a-route'],
	['/auth/openid/:provider', '/auth/openid/provider?state=synthetic&code=synthetic'],
	[
		'/oauth/authorize',
		'/oauth/authorize?response_type=code&client_id=synthetic&redirect_uri=astering-cli%3A%2F%2Fcallback&code_challenge_method=S256&code_challenge=' +
			'z'.repeat(43),
	],
	['/password-reset', '/password-reset#userPasswordReset=abcdefghijklmnop'],
	['/automations/:automationId?', '/automations/00000000-0000-4000-8000-000000000001'],
	['/share/:share/auth', '/share/synthetic/auth'],
	['/p/:slug', '/p/example'],
	['/migrate/:service', '/migrate/trello'],
])

function example(path: string) {
	const override = examples.get(path)
	if (override) return url(override)
	if (!path.startsWith('/')) return url(path ? '/admin/' + path : '/admin')
	return url(path.replace(/:\w+(?:\([^)]*\))?/g, (raw) => (raw.includes('(-') ? '-2' : '8')))
}
function classify(test: URL) {
	if (test.pathname.startsWith('/p/')) {
		const app = readFileSync(resolve('src/App.svelte'), 'utf8')
		expect(app).toContain("location.pathname.startsWith('/p/')")
		expect(app).toContain('./showcase/Public.svelte')
		return 'public'
	}
	if (invitation(test)?.share) return 'invitation'
	const id = readEntry(test)
	if (id) return 'account/' + id.kind
	const target = route(test)
	return target.name === 'projectAction' ? 'projectAction/' + target.action : target.name
}

describe('Legacy navigation inventory', () => {
	it('returns to every authenticated workspace bookmark after external sign-in', () => {
		const source = readFileSync(resolve('../compat/v81/frontend/src/router/index.ts.txt'), 'utf8')
		const lost: string[] = []
		const paths = Array.from(source.matchAll(/\bpath:\s*'([^']*)'/g), (m) =>
			example(m[1].replaceAll('\\\\', '\\')),
		)
		paths.push(url('/notifications'), url('/automations'), url('/time-tracking/'))
		for (const test of paths) {
			const name = classify(test)
			if (['missing', 'public', 'invitation', 'home'].includes(name) || name.startsWith('account/')) continue
			const target = canonical(test)
			const path = target.pathname + target.search
			if (providerReturn(path, target.origin) !== path) lost.push(path)
		}
		expect(lost).toEqual([])
	})
	it('maps every .81 route literal to a named destination with no unreviewed changes', () => {
		const source = readFileSync(resolve('../compat/v81/frontend/src/router/index.ts.txt'), 'utf8')
		const rows = Array.from(source.matchAll(/\bpath:\s*'([^']*)'/g), (m) => {
			const line = source.slice(0, m.index).split('\n').length
			const path = m[1].replaceAll('\\\\', '\\')
			const test = example(path)
			const outcome = classify(test)
			expect(outcome === 'missing', 'unsupported: ' + path).toBe(path.startsWith('/:pathMatch'))
			return [line, path, test.pathname, outcome].join(',')
		})
		expect(rows).toHaveLength(85)
		const text = ['line,path,sample_path,entry', ...rows, ''].join('\n')
		const matrix = resolve('../docs/rewrite/ROUTES.csv')
		if (process.env.ASTERING_REGENERATE_ROUTES === '1') writeFileSync(matrix, text)
		expect(readFileSync(matrix, 'utf8')).toBe(text)
	})
	it('keeps canonical aliases local and preserves view, focus, task and fragment', () => {
		const original = url('/lists/12/76?task=4&focus=8#row')
		expect(canonical(original).href).toBe(url('/projects/12/76?task=4&focus=8#row').href)
		expect(original.pathname).toBe('/lists/12/76')
		expect(route(original)).toMatchObject({ name: 'project', project: 12, view: 76, task: 4 })
		expect(route(url('/lists'))).toMatchObject({ name: 'projects' })
		expect(route(url('/lists/12/settings/edit/'))).toMatchObject({
			name: 'projectAction',
			project: 12,
			action: 'edit',
		})
		expect(route(url('/lists-other'))).toMatchObject({ name: 'missing' })
		expect(route(url('/automations'))).toMatchObject({ name: 'automations' })
		expect(route(url('/projects/-2/settings/edit'))).toMatchObject({ name: 'filters', project: -2 })
	})
	it('opens installed legacy shortcuts with the intended date ranges', () => {
		for (const [period, end] of [
			['week', 'now+7d'],
			['month', 'now+30d'],
		]) {
			const raw = url('/tasks/by/' + period + '/?task=4#row')
			const next = canonical(raw)
			expect(route(raw)).toMatchObject({ name: 'upcoming', task: 4 })
			expect(next.pathname).toBe('/tasks/by/upcoming')
			expect(next.hash).toBe('#row')
			expect(next.searchParams.get('from')).toBe('now')
			expect(next.searchParams.get('to')).toBe(end)
			expect(canonical(next)).toBe(next)
		}
	})
	it('validates project action targets before opening a form', () => {
		for (const target of [
			'/projects/0/info',
			'/projects/12x/info',
			'/projects/-8/info',
			'/projects/1/settings/delete/now',
			'/projects/9007199254740993/settings/edit',
		])
			expect(projectEntry(target)).toBeUndefined()
		expect(projectEntry('/projects/3/new')).toMatchObject({ project: 3, action: 'new' })
		expect(projectEntry('/projects/new')).toMatchObject({ project: null, action: 'new' })
	})
	it('respects fresh identity, project, role and archived state for each action', () => {
		const read = { id: 3, max_permission: 0 as const }
		const write = { ...read, max_permission: 1 as const }
		const admin = { ...read, max_permission: 2 as const }
		const archived = { ...admin, is_archived: true }
		for (const action of ['new', 'edit', 'archive', 'duplicate', 'delete', 'info'] as const) {
			expect(allowed(action, undefined, false, null)).toBe(action === 'new')
			expect(allowed(action, undefined, false, 3)).toBe(false)
			expect(allowed(action, admin, true, 3)).toBe(false)
			expect(allowed(action, admin, false, 4)).toBe(false)
			expect(allowed(action, admin, false, 3)).toBe(true)
			expect(allowed(action, read, false, 3)).toBe(['info', 'duplicate'].includes(action))
			expect(allowed(action, write, false, 3)).toBe(!['archive', 'delete'].includes(action))
			expect(allowed(action, archived, false, 3)).toBe(['info', 'archive', 'duplicate'].includes(action))
		}
	})
})

describe('personal favorites', () => {
	it('supports exactly the three built-in views, independently of saved filters', () => {
		for (const n of [-1, -2, -3]) {
			expect(route(url('/projects/-1/' + n + '?task=72'))).toMatchObject({
				name: 'project',
				project: -1,
				view: n,
				task: 72,
			})
		}
		expect(route(url('/lists/-1'))).toMatchObject({ name: 'project', project: -1 })
		for (const path of [
			'/projects/-1/2',
			'/projects/-1/-4',
			'/projects/-1/settings/edit',
			'/projects/-1/settings/views',
			'/projects/-2/-1',
		]) {
			expect(route(url(path)).name).toBe('missing')
		}
	})
})

describe('saved filter view settings', () => {
	it('routes legacy negative ids through the filter owner flow', () => {
		for (const path of ['/projects/-2/settings/views', '/lists/-19/settings/views/']) {
			const id = Number(path.match(/-\d+/)?.[0])
			expect(route(url(path + '?view=43&task=72'))).toMatchObject({
				name: 'filters',
				project: id,
				view: null,
				task: null,
			})
		}
		expect(route(url('/projects/19/settings/views')).name).toBe('layouts')
		expect(route(url('/projects/-9007199254740993/settings/views')).name).toBe('missing')
	})
})
