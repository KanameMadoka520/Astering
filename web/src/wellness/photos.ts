import { keepAnimatedOriginal } from '../core/animatedImage'
import { cameraPreview, resizedJpeg } from '../core/photoPreview'
import type { Session } from '../core/session'
import type { WellnessEntry } from '@sdk/types.gen'

export function savedPhotoIds(entry?: WellnessEntry): readonly (string | null)[] {
	if (entry?.photo_ids?.length) return entry.photo_ids
	return entry?.has_photo ? [null] : []
}

export async function preparePicture(session: Session, file: File, lifetime: AbortSignal) {
	const signal = AbortSignal.any([lifetime, session.signal])
	const photo = await cameraPreview(session, file, signal, 1600)
	signal.throwIfAborted()
	if (photo !== file) return photo
	if (await keepAnimatedOriginal(file)) {
		signal.throwIfAborted()
		return file
	}
	if (file.type && !/^image\/(jpe?g|png|webp|avif|bmp)$/i.test(file.type)) throw new TypeError()
	return resizedJpeg(file, 1600, signal)
}
