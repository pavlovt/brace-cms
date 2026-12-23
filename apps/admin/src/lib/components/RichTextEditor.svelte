<script lang="ts">
	import { Editor, Node } from '@tiptap/core';
	import StarterKit from '@tiptap/starter-kit';
	import { toast } from 'svelte-sonner';
	import BoldIcon from '@lucide/svelte/icons/bold';
	import CodeIcon from '@lucide/svelte/icons/code';
	import CodeXmlIcon from '@lucide/svelte/icons/code-xml';
	import SquarePlayIcon from '@lucide/svelte/icons/square-play';
	import ImageIcon from '@lucide/svelte/icons/image';
	import PaperclipIcon from '@lucide/svelte/icons/paperclip';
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
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import MediaPicker from '#lib/components/MediaPicker.svelte';
	import { isImage, uploadFile, type MediaItem } from '#lib/media.js';
	import { m } from '#lib/paraglide/messages.js';

	/** A Tiptap editor for a rich text field. The value is the document tree, or null when empty. */
	let {
		value = $bindable(),
		id,
		label,
		invalid = false,
		describedby,
		disabled = false,
	}: { value: unknown; id: string; label: string; invalid?: boolean; describedby?: string; disabled?: boolean } = $props();

	let editor = $state<Editor | null>(null);
	// a `fieldset disabled` does not stop contenteditable, so the editor is told
	$effect(() => {
		// no update event: this is not a change of the content
		editor?.setEditable(!disabled, false);
	});
	// bumped on every change, so the toolbar shows what is active at the cursor
	let version = $state(0);

	const initial = () => value;

	// What the editor last held. A value set from outside (an AI draft, its undo) is shown in the editor; the
	// editor's own changes are not set again.
	let own = JSON.stringify(initial() ?? null);
	$effect(() => {
		const next = JSON.stringify(value ?? null);
		if (next === own) return;
		own = next;
		editor?.commands.setContent((value as object | null) ?? '', { emitUpdate: false });
	});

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

	/**
	 * An image of the media library, at the file's own address. Only an image the editor made is read from pasted
	 * HTML (`data-media`), so nothing from another site is shown; the server checks the file when the entry is saved.
	 */
	const ImageNode = Node.create({
		name: 'image',
		group: 'block',
		atom: true,
		draggable: true,
		addAttributes: () =>
			Object.fromEntries(['media', 'src', 'alt', 'width', 'height'].map((key) => [key, { default: null, rendered: false }])),
		parseHTML: () => [
			{
				tag: 'img[data-media]',
				getAttrs: (element) => ({
					media: element.getAttribute('data-media'),
					src: element.getAttribute('src'),
					alt: element.getAttribute('alt'),
					width: Number(element.getAttribute('width')) || null,
					height: Number(element.getAttribute('height')) || null,
				}),
			},
		],
		renderHTML: ({ node }) => [
			'img',
			{
				src: node.attrs.src,
				alt: node.attrs.alt ?? '',
				'data-media': node.attrs.media,
				...(node.attrs.width && node.attrs.height ? { width: node.attrs.width, height: node.attrs.height } : {}),
			},
		],
	});

	// A link, an embed or an image's alt text is asked for in a dialog; the selection stays in the editor meanwhile.
	// `image` is the file whose alt text is asked for; without it, the alt text is that of the image selected.
	// `added`: the image was pasted or dropped, so only this question puts it in the text.
	type Asking = { kind: 'link' | 'embed' | 'alt'; address: string; image?: MediaItem; added?: boolean };
	let asking = $state<Asking | null>(null);
	// what the dialog still shows while it fades out
	let askingKind = $state<Asking['kind']>('link');
	$effect(() => {
		if (asking) askingKind = asking.kind;
	});

	// the media library, to pick an image or a file to link to
	let picking = $state<'image' | 'file' | null>(null);
	// the images waiting for their alt text, when several were pasted or dropped at once
	let waiting: Asking[] = [];
	function askAlt(image: MediaItem, added = false) {
		const question: Asking = { kind: 'alt', address: image.alt ?? '', image, added };
		if (asking) waiting.push(question);
		else asking = question;
	}

	function linkFile(item: MediaItem) {
		if (!editor) return;
		const link = { type: 'link', attrs: { href: item.url } };
		// the words selected become the link; with none, the file's name does
		if (editor.state.selection.empty) {
			editor.chain().focus().insertContent([{ type: 'text', text: item.filename, marks: [link] }, { type: 'text', text: ' ' }]).run();
		} else editor.chain().focus().extendMarkRange('link').setLink(link.attrs).run();
	}

	function picked(item: MediaItem) {
		const kind = picking;
		picking = null;
		if (kind === 'image') askAlt(item);
		else linkFile(item);
	}

	/** Files pasted or dropped into the text: each is uploaded, then an image is shown and any other file linked. */
	async function addFiles(files: File[]) {
		for (const file of files) {
			const note = toast.loading(m.uploading({ name: file.name }));
			try {
				const item = await uploadFile(file);
				toast.success(m.uploaded({ name: item.filename }), { id: note });
				if (isImage(item)) askAlt(item, true);
				else linkFile(item);
			} catch (e) {
				toast.error(`${file.name}: ${(e as { status?: number }).status === 413 ? m.file_too_large() : (e as Error).message}`, { id: note });
			}
		}
	}

	function addEmbed() {
		asking = { kind: 'embed', address: '' };
	}

	/** Puts a block in at the cursor, or after the block that is selected, which it would otherwise replace. */
	function addBlock(block: { type: string; attrs: Record<string, unknown> }) {
		if (!editor) return;
		const { selection } = editor.state;
		const at = 'node' in selection ? selection.to : { from: selection.from, to: selection.to };
		editor.chain().focus().insertContentAt(at, block).run();
	}

	function answer() {
		const given = asking;
		const address = given?.address.trim() ?? '';
		// an image that was pasted or dropped waits for its alt text, and an address that is not one stays in the
		// dialog to be put right
		if (given?.added && !address) return void toast.error(m.rt_image_needs_alt());
		if (given?.kind === 'embed' && address && (/\s/.test(address) || !URL.canParse(address)))
			return void toast.error(m.embed_hint());
		asking = waiting.shift() ?? null;
		if (!given || !editor) return;
		if (given.kind === 'alt') {
			// an image is not shown without alt text
			if (!address) return void toast.error(m.rt_image_needs_alt());
			const { image } = given;
			if (!image) editor.chain().focus().updateAttributes('image', { alt: address }).run();
			else {
				const attrs = { media: image.id, src: image.url, alt: address, width: image.width, height: image.height };
				addBlock({ type: 'image', attrs });
			}
			return;
		}
		if (given.kind === 'embed') {
			if (!address) return;
			// any host may be a Mastodon server; the API asks it when the entry is saved
			if (embedProvider(address, [new URL(address).hostname])) addBlock({ type: 'embed', attrs: { url: address } });
			else toast.error(m.embed_hint());
			return;
		}
		const chain = editor.chain().focus().extendMarkRange('link');
		if (address === '') chain.unsetLink().run();
		else if (isSafeHref(address)) chain.setLink({ href: address }).run();
		else toast.error(m.link_unsafe());
	}

	function mount(element: HTMLElement) {
		const instance = new Editor({
			element,
			extensions: [StarterKit.configure({ heading: { levels: headingLevels as (1 | 2 | 3 | 4 | 5 | 6)[] }, link: { openOnClick: false } }), EmbedNode, ImageNode],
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
				// files from the clipboard or dragged in are uploaded to the media library and put in the text
				handlePaste: (_view, event) => {
					const files = [...(event.clipboardData?.files ?? [])];
					if (!files.length || disabled) return false;
					event.preventDefault();
					void addFiles(files);
					return true;
				},
				handleDrop: (view, event, _slice, moved) => {
					const files = [...(event.dataTransfer?.files ?? [])];
					if (moved || !files.length || disabled) return false;
					event.preventDefault();
					const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
					if (at !== undefined) instance.commands.setTextSelection(at);
					void addFiles(files);
					return true;
				},
			},
			onTransaction: () => version++,
			onUpdate: ({ editor: e }) => {
				value = e.isEmpty ? null : e.getJSON();
				own = JSON.stringify(value ?? null);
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

	// with an image selected, its alt text is changed; otherwise an image is picked
	function editImage() {
		if (!editor) return;
		if (editor.isActive('image')) asking = { kind: 'alt', address: editor.getAttributes('image').alt ?? '' };
		else picking = 'image';
	}

	function editLink() {
		if (editor) asking = { kind: 'link', address: editor.getAttributes('link').href ?? '' };
	}

	// One tab stop for the whole toolbar, the arrow keys move between its buttons (the tool that
	// last had the focus is the one Tab comes back to).
	let toolbar = $state<HTMLElement | null>(null);
	let focused = $state<string | null>(null);
	function toolbarKey(e: KeyboardEvent) {
		if (!toolbar) return;
		const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
		const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
		if (at < 0) return;
		// the arrows point the way the line is read
		const rtl = getComputedStyle(toolbar).direction === 'rtl';
		const step = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
		const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : step ? (at + step + buttons.length) % buttons.length : -1;
		if (next < 0) return;
		e.preventDefault();
		buttons[next].focus();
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
						{ label: m.rt_image(), icon: ImageIcon, active: () => active('image'), run: editImage },
						{ label: m.rt_file(), icon: PaperclipIcon, run: () => (picking = 'file') },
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
		div role=toolbar aria-label={m.rt_toolbar({ field: label })} aria-controls={id} class="flex flex-wrap gap-0.5 border-b p-1" bind:this={toolbar} tabindex=-1 onkeydown={toolbarKey} onmousedown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }} {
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
						tabindex={(focused ?? tools[0][0].label) === tool.label ? 0 : -1}
						onfocus={() => (focused = tool.label)}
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

		MediaPicker(
			bind:open={() => picking !== null, (isOpen) => { if (!isOpen) picking = null; }}
			mimeTypes={picking === 'image' ? ['image/*'] : undefined}
			privacy=public
			needAlt={false}
			selected={[]}
			onpick={picked}
		)

		AlertDialog open={asking !== null} onOpenChange={(open) => { if (!open) { asking = null; waiting = []; } }} {
			AlertDialogContent {
				AlertDialogHeader {
					AlertDialogTitle '{askingKind === "embed" ? m.rt_embed() : askingKind === "alt" ? m.rt_image() : m.rt_link()}'
				}
				div class="grid gap-2" {
					if askingKind === 'alt' && asking?.image {
						p class="truncate text-sm text-muted-foreground" dir=ltr '{asking.image.filename}'
					}
					Label for="{id}-address" '{askingKind === "embed" ? m.embed_prompt() : askingKind === "alt" ? m.alt_text() : m.link_prompt()}'
					Input(
						id="{id}-address"
						dir={askingKind === 'alt' ? 'auto' : 'ltr'}
						maxlength={askingKind === 'alt' ? 500 : undefined}
						aria-describedby={askingKind === 'alt' ? `${id}-address-hint` : undefined}
						value={asking?.address ?? ''}
						oninput={(e) => { if (asking) asking.address = e.currentTarget.value; }}
						onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); answer(); } }}
					)
					if askingKind === 'alt' {
						p id="{id}-address-hint" class="text-xs text-muted-foreground" '{m.rt_image_alt_hint()}'
					}
				}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=button onclick={answer} '{m.apply()}'
				}
			}
		}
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
	:global(.rich-text img) {
		max-width: 100%;
		height: auto;
		border-radius: 0.375rem;
	}
	:global(.rich-text img.ProseMirror-selectednode) {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	:global(.rich-text hr) {
		border-color: var(--border);
	}
</style>
