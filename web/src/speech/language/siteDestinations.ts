import type { Destination, Target } from './parse'

const wellnessTabs: [Destination, RegExp][] = [
	['wellnessSleep', /睡眠(?:记录|页面)?|sleep(?: log)?/iu],
	['wellnessTrends', /趋势|trends?/iu],
	['wellnessReviews', /复盘|reviews?/iu],
	['wellnessCircle', /朋友圈|circle/iu],
	['wellnessSettings', /设置|settings/iu],
]

const shortcuts: [Destination, RegExp][] = [
	['notesIncoming', /^(?:别人共享给我的笔记|共享给我的笔记|与我共享的笔记|notes shared with me)$/iu],
	['notesShared', /^(?:共享笔记|协作笔记|协作中的笔记|shared notes|collaborative notes)$/iu],
	['wellness', /^(?:休养生息(?:日常|日记)?|wellness(?: journal)?)$/iu],
	['wellnessSleep', /^(?:睡眠记录|sleep (?:diary|log))$/iu],
	['driveTemporary', /^(?:临时文件|暂存文件|暂存区|temporary files|drive temporary)$/iu],
	['driveOrphan', /^(?:(?:孤立|孤儿|未被?引用|没(?:有)?(?:被(?:任何地方)?)?引用)的?(?:文件|附件)|unreferenced (?:files|attachments)|orphan(?:ed)? (?:files|attachments)|drive orphans)$/iu],
	['driveTeam', /^(?:团队文件|团队网盘|项目文件|team files|team drive)$/iu],
	['timeTracking', /^(?:工时追踪|工时记录|计时记录|time tracking|tracked time)$/iu],
	['notifications', /^(?:通知中心|站内通知|notification center|notifications)$/iu],
	['feeds', /^(?:订阅源|日历订阅|calendar subscriptions|feeds)$/iu],
	['caldav', /^caldav(?: settings)?$/iu],
	['totp', /^(?:两步验证设置|双因素认证设置|two.factor authentication settings|totp settings)$/iu],
]

const driveTypes: [NonNullable<Target['fileType']>, RegExp][] = [
	['image', /图片|照片|images?|photos?/iu],
	['video', /视频|videos?/iu],
	['audio', /音频|声音文件|audio(?: files?)?/iu],
	['document', /文档|documents?/iu],
	['archive', /压缩包|压缩文件|archives?|zip files?/iu],
	['other', /其他(?:文件)?|other files/iu],
]

const driveViews: [Destination, RegExp][] = [
	['driveTeam', /(?:团队|项目)(?:文件)?|team(?: files?)?/iu],
	['driveTemporary', /(?:临时|暂存区?)(?:文件)?|temporary(?: files?)?/iu],
	['driveOrphan', /(?:孤立|孤儿|未被?引用|没(?:有)?(?:被(?:任何地方)?)?引用)的?(?:文件|附件)?|unreferenced(?: files?| attachments?)?|orphaned (?:files|attachments)|orphans?/iu],
	['driveTrash', /回收站|trash(?:ed files)?|recycle bin/iu],
	['drivePinned', /置顶|pinned(?: files?)?/iu],
]

const whole = (pattern: RegExp, value: string) => {
	const match = pattern.exec(value)
	return match?.[0] === value
}

const driveFile =
	/^(?:网盘|云盘|文件库)(?:里(?:面)?的?)?\s*(?:文件\s*)?([#＃][\d零〇一二两三四五六七八九十]+|编号\s*[\d零〇一二两三四五六七八九十]+|[“「"](.+)[”」"])$/iu
const englishDriveFile = /^(?:drive file|file in (?:the )?drive)\s+(#\d+|id\s*\d+|["“](.+)["”])$/iu

export function quotedDriveFile(raw: string) {
	return (driveFile.exec(raw) ?? englishDriveFile.exec(raw))?.[2]
}

export function namedSurface(
	raw: string,
	project: (title: string) => Pick<Target, 'subject' | 'current'>,
): Target | 'clarify' | undefined {
	for (const [page, pattern] of shortcuts) if (pattern.test(raw)) return { page }
	const tab = /^(?:休养生息(?:的)?|wellness\s+)(.+)$/iu.exec(raw)?.[1]
	if (tab) {
		const match = wellnessTabs.find(([, pattern]) => whole(pattern, tab))
		if (match) return { page: match[0] }
	}
	const byProject =
		/^项目(.+?)(?:的|里面?的?|中的?)(.+)$/u.exec(raw) ??
		/^(.*?)项目(?:的|里(?:面)?的?|中的?)?(?:网盘)?(.+)$/u.exec(raw) ??
		/^project (.+?) (files)$/iu.exec(raw) ??
		/^(.+?) project(?:['’]s)? (files)$/iu.exec(raw)
	const inProject =
		/^(.+?) (?:in|for) (?:the )?project (.+)$/iu.exec(raw) ??
		/^(.+?) (?:in|for) (?:the )?(.+?) project$/iu.exec(raw)
	if (byProject || inProject) {
		const name = byProject?.[1] ?? inProject![2]
		const descriptor = byProject?.[2] ?? inProject![1]
		const fileType = driveTypes.find(([, pattern]) => whole(pattern, descriptor))?.[0]
		if (fileType || /^(?:文件(?:列表)?|files)$/iu.test(descriptor)) {
			const target = project(name)
			return target.subject || target.current
				? { page: 'driveProject', ...target, ...(fileType ? { fileType } : {}) }
				: 'clarify'
		}
	}
	const file = driveFile.exec(raw) ?? englishDriveFile.exec(raw)
	if (file) return { page: 'driveFile', subject: file[2] ?? file[1] }
	const filtered =
		/^(?:我的)?(?:网盘|云盘|文件库)(?:里(?:面)?的?|的|\s+)?(.+)$/u.exec(raw)?.[1] ??
		/^drive\s+(.+)$/iu.exec(raw)?.[1] ??
		/^(.+?)\s+in (?:the )?drive$/iu.exec(raw)?.[1]
	if (!filtered) return
	const [view, scope] = driveViews.find(([, pattern]) => pattern.test(filtered)) ?? ['drive', undefined]
	const rest = scope ? filtered.replace(scope, '').replace(/^(?:里(?:面)?的?|的|\s+)|\s+$/gu, '') : filtered
	if (!rest && view !== 'drive') return { page: view }
	if (/^(?:文件|files)$/iu.test(rest) && view !== 'drive') return { page: view }
	const fileType = driveTypes.find(([, pattern]) => whole(pattern, rest))?.[0]
	if (fileType) return { page: view, fileType }
	// A recognized scope with extra words must not silently open the whole Drive.
	if (scope) return 'clarify'
}
