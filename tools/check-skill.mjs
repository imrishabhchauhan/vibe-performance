#!/usr/bin/env node
// Checks the skill against its own rules, so a mistake fails here and not in somebody's project.
//   node tools/check-skill.mjs          report problems, exit code 1 when there are any
//   node tools/check-skill.mjs --fix    also rewrite the map in SKILL.md from the reference files
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const LIMITS = { description: 1024, skillBytes: 10_750, skillLines: 200, referenceBytes: 7_500 };
/** The skills that work beside each other. Each one names the other five where it ends. */
const FAMILY = ['vibe-ui', 'vibe-performance', 'vibe-security', 'vibe-copywriting', 'vibe-seo', 'vibe-researcher', 'vibe-marketing'];
const SECTIONS = ['Decide', 'Traps', 'Defaults', 'Prove'];
const BANNED =
  /\b(delve|tapestry|vibrant|crucial|robust|seamless(ly)?|groundbreaking|pivotal|testament|leverage|empower|realm|please|MUST|NEVER|ALWAYS|CRITICAL|IMPORTANT)\b/;
const TOOL_NAMES = /\b(Claude|Anthropic|OpenAI|ChatGPT|GPT-\d|Codex|Cursor|Copilot|Gemini|Opus|Sonnet|Haiku)\b/;

export function frontmatter(text) {
  const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(text) ?? [];
  if (!head) throw new Error('no frontmatter');
  return parse(head);
}

