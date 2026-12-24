import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSkill } from '../tools/check-skill.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'check-skill-'));
after(() => rmSync(work, { recursive: true, force: true }));
const [skill] = readdirSync(join(root, 'skills'));
const [first, second] = readdirSync(join(root, 'skills', skill, 'references'));

let count = 0;
/** A copy of the skill with one thing broken on purpose. */
function broken(file, change) {
  const copy = join(work, String((count += 1)));
  for (const part of ['skills', 'package.json', 'CHANGELOG.md', '.claude-plugin', 'README.md'])
    cpSync(join(root, part), join(copy, part), { recursive: true });
  if (file) {
    const path = join(copy, file.startsWith('skills') || file === 'README.md' || !file.includes('.md') ? file : `skills/${skill}/${file}`);
    const before = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    const text = change(before);
    assert.notEqual(text, before, 'the planted fault changed nothing');
    writeFileSync(path, text);
  }
  return checkSkill(copy).problems.join('\n');
}
const ref = (name) => `references/${name}`;

test('the skill itself has no problems', () => assert.equal(broken(), ''));

// prettier-ignore
const FAULTS = [
  ['a topic with two owners', ref(second), (t) => t.replace(/owns: \[/, `owns: [${/owns: \[([^,\]]+)/.exec(readFileSync(join(root, 'skills', skill, ref(first)), 'utf8'))[1]}, `), /already belongs to/],
  ['a pointer to a missing file', ref(first), (t) => t.replace('## Prove', 'More (see nowhere).\n\n## Prove'), /points to "nowhere"/],
  ['not_here that leads nowhere', ref(first), (t) => t.replace('not_here: {', 'not_here: {lost things: attic, '), /"attic", which does not exist/],
  ['frontmatter that YAML cannot read', ref(first), (t) => t.replace('not_here: {', 'not_here: {a, b: c: d, '), /frontmatter/],
  ['a file that grew too large', ref(first), (t) => `${t}${'word '.repeat(1600)}`, /the limit is 7500/],
  ['a long dash', ref(first), (t) => `${t}\nOne \u2014 two.\n`, /long dash/],
  ['a sentence that stands twice', 'SKILL.md', (t) => t.replace(/(The files hold [^.]+\.)/, '$1 $1'), /repeats a sentence of SKILL\.md/],
  ['a shouted word', ref(first), (t) => `${t}\nYou MUST do this.\n`, /word "MUST"/],
  ['a script that does not exist', ref(first), (t) => `${t}\nRun \`scripts/gone.mjs\`.\n`, /names scripts\/gone\.mjs/],
  ['no check at the end', ref(first), (t) => t.replace('## Prove', '## Proof'), /has no Prove section/],
  ['a map that differs from the files', 'SKILL.md', (t) => t.replace(/\| [A-Z][^|]+ \| `references\//, '| Something else | `references/'), /the map differs/],
  ['a description over the limit', 'SKILL.md', (t) => t.replace('description: "', `description: "${'word '.repeat(210)}`), /the limit is 1024/],
  ['a key that some clients refuse', 'SKILL.md', (t) => t.replace('license: MIT', 'license: MIT\nmodel: best'), /"model" is not portable/],
  ['a border that forgets a sister', 'SKILL.md', (t) => t.replaceAll('`vibe-copywriting`', 'another skill'), /does not name vibe-copywriting/],
  ['a sister that does not exist', ref(first), (t) => `${t}\nSee the skill \`vibe-poetry\`.\n`, /"vibe-poetry", which does not exist/],
  ['a README without a sister', 'README.md', (t) => t.replaceAll('imrishabhchauhan/vibe-copywriting)', 'imrishabhchauhan/gone)'), /has no link to vibe-copywriting/],
  ['two versions', 'package.json', (t) => t.replace(/"version": "[^"]+"/, '"version": "9.9.9"'), /version: \{/],
];
for (const [name, file, change, expected] of FAULTS) test(`finds ${name}`, () => assert.match(broken(file, change), expected));
