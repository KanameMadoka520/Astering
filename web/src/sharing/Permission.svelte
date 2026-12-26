<script lang="ts">
	import { role } from './model'
	let {
		zh,
		level = $bindable(0),
		team = false,
		link = false,
		disabled = false,
	}: { zh: boolean; level?: number; team?: boolean; link?: boolean; disabled?: boolean } = $props()
</script>

<fieldset {disabled}>
	<legend>{team ? (zh ? '团队角色' : 'Team role') : zh ? '项目权限' : 'Project permission'}</legend>
	<div>
		{#each team ? [0, 2] : [0, 1, 2] as n}
			<label class={{ chosen: level === n }}>
				<input type="radio" name="level" bind:group={level} value={n} />{team
					? n === 2
						? zh
							? '管理员'
							: 'Admin'
						: zh
							? '成员'
							: 'Member'
					: role(n, zh)}
			</label>
		{/each}
	</div>
	<p class="hint">
		{#if team}{level === 2
				? zh
					? '可管理团队资料、成员和团队星图，或删除整个团队。'
					: 'Can manage the profile, members and team spaces, or delete the entire team.'
				: zh
					? '加入后即可使用团队获授权的项目和资料。'
					: 'Members gain access to projects and resources shared with this team.'}
		{:else if level === 2}{link
				? zh
					? '此链接授予访客管理级权限，但仅适用于开放给访客的功能，不能再次授权。'
					: 'Grants management access only for features available to guests. Visitors cannot grant access to others.'
				: zh
					? '可更改项目设置、分享权限和删除项目。'
					: 'Can manage settings, share access and delete the project.'}
		{:else if level === 1}{zh ? '可以查看并更改任务内容。' : 'Can view and change tasks.'}
		{:else}{zh ? '可以查看项目内容和任务附件。' : 'Can view project content and task attachments.'}{/if}
	</p>
</fieldset>

<style>
	fieldset {
		border: 0;
		margin: 0;
		padding: 0;
		min-width: 0;
		margin-block-end: 12px;
	}
	legend {
		color: var(--muted);
		font-size: 0.81rem;
		font-weight: 600;
		margin-bottom: 7px;
	}
	div {
		display: flex;
		gap: 5px;
		margin-bottom: 8px;
	}
	label {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		flex-wrap: wrap;
		min-height: 44px;
		padding: 4px 2px;
		border: 1px solid var(--line);
		cursor: pointer;
	}
	label.chosen {
		border-color: var(--blue);
		color: var(--blue);
		background: color-mix(in srgb, var(--blue) 6%, var(--surface));
	}
	input {
		margin: 0;
		width: 16px;
		height: 16px;
	}
</style>
