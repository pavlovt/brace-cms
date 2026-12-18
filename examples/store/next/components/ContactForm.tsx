'use client';
import { $state } from '@re-runes/react';
import type { FormEvent } from 'react';
import { createApi, type Locale, messages } from '@store/shared';
import { publicCms } from '@/lib/cms';

export function ContactForm({ locale }: { locale: Locale }) {
	const t = messages[locale];
	const form = $state({ name: '', email: '', message: '' });
	let status = $state<'idle' | 'sending' | 'sent' | 'failed'>('idle');

	async function send(event: FormEvent) {
		event.preventDefault();
		status = 'sending';
		try {
			await createApi(publicCms).sendContact({ ...form });
			status = 'sent';
			Object.assign(form, { name: '', email: '', message: '' });
		} catch {
			status = 'failed';
		}
	}

	return (
		<form onSubmit={send}>
			<div className="field">
				<label htmlFor="name">{t.contact.name}</label>
				<input
					id="name"
					name="name"
					autoComplete="name"
					required
					maxLength={100}
					value={form.name}
					onChange={(e) => {
						form.name = e.target.value;
					}}
				/>
			</div>
			<div className="field">
				<label htmlFor="email">{t.contact.email}</label>
				<input
					id="email"
					name="email"
					type="email"
					autoComplete="email"
					required
					value={form.email}
					onChange={(e) => {
						form.email = e.target.value;
					}}
				/>
			</div>
			<div className="field">
				<label htmlFor="message">{t.contact.message}</label>
				<textarea
					id="message"
					name="message"
					required
					maxLength={4000}
					value={form.message}
					onChange={(e) => {
						form.message = e.target.value;
					}}
				/>
			</div>
			<button className="btn" type="submit" disabled={status === 'sending'}>
				{status === 'sending' ? t.contact.sending : t.contact.send}
			</button>
			{status === 'sent' && (
				<p className="notice notice--ok" role="status">
					{t.contact.sent}
				</p>
			)}
			{status === 'failed' && (
				<p className="notice notice--error" role="alert">
					{t.contact.error}
				</p>
			)}
		</form>
	);
}
