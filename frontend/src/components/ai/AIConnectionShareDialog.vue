<script setup lang="ts">
import {computed, ref, watch} from 'vue'
import {refDebounced} from '@vueuse/core'
import {useQuery} from '@tanstack/vue-query'
import {useI18n} from 'vue-i18n'
import type {AiShareRecipient, AiShareTarget, ShareControl} from '@/client/generated'
import {captureClientRequestContext, isRequestContextAbort} from '@/client/requestContext'
import {shareRecipientsQuery, useGrantConnection, useRevokeConnection} from '@/client/queries/aiShares'
import SegmentedControl, {type SegmentedOption} from '@/components/input/SegmentedControl.vue'
import {formatDateShort} from '@/helpers/time/formatDate'

const props = defineProps<{
	control: ShareControl
	name: string
	model: string
	chat: boolean
	edited: boolean
	showGrants?: boolean
}>()
const emit = defineEmits<{close: []}>()
const {t} = useI18n({useScope: 'global'})

const limit = 50
const days = ref(30)
const allowAutomations = ref(false)
const selected = ref<AiShareRecipient[]>([])
const pendingRevoke = ref<AiShareTarget | null>(null)
const notice = ref('')
const errorMessage = ref('')
const page = ref(1)
const search = ref('')
const query = refDebounced(search, 230)
const scope = ref<'all' | 'shared'>('all')
watch(() => props.showGrants, show => { scope.value = show ? 'shared' : 'all' }, {immediate: true})
const managing = computed(() => scope.value === 'shared' && !selected.value.length)
const tabs = computed<SegmentedOption<'all' | 'shared'>[]>(() => [
	{label: t('aiSharing.allPeople'), value: 'all'},
	{label: t('aiSharing.granted'), value: 'shared', count: props.control.count},
])

const owner = captureClientRequestContext()
const grant = useGrantConnection(owner)
const revoke = useRevokeConnection(owner)
const busy = computed(() => grant.isPending.value || revoke.isPending.value)
const people = useQuery(computed(() => shareRecipientsQuery({
	connection_id: props.control.connection_id,
	version: props.control.version,
	q: query.value.trim() || undefined,
	shared_only: scope.value === 'shared',
	page: page.value,
	per_page: 8,
}, owner)))
const result = people.data
const searching = computed(() => search.value.trim() !== query.value.trim() || people.isPending.value)
const canGrant = computed(() => !busy.value && !searching.value && !people.isError.value && selected.value.length > 0)

watch([scope, query], () => { page.value = 1 }, {flush: 'sync'})
watch(result, data => {
	if (!data) return
	if (page.value > Math.max(1, data.total_pages)) page.value = Math.max(1, data.total_pages)
	// A second operator tab can have granted the same person in the meantime.
	selected.value = selected.value.filter(person => {
		const row = data.items.find(p => p.id === person.id)
		return !row || row.username === person.username && eligible(row)
	})
})

function eligible(person: AiShareTarget) {
	return person.available && (!person.grant_id || person.expired)
}
function picked(person: AiShareRecipient) {
	return selected.value.some(entry => entry.id === person.id)
}
function unpick(person: AiShareRecipient) {
	if (!busy.value) selected.value = selected.value.filter(p => p.id !== person.id)
}
function toggle(person: AiShareTarget) {
	if (busy.value || !eligible(person)) return
	notice.value = errorMessage.value = ''
	if (picked(person)) unpick(person)
	else if (selected.value.length < limit) selected.value.push({id: person.id, username: person.username})
}

async function share() {
	if (!canGrant.value) return
	notice.value = errorMessage.value = ''
	try {
		const added = await grant.mutateAsync({
			connection_id: props.control.connection_id,
			version: props.control.version,
			recipients: selected.value.map(({id, username}) => ({id, username})),
			days: days.value,
			allow_automations: props.chat && allowAutomations.value,
		})
		notice.value = t('aiSharing.grantSuccess', {count: added})
		selected.value = []
		allowAutomations.value = false
		days.value = 30
	} catch (error) {
		if (!isRequestContextAbort(error)) errorMessage.value = t('aiSharing.grantFailed')
	}
}
async function confirmRevoke() {
	const person = pendingRevoke.value
	if (!person?.grant_id || busy.value) return
	notice.value = errorMessage.value = ''
	try {
		await revoke.mutateAsync(person.grant_id)
		notice.value = t('aiSharing.revoked', {username: person.username})
	} catch (error) {
		if (!isRequestContextAbort(error)) errorMessage.value = t('aiSharing.revokeFailed')
	} finally {
		pendingRevoke.value = null
	}
}
</script>

