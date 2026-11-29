import { identify } from './media.mjs';
import { animateWaves } from './waves.mjs';

const input = document.querySelector('#link');
const subtitle = document.querySelector('#subtitle');
const status = document.querySelector('#status');
const countdown = document.querySelector('#countdown');
const remainingTime = countdown.querySelector('span');
const countdownProgress = countdown.querySelector('progress');
const formats = document.querySelector('#formats');
const spotify = document.querySelector('#spotify');
const paste = document.querySelector('#paste');
const clear = document.querySelector('#clear');
const card = document.querySelector('#media-card');
let cover = document.querySelector('#cover');
const retrySearch = document.querySelector('#retry-search');
const sheet = document.querySelector('#quality');
const choices = document.querySelector('#choices');
const names = { youtube: 'YouTube', instagram: 'Instagram', spotify: 'Spotify', tiktok: 'TikTok', x: 'X (Twitter)' };
const isMobileDevice = navigator.userAgentData?.mobile === true || navigator.userAgentData?.platform === 'Android' ||
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let source;
let downloadable;
let activeRequest;
let lookupTimer;
let countdownTimer;
let sheetClosing = false;

async function loadCover(url, signal) {
  if (!url || signal.aborted) return null;
  const image = new Image();
  image.alt = '';
  image.id = 'cover';
  image.referrerPolicy = 'no-referrer';
  const limit = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
  const cancel = () => image.removeAttribute('src');
  limit.addEventListener('abort', cancel, { once: true });
  image.src = url;
  try {
    await image.decode();
    return limit.aborted ? null : image;
  } catch {
    return null;
  } finally {
    limit.removeEventListener('abort', cancel);
  }
}

async function renderCard(info, platform, signal) {
  const thumbnail = typeof info.cover === 'string' && info.cover.startsWith('https://') ? info.cover : null;
  const image = await loadCover(thumbnail, signal) ?? await loadCover('/preview-cover.jpg', signal);
  if (signal.aborted) return;
  if (image) {
    cover.replaceWith(image);
    cover = image;
  } else {
    cover.hidden = true;
    cover.removeAttribute('src');
  }
  document.querySelector('#media-title').textContent = info.title || names[platform];
  document.querySelector('#media-artist').textContent = info.artist || '';
  document.querySelector('#media-action').textContent = 'Ver opções de download';
}

function clearCountdown() {
  clearInterval(countdownTimer);
  countdown.hidden = true;
}

function showCountdown(seconds) {
  clearCountdown();
  const deadline = Date.now() + seconds * 1000;
  countdown.hidden = false;
  countdownProgress.max = seconds;
  status.textContent = 'Aguarde ' + seconds + ' s para baixar outro arquivo.';

  const tick = () => {
    const remaining = Math.max(0, deadline - Date.now()) / 1000;
    countdownProgress.value = remaining;
    remainingTime.textContent = Math.ceil(remaining) + ' s';
    if (remaining === 0) {
      clearCountdown();
      card.removeAttribute('aria-disabled');
      status.textContent = 'Você já pode baixar outro arquivo.';
    }
  };
  tick();
  countdownTimer = setInterval(tick, 100);
}

function update() {
  const next = identify(input.value);
  clear.hidden = !input.value;
  paste.hidden = Boolean(input.value);
  input.removeAttribute('aria-invalid');
  if (next && next.url === source?.url) return;

  clearTimeout(lookupTimer);
  activeRequest?.abort();
  activeRequest = undefined;
  clearCountdown();
  if (sheet.open) sheet.close();
  retrySearch.hidden = true;
  retrySearch.removeAttribute('aria-disabled');
  delete status.dataset.loading;
  status.textContent = '';
  card.removeAttribute('aria-disabled');

  source = next;
  const platform = source?.platform ?? 'idle';
  const spotifyTrack = platform === 'spotify' &&
    /^https:\/\/(?:open\.spotify\.com\/track\/|spotify\.link\/)/.test(source.url);
  downloadable = null;
  if (document.body.dataset.theme !== platform) {
    document.body.dataset.theme = platform;
    const color = getComputedStyle(document.body).getPropertyValue('--edge').trim();
    document.querySelector('meta[name="theme-color"]').content = color;
    document.documentElement.style.backgroundColor = color;
  }
  subtitle.textContent = platform === 'spotify' ? (spotifyTrack ? 'Faixa do Spotify.' : 'Para baixar áudio, cole o link de uma faixa individual.') :
    source ? names[platform] + ' detectado.' : 'Cole um link para começar.';
  document.querySelector('#platforms').hidden = Boolean(source);
  formats.hidden = true;
  spotify.hidden = platform !== 'spotify' || spotifyTrack;
  if (!spotify.hidden) spotify.href = source.url;

  if (source && (platform !== 'spotify' || spotifyTrack)) {
    status.dataset.loading = 'true';
    status.textContent = spotifyTrack ? 'Buscando a música…' : 'Consultando formatos e miniatura…';
    lookupTimer = setTimeout(() => lookupMedia(next), 300);
  }
}

