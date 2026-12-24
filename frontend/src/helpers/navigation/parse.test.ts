import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'

import {calendarSelection, periodDate, spokenNumber} from './dates'
import {parseCommand, searchKey, type Target} from './parse'

const today = '2026-12-20'

describe('voice and typed navigation', () => {
	it('uses an explicit corrected destination without accepting an unsafe or abandoned request', () => {
		for (const text of ['打开日历，不对，打开网盘。', '打开笔记我是说网盘', 'Open notes, I mean, open drive.']) {
			expect(parseCommand(text, today)).toMatchObject({kind: 'open', target: {page: 'drive'}})
		}
		expect(parseCommand('打开日历，不对。', today)).toEqual({kind: 'decline'})
		expect(parseCommand('打开网盘，不对，停止录音', today)).toEqual({kind: 'cancel'})
		expect(parseCommand('删除昨天的项目，不对，打开笔记', today)).toEqual({kind: 'blocked'})
		expect(parseCommand('打开日历，说错了，删除项目', today)).toEqual({kind: 'blocked'})
		expect(parseCommand('打开笔记《我是说日历》', today)).toMatchObject({target: {page: 'note', subject: '我是说日历'}})
	})

	it.each([
		'不是这个。', '不对，不是这个', '不要选这个', '别选第二个', '不是那一篇', '不选这个',
		'不对', '先别打开它', '不是', '不是这个项目', '选错了', 'Not this one', 'no, not that one', 'None of these',
	])('treats a declined suggestion as local feedback: %s', words => {
		expect(parseCommand(words, today)).toEqual({kind: 'decline'})
	})

	it('keeps homophones and questions distinct from confirmation', () => {
		for (const words of ['又是这个。', '你选这个', '也选这个', '是这个吗？', '就是这个？', '就选这个?', '这个吗', 'That one?', '第二个？', 'First?']) {
			expect(parseCommand(words, today)).toEqual({kind: 'clarify'})
		}
		expect(parseCommand('就是这个。', today)).toEqual({kind: 'confirm'})
		expect(parseCommand('打开笔记《不是这个》', today)).toMatchObject({
			kind: 'open',
			target: {page: 'note', subject: '不是这个'},
		})
	})

	it('pans tables without turning global requests or board commands into table controls', () => {
		expect(parseCommand('向右翻', today, 'table')).toEqual({kind: 'tablePan', direction: 'right'})
		expect(parseCommand('scroll left', today, 'table')).toEqual({kind: 'tablePan', direction: 'left'})
		expect(parseCommand('表格往左滑一下', today, 'table')).toEqual({kind: 'tablePan', direction: 'left'})
		expect(parseCommand('向右翻', today)).not.toMatchObject({kind: 'tablePan'})
		expect(parseCommand('下一列', today, 'board')).toEqual({kind: 'column', move: 'next'})
	})

	it.each([
		['预览正文', 'preview'],
		['进入阅读模式', 'preview'],
		['显示预览', 'preview'],
		['退出预览', 'article'],
		['回到正文', 'article'],
		['查看转录记录', 'transcript'],
		['show me the transcript', 'transcript'],
		['preview the note', 'preview'],
		['go to the article', 'article'],
	])('treats %s as a local section shortcut only in Notes', (phrase, section) => {
		expect(parseCommand(phrase, today, 'notes')).toEqual({kind: 'noteSection', section})
		expect(parseCommand(phrase, today)).not.toMatchObject({kind: 'noteSection'})
	})

	it('keeps section names in explicit titles and never treats them as recording controls', () => {
		expect(parseCommand('打开笔记《预览》', today, 'notes')).toEqual({
			kind: 'open',
			target: {page: 'note', subject: '预览'},
		})
		expect(parseCommand('不要显示正文', today, 'notes')).toEqual({kind: 'blocked'})
		expect(parseCommand('停止录音', today, 'notes')).toEqual({kind: 'cancel'})
	})

	it.each([
		'请打开笔记，然后打开《实验计划》',
		'进入笔记，再点开那篇叫实验计划的文章',
		'帮我打开笔记里面的实验计划',
		'进去笔记，然后打开叫实验计划的那篇文章',
		'打开笔记本里名为实验计划的笔记',
		'打开实验计划这篇文章',
	])('treats a section and its article as one destination %s', command => {
		expect(parseCommand(command, today)).toEqual({
			kind: 'open',
			target: {
				page: 'note',
				subject: '实验计划',
			},
		})
	})

	it('understands the visible note order and retains the multi-action guard', () => {
		expect(parseCommand('翻到笔记第二页', today)).toEqual({kind: 'notePage', page: 2})
		expect(parseCommand('打开笔记里的第二篇', today)).toEqual({kind: 'noteIndex', position: 2})
		expect(parseCommand('打开笔记里面的第一个', today)).toEqual({kind: 'noteIndex', position: 1})
		expect(parseCommand('我想看笔记下面第三篇', today)).toEqual({kind: 'noteIndex', position: 3})
		expect(parseCommand('接着读下一篇笔记', today, 'notes')).toEqual({kind: 'noteStep', unit: 'note', direction: 1})
		expect(parseCommand('打开笔记，翻到第二页', today)).toEqual({kind: 'notePage', page: 2})
		expect(parseCommand('打开第三篇', today, 'notes')).toEqual({kind: 'noteIndex', position: 3})
		expect(parseCommand('下一篇', today, 'notes')).toEqual({kind: 'noteStep', unit: 'note', direction: 1})
		expect(parseCommand('上一页', today, 'notes')).toEqual({kind: 'noteStep', unit: 'page', direction: -1})
		expect(parseCommand('打开笔记，然后打开网盘', today)).toEqual({kind: 'blocked'})
		expect(parseCommand('打开笔记，然后打开《实验计划》并删除文章', today)).toEqual({kind: 'blocked'})
		expect(parseCommand('暂停语音控制', today)).toEqual({kind: 'cancel'})
	})

	it('understands spoken stop and control settings requests without enabling a service', () => {
		for (const text of ['暂停一下', '请停下来', '先关掉语音控制', '停一下', '停止听写']) {
			expect(parseCommand(text, today)).toEqual({kind: 'cancel'})
		}
		for (const text of ['打开语音控制的设置', '语音控制设置', 'Open voice control settings']) {
			expect(parseCommand(text, today)).toEqual({kind: 'voiceSettings'})
		}
		expect(parseCommand('语音识别的设置', today)).toMatchObject({target: {page: 'speech'}})
		expect(parseCommand('不要打开语音控制设置', today)).toEqual({kind: 'blocked'})
		expect(parseCommand('也没打开那个项目', today)).toEqual({kind: 'blocked'})
	})

	it.each(['en', 'zh-CN'])('opens every %s sample without sending it to a model', lang => {
		const path = new URL('../../i18n/lang/' + lang + '.json', import.meta.url)
		const copy: typeof import('@/i18n/lang/en.json')['voiceNav'] = JSON.parse(readFileSync(fileURLToPath(path), 'utf8')).voiceNav
		const samples = [
			[copy.exampleCalendar, 'calendar'],
			[copy.exampleBoard, 'board'],
			[copy.exampleProject.replace('{project}', 'Research'), 'board'],
			[copy.exampleCompass, 'principle'],
			[copy.exampleNotes, 'notes'],
			[copy.exampleOverdue, 'overdue'],
			[copy.exampleDrive, 'drive'],
			[copy.exampleTime, 'calendar'],
			[copy.exampleHistory, 'lifecycle'],
			[copy.examplePreferences, 'aronaPreferences'],
			[copy.exampleAutomations, 'automations'],
			[copy.exampleSpeech, 'speech'],
			[copy.exampleStorage, 'storage'],
		]
		for (const [command, page] of samples) {
			expect(parseCommand(command, today), command).toMatchObject({kind: 'open', target: {page}})
		}
		expect(parseCommand(copy.exampleTime, today)).toMatchObject({target: {date: '2026-12-21', at: '15:00'}})
		expect(parseCommand(copy.exampleHistory, today)).toMatchObject({target: {year: 2025}})
	})

	it.each<[string, Target]>([
		['哎， 我去看明天的安排。', {page: 'calendar', date: '2026-12-21', view: 'day'}],
		['打开我的笔记。', {page: 'notes'}],
		['帮我看他一下周的日程。', {page: 'calendar', date: '2026-12-27', view: 'week'}],
		['打开星图里的行动纲领。', {page: 'action'}],
		['回到工作台。', {page: 'home'}],
		['带我去星图。', {page: 'compass'}],
		['帮我打开研究计划的看吧。', {page: 'board', subject: '研究计划'}],
		['王国打开研究计划的看板。', {page: 'board', subject: '研究计划'}],
		['去模型设置。', {page: 'models'}],
		['打开阿罗娜的场景与偏好', {page: 'aronaPreferences'}],
		['Show my assistant preferences', {page: 'aronaPreferences'}],
		['现在我想看我的网盘。', {page: 'drive'}],
		['打开项目历史版本。', {page: 'versions'}],
		['我想看看我最近有什么事情要做。', {page: 'upcoming'}],
		['把日翻到下个月。', {page: 'calendar', date: '2027-01-20', view: 'month'}],
		['看一下我的自动化。', {page: 'automations'}],
		['那我打开阿罗纳。', {page: 'arona'}],
		['打开实验室的干特土。', {page: 'gantt', subject: '实验室'}],
		['打开我昨天写的笔记。', {page: 'notes'}],
		['打开项目列表。', {page: 'projects'}],
		['这周我有哪些事情', {page: 'calendar', date: today, view: 'week'}],
		['看我有哪些任务逾期了', {page: 'overdue'}],
		['我想知道我的文件放哪儿了', {page: 'drive'}],
		['我想看一下那个明天的安排。', {page: 'calendar', date: '2026-12-21', view: 'day'}],
		['日历翻到下周三', {page: 'calendar', date: '2026-12-23', view: 'day'}],
		['日历翻到明天下午三点半', {page: 'calendar', date: '2026-12-21', view: 'day', at: '15:30'}],
		['明早九点的安排', {page: 'calendar', date: '2026-12-21', view: 'day', at: '09:00'}],
		['今天下午三点的任务', {page: 'calendar', date: today, view: 'day', at: '15:00'}],
		['下周五下午两点一刻', {page: 'calendar', date: '2026-12-25', view: 'day', at: '14:15'}],
		['周一早上八点零五分', {page: 'calendar', date: '2026-12-21', view: 'day', at: '08:05'}],
		['日历明天17：30', {page: 'calendar', date: '2026-12-21', view: 'day', at: '17:30'}],
		['Show my calendar tomorrow at 3:15 pm', {page: 'calendar', date: '2026-12-21', view: 'day', at: '15:15'}],
		['Calendar 2027-01-03 21:00', {page: 'calendar', date: '2027-01-03', view: 'day', at: '21:00'}],
		['go to my calendar at 12 am', {page: 'calendar', date: today, view: 'day', at: '00:00'}],
		['明年一月三号有空吗', {page: 'calendar', date: '2027-01-03', view: 'day'}],
		['实验室项目明天的日程', {page: 'calendar', subject: '实验室', date: '2026-12-21', view: 'day'}],
		['收件箱', {page: 'project', subject: 'Inbox'}],
		['带我去极昼之境项目', {page: 'project', subject: '极昼之境'}],
		['打开项目研发一组', {page: 'project', subject: '研发一组'}],
		['打开看板', {page: 'board'}],
		['打开当前项目的看板', {page: 'board', current: true}],
		['当前项目的任务', {page: 'list', current: true}],
		['打开研究计划项目里的任务列表', {page: 'list', subject: '研究计划'}],
		['show me tasks in the current project', {page: 'list', current: true}],
		['打开项目里的看板', {page: 'board'}],
		['日历研发的表格视图', {page: 'table', subject: '日历研发'}],
		['我想看星图里的原则', {page: 'principle'}],
		['星图空间自由之路的札记', {page: 'journal', subject: '自由之路'}],
		['回忆', {page: 'memory'}],
		['去年的项目时间线', {page: 'timeline', year: 2025}],
		['去年完成的项目', {page: 'lifecycle', year: 2025}],
		['我去年完成的项目', {page: 'lifecycle', year: 2025}],
		['项目完成与归档记录', {page: 'lifecycle'}],
		['打开任务「给老师回电话」', {page: 'task', subject: '给老师回电话'}],
		['打开研究计划项目里的任务整理数据', {page: 'task', subject: '整理数据', inProject: '研究计划'}],
		['研究计划项目里的整理数据任务', {page: 'task', subject: '整理数据', inProject: '研究计划'}],
		['当前项目中的任务编号三十二', {page: 'task', subject: '编号三十二', current: true}],
		['Open task Collect data in the Research project', {page: 'task', subject: 'Collect data', inProject: 'Research'}],
		['打开备课的笔记', {page: 'note', subject: '备课'}],
		['打开我的登录设备', {page: 'sessions'}],
		['去手机通知设置', {page: 'push'}],
		['带我去 M C P 连接页面', {page: 'mcp'}],
		['带我去语音识别模型配置', {page: 'speech'}],
		['请问我的文件用了多少存储空间？', {page: 'storage'}],
		['今天有什么任务', {page: 'today'}],
		['我明天有什么待办', {page: 'calendar', date: '2026-12-21', view: 'day'}],
		['请问下周有哪些待处理的任务', {page: 'calendar', date: '2026-12-27', view: 'week'}],
		['这周周五有没有时间开会', {page: 'calendar', date: '2026-12-18', view: 'day'}],
		['下周星期二的日程', {page: 'calendar', date: '2026-12-22', view: 'day'}],
		['帮我看一下我还没完成的任务', {page: 'open'}],
		['查查那些还没办完的事情', {page: 'open'}],
		['最近有什么要交的', {page: 'upcoming'}],
		['我有哪些事情过了截止时间', {page: 'overdue'}],
		['给我看看之前传过的文件', {page: 'drive'}],
		['来看看实验室的甘特图', {page: 'gantt', subject: '实验室'}],
		['去星图看看我写的原则', {page: 'principle'}],
		['星图的行动纲领', {page: 'action'}],
		['打开星图空间自由之路中的愿景', {page: 'vision', subject: '自由之路'}],
		['打开笔记《今天的会议》', {page: 'note', subject: '今天的会议'}],
		['打开任务「下周的待办」', {page: 'task', subject: '下周的待办'}],
		['打开笔记本', {page: 'notes'}],
		['What are my unfinished tasks?', {page: 'open'}],
		['show me my to-dos for tomorrow', {page: 'calendar', date: '2026-12-21', view: 'day'}],
		['Open task "Today’s notes"', {page: 'task', subject: 'Today’s notes'}],
		['我有哪些任务未完成', {page: 'open'}],
		['Show my calendar next Wednesday', {page: 'calendar', date: '2026-12-23', view: 'day'}],
		['Open the Research Lab board', {page: 'board', subject: 'Research Lab'}],
		['go to the board for Research', {page: 'board', subject: 'Research'}],
		['Show me my projects', {page: 'projects'}],
		['open note Demo', {page: 'note', subject: 'Demo'}],
		['open task #42', {page: 'task', subject: '#42'}],
		['open overdue tasks', {page: 'overdue'}],
		['show the calendar for Project Demo', {page: 'calendar', subject: 'Demo'}],
		['Calendar for 2027-01-03', {page: 'calendar', date: '2027-01-03', view: 'day'}],
		['Show my calendar for tomorrow', {page: 'calendar', date: '2026-12-21', view: 'day'}],
		['speech settings', {page: 'speech'}],
		['打开公开主页', {page: 'showcase'}],
		['where are my principles?', {page: 'principle'}],
	])('parses %s', (command, target) => {
		expect(parseCommand(command, today)).toEqual({kind: 'open', target})
	})

	it.each(['删除我的项目', '帮我创建任务', '不要跳转到这里。', '打开网址 https://example.org',
		'执行MCP工具', '打开主页然后打开笔记', '我要发送邮件', 'Do not open projects',
		'请别翻到我的网盘', '不要帮我打开笔记', '日历和网盘', '日历并打开项目', 'Calendar and drive',
		'delete notes', 'open javascript:alert(1)', 'open //outside.net', 'token: abc',
		'打开日历\n秘密', ' ', 'x'.repeat(241)])('refuses %s', command => {
		expect(parseCommand(command, today)).toEqual({kind: 'blocked'})
	})

	it('keeps the original project name for matching', () => {
		expect(parseCommand('请帮我打开 GEO Luna - WebGIS！', today)).toEqual({kind: 'match', name: 'GEO Luna - WebGIS'})
		expect(searchKey('GEO Luna - WebGIS')).toBe(searchKey('ＧＥＯLuna-WebGIS'))
	})

	it('understands relative commands only on the page that supports them', () => {
		for (const text of ['下一列', '翻到下一列', '下一个栏目', '继续下一列', 'the next column', 'go to the next lane']) {
			expect(parseCommand(text, today, 'board')).toEqual({kind: 'column', move: 'next'})
			expect(parseCommand(text, today, 'calendar').kind).not.toBe('column')
		}
		expect(parseCommand('上一列', today, 'board')).toEqual({kind: 'column', move: 'previous'})
		expect(parseCommand('切换到上一栏目', today, 'board')).toEqual({kind: 'column', move: 'previous'})
		expect(parseCommand('切到第一个栏目', today, 'board')).toEqual({kind: 'column', index: 0})
		expect(parseCommand('去第三列', today, 'board')).toEqual({kind: 'column', index: 2})
		expect(parseCommand('column 10', today, 'board')).toEqual({kind: 'column', index: 9})
		expect(parseCommand('跳到已完成那一列', today, 'board')).toEqual({kind: 'column', name: '已完成'})
		expect(parseCommand('跳到归档那个栏目', today, 'board')).toEqual({kind: 'column', name: '归档'})
		expect(parseCommand('项目列表', today, 'board')).toMatchObject({target: {page: 'projects'}})
		expect(parseCommand('列表视图', today, 'board')).toMatchObject({target: {page: 'list'}})
		expect(parseCommand('往后翻一天', today, 'calendar')).toEqual({kind: 'calendarStep', unit: 'day', direction: 1})
		expect(parseCommand('向前一个月', today, 'calendar')).toEqual({kind: 'calendarStep', unit: 'month', direction: -1})
		expect(parseCommand('下一页', today, 'calendar')).toEqual({kind: 'calendarStep', unit: 'page', direction: 1})
		for (const text of ['上一页', '翻到上一页', '往前翻页', '往前翻一页', 'previous page']) {
			expect(parseCommand(text, today, 'calendar')).toEqual({kind: 'calendarStep', unit: 'page', direction: -1})
		}
		expect(parseCommand('上一页', today, 'board')).toEqual({kind: 'back'})
		expect(parseCommand('前天', today, 'calendar')).toMatchObject({target: {date: '2026-12-18'}})
		expect(parseCommand('大前天的日程', today)).toMatchObject({target: {date: '2026-12-17'}})
		expect(parseCommand('The day before yesterday', today)).toMatchObject({target: {date: '2026-12-18'}})
		expect(parseCommand('返回上一页', today, 'calendar')).toEqual({kind: 'back'})
		expect(parseCommand('明天', today, 'calendar')).toMatchObject({target: {date: '2026-12-21'}})
		expect(parseCommand('删除第三列', today, 'board')).toEqual({kind: 'blocked'})
	})

	it.each(['en', 'zh-CN'])('understands the two contextual examples in %s', lang => {
		const path = new URL('../../i18n/lang/' + lang + '.json', import.meta.url)
		const copy = JSON.parse(readFileSync(fileURLToPath(path), 'utf8')).voiceNav
		expect(parseCommand(copy.exampleColumn, today, 'board')).toEqual({kind: 'column', move: 'last'})
		expect(parseCommand(copy.exampleTurn, today, 'calendar')).toEqual({kind: 'calendarStep', direction: 1, unit: 'week'})
	})

	it('understands follow-up answers and local controls', () => {
		expect(parseCommand('第二个。', today)).toEqual({kind: 'pick', index: 1})
		expect(parseCommand('第二个第二个', today)).toEqual({kind: 'pick', index: 1})
		expect(parseCommand('第二个，第二个。', today)).toEqual({kind: 'pick', index: 1})
		expect(parseCommand('第二个，第一个', today).kind).not.toBe('pick')
		expect(parseCommand('笔记《第二个第二个》', today)).toMatchObject({target: {subject: '第二个第二个'}})
		expect(parseCommand('我要第二个。', today)).toEqual({kind: 'pick', index: 1})
		expect(parseCommand('就第一个吧', today)).toEqual({kind: 'pick', index: 0})
		expect(parseCommand('请给我打开第三个', today)).toEqual({kind: 'pick', index: 2})
		expect(parseCommand('Please pick the third one', today)).toEqual({kind: 'pick', index: 2})
		expect(parseCommand('就是这个', today)).toEqual({kind: 'confirm'})
		expect(parseCommand('Yes', today)).toEqual({kind: 'confirm'})
		expect(parseCommand('去看上一个页面', today)).toEqual({kind: 'back'})
		expect(parseCommand('Go back to the previous page', today)).toEqual({kind: 'back'})
		expect(parseCommand('the third one', today)).toEqual({kind: 'pick', index: 2})
		expect(parseCommand('取消', today)).toEqual({kind: 'cancel'})
		expect(parseCommand('啊， 回上一页。', today)).toEqual({kind: 'back'})
		expect(parseCommand('把屏幕往下翻一点。', today)).toEqual({kind: 'scroll', direction: 'down'})
	})

	it.each(['今天的天气怎么样', '明天会下雨吗', '明天要吃什么', '我今天心情不错', 'How is the weather tomorrow?'])('does not open a calendar just because a sentence mentions a date: %s', command => {
		expect(parseCommand(command, today).kind).not.toBe('open')
	})
})

