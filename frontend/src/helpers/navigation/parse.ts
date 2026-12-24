import type {NavigationIntent} from '@/client/queries/navigation'
import {calendarSelection, spokenNumber} from './dates'
import {articleTitle, notePosition, noteSection, singleNoteRequest, type NoteCommand, type NoteSection} from './noteCommand'
import {pageCommand, type CalendarStep, type ColumnCommand, type TablePan} from './pageCommands'
import {recallPage} from './recall'

export type Destination = Exclude<NavigationIntent['page'], 'unknown' | undefined>
export type Target = {
	page: Destination
	subject?: string
	inProject?: string
	date?: string
	at?: string
	view?: NavigationIntent['view']
	year?: number
	current?: boolean
}

export type Direction = 'top' | 'bottom' | 'up' | 'down'
export type Command =
	| CalendarStep | ColumnCommand | NoteCommand | TablePan
	| {kind: 'noteSection', section: NoteSection}
	| {kind: 'open', target: Target}
	| {kind: 'recall', page: Destination}
	| {kind: 'match', name: string}
	| {kind: 'scroll', direction: Direction}
	| {kind: 'pick', index: number}
	| {kind: 'blocked' | 'invalidDate' | 'back' | 'cancel' | 'confirm' | 'decline' | 'clarify' | 'voiceSettings'}

type Alias = [Destination, RegExp]

const sections: Alias[] = [
	['principle', /原则|准则|\bprinciples?\b/u],
	['action', /行动(?:纲领|指南|宣言)|\b(?:manifesto|action plan)\b/u],
	['vision', /愿景|理想|初心|\b(?:vision|ideals?)\b/u],
	['memory', /记忆|回忆|\bmemories\b/u],
	['journal', /札记|杂记|随笔|\b(?:journal|reflections?)\b/u],
]

const sectionsRoot = /(?:星图|星途|compass)/iu
const unfinished = /未完成|没(?:有)?(?:完成|做完|办完|处理完|做的|处理的)|进行中|待办|待处理|\b(?:open tasks?|to.?dos?|unfinished tasks?|incomplete tasks?)\b/u
const pastDue = /逾期|过期|超期|拖期|(?:过了|超过|错过|超出)(?:了)?(?:最后)?(?:期限|截止|到期时间)|\boverdue\b/u
const upcoming = /近期|最近.{0,8}(?:忙|要做|要交|要办|事情|待办|任务|到期)|接下来|即将到期|快到期|\bupcoming\b/u
const views: Alias[] = [
	['versions', /历史版本|版本历史|项目快照|版本记录|备份记录|\b(?:versions?|version history|snapshots?)\b/u],
	['board', /看板|看版|看吧$|刊板|卡片视图|\b(?:kanban|board)\b/u],
	['gantt', /[甘干感]特[图土途]|\bgantt\b/u],
	['table', /表格(?:视图)?|\btable(?: view)?\b/u],
	['list', /列表视图|任务列表|清单视图|的列表$|\blist(?: view)?\b/u],
]

