// A private PostgreSQL server for the tests: own folder, own free port, own superuser. It never connects to another server.
// PG_TEST_DIR chooses the folder it is made in (default: the temporary folder of the system).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const call = (command, args, options) => spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options });

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Returns { reason } when PostgreSQL is not installed, else the running server. */
export async function startPostgres() {
  for (const tool of ['initdb', 'pg_ctl', 'psql'])
    if (call(tool, ['--version']).status !== 0) return { reason: `PostgreSQL is not installed (${tool} is not on the PATH)` };
  if (process.getuid?.() === 0) return { reason: 'PostgreSQL refuses to run as root' };
  const dir = fs.mkdtempSync(path.join(process.env.PG_TEST_DIR ?? os.tmpdir(), 'pg-test-')),
    data = path.join(dir, 'data'),
    port = await freePort();
  const stop = () => {
    call('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  };
  process.once('exit', stop); // also when a test file fails halfway
  const made = call('initdb', ['-D', data, '-U', 'tester', '-A', 'trust', '-E', 'UTF8', '--no-locale']);
  if (made.status !== 0) throw new Error(made.stderr);
  const preload = fs.existsSync(
    path.join(
      call('pg_config', ['--pkglibdir']).stdout?.trim() ?? '',
      process.platform === 'win32'
        ? 'pg_stat_statements.dll'
        : process.platform === 'darwin'
          ? 'pg_stat_statements.dylib'
          : 'pg_stat_statements.so',
    ),
  );
  fs.appendFileSync(
    path.join(data, 'postgresql.conf'),
    `\nport = ${port}\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = ''\nfsync = off\nautovacuum = off\njit = off\n${preload ? "shared_preload_libraries = 'pg_stat_statements'\n" : ''}`,
  );
  // macOS: the server does not start in a shell without a locale, such as SSH.
  const locale = { ...process.env, LC_ALL: process.env.LC_ALL || 'C' };
  const started = call('pg_ctl', ['-D', data, '-l', path.join(dir, 'log.txt'), '-w', 'start'], { stdio: 'ignore', env: locale });
  if (started.status !== 0) throw new Error(`pg_ctl start failed: ${fs.readFileSync(path.join(dir, 'log.txt'), 'utf8')}`);

  // Settings of the person who runs the tests must not lead to another server.
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^PG/i.test(name))),
    PGHOST: '127.0.0.1',
    PGPORT: String(port),
    PGUSER: 'tester',
    PGCONNECT_TIMEOUT: '10',
  };
  const psql = (db, args, options = {}) =>
    call('psql', ['-X', '-d', db, ...args], { env: { ...env, ...options.env }, input: options.input, maxBuffer: 1e8 });
  return {
    preload,
    stop: () => {
      process.removeListener('exit', stop);
      stop();
    },
    psql,
    /** Runs SQL, each statement on its own, and returns the plain output. */
    sql(db, text) {
      const r = psql(db, ['-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { input: text });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    },
    /** A session that stays open: write SQL to it, `close` ends it. */
    session(db) {
      const child = spawn('psql', ['-X', '-q', '-d', db], { env, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      return {
        write: (text) => child.stdin.write(`${text}\n`),
        close: () =>
          new Promise((resolve) => {
            child.once('exit', resolve);
            child.stdin.end();
          }),
      };
    },
  };
}
