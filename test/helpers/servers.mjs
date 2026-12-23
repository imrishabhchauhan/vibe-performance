// Test server with exact, known delays. Runs in its own process, so the client's work does not disturb it.
import { fork } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);

/** Starts a server. Every path answers after `delay` ms (busy wait: timers are off by up to 16 ms on Windows). */
export async function delayServer(config) {
  const child = fork(self, ['--serve', JSON.stringify(config)], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const port = await new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
  });
  return {
    url: `http://127.0.0.1:${port}/`,
    stop: () =>
      new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill();
      }),
  };
}

/** An in-process server for a request handler. */
export async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    stop: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

if (process.argv[1] === self && process.argv[2] === '--serve') {
  const { delay = 0, noise = 0, status = 200, body = 'hello world', firstDelay = 0, close = false } = JSON.parse(process.argv[3]);
  let calls = 0;
  const server = http.createServer((req, res) => {
    const until = performance.now() + (calls++ === 0 ? firstDelay : 0) + delay * (1 + noise * (Math.random() - 0.5));
    while (performance.now() < until);
    res.writeHead(status, close ? { connection: 'close' } : {});
    res.end(body);
  });
  server.keepAliveTimeout = 60_000;
  server.listen(0, '127.0.0.1', () => process.send(server.address().port));
  process.on('disconnect', () => process.exit());
}
