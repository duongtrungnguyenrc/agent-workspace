import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isInside, PathEscapeError, resolveWithin, toWorkspaceRelative } from './path-safety.util.ts';

const makeWorkspace = () => {
  const base = mkdtempSync(join(tmpdir(), 'vk-connector-'));
  const root = join(base, 'project');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'index.ts'), 'export {};');
  writeFileSync(join(base, 'secret.txt'), 'do not read me');

  return { base, root };
};

describe('resolveWithin', () => {
  it('resolves an ordinary workspace-relative path', () => {
    const { root } = makeWorkspace();

    assert.ok(resolveWithin(root, 'src/index.ts').endsWith(join('project', 'src', 'index.ts')));
  });

  it('refuses an absolute path', () => {
    const { root } = makeWorkspace();

    assert.throws(() => resolveWithin(root, '/etc/passwd'), PathEscapeError);
  });

  it('refuses a Windows absolute path', () => {
    const { root } = makeWorkspace();

    assert.throws(() => resolveWithin(root, 'C:\\Windows\\win.ini'), PathEscapeError);
  });

  it('refuses a traversal that would leave the workspace', () => {
    const { root } = makeWorkspace();

    assert.throws(() => resolveWithin(root, '../secret.txt'), PathEscapeError);
  });

  it('refuses a traversal disguised by a leading segment', () => {
    const { root } = makeWorkspace();

    assert.throws(() => resolveWithin(root, 'src/../../secret.txt'), PathEscapeError);
  });

  it('refuses a symlink that points outside the workspace', () => {
    const { base, root } = makeWorkspace();
    symlinkSync(join(base, 'secret.txt'), join(root, 'link.txt'));

    assert.throws(() => resolveWithin(root, 'link.txt'), PathEscapeError);
  });

  it('allows a path that does not exist yet but would be inside', () => {
    const { root } = makeWorkspace();

    assert.ok(resolveWithin(root, 'src/new-file.ts').includes('new-file.ts'));
  });
});

describe('isInside', () => {
  it('does not treat a sibling with a shared prefix as contained', () => {
    assert.equal(isInside('/home/user/project', '/home/user/project-old/file.ts'), false);
  });

  it('treats the root itself as contained', () => {
    assert.equal(isInside('/home/user/project', '/home/user/project'), true);
  });
});

describe('toWorkspaceRelative', () => {
  it('strips the root so the cloud never sees it', () => {
    const { root } = makeWorkspace();

    assert.equal(toWorkspaceRelative(root, join(root, 'src', 'index.ts')), 'src/index.ts');
  });

  it('returns null rather than leaking a path from outside the workspace', () => {
    const { base, root } = makeWorkspace();

    assert.equal(toWorkspaceRelative(root, join(base, 'secret.txt')), null);
  });
});
