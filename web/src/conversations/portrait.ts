import orbit from './assistant-orbit.svg?no-inline'

// An operator can supply a public file on this instance. Never forward a
// private page URL to an external image server or depend on a working network.
const configured =
	typeof document === 'undefined'
		? ''
		: (document.querySelector<HTMLMetaElement>('meta[name="astering-assistant-image"]')?.content ?? '')
export const portrait = /^\/images\/icons\/[A-Za-z0-9_-]{1,100}\.(?:webp|png|jpe?g)$/.test(configured)
	? configured
	: orbit

export function useDefaultPortrait(event: Event) {
	const image = event.currentTarget
	if (image instanceof HTMLImageElement && portrait !== orbit && image.getAttribute('src') === portrait)
		image.src = orbit
}
