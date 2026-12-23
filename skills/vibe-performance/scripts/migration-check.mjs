#!/usr/bin/env node
// Reads PostgreSQL migrations as text and flags lines that lock or rewrite a table, break running code, or fail in a transaction.
import fs from 'node:fs';
import path from 'node:path';
import { print, readText, runMain, usageError } from './lib.mjs';

const USAGE = `Usage: node migration-check.mjs <file.sql or folder> [...] [options]
  --wrapped             the migration tool runs each file inside one transaction
  --timeout-outside     lock_timeout is set by the connection or role, not in the files
  --json
Give all migrations in order: later files are read with what earlier files created. PostgreSQL 13 or later.
In a folder, undo files (*.down.sql) are left out, and so is the part of a file after a "down" mark.
Accept a finding with a comment above the statement:  -- migration-check: ok <rule> <reason>
Exit code: 0 all clear, 1 something to check, 2 could not read. "clear" means that no rule matched, not that the migration is without risk.`;

const RULES = {
  'deletes-data': ['this removes data or objects for good', 'take a backup, test the restore, and get a clear yes from the owner first'],
  'refresh-blocks-reads': [
    'REFRESH MATERIALIZED VIEW without CONCURRENTLY stops reads of the view until it ends',
    'use CONCURRENTLY (the view needs a unique index)',
  ],
  'not-read': [
    'no SQL statement was read here: the file is empty, or psql loads another file',
    'give the loaded file to this check, or fill or remove the empty one',
  ],
  'index-blocks-writes': [
    'CREATE INDEX without CONCURRENTLY stops all writes to the table until it ends',
    'use CREATE INDEX CONCURRENTLY, alone in its own file, outside a transaction',
  ],
  'index-drop-blocks': ['DROP INDEX or REINDEX without CONCURRENTLY can stop reads and writes until it ends', 'use the CONCURRENTLY form'],
  'fails-in-transaction': [
    'this statement fails inside a transaction',
    'run it outside BEGIN/COMMIT and turn off the transaction of the migration tool for this file',
  ],
  'not-alone-in-file': [
    'a tool that sends the whole file as one query runs it in one hidden transaction, and this statement then fails',
    'put it alone in its own file, or run the file with psql -f',
  ],
  'broken-index-kept': [
    'IF NOT EXISTS accepts an INVALID index left by a failed build and reports success',
    'check pg_index.indisvalid after the run, or drop the index CONCURRENTLY first',
  ],
  'no-lock-timeout': [
    'no lock_timeout: while this waits for its lock, every later query on the table waits behind it',
    "SET lock_timeout = '5s' first, and retry on failure",
  ],
  'timeout-has-no-effect': ['SET LOCAL outside a transaction does nothing', 'use SET, or put it inside BEGIN'],
  'default-rewrites': [
    'this default is not constant, so the whole table is rewritten under a lock that stops reads',
    'add the column without it, SET DEFAULT for new rows, then fill old rows in batches',
  ],
  'default-unknown-function': [
    'if this function is VOLATILE, the whole table is rewritten under a lock that stops reads',
    'check pg_proc.provolatile. If it is v, add the column first and fill old rows in batches',
  ],
  'type-change': [
    'a type change rewrites the table and its indexes, except for cases like varchar to text or to a longer varchar',
    'if it rewrites: new column, copy in batches, switch the code, drop the old column',
  ],
  'table-rewrite': ['the whole table is rewritten under a lock that stops reads', 'use a method that works online, or a planned pause'],
  'constraint-scans': [
    'the table is scanned under a lock while the constraint is added',
    'ADD ... NOT VALID, then VALIDATE CONSTRAINT in a later transaction',
  ],
  'constraint-builds-index': [
    'the index is built under a lock that stops reads and writes',
    'CREATE UNIQUE INDEX CONCURRENTLY, then ADD CONSTRAINT ... USING INDEX',
  ],
  'validate-too-early': [
    'VALIDATE in the same transaction as ADD ... NOT VALID keeps the strong lock during the scan',
    'move VALIDATE CONSTRAINT to a later transaction',
  ],
  'not-null-scans': [
    'SET NOT NULL scans the whole table under a lock that stops reads',
    'add CHECK (column IS NOT NULL) NOT VALID, validate it in a later transaction, then SET NOT NULL skips the scan',
  ],
  'not-null-fails': [
    'a new NOT NULL column without a default fails when the table has rows',
    'add it as nullable or with a constant default',
  ],
  'breaks-running-code': [
    'code that still runs during the deploy uses the old table, column, view, function or type',
    'first release code that works with the old and the new schema, then change the schema in a later release',
  ],
  'update-without-batches': [
    'one statement can lock many rows, bloat the table and run for a long time',
    'update by key range in small transactions',
  ],
  'foreign-key-no-index': [
    'PostgreSQL does not index the referencing side, so deleting a parent row reads the whole child table',
    'add an index that starts with these columns',
  ],
  'dynamic-sql': ['EXECUTE builds a statement that this check cannot read', 'read it by hand'],
};

