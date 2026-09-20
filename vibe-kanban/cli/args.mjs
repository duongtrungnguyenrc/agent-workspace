import { fail } from "./errors.mjs";

const BOOLEAN_OPTIONS = new Set([
  "json",
  "help",
  "quiet",
  "cascade",
  "dry_run",
  "clear",
  "reset",
  "force",
  "all",
]);

const HELP = `
vibe-kanban <command> [options]

Commands:
  list [--json]
  smart-search <query> [--json] [--type <type>] [--kind <kind>] [--status <status>] [--parent-for <type>] [--limit <n>]
  detect-kind <text> [--json]
  get <ticket-id> [--json]
  create --title <title> [--kind <kind>] [--raw-requirement <text|@file>] [--specification <text|@file>] [--execution-plan <text|@file>]
  update <ticket-id> [--title <title>] [--type <group|feature|task>] [--kind <kind>] [--parent-id <id>] [--specification <text|@file>] [--execution-plan <text|@file>]
  delete <ticket-id> [--cascade] [--description <text|@file>] [--json] [--quiet]
  approve <ticket-id> [--actor <name>] [--description <text|@file>] [--quiet]
  comment <ticket-id> --comment <text|@file> [--actor <name>] [--quiet]
  questions <ticket-id> --category <requirement|design|technical|operations> --questions <text|@file> [--description <text|@file>] [--dry-run] [--quiet]
  questions <ticket-id> --category <category> --question <number|exact text> --answer <text|@file> [--actor <name>] [--description <text|@file>] [--quiet]
  questions <ticket-id> --clear [--category <category>] [--description <text|@file>] [--quiet]
  start <ticket-id> [--workflow <workflow-name>] [--description <text|@file>] [--quiet]
  progress <ticket-id> --percent <0-100> [--note <text|@file>] [--description <text|@file>] [--quiet]
  progress-log <ticket-id> --description <text|@file> [--step <name|number>] [--step-status <pending|in_progress|completed|blocked>] [--percent <0-100>] [--quiet]
  hold <ticket-id> [--description <text|@file>] [--quiet]
  local-review <ticket-id> --status <requested|changes_requested|confirmed> [--description <text|@file>] [--actor <name>] [--quiet]
  review <ticket-id> [--description <text|@file>] [--quiet]
  close <ticket-id> [--description <text|@file>] [--quiet]
  cancel <ticket-id> [--description <text|@file>] [--quiet]
  move <ticket-id> --status <open|in_progress|hold|cancelled|in_review|closed> [--description <text|@file>] [--quiet]
  add-commit <ticket-id> --commit-hash <hash> [--url <url>] [--parent-hash <hash>] [--branch <branch>] [--message <message>] [--author <author>] [--skip-local-review <reason>]
  pr <ticket-id> [--pr-url <url>] [--pr-number <number>] [--pr-status <status>] [--description <text|@file>] [--skip-local-review <reason>] [--quiet]
  pipeline <ticket-id> [--pipeline-status <status>] [--pipeline-url <url>] [--description <text|@file>] [--quiet]
  action-log <ticket-id> --description <text|@file> [--action-type <type>] [--status <status>] [--url <url>] [--quiet]
  events <ticket-id> [--json]
  activity [--json] [--limit <n>] [--before <event-id>]
  skills [--json]
  marketplace list [--json]
  marketplace add --url <repository or folder link> [--name <label>] [--ref <branch>] [--path <folder>]
  marketplace remove --id <source-id>
  marketplace browse [--id <source-id>] [--json]
  marketplace install --entry <path> [--id <source-id>] [--as <skill-name>] [--force]
  marketplace update --name <skill-name>
  invite create --role <editor|viewer> [--label <text>] [--expires <7d|12h|30m>] [--max-uses <n>] [--ticket <id>]
  invite list [--json]
  invite revoke --id <invite-id>
  members [list] [--all] [--json]
  members rename --id <member-id> --name <display name>
  members revoke --id <member-id>
  peers list [--all] [--json]
  peers invite [--label <text>] [--expires <1h|7d>]
  peers pair --code <url>#<token>
  peers pair --url <workspace-url> --token <token>
  peers unpair --id <peer-id>
  peers revoke-code --id <code-id>

  cowork list --ticket <id>
  cowork plan --ticket <id>
  cowork part add --ticket <id> --title <text> --owner <CODE> [--depends <id,id>]
  cowork part set --ticket <id> --part <id> [--status todo|doing|blocked|review|done] [--progress 0-100] [--depends <id,id>]
  cowork part rm --ticket <id> --part <id> [--force]
  cowork publish --ticket <id>
  cowork approve --ticket <id> [--revision <n>]
  cowork wait --ticket <id> --part <id> [--minutes <n>]
  cowork wait --ticket <id> --kind approval
  cowork waits --ticket <id> [--all]
  cowork say --ticket <id> <message> [--kind note|part|review|status]
  handoff <ticket-id> --to <name|member-id> [--note <text|@file>] [--actor <name>]
  workflows [--json]
  workflow [<workflow-name>] [--skill <skill-name>] [--json] [--set <json|@file>]
  reload <ticket-id> [--json] [--quiet]
  seed [--json]
  serve [--host 127.0.0.1] [--port 8765]

Options:
  --type <group|feature|task>
  --kind <feature|bugfix|refactor|chore|docs|test>  (task kind; auto-detected on create when omitted)
  --status <open|in_progress|hold|cancelled|in_review|closed>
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
  --questions <text|@file>
  --question <number|text>
  --answer <text|@file>
  --progress-percent <0-100>
  --query <text>
  --limit <n>
  --before <event-id>
  --cascade
  --parent-for <group|feature|task>
  --workflow <name>        (start: the workflow the task follows; workflow: the one to print)
  --skill <name>           (workflow: resolve the workflow through that skill's frontmatter)

Database:
  Defaults to .vibe-kanban/vibe-kanban.sqlite. Override with VIBE_KANBAN_DB.

Workspace:
  Skills are read from .agents/skills/*/SKILL.md and task workflows from .agents/workflows/**/*.md
  (built-in default when none exist). A skill names the workflow it runs in its "workflow" frontmatter.
  Override the workspace root with VIBE_KANBAN_WORKSPACE.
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
    if (value === undefined || value.startsWith("--"))
      fail(`missing value for ${token}`);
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
