// A single very short, non-musical click. Autoplay blocks or missing Web
// Audio support must never change the outcome of a task mutation.
export function doneClick() {
	try {
		const ctx = new AudioContext()
		if (ctx.state !== 'running') {
			void ctx.close().catch(() => {})
			return
		}
		const signal = ctx.createOscillator(),
			level = ctx.createGain(),
			now = ctx.currentTime
		signal.frequency.setValueAtTime(810, now)
		signal.frequency.exponentialRampToValueAtTime(145, now + 0.047)
		level.gain.setValueAtTime(0, now)
		level.gain.linearRampToValueAtTime(0.11, now + 0.003)
		level.gain.exponentialRampToValueAtTime(0.0001, now + 0.062)
		signal.connect(level).connect(ctx.destination)
		signal.onended = () => {
			signal.disconnect()
			level.disconnect()
			void ctx.close().catch(() => {})
		}
		signal.start(now)
		signal.stop(now + 0.065)
	} catch {
		/* Silent webview. */
	}
}
