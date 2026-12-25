import type {RouteParams} from 'vue-router'
import type {Destination, Target} from './parse'

const projectPages = ['project', 'board', 'list', 'table', 'gantt', 'versions', 'projectSharing', 'projectBackground'] as const
type RecallPage = typeof projectPages[number] | 'note' | 'task'
export type VoiceLocation = {page: Destination, resource?: number}

function kind(page: Destination) {
	if (page === 'note' || page === 'task') return page
	if (projectPages.some(name => name === page)) return 'project'
}

// Only retain a numeric ID from the route that actually opened. Never take
// a URL, query parameters, title, raw model output or document contents.
export function voiceLocation(page: Destination, params: RouteParams): VoiceLocation {
	const type = kind(page)
	if (!type) return {page}
	const value = params[type === 'note' ? 'noteId' : type === 'task' ? 'id' : 'projectId']
	const resource = typeof value === 'string' ? Number(value) : 0
	return Number.isSafeInteger(resource) && resource > 0 ? {page, resource} : {page}
}

// No position means "the most recent one of this kind" in a deterministic
// command. A model must instead pick an exact, one-based slot in the same list.
export function recallTarget(history: VoiceLocation[], page: Destination, position?: number): Target | undefined {
	const type = kind(page)
	if (!type) return
	if (position !== undefined && (!Number.isInteger(position) || position < 1 || position > 4)) return
	const match = position === undefined ? history.findLast(item => kind(item.page) === type) : history[position - 1]
	if (!match?.resource || kind(match.page) !== type) return
	// Resolve through the existing authenticated note/task/project lookups.
	return {page, subject: '#' + match.resource}
}

export function recallPage(text: string): RecallPage | undefined {
	if (/^(?:我)?(?:刚才|刚刚|前面|之前|上次)(?:的)?那一?篇$/u.test(text)) return 'note'
	const zh = /^(?:回到|返回到?|打开|看看|回去看)?(?:我)?(?:刚刚?|刚才|前面|上面|之前|上次)(?:我)?(?:看过?|打开过?|去过|提到过?|选中|说)?的?(?:那一?[篇条个份]|那)?(笔记|文章|任务|项目|看板)(?:(?:上面?|里面?)?的?(看板|列表|表格|甘特图|历史版本|分享设置|共享设置|背景(?:图)?设置))?(?:调回来|找回来)?$/u.exec(text)
	if (zh && (!zh[2] || zh[1] === '项目')) {
		switch (zh[2] || zh[1]) {
			case '笔记':
			case '文章': return 'note'
			case '任务': return 'task'
			case '项目': return 'project'
			case '看板': return 'board'
			case '列表': return 'list'
			case '表格': return 'table'
			case '甘特图': return 'gantt'
			case '历史版本': return 'versions'
			case '共享设置':
			case '分享设置': return 'projectSharing'
			case '背景图设置':
			case '背景设置': return 'projectBackground'
		}
	}
	const last = /^(?:(?:bring me |take me |go )?back to )?(?:the )?last (note|article|task|project|board) i (?:opened|saw|viewed)$/u.exec(text)
	if (last) return last[1] === 'article' ? 'note' : last[1] as RecallPage
	const en = /^(?:(?:go )?back to |return to |reopen )?(?:the )?(?:that|earlier|last opened|same) (note|article|task|project|board)$/u.exec(text)
	if (en) return en[1] === 'article' ? 'note' : en[1] as RecallPage
}
