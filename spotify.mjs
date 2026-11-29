import { identify } from './dist/media.mjs';

const officialLabel = /\s*\((?:official (?:music )?(?:audio|video)|audio oficial|vídeo oficial)\)\s*$/i;

function matchKey(value) {
  return value.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export async function resolveSpotifyTrack(url, signal) {
  let target = new URL(url);
  if (target.hostname === 'spotify.link') {
    const response = await fetch(target, { signal, redirect: 'manual' });
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location || response.status < 300 || response.status >= 400) return null;
    target = new URL(location, target);
  }

  const media = identify(target.href);
  if (media?.platform !== 'spotify') return null;
  return media.url.match(/^https:\/\/open\.spotify\.com\/track\/([a-z\d]{22})$/i)?.[1] ?? null;
}

async function spotifyTrack(trackId, signal) {
  const response = await fetch('https://open.spotify.com/embed/track/' + trackId, {
    signal, redirect: 'error'
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Spotify returned ' + response.status);

  const html = await response.text();
  const data = html.match(/<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!data) throw new Error('Spotify embed metadata unavailable');
  const track = JSON.parse(data).props?.pageProps?.state?.data?.entity;
  if (track?.type !== 'track' || track.id !== trackId) return null;

  const title = track.name || track.title;
  const artists = track.artists?.map(artist => artist.name).filter(Boolean) ?? [];
  if (!title || artists.length === 0 || !(track.duration > 0)) return null;
  const images = (track.visualIdentity?.image ?? []).slice().sort((a, b) => (b.maxWidth ?? 0) - (a.maxWidth ?? 0));
  const image = images.map(({ url }) => typeof url === 'string' ? URL.parse(url) : null).find(url =>
    url?.protocol === 'https:' && (url.hostname === 'i.scdn.co' || /^image-cdn-[a-z]+\.spotifycdn\.com$/.test(url.hostname)) &&
    /^\/image\/[a-f0-9]{32,64}$/i.test(url.pathname));
  return { trackId, title, artists, artist: artists.join(', '),
    duration: track.duration / 1000, cover: image ? 'https://i.scdn.co' + image.pathname : undefined };
}

export async function findCatalogTrack(trackId, search, signal) {
  const track = await spotifyTrack(trackId, signal);
  if (!track) return null;
  const required = track.artists.map(matchKey);
  const entries = await search(track.artists[0] + ' ' + track.title, signal);
  const match = entries.filter(entry => {
    if (!/^[\w-]{11}$/.test(entry.id ?? '') || typeof entry.title !== 'string' ||
        matchKey(entry.title) !== matchKey(track.title) || !(entry.duration > 0) ||
        !(Math.abs(entry.duration - track.duration) <= 3)) return false;
    const credited = entry.artists.filter(name => typeof name === 'string').map(matchKey);
    return required.every(artist => credited.includes(artist));
  }).sort((a, b) => Math.abs(a.duration - track.duration) - Math.abs(b.duration - track.duration))[0];
  if (!match) return null;
  return { trackId, title: track.title, artist: track.artist, cover: track.cover,
    url: 'https://www.youtube.com/watch?v=' + match.id };
}

export async function findSpotifyTrack(trackId, search, signal) {
  const track = await spotifyTrack(trackId, signal);
  if (!track) return null;
  const { title, artists } = track;
  const primaryArtist = matchKey(artists[0]);
  const trackTitle = matchKey(title);
  const allowedChannels = new Set(['', 'topic', 'vevo', 'music', 'official'].map(suffix => primaryArtist + suffix));
  const allowedTitles = new Set([trackTitle, primaryArtist + trackTitle, matchKey(artists.join(' ')) + trackTitle]);
  const expectedSeconds = track.duration;
  const durationTolerance = Math.min(15, Math.max(5, expectedSeconds * .04));

  const baseTitle = matchKey(title.split(/\s+[-–—]\s+/, 1)[0]);
  const versionLabel = /\b(?:live|ao vivo|cover|remix|karaoke|sped up|slowed|ac[uú]stico)\b/i;
  const matchesTitle = entry => {
    const label = (entry.title || '').replace(officialLabel, '');
    if (allowedTitles.has(matchKey(label))) return true;

    // A Spotify title may include a release subtitle, while the artist's
    // upload uses just the track title with production credits.
    const segments = label.split(/\s+[-–—]\s+/);
    return baseTitle !== trackTitle && matchKey(segments[0]) === baseTitle &&
      matchKey(segments[1] || '').startsWith(primaryArtist) &&
      !versionLabel.test(label) && Math.abs(entry.duration - expectedSeconds) <= 3;
  };
  const chooseMatch = entries => entries.filter(entry => {
    if (!entry || !/^[\w-]{11}$/.test(entry.id) || !(Math.abs(entry.duration - expectedSeconds) <= durationTolerance)) {
      return false;
    }
    if (allowedChannels.has(matchKey(entry.channel || entry.uploader || ''))) return matchesTitle(entry);

    // Some artists use a label's verified channel. Require the full credit and a close runtime.
    const label = (entry.title || '').replace(officialLabel, '');
    return entry.channel_is_verified === true && matchKey(label) === primaryArtist + trackTitle &&
      Math.abs(entry.duration - expectedSeconds) <= 3 && !versionLabel.test(label);
  }).sort((first, second) =>
    Math.abs(first.duration - expectedSeconds) - Math.abs(second.duration - expectedSeconds))[0];

  const query = artists[0] + ' ' + title;
  let match = chooseMatch(await search(query + ' official audio'));
  if (!match) match = chooseMatch(await search(query));
  if (!match) return null;
  return { trackId, title, cover: track.cover, artist: track.artist, url: 'https://www.youtube.com/watch?v=' + match.id };
}
