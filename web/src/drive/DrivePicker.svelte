<script lang="ts">
	import type { DriveFile } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import Browser from './Browser.svelte'
	import Modal from './Modal.svelte'
	let {
		session,
		lang,
		images = false,
		multiple = false,
		onpick,
		onclose,
	}: {
		session: Session
		lang: Lang
		images?: boolean
		multiple?: boolean
		onpick: (items: DriveFile[]) => Promise<void>
		onclose: () => void
	} = $props()
	let locked = $state(false)
	let title = $derived(lang === 'zh-CN' ? '从网盘选择' : 'Choose from Drive')
	async function pick(items: DriveFile[]) {
		if (locked) return
		const account = session
		locked = true
		try {
			await onpick(items)
			if (account.signal.aborted || account !== session) return
			account.check()
			onclose()
		} finally {
			locked = false
		}
	}
</script>

{#key session}
	<Modal {lang} {title} close={onclose} {locked} bodyOnly wide kicker="DRIVE">
		<Browser {session} {lang} {images} {multiple} onpick={pick} {onclose} />
	</Modal>
{/key}