/** The table that tells an agent which file to open. Its words live in the reference files only. */
export function mapTable(references) {
  const sentence = (text) => text[0].toUpperCase() + text.slice(1);
  return [
    '| When | Open |',
    '| --- | --- |',
    ...references.map((r) => `| ${sentence(r.head.open_when)} | \`references/${r.name}.md\` |`),
  ].join('\n');
}
const MAP = /(## \d+\. Map\n\n)((?:\|.*\n)+)/;

export function checkSkill(root, { fix = false } = {}) {
  const problems = [];
  const say = (where, what) => problems.push(`${where}: ${what}`);
  const read = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  const [skillName] = readdirSync(join(root, 'skills'));
  const dir = join(root, 'skills', skillName);
  const skillFile = join(dir, 'SKILL.md');
  let skill = read(skillFile);

  // SKILL.md
  let head = {};
  try {
    head = frontmatter(skill);
  } catch (error) {
    say('SKILL.md', error.message);
  }
  for (const key of Object.keys(head))
    if (!['name', 'description', 'license', 'metadata'].includes(key)) say('SKILL.md', `frontmatter key "${key}" is not portable`);
  if (head.name !== skillName) say('SKILL.md', `name "${head.name}" differs from the folder "${skillName}"`);
  if (!head.description || head.description.length > LIMITS.description)
    say('SKILL.md', `description has ${head.description?.length ?? 0} characters, the limit is ${LIMITS.description}`);
  if (/<[a-z/]/i.test(head.description ?? '')) say('SKILL.md', 'description holds a tag');

  // Reference files
  const files = readdirSync(join(dir, 'references'));
  const references = [];
  for (const file of files) {
    const name = basename(file, '.md');
    const text = read(join(dir, 'references', file));
    const bytes = Buffer.byteLength(text);
    if (bytes > LIMITS.referenceBytes) say(file, `${bytes} bytes, the limit is ${LIMITS.referenceBytes}`);
    try {
      references.push({ name, file, text, head: frontmatter(text) });
    } catch (error) {
      say(file, `frontmatter: ${error.message.split('\n')[0]}`);
    }
  }
  const names = new Set(files.map((f) => basename(f, '.md')));
  const owners = new Map();
  for (const { name, file, text, head: h } of references) {
    if (h.name !== name) say(file, `name "${h.name}" differs from the file name`);
    if (Object.keys(h).join() !== 'name,owns,open_when,not_here')
      say(file, 'frontmatter needs name, owns, open_when, not_here, in this order');
    if (typeof h.open_when !== 'string' || !h.open_when) say(file, 'open_when is empty');
    else if (h.open_when.length > 190) say(file, `open_when has ${h.open_when.length} characters, the limit is 190`);
    if (!Array.isArray(h.owns) || !h.owns.length) say(file, 'owns is empty');
    for (const topic of Array.isArray(h.owns) ? h.owns : []) {
      const key = String(topic).toLowerCase();
      if (owners.has(key)) say(file, `"${topic}" already belongs to ${owners.get(key)}`);
      else owners.set(key, file);
    }
    for (const [topic, owner] of Object.entries(h.not_here ?? {})) {
      if (!names.has(owner)) say(file, `not_here sends "${topic}" to "${owner}", which does not exist`);
      if (owner === name) say(file, `not_here sends "${topic}" to itself`);
    }
    const sections = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]).filter((s) => SECTIONS.includes(s));
    if (sections.join() !== SECTIONS.filter((s) => sections.includes(s)).join())
      say(file, 'sections are not in the order Decide, Traps, Defaults, Prove');
    if (!sections.includes('Prove')) say(file, 'has no Prove section');
    for (const [, other] of text.matchAll(/\bsee `?([a-z]+(?:-[a-z]+)*)`?(?=[).,;:]|$)/gm))
      if (!names.has(other) && !/^(prove|below|above|defaults|it|them)$/.test(other))
        say(file, `points to "${other}", which is not a reference`);
  }

  // The map is written from the reference files, in the order the table already has.
  const [, , table] = MAP.exec(skill) ?? [];
  if (!table) say('SKILL.md', 'has no section "Map" with a table');
  else {
    const order = [...table.matchAll(/references\/([a-z-]+)\.md/g)].map((m) => m[1]);
    const place = (r) => (order.includes(r.name) ? order.indexOf(r.name) : order.length);
    const wanted = `${mapTable([...references].sort((a, b) => place(a) - place(b)))}\n`;
    if (table !== wanted && fix) writeFileSync(skillFile, (skill = skill.replace(MAP, (_, title) => title + wanted)));
    else if (table !== wanted) say('SKILL.md', 'the map differs from the reference files, run: node tools/check-skill.mjs --fix');
  }
  const bytes = Buffer.byteLength(skill);
  const lines = skill.split('\n').length;
  if (bytes > LIMITS.skillBytes) say('SKILL.md', `${bytes} bytes, the limit is ${LIMITS.skillBytes}`);
  if (lines > LIMITS.skillLines) say('SKILL.md', `${lines} lines, the limit is ${LIMITS.skillLines}`);
  for (const [, name] of skill.matchAll(/\(`([a-z-]+)`(?:, `[a-z-]+`)*\)|\b[Oo]pen `([a-z-]+)`/g))
    if (name && !names.has(name)) say('SKILL.md', `names "${name}", which is not a reference`);

  // The family: the border names each other skill, no text names one that does not exist, and the README links them.
  const border = /^\*\*Where this skill ends.*$/m.exec(skill)?.[0] ?? '';
  for (const other of FAMILY)
    if (other !== skillName && !border.includes(`\`${other}\``)) say('SKILL.md', `"Where this skill ends" does not name ${other}`);
  for (const { file, text } of [{ file: 'SKILL.md', text: skill }, ...references])
    for (const [, other] of text.matchAll(/(?<![./\w-])`(vibe-[a-z-]+)`/g))
      if (!FAMILY.includes(other)) say(file, `names the skill "${other}", which does not exist`);
  const readme = existsSync(join(root, 'README.md')) ? read(join(root, 'README.md')) : null;
  for (const other of [...FAMILY, 'vibe-skills'])
    if (readme && other !== skillName && !readme.includes(`(https://github.com/imrishabhchauhan/${other})`))
      say('README.md', `has no link to ${other}`);

  // Words and paths, in everything an agent reads
  const privateList = join(root, '.private-words');
  const privateWords = existsSync(privateList)
    ? read(privateList)
        .split('\n')
        .map((w) => w.trim())
        .filter(Boolean)
    : [];
  const mentioned = new Set();
  const sentences = new Map();
  for (const { file, text } of [{ file: 'SKILL.md', text: skill }, ...references]) {
    const prose = text.replace(/```[\s\S]*?```/g, '');
    for (const part of prose.replace(/^---\n[\s\S]*?\n---\n/, '').split(/(?<=[.!?:])\s+|[\n|]/)) {
      const sentence = part
        .replace(/^[\s\-*#\d.]+|[*`]/g, '')
        .trim()
        .toLowerCase();
      if (sentence.length < 40) continue;
      if (sentences.has(sentence)) say(file, `repeats a sentence of ${sentences.get(sentence)}: "${sentence.slice(0, 60)}"`);
      else sentences.set(sentence, file);
    }
    prose.split('\n').forEach((line, i) => {
      const plain = line.replace(/`[^`]*`/g, '');
      const at = `${file}:${i + 1}`;
      if (/[\u2013\u2014]/.test(plain)) say(at, 'long dash');
      const banned = BANNED.exec(plain)?.[0] ?? TOOL_NAMES.exec(plain.replace(/^description:.*/, ''))?.[0];
      if (banned) say(at, `word "${banned}"`);
      if (/\p{Extended_Pictographic}/u.test(plain)) say(at, 'emoji');
      for (const word of privateWords) if (line.toLowerCase().includes(word.toLowerCase())) say(at, 'a word from .private-words');
    });
    for (const [path] of text.matchAll(/\b(?:scripts|assets|references)\/[\w./-]*[\w/]/g)) {
      mentioned.add(path.replace(/\/$/, ''));
      if (!existsSync(join(dir, path))) say(file, `names ${path}, which does not exist`);
    }
  }
  for (const entry of existsSync(join(dir, 'scripts')) ? readdirSync(join(dir, 'scripts')) : []) {
    if (statSync(join(dir, 'scripts', entry)).isFile() && !/^lib\./.test(entry) && !mentioned.has(`scripts/${entry}`))
      say(`scripts/${entry}`, 'no text names it, so nobody will run it');
  }

  // One version everywhere
  const json = (path) => (existsSync(join(root, path)) ? JSON.parse(read(join(root, path))) : null);
  const versions = {
    'package.json': json('package.json')?.version,
    '.claude-plugin/plugin.json': json('.claude-plugin/plugin.json')?.version,
    'SKILL.md': head.metadata?.version,
    'CHANGELOG.md': existsSync(join(root, 'CHANGELOG.md')) ? /^## (\d+\.\d+\.\d+)/m.exec(read(join(root, 'CHANGELOG.md')))?.[1] : undefined,
  };
  if (new Set(Object.values(versions)).size !== 1) say('version', JSON.stringify(versions));

  const total = references.reduce((sum, r) => sum + Buffer.byteLength(r.text), 0);
  return {
    problems,
    summary: `${skillName}: SKILL.md ${bytes} bytes, ${references.length} references with ${total} bytes, ${owners.size} topics with one owner each`,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { problems, summary } = checkSkill(dirname(dirname(fileURLToPath(import.meta.url))), { fix: process.argv.includes('--fix') });
  console.log(problems.length ? `${problems.join('\n')}\n\n${problems.length} problems` : `No problems. ${summary}`);
  process.exit(problems.length ? 1 : 0);
}
