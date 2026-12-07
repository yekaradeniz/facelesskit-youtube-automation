// Stock video from Pexels: search by the item's own terms, pick a file close to
// the output size, download it.
import { writeFileSync } from 'node:fs';
import { request } from './http.mjs';

const SEARCH = 'https://api.pexels.com/videos/search';
const MIN_SECONDS = 5;

// A Pexels video page address describes the clip. A clip whose address holds
// one of these words is skipped, whatever the search term was.
export const BLOCKED_WORDS = [
  'sensual', 'seductive', 'sexy', 'erotic', 'sexual', 'lingerie', 'bikini', 'underwear',
  'nude', 'naked', 'topless', 'boudoir', 'striptease', 'swimsuit', 'swimwear',
];

export function isClean(video, extraWords = []) {
  const address = String(video.url ?? '').toLowerCase();
  return ![...BLOCKED_WORDS, ...extraWords.map((w) => w.toLowerCase())].some((w) => address.includes(w));
}

/** The smallest file that still fills the frame. A 4K file costs minutes and adds nothing. */
export function pickFile(video, orientation) {
  const files = (video.video_files ?? []).filter((f) => f.link && f.width && f.height && (!f.file_type || f.file_type === 'video/mp4'));
  if (orientation === 'landscape') {
    const wide = files.filter((f) => f.width > f.height);
    const full = wide.filter((f) => f.width >= 1920).sort((a, b) => a.width - b.width);
    return full[0] ?? wide.filter((f) => f.width >= 1280).sort((a, b) => b.width - a.width)[0] ?? null;
  }
  const tall = files.filter((f) => f.height > f.width);
  const full = tall.filter((f) => f.height >= 1920).sort((a, b) => a.height - b.height);
  return full[0] ?? tall.filter((f) => f.height >= 1280).sort((a, b) => b.height - a.height)[0] ?? null;
}

/**
 * Candidates in turn order: the first hit of every query, then the second hits.
 * One query cannot fill the whole video this way.
 * @returns {Promise<Array<{id: string, url: string, duration: number, query: string}>>}
 */
export async function findClips({ queries, apiKey, orientation, used = new Set(), blockedWords = [], fetchFn, sleep }) {
  if (!apiKey) throw new Error('PEXELS_API_KEY is not set');
  const groups = [];
  const seen = new Set();
  for (const query of [...new Set(queries)]) {
    const url = new URL(SEARCH);
    url.searchParams.set('query', query);
    url.searchParams.set('orientation', orientation);
    url.searchParams.set('per_page', '15');
    const res = await request(fetchFn, url.toString(), { headers: { Authorization: apiKey } }, { label: `Pexels search "${query}"`, sleep });
    const data = await res.json();
    const group = [];
    for (const video of data.videos ?? []) {
      const id = `pexels-${video.id}`;
      if (seen.has(id) || used.has(id)) continue;
      if (!(video.duration >= MIN_SECONDS) || !isClean(video, blockedWords)) continue;
      const file = pickFile(video, orientation);
      if (!file) continue;
      seen.add(id);
      group.push({ id, url: file.link, duration: video.duration, query });
    }
    groups.push(group);
  }
  const out = [];
  for (let i = 0; groups.some((g) => i < g.length); i++) {
    for (const g of groups) if (i < g.length) out.push(g[i]);
  }
  return out;
}

export async function download(url, dest, { fetchFn, sleep }) {
  const res = await request(fetchFn, url, {}, { label: 'clip download', sleep });
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}
