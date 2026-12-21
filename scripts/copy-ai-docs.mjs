#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';

const args = process.argv.slice(2);
const check = args.includes('--check');
const explicit = args.filter((arg) => arg !== '--check');

const pkgDirs =
  explicit.length > 0
    ? explicit.map((dir) => path.resolve(dir))
    : fs
        .readdirSync(path.resolve('packages'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.resolve('packages', entry.name))
        .filter((dir) => fs.existsSync(path.join(dir, 'LLMS.md')));

let failed = false;

for (const pkgDir of pkgDirs) {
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
    for (const target of targets) {
      const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
      if (actual !== source) {
        console.error(`Out-of-date agent doc copy: ${target}`);
        failed = true;
      }
    }
    if (!failed) {
      console.log(`${pkgJson.name}: AGENTS.md and CLAUDE.md match LLMS.md.`);
    }
  } else {
    for (const target of targets) fs.writeFileSync(target, source, 'utf8');
    console.log(`${pkgJson.name}: synced AGENTS.md and CLAUDE.md from LLMS.md.`);
  }
}

if (failed) {
  console.error('Run `npm run ai-docs` to sync AGENTS.md and CLAUDE.md.');
  process.exit(1);
}
