// This guard is shared by partial captions, final navigation and draft handoff.
// Recognise an explicit refusal to act, not just a negative word in a title.
export function declinesAction(value: string) {
	const command = value
		.normalize('NFKC')
		.replace(/《[^》]*》|“[^”]*”|「[^」]*」|"[^"]*"/gu, '…')
		.replace(/([\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, '$1')
		.trim()
	return (
		/(?:不(?:打算|必|准备|考虑|需要|愿意|希望|要|想|用)|没(?:有)?(?:打算|想|说|叫|让|要求|准备|必要|计划)|不是(?:想|要|打算|让|叫|请|希望|准备)|别|禁止|不)(?:再|急着|忙着|先|现在|马上|直接|去|想|要|让你|叫你|请你|你|替我|给我|帮我|,\s*){0,4}(?:打开|开启|切换|切到|查看|看|跳|转到|进|返回|回|翻|去|滚动|找|搜|显示|导航|读|播放|录音|删|移除|创建|新建|增加|添加|改|清空|发|分享|共享|邀请|执行|调用|安排|提醒|保存)/u.test(
			command,
		) ||
		/\b(?:no need to|no intention of|not (?:asking|planning|looking|going) (?:you )?(?:to|on)|refrain from|rather not|(?:do )?not|don['’]?t|never)\s+(?:(?:please|actually|just|yet)\s+)?(?:(?:open|show|go|switch|find|load|scroll|bring|send|add|edit|start|record|play|call)(?:ing)?|(?:navigat|delet|remov|sav|shar|invit|creat|chang|updat)(?:e|ing)|stop(?:ping)?|run(?:ning)?)\b/iu.test(
			command,
		) ||
		/^(?:not now,?\s*)?no (?:calendar|notes?|drive|projects?|settings|compass|dashboard)(?: please)?[.?!]*$/iu.test(
			command,
		)
	)
}
