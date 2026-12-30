import { parseArgs } from "./args.mjs";

export const editTool =
  /^(Edit|Write|MultiEdit|edit|create|write_file|edit_file|replace_file_content|multi_replace_file_content|write_to_file|apply_patch)$/;
export const shellTool =
  /^(Bash|exec_command|shell|shell_command|bash|powershell|terminal|run_command|execute_command|local_shell)$/;
export const continuationDecision = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}) (confirm|decline)$/;
const names = new Map(
  Object.entries({
    start: "start-implementation",
    verify: "verify",
    "request-review": "request-review",
    review: "in_review",
    "add-commit": "deliver",
    pr: "deliver",
    pipeline: "deliver",
    close: "closed",
    approve: "human-only",
    "conflict-resolve": "human-only",
    "planning-context": "planning",
    "conflict-context": "conflict",
    "conflict-assess": "conflict",
  }),
);

function actionFor(op, input) {
  if (op === "move")
    return input?.status === "in_progress"
      ? "start-implementation"
      : ["in_review", "closed"].includes(input?.status)
        ? input.status
        : null;
  if (op === "progress-log") return input?.step_status ? "update-step" : null;
  if (op === "update" && (input?.specification !== undefined || input?.execution_plan !== undefined))
    return "write-plan";
  if (op === "local-review") return input?.status === "requested" ? "request-review" : "human-only";
  if (op === "agent-context" && input?.role === "planning") return "planning";
  return names.get(op);
}

