function printTicketLines(items) {
  for (const item of items) {
    const ticket = item.ticket || item;
    const prefix = item.ticket ? `score=${item.score} ` : "";
    const matched = item.matched_fields?.length
      ? ` matched=${item.matched_fields.join(",")}`
      : "";
    const parent = item.parent ? ` parent=#${item.parent.id}` : "";
    const via = item.related_children?.length
      ? ` via=${item.related_children.map((child) => `#${child.ticket_id}`).join(",")}`
      : "";
    const kind = ticket.kind ? `:${ticket.kind}` : "";
    console.log(
      `${prefix}#${ticket.id} [${ticket.type || "group"}${kind}:${ticket.status}] ${ticket.title} reviewed=${ticket.user_reviewed}${parent}${matched}${via}`,
    );
  }
}

/** A paired workspace, which is not a ticket and must not be printed as one. */
function printPeerLines(peers) {
  if (!peers.length) return console.log("no paired workspaces");
  for (const peer of peers)
    console.log(
      `${peer.online ? "●" : "○"} ${peer.name} ${peer.url} [${peer.direction}]${
        peer.lastPongAt ? ` last answered ${peer.lastPongAt}` : ""
      }${peer.revokedAt ? " (unpaired)" : ""}`,
    );
}

function print(value, jsonOutput, quiet = false) {
  if (quiet) return;
  if (jsonOutput) return console.log(JSON.stringify(value, null, 2));

  // A pairing code is shown once and never stored, so printing it is the whole point of the command.
  if (
    value &&
    typeof value === "object" &&
    typeof value.token === "string" &&
    !("role" in value)
  ) {
    console.log("Pairing code, valid once. Give it to the other workspace:");
    console.log("");
    console.log(
      `  ${value.code || `<this workspace's address>#${value.token}`}`,
    );
    console.log("");
    console.log(
      value.code
        ? "They run: vk peers pair --code '<the line above>'"
        : "This workspace has not recorded an address yet — start it once, then mint a code.",
    );
    if (value.expiresAt) console.log(`Expires ${value.expiresAt}.`);
    return;
  }
  if (value && Array.isArray(value.peers) && Array.isArray(value.codes)) {
    printPeerLines(value.peers);
    const open = value.codes.filter((code) => code.active);
    if (open.length) console.log(`${open.length} pairing code(s) not yet used`);
    return;
  }
  if (value && typeof value === "object" && value.direction && value.url) {
    return printPeerLines([value]);
  }

  if (Array.isArray(value)) return printTicketLines(value);
  if (value && Array.isArray(value.results)) {
    const detection = value.kind_detection;
    console.log(
      `kind: ${detection?.kind || "unknown"} (${detection?.confidence || "none"})`,
    );
    if (value.parent_suggestion) {
      const suggestion = value.parent_suggestion;
      console.log(
        `suggested parent: #${suggestion.ticket_id} [${suggestion.type}] ${suggestion.title} (${suggestion.confidence}) - ${suggestion.reason}`,
      );
    } else if (value.parent_for) console.log("suggested parent: none");
    return printTicketLines(value.results);
  }
  if (value && Array.isArray(value.events) && "has_more" in value) {
    for (const event of value.events)
      console.log(
        `#${event.id} ${event.created_at} ${event.type} ticket=${event.ticket_id}${event.ticket_exists ? "" : " (deleted)"} actor=${event.actor}`,
      );
    if (value.has_more) console.log(`more: --before ${value.next_cursor}`);
    return;
  }
  if (value && value.reloaded) {
    if (value.changes.length) {
      console.log(
        "The user changed this while the task was running; re-read each file before continuing:",
      );
      for (const change of value.changes)
        console.log(
          `- ${change.kind} ${change.name}: ${change.change}${change.summary ? ` — ${change.summary}` : ""} (${change.path})`,
        );
      console.log("");
    }
    return console.log(value.workflow.rendered.trimEnd());
  }
  if (value && Array.isArray(value.workflows)) {
    for (const workflow of value.workflows)
      console.log(
        `${workflow.name}${workflow.default ? " (default)" : ""} [${workflow.source}] ${workflow.nodes.length} stages · ${workflow.path}`,
      );
    return;
  }
  if (value && Array.isArray(value.nodes) && value.rendered) {
    console.log(value.rendered.trimEnd());
    for (const warning of value.warnings) console.error(`! ${warning}`);
    return;
  }
  if (value && Array.isArray(value.skills) && "fingerprint" in value) {
    for (const skill of value.skills) {
      const linked =
        Object.entries(skill.links)
          .filter(([, on]) => on)
          .map(([agent]) => agent)
          .join(",") || "none";
      console.log(
        `${skill.name} [${skill.role}] linked=${linked}${skill.workflow ? ` workflow=${skill.workflow}` : ""} ${skill.description}`,
      );
      for (const warning of skill.warnings) console.log(`  ! ${warning}`);
    }
    if (!value.skills.length) console.log(`no skills under ${value.root}`);
    return;
  }
  if (value && value.deleted && value.name)
    return console.log(`deleted ${value.name}`);
  if (value && value.deleted) {
    for (const ticket of value.deleted_tickets)
      console.log(
        `deleted #${ticket.id} [${ticket.type}:${ticket.status}] ${ticket.title}`,
      );
    return;
  }
  if (value && "kind" in value && "confidence" in value) {
    console.log(`kind: ${value.kind || "unknown"} (${value.confidence})`);
    if (value.evidence?.length)
      console.log(`evidence: ${value.evidence.join(", ")}`);
    return;
  }
  console.log(
    `#${value.id} [${value.type || "group"}${value.kind ? `:${value.kind}` : ""}:${value.status}] ${value.title}`,
  );
  console.log(`reviewed: ${value.user_reviewed}`);
  console.log(`branch: ${value.branch || ""}`);
  if (value.workflow) {
    console.log(
      value.workflow.name
        ? `workflow: ${value.workflow.name} (${value.workflow.read})`
        : `workflow: none yet (${value.workflow.read})`,
    );
    if (value.workflow.stage)
      console.log(
        `stage: ${value.workflow.stage.key} — ${value.workflow.stage.title}${value.workflow.reason ? ` (${value.workflow.reason})` : ""}`,
      );
    else if (value.workflow.reason)
      console.log(`note: ${value.workflow.reason}`);
  }
  console.log("");
  console.log(value.execution_plan || value.specification || "");
}

export { print };
