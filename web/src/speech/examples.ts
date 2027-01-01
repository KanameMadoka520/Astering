import type { Surface } from './language/controls'

const standard = [
	['calendar', '明天有什么安排', 'What’s on tomorrow?'],
	['table', '打开项目看板', 'Open the board'],
	['compass', '星图里的原则', 'Show my principles'],
	['book-open', '打开我的笔记', 'Open my notes'],
] as const
const reading = [
	['eye', '预览正文', 'Preview note'],
	['arrow-down', '下一屏', 'Page down'],
	['microphone', '查看转录记录', 'Show transcript'],
	['chevron-right', '下一篇', 'Next note'],
] as const
const groups = [
	[
		['clock', '有哪些逾期任务', 'Overdue tasks'],
		['folder', '打开我的网盘', 'Open my drive'],
		['calendar-check', '明天下午三点', 'Tomorrow at 3 pm'],
		['history', '去年完成的项目', "Last year's completed projects"],
	],
	[
		['sliders', '阿罗娜的偏好', 'Arona preferences'],
		['bolt', '查看自动化', 'Open automations'],
		['microphone', '语音识别设置', 'Speech settings'],
		['hard-drive', '查看存储空间', 'Check disk usage'],
	],
	[
		['book-open', '昨天写的笔记', 'Notes I wrote yesterday'],
		['microphone', '上周的录音', 'Recordings from last week'],
		['star', '网盘里置顶的文件', 'Pinned files in my Drive'],
		['table', '查看项目共享设置', 'Project sharing settings'],
	],
	[
		['calendar', '打开休养生息睡眠', 'Open wellness sleep'],
		['book-open', '打开共享给我的笔记', 'Open notes shared with me'],
		['folder', '网盘里的临时音频', 'Drive temporary audio'],
		['arrow-right', '前进', 'Go forward'],
	],
] as const

export const exampleCount = groups.length + 1

// Keep the samples independent of private titles, reading history and templates.
export function examples(index: number, surface: Surface, article: boolean) {
	if (index > 0 && index < exampleCount) return groups[index - 1]
	if (surface === 'notes' && article) return reading
	return [
		surface === 'calendar' ? (['calendar', '往后翻一周', 'Move one week ahead'] as const) : standard[0],
		surface === 'board' ? (['table', '翻到最后一列', 'Last column'] as const) : standard[1],
		surface === 'table' ? (['arrow-right', '向右翻', 'Pan right'] as const) : standard[2],
		surface === 'notes' ? (['book-open', '打开第一篇', 'Open first note'] as const) : standard[3],
	] as const
}
