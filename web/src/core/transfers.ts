// Display names come only from this dictionary. Never hold an address, query,
// file name, UUID, title or response data in the activity list.
const names = {
	projects: ['项目目录', 'Project list'],
	project: ['项目', 'Project'],
	tasks: ['任务列表', 'Tasks'],
	task: ['任务', 'Task'],
	board: ['看板', 'Board'],
	lanes: ['看板栏目与任务', 'Board columns and tasks'],
	announcement: ['项目公告', 'Project announcement'],
	members: ['项目成员', 'Project members'],
	shares: ['分享链接', 'Shared links'],
	time: ['工时记录', 'Time entries'],
	routine: ['打卡记录', 'Check-ins'],
	attachments: ['任务附件', 'Task attachments'],
	usage: ['文件引用', 'File references'],
	storage: ['空间用量', 'Storage usage'],
	transcript: ['语音分段', 'Transcript segments'],
	speech: ['语音连接', 'Speech connections'],
	content: ['星图内容', 'Star map entries'],
	export: ['会话导出', 'Conversation export'],
	connections: ['模型连接', 'Model connections'],
	runs: ['执行记录', 'Run history'],
	comments: ['任务评论', 'Comments'],
	labels: ['标签', 'Labels'],
	teams: ['团队', 'Teams'],
	calendar: ['日历', 'Calendar'],
	history: ['项目历史', 'Project history'],
	file: ['文件', 'File'],
	image: ['图片', 'Image'],
	cover: ['项目背景', 'Project background'],
	avatar: ['头像', 'Avatar'],
	chats: ['会话列表', 'Conversations'],
	chat: ['会话内容', 'Conversation'],
	drive: ['网盘目录', 'Drive'],
	compass: ['星图', 'Star map'],
	entry: ['星图条目', 'Star map entry'],
	notes: ['笔记目录', 'Notes'],
	wellness: ['饮食与饮水记录', 'Meals and hydration'],
	mealAnalysis: ['阿罗娜餐食分析', 'Arona meal analysis'],
	note: ['笔记', 'Note'],
	settings: ['个人设置', 'Settings'],
	accounts: ['成员列表', 'Accounts'],
	automations: ['自动化', 'Automations'],
} as const
type Name = keyof typeof names
type Label = { kind: Name; id?: number }
const id = (s: string) => (/^[1-9]\d{0,14}$/.test(s) ? Number(s) : undefined)

export function resource(url: string): Label | undefined {
	const path = url.split('?', 1)[0].split('/')
	const [group, first, part, second, action] = path
	if (path.includes('stream') || path.includes('events') || path.includes('live')) return
	const item = id(first)
	if (group === 'drive' && first === 'files') {
		if (!id(part)) return { kind: 'drive' }
		if (second === 'usages') return { kind: 'usage', id: id(part) }
		return { kind: second === 'preview' ? 'image' : 'file', id: id(part) }
	}
	if (group === 'avatar' || group === 'avatars') return { kind: 'avatar' }
	if (group === 'backgrounds') return { kind: 'cover' }
	if (group === 'projects') {
		if (part === 'background' || part === 'backgrounds') return { kind: 'cover', id: item }
		if (part === 'views' && action === 'buckets') return { kind: 'lanes', id: id(second) }
		if ((part === 'views' && (action === 'tasks' || action === 'task-order')) || part === 'buckets')
			return { kind: 'board', id: item }
		if (part === 'announcement') return { kind: 'announcement', id: item }
		if (part === 'users' || part === 'teams') return { kind: 'members', id: item }
		if (part === 'shares') return { kind: 'shares', id: item }
		if (part === 'time-entries') return { kind: 'time' }
		if (part === 'versions' || first === 'history' || first === 'timeline')
			return { kind: 'history', id: item }
		if (part === 'tasks') return { kind: 'tasks', id: item }
		return { kind: item ? 'project' : 'projects', id: item }
	}
	if (group === 'time-entries') return { kind: 'time' }
	if (group === 'tasks') {
		if (first === 'calendar') return { kind: 'calendar' }
		if (part === 'time-entries') return { kind: 'time' }
		if (part === 'routine') return { kind: 'routine', id: item }
		if (part === 'attachments' && !second) return { kind: 'attachments', id: item }
		if (part === 'attachments') return { kind: action === 'preview' ? 'image' : 'file', id: id(second) }
		if (part === 'comments') return { kind: 'comments', id: item }
		return { kind: item ? 'task' : 'tasks', id: item }
	}
	if (group === 'ai' && first === 'automations') return { kind: second === 'runs' ? 'runs' : 'automations' }
	if (group === 'ai' && (first === 'connection-shares' || first === 'settings'))
		return { kind: 'connections' }
	if (group === 'ai' && first === 'speech') return { kind: 'speech' }
	if (group === 'ai' && first === 'conversations') {
		if (second === 'export') return { kind: 'export' }
		if (second === 'attachments') return { kind: 'file' }
		if (second) return
		return { kind: part ? 'chat' : 'chats' }
	}
	if (group === 'notes' && part === 'segments') return { kind: 'transcript', id: item }
	if (group === 'notes' && first === 'live-connections') return { kind: 'speech' }
	if (group === 'user' && first === 'storage') return { kind: 'storage' }
	if (group === 'notes') return { kind: item ? 'note' : 'notes', id: item }
	if (group === 'wellness')
		return { kind: second === 'photo' ? 'image' : second === 'analyze' ? 'mealAnalysis' : 'wellness' }
	if (group === 'compass') {
		if (first === 'images' || part === 'images' || second === 'images') return { kind: 'image' }
		if (first === 'spaces' && second === 'entries') return { kind: 'content', id: id(part) }
		return { kind: first === 'entries' ? 'entry' : 'compass', id: id(part) }
	}
	if (group === 'teams' || group === 'labels' || group === 'calendar' || group === 'automations')
		return { kind: group }
	if (group === 'admin' && first === 'users') return { kind: 'accounts' }
	if (group === 'user' && first === 'settings') return { kind: 'settings' }
}

