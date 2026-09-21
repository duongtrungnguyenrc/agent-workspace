import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { listWorkspaceFiles } from "./workspace-files.ts";
import type { MentionSources } from "./mentions.ts";

type CatalogDeps = Record<string, any>;

/** A tag may not climb out of the tree it was written in, whatever the person typed after the trigger. */
function insideRoot(root: string, path: string) {
  if (!path || isAbsolute(path) || path.includes("\0")) return "";
  const full = resolve(root, path);
  const base = resolve(root);
  return full === base || full.startsWith(`${base}/`) ? full : "";
}

function readDocument(root: string, path?: string) {
  const full = path ? insideRoot(root, path) : "";
  if (!full || !existsSync(full)) return "";
  try {
    return readFileSync(full, "utf8");
  } catch {
    return "";
  }
}

/**
 * Binds the picker to what this workspace actually has. Skills and workflows come from the same place the agent reads
 * them from, so a tag and a `pnpm vk workflow` print the same document, and a ticket carries the specification the
 * board shows rather than a second copy of it.
 */
export function createMentionCatalog(
  deps: CatalogDeps,
  options: { db?: any; workspaceRoot?: string } = {},
): MentionSources {
  const root = options.workspaceRoot || deps.workspaceRoot;
  const db = () => options.db;
  const skills = () => {
    try {
      return deps.listSkills().skills as any[];
    } catch {
      return [];
    }
  };
  const workflows = () => {
    try {
      return deps.listWorkflows().workflows as any[];
    } catch {
      return [];
    }
  };
  return {
    files(query, limit) {
      try {
        return statSync(root).isDirectory()
          ? listWorkspaceFiles(root, query, limit)
          : [];
      } catch {
        return [];
      }
    },
    fileExists(path) {
      const full = insideRoot(root, path);
      return Boolean(full) && existsSync(full);
    },
    skills: () =>
      skills().map((skill) => ({
        name: skill.name,
        title: skill.title,
        description: skill.description,
        path: skill.path,
      })),
    skill(name) {
      const summary = skills().find((skill) => skill.name === name);
      if (!summary) return null;
      let content = "";
      try {
        content = deps.getSkill(name).content || "";
      } catch {
        content = readDocument(root, join(summary.path || "", "SKILL.md"));
      }
      return {
        name: summary.name,
        title: summary.title,
        description: summary.description,
        path: summary.path ? `${summary.path}/SKILL.md` : "",
        content,
      };
    },
    workflows: () =>
      workflows().map((workflow) => ({
        name: workflow.name,
        title: workflow.title,
        description: workflow.description,
        path: workflow.path,
      })),
    workflow(name) {
      const summary = workflows().find((workflow) => workflow.name === name);
      if (!summary) return null;
      return {
        name: summary.name,
        title: summary.title,
        description: summary.description,
        path: summary.path,
        // The Markdown on disk is what the agent is told to follow, so the tag hands over the document itself.
        content: readDocument(root, summary.path),
      };
    },
    tickets() {
      const handle = db();
      if (!handle) return [];
      try {
        return (deps.listTickets(handle) as any[]).map((ticket) => ({
          id: ticket.id,
          title: ticket.title,
          type: ticket.type,
          status: ticket.status,
        }));
      } catch {
        return [];
      }
    },
    ticket(id) {
      const handle = db();
      if (!handle) return null;
      try {
        const found = (deps.listTickets(handle) as any[]).find(
          (ticket) => ticket.id === id,
        );
        return found
          ? {
              id: found.id,
              title: found.title,
              type: found.type,
              status: found.status,
              specification: found.specification,
              execution_plan: found.execution_plan,
              open_questions: found.open_questions,
            }
          : null;
      } catch {
        return null;
      }
    },
  };
}
