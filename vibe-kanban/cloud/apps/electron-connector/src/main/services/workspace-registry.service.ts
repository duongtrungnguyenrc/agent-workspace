import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { sep } from 'node:path';
import { toTimestamp } from '@vibe-kanban-cloud/contracts';
import type { WorkspaceAdvertisement } from '@vibe-kanban-cloud/contracts';
import { canonicalRoot } from '../utils/path-safety.util';
import { CONNECTOR_CAPABILITIES } from '../types/connector.type';
import type { WorkspaceMapping } from '../types/connector.type';
import type { WorkspaceSummary } from '../../shared/ipc';
import type { SecureStoreService } from './secure-store.service';

/**
 * The workspace map: cloud identifier to local directory.
 *
 * This is the one file on the whole system that knows both halves. Nothing it stores is sent to the cloud
 * except the identifier, a name the user chose, a branch, and a digest of the Git remote — enough to recognize
 * a workspace in a list, and nothing that reveals the machine's layout.
 */
export class WorkspaceRegistryService {
  private workspaces: WorkspaceMapping[];

  constructor(private readonly store: SecureStoreService) {
    this.workspaces = this.store.read<WorkspaceMapping[]>('workspaces') ?? [];
  }

  list(): WorkspaceMapping[] {
    return [...this.workspaces];
  }

  find(workspaceId: string): WorkspaceMapping | undefined {
    return this.workspaces.find((workspace) => workspace.workspaceId === workspaceId);
  }

  /**
   * Adds or remaps a workspace.
   *
   * Remapping an identifier that already points somewhere else is a trust decision, not a convenience: it would
   * silently redirect every future command for that workspace at a different directory. The caller must have
   * confirmed it with the user, which is why `confirmedRemap` exists rather than being assumed.
   */
  register(
    workspaceId: string,
    displayName: string,
    root: string,
    confirmedRemap: boolean,
  ): WorkspaceMapping {
    const canonical = canonicalRoot(root);
    const existing = this.find(workspaceId);

    if (existing && existing.root !== canonical && !confirmedRemap) {
      throw new Error(
        'that workspace is already mapped to another directory; confirm the remap before continuing',
      );
    }

    const mapping: WorkspaceMapping = {
      workspaceId,
      displayName,
      root: canonical,
      remoteFingerprint: this.fingerprintRemote(canonical),
      addedAt: existing?.addedAt ?? toTimestamp(),
    };

    this.workspaces = [
      ...this.workspaces.filter((workspace) => workspace.workspaceId !== workspaceId),
      mapping,
    ];
    this.persist();

    return mapping;
  }

  remove(workspaceId: string): void {
    this.workspaces = this.workspaces.filter(
      (workspace) => workspace.workspaceId !== workspaceId,
    );
    this.persist();
  }

  /**
   * Reports why a workspace is unusable, or null when it is fine.
   *
   * Moved, deleted, and permission-changed directories are each named separately, because "unavailable" alone
   * sends the user looking in the wrong place.
   */
  problemWith(mapping: WorkspaceMapping): string | null {
    if (!existsSync(mapping.root)) {
      return 'the directory no longer exists at its recorded location';
    }

    try {
      if (!statSync(mapping.root).isDirectory()) {
        return 'the recorded path is no longer a directory';
      }

      accessSync(mapping.root, constants.R_OK | constants.X_OK);
    } catch {
      return 'this account can no longer read the directory';
    }

    return null;
  }

  /** What the device tells the cloud it can reach. Path-free by construction. */
  advertisements(): WorkspaceAdvertisement[] {
    return this.workspaces.map((mapping) => ({
      workspaceId: mapping.workspaceId,
      displayName: mapping.displayName,
      remoteFingerprint: mapping.remoteFingerprint,
      branch: this.currentBranch(mapping.root),
      available: this.problemWith(mapping) === null,
      capabilities: CONNECTOR_CAPABILITIES,
    }));
  }

  /** What the renderer sees: a shortened path for a human, never the value sent anywhere. */
  summaries(): WorkspaceSummary[] {
    return this.workspaces.map((mapping) => {
      const problem = this.problemWith(mapping);

      return {
        workspaceId: mapping.workspaceId,
        displayName: mapping.displayName,
        displayPath: mapping.root.startsWith(homedir())
          ? `~${mapping.root.slice(homedir().length)}`
          : mapping.root,
        branch: this.currentBranch(mapping.root),
        available: problem === null,
        problem,
      };
    });
  }

  /**
   * A digest of the Git remote, not the remote itself.
   *
   * A remote URL can carry a host, an organization name, and sometimes a token. The cloud only ever needs to
   * answer "are these the same repository", and a digest answers that without carrying any of the rest.
   */
  private fingerprintRemote(root: string): string | null {
    const remote = this.git(root, ['remote', 'get-url', 'origin']);

    if (!remote) {
      return null;
    }

    const normalized = remote
      .replace(/\.git$/, '')
      .replace(/^git@([^:]+):/, 'https://$1/')
      .replace(/\/+$/, '')
      .toLowerCase();

    return createHash('sha256').update(normalized).digest('hex').slice(0, 32);
  }

  private currentBranch(root: string): string | null {
    return this.git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  }

  private git(root: string, args: string[]): string | null {
    try {
      return execFileSync('git', ['-C', root, ...args], {
        encoding: 'utf8',
        timeout: 5_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      // Not a repository, no remote, or no git on PATH. All three mean "no fingerprint", not "fail".
      return null;
    }
  }

  private persist(): void {
    this.store.write('workspaces', this.workspaces);
  }

  static displayNameFor(root: string): string {
    return root.split(sep).filter(Boolean).pop() ?? root;
  }
}
