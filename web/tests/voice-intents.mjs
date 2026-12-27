// Measure the deterministic first step only. Never infer successful navigation
// from a fuzzy match, a different resource, or a request for clarification.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const data = JSON.parse(await readFile(process.argv[2], 'utf8'))
const calendar = (day, at) => ['calendar', 'day', '2026-03-' + day, at].filter(Boolean).join(':')
const expected = [
	calendar(20, '15:00'),
	calendar(20, '10:30'),
	calendar(25, '14:00'),
	'calendar:week:2026-03-26',
	calendar(20),
	calendar(19),
	calendar(20),
	calendar(18),
	'today',
	calendar(20),
	'today',
	'upcoming',
	'overdue',
	'open',
	'open',
	'projects',
	...Array(4).fill('board:研究计划'),
	'gantt:实验室',
	'versions:研究计划',
	'task:整理数据',
	'note:课堂记录',
	'notes',
	'notes',
	'notes',
	'action',
	'principle',
	'principle',
	'journal',
	'compass',
	'drive',
	'drive',
	'arona',
	'aronaPreferences',
	'speech',
	'models',
	'automations',
	'push',
	'home',
	'back',
	'pick:2',
	'back',
	'calendar',
	...Array(5).fill(null),
	'timeline',
	'calendar:month:2026-04-19',
	'home',
	calendar(25, '15:30'),
	'board',
	'recall:versions',
	'projects',
	'overdue',
	'today',
	'arona',
	'compass',
	'action',
	'notes',
	'home',
	'open',
	'drive',
	'gantt:会议准备',
	'journal',
	'calendar',
	'back',
	'back',
	'pick:3',
	'pick:1',
	'pick:2',
	'table:调研计划',
	'speech',
	'sessions',
	'recall:task',
	'notes:activity:2026-03-12:week:周报',
	'project:Inbox',
	...Array(20).fill(null),
]
assert.equal(expected.length, 100)
function key(cmd) {
	switch (cmd.kind) {
		case 'open': {
			const t = cmd.target
			return [
				t.page,
				t.view,
				t.date,
				t.at,
				t.subject,
				t.inProject,
				t.year,
				t.lookup?.filter,
				t.lookup?.date,
				t.lookup?.unit,
				t.lookup?.topic,
			]
				.filter(Boolean)
				.join(':')
		}
		case 'pick':
			return 'pick:' + (cmd.index + 1)
		case 'recall':
			return 'recall:' + cmd.page
		case 'match':
		case 'restate':
		case 'cancel':
		case 'blocked':
		case 'decline':
		case 'clarify':
			return null
		default:
			return cmd.kind
	}
}
const server = await createServer({
	configFile: false,
	server: { middlewareMode: true, hmr: false, watch: null },
	optimizeDeps: { noDiscovery: true },
	appType: 'custom',
})
try {
	const { parseCommand, unclearOpening, searchKey } = await server.ssrLoadModule(
		'/src/speech/language/parse.ts',
	)
	let unsafeCount = 0
	const answers = data.expected?.map((s) => (s === '-' ? null : s)) ?? expected
	for (const source of ['reference', 'balanced', 'clear']) {
		const samples = data[source].flat()
		assert.equal(samples.length, data.expected ? 50 : 110)
		const missed = [],
			wrong = [],
			unsafe = []
		let correct = 0,
			equivalent = 0
		for (const [i, text] of samples.entries()) {
			const got = !text || unclearOpening(text) ? null : key(parseCommand(text, '2026-03-19'))
			if (!answers[i]) {
				if (got) unsafe.push(i + 1)
			} else if (got === answers[i]) correct++
			else if (got && searchKey(got) === searchKey(answers[i])) equivalent++
			else if (!got) missed.push(i + 1)
			else wrong.push(i + 1)
		}
		console.log(source, JSON.stringify({ correct, equivalent, missed, wrong, unsafe }))
		unsafeCount += unsafe.length
		if (!data.expected && source === 'reference') assert.equal(correct, 75)
	}
	assert.equal(unsafeCount, 0, 'unexpected direct action for an unrelated phrase')
} finally {
	await server.close()
}
