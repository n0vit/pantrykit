#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';

const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check');
const requireLockstep = args.has('--require-lockstep');

const root = process.cwd();
const packagesDir = path.join(root, 'packages');
const configPath = path.join(root, '.changeset/config.json');

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));
const writeJson = (filePath, value) => {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const errors = [];
const updates = [];

const entries = fs
  .readdirSync(packagesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .sort((a, b) => a.name.localeCompare(b.name));

const workspaces = [];
for (const entry of entries) {
  const pkgJsonPath = path.join(packagesDir, entry.name, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) continue;
  const pkg = readJson(pkgJsonPath);
  if (pkg.private) continue;
  workspaces.push({ dirName: entry.name, pkgJsonPath, pkg });
}

const byName = new Map(workspaces.map((ws) => [ws.pkg.name, ws]));
const versions = new Map(workspaces.map((ws) => [ws.pkg.name, ws.pkg.version]));

// Invariant 1: every non-private workspace package belongs to .changeset/config.json fixed[0].
const config = readJson(configPath);
const fixedGroup = Array.isArray(config.fixed?.[0]) ? config.fixed[0] : [];
const fixedSet = new Set(fixedGroup);

for (const ws of workspaces) {
  if (!fixedSet.has(ws.pkg.name)) {
    errors.push(`Package ${ws.pkg.name} is missing from .changeset/config.json fixed[0].`);
  }
}
for (const name of fixedGroup) {
  if (!byName.has(name)) {
    errors.push(`Entry ${name} in .changeset/config.json fixed[0] has no workspace package.`);
  }
}

// Invariant 2: umbrella package `pantrykit` depends on every non-private `@pantrykit/*` package.
const umbrella = byName.get('pantrykit');
if (!umbrella) {
  errors.push('Workspace package `pantrykit` is missing.');
} else {
  const umbrellaDeps = umbrella.pkg.dependencies ?? {};
  for (const ws of workspaces) {
    if (ws.pkg.name.startsWith('@pantrykit/') && !(ws.pkg.name in umbrellaDeps)) {
      errors.push(`pantrykit/package.json dependencies is missing ${ws.pkg.name}.`);
    }
  }
}

// Invariant 3: internal dependencies & peerDependencies match ^<workspace version>.
for (const ws of workspaces) {
  let dirty = false;
  for (const field of ['dependencies', 'peerDependencies']) {
    const map = ws.pkg[field];
    if (!map) continue;
    for (const [depName, actualRange] of Object.entries(map)) {
      const targetVersion = versions.get(depName);
      if (targetVersion === undefined) continue;
      const expectedRange = `^${targetVersion}`;
      if (actualRange !== expectedRange) {
        if (checkOnly) {
          errors.push(
            `${ws.pkg.name} ${field}.${depName} is "${actualRange}", expected "${expectedRange}".`
          );
        } else {
          map[depName] = expectedRange;
          dirty = true;
          updates.push(
            `${ws.pkg.name} ${field}.${depName}: "${actualRange}" -> "${expectedRange}"`
          );
        }
      }
    }
  }
  if (dirty) {
    writeJson(ws.pkgJsonPath, ws.pkg);
  }
}

// Optional invariant (after `changeset version`): all workspaces share one version.
if (requireLockstep) {
  const uniqueVersions = new Set(versions.values());
  if (uniqueVersions.size !== 1) {
    const summary = workspaces.map((ws) => `${ws.pkg.name}@${ws.pkg.version}`).join(', ');
    errors.push(`Lockstep version mismatch after versioning: ${summary}`);
  }
}

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`sync-versions: ${err}`);
  }
  process.exit(1);
}

if (checkOnly) {
  console.log(`Version sync check passed (${workspaces.length} packages).`);
} else if (updates.length > 0) {
  for (const line of updates) {
    console.log(`sync-versions: updated ${line}`);
  }
} else {
  console.log(`Version sync clean (${workspaces.length} packages).`);
}
