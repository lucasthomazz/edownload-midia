# eDownload Mídia · Onda

Aplicação web em português para consultar e salvar mídias individuais de YouTube, Instagram, TikTok, X e Spotify. Use apenas mídias que você tem autorização para salvar. A instalação do projeto atende em [download.tedyhub.com](https://download.tedyhub.com/).

Cole um link, aguarde a consulta dos formatos e escolha uma opção no cartão da mídia. O navegador recebe o arquivo por um endereço temporário de uso único.

## O que a aplicação oferece

| Plataforma | Fluxo |
| --- | --- |
| YouTube, Instagram, TikTok e X | Prévia e opções de áudio e vídeo conforme os formatos disponíveis na origem |
| Spotify | Uma faixa por link. Busca uma versão correspondente no YouTube Music, com spotDL e busca no YouTube como alternativas. As opções são de áudio e usam os dados da faixa e a capa oficial quando disponível |
| Celular | Entre as opções de vídeo, MP4 compatível com H.264 e AAC-LC, até 720p e 30 fps |

A opção **Original** preserva os codecs disponíveis na origem. MP3 é exibido quando há uma fonte de áudio compatível. O fluxo trabalha com um item por vez. Links diretos de playlists do Spotify abrem a playlist no Spotify. Links de vídeos do YouTube que incluem uma playlist selecionam o vídeo.

## Executar localmente

Use Linux com Node.js 24, Python 3.12 com suporte a ambientes virtuais, [yt-dlp](https://github.com/yt-dlp/yt-dlp#installation), FFmpeg e ffprobe. Para o YouTube, instale o yt-dlp com os componentes JavaScript e mantenha o Node.js no `PATH`. Para gerar MP4 para celular, use um FFmpeg com `libx264` e AAC.

Na raiz do repositório, prepare o ambiente Python usado nas buscas do Spotify:

```sh
python3 -m venv .runtime/spotdl
.runtime/spotdl/bin/python -m pip install 'spotdl==4.6.0'
node server.mjs
```

A interface abre em [127.0.0.1:4173](http://127.0.0.1:4173/) e o endpoint de saúde responde em [127.0.0.1:4173/healthz](http://127.0.0.1:4173/healthz). A interface é servida diretamente de `dist/` e dispensa build e dependências npm. O diretório temporário deve estar montado em `tmpfs` e ter espaço suficiente para a conversão.

### Configuração

| Variável | Padrão | Uso |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Endereço em que o servidor HTTP escuta |
| `PORT` | `4173` | Porta da aplicação |
| `TMPDIR` | `/dev/shm` | Diretório temporário em `tmpfs` |
| `YT_DLP` | `yt-dlp` | Nome ou caminho do executável do yt-dlp |
| `SPOTDL_PYTHON` | `.runtime/spotdl/bin/python` | Interpretador Python com spotDL e ytmusicapi |
| `ONDA_ORIGIN` | `https://download.tedyhub.com` | Origem consultada por `monitor.mjs` |

## Estrutura

- `dist/` contém HTML, CSS, JavaScript e ícones da interface.
- `server.mjs` atende a interface, consulta formatos, prepara mídias e entrega os arquivos.
- `media-options.mjs` seleciona as opções oferecidas a cada dispositivo.
- `spotify.mjs`, `spotify-search.py` e `spotdl.mjs` resolvem a faixa solicitada e buscam uma fonte correspondente.
- `process.mjs` executa subprocessos com limite de tempo e cancelamento em grupo.
- `monitor.mjs` testa disponibilidade, prévia, conversão e entrega.

Para instalar o serviço, testar o fluxo completo e consultar os limites e os endpoints, veja o [guia de operação](docs/operacao.md).
