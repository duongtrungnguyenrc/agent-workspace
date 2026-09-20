/**
 * Turn-taking on an agent session.
 *
 * Several people can watch one session; only one can steer it. Two people typing into the same agent turn produce
 * instructions that contradict each other halfway through a tool call, which is not something an agent can make
 * sense of, so steering is a claim that one person holds at a time.
 *
 * A claim is held by heartbeating. A closed laptop stops heartbeating, and the claim goes stale rather than locking
 * the session until someone notices — which is the failure mode a lock without a timeout always has.
 */

export const CLAIM_IDLE_MS = 2 * 60 * 1000;

export type SessionClaim = {
  sessionId: string;
  memberId: string;
  displayName: string;
  claimedAt: string;
  heartbeatAt: string;
  /** True once the holder has stopped heartbeating for longer than the idle window. */
  stale: boolean;
};

type ClaimMember = { id: string; displayName: string; role: string };

export function createClaimService(
  db: any,
  options: {
    memberById: (db: any, id: string) => { displayName?: string } | null;
    now?: () => string;
  },
) {
  const now = options.now || (() => new Date().toISOString());
  const nameOf = (memberId: string) =>
    String(options.memberById(db, memberId)?.displayName || "someone");

  const read = (sessionId: string): SessionClaim | null => {
    const row = db
      .prepare(
        "SELECT * FROM gateway_session_claims WHERE session_id = ? AND released_at IS NULL",
      )
      .get(String(sessionId));
    if (!row) return null;
    return {
      sessionId: row.session_id,
      memberId: row.member_id,
      displayName: nameOf(row.member_id),
      claimedAt: row.claimed_at,
      heartbeatAt: row.heartbeat_at,
      stale: Date.parse(now()) - Date.parse(row.heartbeat_at) > CLAIM_IDLE_MS,
    };
  };

  const write = (sessionId: string, memberId: string) => {
    const at = now();
    db.prepare(
      `INSERT INTO gateway_session_claims(session_id, member_id, claimed_at, heartbeat_at, released_at)
       VALUES (?, ?, ?, ?, NULL)
       ON CONFLICT(session_id) DO UPDATE SET
         member_id = excluded.member_id,
         claimed_at = excluded.claimed_at,
         heartbeat_at = excluded.heartbeat_at,
         released_at = NULL`,
    ).run(String(sessionId), String(memberId), at, at);
    return read(sessionId)!;
  };

  return {
    idleMs: CLAIM_IDLE_MS,
    /** Who holds this session, if anyone still does. A stale claim reads as nobody holding it. */
    holder(sessionId: string) {
      const claim = read(sessionId);
      return claim && !claim.stale ? claim : null;
    },
    /** The claim as recorded, stale or not — for saying "Minh had this, two minutes ago". */
    current: read,

    /**
     * Takes the session, or says who already has it. An owner may take it outright: it is their machine, and the
     * alternative is a workspace nobody can unstick.
     */
    claim(
      sessionId: string,
      member: ClaimMember,
      options: { force?: boolean } = {},
    ) {
      if (member.role === "viewer")
        return {
          ok: false as const,
          reason: "a viewer can watch a session but not steer it",
          holder: read(sessionId),
        };
      const held = this.holder(sessionId);
      if (
        held &&
        held.memberId !== member.id &&
        !(options.force && member.role === "owner")
      ) {
        return {
          ok: false as const,
          reason: `${held.displayName} is steering this session`,
          holder: held,
        };
      }
      return {
        ok: true as const,
        claim: write(sessionId, member.id),
        takenFrom: held && held.memberId !== member.id ? held : null,
      };
    },

    /** Holding a claim means saying so; silence releases it. */
    heartbeat(sessionId: string, memberId: string) {
      const claim = read(sessionId);
      if (!claim || claim.memberId !== memberId) return null;
      db.prepare(
        "UPDATE gateway_session_claims SET heartbeat_at = ? WHERE session_id = ? AND member_id = ?",
      ).run(now(), String(sessionId), String(memberId));
      return read(sessionId);
    },

    release(sessionId: string, memberId: string) {
      const claim = read(sessionId);
      if (!claim || claim.memberId !== memberId) return { released: false };
      db.prepare(
        "UPDATE gateway_session_claims SET released_at = ? WHERE session_id = ?",
      ).run(now(), String(sessionId));
      return { released: true };
    },

    /**
     * May this person send to this session? Nobody holding it means the next person to speak takes it, which is what
     * makes a single-person workspace feel like no feature at all.
     */
    maySteer(sessionId: string, member: ClaimMember | null) {
      if (!member) return { ok: true as const, claim: null };
      if (member.role === "viewer")
        return {
          ok: false as const,
          reason: "a viewer can watch a session but not steer it",
        };
      const held = this.holder(sessionId);
      if (!held)
        return {
          ok: true as const,
          claim: this.claim(sessionId, member).ok ? read(sessionId) : null,
        };
      if (held.memberId === member.id)
        return { ok: true as const, claim: held };
      return {
        ok: false as const,
        reason: `${held.displayName} is steering this session`,
        holder: held,
      };
    },
  };
}
