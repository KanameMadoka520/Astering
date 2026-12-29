import type { UnconfirmedCaption } from './capture.svelte'

export const CAPTION_DRAFT_LIMIT = 5
export const CAPTION_RECOVERY_PAGE_LIMIT = 3

export function rememberCaption(captions: UnconfirmedCaption[], draft: UnconfirmedCaption) {
	const known = captions.find(
		(item) =>
			item.key === draft.key ||
			(draft.clientID && item.clientID === draft.clientID && item.recordingID === draft.recordingID),
	)
	if (known?.text === '') return { captions, discarded: false }
	const next = captions.filter((item) => item !== known)
	let discarded = false
	if (next.length >= CAPTION_DRAFT_LIMIT) {
		// Prefer removing a verified result over discarding a draft the user may still need.
		const verified = next.findIndex((item) => !item.text)
		const [removed] = next.splice(Math.max(0, verified), 1)
		discarded = !!removed.text
	}
	next.push(known ? { ...draft, key: known.key, after: known.after } : draft)
	return { captions: next, discarded }
}

export function confirmCaption(captions: UnconfirmedCaption[], key: string) {
	return captions.map((item) => (item.key === key ? { ...item, text: '' } : item))
}