<template>
	<Modal
		class="model-sharing-dialog"
		:aria-label="t('aiSharing.title', {name})"
		:loading="busy"
		@close="emit('close')"
	>
		<section class="share-sheet">
			<header class="share-sheet__header">
				<div class="share-sheet__symbol">
					<Icon
						icon="share-alt"
						aria-hidden="true"
					/>
				</div>
				<div class="share-sheet__title">
					<h2>{{ t('aiSharing.title', {name}) }}</h2>
					<p>{{ model }}</p>
				</div>
				<XButton
					type="button"
					variant="tertiary"
					icon="times"
					:aria-label="t('misc.closeDialog')"
					:aria-disabled="busy"
					@click="!busy && emit('close')"
				/>
			</header>

			<div class="share-sheet__scroll">
				<p class="share-sheet__hint">
					{{ t('aiSharing.ownerNotice') }}
				</p>
				<p
					v-if="edited"
					class="share-sheet__hint"
				>
					{{ t('aiSharing.savedOnly') }}
				</p>
				<div class="people-tools">
					<SegmentedControl
						v-model="scope"
						:label="t('aiSharing.recipients')"
						:options="tabs"
					/>
					<label class="people-search">
						<Icon
							icon="search"
							aria-hidden="true"
						/>
						<input
							v-model="search"
							class="input"
							type="search"
							maxlength="250"
							:aria-label="t('aiSharing.search')"
							:placeholder="t('aiSharing.search')"
							autocomplete="off"
						>
					</label>
				</div>
				<div
					v-if="people.isError.value"
					class="people-placeholder"
					role="alert"
				>
					{{ t('aiSharing.loadFailed') }}
					<XButton
						type="button"
						variant="secondary"
						class="is-small"
						@click="people.refetch()"
					>
						{{ t('speechSettings.retry') }}
					</XButton>
				</div>
				<p
					v-else-if="searching || !result?.items.length"
					class="people-placeholder"
					role="status"
				>
					{{ t(searching ? 'aiSharing.searching' : scope === 'shared' && !query.trim() ? 'aiSharing.noGrants' : 'aiSharing.noResults') }}
				</p>
				<ul
					v-else
					class="people"
					:aria-label="t('aiSharing.recipients')"
				>
					<li
						v-for="person in result.items"
						:key="person.id"
						:class="{'is-picked': picked(person)}"
					>
						<label class="person">
							<input
								v-if="eligible(person)"
								type="checkbox"
								:checked="picked(person)"
								:disabled="busy || !picked(person) && selected.length >= limit"
								:aria-label="t('aiSharing.select', {username: person.username})"
								@change="toggle(person)"
							>
							<Icon
								v-else
								:icon="person.available ? 'check' : 'pause'"
								class="person__check"
								aria-hidden="true"
							/>
							<span class="person__info">
								<span>
									<strong dir="auto">{{ person.name || person.username }}</strong>
									<bdi v-if="person.name">@{{ person.username }}</bdi>
								</span>
								<small v-if="!person.available">{{ t('aiSharing.suspended') }}</small>
								<small v-if="person.expired">{{ t('aiSharing.expired') }}</small>
								<small v-else-if="person.grant_id">
									{{ person.expires_at ? t('aiSharing.until', {date: formatDateShort(person.expires_at)}) : t('aiSharing.openEnded') }}
									<template v-if="chat"> · {{ t(person.allow_automations ? 'aiSharing.withSchedules' : 'aiSharing.manualOnly') }}</template>
								</small>
							</span>
						</label>
						<XButton
							v-if="person.grant_id"
							type="button"
							variant="tertiary"
							danger
							class="is-small"
							:aria-label="t('aiSharing.revokeFor', {username: person.username})"
							:aria-disabled="busy"
							@click="!busy && (pendingRevoke = person)"
						>
							{{ t('aiSharing.revoke') }}
						</XButton>
					</li>
				</ul>
				<nav
					v-if="result && !people.isError.value && result.total_pages > 1"
					class="share-pages"
					:aria-label="t('aiSharing.recipients')"
				>
					<XButton
						type="button"
						variant="secondary"
						icon="chevron-right"
						class="previous"
						:aria-label="t('aiSharing.previous')"
						:aria-disabled="page <= 1"
						@click="page > 1 && page--"
					/>
					<span>{{ page }} / {{ result.total_pages }}</span>
					<XButton
						type="button"
						variant="secondary"
						icon="chevron-right"
						:aria-label="t('aiSharing.next')"
						:aria-disabled="page >= result.total_pages"
						@click="page < result.total_pages && page++"
					/>
				</nav>
				<div
					v-if="selected.length"
					class="selection"
				>
					<button
						v-for="person in selected"
						:key="person.id"
						type="button"
						:disabled="busy"
						:aria-label="t('aiSharing.unselect', {username: person.username})"
						@click="unpick(person)"
					>
						<bdi>@{{ person.username }}</bdi>
						<Icon
							icon="times"
							aria-hidden="true"
						/>
					</button>
					<p v-if="selected.length === limit">
						{{ t('aiSharing.limit', {limit}) }}
					</p>
				</div>
				<div
					v-if="!managing"
					class="grant-options"
				>
					<label class="grant-option">
						{{ t('aiSharing.duration') }}
						<span class="select">
							<select
								v-model="days"
								:disabled="busy"
							>
								<option
									v-for="duration in [1, 7, 30, 90, 365, 0]"
									:key="duration"
									:value="duration"
								>
									{{ duration ? t('aiSharing.days', {count: duration}, duration) : t('aiSharing.openEnded') }}
								</option>
							</select>
						</span>
					</label>
					<label
						v-if="chat"
						class="grant-option"
					>
						<input
							v-model="allowAutomations"
							type="checkbox"
							:disabled="busy"
						>
						{{ t('aiSharing.schedules') }}
					</label>
				</div>
				<p
					v-if="!managing && days === 0"
					class="share-sheet__hint"
				>
					{{ t('aiSharing.neverExpiresHint') }}
				</p>
				<p
					v-if="!managing && allowAutomations"
					class="share-sheet__hint"
				>
					{{ t('aiSharing.schedulesCost') }}
				</p>
			</div>
			<footer class="share-sheet__footer">
				<p
					:role="errorMessage ? 'alert' : 'status'"
					:class="{'has-error': errorMessage}"
				>
					{{ errorMessage || notice || (managing ? t('aiSharing.grantListHint') : selected.length ? t('aiSharing.review', {count: selected.length}) : t('aiSharing.pick')) }}
				</p>
				<XButton
					v-if="managing"
					type="button"
					icon="plus"
					:aria-disabled="busy"
					@click="!busy && (scope = 'all')"
				>
					{{ t('aiSharing.addPeople') }}
				</XButton>
				<XButton
					v-else
					type="button"
					icon="share-alt"
					:loading="grant.isPending.value"
					:aria-disabled="!canGrant"
					@click="share"
				>
					{{ selected.length ? t('aiSharing.grantTo', {count: selected.length}, selected.length) : t('aiSharing.share') }}
				</XButton>
			</footer>
		</section>
	</Modal>
	<Modal
		v-if="pendingRevoke"
		danger
		:confirm-label="t('aiSharing.revoke')"
		@close="pendingRevoke = null"
		@submit="confirmRevoke"
	>
		<template #header>
			{{ t('aiSharing.revokeFor', {username: pendingRevoke.username}) }}
		</template>
		<template #text>
			{{ t('aiSharing.revokeNotice', {name}) }}
		</template>
	</Modal>
