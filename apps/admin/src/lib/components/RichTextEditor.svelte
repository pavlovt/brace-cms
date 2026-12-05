<script lang="ts">
	import { Editor, Node } from '@tiptap/core';
	import StarterKit from '@tiptap/starter-kit';
	import { toast } from 'svelte-sonner';
	import BoldIcon from '@lucide/svelte/icons/bold';
	import CodeIcon from '@lucide/svelte/icons/code';
	import CodeXmlIcon from '@lucide/svelte/icons/code-xml';
	import SquarePlayIcon from '@lucide/svelte/icons/square-play';
	import Heading2Icon from '@lucide/svelte/icons/heading-2';
	import Heading3Icon from '@lucide/svelte/icons/heading-3';
	import Heading4Icon from '@lucide/svelte/icons/heading-4';
	import ItalicIcon from '@lucide/svelte/icons/italic';
	import LinkIcon from '@lucide/svelte/icons/link';
	import ListIcon from '@lucide/svelte/icons/list';
	import ListOrderedIcon from '@lucide/svelte/icons/list-ordered';
	import MinusIcon from '@lucide/svelte/icons/minus';
	import QuoteIcon from '@lucide/svelte/icons/quote';
	import Redo2Icon from '@lucide/svelte/icons/redo-2';
	import StrikethroughIcon from '@lucide/svelte/icons/strikethrough';
	import UnderlineIcon from '@lucide/svelte/icons/underline';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import { embedProvider, headingLevels, isSafeHref } from '@brace-cms/schema';
	import type { Component } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';

	/** A Tiptap editor for a rich text field. The value is the document tree, or null when empty. */
	let {
		value = $bindable(),
		id,
		label,
		invalid = false,
		describedby,
	}: { value: unknown; id: string; label: string; invalid?: boolean; describedby?: string } = $props();

	let editor = $state<Editor | null>(null);
	// bumped on every change, so the toolbar shows what is active at the cursor
	let version = $state(0);

	const initial = () => value;

	/**
	 * A pasted link, shown as its title. The provider's embed code is never put into the admin. A new
	 * one has only its link until the entry is saved, which looks it up.
	 */
	const keys = ['url', 'provider', 'title', 'html', 'author', 'thumbnail', 'width', 'height'];
	const EmbedNode = Node.create({
		name: 'embed',
		group: 'block',
		atom: true,
		addAttributes: () => Object.fromEntries(keys.map((key) => [key, { default: null, rendered: false }])),
		parseHTML: () => [{ tag: 'div[data-embed]', getAttrs: (element) => ({ url: element.getAttribute('data-embed') }) }],
		renderHTML: ({ node }) => [
			'div',
			{ 'data-embed': node.attrs.url, class: 'rich-text-embed', dir: 'auto' },
			node.attrs.title ? `${node.attrs.title} (${node.attrs.url})` : node.attrs.url,
		],
	});

	function addEmbed() {
		const url = prompt(m.embed_prompt())?.trim();
		if (!url) return;
		if (embedProvider(url, [new URL(url, 'https://x.invalid').hostname])) editor!.chain().focus().insertContent({ type: 'embed', attrs: { url } }).run();
		else toast.error(m.embed_hint());
	}

	function mount(element: HTMLElement) {
		const instance = new Editor({
			element,
			extensions: [StarterKit.configure({ heading: { levels: headingLevels as (1 | 2 | 3 | 4 | 5 | 6)[] }, link: { openOnClick: false } }), EmbedNode],
			content: (initial() as object | null) ?? '',
			editorProps: {
				attributes: {
					id,
					role: 'textbox',
					'aria-multiline': 'true',
					'aria-label': label,
					...(invalid ? { 'aria-invalid': 'true' } : {}),
					...(describedby ? { 'aria-describedby': describedby } : {}),
					dir: 'auto',
					class: 'rich-text min-h-40 px-3 py-2 outline-none',
				},
			},
			onTransaction: () => version++,
			onUpdate: ({ editor: e }) => {
				value = e.isEmpty ? null : e.getJSON();
			},
		});
		editor = instance;
		return {
			destroy() {
				instance.destroy();
				editor = null;
			},
		};
	}

	// Toolbar buttons don't take focus on mousedown (see the template): otherwise the editor
	// loses its cursor and a format would apply to the last line instead of the current one.
	const active = (name: string, attrs?: Record<string, unknown>) => {
		version;
		return editor?.isActive(name, attrs) ?? false;
	};

	function editLink() {
		if (!editor) return;
		const current = editor.getAttributes('link').href ?? '';
		const href = prompt(m.link_prompt(), current);
		if (href === null) return;
		const chain = editor.chain().focus().extendMarkRange('link');
		if (href.trim() === '') chain.unsetLink().run();
		else if (isSafeHref(href.trim())) chain.setLink({ href: href.trim() }).run();
		else toast.error(m.link_unsafe());
	}

	type Tool = { label: string; icon: Component; active?: () => boolean; run: () => void };
	let tools = $derived<Tool[][]>(
		editor
			? [
					[
						{ label: m.rt_bold(), icon: BoldIcon, active: () => active('bold'), run: () => editor!.chain().focus().toggleBold().run() },
						{ label: m.rt_italic(), icon: ItalicIcon, active: () => active('italic'), run: () => editor!.chain().focus().toggleItalic().run() },
						{ label: m.rt_underline(), icon: UnderlineIcon, active: () => active('underline'), run: () => editor!.chain().focus().toggleUnderline().run() },
						{ label: m.rt_strike(), icon: StrikethroughIcon, active: () => active('strike'), run: () => editor!.chain().focus().toggleStrike().run() },
						{ label: m.rt_code(), icon: CodeIcon, active: () => active('code'), run: () => editor!.chain().focus().toggleCode().run() },
						{ label: m.rt_link(), icon: LinkIcon, active: () => active('link'), run: editLink },
					],
					[
						{ label: m.rt_heading({ level: 2 }), icon: Heading2Icon, active: () => active('heading', { level: 2 }), run: () => editor!.chain().focus().toggleHeading({ level: 2 }).run() },
						{ label: m.rt_heading({ level: 3 }), icon: Heading3Icon, active: () => active('heading', { level: 3 }), run: () => editor!.chain().focus().toggleHeading({ level: 3 }).run() },
						{ label: m.rt_heading({ level: 4 }), icon: Heading4Icon, active: () => active('heading', { level: 4 }), run: () => editor!.chain().focus().toggleHeading({ level: 4 }).run() },
					],
					[
						{ label: m.rt_bullets(), icon: ListIcon, active: () => active('bulletList'), run: () => editor!.chain().focus().toggleBulletList().run() },
						{ label: m.rt_numbers(), icon: ListOrderedIcon, active: () => active('orderedList'), run: () => editor!.chain().focus().toggleOrderedList().run() },
						{ label: m.rt_quote(), icon: QuoteIcon, active: () => active('blockquote'), run: () => editor!.chain().focus().toggleBlockquote().run() },
						{ label: m.rt_code_block(), icon: CodeXmlIcon, active: () => active('codeBlock'), run: () => editor!.chain().focus().toggleCodeBlock().run() },
						{ label: m.rt_rule(), icon: MinusIcon, run: () => editor!.chain().focus().setHorizontalRule().run() },
						{ label: m.rt_embed(), icon: SquarePlayIcon, run: addEmbed },
					],
					[
						{ label: m.rt_undo(), icon: Undo2Icon, run: () => editor!.chain().focus().undo().run() },
						{ label: m.rt_redo(), icon: Redo2Icon, run: () => editor!.chain().focus().redo().run() },
					],
				]
			: [],
	);
