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

/** A note handed to whichever console is open, rather than to whatever the ticket was dispatched to. */
export const AGENT_SEND_EVENT = "vibe-kanban:send-to-agent";

export type AgentSendDetail = {
  /** Dropped into the composer, ready to send, rather than sent on the person's behalf. */
  text: string;
  ticketId?: number | null;
};

/**
 * Hands a ticket's note to the agent console.
 *
 * The console is where the conversation is, and a comment written on a ticket is usually meant for whoever is reading
 * it there. This opens the console on that ticket and puts the note in the box; sending it stays the person's move,
 * because the text arrives in the middle of a conversation they can see and may want to adjust.
 */
export function sendToAgentConsole(detail: AgentSendDetail) {
  window.dispatchEvent(new CustomEvent(AGENT_SEND_EVENT, { detail }));
}
