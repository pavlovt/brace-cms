// The routes of a collection and its entries, as a Hino controller. Each calls the handler that app.ts
// defines for the path. The order is the order of the routes: `/:collection/schedule` is asked before
// `/:collection/:id`.
import { Controller, createToken, Delete, Get, inject, Patch, Post, Use, UseGuards } from 'hinojs';
import type { Context, MiddlewareHandler } from 'hono';
import { allow, type Handler, through } from './engine.ts';

/** The handlers of the routes below, by name. */
export type EntryHandlers = Record<
	| 'getEntries'
	| 'patchEntries'
	| 'postEntriesPublish'
	| 'postEntriesUnpublish'
	| 'postEntriesTranslate'
	| 'postEntryTranslate'
	| 'postEntriesAiSeo'
	| 'postEntryAiSeo'
	| 'postEntriesAiDraft'
	| 'postEntriesPreview'
	| 'postEntryPreview'
	| 'getEntriesSchedule'
	| 'postEntriesSchedule'
	| 'deleteEntriesScheduleSchedule'
	| 'getEntrySchedule'
	| 'postEntrySchedule'
	| 'deleteEntryScheduleSchedule'
	| 'getEntriesTranslations'
	| 'getEntryTranslations'
	| 'postEntriesTranslations'
	| 'postEntryTranslations'
	| 'getEntryReferences'
	| 'getEntriesTagsField'
	| 'getEntriesEvents'
	| 'getEntryEvents'
	| 'getEntriesVersions'
	| 'getEntriesVersionsVersion'
	| 'postEntriesVersionsVersionRestore'
	| 'getEntryVersions'
	| 'getEntryVersionsVersion'
	| 'postEntryVersionsVersionRestore'
	| 'postEntriesBulk'
	| 'postEntryMove'
	| 'postEntriesStage'
	| 'postEntryStage'
	| 'getEntriesAccess'
	| 'getEntryLock'
	| 'postEntryLock'
	| 'deleteEntryLock'
	| 'getEntryComments'
	| 'postEntryComments'
	| 'patchEntryCommentsComment'
	| 'deleteEntryCommentsComment'
	| 'getEntryAccess'
	| 'getEntry'
	| 'postEntries'
	| 'patchEntry'
	| 'postEntryPublish'
	| 'postEntryUnpublish'
	| 'deleteEntry',
	Handler
>;

export const ENTRIES = createToken<EntryHandlers>('entries');

/**
 * What runs in front of every route here: it finds the collection and checks the request, and for a path
 * that names an entry, keeps to the entries of the caller's site.
 */
export const ENTRY_GATE = createToken<MiddlewareHandler>('entry gate');

@Controller('api')
@Use(through(ENTRY_GATE))
export class EntriesController {
	private entries = inject(ENTRIES);

	@Get(':collection')
	@UseGuards(allow('caller'))
	getEntries(_: unknown, c: Context) {
		return this.entries.getEntries(c);
	}

	@Patch(':collection')
	@UseGuards(allow('caller'))
	patchEntries(_: unknown, c: Context) {
		return this.entries.patchEntries(c);
	}

	@Post(':collection/publish')
	@UseGuards(allow('caller'))
	postEntriesPublish(_: unknown, c: Context) {
		return this.entries.postEntriesPublish(c);
	}

	@Post(':collection/unpublish')
	@UseGuards(allow('caller'))
	postEntriesUnpublish(_: unknown, c: Context) {
		return this.entries.postEntriesUnpublish(c);
	}

	@Post(':collection/translate')
	@UseGuards(allow('caller'))
	postEntriesTranslate(_: unknown, c: Context) {
		return this.entries.postEntriesTranslate(c);
	}

	@Post(':collection/:id/translate')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryTranslate(_: unknown, c: Context) {
		return this.entries.postEntryTranslate(c);
	}

	@Post(':collection/ai/seo')
	@UseGuards(allow('caller'))
	postEntriesAiSeo(_: unknown, c: Context) {
		return this.entries.postEntriesAiSeo(c);
	}

