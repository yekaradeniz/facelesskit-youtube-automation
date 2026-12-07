// Text to speech with ElevenLabs. Returns the audio file and the time of each
// character, which the captions use to follow the voice word by word.
// Each text is paid for once: the result is cached by text, voice, model and speed.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { request } from './http.mjs';

const API = 'https://api.elevenlabs.io/v1/text-to-speech';

export function cacheKey(text, voice) {
  return createHash('sha1').update([text, voice.id, voice.model, voice.speed].join('|')).digest('hex').slice(0, 16);
}

function durationOf(alignment) {
  const ends = alignment.character_end_times_seconds;
  return ends[ends.length - 1] + 0.1;
}

/**
 * @returns {Promise<{path: string, alignment: object, duration: number, cached: boolean}>}
 */
export async function speak({ text, voice, apiKey, cacheDir, fetchFn, sleep }) {
  if (!text || !text.trim()) throw new Error('speak: the text is empty');
  mkdirSync(cacheDir, { recursive: true });
  const key = cacheKey(text, voice);
  const path = join(cacheDir, `${key}.mp3`);
  const alignPath = join(cacheDir, `${key}.json`);
  if (existsSync(path) && existsSync(alignPath)) {
    const alignment = JSON.parse(readFileSync(alignPath, 'utf-8'));
    return { path, alignment, duration: durationOf(alignment), cached: true };
  }
  if (!apiKey) throw new Error('ELEVENLABS_API_KEY is not set');
  const res = await request(fetchFn, `${API}/${encodeURIComponent(voice.id)}/with-timestamps`, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      text,
      model_id: voice.model,
      voice_settings: { stability: 0.5, similarity_boost: 0.95, style: 0, use_speaker_boost: true, speed: voice.speed },
    }),
  }, { label: 'ElevenLabs', sleep });
  const data = await res.json();
  const alignment = data.alignment;
  const sizes = [alignment?.characters, alignment?.character_start_times_seconds, alignment?.character_end_times_seconds].map((a) => a?.length);
  if (!data.audio_base64 || !sizes[0] || sizes[0] !== sizes[1] || sizes[0] !== sizes[2]) {
    throw new Error('ElevenLabs returned no audio or no character timing');
  }
  writeFileSync(path, Buffer.from(data.audio_base64, 'base64'));
  writeFileSync(alignPath, JSON.stringify(alignment));
  return { path, alignment, duration: durationOf(alignment), cached: false };
}
