// Playwright serializes this whole function into the measured document. Keep
// raw entry names inside the browser and export only fixed categories and files
// that the runner found in the immutable public build directory.
export function collectBoardWaterfall({ clockOrigin, navStart, boardAt, publicAssets }) {
	const navigationOffset = performance.timeOrigin - clockOrigin - navStart
	const boardReady = boardAt - navStart - navigationOffset
	const details = window.longBodyTimings()
	const names = ['first', 'adjacent', 'reopen']
	if (
		!Number.isFinite(boardReady) ||
		boardReady <= 0 ||
		details.length !== names.length ||
		details.some(({ up, primary, body }, i) => {
			const previous = i === 0 ? boardReady : details[i - 1].body
			return !(up > previous && primary >= up && body >= primary)
		})
	)
		throw Error('Board waterfall milestones are incomplete or out of order')

	const rounded = (time) => Math.round(time * 10) / 10
	const windows = [
		{ phase: 'board', start: 0, ready: boardReady },
		...details.map(({ up, primary, body, title }, i) => ({
			phase: names[i],
			start: up,
			primary,
			title,
			ready: body,
		})),
	]
	function stageAt(time) {
		const { phase, primary, ready } = windows.findLast(({ start }) => time >= start) ?? windows[0]
		const stage =
			time > ready
				? 'after-ready'
				: primary === undefined
					? 'before-ready'
					: time > primary
						? 'before-body'
						: 'before-primary'
		return { phase, stage }
	}
	const publicFiles = new Set(publicAssets)
	const routes = new Map([
		['/info', 'instance'],
		['/user/token/refresh', 'session-renewal'],
		['/user', 'account'],
		['/user/account-sessions', 'account-sessions'],
		['/user/settings/general', 'account-settings'],
		['/projects', 'project-catalog'],
		['/notifications', 'notifications'],
		['/system/status', 'system-status'],
	])
	function apiKind(path) {
		if (routes.has(path)) return routes.get(path)
		if (/^\/projects\/-?\d+\/views\/\d+\/buckets\/tasks$/.test(path)) return 'board-cards'
		if (/^\/projects\/-?\d+\/views\/\d+\/tasks$/.test(path)) return 'view-tasks'
		if (/^\/projects\/-?\d+\/announcement$/.test(path)) return 'project-announcement'
		if (/^\/projects\/-?\d+\/background(?:\/[^/]+)?$/.test(path)) return 'project-background'
		if (/^\/projects\/-?\d+$/.test(path)) return 'project'
		if (/^\/tasks\/\d+\/attachments\/\d+\/preview$/.test(path)) return 'task-preview'
		if (/^\/tasks\/\d+\/attachments\/\d+$/.test(path)) return 'task-original'
		if (/^\/tasks\/\d+\/comments(?:\/\d+)?$/.test(path)) return 'task-comments'
		if (/^\/tasks\/\d+$/.test(path)) return 'task-detail'
		if (/^\/tasks\/\d+\/reactions$/.test(path)) return 'task-reactions'
		if (/^\/avatar\/[^/]+$/.test(path)) return 'avatar'
		return 'other-api'
	}
	function classify(entry) {
		let url
		try {
			url = new URL(entry.name)
		} catch {
			return { type: 'other', kind: 'unclassified' }
		}
		if (!['http:', 'https:'].includes(url.protocol)) return { type: 'other', kind: 'non-http' }
		if (url.origin !== location.origin) return { type: 'other', kind: 'cross-origin' }
		if (entry.entryType === 'navigation') return { type: 'html', kind: 'document' }
		if (/^\/api\/v\d+(?:\/|$)/.test(url.pathname)) {
			return { type: 'api', kind: apiKind(url.pathname.replace(/^\/api\/v\d+/, '')) }
		}
		const file = url.pathname.startsWith('/assets/') && url.pathname.slice('/assets/'.length)
		if (!file || !/^[a-zA-Z0-9._-]+-[a-zA-Z0-9_-]{8}\.[a-z0-9]+$/.test(file) || !publicFiles.has(file))
			return { type: 'other', kind: 'unclassified' }
		const ext = file.split('.').at(-1)
		let type = 'asset'
		if (ext === 'js' || ext === 'css') type = ext
		else if (['ttf', 'woff', 'woff2'].includes(ext)) type = 'font'
		else if (['avif', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'svg', 'webp'].includes(ext)) type = 'image'
		return { type, kind: 'static', file }
	}

	const observedAt = performance.now()
	const resources = performance.getEntriesByType('resource')
	const rows = [...performance.getEntriesByType('navigation'), ...resources]
		.sort((a, b) => a.startTime - b.startTime)
		.map((entry) => {
			const { phase, stage } = stageAt(entry.startTime)
			const end = stageAt(entry.responseEnd)
			return {
				...classify(entry),
				phase,
				stage,
				endPhase: end.phase,
				endStage: end.stage,
				start: rounded(entry.startTime),
				fetchStart: rounded(entry.fetchStart),
				requestStart: entry.requestStart ? rounded(entry.requestStart) : null,
				responseStart: entry.responseStart ? rounded(entry.responseStart) : null,
				end: rounded(entry.responseEnd),
				status: entry.responseStatus || null,
				transferBytes: entry.transferSize,
				encodedBytes: entry.encodedBodySize,
				decodedBytes: entry.decodedBodySize,
			}
		})
	return {
		schema: 1,
		navigationOffset: rounded(navigationOffset),
		observedAt: rounded(observedAt),
		// Collect completed native entries only. Retain the default buffer and
		// signal potential truncation without observing or delaying the hot path.
		mayBeTruncated: resources.length >= 250,
		windows: windows.map(({ phase, start, primary, title, ready }) => ({
			phase,
			start: rounded(start),
			primary: primary === undefined ? null : rounded(primary),
			title: title == null ? null : rounded(title),
			ready: rounded(ready),
		})),
		rows,
	}
}
