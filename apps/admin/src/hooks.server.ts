import { isHttpError, redirect } from "@sveltejs/kit";
import type { Handle } from "@sveltejs/kit";
import { sequence } from "@sveltejs/kit/hooks";
import { deLocalizeUrl, getTextDirection, localizeHref } from "#lib/paraglide/runtime.js";
import { paraglideMiddleware } from "#lib/paraglide/server.js";
import { api, sessionCookie, siteCookie } from "#lib/server/api.js";

const handleParaglide: Handle = ({ event, resolve }) =>
  paraglideMiddleware(event.request, ({ request, locale }) => {
    return resolve(
      { ...event, request },
      {
        transformPageChunk: ({ html }) =>
          html
            .replace("%paraglide.lang%", locale)
            .replace("%paraglide.dir%", getTextDirection(locale)),
      },
    );
  });

/** Pages that work without a session. */
const publicPaths = new Set(["/login", "/setup"]);
const isPublic = (path: string) => publicPaths.has(path) || path.startsWith("/invite/");

const handleAuth: Handle = async ({ event, resolve }) => {
  event.locals.token = event.cookies.get(sessionCookie) ?? null;
  event.locals.user = null;
  event.locals.permissions = null;
  event.locals.sites = [];
  event.locals.site = null;
  event.locals.apiError = null;
  const path = deLocalizeUrl(event.url).pathname;

  try {
    if (event.locals.token) {
      const me = await api<{ user: App.Locals["user"]; permissions: App.Locals["permissions"]; sites?: App.Locals["sites"] }>("/api/auth/me");
      if (me.ok) {
        event.locals.user = me.data.user;
        event.locals.permissions = me.data.permissions;
        event.locals.sites = me.data.sites ?? [];
        // the site last chosen, if the user still works in it, else the first one
        const chosen = event.cookies.get(siteCookie);
        event.locals.site = event.locals.sites.find((s) => s.name === chosen)?.name ?? event.locals.sites[0]?.name ?? null;
      }
      else event.cookies.delete(sessionCookie, { path: "/" });
    }
    if (!event.locals.user && !isPublic(path)) {
      const status = await api<{ setupRequired: boolean }>("/api/auth/status");
      redirect(303, localizeHref(status.ok && status.data.setupRequired ? "/setup" : "/login"));
    }
  } catch (e) {
    // api() throws a 503 when the API is down; the layout shows it instead of the page
    if (!isHttpError(e)) throw e;
    event.locals.apiError = e.body.message;
  }
  return resolve(event);
};

export const handle: Handle = sequence(handleParaglide, handleAuth);
