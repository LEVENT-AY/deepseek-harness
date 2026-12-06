// Fixed source for a Docker exec channel, installed in the immutable worker.
// No credentials or host path arguments; the trusted caller validates the
// helper-issued endpoint. TLS-PSK remains end-to-end through this byte relay.
import { createConnection } from 'node:net'
const path = process.argv[2]
if (process.argv.length !== 3 || !/^\/tmp\/dsh-ssh-[A-Za-z0-9]+\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/(stdin|stdout|stderr|control|terminal)$/.test(path ?? '') || path.endsWith('/..')) process.exit(2)
const socket = createConnection({path, allowHalfOpen:true})
socket.on('error', () => { process.exitCode=2; process.stdin.destroy(); socket.destroy() })
process.stdin.on('error', () => socket.destroy())
process.stdout.on('error', () => socket.destroy())
process.stdin.pipe(socket)
socket.pipe(process.stdout)
socket.once('close', () => { process.stdin.destroy(); process.stdout.end() })
