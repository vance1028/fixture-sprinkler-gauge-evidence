#!/usr/bin/env node
// 完整本班叙事演练入口：node tools/shift.mjs [--dir records/shift] [--fixture fixtures/session.json] [--no-reset] [--json]
import { runShift } from '../src/scenario.mjs';
import { DEFAULT_FIXTURE } from '../src/workbench.mjs';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);
const flags = {};
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i].startsWith('--')) {
    const key = argv[i].slice(2);
    if (argv[i + 1] && !argv[i + 1].startsWith('--')) { flags[key] = argv[i + 1]; i += 1; }
    else flags[key] = true;
  }
}

const dir = resolve(process.cwd(), flags.dir ?? 'records/shift');
const fixturePath = flags.fixture ? resolve(process.cwd(), flags.fixture) : DEFAULT_FIXTURE;

const result = await runShift({ dir, fixturePath, reset: !flags['no-reset'], disruptions: flags['no-disruptions'] ? false : true });

if (flags.json) {
  process.stdout.write(JSON.stringify(result.summary, null, 2) + '\n');
} else {
  process.stdout.write('=== 水回路复验本班演练完成 ===\n');
  process.stdout.write(JSON.stringify(result.summary, null, 2) + '\n');
  process.stdout.write(`\n报告：${result.summary.reportPath}\n`);
}
