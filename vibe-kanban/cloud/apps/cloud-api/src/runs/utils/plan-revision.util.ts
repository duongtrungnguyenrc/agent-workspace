import { createHash } from 'node:crypto';

/**
 * The digest an approval is bound to.
 *
 * Whitespace at the ends of lines and at the ends of the document is normalized away, so re-indenting a plan in
 * an editor does not silently invalidate a decision somebody already made. Anything that changes a word changes
 * the revision.
 */
export const planRevision = (planText: string): string => {
  const normalized = planText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .trim();

  return `sha256:${createHash('sha256').update(normalized, 'utf8').digest('hex')}`;
};
