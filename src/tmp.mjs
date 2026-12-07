// The only place in this tool that creates a temp folder.
// Every folder made here is removed when the run ends, when the process exits,
// and on a handled signal. A run killed with SIGKILL cannot clean up, so each
// start also sweeps this tool's own folders that are older than one hour.
import { mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const PREFIX = 'facelesskit-run-';
const STALE_MS = 60 * 60 * 1000;
const live = new Set();
let hooked = false;

function removeAll() {
  for (const dir of live) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  live.clear();
}

function hook() {
  if (hooked) return;
  hooked = true;
  process.on('exit', removeAll);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => { removeAll(); process.exit(1); });
  }
}

/** Removes this tool's own temp folders older than one hour. Returns how many. */
export function sweepStale(now = Date.now()) {
  let removed = 0;
  let names = [];
  try { names = readdirSync(tmpdir()); } catch { return 0; }
  for (const name of names) {
    if (!name.startsWith(PREFIX)) continue;
    const full = join(tmpdir(), name);
    try {
      const info = statSync(full);
      if (!info.isDirectory() || now - info.mtimeMs < STALE_MS) continue;
      rmSync(full, { recursive: true, force: true });
      removed++;
    } catch {}
  }
  return removed;
}

export function makeTemp() {
  hook();
  sweepStale();
  const dir = mkdtempSync(join(tmpdir(), PREFIX));
  live.add(dir);
  return dir;
}

export function removeTemp(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
  live.delete(dir);
}
