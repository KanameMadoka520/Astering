// Suggested prompts only fill the draft. Always keep the selected profile.
export const starts = [
	{
		id: 'today',
		label: ['今天先做什么', 'Plan today'],
		prompt: [
			'列出我还未完成的任务，按优先级给我一个今天的安排建议。',
			'List my unfinished tasks and suggest a plan for today based on their priority.',
		],
	},
	{
		id: 'week',
		label: ['回顾本周', 'Review the week'],
		prompt: [
			'总结本周已完成的任务，再列出已逾期或三天内到期的任务。',
			'Summarize what I finished this week and list anything overdue or due in the next three days.',
		],
	},
	{
		id: 'break-down',
		label: ['拆解目标', 'Break down a goal'],
		prompt: [
			'帮我把以下目标拆成具体的任务，并建议各自的截止时间。我的目标是',
			'Break this goal into concrete tasks with suggested due dates. My goal is to ',
		],
	},
	{
		id: 'create',
		label: ['新建任务', 'Create a task'],
		prompt: [
			'帮我新建任务「整理本周工作总结」，截止时间是本周五下午六点。',
			'Create a task to write this week’s work summary, due this Friday at 6 PM.',
		],
	},
] satisfies { id: string; label: string[]; prompt: string[] }[]
export type Start = (typeof starts)[number]

export function outgoing(text: string, attachments: number, zh: boolean, onlyMetadata = false) {
	return (
		text.trim() ||
		(attachments
			? onlyMetadata
				? zh
					? '请核对这些文件的名称、类型和大小，等我给出操作指令。'
					: 'Please check the attached files’ names, types and sizes, then wait for my instructions.'
				: zh
					? '请查看这条消息附带的文件，并帮助我理解其中的内容。'
					: 'Please look at the attached files and help me understand their contents.'
			: '')
	)
}
