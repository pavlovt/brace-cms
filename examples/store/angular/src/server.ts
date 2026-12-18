import { AngularNodeAppEngine, createNodeRequestHandler, isMainModule, writeResponseToNodeResponse } from '@angular/ssr/node';
import { createApi, pickLocale, robotsTxt, sitemapXml } from '@store/shared';
import express from 'express';
import { join } from 'node:path';

const browserDist = join(import.meta.dirname, '../browser');
const cmsUrl = process.env['CMS_URL'] ?? process.env['PUBLIC_CMS_URL'] ?? 'http://localhost:4000';
const siteUrl = (process.env['SITE_URL'] ?? 'http://localhost:5304').replace(/\/+$/, '');

const app = express();
const angular = new AngularNodeAppEngine();

// the root sends a visitor to the language of their browser
app.get('/', (req, res) => {
	res.redirect(302, `/${pickLocale(req.headers['accept-language'])}`);
});
app.get('/sitemap.xml', async (_req, res, next) => {
	try {
		res.type('application/xml').send(await sitemapXml(createApi(cmsUrl), siteUrl));
	} catch (error) {
		next(error);
	}
});
app.get('/robots.txt', (_req, res) => {
	res.type('text/plain').send(robotsTxt(siteUrl));
});

app.use(express.static(browserDist, { maxAge: '1y', index: false, redirect: false }));
app.use((req, res, next) => {
	angular
		.handle(req)
		.then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
		.catch(next);
});

if (isMainModule(import.meta.url) || process.env['pm_id']) {
	const port = Number(process.env['PORT'] ?? 5304);
	app.listen(port, (error) => {
		if (error) throw error;
		console.log(`Listening on http://localhost:${port}`);
	});
}

/** The request handler `ng serve` and the hosts of Angular apps use. */
export const reqHandler = createNodeRequestHandler(app);
