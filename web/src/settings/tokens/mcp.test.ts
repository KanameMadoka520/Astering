import { describe, it, expect } from 'vitest'
import { addresses, eligible, grant, connection } from './mcp'
const origin = 'https://station.example'
const service = connection(origin, {
	endpoint: origin + '/api/v2/mcp',
	routes: {
		mcp: { access: { method: 'ANY', path: '/api/v2/mcp' } },
		projects: {
			read_one: { method: 'GET', path: '/api/v2/projects/{id}' },
			create: { method: 'POST', path: '/api/v2/projects' },
		},
		tasks: { read_all: { method: 'GET', path: '/tasks' }, delete: { method: 'DELETE', path: '/tasks/{id}' } },
	},
	presets: {
		read_only: { '*': ['read_one', 'read_all'] },
		typed: { projects: ['read_one', 'create'], tasks: ['missing'], unrelated: ['write'] },
		full: { '*': '*' },
	},
})
describe('Inbound MCP access', () => {
	it('generates only local, known MCP endpoints for client instructions', () => {
		expect(service.url).toBe(origin + '/api/v2/mcp')
		expect(addresses(origin, origin + '/personal/api/v2/mcp')).toContain('/personal/api/')
		expect(addresses('http://127.0.0.1:1234', 'http://127.0.0.1:1234/api/v2/mcp')).not.toBe('')
		for (const unsafe of [
			origin + '/x',
			origin + '/api/v2/mcp?token=hidden',
			origin + '/api/v2/mcp#user',
			origin + "/'a/api/v2/mcp",
			'https://elsewhere.example/api/v2/mcp',
			'https://user@station.example/api/v2/mcp',
			'/api/v2/mcp',
			'',
		])
			expect(addresses(origin, unsafe)).toBe('')
		expect(addresses('http://foo.example', 'http://foo.example/api/v2/mcp')).toBe('')
	})
	it('restricts all presets to actual server routes and includes required transport access', () => {
		const keys = (kind: Parameters<typeof grant>[0]) => grant(kind, service.presets, service.rows)
		expect(keys('read_only')).toEqual(['mcp:access', 'projects:read_one', 'tasks:read_all'])
		expect(keys('typed')).toEqual(['mcp:access', 'projects:create', 'projects:read_one'])
		expect(keys('full')).toHaveLength(5)
		expect(keys('none')).toEqual(['mcp:access'])
		expect(grant('typed', {}, service.rows)).toEqual(['mcp:access'])
	})
	it('rejects stale grants, missing access or unavailable endpoint', () => {
		expect(eligible(service, { mcp: ['access'], projects: ['create'] })).toBe(true)
		expect(eligible(service, { mcp: ['access'], projects: ['delete'] })).toBe(false)
		expect(eligible(service, { projects: ['create'] })).toBe(false)
		expect(eligible({ ...service, url: '' }, { mcp: ['access'] })).toBe(false)
		expect(eligible(connection(origin, {}), { mcp: ['access'] })).toBe(false)
		expect(eligible(undefined)).toBe(false)
	})
})
