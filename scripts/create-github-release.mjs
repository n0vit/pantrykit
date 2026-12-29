import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dryRun = process.argv.includes('--dry-run');
const repo = process.env.GITHUB_REPOSITORY;
const sha = process.env.GITHUB_SHA;
const rawPackages = process.env.PUBLISHED_PACKAGES;

if (!rawPackages) {
  console.log('No PUBLISHED_PACKAGES provided; skipping GitHub Release.');
  process.exit(0);
}

const published = JSON.parse(rawPackages);
if (!Array.isArray(published) || published.length === 0) {
  console.log('No packages published; skipping GitHub Release.');
  process.exit(0);
}

const primary = published.find((pkg) => pkg.name === 'pantrykit') ?? published[0];
const version = primary.version;
const tag = `v${version}`;
const isPrerelease = version.includes('-');

if (!dryRun) {
  try {
    execFileSync('gh', ['release', 'view', tag], { stdio: 'ignore' });
    console.log(`GitHub Release ${tag} already exists; skipping.`);
    process.exit(0);
  } catch {
    // Release does not exist yet.
  }
}

const sortedPackages = [...published].sort((a, b) => {
  if (a.name === 'pantrykit') return -1;
  if (b.name === 'pantrykit') return 1;
  return a.name.localeCompare(b.name);
});

const sections = [
  [
    '## Published Packages',
    '',
    ...sortedPackages.map(
      (pkg) => `- [\`${pkg.name}@${pkg.version}\`](https://www.npmjs.com/package/${pkg.name}/v/${pkg.version})`,
    ),
  ].join('\n'),
];

const packageDirs = new Map();
const packagesRoot = join(process.cwd(), 'packages');
for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = join(packagesRoot, entry.name);
  try {
    const pkgJson = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    if (typeof pkgJson.name === 'string') {
      packageDirs.set(pkgJson.name, dir);
    }
  } catch {
    // Ignore non-package directories.
  }
}

function extractChangelogSection(content, targetVersion) {
  const lines = content.split(/\r?\n/);
  const heading = `## ${targetVersion}`;
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('## ')) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n').trim();
}

const changelogBlocks = [];
for (const pkg of sortedPackages) {
  const dir = packageDirs.get(pkg.name);
  if (!dir) continue;
  try {
    const changelog = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8');
    const entry = extractChangelogSection(changelog, pkg.version);
    if (entry) {
      changelogBlocks.push(`### ${pkg.name}\n\n${entry}`);
    }
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      continue;
    }
    throw err;
  }
}

if (changelogBlocks.length > 0) {
  sections.push(['## Package Changelogs', '', ...changelogBlocks].join('\n\n'));
}

if (repo && sha) {
  try {
    let prevTag;
    try {
      const releasesRaw = execFileSync('gh', ['api', `repos/${repo}/releases?per_page=30`], {
        encoding: 'utf8',
      });
      const releases = JSON.parse(releasesRaw);
      const latest = releases.find(
        (release) =>
          !release.draft &&
          typeof release.tag_name === 'string' &&
          release.tag_name !== tag &&
          /^v\d+\.\d+\.\d+/.test(release.tag_name),
      );
      if (latest) {
        prevTag = latest.tag_name;
      }
    } catch (err) {
      console.warn(`Warning: failed to query previous releases: ${err instanceof Error ? err.message : String(err)}`);
    }

    const payload = {
      tag_name: tag,
      target_commitish: sha,
      ...(prevTag ? { previous_tag_name: prevTag } : {}),
    };

    const notesRaw = execFileSync(
      'gh',
      ['api', '--method', 'POST', `repos/${repo}/releases/generate-notes`, '--input', '-'],
      {
        input: JSON.stringify(payload),
        encoding: 'utf8',
      },
    );
    const notes = JSON.parse(notesRaw);
    if (typeof notes.body === 'string' && notes.body.trim()) {
      sections.push(notes.body.trim());
    }
  } catch (err) {
    console.warn(`Warning: failed to generate GitHub release notes: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const body = `${sections.join('\n\n')}\n`;

if (dryRun) {
  console.log(`Tag: ${tag}`);
  console.log(`Title: ${tag}`);
  console.log(`Prerelease: ${isPrerelease}`);
  console.log('---');
  process.stdout.write(body);
  process.exit(0);
}

const tempDir = mkdtempSync(join(tmpdir(), 'pantrykit-release-'));
const notesFile = join(tempDir, 'notes.md');
try {
  writeFileSync(notesFile, body, 'utf8');
  const args = [
    'release',
    'create',
    tag,
    '--target',
    sha,
    '--title',
    tag,
    '--notes-file',
    notesFile,
    `--latest=${isPrerelease ? 'false' : 'true'}`,
  ];
  if (isPrerelease) {
    args.push('--prerelease');
  }
  execFileSync('gh', args, { stdio: 'inherit' });
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
