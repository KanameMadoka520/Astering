import { SvelteSet } from 'svelte/reactivity'
import type { Project } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { setFavorite } from './api'

class FilterFavorites {
	busy = $state<number>()
	reloading = $state(false)
	issue = $state<'changed' | 'unknown' | 'unavailable' | 'reload'>()
	private stale = new SvelteSet<number>()
	private unavailable = new SvelteSet<number>()

	constructor(private session: Session) {}

	disabled(id: number) {
		return !!this.busy || this.reloading || this.stale.has(id)
	}
	visible(id?: number) {
		return !!id && !this.unavailable.has(id)
	}

	async toggle(project: Project) {
		const id = project.id
		if (!id || this.disabled(id) || this.session.signal.aborted) return false
		this.busy = id
		try {
			await setFavorite(this.session, project)
			return true
		} catch (error) {
			if (!this.session.signal.aborted) {
				this.stale.add(id)
				const status = error instanceof Failure ? error.status : 0
				if (status === 403 || status === 404) {
					this.unavailable.add(id)
					this.issue = 'unavailable'
				} else this.issue = status === 409 || status === 412 ? 'changed' : 'unknown'
			}
			return false
		} finally {
			this.busy = undefined
		}
	}

	async refresh() {
		if (this.busy || this.reloading || this.session.signal.aborted) return false
		this.reloading = true
		try {
			await this.session.cache.invalidateQueries({ queryKey: ['projects'] }, { throwOnError: true })
			this.session.check()
			this.stale.clear()
			this.unavailable.clear()
			this.issue = undefined
			return true
		} catch {
			if (!this.session.signal.aborted) this.issue = 'reload'
			return false
		} finally {
			this.reloading = false
		}
	}

	message(zh: boolean) {
		switch (this.issue) {
			case 'changed':
				return zh
					? '这个筛选已在其他页面修改。请刷新后再试。'
					: 'This filter changed elsewhere. Refresh and try again.'
			case 'unknown':
				return zh ? '未能确认收藏状态。请刷新后核对。' : 'Could not confirm the favorite. Refresh to check.'
			case 'unavailable':
				return zh ? '暂时无法访问这个筛选。请刷新筛选列表。' : 'This filter is unavailable. Refresh the list.'
			case 'reload':
				return zh ? '筛选暂时无法刷新。' : 'Could not refresh filters.'
		}
	}
}

const states = new WeakMap<Session, FilterFavorites>()
export function favoriteActions(session: Session) {
	let state = states.get(session)
	if (!state) {
		state = new FilterFavorites(session)
		states.set(session, state)
	}
	return state
}
