import { describe, expect, it } from 'vitest'
import { speechReference } from '../speech/binding'
import { recordingSource } from './preferences'

const account = { id: 'my-default', default: true, connection_version: 'default-version' }
const shared = { id: 'shared-1', default: false, shared_by: 'Example', connection_version: 'target' }
const directory = [account, shared]
const ref = speechReference(shared.id, shared.connection_version)

describe('note recording preferences', () => {
	it('defers a remote selection until capture ends and keeps checking the original grant', () => {
		const initial = recordingSource(directory, ref, undefined, false)
		expect(initial).toMatchObject({ id: shared.id, version: 'target' })
		const next = speechReference(account.id, account.connection_version)
		expect(recordingSource([account], next, initial, true)).toBe(initial)
		expect(recordingSource([account], next, initial, false)).toMatchObject({ id: account.id })
	})

	it('never replaces an explicit choice with a default, even after revocation or a change of destination', () => {
		const changed = [account, { ...shared, connection_version: 'different' }]
		expect(recordingSource(changed, ref, undefined, false)?.id).toBe('')
		expect(recordingSource([account], ref, undefined, false)?.id).toBe('')
		expect(recordingSource(directory, '', undefined, false)?.id).toBe('')
		expect(recordingSource(directory, undefined, undefined, false)?.id).toBe(account.id)
		expect(recordingSource([shared], undefined, undefined, false)?.id).toBe('')
	})
})