</template>

<style lang="scss" scoped>
:global(.modal-dialog.model-sharing-dialog > .modal-container > .close) {
	display: none;
}

.share-sheet {
	display: grid;
	grid-template-rows: auto minmax(0, 1fr) auto;
	max-block-size: calc(100dvh - 2.25rem - env(safe-area-inset-top) - env(safe-area-inset-bottom));
	border: 1px solid var(--border-subtle);
	border-radius: var(--radius-lg);
	background: var(--surface);
	color: var(--text-primary);
	font-size: var(--text-sm);
	text-align: start;
	overflow-wrap: anywhere;

	p, h2 {
		margin: 0;
		line-height: 1.5;
	}

	input[type='checkbox'] {
		flex: none;
		inline-size: 1.15rem;
		block-size: 1.15rem;
		accent-color: var(--primary);
		cursor: pointer;
	}

	&__header, &__footer {
		display: flex;
		align-items: center;
		min-inline-size: 0;
		padding: var(--space-3) var(--space-4);
		gap: var(--space-3);
	}

	&__header {
		border-block-end: 1px solid var(--border-subtle);
		background: linear-gradient(110deg, color-mix(in srgb, var(--primary) 6%, transparent), transparent 80%);
	}

	&__symbol {
		display: grid;
		place-items: center;
		flex: none;
		inline-size: 2.5rem;
		block-size: 2.5rem;
		border-radius: var(--radius-md);
		background: var(--surface-active);
		color: var(--primary);
		font-size: var(--text-lg);
	}

	&__title {
		flex: 1;
		min-inline-size: 0;
		max-block-size: 18dvh;
		overflow: auto;

		h2 {
			font-size: var(--text-lg);
			font-weight: var(--weight-semibold);
		}

		p {
			color: var(--text-secondary);
		}
	}

	&__scroll {
		min-inline-size: 0;
		overflow: auto;
		overscroll-behavior: contain;
		padding: var(--space-4);
	}

	&__hint, &__footer p {
		color: var(--text-secondary);
	}

	&__hint + &__hint, p.has-error {
		color: var(--danger);
	}

	&__footer {
		border-block-start: 1px solid var(--border-subtle);
		justify-content: space-between;

		p {
			max-block-size: 16dvh;
			overflow: auto;
		}
	}

	@media screen and (max-width: $tablet - 1px) {
		border-radius: 0 0 var(--radius-lg) var(--radius-lg);
		max-block-size: calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom));
	}
}

