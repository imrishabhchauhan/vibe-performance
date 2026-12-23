// Runs a script of the skill the way a user does and returns its exit code and output.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const scripts = fileURLToPath(new URL('../../skills/vibe-performance/scripts/', import.meta.url));

export function run(script, args = [], { env = {}, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(scripts, script), ...args], { env: { ...process.env, ...env } });
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ code, stdout, stderr, all: stdout + stderr }));
    child.stdin.end(input);
  });
}
