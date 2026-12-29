// Feed a non-speech signal into the real worklet without opening a device.
export function microphone(page, engine, { recorder = false } = {}) {
	return page.addInitScript((wpe) => {
		const rig = { fault: '', tracks: [], requested: 0, defer: false }
		window.recordingRig = rig
		const getUserMedia = async () => {
			rig.requested++
			if (rig.fault) throw new DOMException('Synthetic device problem', rig.fault)
			if (rig.defer) {
				await new Promise((resolve) => (rig.allow = resolve))
				rig.allow = undefined
				rig.defer = false
			}
			const audio = (rig.audio ??= new AudioContext())
			await audio.resume()
			rig.destination = audio.createMediaStreamDestination()
			rig.tracks.push(...rig.destination.stream.getAudioTracks())
			return rig.destination.stream
		}
		Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia } })
		if (wpe) {
			// WPE in this lab returns silence when a browser-generated track
			// crosses into another audio context. Feed the same signal at the
			// worklet graph's input and keep the track for lifetime checks.
			const original = AudioContext.prototype.createMediaStreamSource
			AudioContext.prototype.createMediaStreamSource = function (stream) {
				if (stream !== rig.destination?.stream) return original.call(this, stream)
				rig.input = this.createGain()
				return rig.input
			}
		}
	rig.play = (seconds = 0.48, opening = 230, tail = opening) => new Promise((resolve) => {
			const destination = wpe ? rig.input : rig.destination
			const audio = destination.context
			const source = audio.createOscillator()
			const gain = audio.createGain()
			const time = audio.currentTime
		source.frequency.setValueAtTime(opening, time)
		if (opening !== tail) source.frequency.setValueAtTime(tail, time + 0.24)
			gain.gain.value = 0.21
			source.connect(gain).connect(destination)
			source.onended = () => {
				source.disconnect()
				gain.disconnect()
				resolve()
			}
			source.start(time)
			source.stop(time + seconds)
		})
		rig.disconnect = () => {
			const track = rig.tracks.at(-1)
			track.stop()
			track.dispatchEvent(new Event('ended'))
		}
	}, engine === 'webkit' && !recorder)
}
