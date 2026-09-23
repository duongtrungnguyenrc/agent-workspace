/** A URL-safe slug. Deliberately lossy: two names that differ only in punctuation collide, and the unique
 * constraint then makes the caller pick a distinct one rather than silently creating a confusable twin. */
export const toSlug = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