export type Transfer = Label & {
	key: number
	started: number
	received: number
	total?: number
	last?: number
	speed?: number
}
export function describe(row: Label, zh: boolean) {
	return names[row.kind][zh ? 0 : 1] + (row.id ? ' #' + row.id : '')
}
export function bytes(n: number) {
	if (n < 1024) return Math.round(n) + ' B'
	if (n < 1048576) return (n / 1024).toFixed(1) + ' KiB'
	return (n / 1048576).toFixed(1) + ' MiB'
}
export function metrics(task: Transfer, now: number) {
	const rate =
		task.speed && task.last !== undefined && now - task.last < 2000 ? bytes(task.speed) + '/s' : undefined
	const total = task.total && task.received <= task.total ? task.total : undefined
	return { rate, percent: total ? Math.floor((task.received * 100) / total) : undefined, total }
}
const threshold = 1200
type Notify = (rows: Transfer[], now: number) => void

// One scheduler per logged-in session, not per request. No idle animation
// frames or interval. Only completed samples are exposed at most twice a second.
export class Transfers {
	private sequence = 0
	private readonly tasks = new Map<number, Transfer>()
	private publish?: Notify
	private timer?: ReturnType<typeof setTimeout>
	private visible = new Set<number>()
	subscribe(notify: Notify) {
		this.publish = notify
		this.update()
		return () => {
			if (this.publish !== notify) return
			this.publish = undefined
			clearTimeout(this.timer)
			this.timer = undefined
			this.visible.clear()
		}
	}
	private update() {
		clearTimeout(this.timer)
		this.timer = undefined
		if (!this.publish) return
		const now = performance.now()
		const rows = [...this.tasks.values()].filter((r) => now - r.started >= threshold)
		if (rows.length || this.visible.size)
			this.publish(
				rows.map((row) => ({ ...row })),
				now,
			)
		this.visible = new Set(rows.map((r) => r.key))
		if (this.tasks.size) {
			const first = this.tasks.values().next().value!
			this.timer = setTimeout(
				() => this.update(),
				rows.length ? 500 : Math.max(1, Math.ceil(first.started + threshold - now)),
			)
		}
	}
	async track(label: Label, signal: AbortSignal, read: () => Promise<Response>): Promise<Response> {
		signal.throwIfAborted()
		const key = ++this.sequence
		const task: Transfer = { ...label, key, started: performance.now(), received: 0 }
		this.tasks.set(key, task)
		if (!this.timer) this.update()
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
		let controller: ReadableStreamDefaultController<Uint8Array> | undefined
		const finish = () => {
			signal.removeEventListener('abort', cancel)
			if (!this.tasks.delete(key)) return
			if (!this.tasks.size || this.visible.has(key)) this.update()
		}
		function cancel() {
			finish()
			controller?.error(signal.reason)
			void reader?.cancel(signal.reason).catch(() => {})
		}
		signal.addEventListener('abort', cancel, { once: true })
		try {
			const res = await read()
			signal.throwIfAborted()
			const type = res.headers.get('content-type') ?? ''
			const size = Number(res.headers.get('content-length'))
			const encoded = res.headers.get('content-encoding')
			if (
				!res.ok ||
				!res.body ||
				type.startsWith('text/event-stream') ||
				res.headers.get('content-length') === '0'
			) {
				finish()
				return res
			}
			if ((!encoded || encoded === 'identity') && Number.isSafeInteger(size) && size > 0) task.total = size
			// Leave fast, small JSON responses on native consumption. Long or
			// compressed reads and all media have a single back-pressured reader.
			if (
				type.startsWith('application/json') &&
				task.total &&
				task.total <= 32768 &&
				performance.now() - task.started < 300
			) {
				finish()
				return res
			}
			let start: number | undefined
			let sampled = 0
			const body = (reader = res.body.getReader())
			const measured = new ReadableStream<Uint8Array>({
				start(ctrl) {
					controller = ctrl
				},
				async pull(ctrl) {
					try {
						const chunk = await body.read()
						signal.throwIfAborted()
						if (chunk.done) {
							finish()
							ctrl.close()
							return
						}
						const now = performance.now()
						task.last = now
						task.received += chunk.value.byteLength
						if (start === undefined || now - start >= 350) {
							if (start !== undefined) task.speed = ((task.received - sampled) * 1000) / (now - start)
							start = now
							sampled = task.received
						}
						ctrl.enqueue(chunk.value)
					} catch (error) {
						finish()
						ctrl.error(error)
					}
				},
				cancel(reason) {
					finish()
					return body.cancel(reason)
				},
			})
			return new Response(measured, { status: res.status, statusText: res.statusText, headers: res.headers })
		} catch (error) {
			finish()
			throw error
		}
	}
}
