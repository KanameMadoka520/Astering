<script setup lang="ts">
import {
	ref,
	computed,
} from 'vue'
import {useI18n} from 'vue-i18n'
import {useRouteQuery} from '@vueuse/router'

import {useTitle} from '@/composables/useTitle'
import {useClampedPage} from '@/composables/useClampedPage'
import {useDelayedLoading} from '@/composables/useDelayedLoading'
import {useAuthStore} from '@/stores/auth'
import {formatDateShort, formatDateSince} from '@/helpers/time/formatDate'
import {sessionDevice} from '@/helpers/sessionDevice'
import {useQuery} from '@tanstack/vue-query'
import {sessionsQuery, useDeleteSessionMutation} from '@/client/queries/sessions'
import {normalizePageNumber} from '@/client/queries/pagination'
import type {Session} from '@/client/generated'
import LoadError from '@/components/misc/state/LoadError.vue'
import Pagination from '@/components/misc/Pagination.vue'
import PageHeader from '@/components/misc/state/PageHeader.vue'

const {t} = useI18n({useScope: 'global'})
useTitle(() => `${t('user.settings.sessions.title')} - ${t('user.settings.title')}`)

const authStore = useAuthStore()
const page = useRouteQuery('page', '1', {transform: normalizePageNumber})
// The page shows its own load error: an unknown list must not read as "no other sessions".
const sessionQuery = useQuery(computed(() => ({...sessionsQuery(page.value), meta: {handlesError: true}})))
const sessions = computed(() => (sessionQuery.data.value?.items ?? []).map(session => ({
	...session,
	label: sessionDevice(session.device_info),
})))
const totalPages = computed(() => sessionQuery.data.value?.total_pages ?? 0)
useClampedPage(page, sessionQuery)
const reloading = useDelayedLoading(sessionQuery.isPlaceholderData)
const deleteMutation = useDeleteSessionMutation()

const showDeleteModal = ref(false)
const sessionToDelete = ref<Session | null>(null)

function confirmDelete(session: Session) {
	sessionToDelete.value = session
	showDeleteModal.value = true
}

// The dialog stays open (and busy) until the session is revoked; a failure leaves it open to retry or cancel.
async function deleteSession() {
	const session = sessionToDelete.value
	if (deleteMutation.isPending.value || !session?.id) return

	try {
		await deleteMutation.mutateAsync(session.id)
	} catch { return }
	if (sessionToDelete.value?.id !== session.id) return
	showDeleteModal.value = false
	sessionToDelete.value = null
}
</script>

