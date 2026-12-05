# Rustmit (branch `rustmit`, repositório WilzoZiza/rustmit)

O Rustmit é o Transmit (branch `main`, repositório WilzoZiza/transmitada) com o motor em Rust, como **app separado**:
nome, pasta de dados, instalador, entrada do Windows e atualizador próprios (os dois podem estar instalados). Mesmo
servidor e protocolo: um assiste o outro e entra no servidor do outro. Ver "Rustmit (app separado)" e
"Transmit ↔ Rustmit" nas armadilhas.

App desktop (Windows) para transmitir a tela para um grupo de amigos: até 4 telas/janelas, áudio por aplicativo,
resolução nativa até ~120 fps, servidor próprio (SFU) e atualização automática. Tudo em português do Brasil
(interface, mensagens, commits e notas de versão).

## Regras do dono do projeto
- **Nunca publicar sem perguntar**: push no GitHub, release e envio do instalador só com ok explícito do usuário.
  Commit local pode.
- **Privacidade**: commits sempre como `WilzoZiza <WilzoZiza@users.noreply.github.com>` (já está no `git config`
  do repositório). Nunca usar o nome real nem o e-mail pessoal do usuário. Antes de cada push, procurar dados pessoais
  com a lista local `.claude/privacy-patterns.txt` (fica fora do git; não copiar o conteúdo dela para arquivos versionados):
  `git grep -n -I -i -E -f .claude/privacy-patterns.txt -- . ':!*package-lock.json'` (não pode retornar nada).
- **Sem microfone**: o app é só transmissão de tela + áudio dos apps. Não adicionar captura de microfone.
- Mostrar prévias/prints antes de mudanças visuais grandes.

## Gestão de Contexto
- Uma tarefa por sessão. Se existir um arquivo `HANDOFF.md` na raiz do projeto, leia-o antes de iniciar qualquer tarefa e apague-o ou atualize-o quando a tarefa for concluída.
- Sempre que o contexto ultrapassar 50% ou concluirmos uma etapa grande, avise-me para rodar `/handoff` e `/clear` (e depois `/resumeho` na sessão nova).

