import { apiOrError } from '#lib/server/api.js';
import type { BuilderInfo } from '#lib/builder.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ model: await apiOrError<BuilderInfo>('/api/builder') });
