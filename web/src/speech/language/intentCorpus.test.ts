// Adapted from Astering .81 frontend/src/helpers/navigation/intentCorpus.test.ts.
import { describe, expect, it } from 'vitest'

import { parseCommand, unclearOpening } from './parse'

// Public synthetic corpus. The phrases are also suitable for replay through
// the optional worker. Keep the date fixed and check qualifiers, not just pages.
const today = '2026-03-19'

describe('common Mandarin voice requests before any remote model or account lookup', () => {
	it.each([
		['回到工作台', { page: 'home' }],
		['打开一下我的日历', { page: 'calendar' }],
		['明天有什么安排', { page: 'calendar', date: '2026-03-20' }],
		['我后天上午十点半有空吗', { page: 'calendar', date: '2026-03-21', at: '10:30' }],
		['把日历切到周视图', { page: 'calendar', view: 'week' }],
		['我今天的待办', { page: 'today' }],
		['有没有过期的任务', { page: 'overdue' }],
		['我最近还有哪些事要办', { page: 'upcoming' }],
		['显示所有未完成的任务', { page: 'open' }],
		['进入项目列表', { page: 'projects' }],
		['帮我打开文件库', { page: 'drive' }],
		['请回到我的笔记', { page: 'notes' }],
		['我想跟阿罗娜聊聊', { page: 'arona' }],
		['打开场景与偏好', { page: 'aronaPreferences' }],
		['查看定时任务', { page: 'automations' }],
		['我应该在哪里配置模型', { page: 'models' }],
		['去语音识别设置', { page: 'speech' }],
		['我想看一下通知设置', { page: 'push' }],
		['进入我的团队', { page: 'teams' }],
		['带我回到偏好设置', { page: 'settings' }],
		['打开星图', { page: 'compass' }],
		['我写下的那些愿景', { page: 'vision' }],
		['翻到星图的札记', { page: 'journal' }],
		['想看看回忆', { page: 'memory' }],
		['打开星图中的原则', { page: 'principle' }],
		['把行动纲领调出来', { page: 'action' }],
		['查看存储空间', { page: 'storage' }],
		['我想看看头像', { page: 'profile' }],
		['我登录了哪些设备', { page: 'sessions' }],
		['账户邮箱在哪儿', { page: 'email' }],
		['请打开校园建设项目', { page: 'project', subject: '校园建设' }],
		['显示校园建设项目的看板', { page: 'board', subject: '校园建设' }],
		['帮我翻到春季活动项目的表格', { page: 'table', subject: '春季活动' }],
		['打开春季活动的甘特图', { page: 'gantt', subject: '春季活动' }],
		['看看校园建设项目的历史版本', { page: 'versions', subject: '校园建设' }],
		['打开任务准备教材', { page: 'task', subject: '准备教材' }],
		['请打开一篇叫教学计划的笔记', { page: 'note', subject: '教学计划' }],
		['查看笔记天气记录', { page: 'note', subject: '天气记录' }],
		['看一下已归档的项目', { page: 'lifecycle' }],
		['项目时间线', { page: 'timeline' }],
		['打开我网盘里面置顶的文件', { page: 'drivePinned' }],
		['我想看看云盘的回收站', { page: 'driveTrash' }],
		['看一下当前项目的共享权限', { page: 'projectSharing', current: true }],
		['我想看校园建设项目的背景', { page: 'projectBackground', subject: '校园建设' }],
		['帮我打开春季活动项目里的任务采购器材', { page: 'task', subject: '采购器材', inProject: '春季活动' }],
		['打开春季活动的看板，准备中这一列', { page: 'board', subject: '春季活动', focus: { name: '准备中' } }],
		['打开最近更新的笔记', { page: 'notes', lookup: { filter: 'latest' } }],
		[
			'今天上午的录音',
			{ page: 'notes', lookup: { filter: 'recorded', date: '2026-03-19', dayPart: 'morning' } },
		],
		['打开最近一次录音', { page: 'notes', lookup: { filter: 'latest_recording' } }],
		['帮我查一下昨天的笔记', { page: 'notes', lookup: { filter: 'activity', date: '2026-03-18' } }],
		['找一篇关于航天的文章', { page: 'notes', lookup: { topic: '航天' } }],
		[
			'昨天提到预算的那段录音',
			{ page: 'notes', lookup: { filter: 'recorded', topic: '预算', inTranscript: true } },
		],
	] as const)('keeps the intended resource, view and scope of %s', (words, target) => {
		expect(unclearOpening(words)).toBe(false)
		expect(parseCommand(words, today)).toMatchObject({ kind: 'open', target })
	})

	it.each([
		'不要打开日历',
		'不需要看项目了',
		'请帮我新增一个任务',
		'把这篇笔记整理一下',
		'删除项目里的所有任务',
		'别打开网盘',
		'请把任务标记为完成',
		'帮我把项目分享给同事',
	])('does not execute or reclassify %s as a page request', (words) => {
		expect(['decline', 'restate', 'blocked', 'clarify', 'cancel']).toContain(parseCommand(words, today).kind)
	})
})
