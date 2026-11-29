import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { execute } from './process.mjs';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { identify, qualities } from './dist/media.mjs';
import { findCatalogTrack, findSpotifyTrack, resolveSpotifyTrack } from './spotify.mjs';
import { downloadWithSpotdl, lookupWithSpotdl, searchMusicCatalog } from './spotdl.mjs';
import { mediaOptions, mobileVideoSize } from './media-options.mjs';

const root = new URL('./dist/', import.meta.url);
const defaultCover = fileURLToPath(new URL('./audio-cover.jpg', import.meta.url));
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/preview-cover.jpg', ['../audio-cover.jpg', 'image/jpeg']],
  ['/app.webmanifest', ['app.webmanifest', 'application/manifest+json']],
  ...[180, 192, 512].map(size => ['/icon-' + size + '.png', ['icon-' + size + '.png', 'image/png']]),
  ...['app', 'media', 'waves'].map(name => ['/' + name + '.mjs', [name + '.mjs', 'text/javascript']])
]);
const extractors = { youtube: 'youtube', instagram: 'instagram', tiktok: 'TikTok,vm.tiktok', x: 'twitter' };
const converter = process.env.YT_DLP ?? 'yt-dlp';
const maxSize = 64 * 1024 * 1024;
const jobSpace = 4 * maxSize;
const deliveryWindow = 30_000;
const readyDownloads = new Map();
const apiWindows = new Map();
const temporaryMedia = process.env.TMPDIR ?? '/dev/shm';
const tmpfsMagic = 0x01021994;
if ((await statfs(temporaryMedia)).type !== tmpfsMagic) {
  throw new Error('O diretório temporário do Onda precisa estar em tmpfs.');
}
process.env.TMPDIR = temporaryMedia;
let downloads = 0;
let lookups = 0;
const downloadCooldown = 15_000;
const activeClients = new Set();
const activeLookups = new Set();
const completedDownloads = new Map();

function downloadClient(request) {
  const peer = request.socket.remoteAddress;
  const forwarded = request.headers['cf-connecting-ip'];
  const fromLocalProxy = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  return fromLocalProxy && typeof forwarded === 'string' && isIP(forwarded) ? forwarded : peer;
}
const spotifyTicketKey = randomBytes(32);

function signTicket(result) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', spotifyTicketKey, nonce);
  const content = JSON.stringify({ result, expires: Date.now() + 15 * 60 * 1000 });
  const encrypted = Buffer.concat([cipher.update(content, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
}

function readTicket(ticket, url) {
  if (typeof ticket !== 'string') return null;
  try {
    const packed = Buffer.from(ticket, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', spotifyTicketKey, packed.subarray(0, 12));
    decipher.setAuthTag(packed.subarray(12, 28));
    const plaintext = Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]);
    const { result, expires } = JSON.parse(plaintext.toString('utf8'));
    return expires > Date.now() && result.url === url ? result : null;
  } catch {
    return null;
  }
}

function errorResponse(response, status, message, code) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ message, code }));
}

