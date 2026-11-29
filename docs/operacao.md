# Operação do eDownload Mídia

## Verificação de uma instalação

Com o servidor ativo e yt-dlp, FFmpeg e ffprobe disponíveis, execute:

```sh
curl --fail http://127.0.0.1:4173/healthz
ONDA_ORIGIN=http://127.0.0.1:4173 node monitor.mjs
```

O monitor consulta os formatos de um vídeo curto do YouTube, solicita MP3, consome a resposta e confere o tamanho entregue. Ele descarta os bytes ao receber. O teste usa rede e pode indicar indisponibilidade da plataforma externa ou ocupação do serviço.

## Instalação com systemd

Os arquivos `onda.service`, `onda-monitor.service` e `onda-monitor.timer` são unidades de usuário. A configuração do servidor existente usa `%h/projetos/onda`, Node.js em `%h/.local/bin/node`, executáveis do yt-dlp e do FFmpeg em `.runtime/` e porta local `4175`. Ajuste os caminhos das unidades à sua instalação antes de copiá-las.

```sh
mkdir -p ~/.config/systemd/user
cp onda.service onda-monitor.service onda-monitor.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now onda.service
curl --fail http://127.0.0.1:4175/healthz
```

Use `loginctl show-user "$USER" -p Linger` para verificar se o gerenciador de usuário inicia sem login. Em uma instalação com endereço público configurado, ajuste a origem do monitor e ative o timer com `systemctl --user enable --now onda-monitor.timer`.

No servidor existente, o Cloudflare Tunnel encaminha o endereço público para `127.0.0.1:4175`. Mantenha a origem HTTP restrita ao loopback. O aplicativo usa `CF-Connecting-IP` quando a requisição vem de um proxy local confiável para aplicar limites por cliente.

## API usada pela interface

| Método e caminho | Dados e resposta |
| --- | --- |
| `GET /healthz` | Responde `ok` |
| `GET /api/onda/media-preview` | Recebe `url` e opcionalmente `device=mobile`. Retorna prévia, opções e `selectionTicket` |
| `GET /api/onda/spotify-track` | Recebe `url` de uma faixa. Retorna a fonte correspondente, opções, `selectionTicket` e `ticket` |
| `POST /api/onda/download` | Recebe JSON com `url` da fonte, índice `option`, `selectionTicket`, `spotifyTicket` quando fornecido na busca e `delivery: "browser"`. Retorna o caminho temporário de entrega |
| `GET /api/onda/file/{token}` | Entrega o arquivo uma vez, com o nome sugerido em `Content-Disposition` |

A interface consulta as opções antes de enviar o índice da escolha. A entrega expira em 30 segundos quando não é usada. O serviço limpa os arquivos da conversão na entrega, no cancelamento ou na expiração.

## Limites e diagnóstico

- Até 64 MiB por arquivo e 105 segundos de processamento por download.
- Até dois downloads e duas consultas em andamento no serviço. Por IP, há limite de um download, uma consulta e espera de 15 segundos entre downloads concluídos.
- O servidor limita as rotas de consulta e preparação a dez solicitações em dez segundos por IP. A instalação pública aplica também uma regra de limite no Cloudflare.
- A unidade do serviço define 200% de CPU, limite de 2 GiB de memória e processamento de mídia em RAM. O serviço verifica o espaço disponível antes de admitir uma conversão.
- Os registros de requisição incluem rota, status, duração e concorrência. Consulte `journalctl --user -u onda.service` para o servidor e `journalctl --user -u onda-monitor.service` para o monitor.
- Para falhas de prévia ou conversão, confira se a mídia está disponível na origem, o limite de tamanho e as versões de yt-dlp, FFmpeg e Node.js. Para falhas na busca do Spotify, confira também o interpretador Python e a disponibilidade das fontes consultadas.