const NAME = '(?:"[^"]+"|[\\w$]+)(?:\\s*\\.\\s*(?:"[^"]+"|[\\w$]+))*';
const re = (pattern) => new RegExp(pattern.replaceAll('NAME', NAME).replaceAll(' ', '\\s+'), 'is');
const plain = (name) =>
  (name ?? '')
    .split(/\s*\.\s*/)
    .map((part) => (part.startsWith('"') ? part.slice(1, -1) : part.toLowerCase()))
    .filter((part, i, all) => !(part === 'public' && i < all.length - 1))
    .join('.');

/** Blanks comments and the text of strings with the same length, so every position still points at the right line. */
export function maskSql(sql) {
  const bodies = [],
    notes = [];
  const pattern = /--[^\n]*|\/\*|(?<![\w$])[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|(?<![\w$])\$([A-Za-z_]\w*)?\$|"[^"]*"|^\\[^\n]*/gm;
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  let out = '',
    at = 0,
    match;
  while ((match = pattern.exec(sql))) {
    out += sql.slice(at, match.index);
    let token = match[0],
      masked;
    if (token === '/*') {
      const ends = /\/\*|\*\//g;
      let depth = 1,
        end;
      ends.lastIndex = pattern.lastIndex;
      while (depth && (end = ends.exec(sql))) depth += end[0] === '/*' ? 1 : -1;
      token = sql.slice(match.index, end ? ends.lastIndex : sql.length);
    } else if (token[0] === '$') {
      const end = sql.indexOf(token, pattern.lastIndex),
        body = sql.slice(pattern.lastIndex, end < 0 ? sql.length : end);
      bodies.push({ at: pattern.lastIndex, body });
      masked = token + blank(body) + (end < 0 ? '' : token);
      token = masked;
    }
    if (/^(--|\/\*)/.test(token)) {
      const ok = /migration-check:\s*ok\s+([\w-]+)/.exec(token);
      if (ok) notes.push({ at: match.index, rule: ok[1] });
    }
    masked ??=
      token[0] === '"'
        ? token.replace(/[;(),]/g, '_')
        : /^[eE]?'/.test(token)
          ? token.replace(/^([eE]?')([\s\S]*)'$/, (_, open, text) => `${open}${blank(text)}'`)
          : blank(token);
    out += masked;
    at = pattern.lastIndex = match.index + token.length;
  }
  return { text: out + sql.slice(at), bodies, notes };
}

/** Splits at `separator` outside brackets. Returns trimmed parts with their position. */
function split(text, separator, offset = 0) {
  const parts = [];
  let depth = 0,
    from = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (i === text.length || (c === separator && !depth)) {
      const part = text.slice(from, i),
        lead = part.length - part.trimStart().length;
      if (part.trim()) parts.push({ text: part.trim(), at: offset + from + lead, end: offset + i, from: offset + from });
      from = i + 1;
    }
  }
  return parts;
}

const columnsIn = (list) => split(list, ',').map((c) => plain(new RegExp(`^${NAME}(?=\\s|$)`).exec(c.text)?.[0]));