	@Post(':collection/:id/ai/seo')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryAiSeo(_: unknown, c: Context) {
		return this.entries.postEntryAiSeo(c);
	}

	@Post(':collection/ai/draft')
	@UseGuards(allow('caller'))
	postEntriesAiDraft(_: unknown, c: Context) {
		return this.entries.postEntriesAiDraft(c);
	}

	@Post(':collection/preview')
	@UseGuards(allow('caller'))
	postEntriesPreview(_: unknown, c: Context) {
		return this.entries.postEntriesPreview(c);
	}

	@Post(':collection/:id/preview')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryPreview(_: unknown, c: Context) {
		return this.entries.postEntryPreview(c);
	}

	@Get(':collection/schedule')
	@UseGuards(allow('caller'))
	getEntriesSchedule(_: unknown, c: Context) {
		return this.entries.getEntriesSchedule(c);
	}

	@Post(':collection/schedule')
	@UseGuards(allow('caller'))
	postEntriesSchedule(_: unknown, c: Context) {
		return this.entries.postEntriesSchedule(c);
	}

	@Delete(':collection/schedule/:schedule')
	@UseGuards(allow('caller'))
	deleteEntriesScheduleSchedule(_: unknown, c: Context) {
		return this.entries.deleteEntriesScheduleSchedule(c);
	}

	@Get(':collection/:id/schedule')
	@UseGuards(allow('caller'), allow('notSingle'))
	getEntrySchedule(_: unknown, c: Context) {
		return this.entries.getEntrySchedule(c);
	}

	@Post(':collection/:id/schedule')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntrySchedule(_: unknown, c: Context) {
		return this.entries.postEntrySchedule(c);
	}

	@Delete(':collection/:id/schedule/:schedule')
	@UseGuards(allow('caller'), allow('notSingle'))
	deleteEntryScheduleSchedule(_: unknown, c: Context) {
		return this.entries.deleteEntryScheduleSchedule(c);
	}

	@Get(':collection/translations')
	@UseGuards(allow('caller'))
	getEntriesTranslations(_: unknown, c: Context) {
		return this.entries.getEntriesTranslations(c);
	}

	@Get(':collection/:id/translations')
	@UseGuards(allow('caller'), allow('notSingle'))
	getEntryTranslations(_: unknown, c: Context) {
		return this.entries.getEntryTranslations(c);
	}

	@Post(':collection/translations')
	@UseGuards(allow('caller'))
	postEntriesTranslations(_: unknown, c: Context) {
		return this.entries.postEntriesTranslations(c);
	}

	@Post(':collection/:id/translations')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryTranslations(_: unknown, c: Context) {
		return this.entries.postEntryTranslations(c);
	}

	@Get(':collection/:id/references')
	@UseGuards(allow('caller'), allow('notSingle'))
	getEntryReferences(_: unknown, c: Context) {
		return this.entries.getEntryReferences(c);
	}

	@Get(':collection/tags/:field')
	@UseGuards(allow('caller'))
	getEntriesTagsField(_: unknown, c: Context) {
		return this.entries.getEntriesTagsField(c);
	}

	@Get(':collection/events')
	@UseGuards(allow('caller'))
	getEntriesEvents(_: unknown, c: Context) {
		return this.entries.getEntriesEvents(c);
	}

	@Get(':collection/:id/events')
	@UseGuards(allow('caller'), allow('notSingle'))
	getEntryEvents(_: unknown, c: Context) {
		return this.entries.getEntryEvents(c);
	}

	@Get(':collection/versions')
	@UseGuards(allow('caller'))
	getEntriesVersions(_: unknown, c: Context) {
		return this.entries.getEntriesVersions(c);
	}

	@Get(':collection/versions/:version')
	@UseGuards(allow('caller'))
	getEntriesVersionsVersion(_: unknown, c: Context) {
		return this.entries.getEntriesVersionsVersion(c);
	}

	@Post(':collection/versions/:version/restore')
	@UseGuards(allow('caller'))
	postEntriesVersionsVersionRestore(_: unknown, c: Context) {
		return this.entries.postEntriesVersionsVersionRestore(c);
	}