async function lookupSpotify(url, request, response) {
  const media = identify(url ?? '');
  if (media?.platform !== 'spotify') return errorResponse(response, 400, 'Link de faixa inválido.');
  const client = downloadClient(request);
  if (lookups >= 2 || activeLookups.has(client)) {
    response.setHeader('Retry-After', '5');
    return errorResponse(response, 503, 'Há buscas em andamento. Tente novamente em instantes.');
  }

  const controller = new AbortController();
  const deadline = AbortSignal.timeout(45_000);
  const signal = AbortSignal.any([controller.signal, deadline]);
  response.once('close', () => controller.abort());
  lookups++;
  activeLookups.add(client);
  try {
    const trackId = await resolveSpotifyTrack(media.url, signal);
    if (!trackId) return errorResponse(response, 404, 'Não foi possível achar essa música.');
    const catalogSignal = AbortSignal.any([signal, AbortSignal.timeout(7000)]);
    let result = await findCatalogTrack(trackId, searchMusicCatalog, catalogSignal).catch(() => {
      signal.throwIfAborted();
      return null;
    });
    let preview;
    if (result) {
      preview = await inspectMedia(identify(result.url), signal, true)
        .then(info => buildPreview(info, result.url, { audioOnly: true }))
        .catch(() => {
          signal.throwIfAborted();
          return null;
        });
    }
    if (!preview?.options.length) {
      result = await lookupWithSpotdl(trackId, signal).catch(error => {
        if (signal.aborted) throw error;
        console.warn('Busca spotDL indisponível', { code: error.code });
        return null;
      });
      result ??= await findSpotifyTrack(trackId, async query => {
        const { stdout } = await execute(converter, [
          '--ignore-config', '--no-cache-dir', '--flat-playlist', '--dump-single-json', '--socket-timeout', '8',
          '--retries', '0', '--', 'ytsearch8:' + query
        ], { signal, maxBuffer: 1024 * 1024 });
        return JSON.parse(stdout).entries ?? [];
      }, signal);
      if (!result) return errorResponse(response, 404, 'Não foi possível achar essa música.');
      const info = await inspectMedia(identify(result.url), signal, true);
      preview = buildPreview(info, result.url, { audioOnly: true });
    }

    const { trackId: id, url: source, title, artist } = result;
    if (!preview.options.length) return errorResponse(response, 422, 'A versão encontrada não tem áudio disponível para download.');
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ...preview, trackId: id, url: source, title, artist, cover: result.song?.cover_url || result.cover || preview.cover, ticket: signTicket(result) }));
  } catch (error) {
    if (controller.signal.aborted) return;
    console.warn('Falha na busca do Spotify', { code: error.code, timeout: deadline.aborted });
    return errorResponse(response, 502, 'Não foi possível buscar a música agora. Tente novamente em instantes.');
  } finally {
    lookups--;
    activeLookups.delete(client);
  }
}

