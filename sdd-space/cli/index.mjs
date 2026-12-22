#!/usr/bin/env node
import { runWorkspaceCli } from "./workspace-command.mjs";

runWorkspaceCli(process.argv.slice(2));