/** The text inside the first pair of brackets. */
function inBrackets(text) {
  const open = text.indexOf('(');
  let depth = 0;
  for (let i = open; i >= 0 && i < text.length; i++) {
    if (text[i] === '(') depth++;
    if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return '';
}

const VOLATILE =
  /^(gen_random_uuid|uuid_generate_\w+|uuidv[47]|random|random_normal|clock_timestamp|timeofday|nextval|gen_random_bytes|gen_salt|txid_current|pg_current_xact_id)$/;
const FIXED =
  /^(now|transaction_timestamp|statement_timestamp|current_setting|current_schema|to_char|to_date|to_timestamp|to_json|to_jsonb|date_trunc|timezone|lower|upper|concat|coalesce|nullif|greatest|least|array|row|cast|md5|make_\w+|jsonb?_build_\w+|array_fill|string_to_array|repeat|round|floor|ceil|abs|extract|encode|decode|current_timestamp|localtimestamp|current_time|localtime)$/;

const CODE_USES = 'MATERIALIZED VIEW|VIEW|FUNCTION|PROCEDURE|TYPE|SEQUENCE';

// goose, dbmate, sql-migrate and others keep the undo part in the same file.
// The rows after COPY ... FROM stdin are data. A quote in them would hide the statements that follow.
const COPY_DATA = /(^COPY\b[^;]*\bFROM\s+STDIN\b[^;]*;[^\n]*\n)([\s\S]*?(?:^\\\.[ \t\r]*$|(?![\s\S])))/gim;
const DOWN_PART = /^--\s*(?:\+\w+\s+down|migrate:down)\b/im;

export function checkFiles(files, { wrapped = false, timeoutOutside = false } = {}) {
  const findings = [],
    foreignKeys = [],
    indexes = [],
    notValid = new Map(),
    neverNull = new Set();
  let statements = 0;

  for (const { name: file, sql: whole } of files) {
    let openCopy = 0; // the line of a COPY whose data has no end mark: everything after it is unread
    const sql = whole.split(DOWN_PART)[0].replace(COPY_DATA, (_, head, data, at, all) => {
      if (!/\\\.\s*$/.test(data)) openCopy = all.slice(0, at).split('\n').length;
      return head + data.replace(/[^\n]/g, ' ');
    });
    const { text, bodies, notes } = maskSql(sql);
    const lineAt = (at) => sql.slice(0, at).split('\n').length;
    const created = new Set(),
      list = split(text, ';').map((s) => ({ ...s, inDo: false }));
    let inTransaction = wrapped,
      sessionTimeout = timeoutOutside,
      localTimeout = false,
      timeoutAsked = false,
      addedHere = new Set();

    // The body of DO runs now, so its statements are checked too. A function body does not run here.
    for (const s of [...list]) {
      if (!/^DO\b/i.test(s.text)) continue;
      const body = bodies.find((b) => b.at > s.at && b.at < s.end);
      if (!body) continue;
      const inner = maskSql(body.body);
      const commits = /\bCOMMIT\b/i.test(inner.text);
      list.splice(
        list.indexOf(s) + 1,
        0,
        ...split(inner.text, ';', body.at).flatMap((part) => {
          const start = part.text.search(
            /\b(ALTER\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+(VIEW|MATERIALIZED\s+VIEW|FUNCTION|TYPE)|DROP\s+(TABLE|INDEX|SCHEMA|OWNED|VIEW|MATERIALIZED\s+VIEW|FUNCTION|PROCEDURE|TYPE|SEQUENCE)|REFRESH\s+MATERIALIZED|TRUNCATE|UPDATE|DELETE\s+FROM|EXECUTE)\b/i,
          );
          return start < 0 ? [] : [{ text: part.text.slice(start), at: part.at + start, end: part.end, from: s.from, inDo: true, commits }];
        }),
      );
    }

    const real = list.filter((s) => !s.inDo && !/^(SET|RESET|BEGIN|COMMIT|END|START|ROLLBACK)\b/i.test(s.text));
    statements += real.length;
    const include = /^\\(?:i|ir|include|include_relative)\b.*/m.exec(sql);
    if (openCopy) findings.push({ file, line: openCopy, rule: 'not-read', subject: 'COPY ... FROM stdin without \\.', accepted: false });
    if (include || !list.length)
      findings.push({
        file,
        line: include ? lineAt(include.index) : 1,
        rule: 'not-read',
        subject: include?.[0].trim() ?? 'no statement',
        accepted: notes.some((n) => n.rule === 'not-read'),
      });
    const others = (s) => list.some((o) => o !== s && !o.inDo);

    for (const s of list) {
      const sqlText = s.text,
        inTx = inTransaction || (s.inDo && !s.commits);
      const add = (rule, subject, at = s.at) => {
        const accepted = notes.some((n) => n.rule === rule && n.at >= s.from && n.at < s.end);
        findings.push({ file, line: lineAt(at), rule, subject, accepted });
      };
      const existing = (table) => !created.has(table);
      let match;

      if (/^(BEGIN|START\s+TRANSACTION)\b/i.test(sqlText)) {
        inTransaction = true;
        continue;
      }
      if (/^(COMMIT|END|ROLLBACK|ABORT)\b(?!\s+(TO|PREPARED))/i.test(sqlText)) {
        inTransaction = wrapped;
        localTimeout = false;
        addedHere = new Set();
        continue;
      }
      if ((match = /^SET\s+(SESSION\s+|LOCAL\s+)?lock_timeout\s*(?:=|TO)\s*(.*)$/is.exec(sql.slice(s.at, s.end)))) {
        const on = !/^'?0/.test(match[2].trim()) && !/^default/i.test(match[2].trim());
        if (!/local/i.test(match[1] ?? '')) sessionTimeout = on || timeoutOutside;
        else if (inTx) localTimeout = on;
        else add('timeout-has-no-effect', 'SET LOCAL lock_timeout');
        continue;
      }

      let lockedTable = null; // a table that existed before and now needs a strong lock
      const lock = (table) => {
        if (existing(table)) lockedTable ??= table;
      };
      const outsideOnly =
        /^(CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY|DROP\s+INDEX\s+CONCURRENTLY|REINDEX\b.*\bCONCURRENTLY|VACUUM\b|ALTER\s+SYSTEM|(CREATE|DROP)\s+(DATABASE|TABLESPACE)|ALTER\s+TABLE\b.*\bDETACH\s+PARTITION\b.*\bCONCURRENTLY)/is.exec(
          sqlText,
        );
      if (outsideOnly) {
        const what = sqlText.replace(/\s+/g, ' ').slice(0, 60);
        if (inTx) add('fails-in-transaction', what);
        else if (others(s)) add('not-alone-in-file', what);
      }

      if ((match = re('^CREATE (?:(?:GLOBAL|LOCAL) )?(?:(TEMP|TEMPORARY|UNLOGGED) )?TABLE (IF NOT EXISTS )?(NAME)(.*)$').exec(sqlText))) {
        const table = plain(match[3]),
          body = inBrackets(match[4]),
          at = s.at + sqlText.indexOf('(') + 1;
        if (!match[2]) created.add(table); // with IF NOT EXISTS it may be an old table that holds rows
        for (const part of split(body, ',', at)) {
          const inTable = re('^(?:CONSTRAINT NAME )?(PRIMARY KEY|UNIQUE|FOREIGN KEY|CHECK|EXCLUDE|LIKE)\\b').exec(part.text);
          const columns = inTable ? columnsIn(inBrackets(part.text)) : [plain(re('^NAME').exec(part.text)?.[0])];
          if (/\bREFERENCES\b/i.test(part.text)) {
            foreignKeys.push({ table, columns, add: (t) => add('foreign-key-no-index', t, part.at) });
            lock(plain(re('\\bREFERENCES (NAME)').exec(part.text)[1]));
          }
          if (/\b(PRIMARY\s+KEY|UNIQUE)\b/i.test(part.text)) indexes.push({ table, columns });
        }
        if ((match = re('^\\s*PARTITION OF (NAME)').exec(match[4]))) lock(plain(match[1]));
      } else if (
        (match = re('^CREATE (?:UNIQUE )?INDEX (CONCURRENTLY )?(IF NOT EXISTS )?(?:NAME )?ON (?:ONLY )?(NAME)(.*)$').exec(sqlText))
      ) {
        const table = plain(match[3]),
          where = /\bWHERE\b(.*)$/is.exec(match[4])?.[1];
        const columns = columnsIn(inBrackets(match[4])),
          notNull = /^\s*\(?\s*("[^"]+"|\w+)\s+IS\s+NOT\s+NULL\s*\)?\s*$/i.exec(where ?? '')?.[1];
        if (!where || (notNull && columns.includes(plain(notNull)))) indexes.push({ table, columns });
        if (match[1] && match[2]) add('broken-index-kept', table);
        if (!match[1] && existing(table)) {
          add('index-blocks-writes', table);
          lock(table);
        }
      } else if (/^(DROP\s+INDEX|REINDEX)\b(?!.*\bCONCURRENTLY\b)/is.test(sqlText)) {
        add('index-drop-blocks', sqlText.replace(/\s+/g, ' ').slice(0, 60));
        lockedTable = 'the table of the index';
      } else if ((match = re('^DROP TABLE (?:IF EXISTS )?(NAME)').exec(sqlText))) {
        if (existing(plain(match[1]))) add('breaks-running-code', `DROP TABLE ${plain(match[1])}`);
        lock(plain(match[1]));
      } else if ((match = /^(VACUUM\s*(?:\([^)]*\bFULL\b[^)]*\)|FULL\b)|CLUSTER\b)/i.exec(sqlText))) {
        add('table-rewrite', match[1]);
        lockedTable = 'the table';
      } else if (
        (match = re(
          '^(?:TRUNCATE(?: TABLE)?|LOCK(?: TABLE)?|(?:CREATE|ALTER|DROP) (?:OR REPLACE )?(?:TRIGGER|POLICY)\\b.*? ON) (?:ONLY )?(NAME)',
        ).exec(sqlText))
      ) {
        lock(plain(match[1]));
      } else if ((match = re('(?:^|^WITH\\b.*\\) ?)(UPDATE|DELETE FROM) (?:ONLY )?(NAME)').exec(sqlText))) {
        const table = plain(match[2]);
        const small =
          /\bLIMIT\s+\S|\bFETCH\s+FIRST\b|\bBETWEEN\b|([\w".]+)\s*>=?\s*\S+\s+AND\s+\1\s*<|\bWHERE\s+(?:[\w"]+\s*\.\s*)?"?id"?\s*(=|IN\s*\((?!\s*SELECT))/is.test(
            sqlText,
          );
        if (existing(table) && (!small || (s.inDo && !s.commits && !/\bWHERE\s+(?:[\w"]+\s*\.\s*)?"?id"?\s*=\s*('|\d)/i.test(sqlText))))
          add('update-without-batches', table);
      } else if (s.inDo && /^EXECUTE\b/i.test(sqlText)) add('dynamic-sql', 'DO block');

      if ((match = re('^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(NAME)(?: ?\\*)? (.*)$').exec(sqlText))) {
        const table = plain(match[1]),
          isOld = existing(table);
        const actions = split(match[2], ',', s.at + sqlText.length - match[2].length);
        if (!actions.every((a) => /^VALIDATE\b|\bSET\s+STATISTICS\b|\bCONCURRENTLY\b/i.test(a.text))) lock(table);
        for (const action of actions) {
          const a = action.text,
            flag = (rule, subject = '') => isOld && add(rule, `${table}${subject ? ` ${subject}` : ''}`, action.at);
          const constraint = re('^ADD (?:CONSTRAINT (NAME) )?(PRIMARY KEY|UNIQUE|FOREIGN KEY|CHECK|EXCLUDE|NOT NULL)\\b(.*)$').exec(a);
          const column = !constraint && re('^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(NAME) (.*)$').exec(a);
          if (constraint) {
            const [, rawName, kind, rest] = constraint,
              type = kind.toUpperCase().replace(/\s+/g, ' ');
            const later = /\bNOT\s+VALID\b/i.test(rest),
              key = `${table}/${plain(rawName)}`;
            const nullCheck = type === 'CHECK' && /^\s*\(+\s*("[^"]+"|\w+)\s+IS\s+NOT\s+NULL\s*\)+/i.exec(rest)?.[1];
            if (/^(CHECK|FOREIGN KEY|NOT NULL)$/.test(type)) {
              if (!later && !/\bNOT\s+ENFORCED\b/i.test(rest)) flag('constraint-scans', plain(rawName) || type);
              if (later) {
                notValid.set(key, nullCheck && `${table}.${plain(nullCheck)}`);
                addedHere.add(key);
              } else if (nullCheck) neverNull.add(`${table}.${plain(nullCheck)}`);
            } else if (!/\bUSING\s+INDEX\b(?!\s+TABLESPACE)/i.test(rest)) {
              flag('constraint-builds-index', plain(rawName) || type);
              indexes.push({ table, columns: columnsIn(inBrackets(rest)) });
            }
            if (type === 'FOREIGN KEY')
              foreignKeys.push({ table, columns: columnsIn(inBrackets(rest)), add: (t) => add('foreign-key-no-index', t, action.at) });
          } else if (column) {
            const name = plain(column[1]),
              rest = column[2];
            const value =
              /\bDEFAULT\b(.*?)(?=\bNOT\s+NULL\b|\bNULL\b\s*$|\b(?:CHECK|REFERENCES|UNIQUE|PRIMARY|CONSTRAINT|GENERATED)\b|$)/is.exec(
                rest,
              )?.[1];
            const calls = [...(value ?? '').replace(/::\s*[\w ]+(\([\d, ]*\))?/g, '').matchAll(/([\w.]+)\s*\(/g)].map((m) =>
              m[1].toLowerCase().replace(/^(pg_catalog|public|extensions)\./, ''),
            );
            const ownNumber = /^(small|big)?serial\b/i.test(rest) || /\bAS\s+IDENTITY\b/i.test(rest);
            if (calls.some((f) => VOLATILE.test(f)) || ownNumber) flag('default-rewrites', name);
            else if (calls.some((f) => !FIXED.test(f))) flag('default-unknown-function', name);
            if (/\bGENERATED\b.*\bSTORED\b/is.test(rest)) flag('table-rewrite', name);
            if (/\bNOT\s+NULL\b/i.test(rest) && value == null && !ownNumber && !/\bGENERATED\b/i.test(rest)) flag('not-null-fails', name);
            if (/\bCHECK\s*\(/i.test(rest) || (value != null && /\bREFERENCES\b/i.test(rest))) flag('constraint-scans', name);
            if (/\b(UNIQUE|PRIMARY\s+KEY)\b/i.test(rest)) {
              flag('constraint-builds-index', name);
              indexes.push({ table, columns: [name] });
            }
            if (/\bREFERENCES\b/i.test(rest))
              foreignKeys.push({ table, columns: [name], add: (t) => add('foreign-key-no-index', t, action.at) });
          } else if ((match = re('^VALIDATE CONSTRAINT (NAME)').exec(a))) {
            const key = `${table}/${plain(match[1])}`;
            if (inTx && addedHere.has(key)) flag('validate-too-early', plain(match[1]));
            if (notValid.get(key)) neverNull.add(notValid.get(key));
          } else if ((match = re('^ALTER (?:COLUMN )?(NAME) (?:SET DATA )?TYPE\\b').exec(a))) flag('type-change', plain(match[1]));
          else if ((match = re('^ALTER (?:COLUMN )?(NAME) SET NOT NULL(?! NOT VALID)').exec(a))) {
            if (!neverNull.has(`${table}.${plain(match[1])}`)) flag('not-null-scans', plain(match[1]));
          } else if (/^(DROP\s+(?!CONSTRAINT\b|DEFAULT\b)|RENAME\s+(?!CONSTRAINT\b)|SET\s+SCHEMA\b)/i.test(a))
            flag('breaks-running-code', a.replace(/\s+/g, ' ').slice(0, 50));
          else if (/^SET\s+(LOGGED|UNLOGGED|TABLESPACE|ACCESS\s+METHOD)\b/i.test(a)) flag('table-rewrite', '');
        }
      }
      if ((match = re('^TRUNCATE (?:TABLE )?(?:ONLY )?(NAME)').exec(sqlText)) && existing(plain(match[1])))
        add('deletes-data', `TRUNCATE ${plain(match[1])}`);
      if (/^DROP\s+(SCHEMA|OWNED|DATABASE)\b|^DROP\s+(?!TABLE\b).*\bCASCADE$/is.test(sqlText.trim()))
        add('deletes-data', sqlText.replace(/\s+/g, ' ').slice(0, 60));
      if (
        (match = re(`^(DROP|ALTER) (${CODE_USES})\\b(?: IF EXISTS)? (NAME)(.*)$`).exec(sqlText)) &&
        (/^DROP$/i.test(match[1]) || /\bRENAME\b/i.test(match[4]))
      ) {
        const again = re(`^CREATE (?:OR REPLACE )?(?:${CODE_USES}) (?:IF NOT EXISTS )?(NAME)`);
        // DROP and CREATE of the same thing in one file is a new version of it, not a removal.
        if (!list.some((o) => o.at > s.at && plain(again.exec(o.text)?.[1]) === plain(match[3])))
          add('breaks-running-code', sqlText.replace(/\s+/g, ' ').slice(0, 60));
      }
      if (/^REFRESH\s+MATERIALIZED\s+VIEW\s+(?!CONCURRENTLY\b)/i.test(sqlText))
        add('refresh-blocks-reads', sqlText.replace(/\s+/g, ' ').slice(0, 60));
      if (lockedTable && !sessionTimeout && !localTimeout && !timeoutAsked) {
        timeoutAsked = true;
        add('no-lock-timeout', lockedTable);
      }
    }
  }
  // An index may come in a later statement or file, so foreign keys are judged at the end.
  const reported = new Set();
  for (const fk of foreignKeys) {
    const key = `${fk.table}(${fk.columns.join(', ')})`;
    if (reported.has(key)) continue; // the same key dropped and added again
    reported.add(key);
    if (!indexes.some((i) => i.table === fk.table && fk.columns.every((c) => i.columns.slice(0, fk.columns.length).includes(c))))
      fk.add(key);
  }
  const order = files.map((f) => f.name);
  findings.sort((a, b) => order.indexOf(a.file) - order.indexOf(b.file) || a.line - b.line);
  return { statements, findings: findings.map((f) => ({ ...f, why: RULES[f.rule][0], fix: RULES[f.rule][1] })) };
}

const sqlFiles = (target) =>
  fs.statSync(target).isDirectory()
    ? fs
        .readdirSync(target, { recursive: true })
        .filter((f) => /\.sql$/i.test(f) && !/(^|[\\/._-])down\.sql$/i.test(f)) // undo files do not run on a deploy
        .sort()
        .map((f) => path.join(target, f))
    : [target];

runMain(
  import.meta.url,
  USAGE,
  { wrapped: { type: 'boolean' }, 'timeout-outside': { type: 'boolean' }, json: { type: 'boolean' } },
  (values, targets) => {
    if (!targets.length) throw usageError('give at least one .sql file or folder');
    const files = targets.flatMap(sqlFiles).map((name) => ({ name, sql: readText(name) }));
    if (!files.length) throw new Error('no .sql files found');
    const { statements, findings } = checkFiles(files, { wrapped: values.wrapped, timeoutOutside: values['timeout-outside'] });
    const open = findings.filter((f) => !f.accepted);
    if (values.json) print(JSON.stringify({ tool: 'migration-check', files: files.length, statements, findings }, null, 1));
    else {
      const explained = new Set();
      for (const f of open) {
        print(`check  ${f.file}:${f.line}  ${f.rule}  ${f.subject}`);
        if (!explained.has(f.rule)) print(`         ${f.why}\n         -> ${f.fix}`);
        explained.add(f.rule);
      }
      for (const { name } of files) if (!open.some((f) => f.file === name)) print(`clear  ${name}`);
      const accepted = findings.length - open.length;
      print(
        `\n${statements} statements in ${files.length} files: ${open.length} to check${accepted ? `, ${accepted} accepted by comment` : ''}. Text rules only: table sizes and the types of old columns are not known.`,
      );
    }
    return open.length ? 1 : 0;
  },
);
