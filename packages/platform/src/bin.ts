#!/usr/bin/env node
// The `a-coder-platform` command; the implementation lives in `cli.ts` so `a-coder server` can share it.

import { runPlatformCli } from "./cli.ts";

const code = await runPlatformCli(process.argv.slice(2));
if (code !== 0) process.exitCode = code;
