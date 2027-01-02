import { describe, expect, it } from 'vitest';
import { PreviewUrlSchema, previewOrigins } from './preview';

describe('preview metadata', () => {
  it.each(['//example.com', 'https://user:secret@example.com'])(
    'rejects invalid or credential-bearing URL %s',
    (url) => {
      expect(PreviewUrlSchema.safeParse(url).success).toBe(false);
    },
  );
  it('normalizes and deduplicates trusted exact origins', () => {
    expect(previewOrigins(['https://EXAMPLE.com:443', 'https://example.com/', 'http://localhost:4200'])).toEqual([
      'https://example.com',
      'http://localhost:4200',
    ]);
  });
  it('rejects a username even without a password', () => {
    expect(() => previewOrigins(['https://user@example.com'])).toThrow();
  });
});
