import { execFileSync } from 'node:child_process';

// Keep process invocation and stdio capture behind the Herdr CLI adapter.
// Callers pass argv arrays so user input never becomes shell syntax.
export function runHerdrCli(args, options = {}) {
  return execFileSync('herdr', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
}
