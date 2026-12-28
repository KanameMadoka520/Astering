// User-supplied label only. Session ownership and revocation always use the authenticated API.
const platforms = [
	['iPhone', 'iPhone'],
	['iPad', 'iPad'],
	['Android', 'Android'],
	['Windows', 'Windows'],
	['CrOS', 'ChromeOS'],
	['Macintosh', 'Mac'],
	['Linux', 'Linux'],
] as const
const browsers: readonly [RegExp, string][] = [
	[/\bEdg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
	[/\b(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
	[/\b(?:OPR|OPiOS)\/(\d+)/, 'Opera'],
	[/\bSamsungBrowser\/(\d+)/, 'Samsung Internet'],
	[/\bHeadlessChrome\/(\d+)/, 'Headless Chrome'],
	[/\b(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
]

export function sessionDevice(agent?: string): string | undefined {
	if (!agent?.startsWith('Mozilla/') || agent.length > 2048) return
	const platform = platforms.find(([token]) => agent.includes(token))?.[1]
	const label = (client: string, version: string) =>
		[platform, client + ' ' + version].filter(Boolean).join(' · ')
	for (const [pattern, name] of browsers) {
		const match = pattern.exec(agent)
		if (!match) continue
		const embedded = name === 'Chrome' && platform === 'Android' && /\bwv\b/.test(agent)
		return label(embedded ? 'WebView' : name, match[1])
	}
	const version = agent.includes('Safari/') && /\bVersion\/(\d+)/.exec(agent)
	if (version) return label('Safari', version[1])
}
