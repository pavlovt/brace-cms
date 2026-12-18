import { RenderMode, type ServerRoute } from '@angular/ssr';

// every page is drawn on the server for each request: the content is the CMS's, and changes when an editor publishes
export const serverRoutes: ServerRoute[] = [{ path: '**', renderMode: RenderMode.Server }];
