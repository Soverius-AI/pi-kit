import { LANGUAGES } from '@pi-kit/i18n/locales';
import * as z from 'zod';

export const CloudLocaleSchema = z.enum(LANGUAGES);
export type CloudLocale = z.infer<typeof CloudLocaleSchema>;

export const CloudAccountLocaleSchema = z.object({ locale: CloudLocaleSchema }).strict();
