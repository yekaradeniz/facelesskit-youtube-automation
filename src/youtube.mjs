// YouTube: one-time sign-in, upload, thumbnail. Asks Google for one permission
// only: upload videos to the channel you pick.
import { openAsBlob, statSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { request } from './http.mjs';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const THUMB_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
export const SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
export const TOKEN_FILE = 'facelesskit_token.json';

export function loadCredentials(env, tokenPath) {
  const missing = ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`${missing.join(' and ')} not set`);
  let refreshToken = env.YOUTUBE_REFRESH_TOKEN;
  if (!refreshToken && existsSync(tokenPath)) {
    try { refreshToken = JSON.parse(readFileSync(tokenPath, 'utf-8')).refresh_token; } catch {}
  }
  if (!refreshToken) throw new Error(`No YouTube sign-in found. Run "node facelesskit.mjs auth" or set YOUTUBE_REFRESH_TOKEN.`);
  return { clientId: env.YOUTUBE_CLIENT_ID, clientSecret: env.YOUTUBE_CLIENT_SECRET, refreshToken };
}

export async function accessToken(creds, { fetchFn, sleep }) {
  let res;
  try {
    res = await request(fetchFn, TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: creds.clientId, client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken, grant_type: 'refresh_token',
      }).toString(),
    }, { label: 'Google token', sleep });
  } catch (e) {
    if (/invalid_grant/.test(e.message)) {
      throw new Error('Google refused the refresh token: it expired or was revoked. Run "node facelesskit.mjs auth" again.');
    }
    throw e;
  }
  const data = await res.json();
  if (!data.access_token) throw new Error('Google sent no access token');
  return data.access_token;
}

/** YouTube refuses a tag list longer than 500 characters in total. */
export function fitTags(tags) {
  const out = [];
  let used = 0;
  for (const tag of [...new Set(tags.map((t) => t.trim()).filter(Boolean))]) {
    const cost = tag.length + (tag.includes(' ') ? 2 : 0) + 1;
    if (used + cost > 480) break;
    out.push(tag);
    used += cost;
  }
  return out;
}

const stamp = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/**
 * YouTube shows chapters only with 3 or more marks, the first at 0:00, each at
 * least 10 seconds apart. The title card is a few seconds long, so the first
 * item's chapter starts at 0:00 and covers it.
 */
export function chapterLines(starts, titles) {
  const marks = [0, ...starts.slice(1).map(Math.floor)];
  if (marks.length < 3) return [];
  for (let i = 1; i < marks.length; i++) if (marks[i] - marks[i - 1] < 10) return [];
  return marks.map((m, i) => `${stamp(m)} ${titles[i]}`);
}

export function videoMeta({ title, body, chapters = [], tags = [], channel }) {
  const description = [body, chapters.join('\n'), channel.descriptionFooter].map((s) => String(s ?? '').trim()).filter(Boolean).join('\n\n');
  return {
    snippet: {
      title: title.slice(0, 100),
      description: description.slice(0, 4900),
      tags: fitTags([...channel.tags, ...tags]),
      categoryId: channel.categoryId,
      defaultLanguage: channel.language,
      defaultAudioLanguage: channel.language,
    },
    status: { privacyStatus: channel.privacy, selfDeclaredMadeForKids: channel.madeForKids },
  };
}

/**
 * The file is sent once and never resent. If the send breaks half way, nobody
 * can tell from here whether YouTube kept the video, so the error is marked
 * `unconfirmed` and the caller blocks a second upload on the same day.
 */
export async function uploadVideo({ path, meta, token, fetchFn, sleep }) {
  const size = statSync(path).size;
  const start = await request(fetchFn, UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(size),
    },
    body: JSON.stringify(meta),
  }, { label: 'YouTube upload start', sleep });
  const uri = start.headers.get('location');
  if (!uri) throw new Error('YouTube gave no upload address');
  let res;
  try {
    res = await request(fetchFn, uri, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: await openAsBlob(path) },
      { label: 'YouTube upload', retries: 0 });
  } catch (e) {
    if (/network error|failed \(5\d\d\)/.test(e.message)) e.unconfirmed = true;
    throw e;
  }
  const data = await res.json();
  if (!data.id) {
    const e = new Error('YouTube answered without a video id');
    e.unconfirmed = true;
    throw e;
  }
  return { videoId: data.id, privacy: data.status?.privacyStatus ?? null };
}

export async function setThumbnail({ videoId, path, token, fetchFn, sleep }) {
  await request(fetchFn, `${THUMB_URL}?videoId=${encodeURIComponent(videoId)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg' },
    body: readFileSync(path),
  }, { label: 'YouTube thumbnail', sleep });
}

export function consentUrl({ clientId, redirect, state, challenge }) {
  const url = new URL(AUTH_URL);
  const params = {
    client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256',
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * Opens Google's consent page, waits for the answer on this machine only
 * (127.0.0.1), and saves the refresh token to a file that only the owner can
 * read. Nothing secret is printed.
 */
export async function auth({ clientId, clientSecret, tokenPath, fetchFn, openBrowser, log, sleep, timeoutMs = 300000 }) {
  if (!clientId || !clientSecret) throw new Error('YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET must be set before "auth"');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('hex');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const redirect = `http://127.0.0.1:${server.address().port}`;
  let timer;
  try {
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('No answer from the browser in 5 minutes.')), timeoutMs);
      server.on('request', (req, res) => {
        const q = new URL(req.url, redirect).searchParams;
        if (!q.has('code') && !q.has('error')) { res.writeHead(404).end(); return; }
        const ok = q.get('state') === state && q.has('code');
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
        res.end(ok ? 'Done. You can close this tab.' : 'Sign-in failed. Go back to the terminal.');
        if (q.get('state') !== state) reject(new Error('The answer did not belong to this sign-in (state mismatch).'));
        else if (q.has('error')) reject(new Error(`Google refused the sign-in: ${q.get('error')}`));
        else resolve(q.get('code'));
      });
      const url = consentUrl({ clientId, redirect, state, challenge });
      log('Opening Google in your browser. If nothing opens, open this address yourself:');
      log(url);
      openBrowser(url);
    });
    const res = await request(fetchFn, TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: clientId, client_secret: clientSecret,
        redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier,
      }).toString(),
    }, { label: 'Google token', sleep });
    const data = await res.json();
    if (!data.refresh_token) {
      throw new Error('Google sent no refresh token. Remove this app at myaccount.google.com/permissions, then run auth again.');
    }
    writeFileSync(tokenPath, JSON.stringify({ refresh_token: data.refresh_token }) + '\n', { mode: 0o600 });
    chmodSync(tokenPath, 0o600);
    log(`Signed in. The token is saved to ${tokenPath} (readable only by you).`);
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections?.();
  }
}
