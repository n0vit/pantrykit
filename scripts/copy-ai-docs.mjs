#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';

const check = process.argv.includes('--check');
const pkgDir = path.resolve('packages/data');
const pkgJsonPath = path.join(pkgDir, 'package.json');
const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));

for (const entry of ['AGENTS.md', 'CLAUDE.md', 'LLMS.md', 'ai-docs/**/*']) {
  if (!pkgJson.files?.includes(entry)) {
    console.error(`${pkgJsonPath} must include "${entry}" in "files"`);
    process.exit(1);
  }
}

const sourcePath = path.join(pkgDir, 'LLMS.md');
if (!fs.existsSync(sourcePath)) {
  console.error(`Missing ${sourcePath}; run \`npm run ai-docs\` first.`);
  process.exit(1);
}
const source = fs.readFileSync(sourcePath, 'utf8');
const targets = ['AGENTS.md', 'CLAUDE.md'].map((name) => path.join(pkgDir, name));

if (check) {
  let dirty = false;
  for (const target of targets) {
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
    if (actual !== source) {
      console.error(`Out-of-date agent doc copy: ${target}`);
      dirty = true;
    }
  }
  if (dirty) {
    console.error('Run `npm run ai-docs` to sync AGENTS.md and CLAUDE.md.');
    process.exit(1);
  }
  console.log('AGENTS.md and CLAUDE.md match LLMS.md.');
} else {
  for (const target of targets) fs.writeFileSync(target, source, 'utf8');
  console.log('Synced AGENTS.md and CLAUDE.md from LLMS.md.');
}
