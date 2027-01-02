import { fail } from "./errors.mjs";

const BOOLEAN_OPTIONS = new Set(["json", "help", "quiet", "cascade", "dry_run", "clear", "reset", "force"]);

const HELP = `
sdd ticket <command> [options]

Commands:
  list [--json]
  smart-search <query> [--json] [--type <type>] [--kind <kind>] [--status <status>] [--parent-for <type>] [--limit <n>]
  detect-kind <text> [--json]
  get <ticket-id> [--json]
  agent-assign <ticket-id> --query <text> --path <file> --role <implementation|review> [--scope <json>] [--checkout <path>] [--command <json>] [--json]
  agent-hook <ticket-id> --event <step-start|step-resume|before-action> --assignment-token <token> [--action <name>] [--max-bytes <n>] [--categories <list>] [--json]
  agent-native-hook <ticket-id> --harness <claude-code|codex|copilot|antigravity> [--event <copilot-event>] [--max-bytes <n>]
  agent-evidence <ticket-id> [--json]
  agent-context <ticket-id> --query <text> --path <file> --role <planning|implementation|review> [--checkout <path>] [--after-event-id <id>] [--json]
  agent-context <ticket-id> --assignment-token <token> [--max-bytes <n>] [--categories <list>] [--json]
  brief <ticket-id> [--max-bytes <n>] [--json]
  branch-history <ticket-id> [--depth <n>] [--filter <all|decisions|versions|feedback|delivery>] [--limit <n>] [--json]
  search-knowledge <ticket-id> --query <text> --view current [--cursor <value>] [--json]
  conflict-context <ticket-id> --conflict-id <id> --scope-digest <digest> [--offset <n>] --json
  conflict-assess <ticket-id> --checks <json> [--specification <text>] [--execution-plan <text>]
  conflict-assess <ticket-id> --conflict-id <id> --scope-digest <digest> --impact <text>
  conflict-resolve <ticket-id> --conflict-id <id> --scope-digest <digest> --winner <revision-id> --reason <text>
  graph <ticket-id>
  verify <ticket-id> [--command '["executable","argument"]'] [--assignment-token <token>] [--json]
  link-revision <ticket-id> --from-revision-id <id> --to-revision-id <id> --link-type <implements|supported_by|supersedes|contradicts|responds_to>
  create --title <title> [--kind <kind>] [--raw-requirement <text|@file>] [--specification <text|@file>] [--execution-plan <text|@file>]
  update <ticket-id> [--title <title>] [--type <group|feature|task|requirement|decision|evidence>] [--kind <kind>] [--parent-id <id>] [--specification <text|@file>] [--execution-plan <text|@file>]
  delete <ticket-id> [--cascade] [--description <text|@file>] [--json] [--quiet]
  approve <ticket-id> [--actor <name>] [--description <text|@file>] [--quiet]
  comment <ticket-id> --comment <text|@file> [--actor <name>] [--quiet]
  request-changes <ticket-id> --comment <text|@file> [--actor <name>] [--quiet]
  questions <ticket-id> --category <requirement|design|technical|operations> --questions <text|@file> [--description <text|@file>] [--dry-run] [--quiet]
  questions <ticket-id> --category <category> --question <number|exact text> --answer <text|@file> [--actor <name>] [--description <text|@file>] [--quiet]
  questions <ticket-id> --clear [--category <category>] [--description <text|@file>] [--quiet]
  start <ticket-id> [--workflow <workflow-name>] [--description <text|@file>] [--quiet]
  progress <ticket-id> --percent <0-100> [--note <text|@file>] [--description <text|@file>] [--quiet]
  progress-log <ticket-id> --description <text|@file> [--step <name|number>] [--step-status <pending|in_progress|completed|blocked>] [--percent <0-100>] [--quiet]
  hold <ticket-id> [--description <text|@file>] [--quiet]
  local-review <ticket-id> --status <requested|changes_requested|confirmed> [--verification-event-id <id>] [--description <text|@file>] [--actor <name>] [--quiet]
  review <ticket-id> [--description <text|@file>] [--quiet]
  close <ticket-id> [--description <text|@file>] [--quiet]
  cancel <ticket-id> [--description <text|@file>] [--quiet]
  move <ticket-id> --status <open|ready_to_implement|in_progress|hold|cancelled|in_review|closed> [--description <text|@file>] [--quiet]
  add-commit <ticket-id> --commit-hash <hash> [--url <url>] [--parent-hash <hash>] [--branch <branch>] [--message <message>] [--author <author>] [--skip-local-review <reason>]
  pr <ticket-id> [--head-commit <hash>] [--pr-url <url>] [--pr-number <number>] [--pr-status <status>] [--description <text|@file>] [--skip-local-review <reason>] [--quiet]
  pipeline <ticket-id> [--pipeline-status <status>] [--pipeline-url <url>] [--description <text|@file>] [--quiet]
  action-log <ticket-id> --description <text|@file> [--action-type <type>] [--status <status>] [--url <url>] [--quiet]
  events <ticket-id> [--json]
  activity [--json] [--limit <n>] [--before <event-id>]
  skills [--json] [--capability <category> [--project <path>] [--source-type <type>] [--provider <name>]]
  marketplace list [--json]
  marketplace add --url <repository or folder link> [--name <label>] [--ref <branch>] [--path <folder>]
  marketplace remove --id <source-id>
  marketplace browse [--id <source-id>] [--json]
  marketplace install --entry <path> [--id <source-id>] [--as <skill-name>] [--force]
  marketplace update --name <skill-name>
  workflows [--json]
  workflow [<workflow-name>] [--skill <skill-name>] [--json] [--set <json|@file>]
  sdd-validate-workflow <definition.json>
  sdd-workflow-schema
  setup --harness <codex|antigravity|claude-code|copilot>
  agent-hooks <install|uninstall> --harness <codex|antigravity>
  agent-subagents <install|uninstall> --harness <codex|antigravity>
  workflow-reopen-sdd --run-id <uuid> --expected-revision <revision> --command-id <id> --reason <text>
  workflow-scope-confirm --run-id <uuid> --expected-revision <revision> --scope <SDD-id|create-group|standalone>
  agent-intake resume <handle>
  agent-intake confirm <handle> <ticket-id|standalone>  (local user only)
  reload <ticket-id> [--json] [--quiet]
  seed [--json]
  serve [--host 127.0.0.1] [--port 8765]

Options:
  --type <group|feature|task|requirement|decision|evidence>
  --evidence-kind <document|qa|review|verification>
  --kind <feature|bugfix|refactor|chore|docs|test>  (task kind; auto-detected on create when omitted)
  --status <open|ready_to_implement|in_progress|hold|cancelled|in_review|closed>
  --parent-id <id>
  --source-type <type>
  --source-id <id>
  --source-url <url>
  --source-snapshot <text|@file>
  --source-evidence <json|@file>
  --branch <branch>
  --base-commit <hash>
  --head-commit <hash>
  --pr-url <url>
  --pr-number <number>
  --pr-status <status>
  --pipeline-status <status>
  --pipeline-url <url>
  --action-items <text|@file>
  --user-comments <text|@file>
  --open-questions <text|@file>
  --comment <text|@file>
  --revision-reason <text|@file>
  --reason-event-ids <id[,id...]>
  --questions <text|@file>
  --question <number|text>
  --answer <text|@file>
  --progress-percent <0-100>
  --query <text>
  --limit <n>
  --before <event-id>
  --cascade
  --parent-for <group|feature|task|requirement|decision|evidence>
  --workflow <name>        (start: the workflow the task follows; workflow: the one to print)
  --skill <name>           (workflow: resolve the workflow through that skill's frontmatter)

Database:
  Defaults to the storage.database path in sdd.workspace.json, or .sdd-space/workspace.sqlite.
  Override with SDD_DB for a single process.

Workspace:
  Skills are read from .agents/skills/*/SKILL.md and task workflows from .agents/workflows/**/*.md
  (built-in default when none exist). A skill names the workflow it runs in its "workflow" frontmatter.
  Override the workspace root with SDD_WORKSPACE.
`.trim();

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    const key = token.slice(2).replaceAll("-", "_");
    if (BOOLEAN_OPTIONS.has(key)) {
      args[key] = true;
      continue;
    }
    const value = argv[i + 1];
    const assignmentToken = key === "assignment_token" && /^[A-Za-z0-9_-]{43}$/.test(value);
    if (value === undefined || (value.startsWith("--") && !assignmentToken)) fail(`missing value for ${token}`);
    args[key] = value;
    i += 1;
  }
  return args;
}

function usage(exitCode = 0) {
  console.log(HELP);
  process.exit(exitCode);
}

export { parseArgs, usage };