## Estrutura
| Pasta | O que é |
|---|---|
| `app/main.js` | Processo principal do Electron: janela, captura (DXGI), áudio por app (spawn do AudioHelper), servidor hospedado (UPnP + firewall), atualizador, atalho global, log |
| `app/nat.js` | Abrir portas no roteador (UPnP direto via SSDP/SOAP, NAT-PMP, HNetCfg como último recurso) e diagnóstico da rede (CGNAT / dois roteadores) |
| `app/preload.js` | Ponte `window.transmitada` (IPC) para a interface |
| `app/ui/` | Interface React + Vite + Tailwind 4 + shadcn/Dice UI + Phosphor (build → `app/renderer-dist/`) |
| `app/ui/src/core/` | Lógica sem tela: `conn` (WebSocket/login HMAC), `live` (transmitir, várias telas), `watch` (assistir, liga/desliga telas), `audio` (mixer), `session` (login, hospedar, seletor, atalho, update), `theme`, `settings`, `store` (zustand), `autotest` |
| `app/ui/src/components/` | Telas; `components/ui/` são componentes do shadcn/Dice UI (copiados pelo CLI) |
| `engine/` | **Rust** (crate `windows`): gera o `AudioHelper.exe` usado pelo app. `list`/`watch`/`capture <pid>`/`cursor` (mesma linha de comando do antigo C#) e `video` (motor leve: DXGI → H.264 da placa → RTP para o mediasoup), `pad` (controles virtuais) e `input` (setas e mouse/teclado de quem joga junto). `engine/hook/` = `rustmit_hook.dll` (mouse separado: entra no jogo) |
| `audio-helper/` | C# (.NET 8) antigo, substituído pelo `engine/` (fica de referência; não vai mais para o instalador) |
| `server/server.js` | Servidor (Node + mediasoup): login, presença, SFU. O app embute uma cópia (`app/embedded-server.js`, gerada no build) |
| `server/deploy/install.sh` | Instalação numa VPS Ubuntu (ver `GUIA-SERVIDOR.md`) |

## Comandos (rodar em `app/`, Node em `C:\Program Files\nodejs`)
```bash
npm run build:renderer          # copia o server.js e compila a interface (vite)
npx tsc --noEmit -p tsconfig.json   # checar tipos (os erros em components/ui/ podem ser ignorados)
./node_modules/electron/dist/electron.exe . --profile=teste   # rodar em perfil separado
```
- Helper (Rust): `npm run build:engine` (em `app/`; precisa do `cargo` em `~/.cargo/bin`) compila o workspace `engine/`
  e copia o `AudioHelper.exe` e a `rustmit_hook.dll` para `app/resources/audio-helper` (feche instâncias do app antes: o
  .exe fica travado). Testes: `cd engine && cargo test --release --workspace`. `app/resources/` fica fora do git e é a mesma pasta na `main`: voltando
  de lá, rodar o `build:engine` de novo (a main põe o AudioHelper em C# ali; o `pad-helper` dela não entra no instalador daqui).
- O repositório é LF: Python no Windows reescreve o arquivo inteiro com CRLF (abrir com `newline=""` ou em binário).
- Instalador: gerar no **C:** (o D: já ficou cheio):
  `npx electron-builder --win nsis --publish never "-c.directories.output=$(cygpath -w "$LOCALAPPDATA")\transmitada-build"`

## Testes automáticos
Servidor de teste em outras portas (a porta 7000 pode estar ocupada pelo servidor real do usuário):
```bash
cd server && PUBLIC_IP=127.0.0.1 PASSWORD=teste123 PORT=7100 RTC_PORT=41000 TRANSMITADA_CONFIG=<arquivo no scratchpad> node server.js
```
App com `TRANSMITADA_AUTOTEST=<modo> TRANSMITADA_SERVER=127.0.0.1:7100 TRANSMITADA_PASSWORD=teste123` e `--profile=<nome>`.
Modos: `host`, `viewer`, `restart` (parar/iniciar/trocar codec), `alter` (alterar ao vivo), `multihost` + `multiview`
(várias telas; `TRANSMITADA_SRC=4` no host completa 4 telas com janelas; o viewer testa as divisórias), `multilive`
(assiste duas pessoas ao mesmo tempo: rodar dois `host` antes), `cursorview` (conta a seta no centro do vídeo recebido;
rodar com um `host` e uma janela verde que esconde o cursor), `kick` + `kicktry` (dono tira alguém: servidor com
`OWNER_LOCAL=1`, o `kick` entra por `127.0.0.1` e o `kicktry` pelo IP da rede local), `loginsettings`, `autostart` (clica no "Abrir junto com o Windows": liga/desliga a entrada de teste; rodar 2 vezes para limpar), `avatar` (rodar duas instâncias), `mixer` (transmite, desmarca um app e liga o filtro "Esconder os desativados"; log `MIXER`), `soundszip` (começa na tela inicial; clica em Exportar e Importar .zip:
`TRANSMITADA_SOUNDS_ZIP` = .zip a importar, `TRANSMITADA_SOUNDS_ZIP_OUT` = onde exportar; sem `_OUT` exporta por cima do mesmo), `rooms` (começa na tela inicial; salas na porta do `TRANSMITADA_SERVER`, +100 ativa e
+200 desligada; testa troca de sala e novidades: usar com `TRANSMITADA_UPDATE_URL` e `TRANSMITADA_NOTES_URL`),
`update` (hospeda em teste e espera o aviso de versão nova, confere que nada baixa sozinho e clica em "Baixar": usar com
`TRANSMITADA_UPDATE_URL` + `TRANSMITADA_HOST_TEST=1`), `hostpass` (hospeda e troca a senha; rodar um `viewer` com a senha
antiga junto: ele precisa cair e não voltar), `appmix` (com um `host`: confere o som de cada app em faixa própria, abre o
mixer pela seta, mexe no volume e tira prints `mixer*`; log `APPMIX`; o som de quem assiste fica mudo no autotest; dá para
juntar um `viewer` do app instalado antigo com `--mute-audio` para conferir que ele recebe a mixagem), `padhost` + `padview` (jogar junto: o `padhost` transmite e
libera quem pedir; o `padview` usa um controle falso da Gamepad API, pede, aperta o A e sai; rodar o `padhost` com
`TRANSMITADA_PAD_FAKE=1` para o helper fingir o driver; logs `PAD` e `[controle] got/rumble`), `padslots` (números fixos:
rodar com `TRANSMITADA_PAD_FAKE=1,p0` (finge um controle do PC no jogador 1) e dois `padview` com `TRANSMITADA_NICK`
diferentes; o 1º vira jogador 3, o 2º jogador 2, depois trocam; derrubar um `padview` (timeout) e abrir de novo com o mesmo
apelido testa o lugar guardado; log `PADSLOT`, prints `pad-hud`/`pad-guardado`/`pad-voltou`), `soundspack` (começa na
tela inicial; "Baixar pacote" de `TRANSMITADA_SOUNDS_PACK_URL`; log `PACOTE`), `inputhost` + `inputview` (mouse e
teclado: o `inputhost` libera todo mundo que entra; o `inputview` põe a seta no meio do vídeo, clica, duplo clique,
direito, roda, digita "oi", arrasta e sai; um 2º `inputview` com "2" no `TRANSMITADA_NICK` fica parado mais abaixo e
os dois logam a seta do outro. Os cliques caem no meio do monitor principal: abrir antes uma janela de teste por cima
(TopMost) que registra cliques/teclas. `TRANSMITADA_INPUT_CAPTURE=1` no host deixa as setas aparecerem na captura e nos
prints; log `MOUSE` e `[mouse]`; `TRANSMITADA_INPUT_HOOK=1` no `inputhost` liga o "Mouse separado": no lugar da janela
de teste, rodar o jogo falso `engine/target/release/examples/fakegame.exe <log> <segundos>` (`cargo build --release -p
rustmit-hook --example fakegame`), que registra o que chega, a seta que o jogo vê, o foco e a seta real), `theater`, `picker`, `livepicker`, `settings`, `themeedit`, `home`, `fpsbench`, `hostserver`.
- `TRANSMITADA_NATIVE=1` faz o `host`/`multihost`/`restart`/`alter` transmitir a tela principal pelo motor leve.
- Com `TRANSMITADA_AUTOTEST` a janela abre centralizada no monitor principal (o usuário usa o outro enquanto testa).
- `TRANSMITADA_SHOT=<pasta>` salva prints (`T.shot("nome")` no autotest). `TRANSMITADA_ANIM=1` abre uma janela de
  animação para medir fps. `TRANSMITADA_UPDATE_URL` aponta o atualizador para um feed de teste
  (funciona até sem empacotar: cache separado `transmitada-updater-teste` e instalação só simulada);
  `TRANSMITADA_NAT_FAKE=<cgnat|double|unknown|direct>,<0|1>` (com `TRANSMITADA_HOST_TEST=1`) simula a rede e se as portas
  abriram; o modo `hostserver` salva o print `servidor` do cartão. `TRANSMITADA_UPDATE_AUTOCLICK=1` simula o clique na notificação de "atualização pronta" (app na bandeja).
- Resultados ficam em `%APPDATA%\Rustmit-<perfil>\rustmit.log` (linhas `HOST`, `VIEWER`, `CICLO`, `MULTI`...).
  `interface caiu: crashed 143` e o erro de AudioContext no fim são só o `timeout` matando o processo.
- Apagar os perfis de teste (`%APPDATA%\Rustmit-<perfil>`) depois. Perfil de teste novo copia o `Transmitada-<perfil>`
  se existir (`TRANSMITADA_COPY_FROM=<pasta>` troca a origem; uma pasta que não existe = começar do zero).
- Log do Rustmit real do usuário: `%APPDATA%\Rustmit\rustmit.log` (o do Transmit: `%APPDATA%\Transmitada\transmitada.log`).

## Publicar (só com ok do usuário)
1. Subir a versão em `app/package.json`, commit, conferir dados pessoais, `git push`.
2. Build do instalador (acima), testar o `win-unpacked` empacotado.
3. Release em **WilzoZiza/rustmit** com 4 arquivos: `Rustmit-Setup-X.exe`, `.blockmap`, `latest.yml` e uma cópia
   `Rustmit-Setup.exe` (link fixo do README). O atualizador depende do `latest.yml` + `blockmap`. Notas em português.
   Push: `git push rustmit rustmit:main` (remoto `rustmit`; a branch local `rustmit` é a `main` de lá).
4. Acompanhar o log do usuário até aparecer `Rustmit X iniciado`.

## Armadilhas já resolvidas (não desfazer)
- Captura de tela: `disable-features=AllowWgcScreenCapturer` (DXGI). Com o WGC a captura trava em ~60 fps.
- Pedir mais de 120 fps faz o Chromium cair para 30: limite fixo em 120.
- Produtores mediasoup com `stopTracks: false` (senão "track ended" ao reiniciar/trocar codec).
- Configurações recarregadas sempre passam por `withDefaults` (senão `audioApps`/`q` somem).
- Seletor de cor do Dice UI só aplica mudança com o popover aberto (ao montar ele "arredonda" a cor).
- Componentes do Dice UI usam a API do Base UI: `tooltip.tsx` e `popover.tsx` foram adaptados para aceitar
  `render`/`nativeButton`/`delay`/`container`. Não sobrescrever com o CLI sem reaplicar.
- `resizable.tsx` (divisórias) foi adaptado para mostrar os filhos do `ResizableHandle` (o original os descartava).
  A linha da divisória é ajustada por `useSeparatorLines` (`WatchPanel.tsx`) para cobrir só a área do vídeo.
- Sliders do player (`media-player.tsx`): o `data-slider` (área de clique ampliada via `::before`) fica no
  `SliderPrimitive.Control`, não no `Root`. No Base UI o arraste é tratado no Control; com a camada no Root o volume
  não mexia com o mouse. Volume com `step={0.01}` (o 0.1 do Dice UI andava em "níveis"); `sliderClassName` muda só o
  slider. Modo teatro: sem a barra, só o botão de volume no canto inferior esquerdo (`clickToOpen`: o clique abre/fecha o
  slider em vez de tirar o som; mudo pelo M; some com o mouse parado;
  sai do teatro com T, Esc, o botão "Sair do modo teatro" no canto inferior direito ou o do painel da sala). Autotest `theater` loga `TEATRO barra:`.
- HUD do player (1.3.10+): `MediaPlayer live hideDelay={3000}` esconde barra, cantos do teatro e etiquetas das telas
  (`data-hud`) com 3 s de mouse parado, junto com o cursor. Sem o `live` o autoHide do Dice UI só esconde com a mídia tocando (o `<audio>` do player
  fica "pausado"). Não some com o mouse em cima de um controle/`data-hud` nem com painel aberto (`useMediaPlayerHold`:
  volume do teatro aberto, painel "Assistindo"). Autotests `theater`/`multilive` logam `HUD ...`.
- Volume de cada pessoa (assistindo 2+): botão no canto inferior direito de cada tela (`PersonVolume`, `data-hud`,
  aparece no hover da tela; passar o mouse no botão abre o slider com a %; clique silencia), além do painel "Assistindo".
  Fica no canto do vídeo de verdade (fora das faixas pretas) e sobe acima de qualquer `media-player-controls` (barra,
  botões do teatro). Para o `pointerdown` (senão arrastar o slider arrasta a tela). Autotest `multilive` loga o canto.
  **Só vale assistindo 2+** (é quando ele tem controle: este botão, o canal "Tudo" do mixer e o slider do painel
  "Assistindo"); com uma pessoa só, o volume geral faz esse papel. Antes, um amigo abaixou uma pessoa para 0%, a outra
  parou de transmitir e o som ficou mudo sem nenhum controle à vista (o 0% fica salvo e valia até em outro dia). Autotest
  `multilive` loga o som com a primeira em 0% antes/depois de a outra parar e quando ela volta.
- Mudo (pessoa e cada app no mixer): lembrado na sessão por apelido (+ exe) em `watch.ts` (`mutes`), para voltar igual
  quando a transmissão cai/reinicia (o volume já vinha do `personVol`/`watchAppVol`). Autotest `appmix` com o `host`
  fechado e aberto de novo com o mesmo `TRANSMITADA_NICK` loga `APPMIX depois de reiniciar`.
- Esperar quem caiu voltar: o servidor manda o `liveEnded` ANTES da lista nova de transmissões; o `checkPending` ignora
  as transmissões que já acabaram (`ended` em `watch.ts`). Sem isso ele achava a transmissão velha do mesmo apelido e
  mostrava "Erro: Essa transmissão já acabou" em vez de reconectar sozinho.
- O CLI do shadcn importa `cn` de `"cn"` e ícones de `lucide-react`: o `vite.config.ts` aponta esses imports para
  `lib/utils.ts` e para a ponte `lib/lucide-phosphor.tsx` (ícones Phosphor).
- Atualização: o instalador assistido não reabre o app no modo silencioso; um "relançador" no `main.js` faz isso.
- Cantos "Cortado": `.chamfer` (corte grande, segue a intensidade) só em painéis/janelas; botões, etiquetas e linhas
  usam `.chamfer-sm` (corte limitado a 6px); `Kbd` e textos miúdos sem corte (senão a tecla some).
- Temas: não há mais ajuste "por cima" de tema pronto. Qualquer ajuste vai para o Personalizado (`editTheme` em
  `core/settings.ts`); `migrateTheme` converte configurações antigas (`accent`/`corners`/`radius` soltos e o tema
  "Claro", removido a pedido do usuário: não recriar).
- Reconexão: só uma conexão que chegou a entrar pode disparar "close"/`reconnectLoop` (antes, cada tentativa que
  esgotava o tempo abria outro ciclo e o nome aparecia repetido). O servidor troca conexões repetidas da mesma
  instância (`cid`) ou, em versões antigas, do mesmo apelido + IP.
- Bandeja: fechar a janela só a esconde (`closeToTray`, padrão ligado); a flag `quitting` precisa ser ligada antes de
  qualquer saída de verdade (Sair, `before-quit`, `quitAndInstall`, `session-end`), senão a janela "foge" para a bandeja.
  Para testar o X, mandar `WM_SYSCOMMAND/SC_CLOSE` para a janela: o `window.close()` da página pula o evento `close`.
- Servidor: faixas por espaço (`v0`..`v3`, `audio`); consumo incremental com compatibilidade para versões antigas.
- Divisórias entre telas (`Split` no `WatchPanel.tsx`, `react-resizable-panels` v4 via `components/ui/resizable.tsx`):
  `Panel`/`Group` com `overflow: visible` (senão a tela arrastada para reordenar fica cortada). Tamanhos em
  `settings.splits` (`g<n>` = linhas e `g<n>r<i>` = cada linha, por número de telas); duplo clique volta ao `defaultSize`.
- Modo Bapo (CGNAT/IPv6/DuckDNS) foi **removido** na 1.3.0 a pedido do usuário: hospedar é só IPv4 + UPnP. As chaves
  antigas (`mode`, `duckDomain`, `duckToken`) são apagadas no `loadSettings`. A branch `bapo` continua guardada.
  O `server.js` ainda aceita `IPV6`/`cfg.ipv6` (útil numa VPS). Teste de hospedar: `TRANSMITADA_HOST_TEST=1`
  (+ `TRANSMITADA_HOST_PORT`/`_RTC`), sem mexer no roteador nem no firewall.
- `settings:set` com valor `null` apaga a chave do settings.json.
- Assistir várias pessoas: `watch.lives` (uma por transmissão; telas com `key` = `<liveId>:<espaço>`). Servidor 1.1.2+
  responde `features: ["multiwatch"]` no login e aceita `liveId` em consume/resume/pause/stopWatching; com servidor
  antigo (`canMulti()` falso) "assistir junto" vira troca. O som de cada pessoa toca no próprio `<audio>`; o do player é
  só o volume geral (volume final = geral × o da pessoa, salvo em `settings.personVol` pelo apelido; o da pessoa só
  conta com 2+ transmissões abertas).
- Cursor de jogo: quando um jogo esconde o cursor, o WebRTC do Chromium desenha a seta padrão no lugar (fica parada no
  meio da tela) e guarda essa imagem até o cursor mudar. O `getDisplayMedia({cursor:"never"})` é ignorado. Solução:
  `AudioHelper cursor` (só com transmissão ligada e `hideGameCursor` ligado) deixa a seta do sistema transparente com
  `SetSystemCursor` enquanto o cursor está escondido e a interface recaptura a tela (`recaptureForCursor`); quando a
  seta padrão volta, recaptura de novo. A captura antiga precisa parar ANTES da nova, senão o Chromium reaproveita o
  mesmo capturador (com a seta velha). Marcador `cursor-blank` no userData devolve a seta se o app cair.
- Novidades (notas da versão): o atualizador usa `fullChangelog` (GitHub: lista de { version, note } em HTML; feed
  genérico de teste: `releaseNotes` do latest.yml em markdown). `noteTopics` no `main.js` transforma cada item da
  lista em { t: título em negrito, d: resto } — **escrever as notas de release como lista com o título em negrito**.
  Guardadas em `settings.updateNotes` ao baixar; a versão nova mostra as próprias (senão busca a release no GitHub;
  `TRANSMITADA_NOTES_URL` troca por um JSON { body } de teste). Interface: versão no topo (pontinho até ver,
  `settings.notesSeen`), "O que muda" no cartão de atualização e submenu "O que muda na X" na bandeja. Nada abre sozinho.
- Seletor de salas: `settings.rooms` (máx. 12, guardadas no login; o servidor do próprio PC fica fora). `core/rooms.ts`
  espia cada sala com o pedido `peek` do servidor (prova HMAC, sem entrar, feature `peek`); servidor antigo só aparece
  como "ativa". Só as ativas aparecem (tela inicial e botão "Trocar de sala" na barra de baixo).
- Cursor de jogo, alvo: a interface manda `srcIds` no `tray:state`; o `main.js` guarda o `display_id` de cada fonte
  (`capture:sources`) e manda ao helper `targets w:<hwnd> r:<x>,<y>,<w>,<h>` (pixels físicos via `dipToScreenRect`). O
  helper só deixa a seta transparente se a janela em primeiro plano for uma janela transmitida ou estiver num monitor
  transmitido. Log: `[cursor] alvos:`, `jogo escondeu o cursor`, `seta devolvida`.
- Atualizador (1.3.1+): `autoDownload = false`. Achou versão nova → estado `available` (cartão na barra lateral com
  "Baixar"/"Agora não", aviso na interface (some em 12 s, com X para fechar antes: último parâmetro `closable` do `toast`), item "Baixar a versão X" na bandeja, notificação se a janela estiver
  escondida). "Baixar" (`update:download`) procura de novo e baixa a mais recente; se saiu uma versão depois da já
  baixada, `autoInstallOnAppQuit` desliga até baixar a nova. Baixada → `ready` e aviso pedindo para reiniciar.
- Senha do servidor hospedado: `host:password` reinicia o servidor nas mesmas portas com a senha nova (todos caem, a
  pedido do usuário); `changeHostPassword` (`session.ts`) entra de novo sozinho. Botão "Senha" no cartão "Seu servidor".
- Seletor de salas: a sala atual aparece no topo marcada "conectado"; sem `settings.rooms`, o `settings.server` antigo
  entra na lista (`savedRooms`).
- Ícone do usuário: 96 px (corte no centro) em data URL em `settings.avatar`; vai no `login` e no `setAvatar`, e o
  servidor (feature `avatar`) repassa na lista `users`. O `Avatar` procura pelo apelido; servidor antigo = só você vê.
- Portas do servidor hospedado (1.3.2+): `nat.js` fala direto com o roteador; o `HNetCfg.NATUPnP` do Windows falhava
  com o UPnP do roteador ligado (depende de serviços/descoberta de rede). O IP WAN do roteador comparado com o público
  dá `info.nat` (`direct`/`cgnat`/`double`/`unknown`); o cartão "Seu servidor" explica a causa e linka a página do
  roteador (o `setWindowOpenHandler` só aceita `http://` para IP de rede local). IP público nunca vai para o log.
  `stopHosting` espera fechar as portas antes de reabrir (troca de senha/IP).
- Codec ao transmitir: escolher pelo `device.sendRtpCapabilities` (o `rtpCapabilities` é o de RECEBER). PC que
  decodifica H264 mas não codifica dava "no matching codec found"; agora cai para VP9/H264/VP8 e avisa.
- Atualizador (1.3.3+): `FreshGitHubProvider` (`main.js`) descobre a última versão pelo redirecionamento de
  `releases/latest/download/latest.yml` (sem cache). O `github.com/<repo>/releases/latest` padrão do electron-updater
  ficou minutos respondendo a versão antiga depois da release da 1.3.2 ("Procurar atualização" não achava nada).
- Sons de aviso (`core/sounds.ts`): só "alguém começou a transmitir", "você entrou/saiu do ar" e, opcional
  (`settings.soundsPresence`, **ligado por padrão desde a 1.3.8**: desligado o usuário achou que era bug), "alguém entrou/saiu". Pedido do usuário: **pouquíssimos lugares**,
  nada de som em clique/hover. Padrões em `ui/public/sons/*.wav` (placeholders gerados por código); arquivo com o mesmo
  nome em `%APPDATA%\Transmitada\sons` substitui (IPC `sounds:get`). Sons de jogos (ex.: Cyberpunk) só nessa pasta
  local, nunca no repositório/instalador; o pacote do usuário fica só como arquivo `Sons-do-Transmitada.zip` na release
  **`sons`** do GitHub (separada, nunca marcada como latest) e o botão "Baixar pacote" (`sounds:pack`, `net.fetch`; teste com
  `TRANSMITADA_SOUNDS_PACK_URL`) importa igual ao .zip. Volume dos sons começa em **5%** (`SOUND_VOL_DEFAULT`). Saída/volta em menos de 3 s (reconexão, troca de codec) não toca. Log: `[som]`.
  Para passar os sons aos amigos: **Exportar .zip / Importar .zip** em Configurações → Sons de aviso (`sounds:export`/
  `sounds:import` no `main.js`, zip sem dependências em `app/zip.js`, `importSoundsZip`; importar troca só os sons que estão no .zip e apaga
  o mesmo som com outra extensão). Os "Sons da sala" (o servidor manda os sons de quem hospeda) foram deixados de lado a
  pedido do usuário; o código está guardado na branch local `sons-sala`, sem testar.
  Som `atualizacao` só quando a pessoa clica em "Procurar agora" e acha versão nova (`checkUpdate`); a busca
  automática não toca (pedido do usuário). No PC do usuário ele é o "Wanted by NCPD" (som 12 do pacote).
- Hospedar com as portas já em uso neste PC (outro Transmitada hospedando, até um perfil de teste): `busyPorts` no
  `startHosting` recusa ANTES de mexer no roteador. Antes, o `upnpAdd` (erro 718) apagava e recriava o mapeamento do
  servidor que já existia e derrubava os amigos conectados. TCP é testado em `::` e `0.0.0.0` (o servidor escuta em
  `::`; só com 0.0.0.0 o Windows deixava passar). Se o servidor não liga depois de abrir as portas, elas são fechadas.
- Tirar da sala: só o **dono** = conexão vinda do próprio PC (loopback) num servidor com `ownerLocal` (o app liga ao
  hospedar; servidor avulso com `OWNER_LOCAL=1`; numa VPS ninguém é dono). Login responde `owner` e a lista `users`
  traz `owner` (coroa na lista de online). Pedido `kick { id }` → o tirado recebe `removed` { by }, volta para a tela
  inicial sem reconectar. **Sem bloqueio** para voltar (pedido do usuário): pode entrar de novo na hora. O app 1.3.3 não
  conhece `removed` e reconecta sozinho. O handler de `close` ignora saídas de propósito (`conn.wanted` falso).
- Iniciar com o Windows: entrada em `HKCU\...\CurrentVersion\Run` com o nome `Transmitada` (perfil de teste =
  `Transmitada-<perfil>`, app sem empacotar = `Transmitada-dev`: nunca mexer na do app instalado) e o argumento
  `--autostart` (abre escondido na bandeja se `closeToTray`; com `autoLogin` entra/hospeda sozinho). O estado vem do
  próprio registro (`reg query`; o `getLoginItemSettings` do Electron só acha a entrada com o nome padrão = AppUserModelId),
  incluindo "desativado no Gerenciador de Tarefas" (`StartupApproved\Run`, primeiro byte ímpar). Não pôr aspas nos
  `args` do `setLoginItemSettings` (o Electron já põe). `build/installer.nsh` apaga a entrada só na desinstalação de
  verdade (`${isUpdated}` falso), nunca na troca de versão do atualizador. Log: `[inicio]`.
- Mixer de quem assiste (1.3.12+): além da mixagem (`audio`), quem transmite manda o som de cada app (um por exe) numa
  faixa própria `a:<n>` (`audio.ts` `appOutputs` → `live.ts` `syncAppProducers`, só com a feature `appaudio` do servidor e
  `info.appAudio` no `startLive`). O servidor manda para cada espectador só o que ele entende: `consume` com `appAudio: true`
  recebe as faixas dos apps e não a mixagem; app antigo só a mixagem. Interface: seta (`MixerToggle`) ao lado do volume
  geral (barra e teatro) abre o `MixerPanel` (faders em pé com ícone; nome só no tooltip, a pedido); volume final = geral ×
  pessoa (só com 2+) × app, salvo em `settings.watchAppVol[apelido][exe]`. Apps desmarcados por quem transmite não viram faixa.
  `consume` é um de cada vez (fila no app `consumeQueued` e no servidor `v.lock`): faixas chegando em rajada consumiam o
  mesmo produtor duas vezes e o último "consume" apagava as telas. Captura de app que termina só fecha a faixa depois de 5 s.
- Desempenho do áudio (1.4.1+): o `AudioHelper capture` junta ~20 ms por escrita e **não escreve silêncio** (pacote
  marcado SILENT ou só zeros); o `pcm-worklet.js` toca zeros quando falta PCM. Cada pedaço passa pelo processo principal
  e pela interface: antes, 4 apps calados custavam ~20% de um núcleo só no principal. A lista de apps vem de um
  `AudioHelper watch` aberto (confere a cada 2 s, escreve só quando muda; fecha 30 s depois do último `audio:apps`) em
  vez de um processo .NET por consulta (~0,35 s de CPU a cada 4 s). O `AudioContext` é suspenso no `stopAllCaptures`.
  O autotest loga `buracos no som (10 s)` junto com as faixas dos apps (1 no começo da captura é normal; com som
  contínuo deve dar 0). Medido (Ryzen 5 5600GT + RX 7600, 1080p60 H264 AMF): o resto do custo de quem transmite é o
  caminho de vídeo do Chromium (captura DXGI → CPU → codificador; ~1 núcleo no processo da GPU + ~0,6 no renderer).
- PC apertado (1.4.1+): `degradationPreference = "maintain-resolution"` em todas as telas e nos dois modos
  (`keepResolution` no `live.ts`). Com "balanced" (o antigo "Fluidez") o WebRTC cortava a resolução para 720p/540p
  ("Limitado por: CPU/placa de vídeo") mesmo com 100 fps; pedido do usuário: manter 1080p e perder fps. O `contentHint`
  da faixa continua seguindo o "Priorizar". Teste: `TRANSMITADA_FIELDTRIALS=WebRTC-ForceSimulatedOveruseIntervalMs/1-3000-50/`
  simula a sobrecarga (aperta sem parar: o fps cai até ~12, a resolução tem que ficar); log `degradação:`.
- Nome (1.4.0+): o app aparece como **Transmit** (`NAME` no `main.js`, `productName`), mas por dentro continua
  **Transmitada** (`ID`): pasta de dados `%APPDATA%\Transmitada` (definida à mão: com o `productName` novo o Electron
  usaria `%APPDATA%\Transmit` e todo mundo perderia login/configurações), `executableName` = `Transmitada.exe`, entrada
  `Run`, regras do firewall, descrição no UPnP, `appId`, nome do pacote (`transmitada`, cache do atualizador) e o
  `artifactName` `Transmitada-Setup-X.exe` (o relançador da 1.3 espera o processo `Transmitada-Setup*` terminar antes de
  reabrir o app). Repositório continua `WilzoZiza/transmitada`. Códigos de tema saem `TRANSMIT-TEMA:` e os antigos
  `TRANSMITADA-TEMA:` ainda entram. Não renomear nada disso sem pensar na atualização de quem está na versão antiga.
- Rustmit (app separado, 1.0.0+): `NAME`/`ID` = `Rustmit`, `appId` `br.rustmit.app`, pacote `rustmit`, `Rustmit.exe`,
  `%APPDATA%\Rustmit`, entrada `Run` `Rustmit`, regras `Rustmit (*)` no firewall, `GH_REPO` = `rustmit`. Na primeira
  vez (sem `settings.json`) `copyFromTransmit` copia `settings.json` + `sons` de `%APPDATA%\Transmitada` (tira as notas
  e põe `lastVersion` = versão atual); log `[dados]`. O `installer.nsh` NÃO apaga nada do Transmit. Mesmas portas
  (7000/40000): o `busyPorts` impede os dois de hospedarem juntos (o segundo entra no servidor do primeiro, abaixo). O pacote de sons continua na release `sons` do
  transmitada. Variáveis de teste continuam `TRANSMITADA_*`. Mudanças da `main` entram por merge (conflitos nos nomes).
  Identidade visual própria: logo animado `ui/public/logo-rustmit.png` (APNG 128 px do GIF, recorte seguindo o rosto),
  ícone `build/icon.*` no quadro do sorriso e tema padrão **Rustmit** (`DEFAULT_THEME` em `core/theme.ts`; verde da
  jaqueta + ciano do visor). Quem escolheu outro tema no Transmit continua com ele ao copiar os dados.
- Transmit ↔ Rustmit (próxima versão: Rustmit 1.0.5 / Transmit 1.4.6): **um app entra no servidor do outro**.
  `server/server.js` é **igual nas duas branches** (o Transmit também tem o `plainProduce`/`plainStats` e a feature
  `plain`, sem usar): mudou o servidor numa, leva para a outra no mesmo commit. Cada app só usa o que o servidor
  anuncia em `features` e cai para o modo antigo sem a feature (ex.: o Rustmit num servidor sem `plain` transmite pelo
  WebRTC). Mesmo PC: se as portas já estão ocupadas ao hospedar, o `startHosting` devolve `busy` { port, other,
  passwords } (a senha vem do `settings.json` do outro app, `OTHER` no `main.js`: no Rustmit = Transmitada/Transmit, na
  main = Rustmit; perfil de teste olha o perfil de mesmo nome) e o `joinLocalServer` (`session.ts`) confere com `peek`
  e entra em `127.0.0.1:<porta>` como dono, sem o cartão "Seu servidor". Apelido que já está na sala vira
  "apelido (Rustmit)"/"apelido (Transmit)" (com o mesmo apelido um app esconde a transmissão do outro como "sua");
  `sharedNick` guarda o apelido de verdade para trocar de sala. `hostEnabled` continua ligado: na próxima vez hospeda
  ou entra de novo. Autotest `hostjoin` (com o outro app hospedando no mesmo `--profile` e `TRANSMITADA_HOST_TEST=1` +
  `TRANSMITADA_HOST_PORT`/`_RTC` iguais): loga `JUNTO` e transmite.
- Motor leve (Rust, **ligado por padrão no Rustmit**: `settings.nativeEngine !== false`, caixa "Motor leve (beta)" na qualidade): a
  tela principal (`v0`) vai por `AudioHelper video` = DXGI Desktop Duplication → cursor desenhado por shader →
  VideoProcessor BGRA→NV12 → MFT H.264 da placa (assíncrono, CBR, baixa latência, sem B-frames) → RTP (RFC 6184, MTU
  1180, pacing) para um `PlainTransport` do mediasoup (pedido `plainProduce`, feature `plain` do servidor). Quem assiste
  recebe por WebRTC normal. Só para **tela inteira**, com servidor no mesmo PC ou na rede local (RTP sem criptografia;
  servidor remoto precisaria de porta UDP aberta + SRTP: não feito). Telas extras continuam pelo Chromium. Se o motor
  falha ao começar ou cai, volta para o WebRTC com aviso. Medido (1080p60, RX 7600): o app transmitindo caiu de ~90% para
  ~28% de um núcleo; buffer de quem assiste ~9 ms. Detalhes que não desfazer: filtrar NAL 9/12 (o filler do CBR da AMD
  enchia o RTP), pacing nos quadros-chave (sem ele havia NACK/reenvio), SPS/PPS antes de cada quadro-chave, PLI/FIR pedem
  quadro-chave e NACK reenvia (anel de pacotes). Monitor girado: o quadro da duplicação vem na orientação do painel e o
  shader gira (`m.x` no cbuffer). Cursor escondido por jogo: o DXGI já diz `Visible=false`, sem seta fantasma (não
  precisa do truque do `SetSystemCursor`). Resolução/orientação mudou → motor sai com `tela mudou: LxA` e a interface o
  reinicia com o tamanho novo. stdin do motor: `key`, `kbps N`, `cursor 0|1`; stdout: `ready {...}` e `stats {...}`/s.
- AudioHelper em Rust: mesmo protocolo do C#; exe de ~480 KB (antes 41 MB), `list` 0,12 s (antes 0,7 s), memória
  ~10 MB por processo (antes ~50–60 MB). CRT estático (`engine/.cargo/config.toml`).
- Jogar junto (Rustmit 1.0.1+ / Transmit 1.4.2+, feature `pad` do servidor): quem assiste pede ("Pedir para jogar" no painel "Na sala"),
  quem transmite libera na faixa "Jogar junto" do `LivePanel` (ou no aviso) e cada pessoa liberada vira um controle de
  Xbox 360 virtual no PC de quem transmite (`AudioHelper pad`, crate `vigem-client`; precisa do driver **ViGEmBus**
  instalado só nesse PC; sem ele o helper responde `nodriver` e a interface linka o download). Até 4 (o servidor dá os
  números 0..3 em `l.pads` e manda `pad` na lista `viewers`/`room`). Quem assiste lê o controle pela Gamepad API a cada
  4 ms (`core/pad.ts`, mapeamento "standard" → XInput, eixo Y invertido, passos de 64) e manda `pad { l, s }` **sem
  resposta** (tratado antes do roteamento de métodos no `server.js`) quando muda + a cada 0,5 s; o helper solta os
  botões depois de 1,5 s sem nada (`solto`). Vibração do jogo: helper `rumble` → `padFx` → `padRumble` → `vibrationActuator`.
  Hoje vai pelo WebSocket (TCP); dá para trocar por DataChannel do mediasoup se o atraso incomodar. Teclado/mouse: não feito.
  Controle sem mapeamento `standard` (ex.: 8BitDo em modo DirectInput, "Unknown Gamepad (Vendor: 2dc8 ...)") manda
  botões/eixos fora do lugar (analógico parado = "todo para cima"): o app não manda nada e pede o modo Xbox/XInput
  (`pad.odd`). O controle só aparece na Gamepad API depois de um botão com a janela em foco. Teste com controle de
  verdade: autotest `padreal` (60 s logando `PAD real`; o `padhost` com `TRANSMITADA_PAD_FAKE=1` loga `got <n> <botões> lt= rt=`).
  `TRANSMITADA_PAD_SECS` alonga o `padreal`/`padview`. O Chromium só entrega o controle com a janela de quem assiste
  em foco (no teste no mesmo PC a leitura parou ao clicar no jogo): para testar um jogo no mesmo PC usar o `padview`
  (controle falso, não depende de foco). O controle virtual entra **depois** dos controles já ligados no PC de quem
  transmite (com o receptor USB do 8BitDo plugado ele foi o slot 1 do XInput) e jogo de 1 jogador (ex.: Bayonetta) só lê
  o jogador 1: quem transmite precisa desconectar o próprio controle antes de liberar. Não confiar no `get_user_index`
  do ViGEm (respondeu 0 para dois controles ao mesmo tempo). **Confirmado num jogo** com 2 amigos pela internet
  (Transmit 1.4.2, 04/12/2026). No Transmit o pad vem do `PadHelper.exe` (`npm run build:pad`); aqui do `AudioHelper`.
- Jogar junto, números fixos (Rustmit 1.0.2+ / Transmit 1.4.3+, feature `padslot` do servidor): o "jogador N" da HUD é o índice N-1 do
  XInput de verdade. O Windows dá a um controle novo o **menor índice livre**; o helper (`plug` em `engine/src/pad.rs`)
  ocupa os índices livres antes do pedido com controles temporários, liga o de verdade e tira os temporários (testado
  com o driver real: pedir 3, 1, 2, tirar o 1 e pedir de novo cai sempre no número certo). O índice que ele ganhou é
  achado por uma assinatura no analógico direito (rx = 4321+n, ry = -4321, dentro da zona morta) lida pelo
  `XInputGetState`; tem que reenviar a assinatura até aparecer (logo depois do `wait_ready` o driver descarta o estado).
  O helper manda `xi a b c d` (a cada 1 s, só quando muda: `-` vazio, `p` controle deste PC, `n` o nosso) e abre assim
  que alguém está na sala (a HUD mostra "Controle deste PC" antes de liberar). Cada número é um controle virtual fixo:
  trocar alguém de número é só o servidor mudar quem dirige qual (`padGrant { slot }`; número de outra pessoa que joga =
  as duas trocam; quem ainda não joga não toma o lugar de ninguém). Quem **some da sala jogando** (caiu, fechou) deixa o
  lugar guardado (`pad.reserved`, o controle continua ligado e o jogo não percebe) e volta para ele sozinho ao entrar de
  novo com o mesmo apelido; "Parar de jogar"/"Tirar" não guardam. O último número de cada apelido fica em
  `settings.padSlots` (o "Liberar" do aviso usa ele se estiver livre). HUD: `PadStrip`/`PadSlot` no `LivePanel.tsx`
  (pontinho acende com o controle fora do repouso, `padActive`).
- Mouse e teclado (Rustmit 1.0.3+ / Transmit 1.4.4+, feature `input` do servidor; **jogos simples**, não FPS): quem transmite libera cada pessoa
  na linha "Mouse e teclado" da faixa "Jogar junto" (`InputRow`, `grantInput`). Cada uma ganha uma **seta própria na cor
  dela, sem nome** (pedido do usuário; cor = `cursorColor(apelido)`, igual em todo mundo). No PC de quem transmite a seta é
  uma janelinha layered por pessoa do `AudioHelper input` (`engine/src/input.rs`), por cima de tudo, sem pegar clique e
  **fora da captura** (`WDA_EXCLUDEFROMCAPTURE`); quem assiste desenha as setas dos outros por cima do vídeo
  (`RemoteCursors`, evento `cursor` do servidor) e vê a própria seta do Windows (sem atraso). A seta própria não mexe na
  seta real: no clique/roda a seta real pula para o ponto (SendInput absoluto), clica e volta 150 ms depois de soltar
  (arrastar funciona: com o botão apertado a seta real acompanha). Se quem transmite clicar nesse instante, o clique dele
  cai no ponto da outra pessoa (só uma seta real no Windows). Teclado: scancodes (`KeyboardEvent.code` → `scanOf`) para a
  janela em primeiro plano, só com o mouse de quem assiste em cima do vídeo (`InputLayer`, listener na fase de captura:
  os atalhos do player não disparam); tecla Windows bloqueada; sair do vídeo/perder o foco solta tudo; sem nada por 3 s
  com algo seguro o helper solta (`ping` a cada 1 s enquanto segura). Posição = 0..1 da área do vídeo sem faixas pretas,
  por tela (`sp` = v0..v3); o `main.js` traduz o id da fonte no alvo (`w:<hwnd>` = `DWMWA_EXTENDED_FRAME_BOUNDS`, monitor =
  `r:` em pixels físicos). **Ctrl+Alt+Backspace** (atalho global enquanto o helper está aberto) tira de todos. Injeção
  não funciona em janela de administrador (UIPI) nem em jogo com anticheat que ignora entrada injetada.
- Mouse separado (Rustmit 1.0.4+, chave "Mouse separado" na linha "Mouse e teclado", `settings.inputHook`, desligado por
  padrão): o mouse e o teclado de quem joga não mexem na seta, no teclado nem no foco de quem transmite. Técnica do
  **Bapsec** (código de um amigo do usuário para jogar Mewgenics a dois; não versionado aqui): o `input` recebe
  `hookmode 1`, acha o jogo no ponto (o alvo `w:` ou a janela de cima no ponto, `gamehook::window_at`) e injeta a
  `rustmit_hook.dll` (`engine/hook/`, cópia com nome único em `%TEMP%`, `CreateRemoteThread` + `LoadLibraryW`). A DLL troca
  na IAT do .exe e das DLLs da pasta do jogo `GetForegroundWindow`/`GetFocus`/`GetActiveWindow`/`GetCursorPos`/
  `SetCursorPos`/`GetAsyncKeyState`/`GetKeyState`/`GetKeyboardState`/`ClipCursor`/`SetCapture`/`SetForegroundWindow`/
  `SetFocus`/`SetActiveWindow` (o jogo se acha sempre em foco e lê a seta/teclas "virtuais"), subclassa a janela e
  entrega WM_MOUSEMOVE/botões/roda/WM_KEYDOWN + WM_CHAR (gerado com `ToUnicode` pelo layout deste PC) direto na window
  proc. Eventos por pipe `\\.\pipe\rustmit-hook-<pid>` (linhas `win`/`m`/`b`/`wh`/`k`/`r`, pixels físicos; a DLL converte
  pelo DPI do jogo). Quem joga junto tem prioridade no mouse do jogo por 1 s depois de mexer; entrada real com o jogo fora
  do primeiro plano é descartada. Pipe fechado (helper saiu, chave desligada) → solta tudo, desfaz a IAT/subclasse e a DLL
  sai do jogo. Recusa (`gamehook::refuse`): apps que não são jogo (lista `NOT_GAMES`, pasta do Windows, sem
  OpenGL/Direct3D/Vulkan carregado) em silêncio (`hook pula`); **anticheat** (módulo ou pasta ao lado do .exe: EAC,
  BattlEye, Vanguard...), 32 bits e falha ao entrar com aviso (`hook erro` → toast). Fora de um jogo aceito o clique/tecla
  é ignorado (nunca volta a roubar a seta). Testado com o jogo falso (seta real parada, foco falso, cliques, roda,
  arrastar, "oi", Shift+A); **falta testar no Mewgenics de verdade**. Só serve para jogo que lê a entrada pelo USER32
  (como o SDL3 do Mewgenics); Raw Input/DirectInput ainda não. Logs: `[mouse] hook ok|erro|pula|fim` e
  `%TEMP%\rustmit_hook.log` (da DLL). Ainda não está no Transmit (main).
