// state.json remembers what was posted. It is the reason a second run on the
// same day uploads nothing, and the reason no item is posted twice.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const CLIP_MEMORY = 300;
const lane = () => ({ posted: [], last: null, attempt: null });

export function loadState(path) {
  let raw = {};
  if (existsSync(path)) {
    try { raw = JSON.parse(readFileSync(path, 'utf-8')); } catch (e) { throw new Error(`state.json is not valid JSON: ${e.message}`); }
  }
  return {
    short: { ...lane(), ...(raw.short ?? {}) },
    long: { ...lane(), ...(raw.long ?? {}) },
    usedClips: Array.isArray(raw.usedClips) ? raw.usedClips : [],
  };
}

export function saveState(path, state) {
  writeFileSync(path, JSON.stringify(state, null, 2) + '\n');
}

/** A reason to upload nothing today, or null. */
export function blockedToday(state, format, today) {
  const { last, attempt } = state[format];
  if (last?.date === today) return `A ${format} video was already posted today (${last.id}). Nothing to do.`;
  if (attempt?.date === today) {
    return `An upload of "${attempt.id}" started today and its result is unknown. Check the channel, then run again with --force.`;
  }
  return null;
}

export function nextItem(content, state, format, id) {
  if (id) {
    const item = content.find((c) => c.id === id);
    if (!item) throw new Error(`No ${format} item with id "${id}"`);
    return item;
  }
  const posted = new Set(state[format].posted);
  return content.find((c) => !posted.has(c.id)) ?? null;
}

export function recordAttempt(state, format, { today, id }) {
  state[format].attempt = { date: today, id };
}

export function recordPost(state, format, { today, id, videoId, url }) {
  const s = state[format];
  if (!s.posted.includes(id)) s.posted.push(id);
  s.last = { date: today, id, videoId, url };
  s.attempt = null;
}

export function rememberClips(state, ids) {
  state.usedClips = [...state.usedClips, ...ids].slice(-CLIP_MEMORY);
}
