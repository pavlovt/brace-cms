import { resolve } from 'node:path';
import { withReRunes } from '@re-runes/react/next';
import type { NextConfig } from 'next';

const config: NextConfig = {
	// a page of an unknown language ("/fr/shop") gets the site's own "not found", not Next's
	experimental: { globalNotFound: true },
	// @re-runes/react is linked from a folder next to the repository, and Turbopack reads only inside its root
	turbopack: { root: resolve(import.meta.dirname, '../../../..') },
};
export default withReRunes(config);
