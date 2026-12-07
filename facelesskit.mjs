#!/usr/bin/env node
// facelesskit: a YouTube channel that posts by itself.
// One Short a day and one long video a week, from two JSON files.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { run } from './src/run.mjs';
import { auth, TOKEN_FILE } from './src/youtube.mjs';
import { ffmpegRunner } from './src/render.mjs';

const USAGE = `usage:
  node facelesskit.mjs auth                 sign in to YouTube once
  node facelesskit.mjs short [options]      make and post the next Short
  node facelesskit.mjs long  [options]      make and post the next long video

options:
  --dry-run      show what would happen. No voice is bought, nothing is uploaded.
  --no-upload    make the video and keep it in out/. Voice is bought.
  --force        post even if a video of this format went out today
  --id ID        use this item instead of the next one
  --dir PATH     the folder with channel.json (default: the current folder)`;

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, dryRun: false, upload: true, force: false, id: null, root: '.' };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--no-upload') opts.upload = false;
    else if (a === '--force') opts.force = true;
    else if (a === '--id' || a === '--dir') {
      const value = rest[++i];
      if (!value) throw new Error(`${a} needs a value`);
      if (a === '--id') opts.id = value; else opts.root = value;
    } else throw new Error(`unknown option: ${a}`);
  }
  if (!['auth', 'short', 'long'].includes(command)) throw new Error(command ? `unknown command: ${command}` : 'no command given');
  opts.root = resolve(opts.root);
  return opts;
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {}
}

export async function main(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const log = deps.log ?? console.log;
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    log(`error: ${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (env.FACELESSKIT_DRY_RUN === '1') opts.dryRun = true;
  const fetchFn = deps.fetchFn ?? fetch;
  try {
    if (opts.command === 'auth') {
      await auth({
        clientId: env.YOUTUBE_CLIENT_ID, clientSecret: env.YOUTUBE_CLIENT_SECRET,
        tokenPath: join(opts.root, TOKEN_FILE), fetchFn, log, openBrowser: deps.openBrowser ?? openBrowser,
      });
    } else {
      await run(opts.command, opts, {
        fetchFn, env, log,
        ffmpeg: deps.ffmpeg ?? ffmpegRunner(env.FFMPEG_PATH || 'ffmpeg'),
        today: deps.today ?? new Date().toISOString().slice(0, 10),
        sleep: deps.sleep,
      });
    }
    return 0;
  } catch (e) {
    log(`error: ${e.message}`);
    return 1;
  }
}

const invoked = process.argv[1] ? realpathSync(process.argv[1]) : '';
if (invoked === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
