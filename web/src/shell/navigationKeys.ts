export const navigationPrefix = 'KeyG'
export const navigationKeys = {
	KeyO: { path: '/', name: 'overview', en: 'Open the workspace', zh: '打开工作台' },
	KeyU: { path: '/tasks/by/upcoming', name: 'upcoming', en: 'Open upcoming tasks', zh: '打开即将到期的任务' },
	KeyP: { path: '/projects', name: 'projects', en: 'Open projects', zh: '打开项目' },
	KeyA: { path: '/labels', name: 'labels', en: 'Open labels', zh: '打开标签' },
	KeyM: { path: '/teams', name: 'teams', en: 'Open teams', zh: '打开团队' },
} as const
