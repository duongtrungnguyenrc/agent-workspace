import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isAlias, LineCounter, parseDocument, visit } from "yaml";
import { compileProjectConfig, manifestFile, parseProjectManifest } from "../application/project-config.ts";
import type { ConfigDiagnostic } from "../application/compile-workflow.ts";

const maxBytes = 256 * 1024;

function diagnose(file: string, message: string): ConfigDiagnostic {
  return { file, path: [], message };
}

function readConfigFile(directory: string, file: string): Buffer {
  const path = join(directory, file);
  if (realpathSync(path) !== path) throw new Error("Symlinked config file");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Expected a regular file");
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const bytes = readSync(fd, buffer, size, buffer.length - size, null);
      if (!bytes) break;
      size += bytes;
    }
    return buffer.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}

function loadDocument(directory: string, file: string) {
  let bytes: Buffer;
  try {
    bytes = readConfigFile(directory, file);
  } catch {
    return {
      diagnostics: [diagnose(file, "Unable to read a regular, non-symlinked config file")],
    };
  }
  if (bytes.length > maxBytes) {
    return {
      diagnostics: [diagnose(file, "YAML file exceeds the 256 KiB limit")],
    };
  }

  try {
    const lineCounter = new LineCounter();
    const document = parseDocument(bytes.toString("utf8"), {
      lineCounter,
      version: "1.2",
      strict: true,
      stringKeys: true,
      uniqueKeys: true,
    });
    const diagnostics = [...document.errors, ...document.warnings].map((error) => {
      const { line, col } = lineCounter.linePos(error.pos[0]);
      return {
        ...diagnose(file, `Invalid YAML (${error.code})`),
        line,
        column: col,
      };
    });
    if (diagnostics.length) return { diagnostics };
    visit(document, (_key, node, path) => {
      if (isAlias(node) || path.length > 48) throw new Error("YAML structural limit");
    });
    return {
      input: document.toJS({ maxAliasCount: 0 }) as unknown,
      diagnostics: [],
    };
  } catch {
    return {
      diagnostics: [diagnose(file, "YAML contains an alias or exceeds structural limits")],
    };
  }
}

export function defaultProjectId(root: string) {
  return (
    basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "local-project"
  );
}

export function discoverProjectRoot(start = process.cwd()) {
  let directory = realpathSync(resolve(start));
  while (true) {
    try {
      lstatSync(join(directory, ".sdd"));
      return directory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

export function loadProjectConfig(start?: string, exactRoot = false) {
  let directory: string;
  try {
    const root = discoverProjectRoot(start);
    if (!root || (exactRoot && root !== realpathSync(resolve(start ?? process.cwd()))))
      return {
        diagnostics: [diagnose(manifestFile, "No .sdd/ workspace found")],
      };
    directory = join(root, ".sdd");
    if (!lstatSync(directory).isDirectory()) throw new Error("Not a real directory");
  } catch {
    return {
      diagnostics: [diagnose(manifestFile, "Unable to open a non-symlinked .sdd/ workspace")],
    };
  }

  const manifestFileResult = loadDocument(directory, manifestFile);
  if (manifestFileResult.diagnostics.length) return { diagnostics: manifestFileResult.diagnostics };
  const { manifest, diagnostics } = parseProjectManifest(manifestFileResult.input);
  if (!manifest) return { diagnostics };

  const files = new Map<string, unknown>();
  for (const { file } of manifest.workflows) {
    if (files.has(file)) continue;
    const document = loadDocument(directory, file);
    diagnostics.push(...document.diagnostics);
    files.set(file, document.input);
  }
  if (diagnostics.length) return { diagnostics };
  return compileProjectConfig(manifestFileResult.input, files);
}