<template>
	<div class="settings-page">
		<PageHeader
			:title="$t('user.settings.sessions.title')"
			:description="$t('user.settings.sessions.description')"
		/>
		<Card :loading="sessionQuery.isPending.value">
			<LoadError
				v-if="sessionQuery.isError.value && !sessionQuery.data.value"
				:message="$t('user.settings.accessLoadError')"
				:retry="() => sessionQuery.refetch()"
			/>

			<div
				v-if="sessions.length > 0"
				class="session-list loader-container"
				:class="{'is-loading': reloading}"
			>
				<table class="table">
					<thead>
						<tr>
							<th scope="col">
								{{ $t('user.settings.sessions.deviceInfo') }}
							</th>
							<th scope="col">
								{{ $t('user.settings.sessions.ipAddress') }}
							</th>
							<th scope="col">
								{{ $t('user.settings.sessions.lastActive') }}
							</th>
							<th
								scope="col"
								class="has-text-end"
							>
								{{ $t('misc.actions') }}
							</th>
						</tr>
					</thead>
					<tbody>
						<tr
							v-for="session in sessions"
							:key="session.id"
						>
							<td class="session-device">
								<span
									v-if="session.id === authStore.currentSessionId"
									class="tag is-primary"
								>
									{{ $t('user.settings.sessions.current') }}
								</span>
								<details v-if="session.label">
									<summary>{{ session.label }}</summary>
									<bdi>{{ session.device_info }}</bdi>
								</details>
								<strong v-else><bdi>{{ session.device_info || t('user.settings.sessions.unknownDevice') }}</bdi></strong>
								<small v-if="session.created">
									{{ t('user.settings.sessions.signedIn', {date: formatDateShort(session.created)}) }}
								</small>
							</td>
							<td class="session-network">
								<span aria-hidden="true">{{ t('user.settings.sessions.ipAddress') }}</span>
								<bdi dir="ltr">{{ session.ip_address || '—' }}</bdi>
							</td>
							<td class="session-activity">
								<span aria-hidden="true">{{ t('user.settings.sessions.lastActive') }}</span>
								<time
									:datetime="session.last_active"
									:title="formatDateShort(session.last_active)"
								>{{ formatDateSince(session.last_active) || '—' }}</time>
							</td>
							<td class="session-actions has-text-end">
								<XButton
									v-if="session.id !== authStore.currentSessionId"
									variant="secondary"
									danger
									class="is-small"
									@click="confirmDelete(session)"
								>
									{{ $t('user.settings.sessions.revoke') }}
								</XButton>
							</td>
						</tr>
					</tbody>
				</table>
			</div>

			<p v-else-if="sessionQuery.isSuccess.value">
				{{ $t('user.settings.sessions.noOtherSessions') }}
			</p>

			<Pagination
				:total-pages="totalPages"
				:current-page="page"
			/>

			<Modal
				danger
				:enabled="showDeleteModal"
				:confirm-label="$t('user.settings.sessions.delete.confirm')"
				@close="showDeleteModal = false"
				@submit="deleteSession"
			>
				<template #header>
					{{ $t('user.settings.sessions.delete.header') }}
				</template>

				<template #text>
					<p v-if="sessionToDelete">
						<strong>{{ $t('user.settings.sessions.delete.subject', {device: sessionToDelete.device_info, ip: sessionToDelete.ip_address}) }}</strong>
					</p>
					<p>
						{{ $t('user.settings.sessions.delete.text') }}
					</p>
				</template>
			</Modal>
		</Card>
	</div>
</template>

<style lang="scss" scoped>
.session-list {
	container-type: inline-size;
}

.session-list .table {
	inline-size: 100%;
	background: transparent;
	font-size: var(--text-md);

	th, td {
		border-color: var(--border-subtle);
		vertical-align: middle;
	}

	th {
		white-space: nowrap;
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}

	.session-device {
		overflow-wrap: anywhere;
		inline-size: 43%;

		summary {
			font-weight: var(--weight-semibold);
			cursor: pointer;
			color: var(--text-primary);
			padding-block: .3rem;
			border-radius: var(--radius-xs);

			&:hover {
				color: var(--link);
			}

			&:focus-visible {
				@include focus-ring;
			}
		}

		details bdi, small {
			display: block;
			color: var(--text-secondary);
			font-size: var(--text-sm);
		}

		.tag {
			font-weight: var(--weight-semibold);
			border-radius: var(--radius-sm);
			margin-block: .25rem;
		}
	}

	.session-network {
		overflow-wrap: anywhere;
		font-variant-numeric: tabular-nums;
	}

	.session-network span, .session-activity span {
		display: none;
	}

	.session-actions .button {
		white-space: nowrap;
	}
}

@container (width < 44rem) {
	.session-list .table {
		display: block;

		thead {
			// Keep the column headers available to assistive technology.
			position: absolute;
			inline-size: 1px;
			block-size: 1px;
			clip-path: inset(50%);
			overflow: hidden;
		}

		tbody {
			display: grid;
		}

		tr {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			padding-block: var(--space-3);
			align-items: start;
			gap: var(--space-2);
			border-block-end: 1px solid var(--border-subtle);

			&:first-child {
				padding-block-start: 0;
			}

			&:last-child {
				padding-block-end: 0;
				border: 0;
			}
		}

		td, .session-device {
			inline-size: auto;
			border: 0;
			padding: 0;
			min-inline-size: 0;
		}

		.session-actions {
			grid-area: 1 / 2;

			.button {
				min-block-size: 2.5rem;
			}
		}

		.session-network, .session-activity {
			grid-column: 1 / -1;
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			gap: var(--space-1) var(--space-3);
			justify-content: space-between;

			span {
				display: inline;
				font-size: var(--text-sm);
				color: var(--text-secondary);
			}
		}
	}
}
</style>
