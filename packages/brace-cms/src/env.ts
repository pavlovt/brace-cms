// Settings that the CLI, the single-file build and `createCms` all read from the environment.

/** An environment variable; an empty one, as `PORT=` leaves, counts as unset. */
export const fromEnv = (name: string, env: Record<string, string | undefined> = process.env): string | undefined =>
	env[name] || undefined;

/** The port: the flag, then $PORT, then 4000. NaN when what was given isn't a number, or is above 65535. */
export const portOf = (flag: string | undefined, env: Record<string, string | undefined> = process.env): number => {
	const port = Number(flag || fromEnv('PORT', env) || 4000);
	return port > 65535 ? Number.NaN : port;
};

/** Where the admin reaches the API, without a trailing slash, as paths are added to it. */
export const apiUrlOf = (url: string | undefined, port: number | string): string =>
	(url || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
