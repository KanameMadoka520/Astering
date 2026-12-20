import type {Page} from '@playwright/test'

// A system voice, not a network service. Capture only synthetic test labels.
export async function deviceSpeech(page: Page, autoEnd = true) {
	const spoken: string[] = []
	await page.exposeFunction('fixtureRead', (value: string) => spoken.push(value))
	await page.addInitScript(autoEnd => {
		const synth = new EventTarget()
		Object.assign(synth, {
			cancel() {},
			getVoices() {
				return [
					{lang: 'en-US', localService: false, default: true},
					{lang: 'en-US', localService: true},
					{lang: 'zh-CN', localService: true},
				]
			},
			speak(item: SpeechSynthesisUtterance) {
				if (!item.voice?.localService) throw new Error('Remote voice selected')
				const fixture = window as Window & {fixtureRead?: (text: string) => void}
				fixture.fixtureRead?.(item.text)
				if (autoEnd) queueMicrotask(() => item.onend?.call(item, {} as SpeechSynthesisEvent))
			},
		})
		class Request {
			constructor(public text: string) {}
		}
		Object.defineProperties(window, {
			speechSynthesis: {value: synth},
			SpeechSynthesisUtterance: {value: Request},
		})
	}, autoEnd)
	return spoken
}