.people-tools, .grant-options, .selection, .share-pages, .grant-option {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--space-2);
}

.people-tools, .grant-options {
	justify-content: space-between;
	margin-block-start: var(--space-3);
}

.grant-option {
	min-block-size: 2.75rem;
	cursor: pointer;
}

.people-search {
	position: relative;
	flex: 1 1 12rem;
	min-inline-size: 0;

	svg {
		position: absolute;
		z-index: 1;
		inset-block-start: 50%;
		inset-inline-start: .75rem;
		translate: 0 -50%;
		color: var(--text-secondary);
		pointer-events: none;
	}

	input {
		padding-inline-start: 2rem;
		font-size: 1rem;
	}
}

.people-placeholder {
	padding: var(--space-5);
	text-align: center;
	color: var(--text-secondary);
}

.people {
	overflow: clip;
	margin: var(--space-3) 0 0;
	padding: 0;
	list-style: none;
	border: 1px solid var(--border-subtle);
	border-radius: var(--radius-md);

	li {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding-inline: var(--space-3);
		transition: background-color var(--motion-fast) var(--ease-enter);
	}

	li + li {
		border-block-start: 1px solid var(--border-subtle);
	}

	.is-picked {
		background: var(--surface-active);
	}
}

.person {
	flex: 1;
	min-inline-size: 0;
	display: flex;
	align-items: center;
	gap: var(--space-3);
	padding-block: var(--space-2);
	min-block-size: 3rem;
	cursor: pointer;

	&__check {
		color: var(--primary);
		inline-size: 1.15rem;
		flex: none;
	}

	&__info {
		min-inline-size: 0;
		display: grid;
		gap: var(--space-1);
	}

	bdi {
		color: var(--text-secondary);
		margin-inline-start: .45rem;
	}

	small {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
}

.previous :deep(svg) { rotate: 180deg; }

.share-pages {
	justify-content: center;
	margin-block-start: var(--space-2);
}

.selection {
	margin-block-start: var(--space-3);

	button {
		display: inline-flex;
		align-items: center;
		max-inline-size: 100%;
		gap: var(--space-2);
		background: var(--surface-active);
		border: 1px solid var(--border-subtle);
		border-radius: var(--radius-full);
		color: var(--primary);
		font-size: var(--text-sm);
		padding: .4rem .8rem;
		cursor: pointer;
	}
}

@media (prefers-reduced-motion: reduce) {
	.people li {
		transition: none;
	}
}
</style>
