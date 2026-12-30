/**
 * From web/, node --input-type=module <../tools/rewrite/routes/sdk-usage.mjs.
 * Record direct browser source references, not an API acceptance status.
 * The previous client remains untouched. Type imports and test code are excluded.
 */
import ts from 'typescript'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const dir = '../docs/rewrite/'
const baseline = [
	...readFileSync(dir + 'PARITY.csv', 'utf8').matchAll(
		/^(SDK-\d{3}),([a-zA-Z0-9_]+),(GET|POST|DELETE|PUT|PATCH),/gm,
	),
]
assert.equal(baseline.length, 369)
const known = new Set(baseline.map(([, id, name]) => name))
assert.equal(known.size, baseline.length)
function inventory(root) {
	const found = new Map()
	function scan(relative) {
		const location = join(root, relative)
		for (const entry of readdirSync(location, { withFileTypes: true })) {
			const path = join(relative, entry.name)
			if (entry.isDirectory() && !['generated', '__tests__', 'tests', 'fixtures'].includes(entry.name))
				scan(path)
			if (
				!entry.isFile() ||
				!/\.(?:[cm]?[jt]s|vue|svelte)$/.test(path) ||
				/\.(?:test|stories|spec|d)\.[jt]s$/.test(path)
			)
				continue
			const full = readFileSync(join(root, path), 'utf8')
			if (!full.includes('client/generated') && !full.includes('@sdk/sdk.gen')) continue
			const scripts = /\.(?:svelte|vue)$/.test(path)
				? [...full.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1])
				: [full]
			for (const src of scripts) {
				const ast = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
				const imports = new Map(),
					spaces = new Set()
				for (const decl of ast.statements) {
					if (
						!ts.isImportDeclaration(decl) ||
						decl.importClause?.isTypeOnly ||
						!ts.isStringLiteral(decl.moduleSpecifier)
					)
						continue
					if (!/^(@sdk\/sdk\.gen|@\/client\/generated)$/.test(decl.moduleSpecifier.text)) continue
					const named = decl.importClause?.namedBindings
					if (!named) continue
					if (ts.isNamespaceImport(named)) spaces.add(named.name.text)
					else
						for (const spec of named.elements)
							if (!spec.isTypeOnly) imports.set(spec.name.text, (spec.propertyName ?? spec.name).text)
				}
				function record(name) {
					if (!known.has(name)) return
					let files = found.get(name)
					if (!files) found.set(name, (files = new Set()))
					files.add(path)
				}
				function visit(node) {
					if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return
					if (
						ts.isPropertyAccessExpression(node) &&
						ts.isIdentifier(node.expression) &&
						spaces.has(node.expression.text)
					)
						record(node.name.text)
					if (ts.isIdentifier(node) && imports.has(node.text)) record(imports.get(node.text))
					ts.forEachChild(node, visit)
				}
				if (imports.size || spaces.size) visit(ast)
			}
		}
	}
	scan('')
	return found
}
function legacyInventory() {
	const root = mkdtempSync(join(tmpdir(), 'astering-v81-sdk-'))
	try {
		const archive = join(root, 'vue.tar')
		const baseline = 'e85623b711d479b37246e5506ee29a90e5fa9dee'
		execFileSync('git', ['archive', '--format=tar', '-o', archive, baseline, '--', 'frontend/src'], {
			cwd: '..',
		})
		execFileSync('tar', ['-xf', archive, '-C', root])
		return inventory(join(root, 'frontend/src'))
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
}
const old = legacyInventory(),
	current = inventory('src')
const counts = {}
let output = '\uFEFF编号,SDK 方法,请求,源码引用,旧版 frontend/src,新版 web/src\n'
for (const [, id, name, method] of baseline) {
	const group = old.has(name)
		? current.has(name)
			? '两端'
			: '仅旧版'
		: current.has(name)
			? '仅新版'
			: '无直接引用'
	counts[group] = (counts[group] || 0) + 1
	const files = (index) => [...(index.get(name) ?? [])].sort().join(' ')
	output +=
		[id, name, method, group, files(old), files(current)]
			.map((value) => '"' + value.replaceAll('"', '""') + '"')
			.join(',') + '\n'
}
console.log({ frontend: old.size, web: current.size, ...counts })
const snapshot = dir + 'SDK-USAGE.csv'
if (process.env.ASTERING_REGENERATE_SDK_USAGE === '1') writeFileSync(snapshot, output)
else
	assert.ok(
		readFileSync(snapshot, 'utf8') === output,
		'Client references changed. Check the diff after ASTERING_REGENERATE_SDK_USAGE=1.',
	)
