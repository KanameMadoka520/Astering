// Isolated test peer. Credentials only arrive over stdin, never argv or disk.
import { createInterface } from 'node:readline'

const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
const socket = new WebSocket(process.argv[2])
socket.addEventListener('open', () => emit({opened:true}))
socket.addEventListener('message', ({data}) => emit(JSON.parse(data)))
socket.addEventListener('error', () => emit({failure:true}))
socket.addEventListener('close', ({code}) => {
    emit({closed:code})
    process.stdin.destroy()
})
const input=createInterface({input:process.stdin})
input.on('line', line => {
    if (socket.readyState === WebSocket.OPEN) socket.send(line)
})
input.on('close', () => socket.close())