async function fetchPreviewBytes(link, limit, signal, headers = {}) {
  const response = await fetch(link, { signal, headers, redirect: 'error' });
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let bytes = 0;
  try {
    if (!response.ok) return null;
    while (bytes < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, limit - bytes);
      bytes += chunk.byteLength;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, bytes);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function probeAudio(info, signal) {
  if (!Array.isArray(info.formats) || info.formats.some(format => format.acodec && format.acodec !== 'none')) return;
  // Some Instagram and X MP4s omit codec metadata. Inspect the header before offering audio.
  const candidates = info.formats.filter(format => format.ext === 'mp4' &&
    (format.protocol === 'https' || format.protocol === 'http') && !format.acodec && format.width > 0).reverse();
  for (const format of candidates.slice(0, 2)) {
    const url = URL.parse(format.url);
    if (url?.protocol !== 'https:' || !/(^|\.)(cdninstagram\.com|fbcdn\.net|video\.twimg\.com)$/.test(url.hostname)) continue;
    const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
    let directory;
    try {
      const data = await fetchPreviewBytes(url, 512 * 1024, probeSignal, { Range: 'bytes=0-524287' });
      if (!data?.length) continue;
      directory = await mkdtemp(join(tmpdir(), 'onda-probe-'));
      const file = join(directory, 'sample.mp4');
      await writeFile(file, data);
      const { stdout } = await execute('ffprobe', [
        '-v', 'error', '-f', 'mov', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'json', file
      ], { signal: probeSignal });
      format.acodec = JSON.parse(stdout).streams[0]?.codec_name || 'none';
      if (format.acodec !== 'none') return;
    } catch {
      signal.throwIfAborted();
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }
}

async function inspectMedia(media, signal, audioOnly = false) {
  const checkAudio = media.platform === 'instagram' || media.platform === 'x';
  const fields = 'format_id,ext,width,height,vcodec,acodec,protocol,filesize,filesize_approx,has_drm' +
    (checkAudio ? ',url' : '');
  const { stdout } = await execute(converter, [
    '--ignore-config', '--no-cache-dir', '--simulate', '--no-playlist', '--playlist-items', '1',
    '--skip-download', '--no-warnings', '--retries', '0', '--socket-timeout', '6', '--check-formats',
    '--use-extractors', extractors[media.platform], '--js-runtimes', 'node',
    ...(audioOnly ? ['-f', 'ba/b'] : []),
    '--print', '%(.{track,title,artist,uploader,channel,thumbnail,is_live,live_status})j',
    '--print', '%(formats.:.{' + fields + '})j',
    '--', media.url
  ], { signal, timeout: 16_000, maxBuffer: 768 * 1024 });
  const [metadata, formats] = stdout.trim().split('\n');
  const info = JSON.parse(metadata);
  info.formats = formats && formats !== 'NA' ? JSON.parse(formats) : [];
  if (checkAudio) await probeAudio(info, signal);
  return info;
}

function buildPreview(info, url, options) {
  const plans = mediaOptions(info, maxSize, options);
  return {
    title: info.track || info.title, artist: info.artist || info.uploader || info.channel, cover: info.thumbnail,
    options: plans.map(({ kind, ext, label, detail }) => ({ kind, ext, label, detail })),
    selectionTicket: plans.length ? signTicket({ url, plans, title: info.track || info.title, artist: info.artist || info.uploader || info.channel }) : null
  };
}

async function previewMedia(params, request, response) {
  const media = identify(params.get('url') ?? '');
  if (!media || !extractors[media.platform]) return errorResponse(response, 400, 'Link inválido.');
  const client = downloadClient(request);
  if (lookups >= 2 || activeLookups.has(client)) return errorResponse(response, 503, 'Prévia ocupada.');
  const controller = new AbortController();
  response.once('close', () => controller.abort());
  lookups++;
  activeLookups.add(client);
  try {
    const info = await inspectMedia(media, controller.signal);
    const preview = buildPreview(info, media.url, { mobile: params.get('device') === 'mobile' });
    if (!preview.options.length) return errorResponse(response, 422, 'Nenhum formato disponível dentro do limite de 64 MB.');
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(preview));
  } catch (error) {
    if (!response.destroyed) {
      console.warn('Falha ao consultar formatos', { platform: media.platform, code: error.code, timeout: error.killed });
      errorResponse(response, 502, 'Não foi possível consultar os formatos. Confira se a mídia está pública e tente novamente.');
    }
  } finally {
    lookups--;
    activeLookups.delete(client);
  }
}

async function prepareAudio(file, directory, signal, track) {
  const { stdout } = await execute('ffprobe', [
    '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream_disposition=attached_pic:format_tags=artist,title', '-of', 'json', file
  ], { timeout: 5000, signal });
  const { streams, format } = JSON.parse(stdout);
  const { artist, title } = track ?? format?.tags ?? {};
  const filename = [artist, title].filter(Boolean).join(' - ')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  const name = filename ? filename + '.mp3' : 'onda.mp3';

  const hasCover = streams.some(stream => stream.disposition?.attached_pic === 1);
  if (hasCover && !track) return { file, name };

  const output = join(directory, 'with-cover.mp3');
  await execute('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', file,
    ...(hasCover ? [] : ['-i', defaultCover]),
    '-map', '0:a:0', '-map', hasCover ? '0:v:0' : '1:v:0',
    '-c', 'copy', '-id3v2_version', '3', '-disposition:v:0', 'attached_pic',
    '-metadata:s:v:0', 'comment=Cover (front)',
    ...(track ? ['-metadata', 'artist=' + artist, '-metadata', 'title=' + title] : []),
    output
  ], { timeout: 10_000, signal });
  return { file: output, name };
}

function sendTooManyRequests(request, response) {
  const key = downloadClient(request);
  const now = Date.now();
  let entry = apiWindows.get(key);
  if (!entry || entry.until <= now) {
    if (apiWindows.size >= 2048) apiWindows.delete(apiWindows.keys().next().value);
    entry = { until: now + 10_000, count: 0 };
    apiWindows.set(key, entry);
  }
  if (++entry.count <= 10) return false;
  response.setHeader('Retry-After', String(Math.ceil((entry.until - now) / 1000)));
  errorResponse(response, 429, 'Muitas solicitações. Tente novamente em instantes.');
  return true;
}

async function checkJobSpace(directory) {
  let used = 0;
  const pending = [directory];
  while (pending.length) {
    const folder = pending.pop();
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) {
        const size = await stat(path).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        used += size?.size ?? 0;
      }
    }
  }
  return used;
}

async function releaseDownload(directory, client) {
  try {
    if (directory) await rm(directory, { recursive: true, force: true });
  } finally {
    downloads--;
    activeClients.delete(client);
  }
}

