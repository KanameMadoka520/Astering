// Linux only. Inspect the running test browser's renderer mappings without
// writing addresses, file names, process IDs, inodes or descriptor numbers.
import { readFile, readdir, readlink, stat } from 'node:fs/promises'

const header = /^[\da-f]+-[\da-f]+ \S+ [\da-f]+ ([\da-f]+):([\da-f]+) (\d+)\s*(.*)$/
const counter = /^(Size|Rss|Pss|Private_Clean|Private_Dirty|Shared_Dirty|Shared_Clean):\s+(\d+) kB$/
const peerTypes = new Set(['browser', 'renderer', 'GPU', 'utility', 'network.mojom.NetworkService'])
function category(path, shared) {
	if (path.startsWith('/tmp/') && path.endsWith(' (deleted)'))
		return shared ? 'sharedTemp:' + shared : 'soleTemp'
	if (path.startsWith('/memfd:') || path.startsWith('/dev/shm/')) return 'sharedMemory'
	if (path.startsWith('/')) return 'otherFile'
	if (!path || path.startsWith('[anon:')) return 'anonymous'
	return 'special'
}

function record(table, group) {
	return (table[group] ??= {
		mappings: 0,
		Size: 0,
		Rss: 0,
		Pss: 0,
		Private_Clean: 0,
		Private_Dirty: 0,
		Shared_Clean: 0,
		Shared_Dirty: 0,
	})
}

export function groupMappings(maps, shared) {
	const table = {}
	let group
	for (const line of maps.split('\n')) {
		const match = header.exec(line)
		if (match) {
			const [, major, minor, inode, pathname] = match
			const key = major + ':' + minor + ':' + inode
			group = record(table, category(pathname, shared.get(key)))
			group.mappings++
			continue
		}
		if (!group) continue
		const field = counter.exec(line)
		if (field) group[field[1]] += Number(field[2])
	}
	return table
}

async function descriptors(root) {
	const buckets = { small: 0, medium: 0, large: 0, totalBytes: 0 }
	for (const fd of await readdir(root + '/fd')) {
		const file = root + '/fd/' + fd
		try {
			const value = await readlink(file)
			if (!value.startsWith('/tmp/') || !value.endsWith(' (deleted)')) continue
			const { size } = await stat(file)
			buckets.totalBytes += size
			buckets[size <= 65536 ? 'small' : size <= 1048576 ? 'medium' : 'large']++
		} catch (error) {
			if (error.code !== 'ENOENT') throw error
		}
	}
	return buckets
}

export async function inspectMappings(session) {
	const { processInfo } = await session.send('SystemInfo.getProcessInfo')
	const seen = new Map()
	// A temporary file mapped by the browser or GPU process may outlive
	// an individual tab. Count the same inode at most once per process.
	for (const { id, type } of processInfo) {
		let maps
		try {
			maps = await readFile('/proc/' + id + '/maps', 'utf8')
		} catch (error) {
			if (error.code === 'ENOENT') continue
			throw error
		}
		for (const line of maps.split('\n')) {
			const row = header.exec(line)
			if (!row || row[3] === '0' || !row[4].startsWith('/tmp/') || !row[4].endsWith(' (deleted)')) continue
			const key = row[1] + ':' + row[2] + ':' + row[3]
			if (!seen.has(key)) seen.set(key, new Map())
			seen.get(key).set(id, peerTypes.has(type) ? type : 'other')
		}
	}
	const renderers = []
	for (const { id, type } of processInfo) {
		if (type !== 'renderer') continue
		const root = '/proc/' + id
		try {
			const shared = new Map()
			for (const [file, processes] of seen) {
				if (!processes.has(id) || processes.size < 2) continue
				const peers = [...processes].filter(([pid]) => pid !== id).map(([, peer]) => peer)
				shared.set(file, [...new Set(peers)].sort().join('+'))
			}
			const maps = groupMappings(await readFile(root + '/smaps', 'utf8'), shared)
			const files = await descriptors(root)
			renderers.push({ maps, files })
		} catch (error) {
			if (error.code !== 'ENOENT') throw error
		}
	}
	return renderers
}
