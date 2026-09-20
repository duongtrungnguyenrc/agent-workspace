/** The agent drawer is owned by the app shell, so any page can ask for it without a reload. */
export const AGENT_DRAWER_EVENT = "vibe-kanban:open-agent";

export function agentDrawerHref(
  ticketId?: number | null,
  conversationId?: string | null,
) {
  const params = new URLSearchParams();
  if (ticketId) params.set("ticket", String(ticketId));
  if (conversationId) params.set("conversation", conversationId);
  const search = params.toString();
  return search ? `/agent?${search}` : "/agent";
}

/** Opens the drawer over the current page. Falls back to normal navigation when the shell is not listening. */
export function openAgentDrawer(
  event: React.MouseEvent<HTMLAnchorElement>,
  href: string,
) {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0
  )
    return;
  event.preventDefault();
  window.dispatchEvent(
    new CustomEvent(AGENT_DRAWER_EVENT, { detail: { href } }),
  );
}

/** The co-work panel is owned by the app shell too, and is reached the same way for the same reason. */
export const COWORK_DRAWER_EVENT = "vibe-kanban:open-cowork";

export function openCoworkDrawer(
  event: React.MouseEvent<HTMLAnchorElement>,
  ticketId: number,
) {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0
  )
    return;
  event.preventDefault();
  window.dispatchEvent(
    new CustomEvent(COWORK_DRAWER_EVENT, { detail: { ticketId } }),
  );
}
