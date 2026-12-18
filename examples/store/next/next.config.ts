import { withReRunes } from '@re-runes/react/next';
import type { NextConfig } from 'next';

const config: NextConfig = {
	// a page of an unknown language ("/fr/shop") gets the site's own "not found", not Next's
	experimental: { globalNotFound: true },
};
export default withReRunes(config);