	@Get(':collection/:id/versions')
	@UseGuards(allow('caller'), allow('notSingle'))
	getEntryVersions(_: unknown, c: Context) {
		return this.entries.getEntryVersions(c);
	}

	@Get(':collection/:id/versions/:version')
	@UseGuards(allow('caller'), allow('notSingle'))
	getEntryVersionsVersion(_: unknown, c: Context) {
		return this.entries.getEntryVersionsVersion(c);
	}

	@Post(':collection/:id/versions/:version/restore')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryVersionsVersionRestore(_: unknown, c: Context) {
		return this.entries.postEntryVersionsVersionRestore(c);
	}

	@Post(':collection/bulk')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntriesBulk(_: unknown, c: Context) {
		return this.entries.postEntriesBulk(c);
	}

	@Post(':collection/:id/move')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryMove(_: unknown, c: Context) {
		return this.entries.postEntryMove(c);
	}

	@Post(':collection/stage')
	@UseGuards(allow('caller'))
	postEntriesStage(_: unknown, c: Context) {
		return this.entries.postEntriesStage(c);
	}

	@Post(':collection/:id/stage')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryStage(_: unknown, c: Context) {
		return this.entries.postEntryStage(c);
	}

	@Get(':collection/access')
	@UseGuards(allow('caller'))
	getEntriesAccess(_: unknown, c: Context) {
		return this.entries.getEntriesAccess(c);
	}

	@Get(':collection/:id/lock')
	@UseGuards(allow('caller'))
	getEntryLock(_: unknown, c: Context) {
		return this.entries.getEntryLock(c);
	}

	@Post(':collection/:id/lock')
	@UseGuards(allow('caller'))
	postEntryLock(_: unknown, c: Context) {
		return this.entries.postEntryLock(c);
	}

	@Delete(':collection/:id/lock')
	@UseGuards(allow('caller'))
	deleteEntryLock(_: unknown, c: Context) {
		return this.entries.deleteEntryLock(c);
	}

	@Get(':collection/:id/comments')
	@UseGuards(allow('caller'))
	getEntryComments(_: unknown, c: Context) {
		return this.entries.getEntryComments(c);
	}

	@Post(':collection/:id/comments')
	@UseGuards(allow('caller'))
	postEntryComments(_: unknown, c: Context) {
		return this.entries.postEntryComments(c);
	}

	@Patch(':collection/:id/comments/:comment')
	@UseGuards(allow('caller'))
	patchEntryCommentsComment(_: unknown, c: Context) {
		return this.entries.patchEntryCommentsComment(c);
	}

	@Delete(':collection/:id/comments/:comment')
	@UseGuards(allow('caller'))
	deleteEntryCommentsComment(_: unknown, c: Context) {
		return this.entries.deleteEntryCommentsComment(c);
	}

	@Get(':collection/:id/access')
	@UseGuards(allow('caller'), allow('notSingle'))
	getEntryAccess(_: unknown, c: Context) {
		return this.entries.getEntryAccess(c);
	}

	@Get(':collection/:id')
	@UseGuards(allow('caller'), allow('notSingle'))
	getEntry(_: unknown, c: Context) {
		return this.entries.getEntry(c);
	}

	@Post(':collection')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntries(_: unknown, c: Context) {
		return this.entries.postEntries(c);
	}

	@Patch(':collection/:id')
	@UseGuards(allow('caller'), allow('notSingle'))
	patchEntry(_: unknown, c: Context) {
		return this.entries.patchEntry(c);
	}

	@Post(':collection/:id/publish')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryPublish(_: unknown, c: Context) {
		return this.entries.postEntryPublish(c);
	}

	@Post(':collection/:id/unpublish')
	@UseGuards(allow('caller'), allow('notSingle'))
	postEntryUnpublish(_: unknown, c: Context) {
		return this.entries.postEntryUnpublish(c);
	}

	@Delete(':collection/:id')
	@UseGuards(allow('caller'), allow('notSingle'))
	deleteEntry(_: unknown, c: Context) {
		return this.entries.deleteEntry(c);
	}
}
