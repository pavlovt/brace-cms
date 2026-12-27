import { guides } from '#lib/server/guides.js';
import type { PageServerLoad } from './$types';

// the tour stands among the documentation, whose navigation lists the guides
export const load: PageServerLoad = () => ({ guides: guides.map(({ slug, title }) => ({ slug, title })) });
