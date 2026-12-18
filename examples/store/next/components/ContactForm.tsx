'use client';
import { useState, type FormEvent } from 'react';
import { createApi, messages, type Locale } from '@store/shared';
import { publicCms } from '@/lib/cms';

export function ContactForm({ locale }: { locale: Locale }) {
	const t = messages[locale];
	const [name, setName] = useState('');
	const [email, setEmail] = useState('');
	const [message, setMessage] = useState('');
	const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');

	async function send(event: FormEvent) {
		event.preventDefault();
		setStatus('sending');
		try {
			await createApi(publicCms).sendContact({ name, email, message });
			setStatus('sent');
			setName('');
			setEmail('');
			setMessage('');
		} catch {
			setStatus('failed');
		}
	}

	return (
		<form onSubmit={send}>
			<div className="field">
				<label htmlFor="name">{t.contact.name}</label>
				<input id="name" name="name" autoComplete="name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
			</div>
			<div className="field">
				<label htmlFor="email">{t.contact.email}</label>
				<input id="email" name="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
			</div>
			<div className="field">
				<label htmlFor="message">{t.contact.message}</label>
				<textarea id="message" name="message" required maxLength={4000} value={message} onChange={(e) => setMessage(e.target.value)} />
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
