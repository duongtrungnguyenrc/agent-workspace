#!/usr/bin/env node
import { runWorkspaceCli } from "./workspace-command.mjs";

await runWorkspaceCli(process.argv.slice(2));
