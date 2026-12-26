import type { Session } from '../core/session'
import { Failure } from '../core/session'
import * as sdk from '@sdk/sdk.gen'
import { checkedState, preview, valid, type Draft } from './model'
import type { Lang } from '../board/types'

export function settings(s: Session) {
	return {
		queryKey: ['showcase'],
		retry: false,
		gcTime: 0,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.tcyShowcaseSettings({ client: s.client, signal })
			s.check()
			signal.throwIfAborted()
			return checkedState(data)
		},
	}
}
export type Action = 'save' | 'preview' | 'publish' | 'unpublish'
export async function execute(s: Session, lang: Lang, step: Action, body: Draft, signal: AbortSignal) {
	if (step !== 'unpublish' && valid(body, lang === 'zh-CN')) throw new Failure(400)
	const request = { client: s.client, signal, headers: { 'Accept-Language': lang } }
	if (step === 'preview') {
		const { data } = await sdk.tcyShowcasePreview({ ...request, body })
		s.check()
		signal.throwIfAborted()
		return { step, result: preview(data, body) }
	}
	const { data } =
		step === 'unpublish'
			? await sdk.tcyShowcaseUnpublish(request)
			: step === 'save'
				? await sdk.tcyShowcaseSave({ ...request, body })
				: await sdk.tcyShowcasePublish({ ...request, body })
	s.check()
	signal.throwIfAborted()
	const state = checkedState(data, step === 'unpublish' ? undefined : body, step)
	s.cache.setQueryData(['showcase'], state)
	return { step, state }
}
export function errorText(error: unknown, zh: boolean) {
	if (error instanceof Failure) {
		if (error.status === 401 || error.status === 403)
			return zh ? '登录或权限已变更，请刷新后重试。' : 'Access changed. Sign in again.'
		if (error.status === 400) {
			if (error.detail?.includes('already in use'))
				return zh ? '该地址已有人使用，请换一个。' : 'This address is already in use.'
			if (error.detail?.includes('Too many'))
				return zh ? '安排过多，请减少公开天数或项目。' : 'Reduce the number of days or projects.'
			if (error.detail?.includes('no longer'))
				return zh
					? '部分项目已无法访问，请先移除对应规则。'
					: 'Remove rules for projects you can no longer access.'
			return zh ? '请检查页面地址、时间和公开规则。' : 'Check the address, time window and sharing rules.'
		}
	}
	return zh
		? '服务器没有确认操作结果。重试前请核对公开状态。'
		: 'The response could not be verified. Check publication status before retrying.'
}
