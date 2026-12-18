import { isLocale } from '@store/shared';
import { defineParams } from '@sveltejs/kit/params';

// `/en/...` and `/es/...` are the sites; any other first segment is not a language
export const params = defineParams({ locale: (value) => (isLocale(value) ? value : undefined) });
