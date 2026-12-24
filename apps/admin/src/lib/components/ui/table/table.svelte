<script lang="ts">
	import { cn, type WithElementRef } from "#lib/utils.js";
	import type { HTMLTableAttributes } from "svelte/elements";

	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLTableAttributes> = $props();
</script>

<div data-slot="table-container" class="table-scroll relative w-full overflow-x-auto">
	<table bind:this={ref} data-slot="table" class={cn("w-full caption-bottom text-sm", className)} {...restProps}>
		{@render children?.()}
	</table>
</div>

<style>
	/* On a narrow screen a table is wider than its box and scrolls sideways. A shadow at an edge says
	   that more is hidden there: the covers move with the table and hide the shadow at its two ends. */
	.table-scroll {
		--cover: var(--background);
		--shade: color-mix(in oklab, var(--foreground) 28%, transparent);
		background:
			linear-gradient(to right, var(--cover) 40%, transparent) left center,
			linear-gradient(to left, var(--cover) 40%, transparent) right center,
			linear-gradient(to right, var(--shade), transparent) left center,
			linear-gradient(to left, var(--shade), transparent) right center;
		background-repeat: no-repeat;
		background-size:
			2.5rem 100%,
			2.5rem 100%,
			0.75rem 100%,
			0.75rem 100%;
		background-attachment: local, local, scroll, scroll;
	}
</style>
