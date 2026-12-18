#!/usr/bin/env node
import { runSddCli } from "./command.mjs";

await runSddCli(process.argv.slice(2));
