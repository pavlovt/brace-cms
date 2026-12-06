import { apiOrError } from '#lib/server/api.js';
import type { FormInfo } from '#lib/forms.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ forms: await apiOrError<FormInfo[]>('/api/forms') });