// Match specific destinations before their containing pages (voice models
// before model settings, notifications before general preferences).
const shortcuts: Alias[] = [
	['automations', /自动化|定时任务|自动任务|计划任务|\b(?:automations?|scheduled tasks?)\b/u],
	['aronaPreferences', /场景与偏好|(?:阿罗[娜纳]|助手|会话|对话|智能体)(?:的)?(?:偏好|场景|模板|权限)|工具权限|\b(?:arona|assistant|chat) (?:permissions|preferences|presets)\b/u],
	['mcp', /m\s*c\s*p|外部工具连接|外部服务连接/u],
	['roles', /功能分配|模型分工|默认模型|模型用途|\b(?:model (?:roles|assignments)|default models?)\b/u],
	['speech', /(?:语音|转录|语音识别|录音|声音).{0,6}(?:配置|模型|连接|设置|接口|服务)|语音识别|\b(?:asr|speech|transcription)\b/u],
	['models', /模型(?:连接|接入|配置|设置|管理)?|(?:ai|阿罗[娜纳]).?设置|\b(?:models?|ai settings)\b/u],
	['storage', /存储|储存空间|磁盘|硬盘|空间(?:占用|清理|用量|使用)|\b(?:storage|disk usage)\b/u],
	['sessions', /登录(?:记录|的?设备|会话)|设备管理|\b(?:sessions|signed.in devices)\b/u],
	['showcase', /公开(?:的)?(?:主页|页|日程|安排|面板)|个人(?:展示|主页)|对外展示|\b(?:showcase|public (?:page|schedule))\b/u],
	['push', /推送|通知设置|提醒设置|\b(?:bark|notification settings|push notifications?)\b/u],
	['profile', /头像|\bavatar\b/u],
	['email', /邮箱(?:设置|地址)?|邮件设置|\be-?mail settings\b/u],
	['settings', /设置|偏好|外观|主题|时区|语言选项|\b(?:settings|preferences|theme|time zone)\b/u],
	['arona', /阿罗[娜纳]|阿萝娜|聊天|任务助手|(?:ai|我的)对话|\b(?:chat|assistant|arona)\b/u],
	['drive', /网盘|云盘|文件库|我的文件|文件管理|(?:上传|传过|存过|保存)(?:了|过)?的文件|^文件(?:放哪.*)?$|\b(?:drive|my files)\b/u],
	['teams', /团队|协作小组|\bteams?\b/u],
	['labels', /标签|\blabels?\b/u],
	['home', /工作台|首页|主页|主界面|\b(?:home|workspace|dashboard)\b/u],
	['overdue', pastDue],
	['today', /(?:今日|今天).{0,8}(?:待办|任务|要做|到期)|(?:待办|任务).{0,4}(?:今日|今天)|\btoday(?:'s)? (?:tasks?|to.?dos?)\b/u],
	['upcoming', upcoming],
	['open', unfinished],
]

export function searchKey(name: string) {
	return name.normalize('NFKC').toLowerCase().replace(/[\s，。！？、,.!?:："'“”「」《》·_‐‑–—-]+/gu, '')
}

function cleanName(value: string) {
	return value.trim().replace(/^(?:名为|叫做?|标题(?:是|为)|叫这个|[:：]|named\s+|called\s+|the\s+|for\s+|of\s+|in\s+)+/iu, '')
		.replace(/(?:这个|那个|的|里(?:面)?的?|中(?:的)?|里面|页面|页签|栏目|视图|吧|一下|please|\s+page|\s+view)$/iu, '')
		.replace(/^[“「《"']+|[”」》"']+$/gu, '').trim()
}

function stripOpening(text: string) {
	return text.replace(/^(?:阿罗[娜纳][,，]\s*)?/u, '')
		// A quiet leading syllable can turn polite address into a stray word.
		// Only skip it before an explicit verb with a following destination.
		.replace(/^(?!打开|翻到|进入|项目|任务|笔记|星图|回到|刚|之前|前面|上面)[\p{Script=Han},，]{1,5}?(?=打开|跳转到|切换到|翻到)/u, '')
		.replace(/^(?:(?:哎|啊|嗯|好[,，]|现在|麻烦|请|能不能|可不可以|能否|帮我|帮忙|给我|带我|让我|我想要?|我要|我的|我|那我|你|去(?!年)|把|[,，])\s*)+/u, '')
		.replace(/^(?:(?:跳转到?|跳到|切换到?|切到|转到|带到|带去|调到|进到|进入|翻到|打开|回到|回(?!忆)|显示|查看|找找|找一下|来(?=看看|查看)|看(?!板|版|吧)|查|去(?!年)|我想|我的|一下|那个)\s*)+/u, '')
		.replace(/^(?:(?:please|can you|could you|i (?:want|would like) to|take me to|go to|switch to|navigate to|show(?: me)?|open|find|see|check|my|the)\s+)+/iu, '')
		.trim()
}

function projectReference(text: string) {
	const current = /^(?:当前|本|这个|此|现在的|当前的|(?:the )?(?:current|this)\s+)(?:项目|project)?$/iu.test(text.trim())
	const name = cleanName(text).replace(/^(?:项目|project\s+)\s*/iu, '').replace(/(?:这个)?项目$|\s+project$/iu, '').trim()
	if (current) return {current: true}
	if (!name || /^(?:所有|全部|全部的|我的|各个|all|my|projects?)$/iu.test(name)) return {}
	return {subject: name}
}

function calendarProject(text: string, today: string) {
	const en = text.match(/\b(?:calendar|schedule|agenda) for (.+)$/iu)?.[1]
	if (en && !/^project /iu.test(en) && calendarSelection(en, today).date) return {}
	const name = text.match(/^(.*?)项目(?:里|中)?(?:的)?(?:今天|明天|下周|本周|这周|日程|日历|安排)/u)?.[1]
		?? text.match(/^(?:日历|日程|安排)\s*(?:项目|里的项目)\s*(.+)$/u)?.[1]
		?? en
	if (!name || /^(?:今天|明天|下周|本周|这周|所有|全部)$/u.test(name)) return {}
	return projectReference(name)
}

function open(page: Destination, options: Omit<Target, 'page'> = {}): Command {
	return {kind: 'open', target: {page, ...options}}
}

function choiceNumber(text: string) {
	// A repeated ordinal is common in a noisy follow-up. Only fold two
	// identical, complete choices. Never change names, numbers or ASR text.
	const repeat = /^(第[一二两三四五六七八九十\d]+[个项条号])[,，、。]?\s*\1$/u.exec(text)
	if (repeat) text = repeat[1]
	const zh = text.match(/^(?:请)?(?:我想要?|我要|帮我|给我|就要?|要)?(?:选择?|打开|看一下)?第?([一二两三四五六七八九十\d]+)(?:个|项|条|号)?(?:吧|就好|就行)?$/u)
	if (zh) return spokenNumber(zh[1])
	const en = text.match(/^(?:please )?(?:choose |open |pick )?(?:the |number )?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+)(?: one)?$/iu)
	if (!en) return
	if (/^\d+$/u.test(en[1])) return Number(en[1])
	return 'first second third fourth fifth sixth seventh eighth ninth tenth'.split(' ').indexOf(en[1]) + 1
}

// Match the entire answer. A note or project title can itself contain “不是这个”.
// Neither a near homophone from the recognizer nor a question grants consent.
function confirmationReply(text: string, question: boolean): Command | undefined {
	if (/^(?:不对|不是|选?错了|都不是|这个不对|no|none of these)$/u.test(text) ||
		/^(?:不对[,，]?\s*)?(?:先)?(?:不是|不要|别|不)(?:选择?|打开)?(?:[这那]一?[个项条篇]|第[一二两三四五六七八九十\d]+[个项篇条]|它|他|她)(?:项目|任务|笔记)?$/u.test(text) ||
		/^(?:no,? )?not (?:this|that) one$/u.test(text)) return {kind: 'decline'}
	if (/^(?:又是这个|[你也]选这个|(?:就?是)?这一?个[吗么]|对吗)$/u.test(text)) return {kind: 'clarify'}
	if (/^(?:是的|对的?|没错|就(?:是|选|要)这(?:个|一项|条)|确认打开|yes|that one|open it)$/u.test(text)) {
		return {kind: question ? 'clarify' : 'confirm'}
	}
}

function specialCommand(text: string, question: boolean): Command | undefined {
	const answer = confirmationReply(text, question)
	if (answer) return answer
	if (/^(?:(?:先|请)?(?:取消(?:操作)?|算了|没事了|停一下|停下来|暂停一下|停|(?:暂停|关闭|结束|停止|退出|关掉)(?:听写|语音(?:控制)?|录音|聆听|朗读)?|不要了)|cancel|stop(?: listening| voice control)?|never mind)$/u.test(text)) return {kind: 'cancel'}
	if (/^(?:(?:请|帮我)?(?:打开|进入|去|看看|调整)?语音控制的?(?:设置|选项|偏好)|(?:open )?voice control (?:settings|preferences))$/u.test(text)) return {kind: 'voiceSettings'}
	const choice = choiceNumber(text)
	if (choice !== undefined) return question ? {kind: 'clarify'} : {kind: 'pick', index: choice - 1}
	if (/^(?:(?:啊|现在|请|我想|帮我)*(?:回到?|返回到?|退回|翻到|去看|打开)?(?:上|前)一(?:个)?页(?:面)?|返回|退回|(?:go )?back(?: to (?:the )?previous page)?|previous page)$/u.test(text)) return {kind: 'back'}
	if (/回到顶部|翻到最?上面|滚到顶|到页首|\b(?:scroll to )?(?:the )?top$/u.test(text)) return {kind: 'scroll', direction: 'top'}
	if (/翻到最?下面|滚到(?:底|末尾)|到(?:页尾|底部)|\b(?:scroll to )?(?:the )?bottom$/u.test(text)) return {kind: 'scroll', direction: 'bottom'}
	if (/[往向]下(?:滚|滑|翻)|下翻|下滑|下(?:一)?屏|\b(?:scroll|page) down\b/u.test(text)) return {kind: 'scroll', direction: 'down'}
	if (/[往向]上(?:滚|滑|翻)|上翻|上滑|上(?:一)?屏|\b(?:scroll|page) up\b/u.test(text)) return {kind: 'scroll', direction: 'up'}
}

// Reject obvious writes, multi-step instructions, URLs and secrets before
// classifying anything. Security comes from the read-only destination table,
// independently of how the user or a model describes the command.
export function blockedCommand(text: string) {
	return !text || [...text].length > 240 ||
		/(?:不|别|没(?:有)?|禁止)(?:要|允许|用|给我|帮我|再)?(?:打开|跳转|进入|回到|切到|查看|翻到|去)|\b(?:not|without) (?:opening?|going|showing)\b/iu.test(text) ||
		/(?:以及|还有|并|和|再|同时|、|[,，])\s*(?:打开|跳转|切到|翻到|去看)|(?:日历|网盘|笔记|工作台|首页|设置|星图|看板|项目|阿罗[娜纳])(?:和|以及|还有|、|或)(?:我的)?(?:日历|网盘|笔记|工作台|首页|设置|星图|看板|项目|阿罗[娜纳])|\b(?:and|or) (?:open|go to|show|calendar|drive|notes|projects|settings|compass|dashboard)\b/iu.test(text) ||
		/[\p{Cc}<>\\]|(?:\w+:|^)\/\/|javascript:|(?:^|\s)www\.|[\w-]+\.(?:com|net|org|io|cn|space)(?:\b|\/)|@[a-z\d-]+\./iu.test(text) ||
		/不要|不想|别(?:再|去|给我|打开|跳|翻|动|看)|不用|取消(?:打开|跳转)|删除|移除|删掉|新建|创建|新增|添加|改成|修改|修改为|清空|清除|标记|发送|发给|转账|执行|调用|重置|密码|密钥|令牌|然后|并且|再(?:去|打|看|帮|把|给)|\b(?:don['’]?t|do not|never|delete|remove|create|add|change|edit|update|send|run|execute|password|token|key|then)\b/iu.test(text)
}

function namedDocument(text: string): Target | undefined {
	// Explicit names win over words in a title, including dates and the
	// name of another section, e.g. task "Today’s notes".
	const quoted = text.match(/^(任务|笔记|文章|task\b|note\b)\s*[“「《"](.+)[”」》"]$/iu)
	if (quoted) {
		return {page: /^(?:任务|task)$/iu.test(quoted[1]) ? 'task' : 'note', subject: quoted[2].trim()}
	}
	const title = text.match(/^(?:任务|笔记|文章|task\b|note\b)\s*(.*?)$/iu)
		?? text.match(/^(.*?)\s*(?:这[条篇个]|的)?(任务|笔记|文章|\btask|\bnote)$/iu)
	if (!title) return
	const name = cleanName(title[1])
	if (!name || /^(?:全部|我的|所有|近期|今天|今日|过期|逾期|即将到期|列表|记录|管理|本|页|首页|全部的|定时|自动化|待办|未完成|当前|进行中|助手|标签|open|upcoming|overdue|all)$/iu.test(name)) return
	const lower = text.toLowerCase()
	if (unfinished.test(lower) || pastDue.test(lower) || upcoming.test(lower) ||
		/(?:今天|今日|明天|昨天|后天|下周|上周|本周|这周|下个?月|日历|安排|最近|哪些|到期|定时|已完成|历史|要做|列表|助手|视图|写的|录的|设置)/u.test(text)) return
	return {page: /笔记|文章|\bnote\b/iu.test(text) ? 'note' : 'task', subject: name}
}

// Project and task titles can both be repeated. Resolve the project first,
// then search just that project. Never broaden a failed scoped search.
function scopedTask(text: string): Target | undefined {
	const chinese = text.match(/^(.+?项目|项目.+?)(?:里面?|中|下)?的?任务\s*(.+)$/u)
		?? text.match(/^(.+?项目|项目.+?)(?:里面?|中|下)的?(.+?)的?任务$/u)
	const english = text.match(/^task (.+?) in (?:the )?((?:project .+)|(?:.+ project))$/iu)
	if (!chinese && !english) return
	const project = projectReference(chinese?.[1] ?? english![2])
	const subject = cleanName(chinese?.[2] ?? english![1])
	if (!subject || /^(?:列表|清单|看板|视图)$/u.test(subject)) return
	if (project.current) return {page: 'task', subject, current: true}
	if (project.subject) return {page: 'task', subject, inProject: project.subject}
}

function historyYear(text: string, today: string) {
	const year = Number(today.slice(0, 4))
	if (/去年|\blast year\b/u.test(text)) return year - 1
	if (/前年/u.test(text)) return year - 2
	const requested = spokenNumber(text.match(/([零〇一二三四五六七八九\d]{4})(?:年|\b)/u)?.[1] ?? '')
	return requested >= 1970 && requested <= 9998 ? requested : undefined
}

// A date can be part of an unrelated question. Only treat it as a shortcut
// when it stands alone, or the rest describes a schedule.
const scheduleWords = /日历|日程|安排|行程|时间表|有空|没空|空闲|哪天|会议|课表|\b(?:calendar|schedule|free time|agenda)\b/u
const datedActivity = /上课|什么课|有课|开会|要做|要忙|要干|干什么|做什么|要办|事情|待办|任务|待处理|有时间|忙吗|空吗|有事|有哪些事|有什么事|\b(?:tasks?|to.?dos?|available|am i (?:free|busy)|what(?:['’]s| is) on|what do i have)\b/u
const justDate = /^(?:[大今明后昨前本这上下个周星期礼拜天日早晚年月号零〇一二两三四五六七八九十\d/ .-]+|(?:the )?(?:day after tomorrow|day before yesterday|today|tomorrow|yesterday|(?:(?:this|next|last) )?(?:week|month|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)))$/u

function sectionName(raw: string) {
	const space = raw.match(/^(?:星图|星途)(?:空间)?(.+?)(?:里的?|中的?|的)(?:原则|准则|行动纲领|记忆|回忆|理想|愿景|札记|随笔)$/u)?.[1]
	if (!space || /^(?:看|查|我写的?|我的?|之前|以前|里|中)/u.test(space)) return
	return cleanName(space)
}

// Only an explicit spoken restart can replace a destination. Inspect both
// sides independently so a correction cannot hide a write, URL or secret.
// Quoted titles containing the same words are literal.
export function correctedCommand(input: string) {
	if (input.length > 240 || /[“”"「」《》\r\n\t]/u.test(input)) return input
	const parts = input.trim().split(/(?:[，,。.!！…\s]*(?:不对|说错了|我是说|我的意思是)|[.,\s]+(?:i mean|sorry|actually)\b)[，,。.!！…\s]*/iu)
	if (parts.length !== 2 || !parts[0] || !parts[1]) return input
	const [first, next] = parts.map(part => part.normalize('NFKC').trim())
	if (blockedCommand(first) || blockedCommand(next)) return input
	if (!/(?:打开|看一下|去看|跳到|回到|切到|进入|翻到|日历|笔记|网盘|工作台|项目|星图|设置|看板|第[一二两三四五六七八九十\d]+[个篇项]|\b(?:open|show|go to|find|notes|calendar|drive|projects|settings|home)\b)/iu.test(first)) return input
	return next
}

export function parseCommand(input: string, today: string, page?: 'board' | 'calendar' | 'notes' | 'table'): Command {
	if (/[\r\n\t]/u.test(input) || input.length > 240) return {kind: 'blocked'}
	input = correctedCommand(input)
	const phrase = singleNoteRequest(input.normalize('NFKC').trim().replace(/^[啊哎嗯][,，]\s*/u, '')
		.replace(/[。！？!?.,，]+$/u, '').replace(/([\p{Script=Han}\d])\s+(?=[\p{Script=Han}\d])/gu, '$1'))
	const special = specialCommand(phrase.toLowerCase(), /[?？][。！？!?.,，\s]*$/u.test(input))
	if (special?.kind === 'cancel' || special?.kind === 'decline') return special
	if (blockedCommand(phrase)) return {kind: 'blocked'}
	if (/(?:不对|说错了|我是说|我的意思是|\b(?:sorry|i mean|actually))$/iu.test(phrase)) return {kind: 'decline'}
	// On the calendar, paging changes its visible range. Explicit requests
	// to go back (“返回上一页”) still return to the last site location.
	if (special && !((page === 'calendar' || page === 'notes') && /^(?:上一页|翻到上一页|previous page)$/iu.test(phrase))) return special
	const raw = stripOpening(phrase).replace(/(?:在哪里|在哪儿?|怎么去|怎么打开|呢|啊|呀)$/u, '').trim()
	const text = raw.toLowerCase()
	const recalled = recallPage(text)
	if (recalled) return {kind: 'recall', page: recalled}
	const local = page && page !== 'notes' && pageCommand(text, page)
	if (local) return local
	const section = page === 'notes' && noteSection(text)
	if (section) return {kind: 'noteSection', section}
	const position = notePosition(raw, page === 'notes')
	if (position) return position
	const article = articleTitle(raw, page === 'notes')
	if (article) return open('note', {subject: article})
	const projectTasks = raw.match(/^(.+?项目|项目.+?)(?:里面?|中|下)?的?(?:全部|所有)?任务(?:清单|列表)?$/u)
		?? raw.match(/^tasks in (?:the )?((?:project .+)|(?:.+ project))$/iu)
	if (projectTasks) return open('list', projectReference(projectTasks[1]))
	const doc = scopedTask(raw) ?? namedDocument(raw)
	if (doc) return {kind: 'open', target: doc}
	if (/^(?:项目(?:列表|管理|页面|中心)?|(?:所有|全部)(?:的)?项目|projects?|all projects|project list)$/u.test(text)) return open('projects')
	const history = /归档|(?:^|[^未没])完成的?项目|项目完成|完成回顾|生命周期|\b(?:archived|completed projects|lifecycle)\b/u.test(text) ? 'lifecycle'
		: /时间线|项目历程|项目历史(?!版本)|项目回顾|\btimeline\b/u.test(text) ? 'timeline' : null
	if (history) {
		const name = raw.match(/^(.*?)项目(?:的)?(?:时间线|完成记录|归档记录)$/u)?.[1]
		const year = historyYear(phrase.toLowerCase(), today)
		return open(history, {...(name && !year ? projectReference(name) : {}), ...(year ? {year} : {})})
	}
	for (const [page, pattern] of views) {
		const match = pattern.exec(text)
		if (!match) continue
		const name = cleanName(raw.slice(0, match.index) || raw.slice(match.index + match[0].length))
		return open(page, projectReference(name))
	}
	const project = /^(?:项目\s*.+|project\s+.+|.+项目|.+ project)$/iu.test(raw)
	if (project && !/(?:所有|哪些|最近|当前有|全部|(?:日程|安排|日历|calendar|schedule).+项目)/iu.test(raw)) {
		return open('project', projectReference(raw))
	}
	if (/^(?:收件箱|inbox)$/iu.test(raw)) return open('project', {subject: 'Inbox'})
	for (const [page, pattern] of sections) {
		if (!pattern.test(text)) continue
		const name = sectionName(raw)
		return open(page, name ? {subject: name} : {})
	}
	if (sectionsRoot.test(text)) {
		const space = cleanName(raw.replace(/^(?:星图|星途)(?:空间)?|^compass(?: space)?\s*/iu, ''))
		return open('compass', space && space !== raw ? {subject: space} : {})
	}
	if (/笔记|文章|听写记录|录音记录|\bnotes?\b/u.test(text) && !/模型|设置/u.test(text)) return open('notes')
	const date = calendarSelection(input, today)
	if (date.invalid) return {kind: 'invalidDate'}
	if (date.at) return open('calendar', {...date, ...calendarProject(raw, today)})
	const schedule = scheduleWords.test(text) || (date.date ? justDate.test(text) || datedActivity.test(text) : Boolean(date.view))
	for (const [page, pattern] of shortcuts) {
		// The general task filter has no day or week constraint.
		if (page === 'open' && date.date && schedule) continue
		if (pattern.test(text)) return open(page)
	}
	if (schedule) return open('calendar', {...date, ...calendarProject(raw, today)})
	if (/^任务|任务清单|\btasks\b/u.test(text)) return open('open')
	return {kind: 'match', name: cleanName(raw)}
}
