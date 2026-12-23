// The routes that app.ts defines itself, as Hino controllers: one per part of the API. Each calls the handler
// that plain Hono mounts at the same path, and names the rule that guards it there.
import { All, Controller, createToken, Delete, Get, inject, Patch, Post, Put, UseGuards } from 'hino';
import type { Context } from 'hono';
import { allow, type Handler } from './engine.ts';

/** The handlers of the routes below, by name. Those of the flags exist only when the config has `flags`. */
export type CoreHandlers = Record<
	| 'getCollectionIdReleases'
	| 'getSchedules'
	| 'getConfigurationEnvironment'
	| 'getConfiguration'
	| 'putConfigurationAi'
	| 'getConfigurationCache'
	| 'postConfigurationCachePurge'
	| 'postPreviewRotate'
	| 'getModules'
	| 'getDashboard'
	| 'getSites'
	| 'getOpenapi'
	| 'getCollections'
	| 'getLocales'
	| 'getFlags'
	| 'getConfigurationFlags'
	| 'getConfigurationFlagsExport'
	| 'getRedirects'
	| 'postRedirects'
	| 'deleteRedirectsId'
	| 'getTrash'
	| 'postTrashCollectionIdRestore'
	| 'deleteTrashCollectionId'
	| 'deleteTrash'
	| 'getViews'
	| 'postViews'
	| 'deleteViewsId'
	| 'allMcp'
	| 'postMediaIdAiAlt',
	Handler
>;

export const CORE = createToken<CoreHandlers>('core');

@Controller('api')
class EntryReleasesController {
	private core = inject(CORE);

	@Get(':collection/:id/releases')
	@UseGuards(allow('publishers'))
	getCollectionIdReleases(_: unknown, c: Context) {
		return this.core.getCollectionIdReleases(c);
	}
}

@Controller('api')
export class SchedulesController {
	private core = inject(CORE);

	@Get('schedules')
	@UseGuards(allow('publishers'))
	getSchedules(_: unknown, c: Context) {
		return this.core.getSchedules(c);
	}
}

@Controller('api')
export class ConfigurationController {
	private core = inject(CORE);

	@Get('configuration/environment')
	@UseGuards(allow('environmentReaders'))
	getConfigurationEnvironment(_: unknown, c: Context) {
		return this.core.getConfigurationEnvironment(c);
	}

	@Get('configuration')
	@UseGuards(allow('admins'))
	getConfiguration(_: unknown, c: Context) {
		return this.core.getConfiguration(c);
	}

	@Put('configuration/ai')
	@UseGuards(allow('admins'))
	putConfigurationAi(_: unknown, c: Context) {
		return this.core.putConfigurationAi(c);
	}

	@Get('configuration/cache')
	@UseGuards(allow('cachers'))
	getConfigurationCache(_: unknown, c: Context) {
		return this.core.getConfigurationCache(c);
	}

	@Post('configuration/cache/purge')
	@UseGuards(allow('cachers'))
	postConfigurationCachePurge(_: unknown, c: Context) {
		return this.core.postConfigurationCachePurge(c);
	}
}

@Controller('api')
export class PreviewController {
	private core = inject(CORE);

	@Post('preview/rotate')
	@UseGuards(allow('admins'))
	postPreviewRotate(_: unknown, c: Context) {
		return this.core.postPreviewRotate(c);
	}
}

@Controller('api')
export class ModulesController {
	private core = inject(CORE);

	@Get('modules')
	@UseGuards(allow('admins'))
	getModules(_: unknown, c: Context) {
		return this.core.getModules(c);
	}
}

@Controller('api')
export class DashboardController {
	private core = inject(CORE);

	@Get('dashboard')
	@UseGuards(allow('caller'))
	getDashboard(_: unknown, c: Context) {
		return this.core.getDashboard(c);
	}
}

@Controller('api')
export class SitesController {
	private core = inject(CORE);

	@Get('sites')
	@UseGuards(allow('caller'))
	getSites(_: unknown, c: Context) {
		return this.core.getSites(c);
	}
}

@Controller('api')
export class OpenapiController {
	private core = inject(CORE);

	@Get('openapi.json')
	@UseGuards(allow('caller'))
	getOpenapi(_: unknown, c: Context) {
		return this.core.getOpenapi(c);
	}
}

@Controller('api')
export class CollectionsController {
	private core = inject(CORE);

	@Get('collections')
	@UseGuards(allow('caller'))
	getCollections(_: unknown, c: Context) {
		return this.core.getCollections(c);
	}
}

@Controller('api')
export class LocalesController {
	private core = inject(CORE);

