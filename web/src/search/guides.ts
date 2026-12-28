import type { Topic } from './progress'
export const titles = {
	basics: ['第一天用 Astering', 'Your first day'],
	ai: ['和阿罗娜协作', 'Work with Arona'],
	showcase: ['分享忙闲与日程', 'Share availability'],
}
type Step = { selector: string; title: string[]; copy: string[]; route?: string; menu?: boolean }
function step(selector: string, cn: string, body: string, en: string, detail: string): Step {
	return { selector, title: [cn, en], copy: [body, detail] }
}
function sidebar(path: string, cn: string, body: string, en: string, detail: string): Step {
	return { ...step('nav a[href="' + path + '"]', cn, body, en, detail), menu: true }
}
export const guides: Record<Topic, Step[]> = {
	basics: [
		{
			...sidebar(
				'/',
				'从工作台开始',
				'先查看待办，再点地图上的项目站点，只看这个项目的下一步。',
				'Start with your day',
				'Check open tasks. Select a map station to focus on one project.',
			),
			route: '/',
		},
		sidebar(
			'/projects',
			'项目与看板',
			'打开项目，在看板、列表、表格和甘特图之间切换。不同视图使用同一批任务。',
			'Projects and boards',
			'Switch between board, list, table and Gantt views of the same tasks.',
		),
		{
			...step(
				'[data-global-search]',
				'添加第一项任务',
				'在搜索中选「新建任务」，指定项目。可一次输入多行，在预览里核对时间和成员。',
				'Add a task',
				'Choose New task in search, pick a project and enter one task per line. Review times and members before saving.',
			),
			menu: true,
		},
		sidebar(
			'/tasks/by/upcoming',
			'别错过截止时间',
			'按日期查看近期事项。需要安排具体的时段时，到日历选择起止时间。',
			'Check deadlines',
			'Review what is due. Use the calendar to schedule a start and end time.',
		),
		sidebar(
			'/teams',
			'邀请团队',
			'先建立团队并添加成员，再从项目操作里设置共享。只授予需要的角色。',
			'Invite teammates',
			'Create a team and add people. Grant access from Project sharing, choosing the role they need.',
		),
		{
			...step(
				'[data-global-search]',
				'按名称查找',
				'按 Ctrl K 或 ⌘ K 唤起搜索。可选任务、项目、标签或团队，再用方向键和 Enter 打开。',
				'Find by name',
				'Use Ctrl K or ⌘ K. Filter tasks, projects, labels or teams, then use arrows and Enter.',
			),
			menu: true,
		},
		sidebar(
			'/ai',
			'找阿罗娜帮忙',
			'需要规划时，先用只读模板讨论。准备执行时再选择能写入目标项目的模板。',
			'Ask Arona',
			'Discuss a plan with a read-only profile. For edits, select a profile allowed to write to the target project.',
		),
		step(
			'.mast .identity',
			'账户与显示',
			'从头像进入个人设置，调整时区、默认项目和显示方式。',
			'Account and display',
			'Select your avatar for time zone, default project and appearance settings.',
		),
		{
			...step(
				'[data-global-guide]',
				'需要时重看',
				'这里可以重播所有指南。使用键盘时，离开输入框后按问号也能打开。',
				'Replay a guide',
				'All guides stay available here. Press ? outside a text field to replay.',
			),
			menu: true,
		},
	],
	ai: [
		{
			...step(
				'[data-ai-tab]',
				'模型与语音',
				'在个人设置中管理模型。与我共享的连接无需重复录入密钥。',
				'Models and speech',
				'Manage connections in your settings. Shared connections do not need a second API key.',
			),
			route: '/user/settings/ai',
		},
		step(
			'[data-connection-add]',
			'添加连接',
			'按服务商选文字或语音协议。核对端点和模型 ID，保存并测试连接。',
			'Add a connection',
			'Choose the provider protocol, check the endpoint and model ID, then save and test.',
		),
		step(
			'.ar-settings .ar-ui-fields select',
			'指定默认连接',
			'问答和语音可用不同模型。长时听写还要求连接支持实时识别。',
			'Select defaults',
			'Use different models for chat and speech. Long dictation also requires streaming support.',
		),
		step(
			'[data-mcp-tab]',
			'按需连接外部工具',
			'外部 MCP 连接单独配置。只为当前任务启用确实需要的工具。',
			'Connect external tools',
			'Set up MCP connections separately. Enable only the tools needed for this task.',
		),
		{
			...step(
				'.ar-desk [data-scenarios], .ar-desk .ar-profile',
				'选择模板与权限',
				'检查工作方式、允许的项目和审核策略。全权限也受你在项目中的角色限制。',
				'Choose a profile',
				'Check write access, allowed projects and the review policy. Your actual project role still applies.',
			),
			route: '/ai',
		},
		step(
			'.ar-desk .ar-composer .dictation-control',
			'语音输入',
			'点麦克风并允许录音。说完再点一次，核对转写文字后发送。',
			'Dictate',
			'Allow microphone access. Tap again when you finish, then check the text before sending.',
		),
		step(
			'.ar-desk .ar-composer',
			'开始对话',
			'说明目标、项目和时间范围。执行中也能补充要求。若暂无模型，在设置中添加连接或请管理员共享。',
			'Start a conversation',
			'Give a goal, project and time frame. You can steer as work continues. No model? Add one in settings or ask an admin to share one.',
		),
	],
	showcase: [
		{
			...step(
				'.showcase-editor .summary',
				'先看发布状态',
				'这里显示主页是否已公开。保存草稿不会立即改变访客看到的内容。',
				'Check publication',
				'See whether your page is live. Saving a draft does not change the public page.',
			),
			route: '/user/settings/showcase',
		},
		step(
			'.showcase-editor nav button:first-child',
			'时间与个人资料',
			'设置主页地址、展示时区和可用时间。避免写入私人联系方式。',
			'Hours and profile',
			'Choose a page address, display time zone and working hours. Leave out private contact details.',
		),
		step(
			'.showcase-editor nav button:nth-child(2)',
			'选择公开范围',
			'只选择要展示的项目。先使用忙闲模式，需要时再显示项目别名。',
			'Limit what is visible',
			'Include only the projects you want to share. Start with busy time and reveal aliases as needed.',
		),
		step(
			'.showcase-editor nav button:nth-child(4)',
			'自定义内容',
			'编辑 Markdown 或静态 HTML。任务别名可替换或隐藏个别项目里的具体事项。',
			'Customize the page',
			'Use Markdown or static HTML. Task rules can rename or hide individual events.',
		),
		step(
			'.showcase-editor footer .action.solid',
			'先看访客视角',
			'预览并核对日期和可见内容。修改草稿后需要重新生成预览。',
			'Preview as a visitor',
			'Check the dates and visible details. Changes to the draft require a fresh preview.',
		),
		step(
			'.showcase-editor footer .action.primary',
			'确认后发布',
			'发布后，知道链接的人可查看主页与公开 JSON。需要停止分享时，可随时撤下。',
			'Publish when ready',
			'People with the link can see your page and public JSON. Unpublish to stop sharing.',
		),
	],
}
export function position(
	anchor: Pick<DOMRect, 'top' | 'left' | 'bottom' | 'right'> | null,
	width: number,
	height: number,
	formWidth: number,
	formHeight: number,
) {
	const border = 10,
		space = 14
	const center = { x: (width - formWidth) / 2, y: (height - formHeight) / 2 }
	if (!anchor) return center
	const x = Math.min(Math.max(border, anchor.left), width - formWidth - border)
	const y = Math.min(Math.max(border, anchor.top), height - formHeight - border)
	if (anchor.right + space + formWidth <= width - border) return { x: anchor.right + space, y }
	if (anchor.bottom + space + formHeight <= height - border) return { x, y: anchor.bottom + space }
	if (anchor.top - space - formHeight >= border) return { x, y: anchor.top - space - formHeight }
	if (anchor.left - space - formWidth >= border) return { x: anchor.left - space - formWidth, y }
	return { ...center, y: anchor.top + anchor.bottom < height ? height - formHeight - border : border }
}
