// Ported from Astering .81 frontend/src/helpers/tcyAudio.ts.
// Audio Chat accepts WAV/MP3; browser MediaRecorder usually produces WebM or M4A.
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
	const buffer = new ArrayBuffer(44 + samples.length * 2)
	const view = new DataView(buffer)
	const text = (offset: number, value: string) =>
		[...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
	text(0, 'RIFF')
	view.setUint32(4, buffer.byteLength - 8, true)
	text(8, 'WAVE')
	text(12, 'fmt ')
	view.setUint32(16, 16, true)
	view.setUint16(20, 1, true)
	view.setUint16(22, 1, true)
	view.setUint32(24, sampleRate, true)
	view.setUint32(28, sampleRate * 2, true)
	view.setUint16(32, 2, true)
	view.setUint16(34, 16, true)
	text(36, 'data')
	view.setUint32(40, samples.length * 2, true)
	for (let i = 0; i < samples.length; i++) {
		const value = Math.max(-1, Math.min(1, samples[i]))
		view.setInt16(44 + i * 2, value * (value < 0 ? 32768 : 32767), true)
	}
	return new Blob([buffer], { type: 'audio/wav' })
}