async function lookupMedia(item) {
  const request = new AbortController();
  activeRequest = request;
  retrySearch.setAttribute('aria-disabled', 'true');
  status.dataset.loading = 'true';
  const isSpotify = item.platform === 'spotify';
  status.textContent = isSpotify ? 'Buscando a música…' : 'Consultando formatos e miniatura…';
  const route = isSpotify ? 'spotify-track' : 'media-preview';
  const params = new URLSearchParams({ url: item.url });
  if (!isSpotify && isMobileDevice) params.set('device', 'mobile');
  try {
    const response = await fetch('/api/onda/' + route + '?' + params, {
      signal: request.signal, cache: 'no-store'
    });
    const result = await response.json().catch(() => ({}));
    if (request.signal.aborted) return;
    const found = isSpotify ? identify(result.url) : item;
    if (!response.ok || !Array.isArray(result.options) || !result.options.length ||
        !result.selectionTicket || (isSpotify && (found?.platform !== 'youtube' || !result.ticket))) {
      status.textContent = result.message || (response.status === 429
        ? 'Muitas solicitações. Tente novamente em instantes.' : 'Não foi possível consultar os formatos desta mídia.');
      retrySearch.hidden = false;
      return;
    }
    status.textContent = 'Carregando a miniatura…';
    await renderCard(result, item.platform, request.signal);
    if (request.signal.aborted) return;
    downloadable = { ...found, options: result.options, selectionTicket: result.selectionTicket, spotifyTicket: result.ticket };
    subtitle.textContent = 'Toque na mídia para ver os formatos disponíveis.';
    formats.hidden = false;
    if (document.activeElement === retrySearch) card.focus();
    retrySearch.hidden = true;
    status.textContent = isSpotify ? 'Versão encontrada no YouTube.' : '';
  } catch {
    if (!request.signal.aborted) {
      status.textContent = 'Não foi possível concluir a consulta. Confira a conexão e tente novamente.';
      retrySearch.hidden = false;
    }
  } finally {
    if (activeRequest === request) {
      delete status.dataset.loading;
      retrySearch.removeAttribute('aria-disabled');
      activeRequest = undefined;
    }
  }
}

function reportInvalidLink() {
  if (source || !input.value.trim()) return;
  input.setAttribute('aria-invalid', 'true');
  status.textContent = 'Cole o link de um vídeo, publicação ou faixa de uma das plataformas compatíveis.';
}

input.addEventListener('input', event => {
  update();
  if (event.inputType === 'insertFromPaste') reportInvalidLink();
});
clear.addEventListener('click', () => {
  input.value = '';
  update();
  input.focus();
});
paste.addEventListener('click', async () => {
  const valueAtClick = input.value;
  const manualPaste = () => {
    input.focus();
    status.textContent = 'No celular, toque e segure o campo e escolha Colar. No computador, use Ctrl+V ou ⌘V.';
  };
  if (!navigator.clipboard?.readText) {
    manualPaste();
    return;
  }
  try {
    const copied = (await navigator.clipboard.readText()).trim();
    if (input.value !== valueAtClick) return;
    if (!copied) {
      input.focus();
      status.textContent = 'Copie o link primeiro.';
      return;
    }
    input.value = copied;
    update();
    reportInvalidLink();
  } catch {
    if (input.value === valueAtClick) manualPaste();
  }
});
retrySearch.addEventListener('click', () => {
  if (!activeRequest && !retrySearch.hidden && source) void lookupMedia(source);
});
document.querySelector('form').addEventListener('submit', event => {
  event.preventDefault();
  reportInvalidLink();
  if (!formats.hidden) card.focus();
  else if (!retrySearch.hidden) retrySearch.click();
  else if (!spotify.hidden) spotify.focus();
});
input.addEventListener('blur', reportInvalidLink);

