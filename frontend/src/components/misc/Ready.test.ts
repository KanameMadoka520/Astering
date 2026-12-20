import {afterEach, describe, expect, it, vi} from 'vitest'
import {mount, type VueWrapper} from '@vue/test-utils'
import {nextTick, reactive, ref} from 'vue'

const online = ref(true)
const baseStore = reactive({ready: true, error: '', loading: false, opening: 'checking'})
vi.mock('@/composables/useOnline', () => ({useOnline: () => online}))
vi.mock('@/stores/base', () => ({ERROR_RATE_LIMITED: 'rate-limited', useBaseStore: () => baseStore}))
import Ready from './Ready.vue'

let wrapper: VueWrapper | undefined
afterEach(() => {
	wrapper?.unmount()
	online.value = true
	baseStore.ready = true
	baseStore.loading = false
	baseStore.opening = 'checking'
	vi.useRealTimers()
})

function setup() {
	wrapper = mount(Ready, {
		slots: {default: '<textarea class="typed">half a sentence</textarea>'},
		global: {
			mocks: {$t: (key: string) => key},
			stubs: {
				Logo: true,
				ApiConfig: true,
				NoAuthWrapper: true,
				XButton: {template: '<button><slot /></button>'},
				CustomTransition: {template: '<slot />'},
			},
		},
	})
	return wrapper
}

describe('Ready offline handling', () => {
	it('keeps a running app mounted when the connection drops and says so', async () => {
		const view = setup()
		const field = view.find('textarea.typed').element
		online.value = false
		await nextTick()
		expect(view.find('textarea.typed').exists()).toBe(true)
		expect(view.find('textarea.typed').element).toBe(field)
		expect(view.find('[role="status"]').text()).toContain('offline.banner')
		online.value = true
		await nextTick()
		expect(view.find('[role="status"]').text()).toBe('')
	})

	it('shows the offline page while the app has not loaded yet', () => {
		online.value = false
		baseStore.ready = false
		baseStore.loading = true
		const view = setup()
		expect(view.find('textarea.typed').exists()).toBe(false)
		expect(view.text()).toContain('offline.title')
		expect(view.find('.vikunja-loading').exists()).toBe(false)
	})

	it('shows a refresh option only before the workspace opens when loading is slow', async () => {
		vi.useFakeTimers()
		baseStore.ready = false
		baseStore.loading = true
		const view = setup()
		expect(view.text()).toContain('ready.loading')
		expect(view.find('button').exists()).toBe(false)
		baseStore.opening = 'page'
		await vi.advanceTimersByTimeAsync(7000)
		expect(view.text()).toContain('ready.opening')
		expect(view.find('button').text()).toBe('ready.reload')
		baseStore.ready = true
		baseStore.loading = false
		await nextTick()
		expect(view.find('button').exists()).toBe(false)
		expect(view.find('textarea.typed').exists()).toBe(true)
	})

	it('offers recovery immediately on a failed first route', () => {
		baseStore.ready = false
		baseStore.loading = true
		baseStore.opening = 'failed'
		const view = setup()
		expect(view.text()).toContain('ready.openFailed')
		expect(view.find('button').text()).toBe('ready.reload')
		expect(view.find('textarea.typed').exists()).toBe(false)
	})
})
