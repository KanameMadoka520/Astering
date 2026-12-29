// Exercise the production renderer against split Unicode, partial Markdown,
// non-monotone model output and an unclosed block much larger than the budget.
// No application, credentials, network peers or preinstalled DOM shims needed.
import assert from 'node:assert/strict'
import { chromium, webkit, firefox } from '@playwright/test'
import { build } from 'vite'

const engine = process.env.ENGINE ?? 'chromium'
const [bundle] = await build({
	configFile: false,
	publicDir: false,
	logLevel: 'error',
	build: {
		write: false,
		lib: { entry: 'src/conversations/tape.ts', name: 'TapeFixture', formats: ['iife'] },
	},
})
const browser = await { chromium, webkit, firefox }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
try {
	const page = await browser.newPage()
	const requests = []
	await page.route('**/*', (route) => {
		if (route.request().isNavigationRequest())
			return route.fulfill({ contentType: 'text/html', body: '<body></body>' })
		requests.push(route.request().resourceType())
		return route.abort()
	})
	await page.goto('http://127.0.0.1:13789/test')
	await page.addScriptTag({ content: bundle.output[0].code })
	const total = await page.evaluate(() => {
		const { MarkdownTape, TAIL_LIMIT } = window.TapeFixture
		let count = 0
		function against(chunks) {
			const root = document.createElement('article')
			document.body.append(root)
			const tape = new MarkdownTape(root)
			for (const text of chunks) {
				tape.update(text, true)
				if (!text && root.childNodes.length) throw Error('retained previous output')
				if (root.querySelector('img,script,style,iframe,[onclick]') || window.unexpected)
					throw Error('active content')
				for (const a of root.querySelectorAll('a'))
					if (
						!/^https?:/.test(a.protocol) ||
						(a.origin !== location.origin && a.rel !== 'noopener noreferrer')
					)
						throw Error('unexpected link')
			}
			const final = chunks.at(-1)
			tape.update(final, false)
			const expected = document.createElement('article')
			new MarkdownTape(expected).update(final, false)
			if (!expected.isEqualNode(root)) throw Error('canonical render mismatch: ' + count)
			count++
			root.remove()
		}
		const samples = [
			'![星图 · 北方 & 南方](https://example.test/sky.png)',
			'# 中英 🌟\n\n[先看][here]\n\n[here]: /notes/1\n',
			'## 进度\n\n|列|标题|\n|---|---|\n|甲|[一](/drive)|\n|乙|**二**|\n\n# 结束',
			'## Note\n\n~~~md\n<img src=x>\n   ~~~\n\n**done**',
			'~~~txt\ncontent ~~~\nmore\n~~~\n\noutside\n',
			'1. alpha\n   - branch\n\n2. end\n\nArticle\n---\n',
			'### start\r\n\r\n[external](https://example.test/) 🚢\r\n',
			'<script>window.unexpected=1</script>\n\n![image](https://example.test/)\n\n[bad](javascript:void(0))',
			'|A|B|\n|--|--|\n|1|2|\n|3|4|\n\n~~~\nabc\n~~~\n\nnext',
		]
		for (const input of samples)
			for (const step of [1, 2, 5, 9, 17]) {
				const chunks = []
				for (let i = step; i < input.length; i += step) chunks.push(input.slice(0, i))
				against([...chunks, input])
			}
		const huge = '✶'.repeat(4 * TAIL_LIMIT)
		against(['> piece', huge, huge + '<img src=x>', huge + '<img src=x>\n\n# recovered'])
		against(['### Temporary\n\n**a**', '### Replacement', '### Replacement\n\n**b**'])
		against(['|a|\n|-|\n|b|\n', '## New reference\n\n[link][x]\n\n[x]: /ai'])
		against(['~~~ts\n', '~~~ts\nreturn 1\n', '', '# rewritten'])
		const image = document.createElement('article')
		new MarkdownTape(image).update(samples[0], false)
		if (image.textContent.trim() !== '[星图 · 北方 & 南方]' || image.querySelector('a, img'))
			throw Error('Expected only the picture caption as text')
		return count
	})
	await page.close()
	assert.deepEqual(requests, [])
	console.log(engine, total, 'canonical streamed documents, no external requests')
} finally {
	await browser.close()
}
