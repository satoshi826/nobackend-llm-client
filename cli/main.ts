#!/usr/bin/env -S node --no-warnings=ExperimentalWarning
import { join } from 'node:path';
import { run } from './run.ts';

const { stdin, stdout, stderr, env } = process;
process.exitCode = await run(process.argv.slice(2), { stdin, stdout, stderr, env, cwd: process.cwd(), web: join(import.meta.dirname, 'web') });