card.addEventListener('click', () => {
  if (!downloadable || activeRequest || !countdown.hidden || sheetClosing) return;
  document.querySelector('#quality-title').textContent = 'Formatos disponíveis';
  const groups = new Map();
  for (const [index, format] of downloadable.options.entries()) {
    if (!groups.has(format.kind)) {
      const group = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = format.kind === 'audio' ? 'Áudio' : 'Vídeo';
      const list = document.createElement('div');
      list.className = 'quality-list';
      group.append(legend, list);
      groups.set(format.kind, group);
    }
    const option = document.createElement('button');
    option.type = 'button';
    option.value = index;
    const label = document.createElement('span');
    label.textContent = format.label;
    const detail = document.createElement('small');
    detail.textContent = format.detail;
    option.append(label, detail);
    groups.get(format.kind).lastElementChild.append(option);
  }
  choices.replaceChildren(...groups.values());
  sheet.showModal();
  choices.scrollTop = 0;
});

async function closeSheet() {
  if (!sheet.open || sheetClosing) return;
  sheetClosing = true;
  try {
    if (sheet.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const animation = sheet.animate([{opacity: 1}, {opacity: 0, transform: 'translateY(18px) scale(.97)'}],
        {duration: 150, easing: 'ease-in'});
      await animation.finished.catch(() => {});
    }
  } finally {
    if (sheet.open) sheet.close();
    sheetClosing = false;
  }
}

document.querySelector('#cancel').addEventListener('click', closeSheet);
sheet.addEventListener('cancel', event => {
  event.preventDefault();
  void closeSheet();
});
choices.addEventListener('click', async event => {
  const option = event.target.closest('button');
  if (!option || !downloadable || !sheet.open || sheetClosing || activeRequest) return;
  const index = Number(option.value);
  const selection = downloadable;
  const format = selection.options[index];
  if (!format) return;
  const request = new AbortController();
  activeRequest = request;
  try {
    await closeSheet();
    if (request.signal.aborted) return;
    clearCountdown();
    status.dataset.loading = 'true';
    card.setAttribute('aria-disabled', 'true');
    status.textContent = 'Preparando ' + format.ext.toUpperCase() + '…';
    const response = await fetch('/api/onda/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: selection.url, option: index, selectionTicket: selection.selectionTicket,
        spotifyTicket: selection.spotifyTicket, delivery: 'browser' }),
      signal: request.signal
    });
    const result = await response.json().catch(() => ({}));
    if (request.signal.aborted) return;
    if (!response.ok) {
      const seconds = Number(response.headers.get('Retry-After'));
      if (response.status === 429 && Number.isInteger(seconds) && seconds > 0 &&
          (result.code === 'download_cooldown' || result.message === 'Aguarde para baixar outro arquivo.')) {
        showCountdown(seconds);
        return;
      }
      status.textContent = result.message || (response.status === 429
        ? 'Muitas solicitações. Tente novamente em instantes.' : 'Não foi possível preparar o arquivo.');
      if (['spotify_ticket_expired', 'selection_expired', 'format_changed'].includes(result.code)) {
        downloadable = null;
        retrySearch.hidden = false;
        if (document.activeElement === card) retrySearch.focus();
        formats.hidden = true;
        subtitle.textContent = names[source.platform] + ' detectado.';
      }
      return;
    }
    const url = result.url;
    if (typeof url !== 'string' || !/^\/api\/onda\/file\/[a-zA-Z0-9_-]{32}$/.test(url)) {
      status.textContent = 'Não foi possível abrir o download no navegador.';
      return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = typeof result.name === 'string' ? result.name : '';
    document.body.append(link);
    link.click();
    link.remove();
    status.textContent = 'Download iniciado.';
  } catch {
    if (!request.signal.aborted) status.textContent = 'Não foi possível concluir o download. Confira a conexão e tente novamente.';
  } finally {
    if (activeRequest === request) {
      delete status.dataset.loading;
      activeRequest = undefined;
      if (countdown.hidden) card.removeAttribute('aria-disabled');
    }
  }
});

update();
animateWaves(document.querySelector('#waves'));