async function sendMedia(response, job) {
  const types = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mka: 'audio/x-matroska', mp4: 'video/mp4',
    webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', m4v: 'video/mp4', '3gp': 'video/3gpp',
    flv: 'video/x-flv', ts: 'video/mp2t' };
  response.writeHead(200, {
    'Content-Type': types[job.format] ?? 'application/octet-stream',
    'Content-Length': job.size,
    'Content-Disposition': job.disposition
  });
  await pipeline(createReadStream(job.file), response, { signal: AbortSignal.timeout(60_000) });
  if (completedDownloads.size >= 256) completedDownloads.delete(completedDownloads.keys().next().value);
  completedDownloads.set(job.client, Date.now() + downloadCooldown);
}

function prepareDelivery(response, job) {
  const token = randomBytes(24).toString('base64url');
  job.timer = setTimeout(() => {
    readyDownloads.delete(token);
    releaseDownload(job.directory, job.client).catch(() => console.error('Falha ao limpar download expirado.'));
  }, deliveryWindow);
  readyDownloads.set(token, job);
  response.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ url: '/api/onda/file/' + token, name: job.name, expiresIn: deliveryWindow / 1000 }));
}

async function deliverMedia(response, token) {
  const job = readyDownloads.get(token);
  if (!job) return errorResponse(response, 404, 'O download expirou. Prepare o arquivo novamente.');
  readyDownloads.delete(token);
  clearTimeout(job.timer);
  try {
    await sendMedia(response, job);
  } finally {
    await releaseDownload(job.directory, job.client);
  }
}

