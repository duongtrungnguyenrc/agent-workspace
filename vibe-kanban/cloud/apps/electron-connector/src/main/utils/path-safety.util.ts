import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * Path containment.
 *
 * Every filesystem decision on this device passes through here. The rule is one sentence — a resolved path must
 * remain inside its workspace root — but getting it right needs three things that are easy to skip: resolve
 * symlinks before comparing, compare on a path boundary rather than a prefix, and refuse absolute or escaping
 * inputs outright rather than normalizing them into something that looks safe.
 */
export class PathEscapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathEscapeError';
  }
}

/** Resolves symlinks so a link pointing outside the workspace cannot pass a textual containment check. */
const canonical = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    // A path that does not exist yet cannot be canonicalized. Resolving it lexically is correct here: the
    // caller is asking where it *would* be, and containment is still checked against the canonical root.
    return resolve(path);
  }
};

export const canonicalRoot = (root: string): string => {
  const resolved = canonical(root);

  if (!statSync(resolved).isDirectory()) {
    throw new PathEscapeError('a workspace root must be a directory');
  }

  return resolved;
};

/**
 * `true` when `candidate` is the root itself or lies beneath it.
 *
 * The `relative` check is what makes this safe where a `startsWith` comparison is not: `/home/user/project-old`
 * starts with `/home/user/project` as a string, but is a different directory.
 */
export const isInside = (root: string, candidate: string): boolean => {
  const relation = relative(root, candidate);

  return relation === '' || (!relation.startsWith('..') && !isAbsolute(relation));
};

/**
 * Turns a workspace-relative path from a command into an absolute one, or refuses.
 *
 * Absolute inputs and `..` segments are rejected before resolution rather than after, so a hostile value never
 * reaches the filesystem at all.
 */
export const resolveWithin = (root: string, relativePath: string): string => {
  if (isAbsolute(relativePath) || /^[A-Za-z]:[\\/]/.test(relativePath)) {
    throw new PathEscapeError(`"${relativePath}" is absolute; commands may only name workspace-relative paths`);
  }

  if (relativePath.split(/[\\/]/).includes('..')) {
    throw new PathEscapeError(`"${relativePath}" escapes the workspace`);
  }

  const canonicalRootPath = canonical(root);
  const target = canonical(resolve(canonicalRootPath, relativePath));

  if (!isInside(canonicalRootPath, target)) {
    throw new PathEscapeError(`"${relativePath}" resolves outside the workspace`);
  }

  return target;
};

/** Strips the workspace root from a path before it is reported to the cloud. */
export const toWorkspaceRelative = (root: string, absolutePath: string): string | null => {
  const canonicalRootPath = canonical(root);
  const target = canonical(absolutePath);

  if (!isInside(canonicalRootPath, target)) {
    return null;
  }

  return relative(canonicalRootPath, target).split(sep).join('/');
};