describe('calendar navigation in the account calendar', () => {
	it('supports spoken Chinese numerals and ISO dates', () => {
		expect(spokenNumber('两')).toBe(2)
		expect(spokenNumber('十一')).toBe(11)
		expect(spokenNumber('二十')).toBe(20)
		expect(spokenNumber('二〇二六')).toBe(2026)
		expect(spokenNumber('九十十')).toBeNaN()
		expect(calendarSelection('二〇二八年二月二十九日的日历', today).date).toBe('2028-02-29')
		expect(calendarSelection('2027-02-12', today).date).toBe('2027-02-12')
		expect(calendarSelection('大后天', today).date).toBe('2026-12-23')
		expect(calendarSelection('下个月二号', today).date).toBe('2027-01-02')
		expect(calendarSelection('last Friday', today).date).toBe('2026-12-11')
		expect(calendarSelection('周一', today).date).toBe('2026-12-21')
		expect(calendarSelection('this week', today).view).toBe('week')
		expect(calendarSelection('本周五的周视图', today)).toEqual({date: '2026-12-18', view: 'week'})
		expect(periodDate('nextMonth', '2028-01-31').date).toBe('2028-02-29')
		expect(periodDate('tomorrow', '2026-03-08').date).toBe('2026-03-09')
	})

	it.each(['2026-02-29', '下个月三十二号', '二月三十号', '11月31号', '0000-11-10', '明天25:00', '后天九点八十分', '13 PM'])('does not silently normalize %s', date => {
		expect(parseCommand('打开日历 ' + date, today).kind).toBe('invalidDate')
	})
})
