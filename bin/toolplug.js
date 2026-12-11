#!/usr/bin/env node
// @ts-check
import { main } from '../src/cli.js';

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== null) process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`toolplug: unexpected error: ${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 2;
  },
);
