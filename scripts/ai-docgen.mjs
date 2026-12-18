#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';

const args = process.argv.slice(2);
let directory = '';
let output = '';
let check = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '-o' || arg === '--output') {
    output = args[++i] ?? '';
  } else if (arg === '--check') {
    check = true;
  } else if (!arg.startsWith('-') && directory === '') {
    directory = arg;
  }
}

if (!directory || !output) {
  console.error('Usage: node scripts/ai-docgen.mjs <directory> -o <output> [--check]');
  process.exit(1);
}

const rootDir = path.resolve(directory);
const outputPath = path.resolve(output);
const guideFileName = 'LLMS.md';
const normalizeNewlines = (text) => text.replaceAll('\r\n', '\n');
const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const parseFrontmatter = (raw) => {
  const normalized = normalizeNewlines(raw);
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (match === null) return { guide: undefined, body: normalized.trim() };
  const fields = {};
  for (const line of match[1].split('\n')) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    let value = kv[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields[kv[1]] = value;
  }
  if (!fields.title || !fields.description) {
    throw new Error(`Frontmatter must contain both title and description:\n${match[1]}`);
  }
  return {
    guide: { title: fields.title, description: fields.description },
    body: normalized.slice(match[0].length).trim(),
  };
};

const readIndex = (dir) => {
  const indexPath = path.join(dir, 'index.md');
  if (!fs.existsSync(indexPath)) return { guide: undefined, body: '' };
  return parseFrontmatter(fs.readFileSync(indexPath, 'utf8'));
};

const titleFromFilename = (nameWithoutExt) => {
  const stripped = nameWithoutExt.replace(/^\d+/, '').replaceAll(/[-_]/g, ' ').trim();
  return stripped.length === 0 ? '' : stripped[0].toUpperCase() + stripped.slice(1);
};

const parseTsMetadata = (filePath) => {
  const raw = normalizeNewlines(fs.readFileSync(filePath, 'utf8'));
  const ext = path.extname(filePath);
  const fileNameWithoutExt = path.basename(filePath, ext);
  let title = titleFromFilename(fileNameWithoutExt);
  let content = raw;
  let description = '';

  const trimmedStart = raw.search(/\S/);
  if (trimmedStart !== -1 && raw.startsWith('/**', trimmedStart)) {
    const end = raw.indexOf('*/', trimmedStart + 3);
    if (end !== -1) {
      const commentBody = raw.slice(trimmedStart + 3, end);
      for (const rawLine of commentBody.split('\n')) {
        const line = rawLine.replace(/^\s*\*\s?/, '').trimEnd();
        if (line.startsWith('@title')) {
          title = line.slice('@title'.length).trim();
          continue;
        }
        description += `${line}\n`;
      }
      content = raw.slice(end + 2).trim();
    }
  }

  return {
    title,
    description: description.trim() || undefined,
    content,
    fileNameWithoutExt,
    fence: ext === '.tsx' ? 'tsx' : 'ts',
  };
};

const toPosixRel = (fromDir, targetPath) =>
  path.relative(fromDir, targetPath).split(path.sep).join('/');

const linkItem = (title, relPath, description) => {
  const link = `- **[${title}](./${relPath})**`;
  if (!description) return link;
  if (!description.includes('\n')) return `${link}: ${description}`;
  const indented = description
    .split('\n')
    .map((line) => (line.length === 0 ? '' : `  ${line}`))
    .join('\n');
  return `${link}:\n${indented}`;
};

const staleFiles = [];
const expectedWrites = new Map();

const renderDirectory = (dir, options) => {
  const indexBody = readIndex(dir).body;
  const entries = fs.readdirSync(dir).sort(compareStrings);
  const hasInlineFiles = entries.some((name) => name.startsWith('0') && /\.tsx?$/.test(name));
  let emittedMoreExamples = false;
  const parts = [];

  for (const name of entries) {
    const fullPath = path.join(dir, name);
    const stat = fs.statSync(fullPath);

    if (stat.isDirectory()) {
      if (name === 'fixtures' || name === 'node_modules' || name === 'dist') continue;
      const { guide } = readIndex(fullPath);
      const guidePath = path.join(fullPath, guideFileName);
      if (guide) {
        const guideMarkdown = renderDirectory(fullPath, { linkBase: fullPath, heading: '##' });
        expectedWrites.set(guidePath, `# ${guide.title}\n\n${guideMarkdown}\n`);
        parts.push(linkItem(guide.title, toPosixRel(options.linkBase, guidePath), guide.description));
      } else {
        if (fs.existsSync(guidePath)) staleFiles.push(guidePath);
        const nested = renderDirectory(fullPath, options);
        if (nested) parts.push(`${nested}\n`);
      }
      continue;
    }

    if (/\.tsx?$/.test(name)) {
      const meta = parseTsMetadata(fullPath);
      if (meta.fileNameWithoutExt.startsWith('0')) {
        const descBlock = meta.description ? `\n${meta.description}\n\n` : '\n';
        parts.push(`${options.heading} ${meta.title}\n${descBlock}\`\`\`${meta.fence}\n${meta.content}\n\`\`\`\n`);
      } else {
        const item = linkItem(meta.title, toPosixRel(options.linkBase, fullPath), meta.description);
        if (hasInlineFiles && !emittedMoreExamples) {
          emittedMoreExamples = true;
          parts.push(`${options.heading} More examples\n\n${item}`);
        } else {
          parts.push(item);
        }
      }
    }
  }

  const body = parts
    .filter((section) => section.trim() !== '')
    .join('\n')
    .trim();

  return indexBody ? (body ? `${indexBody}\n\n${body}` : indexBody) : body;
};

const rootMarkdown = renderDirectory(rootDir, {
  linkBase: path.dirname(outputPath),
  heading: '###',
});
expectedWrites.set(outputPath, `${rootMarkdown}\n`);

if (check) {
  let dirty = false;
  for (const stale of staleFiles) {
    console.error(`Stale guide file should be removed: ${stale}`);
    dirty = true;
  }
  for (const [target, content] of expectedWrites) {
    const actual = fs.existsSync(target) ? normalizeNewlines(fs.readFileSync(target, 'utf8')) : undefined;
    if (actual !== content) {
      console.error(`Out-of-date AI doc file: ${target}`);
      dirty = true;
    }
  }
  if (dirty) {
    console.error('Run `npm run ai-docs` to regenerate.');
    process.exit(1);
  }
  console.log(`AI docs up to date (${expectedWrites.size} files checked).`);
} else {
  for (const stale of staleFiles) fs.rmSync(stale, { force: true });
  for (const [target, content] of expectedWrites) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
  console.log(`Generated ${expectedWrites.size} AI doc file(s).`);
}