export function classifyManagedAction({ name, input } = {}) {
  const prefix = "mcp__sdd_workspace__ticket_";
  if (typeof name === "string" && name.startsWith(prefix)) {
    const action = actionFor(name.slice(prefix.length).replaceAll("_", "-"), input);
    return action ? { action, managed: true } : null;
  }
  if (editTool.test(name)) {
    const paths =
      name === "apply_patch"
        ? Array.from(
            String(input?.patch ?? input?.input ?? input).matchAll(
              /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm,
            ),
            (m) => m[1],
          )
        : [input?.file_path ?? input?.path ?? input?.TargetFile ?? input?.AbsolutePath];
    return { action: "edit", managed: true, external: true, paths };
  }
  if (!shellTool.test(name)) return null;
  const line = input?.command ?? input?.cmd ?? input?.CommandLine;
  if (typeof line !== "string") return null;
  const receipt = /^(?:pnpm )?sdd agent-hooks decide (.+)$/.exec(line.trim());
  const decision = receipt && continuationDecision.exec(receipt[1]);
  if (decision) return { action: "continuation-decision", replyId: decision[1], decision: decision[2] };
  // Only interpret direct invocations. Do not evaluate shell substitutions.
  const tokens = line.match(/"[^"]*"|'[^']*'|&&|\|\||[;|\n]|>>?|[^\s"';|&>]+|&/g) ?? [];
  if (tokens.some((t) => ["&&", "||", ";", "|", "&", "\n"].includes(t))) {
    const commands = [];
    let part = [];
    for (const token of [...tokens, ";"]) {
      if (!["&&", "||", ";", "|", "&", "\n"].includes(token)) {
        part.push(token);
        continue;
      }
      if (part.length) commands.push(classifyManagedAction({ name, input: { command: part.join(" ") } }));
      part = [];
    }
    const guarded = commands.find(Boolean);
    return guarded ? { ...guarded, managed: false, reason: "compound-command" } : null;
  }
  const words = tokens.map((w) => w.replace(/^(['"])(.*)\1$/, "$2"));
  const override = /^\w+=/.test(words[0]);
  while (/^[A-Za-z_]\w*=/.test(words[0])) words.shift();
  if (["pnpm", "node", "sh"].includes(words[0])) words.shift();
  if (["exec", "run"].includes(words[0])) words.shift();
  const exe = words.shift()?.split(/[\\/]/).at(-1);
  if (exe === "git") {
    const args = [...words];
    const directory = args[0] === "-C" ? args.splice(0, 2)[1] : undefined;
    if (args[0] === "commit") {
      // Only a plain index commit. Pathspecs, -a, amend and Git configuration overrides stay gated.
      args.shift();
      while (args.length && ["-m", "--message"].includes(args[0]) && args[1]) args.splice(0, 2);
      if (!override && !args.length && !/[`$<>]/.test(line))
        return { action: "local-commit", managed: true, external: true, directory };
    }
    if (directory && ["push", "merge"].includes(args[0]))
      return { action: "deliver", managed: true, external: true, directory };
    while (words[0]?.startsWith("-")) {
      if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"].includes(words.shift()))
        words.shift();
    }
  }
  if (
    (exe === "git" && ["commit", "push", "merge"].includes(words[0])) ||
    (exe === "gh" && words[0] === "pr" && ["create", "merge"].includes(words[1]))
  )
    return { action: "deliver", managed: true, external: true };
  const redirect = words.findIndex((w) => w === ">" || w === ">>");
  if (redirect >= 0) {
    const target = words[redirect].replace(/^>+/, "") || words[redirect + 1];
    if (target !== "/dev/null") return { action: "edit", managed: true, external: true, paths: [target] };
    words.splice(redirect);
  }
  if (["rm", "touch", "tee", "mkdir"].includes(exe))
    return { action: "edit", managed: true, external: true, paths: words.filter((w) => !w.startsWith("-")) };
  if (!/(?:^|[\\/])sdd(?:\.mjs|\.sh)?$/.test(exe)) return null;
  if (words[0] === "ticket") words.shift();
  const op = words.shift();
  if (op === "workflow-scope-confirm") return { action: "human-only", managed: true };
  if (op === "workflow-reopen-sdd") return { action: "workflow_control", managed: !override && !/[`$<>]/.test(line) };
  if (op === "tdd-check") {
    const args = words.flatMap((w) =>
      w.startsWith("--") && w.includes("=") ? [w.slice(0, w.indexOf("=")), w.slice(w.indexOf("=") + 1)] : [w],
    );
    const ticket = args[args.indexOf("--ticket") + 1];
    if (args.includes("--root") || !args.includes("--ticket") || !/^([1-9]\d*)$/.test(ticket))
      return { action: "run-tdd", managed: false, reason: "standalone-tdd" };
    const once = (key) => args.filter((w) => w === key).length === 1;
    const optionValue = (flag) => {
      if (!once(flag)) return undefined;
      const value = args[args.indexOf(flag) + 1];
      return value && !value.startsWith("--") ? value : undefined;
    };
    const hasInput = args.includes("--input");
    const hasSnapshots = args.includes("--red") || args.includes("--green");
    const redOnly = optionValue("--phase") === "red";
    const validInput = hasInput
      ? !hasSnapshots && Boolean(optionValue("--input"))
      : hasSnapshots
        ? !redOnly && Boolean(optionValue("--red") && optionValue("--green"))
        : redOnly;
    if (
      (args.includes("--phase") && !redOnly) ||
      !once("--ticket") ||
      !validInput ||
      !Number.isSafeInteger(Number(ticket))
    )
      return { action: "run-tdd", managed: false, reason: "invalid-tdd-arguments" };
    return {
      action: "run-tdd",
      ticketId: Number(ticket),
      managed: true,
      ...(redOnly && { phase: "red" }),
    };
  }
  let fields;
  try {
    fields = parseArgs(words);
  } catch {
    return null;
  }
  const action = actionFor(op, fields);
  if (!action) return null;
  return {
    action,
    ticketId: Number(fields._[0]),
    managed: true,
    ...(action === "write-plan" && { fields }),
    ...(fields.step && { step: fields.step }),
    ...(fields.assignment_token && { token: fields.assignment_token }),
    ...(action === "deliver" && { commit: fields.commit_hash ?? fields.head_commit }),
  };
}