</script>

<template lang="braceml">
	div class="rounded-md border focus-within:ring-3 focus-within:ring-ring/50 aria-invalid:border-destructive" aria-invalid={invalid || undefined} {
		div role=toolbar aria-label={m.rt_toolbar({ field: label })} aria-controls={id} class="flex flex-wrap gap-0.5 border-b p-1" {
			each tools as group, g (g) {
				if g > 0 {
					span class="mx-1 my-1 w-px bg-border" aria-hidden=true
				}
				each group as tool (tool.label) {
					@const Icon = tool.icon
					button(
						type=button
						class="inline-flex size-8 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
						aria-label={tool.label}
						title={tool.label}
						aria-pressed={tool.active ? tool.active() : undefined}
						onmousedown={(e) => e.preventDefault()}
						onclick={tool.run}
					) {
						Icon class="size-4"
					}
				}
			}
		}
		// an action, since BraceML has no {@attach} yet (BUGS.md)
		div use:mount
	}
</template>

<style>
	:global(.rich-text > * + *) {
		margin-block-start: 0.75em;
	}
	:global(.rich-text h2) {
		font-size: 1.5em;
		font-weight: 600;
	}
	:global(.rich-text h3) {
		font-size: 1.25em;
		font-weight: 600;
	}
	:global(.rich-text h4) {
		font-weight: 600;
	}
	:global(.rich-text ul) {
		list-style: disc;
		padding-inline-start: 1.5em;
	}
	:global(.rich-text ol) {
		list-style: decimal;
		padding-inline-start: 1.5em;
	}
	:global(.rich-text blockquote) {
		border-inline-start: 3px solid var(--border);
		padding-inline-start: 1em;
		color: var(--muted-foreground);
	}
	:global(.rich-text code) {
		font-family: ui-monospace, monospace;
		font-size: 0.9em;
		background: var(--muted);
		border-radius: 0.25rem;
		padding: 0.1em 0.3em;
	}
	:global(.rich-text pre) {
		background: var(--muted);
		border-radius: 0.375rem;
		padding: 0.75em 1em;
		overflow-x: auto;
	}
	:global(.rich-text pre code) {
		background: none;
		padding: 0;
	}
	:global(.rich-text a) {
		text-decoration: underline;
		color: var(--primary);
	}
	:global(.rich-text-embed) {
		border: 1px solid var(--border);
		border-radius: 0.375rem;
		padding: 0.75em 1em;
		color: var(--muted-foreground);
		overflow-wrap: anywhere;
	}
	:global(.rich-text hr) {
		border-color: var(--border);
	}
</style>
