export function identify(value) {
  try {
    const raw = value.trim();
    if (!raw || raw.length > 2048) return null;
    const url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : 'https://' + raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;

    const host = url.hostname;
    const path = url.pathname.split('/').filter(Boolean);
    const youtube = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'];
    if (host === 'youtu.be' || youtube.includes(host)) {
      const id = host === 'youtu.be' ? path[0] : path[0] === 'watch' ? url.searchParams.get('v') :
        ['shorts', 'live', 'embed'].includes(path[0]) ? path[1] : null;
      if (/^[\w-]{11}$/.test(id ?? '')) return { platform: 'youtube', url: 'https://www.youtube.com/watch?v=' + id };
    }
    if (['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(host) &&
      ['p', 'reel', 'reels', 'tv'].includes(path[0]) && /^[\w-]{3,64}$/.test(path[1] ?? '')) {
      return { platform: 'instagram', url: 'https://www.instagram.com/' + (path[0] === 'reels' ? 'reel' : path[0]) + '/' + path[1] + '/' };
    }
    if (['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(host)) {
      const post = url.pathname.match(/^\/(?:[\w]+\/status(?:es)?|i\/web\/status)\/(\d+)(?:\/video\/\d+)?\/?$/);
      if (post) return { platform: 'x', url: 'https://twitter.com/i/web/status/' + post[1] };
    }
    if (['www.tiktok.com', 'tiktok.com', 'm.tiktok.com'].includes(host) &&
        /^\/@[\w.-]+\/video\/\d+\/?$/.test(url.pathname)) {
      return { platform: 'tiktok', url: 'https://www.tiktok.com' + url.pathname };
    }
    if ((['vm.tiktok.com', 'vt.tiktok.com'].includes(host) && /^\/[a-z\d]+\/?$/i.test(url.pathname)) ||
        (['www.tiktok.com', 'tiktok.com'].includes(host) && /^\/t\/[a-z\d]+\/?$/i.test(url.pathname))) {
      return { platform: 'tiktok', url: url.origin + url.pathname };
    }
    if (host === 'spotify.link' && path.length === 1 && /^[a-z\d]{6,32}$/i.test(path[0])) {
      return { platform: 'spotify', url: 'https://spotify.link/' + path[0] };
    }
    if (host === 'open.spotify.com') {
      const [kind, id] = /^intl-[a-z-]+$/.test(path[0] ?? '') ? path.slice(1) : path;
      if (['track', 'episode', 'album', 'playlist', 'show', 'artist'].includes(kind) && /^[a-z\d]{22}$/i.test(id ?? '')) {
        return { platform: 'spotify', url: 'https://open.spotify.com/' + kind + '/' + id };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export const qualities = { mp3: [320, 192, 128], mp4: [1080, 720, 480, 360] };
