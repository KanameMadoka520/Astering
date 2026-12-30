import type { Lang } from '../board/types'
import type { Navigation } from '../core/navigation.svelte'
import type { Session } from '../core/session'
import type { WellnessSettings, WellnessEntry, WellnessDay } from '@sdk/types.gen'

export type DaySummary = WellnessDay
export type MealKind = Exclude<WellnessEntry['kind'], 'water'>
export type Tab = 'day' | 'circle' | 'trends' | 'settings'
export type Context = {
	session: Session
	lang: Lang
	nav: Navigation
}
export type Journal = Context & {
	settings: WellnessSettings
	refresh: () => void
	notice: (message: string) => void
}