async function download(request, response) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    return errorResponse(response, 415, 'Envie o link e o formato em JSON.');
  }
  let body = '';
  let payload;
  request.setEncoding('utf8');
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    body += chunk;
    if (body.length > 16 * 1024) {
      response.setHeader('Connection', 'close');
      return errorResponse(response, 413, 'O link é longo demais.');
    }
  }
  try {
    payload = JSON.parse(body);
  } catch {
    return errorResponse(response, 400, 'Solicitação inválida.');
  }
  const media = typeof payload?.url === 'string' ? identify(payload.url) : null;
  if (!media) return errorResponse(response, 400, 'Link inválido.');
  const quality = payload.quality;
  const usesSelection = payload.selectionTicket !== undefined;
  const selection = usesSelection ? readTicket(payload.selectionTicket, media.url) : null;
  const plan = Number.isInteger(payload.option) && Array.isArray(selection?.plans) ? selection.plans[payload.option] : null;
  if (usesSelection && !plan) return errorResponse(response, 409, 'Consulte a mídia novamente para atualizar os formatos.', 'selection_expired');
  const format = plan?.ext ?? payload.format;
  if (!plan && !Object.hasOwn(qualities, format)) return errorResponse(response, 400, 'Formato inválido.');
  if (!plan && quality !== undefined && !qualities[format].includes(quality)) {
    return errorResponse(response, 400, 'Qualidade inválida para este formato.');
  }
  const spotifyMatch = readTicket(payload.spotifyTicket, media.url);
  if (payload.spotifyTicket !== undefined && (!spotifyMatch?.trackId || (plan ? plan.kind !== 'audio' : format !== 'mp3'))) {
    return errorResponse(response, 409, 'Busque a faixa novamente para atualizar o download.', 'spotify_ticket_expired');
  }
  if (media.platform === 'spotify') return errorResponse(response, 422, 'Abra esse conteúdo no Spotify.');
  const client = downloadClient(request);
  const remaining = (completedDownloads.get(client) ?? 0) - Date.now();
  if (remaining > 0) {
    response.setHeader('Retry-After', String(Math.ceil(remaining / 1000)));
    return errorResponse(response, 429, 'Aguarde para baixar outro arquivo.', 'download_cooldown');
  }
  completedDownloads.delete(client);
  if (activeClients.has(client)) {
    return errorResponse(response, 409, 'Seu download anterior ainda está em andamento.');
  }
  if (downloads >= 2) return errorResponse(response, 503, 'Há downloads em andamento. Tente novamente em instantes.');

  const controller = new AbortController();
  const deadline = AbortSignal.timeout(105_000);
  const budget = new AbortController();
  const signal = AbortSignal.any([controller.signal, deadline, budget.signal]);
  response.once('close', () => { if (!response.writableFinished) controller.abort(); });
  downloads++;
  activeClients.add(client);
  let directory;
  let watchdog;
  let checking = false;
  let handedOff = false;
  try {
    const { bavail, bsize } = await statfs(temporaryMedia);
    if (bavail * bsize < downloads * jobSpace + 2 * maxSize) {
      response.setHeader('Retry-After', '15');
      return errorResponse(response, 503, 'Espaço temporário ocupado. Tente novamente em instantes.');
    }
    directory = await mkdtemp(join(tmpdir(), 'onda-'));
    watchdog = setInterval(async () => {
      if (checking || signal.aborted) return;
      checking = true;
      try {
        if (await checkJobSpace(directory) > jobSpace) budget.abort();
      } catch {
        budget.abort();
      } finally {
        checking = false;
      }
    }, 1000);
    const track = spotifyMatch;
    let converted;
    if (!plan && track?.song) {
      converted = await downloadWithSpotdl(track, quality, directory, signal).catch(async error => {
        if (signal.aborted) throw error;
        console.warn('Download spotDL indisponível', { code: error.code });
        await rm(join(directory, 'onda.mp3'), { force: true });
        return null;
      });
    }
    const usedSpotdl = Boolean(converted);
    if (!plan && !converted) {
      converted = await convertMedia(media, format, quality, directory, signal);
    }
    const { file, name } = plan ? await downloadSelection(media, plan, directory, signal, track ?? selection) : format === 'mp3'
      ? await prepareAudio(converted, directory, signal, usedSpotdl ? null : track)
      : { file: converted, name: 'onda.mp4' };
    const downloadName = name.toWellFormed();
    const asciiStem = downloadName.slice(0, -(format.length + 1)).normalize('NFKD')
      .replace(/\p{M}/gu, '').replace(/[^ -~]|["\\%]/g, ' ').replace(/\s+/g, ' ').trim();
    const fallbackName = (asciiStem || 'onda') + '.' + format;
    const encodedName = encodeURIComponent(downloadName)
      .replace(/['()*]/g, character => '%' + character.charCodeAt(0).toString(16));
    const { size } = await stat(file);
    if (size > maxSize) return errorResponse(response, 413, 'O arquivo excede o limite de 64 MB.');
    if (await checkJobSpace(directory) > jobSpace) budget.abort();
    signal.throwIfAborted();
    const job = { file, size, format, directory, client, name: downloadName,
      disposition: `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodedName}` };
    if (payload.delivery === 'browser') {
      prepareDelivery(response, job);
      handedOff = true;
    } else {
      await sendMedia(response, job);
    }
  } catch (error) {
    if (response.destroyed || response.headersSent) return;
    if (error.code === 'ENOENT' && error.syscall?.startsWith('spawn')) {
      return errorResponse(response, 503, 'Conversor indisponível. Instale yt-dlp, FFmpeg e ffprobe no servidor.');
    }
    if (budget.signal.aborted) return errorResponse(response, 413, 'A conversão excedeu o espaço temporário. Tente uma qualidade menor.');
    if (deadline.aborted || error.killed) return errorResponse(response, 504, 'O tempo de conversão acabou. Tente uma qualidade menor.');
    if (/requested format is not available/i.test(error.stderr ?? '')) {
      return errorResponse(response, 422, 'A mídia mudou de formatos. Consulte novamente para atualizar a lista.', 'format_changed');
    }
    if (error.code === 'MEDIA_SIZE') return errorResponse(response, 413, 'O arquivo excede o limite de 64 MB.');
    console.warn('Falha na conversão', { platform: media.platform, format, code: error.code });
    errorResponse(response, 502, 'Não foi possível preparar a mídia. Confira se ela é pública, se está disponível e se o arquivo cabe em 64 MB.');
  } finally {
    clearInterval(watchdog);
    if (!handedOff) await releaseDownload(directory, client);
  }
}

async function downloadSelection(media, plan, directory, signal, metadata) {
  const cover = join(directory, 'source.jpg');
  const art = metadata.song?.cover_url ?? metadata.cover;
  const artwork = typeof art === 'string' ? URL.parse(art) : null;
  let officialCover = false;
  if (plan.kind === 'audio' && artwork?.protocol === 'https:' && artwork.hostname === 'i.scdn.co') {
    const image = await fetchPreviewBytes(artwork, 2 * 1024 * 1024, AbortSignal.any([signal, AbortSignal.timeout(3500)]))
      .catch(() => null);
    if (image?.[0] === 255 && image[1] === 216 && image.at(-2) === 255 && image.at(-1) === 217) {
      await writeFile(cover, image);
      officialCover = true;
    }
  }
  const { stdout } = await execute(converter, [
    '--ignore-config', '--no-cache-dir', '--no-playlist', '--playlist-items', '1', '--no-progress',
    '--socket-timeout', '15', '--retries', '1', '--max-filesize', '64M', '--check-formats',
    '--use-extractors', extractors[media.platform], '--js-runtimes', 'node',
    '-f', plan.selector, '--merge-output-format', plan.kind === 'video' ? plan.sourceExt ?? plan.ext : 'mkv',
    ...(plan.kind === 'audio' && !officialCover ? ['--write-thumbnail', '--convert-thumbnails', 'jpg'] : []),
    '--print', 'after_move:filepath', '-o', join(directory, 'source.%(ext)s'), '--', media.url
  ], { signal, maxBuffer: 512 * 1024 });
  const file = stdout.trim();
  if (!file || !file.startsWith(join(directory, 'source.'))) {
    throw Object.assign(new Error('Arquivo de mídia não entregue.'), { code: 'MEDIA_SIZE' });
  }
  const name = [plan.kind === 'audio' && metadata.artist, metadata.title].filter(Boolean).join(' - ')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  const filename = (name || 'onda') + '.' + plan.ext;
  if (plan.mobile) {
    const output = await makeMobileVideo(file, directory, signal);
    return { file: output, name: (name || 'onda') + ' - celular.mp4' };
  }
  if (plan.kind === 'video') return { file, name: filename };

  const picture = (await stat(cover).catch(() => null))?.size ? cover : defaultCover;
  const output = join(directory, 'audio.' + plan.ext);
  const attachment = plan.ext === 'mka' ? [
    '-attach', picture, '-metadata:s:t', 'mimetype=image/jpeg', '-metadata:s:t', 'filename=cover.jpg'
  ] : ['-map', '1:v:0', '-c:v', 'copy', '-disposition:v:0', 'attached_pic', '-metadata:s:v:0', 'comment=Cover (front)'];
  await execute('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', file, ...(plan.ext === 'mka' ? [] : ['-i', picture]),
    '-map', '0:a:0', '-c:a', plan.transcode ? 'libmp3lame' : 'copy', ...(plan.transcode ? ['-q:a', '4'] : []),
    ...(metadata.artist ? ['-metadata', 'artist=' + metadata.artist] : []),
    ...(metadata.title ? ['-metadata', 'title=' + metadata.title] : []),
    ...attachment, ...(plan.ext === 'mp3' ? ['-id3v2_version', '3'] : []), output
  ], { signal });
  return { file: output, name: filename };
}

async function makeMobileVideo(file, directory, signal) {
  const { stdout } = await execute('ffprobe', [
    '-v', 'error', '-show_entries',
    'stream=codec_name,codec_type,profile,pix_fmt,level,width,height,r_frame_rate,avg_frame_rate,channels,sample_rate,field_order',
    '-of', 'json', file
  ], { signal, timeout: 5000 });
  const { streams } = JSON.parse(stdout);
  const video = streams.find(stream => stream.codec_type === 'video');
  const audio = streams.find(stream => stream.codec_type === 'audio');
  if (!video) throw new Error('A mídia não contém vídeo.');
  const { short, long } = mobileVideoSize;

  const frameRateSupported = rate => {
    const [frames, seconds] = rate?.split('/').map(Number) ?? [];
    return frames > 0 && seconds > 0 && frames / seconds <= 30;
  };
  const copyVideo = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' &&
    ['Constrained Baseline', 'Baseline', 'Main'].includes(video.profile) && video.level > 0 && video.level <= 31 &&
    video.field_order === 'progressive' && Math.min(video.width, video.height) <= short &&
    Math.max(video.width, video.height) <= long &&
    [video.r_frame_rate, video.avg_frame_rate].every(frameRateSupported);
  const copyAudio = audio?.codec_name === 'aac' && audio.profile === 'LC' &&
    audio.channels >= 1 && audio.channels <= 2 && [44100, 48000].includes(Number(audio.sample_rate));
  const fit = `scale=w='min(iw,if(gte(iw,ih),${long},${short}))':h='min(ih,if(gte(iw,ih),${short},${long}))'` +
    ':force_original_aspect_ratio=decrease:force_divisible_by=2';
  const output = join(directory, 'mobile.mp4');
  await execute('ffmpeg', [
    '-nostdin', '-v', 'error', '-threads', '2', '-i', file,
    '-map', '0:V:0', '-map', '0:a:0?', '-map_chapters', '-1', '-c:v', copyVideo ? 'copy' : 'libx264',
    ...(copyVideo ? [] : ['-vf', 'bwdif=mode=send_frame:deint=interlaced,' + fit, '-filter_threads', '1',
      '-fpsmax', '30', '-pix_fmt', 'yuv420p', '-profile:v', 'baseline', '-level:v', '3.1',
      '-preset', 'veryfast', '-crf', '23', '-maxrate', '4M', '-bufsize', '8M', '-threads:v', '2']),
    ...(audio ? (copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-profile:a', 'aac_low', '-ac', '2', '-ar', '48000', '-b:a', '128k']) : []),
    '-tag:v', 'avc1', '-movflags', '+faststart', output
  ], { signal });
  return output;
}

async function convertMedia(media, format, quality, directory, signal) {
  const height = quality === undefined ? '' : '[height<=' + quality + ']';
  const videoFormats = [
    `bv${height}[vcodec^=avc1]+ba[acodec^=mp4a]`,
    `b${height}[ext=mp4]`,
    `bv${height}+ba`,
    `b${height}`,
    `bv${height}`
  ].join('/');
  const mode = format === 'mp3'
    ? ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', quality === undefined ? '5' : quality + 'K',
      '--embed-thumbnail', '--embed-metadata', '--no-embed-chapters']
    : ['-f', videoFormats, '--merge-output-format', 'mp4', '--recode-video', 'mp4'];
  await execute(converter, [
    '--ignore-config', '--no-cache-dir', '--no-playlist', '--playlist-items', '1', '--no-progress',
    '--socket-timeout', '15', '--retries', '1', '--max-filesize', '64M',
    '--use-extractors', extractors[media.platform],
    ...(media.platform === 'youtube' ? ['--js-runtimes', 'node'] : []),
    ...mode, '-o', join(directory, 'onda.%(ext)s'), '--', media.url
  ], { signal, maxBuffer: 512 * 1024 });
  return join(directory, 'onda.' + format);
}

const workRoutes = new Set(['/api/media-preview', '/api/spotify-track', '/api/download']);
const server = createServer({ headersTimeout: 15_000, requestTimeout: 25_000 }, async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
  try {
    const url = new URL(request.url, 'http://localhost');
    const delivery = url.pathname.match(/^\/api\/onda\/file\/([a-zA-Z0-9_-]{32})$/);
    const path = url.pathname.replace(/^\/api\/onda\//, '/api/');
    if (workRoutes.has(path) || delivery) {
      const started = performance.now();
      let recorded = false;
      const record = status => {
        if (recorded) return;
        recorded = true;
        console.log(JSON.stringify({ event: 'onda_api', route: delivery ? '/api/onda/file' : path,
          status, ms: Math.round(performance.now() - started), downloads, lookups }));
      };
      response.once('finish', () => record(response.statusCode));
      response.once('close', () => record(499));
    }
    if (workRoutes.has(path) && sendTooManyRequests(request, response)) return;
    if (delivery && request.method === 'GET') return await deliverMedia(response, delivery[1]);
    if (path === '/api/media-preview' && request.method === 'GET') return await previewMedia(url.searchParams, request, response);
    if (path === '/api/spotify-track' && request.method === 'GET') {
      const trackId = url.searchParams.get('id') ?? '';
      const legacyUrl = /^[a-z\d]{22}$/i.test(trackId) ? 'https://open.spotify.com/track/' + trackId : '';
      return await lookupSpotify(url.searchParams.get('url') ?? legacyUrl, request, response);
    }
    if (path === '/healthz' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return response.end('ok');
    }
    if (path === '/api/download' && request.method === 'POST') return await download(request, response);
    const asset = assets.get(path);
    if (!asset || request.method !== 'GET') return errorResponse(response, 404, 'Página não encontrada.');
    const [file, type] = asset;
    const content = await readFile(new URL(file, root));
    response.writeHead(200, { 'Content-Type': type.startsWith('image/') ? type : type + '; charset=utf-8' });
    response.end(content);
  } catch {
    if (!response.headersSent && !response.destroyed) errorResponse(response, 500, 'Erro interno.');
  }
});
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4173);
server.listen(port, host, () => console.log('Onda em http://' + host + ':' + server.address().port));
