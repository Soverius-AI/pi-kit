import * as z from 'zod';

export const CloudLocaleSchema = z.enum(['en', 'de']);
export type CloudLocale = z.infer<typeof CloudLocaleSchema>;

export const CloudAccountLocaleSchema = z.object({ locale: CloudLocaleSchema }).strict();
