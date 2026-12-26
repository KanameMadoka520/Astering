import type { Snapshot } from '@sdk/types.gen'
import type { Lang } from '../board/types'

type Sample = number | undefined | null
const known = (value: Sample): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0
export function ratio(used: Sample, total: Sample) {
	return known(used) && known(total) && total > 0 ? (used / total) * 100 : null
}
export function percent(n: Sample) {
	if (!known(n)) return '—'
	return n > 0 && n < 0.1 ? '<0.1%' : n.toFixed(1) + '%'
}
export function bytes(n: Sample) {
	if (!known(n)) return '—'
	const unit = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
	const tier = Math.min(unit.length - 1, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024)))
	return (n / 1024 ** tier).toFixed(tier ? 1 : 0) + ' ' + unit[tier]
}
export function duration(seconds: Sample, lang: Lang) {
	if (!known(seconds)) return '—'
	const day = Math.floor(seconds / 86400),
		hours = Math.floor((seconds / 3600) % 24),
		minutes = Math.floor((seconds / 60) % 60)
	return lang === 'zh-CN'
		? (day ? day + ' 天 ' : '') + (hours || day ? hours + ' 小时 ' : '') + minutes + ' 分钟'
		: (day ? day + 'd ' : '') + (hours || day ? hours + 'h ' : '') + minutes + 'm'
}
export function measured(value: string | undefined | null, lang: Lang, timezone?: string) {
	if (!value || !Number.isFinite(Date.parse(value))) return '—'
	const props: Intl.DateTimeFormatOptions = { dateStyle: 'short', timeStyle: 'medium', timeZone: timezone }
	try {
		return new Intl.DateTimeFormat(lang, props).format(Date.parse(value))
	} catch {
		return new Intl.DateTimeFormat(lang, { ...props, timeZone: undefined }).format(Date.parse(value))
	}
}
export function meters(data: Snapshot | undefined, lang: Lang) {
	const zh = lang === 'zh-CN'
	const cpu = data?.host_metrics_available === false ? null : data?.cpu_percent
	const memory = data?.host_metrics_available === false ? null : ratio(data?.memory_used, data?.memory_total)
	return [
		{
			name: 'CPU',
			value: cpu,
			hint: data?.cpu_cores ? data.cpu_cores + (zh ? ' 逻辑核心' : ' logical cores') : '—',
		},
		{
			name: zh ? '内存' : 'RAM',
			value: memory,
			hint: bytes(data?.memory_used) + ' / ' + bytes(data?.memory_total),
		},
		{
			name: zh ? '磁盘' : 'Disk',
			value: ratio(data?.disk_used, data?.disk_total),
			hint: bytes(data?.disk_used) + ' / ' + bytes(data?.disk_total),
		},
	]
}
