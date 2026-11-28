#!/usr/bin/env -S node --import tsx
// Development tool: runs the TypeScript sources directly through tsx.
import process from 'node:process';
import { main } from '../src/cli.ts';

process.exitCode = await main(process.argv.slice(2), (line) => process.stdout.write(`${line}\n`), (line) => process.stderr.write(`${line}\n`));