	@Get('locales')
	@UseGuards(allow('caller'))
	getLocales(_: unknown, c: Context) {
		return this.core.getLocales(c);
	}
}

@Controller('api')
export class FlagsController {
	private core = inject(CORE);

	@Get('flags')
	@UseGuards(allow('caller'))
	getFlags(_: unknown, c: Context) {
		return this.core.getFlags(c);
	}

	@Get('configuration/flags')
	@UseGuards(allow('signedIn'))
	getConfigurationFlags(_: unknown, c: Context) {
		return this.core.getConfigurationFlags(c);
	}

	@Get('configuration/flags/export')
	@UseGuards(allow('signedIn'))
	getConfigurationFlagsExport(_: unknown, c: Context) {
		return this.core.getConfigurationFlagsExport(c);
	}
}

@Controller('api')
export class RedirectsController {
	private core = inject(CORE);

	@Get('redirects')
	@UseGuards(allow('caller'))
	getRedirects(_: unknown, c: Context) {
		return this.core.getRedirects(c);
	}

	@Post('redirects')
	@UseGuards(allow('publishers'))
	postRedirects(_: unknown, c: Context) {
		return this.core.postRedirects(c);
	}

	@Delete('redirects/:id')
	@UseGuards(allow('publishers'))
	deleteRedirectsId(_: unknown, c: Context) {
		return this.core.deleteRedirectsId(c);
	}
}

@Controller('api')
export class TrashController {
	private core = inject(CORE);

	@Get('trash')
	@UseGuards(allow('signedIn'))
	getTrash(_: unknown, c: Context) {
		return this.core.getTrash(c);
	}

	@Post('trash/:collection/:id/restore')
	@UseGuards(allow('signedIn'))
	postTrashCollectionIdRestore(_: unknown, c: Context) {
		return this.core.postTrashCollectionIdRestore(c);
	}

	@Delete('trash/:collection/:id')
	@UseGuards(allow('admins'))
	deleteTrashCollectionId(_: unknown, c: Context) {
		return this.core.deleteTrashCollectionId(c);
	}

	@Delete('trash')
	@UseGuards(allow('admins'))
	deleteTrash(_: unknown, c: Context) {
		return this.core.deleteTrash(c);
	}
}

@Controller('api')
export class ViewsController {
	private core = inject(CORE);

	@Get('views')
	@UseGuards(allow('signedIn'))
	getViews(_: unknown, c: Context) {
		return this.core.getViews(c);
	}

	@Post('views')
	@UseGuards(allow('signedIn'))
	postViews(_: unknown, c: Context) {
		return this.core.postViews(c);
	}

	@Delete('views/:id')
	@UseGuards(allow('signedIn'))
	deleteViewsId(_: unknown, c: Context) {
		return this.core.deleteViewsId(c);
	}
}

@Controller('api')
export class McpController {
	private core = inject(CORE);

	@All('mcp')
	@UseGuards(allow('caller'))
	allMcp(_: unknown, c: Context) {
		return this.core.allMcp(c);
	}
}

@Controller('api')
export class MediaAiController {
	private core = inject(CORE);

	@Post('media/:id/ai/alt')
	@UseGuards(allow('mediaUsers'))
	postMediaIdAiAlt(_: unknown, c: Context) {
		return this.core.postMediaIdAiAlt(c);
	}
}

/** The controllers every app has; `FlagsController` is added when the config has `flags`. */
export const coreControllers = [
	SchedulesController,
	ConfigurationController,
	PreviewController,
	ModulesController,
	DashboardController,
	SitesController,
	OpenapiController,
	CollectionsController,
	LocalesController,
	RedirectsController,
	TrashController,
	ViewsController,
	McpController,
	MediaAiController,
];

/** After every other controller: its path starts with a collection's name, which would also match theirs. */
export { EntryReleasesController as lastController };

const verbs = new Map([
	['GET', Get],
	['POST', Post],
	['PUT', Put],
	['PATCH', Patch],
	['DELETE', Delete],
]);

/**
 * A controller for an endpoint of the config: a route that comes from data, so the class is made here, with
 * the decorator of its method. The handler decides who may call it, as `access` of the endpoint says.
 */
export const endpointController = (method: string, path: string, run: Handler) => {
	const verb = verbs.get(method);
	if (!verb) throw new Error(`brace-cms: an endpoint can't have the method "${method}"`);
	const route = verb(path.replace(/^\//, ''));
	@Controller('api')
	class EndpointController {
		@route
		@UseGuards(allow('caller'))
		handle(_: unknown, c: Context) {
			return run(c);
		}
	}
	return EndpointController;
};
