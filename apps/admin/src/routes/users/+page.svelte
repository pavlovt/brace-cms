<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { roleLabel } from '#lib/roles.js';
	import { m } from '#lib/paraglide/messages.js';
	import UnsavedGuard from '#lib/components/UnsavedGuard.svelte';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { UserAi, UserInfo } from './+page.server';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	let issues = $derived<Record<string, string[]>>((form && 'issues' in form ? form.issues : null) ?? {});
	let link = $derived(form && 'link' in form ? form.link : null);
	let busy = $state(false);
	let pendingRemove = $state<UserInfo | null>(null);
	// the user whose own AI limits are being set
	let aiUser = $state<UserInfo | null>(null);
	let aiBusy = $state(false);
	/** What a user's own AI limits come to, in a few words; the defaults when they have none. */
	const aiSummary = (own: UserAi) => {
		if (own.off) return m.ai_user_summary_off();
		const parts = [
			own.perMinute !== undefined && m.ai_user_short_minute({ count: own.perMinute }),
			own.perDay !== undefined && m.ai_user_short_day({ count: own.perDay }),
		].filter(Boolean);
		return parts.length ? parts.join(' · ') : m.ai_user_default();
	};

	const label = (role: string) => roleLabel(role, data.roles);

	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }));

	async function copy(text: string) {
		await navigator.clipboard.writeText(text);
		toast.success(m.copied());
	}

	/** Toasts the action's outcome and reloads the lists. A role removed from the config shows as unknown. */
	const report = (success: string): SubmitFunction => () => async ({ result, update }) => {
		if (result.type === 'success') toast.success(success);
		else if (result.type === 'failure') toast.error(String(result.data?.message ?? m.load_failed()));
		await update({ reset: false });
	};
	let inviteForm = $state<HTMLFormElement | null>(null);
	let guard: ReturnType<typeof UnsavedGuard>;
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_users()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_users()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.users_intro()}'

	if link {
		div role=status class="mt-6 max-w-2xl rounded-md border border-primary/40 bg-primary/5 p-4" {
			p class="text-sm font-medium" '{link.reset ? m.reset_link_created({ email: link.email }) : m.invite_created({ email: link.email })}'
			div class="mt-2 flex gap-2" {
				Input readonly value={link.url} class="font-mono text-xs" aria-label={m.invite_link()} dir=ltr onfocus={(e) => e.currentTarget.select()}
				Button variant=outline onclick={() => copy(link.url)} {
					CopyIcon class="size-4"
					'{m.copy()}'
				}
			}
		}
	}

	Card class="mt-6 max-w-2xl" {
		CardHeader > CardTitle > h2 class="text-base" '{m.invite_user()}'
		CardContent {
			form(
				bind:this={inviteForm}
				method=POST
				action="?/invite"
				class="flex flex-wrap items-start gap-4"
				novalidate
				use:enhance={() => {
					busy = true;
					return async ({ result, update }) => {
						busy = false;
						await guard.done(result, () => update());
					};
				}}
			) {
				div class="grid min-w-56 flex-1 gap-2" {
					Label for="{id}-email" '{m.email()}'
					Input(
						id="{id}-email"
						name=email
						type=email
						required
						autocomplete=off
						aria-invalid={issues.email ? true : undefined}
						aria-describedby={issues.email ? `${id}-email-error` : undefined}
					)
					if issues.email {
						p id="{id}-email-error" class="text-sm text-destructive" '{issues.email.join(" ")}'
					}
				}
				div class="grid gap-2" {
					Label for="{id}-role" '{m.role()}'
					select id="{id}-role" name=role class="h-9 rounded-md border bg-transparent px-2 text-sm" {
						each data.roles as role (role.name) {
							option value={role.name} selected={role.name === 'editor'} '{label(role.name)}'
						}
					}
					if issues.role {
						p class="text-sm text-destructive" '{issues.role.join(" ")}'
					}
				}
				Button type=submit class="mt-[1.375rem]" disabled={busy} '{m.create_invite()}'
			}
			p class="mt-3 text-sm text-muted-foreground" '{m.roles_hint()}'
		}
	}

	h2 class="mt-8 text-lg font-semibold" '{m.users()}'
	form(
		method=POST
		action="?/requireTwoFactor"
		class="mt-3"
		use:enhance={({ formElement }) => async ({ result, update }) => {
			if (result.type === 'success') toast.success(result.data?.twoFactorRequired ? m.two_factor_required_on() : m.two_factor_required_off());
			else if (result.type === 'failure') {
				toast.error(String(result.data?.message ?? m.something_wrong()));
				formElement.querySelector('input')!.checked = data.twoFactorRequired;
			}
			await update({ reset: false });
		}}
	) {
		label class="flex items-center gap-2 text-sm font-medium" {
			input(
				type=checkbox
				name=required
				checked={data.twoFactorRequired}
				onchange={(e) => e.currentTarget.form?.requestSubmit()}
			)
			'{m.require_two_factor()}'
		}
		p class="mt-1 text-sm text-muted-foreground" '{m.require_two_factor_hint()}'
	}
	div class="mt-3 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.email()}'
				TableHead '{m.role()}'
				TableHead '{m.created()}'
				TableHead '{m.two_factor_column()}'
				if data.aiDefaults {
					TableHead '{m.ai_column()}'
				}
				TableHead class="w-0" > span class="sr-only" '{m.actions()}'
			}
			TableBody {
				each data.users as user (user.id) {
					TableRow {
						TableCell {
							span class="font-medium" '{user.email}'
							if user.id === data.user?.id {
								span class="ms-2 text-xs text-muted-foreground" '{m.you()}'
							}
						}
						TableCell {
							form(
								method=POST
								action="?/role"
								use:enhance={({ formElement }) => async ({ result, update }) => {
									if (result.type === 'success') toast.success(m.role_changed());
									else if (result.type === 'failure') {
										toast.error(String(result.data?.message ?? m.load_failed()));
										// the role stays as it was, so the menu goes back to it
										formElement.querySelector('select')!.value = user.role;
									}
									await update({ reset: false });
								}}
							) {
								input type=hidden name=id value={user.id}
								select(
									name=role
									aria-label="{m.role()}: {user.email}"
									class="h-8 rounded-md border bg-transparent px-2 text-sm"
									onchange={(e) => e.currentTarget.form?.requestSubmit()}
								) {
									each data.roles as role (role.name) {
										option value={role.name} selected={role.name === user.role} '{label(role.name)}'
									}
									if !data.roles.some((r) => r.name === user.role) {
										option value={user.role} selected disabled '{m.unknown_role({ role: user.role })}'
									}
								}
							}
						}
						TableCell class="whitespace-nowrap text-muted-foreground" '{dateFormat.format(new Date(user.createdAt))}'
						TableCell class="text-muted-foreground" '{user.twoFactor ? m.two_factor_yes() : m.two_factor_no()}'
						if data.aiDefaults {
							TableCell class="whitespace-nowrap text-muted-foreground" dir=auto '{aiSummary(user.ai)}'
						}
						TableCell class="whitespace-nowrap text-end" {
							if data.aiDefaults {
								Button variant=ghost size=sm aria-label="{m.ai_user_button()}: {user.email}" onclick={() => (aiUser = user)} {
									SparklesIcon class="size-4"
									'{m.ai_user_button()}'
								}
							}
							if user.twoFactor && user.id !== data.user?.id {
								form method=POST action="?/resetTwoFactor" class="inline" use:enhance={report(m.reset_two_factor_done())} {
									input type=hidden name=id value={user.id}
									Button type=submit variant=ghost size=sm '{m.reset_two_factor()}'
								}
							}
							form method=POST action="?/reset" class="inline" use:enhance={report(m.reset_link_ready())} {
								input type=hidden name=id value={user.id}
								Button type=submit variant=ghost size=sm '{m.reset_password()}'
							}
							Button variant=ghost size=icon aria-label="{m.remove_user()}: {user.email}" onclick={() => (pendingRemove = user)} {
								Trash2Icon class="size-4"
							}
						}
					}
				}
			}
		}
	}

	h2 class="mt-8 text-lg font-semibold" '{m.pending_invites()}'
	div class="mt-3 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.email()}'
				TableHead '{m.role()}'
				TableHead '{m.invited_by()}'
				TableHead '{m.expires()}'
				TableHead class="w-0" > span class="sr-only" '{m.actions()}'
			}
			TableBody {
				each data.invites as invite (invite.id) {
					TableRow {
						TableCell {
							span class="font-medium" '{invite.email}'
							if invite.reset {
								span class="ms-2 text-xs text-muted-foreground" '{m.password_reset()}'
							}
						}
						TableCell '{label(invite.role)}'
						TableCell class="text-muted-foreground" '{invite.createdBy ?? ""}'
						TableCell class="whitespace-nowrap text-muted-foreground" '{dateFormat.format(new Date(invite.expiresAt))}'
						TableCell class="text-end" {
							form method=POST action="?/revoke" use:enhance={report(m.revoked())} {
								input type=hidden name=id value={invite.id}
								Button type=submit variant=ghost size=icon aria-label="{m.revoke()}: {invite.email}" {
									Trash2Icon class="size-4"
								}
							}
						}
					}
				} else {
					TableRow > TableCell colspan={5} class="h-16 text-center text-muted-foreground" '{m.no_invites()}'
				}
			}
		}
	}

	AlertDialog open={aiUser !== null} onOpenChange={(open) => { if (!open) aiUser = null; }} {
		AlertDialogContent {
			if aiUser && data.aiDefaults {
				AlertDialogHeader {
					AlertDialogTitle '{m.ai_user_title({ email: aiUser.email })}'
					AlertDialogDescription '{m.ai_user_intro()}'
				}
				form(
					method=POST
					action="?/ai"
					class="grid gap-4"
					novalidate
					use:enhance={() => {
						aiBusy = true;
						return async ({ result, update }) => {
							aiBusy = false;
							if (result.type === 'success') {
								toast.success(result.data?.aiCleared ? m.ai_user_cleared() : m.ai_user_saved());
								aiUser = null;
							} else toast.error(String(result.type === 'failure' ? (result.data?.message ?? m.something_wrong()) : m.something_wrong()));
							await update({ reset: false });
						};
					}}
				) {
					input type=hidden name=id value={aiUser.id}
					div class="flex flex-wrap gap-4" {
						div class="grid gap-2" {
							Label for="{id}-ai-minute" '{m.ai_per_minute()}'
							Input(
								id="{id}-ai-minute"
								name=perMinute
								type=number
								inputmode=numeric
								min={data.aiDefaults.bounds.perMinute.min}
								max={data.aiDefaults.bounds.perMinute.max}
								step={1}
								value={aiUser.ai.perMinute ?? ""}
								placeholder={m.ai_user_placeholder({ count: data.aiDefaults.effective.perMinute })}
								class="w-40"
								dir=ltr
							)
						}
						div class="grid gap-2" {
							Label for="{id}-ai-day" '{m.ai_per_day()}'
							Input(
								id="{id}-ai-day"
								name=perDay
								type=number
								inputmode=numeric
								min={data.aiDefaults.bounds.perDay.min}
								max={data.aiDefaults.bounds.perDay.max}
								step={1}
								value={aiUser.ai.perDay ?? ""}
								placeholder={m.ai_user_placeholder({ count: data.aiDefaults.effective.perDay })}
								class="w-40"
								dir=ltr
							)
						}
					}
					label class="flex items-center gap-2 text-sm font-medium" {
						input type=checkbox name=off checked={aiUser.ai.off === true}
						'{m.ai_user_off()}'
					}
					AlertDialogFooter {
						AlertDialogCancel type=button '{m.cancel()}'
						Button type=submit variant=outline formaction="?/aiClear" formnovalidate disabled={aiBusy || Object.keys(aiUser.ai).length === 0} '{m.ai_user_clear()}'
						Button type=submit disabled={aiBusy} '{m.save()}'
					}
				}
			}
		}
	}

	AlertDialog open={pendingRemove !== null} onOpenChange={(open) => { if (!open) pendingRemove = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.remove_user_title()}'
				AlertDialogDescription '{m.remove_user_description({ email: pendingRemove?.email ?? "" })}'
			}
			form(
				method=POST
				action="?/remove"
				use:enhance={() => async ({ result, update }) => {
					pendingRemove = null;
					if (result.type === 'success') toast.success(m.user_removed());
					else if (result.type === 'failure') toast.error(String(result.data?.message ?? m.load_failed()));
					await update();
				}}
			) {
				input type=hidden name=id value={pendingRemove?.id}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.remove_user()}'
				}
			}
		}
	}

	UnsavedGuard bind:this={guard} form={inviteForm}
</template>
