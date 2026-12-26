<script lang="ts">
	import { Images } from '@lucide/svelte'
	import type { Operation } from '@sdk/types.gen'
	import { imageProposal } from './evidence'
	let { operation, zh, dirty }: { operation: Operation; zh: boolean; dirty: boolean } = $props()
	let item = $derived(imageProposal(operation))
</script>

{#if item}
	<section class="ar-image-review">
		<strong><Images size={17} />{item.name}</strong>
		{#if dirty}
			<p role="status">
				{zh
					? '参数已修改，请更新预览后再核对图片和位置。'
					: 'Update the preview to verify the image and placement after editing.'}
			</p>
		{:else}
			{#if item.preview}
				<figure>
					<img src={item.preview} alt={item.file} />
					<figcaption>
						{item.file}<br />{item.dimensions} · {item.host ||
							(item.reused
								? zh
									? '复用网盘原件'
									: 'Existing Drive file'
								: zh
									? '导入网盘'
									: 'Import to Drive')}
					</figcaption>
				</figure>
			{/if}
			{#if item.remove}
				<p>
					{zh
						? '只移除这里的图片。原文件和已有附件仍然保留。'
						: 'Remove this image reference. Keep the original file and existing attachments.'}
				</p>
			{:else if item.drive}
				<p>
					{zh
						? '保存在你的私人网盘中，不更改项目背景。'
						: 'Save to your private Drive. The project background stays unchanged.'}
				</p>
			{:else}
				<p>
					{zh
						? '能查看此项目的人也能看到这张图片。个人网盘和原会话保持私密。'
						: 'People who can see this project will see the image. Your Drive and original chat stay private.'}
				</p>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.ar-image-review {
		border-inline-start: 3px solid var(--blue);
		background: var(--paper);
		padding: 10px 12px;
		overflow-wrap: anywhere;
	}
	strong,
	figure {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	strong :global(svg) {
		flex-shrink: 0;
	}
	figure {
		margin: 8px 0;
		flex-wrap: wrap;
	}
	figcaption {
		flex: 1 1 98px;
		font-size: 0.81rem;
		color: var(--dim);
	}
	img {
		width: min(130px, 100%);
		height: auto;
		max-height: 120px;
		object-fit: contain;
	}
	p {
		margin: 6px 0 0;
		line-height: 1.55;
		font-size: 0.87rem;
	}
</style>
