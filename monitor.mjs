const origin = process.env.ONDA_ORIGIN ?? 'https://download.tedyhub.com';
const signal = AbortSignal.timeout(145_000);
const started = performance.now();

try {
  const health = await fetch(new URL('/healthz', origin), { signal });
  if (!health.ok || await health.text() !== 'ok') throw new Error('O domínio público não passou na verificação HTTP.');

  const source = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
  const preview = await fetch(new URL('/api/onda/media-preview?url=' + encodeURIComponent(source), origin), { signal });
  if (!preview.ok) throw new Error('Consulta de formatos retornou HTTP ' + preview.status);
  const { selectionTicket, options } = await preview.json();
  const option = options?.findIndex(format => format.ext === 'mp3');
  if (!selectionTicket || !(option >= 0)) throw new Error('A prévia de teste não ofereceu áudio MP3.');

  const prepared = await fetch(new URL('/api/onda/download', origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: source,
      option,
      selectionTicket,
      delivery: 'browser'
    }),
    signal
  });
  if ([409, 429, 503].includes(prepared.status)) {
    await prepared.body?.cancel();
    console.log(JSON.stringify({ event: 'onda_monitor', result: 'busy', status: prepared.status }));
  } else {
    if (!prepared.ok) throw new Error('Conversão de teste retornou HTTP ' + prepared.status);
    const { url } = await prepared.json();
    if (!/^\/api\/onda\/file\/[a-zA-Z0-9_-]{32}$/.test(url ?? '')) throw new Error('Link de entrega inválido.');
    const file = await fetch(new URL(url, origin), { signal });
    if (!file.ok || file.headers.get('content-type') !== 'audio/mpeg') {
      throw new Error('Entrega de teste retornou HTTP ' + file.status);
    }
    let bytes = 0;
    for await (const chunk of file.body) bytes += chunk.byteLength;
    if (bytes < 1024 || bytes !== Number(file.headers.get('content-length'))) throw new Error('Entrega de teste incompleta.');
    console.log(JSON.stringify({ event: 'onda_monitor', result: 'ok', ms: Math.round(performance.now() - started), bytes }));
  }
} catch (error) {
  console.error(JSON.stringify({ event: 'onda_monitor', result: 'error', message: error.message }));
  process.exitCode = 1;
}
