// A short reading aid for browser User-Agents, not an identity check. Only
// label known patterns and keep the original string available for inspection.
const clients: readonly [RegExp, string][] = [
	[/\bEdg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
	[/\b(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
	[/\bOPR\/(\d+)/, 'Opera'],
	[/\bSamsungBrowser\/(\d+)/, 'Samsung Internet'],
	[/\bwv\b.+\bChrome\/(\d+)/, 'WebView'],
	[/\b(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
	[/\bVersion\/(\d+).+\bSafari\//, 'Safari'],
]

const platforms: readonly [RegExp, string][] = [
	[/\biPhone\b/, 'iPhone'],
	[/\biPad\b/, 'iPad'],
	[/\bAndroid\b/, 'Android'],
	[/\bWindows\b/, 'Windows'],
	[/\bCrOS\b/, 'ChromeOS'],
	[/\bMacintosh\b/, 'Mac'],
	[/\bLinux\b/, 'Linux'],
]

export function sessionDevice(agent?: string): string | undefined {
	if (!agent?.startsWith('Mozilla/')) return
	for (const [pattern, name] of clients) {
		const match = pattern.exec(agent)
		if (match) {
			const os = platforms.find(([token]) => token.test(agent))?.[1]
			return [os, name + ' ' + match[1]].filter(Boolean).join(' · ')
		}
	}
}
