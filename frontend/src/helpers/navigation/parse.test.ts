import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'

import {calendarSelection, periodDate, spokenNumber} from './dates'
import {parseCommand, searchKey, type Target} from './parse'

const today = '2026-12-20'

describe('voice and typed navigation', () => {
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

	it('understands follow-up answers and local controls', () => {
		expect(parseCommand('第二个。', today)).toEqual({kind: 'pick', index: 1})
		expect(parseCommand('the third one', today)).toEqual({kind: 'pick', index: 2})
		expect(parseCommand('取消', today)).toEqual({kind: 'cancel'})
		expect(parseCommand('啊， 回上一页。', today)).toEqual({kind: 'back'})
		expect(parseCommand('把屏幕往下翻一点。', today)).toEqual({kind: 'scroll', direction: 'down'})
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
