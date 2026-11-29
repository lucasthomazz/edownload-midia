import { execute } from './process.mjs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { identify } from './dist/media.mjs';

const python = process.env.SPOTDL_PYTHON ?? fileURLToPath(new URL('./.runtime/spotdl/bin/python', import.meta.url));
const launcher = fileURLToPath(new URL('./spotdl-ram.py', import.meta.url));
const catalogSearch = fileURLToPath(new URL('./spotify-search.py', import.meta.url));
const common = ['--threads', '1', '--no-cache', '--simple-tui', '--log-level', 'ERROR'];

export async function searchMusicCatalog(query, signal) {
  const { stdout } = await execute(python, [catalogSearch, query], { signal, timeout: 5000, maxBuffer: 64 * 1024 });
  return JSON.parse(stdout);
}

export async function lookupWithSpotdl(trackId, signal) {
  const directory = await mkdtemp(join(tmpdir(), 'onda-spotdl-'));
  try {
    const metadata = join(directory, 'track.spotdl');
    await execute(python, [launcher,
      'save', 'https://open.spotify.com/track/' + trackId,
      '--preload', '--save-file', metadata, '--audio', 'youtube-music', 'youtube',
      ...common, '--lyrics'
    ], { timeout: 23_000, signal, maxBuffer: 128 * 1024, cwd: directory, env: { ...process.env, TMPDIR: directory } });
    const [song] = JSON.parse(await readFile(metadata, 'utf8'));
    if (!song || song.song_id !== trackId || !song.name || !song.artist) return null;
    const source = identify(song.download_url ?? '');
    if (source?.platform !== 'youtube') return null;
    return { trackId, title: song.name, artist: song.artists?.join(', ') || song.artist, url: source.url, song };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function downloadWithSpotdl(match, quality, directory, signal) {
  const metadata = join(directory, 'track.spotdl');
  await writeFile(metadata, JSON.stringify([match.song]));
  const file = join(directory, 'onda.mp3');
  await execute(python, [launcher,
    'download', metadata, '--format', 'mp3', '--bitrate', quality ? quality + 'k' : 'auto',
    '--output', join(directory, 'onda.{output-ext}'),
    '--yt-dlp-args', '--js-runtimes node --no-cache-dir --max-filesize 64M --retries 1 --socket-timeout 15',
    ...common, '--lyrics'
  ], { timeout: 65_000, signal, maxBuffer: 128 * 1024, cwd: directory, env: { ...process.env, TMPDIR: directory } });
  await stat(file);
  return file;
}
