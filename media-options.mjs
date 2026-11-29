const videoContainers = new Set(['mp4', 'webm', 'mkv', 'mov', 'm4v', '3gp', 'flv', 'ts']);
const hasCodec = codec => typeof codec === 'string' && codec !== '' && codec !== 'none';
const audioCodec = format => hasCodec(format.acodec);
const videoCodec = format => hasCodec(format.vcodec) ||
  (format.vcodec !== 'none' && videoContainers.has(format.ext) && (format.width > 0 || format.height > 0));
const knownSize = format => format.filesize || format.filesize_approx || 0;
const isAAC = format => /^(?:aac|mp4a\.40)(?:\.|$)/.test(format.acodec);
const audioContainer = format => isAAC(format) ? 'm4a' : format.acodec === 'mp3' ? 'mp3' : 'mka';
const isAVC = format => /^(?:avc[13]|h264)(?:\.|$)/.test(format.vcodec);
const pixelCount = format => (format.width || format.height || 0) * (format.height || format.width || 0);
const dimensions = ({ width, height }) => width > 0 && height > 0 ? width + ' × ' + height :
  height > 0 || width > 0 ? (height || width) + ' px' : '';

export const mobileVideoSize = { short: 720, long: 1280 };

function mobileVideoOptions(choices) {
  const mobile = new Map();
  for (const choice of choices) {
    const { width, height, label } = choice;
    if (!(width > 0 && height > 0) || Math.min(width, height) > mobileVideoSize.short ||
        Math.max(width, height) > mobileVideoSize.long || mobile.has(label)) continue;
    mobile.set(label, choice);
  }

  const candidates = mobile.size ? [...mobile] : [['Até ' + mobileVideoSize.short + 'p', choices[0]]];
  return candidates.map(([label, { selector, ext, width, height }]) => ({
    kind: 'video', ext: 'mp4', mobile: true, sourceExt: ext, selector,
    label: mobile.size && (width % 2 || height % 2) ? 'Até ' + label : label,
    detail: 'MP4 compatível'
  }));
}

export function mediaOptions(info, maxSize, { audioOnly = false, mobile = false } = {}) {
  if (info.is_live || info.live_status === 'is_upcoming') return [];
  const formats = (Array.isArray(info.formats) ? info.formats : []).filter(format =>
    /^[\w.-]{1,120}$/.test(format.format_id ?? '') && !format.has_drm && knownSize(format) <= maxSize);

  const options = [];
  const audio = formats.filter(audioCodec).reverse().sort((a, b) =>
    Number(videoCodec(a)) - Number(videoCodec(b)));
  const nativeAudio = audio[0];
  if (nativeAudio) {
    const selector = nativeAudio.format_id;
    const ext = audioContainer(nativeAudio);
    options.push({ kind: 'audio', ext, selector, label: 'Original', detail: ext.toUpperCase() });
    const audioContainers = new Set([ext]);
    for (const format of audio) {
      const alternate = audioContainer(format);
      if (audioContainers.has(alternate)) continue;
      audioContainers.add(alternate);
      options.push({ kind: 'audio', ext: alternate, selector: format.format_id, label: alternate.toUpperCase(), detail: 'Sem recodificar' });
    }
    if (!audioContainers.has('mp3')) {
      options.push({ kind: 'audio', ext: 'mp3', selector, transcode: true, label: 'MP3', detail: 'Convertido' });
    }
  }
  if (audioOnly) return options;

  const separateAudio = audio.filter(format => !videoCodec(format));
  const videos = formats.filter(format => videoCodec(format) && videoContainers.has(format.ext))
    .reverse().sort((a, b) => pixelCount(b) - pixelCount(a) ||
      Number(b.ext === 'mp4') - Number(a.ext === 'mp4') || Number(isAVC(b)) - Number(isAVC(a)));
  const renditions = new Map();
  for (const video of videos) {
    const fits = format => knownSize(video) + knownSize(format) <= maxSize;
    const compatibleAudio = video.ext === 'mp4' ? separateAudio.find(format => isAAC(format) && fits(format)) :
      video.ext === 'webm' ? separateAudio.find(format => /^(opus|vorbis)$/.test(format.acodec) && fits(format)) : null;
    const paired = video.acodec === 'none' ? compatibleAudio || separateAudio.find(fits) : null;
    if (video.acodec === 'none' && audio.length && !paired) continue;
    const ext = paired && paired !== compatibleAudio ? 'mkv' : video.ext;
    const selector = paired ? video.format_id + '+' + paired.format_id : video.format_id;
    const resolution = dimensions(video);
    const key = resolution + '/' + ext;
    const previous = renditions.get(key);
    if (previous && (previous.hasAudio || (!paired && video.acodec === 'none'))) continue;
    renditions.set(key, { kind: 'video', ext, selector, label: resolution, detail: ext.toUpperCase(),
      width: video.width, height: video.height,
      hasAudio: Boolean(paired || video.acodec !== 'none') });
  }
  const choices = [...renditions.values()].slice(0, 24);
  const first = choices[0];
  if (!first) return options;

  if (mobile) options.push(...mobileVideoOptions(choices));
  const { hasAudio, width, height, ...original } = first;
  options.push({ ...original, label: mobile ? 'Original da fonte' : 'Original',
    detail: [first.label, first.detail].filter(Boolean).join(' · ') });
  if (!mobile) {
    for (const { hasAudio, width, height, ...choice } of choices.slice(1)) {
      if (choice.label) options.push(choice);
    }
  }
  return options;
}
