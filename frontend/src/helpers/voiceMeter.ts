function normalize(rms: number) {
	return Math.min(1, Math.sqrt(Math.max(0, rms - 0.00015) * 9))
}

// Never retain or replay microphone samples in the visualizer. The live
// worklet already supplies PCM, so metering it requires no extra AudioContext.
export function pcmLevel(frame: ArrayBuffer) {
	const pcm = new DataView(frame)
	const samples = Math.floor(frame.byteLength / 2)
	let energy = 0
	for (let i = 0; i < samples; i++) {
		const value = pcm.getInt16(i * 2, true) / 32768
		energy += value * value
	}
	return samples ? normalize(Math.sqrt(energy / samples)) : 0
}

// MediaRecorder has no PCM callback. Tap the *same* microphone stream,
// without connecting it to a speaker or affecting the recording if unavailable.
export function meterStream(stream: MediaStream, report: (level: number) => void) {
	let context: AudioContext | undefined
	let node: MediaStreamAudioSourceNode | undefined
	let interval: ReturnType<typeof setInterval> | undefined
	function stop() {
		clearInterval(interval)
		node?.disconnect()
		node = undefined
		if (context) void context.close().catch(() => undefined)
		context = undefined
		report(0)
	}
	try {
		context = new AudioContext({latencyHint: 'interactive'})
		const analyser = context.createAnalyser()
		analyser.fftSize = 1024
		const frame = new Float32Array(analyser.fftSize)
		node = context.createMediaStreamSource(stream)
		node.connect(analyser)
		if (context.state === 'suspended') void context.resume().catch(() => undefined)
		interval = setInterval(() => {
			if (document.hidden) return
			analyser.getFloatTimeDomainData(frame)
			let energy = 0
			for (const value of frame) energy += value * value
			report(normalize(Math.sqrt(energy / frame.length)))
		}, 80)
	} catch {
		stop()
	}
	return stop
}
