export function silentWav() {
	const pcm = Buffer.alloc(44 + 6400)
	pcm.write('RIFF', 0)
	pcm.writeUInt32LE(pcm.length - 8, 4)
	pcm.write('WAVEfmt ', 8)
	pcm.writeUInt32LE(16, 16)
	pcm.writeUInt16LE(1, 20)
	pcm.writeUInt16LE(1, 22)
	pcm.writeUInt32LE(16000, 24)
	pcm.writeUInt32LE(32000, 28)
	pcm.writeUInt16LE(2, 32)
	pcm.writeUInt16LE(16, 34)
	pcm.write('data', 36)
	pcm.writeUInt32LE(pcm.length - 44, 40)
	return pcm
}
