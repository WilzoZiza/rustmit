# Rustmit (encerrado)

> **O Rustmit virou o *Modo leve* do [Transmit](https://github.com/WilzoZiza/transmitada)** (versão 1.5.0 em diante):
> o mesmo motor em Rust, agora como uma opção que já vem ligada. Instale o Transmit e pode desinstalar o Rustmit.
> **⬇ [Baixar o Transmit](https://github.com/WilzoZiza/transmitada/releases/latest/download/Transmit-Setup.exe)**
>
> Este repositório fica só como histórico e não recebe mais versões.

<img src="app/build/icon.png" width="96" align="right" />

**O Rustmit existe para ter melhor desempenho.** É o [Transmit](https://github.com/WilzoZiza/transmitada) com um
**motor em Rust**: a sua tela vai da placa de vídeo direto para o servidor, quase sem usar o processador, e sobra mais
PC para o jogo. É um app separado: dá para ter os dois instalados, e quem
usa o Rustmit assiste e é assistido normalmente por quem usa o Transmit (mesmo servidor, mesmo convite).

Na primeira vez que abre, o Rustmit copia o seu login, as configurações e os sons do Transmit (se ele estiver
instalado). Depois disso cada app segue o seu.

## O que muda em relação ao Transmit
- **Motor leve, ligado por padrão**: a tela principal sai da placa de vídeo (DXGI → H.264 da placa → servidor), sem
  passar pelo Chromium. Medido em 1080p60: o app transmitindo caiu de ~90% para ~28% de um núcleo do processador, e o
  atraso de quem assiste ficou menor.
- Vale quando você transmite **um monitor inteiro** e o servidor é **o seu PC ou um PC da sua rede**. Numa janela, nas
  telas extras ou num servidor de fora, o Rustmit usa o caminho normal do Transmit sozinho. Se o motor falhar, ele
  também volta para o caminho normal e avisa. Dá para desligar em *Qualidade → Motor leve*.
- **Som de cada app mais leve**: o ajudante de áudio foi reescrito em Rust (de 41 MB para menos de 1 MB, abre mais
  rápido e usa bem menos memória).
- Testado com placa AMD. Placas NVIDIA e Intel devem funcionar (usam o codificador H.264 do Windows), mas ainda não
  foram testadas.

## O que ele faz (igual ao Transmit)
- **Imagem boa de verdade**: na resolução do seu monitor e a até **120 fps**, usando a placa de vídeo.
- **Até 4 telas ou janelas** na mesma transmissão.
- **Som só dos apps que você escolher**: o Discord fica de fora e cada app tem o próprio volume. Não usa microfone.
- **Mixer de quem assiste**: cada um ajusta o volume de cada app que você está transmitindo, só para si.
- **Assistir várias pessoas ao mesmo tempo**, com divisórias que dá para arrastar entre as telas.
- **Salas ativas**, **bandeja do Windows**, **atualização automática** e temas de cores.

## Como usar
1. Uma pessoa do grupo **hospeda**: clica em *Hospedar servidor neste PC*. O app gera um **convite** (endereço + senha).
2. Ela manda o convite no Discord ou no WhatsApp. Os outros colam o convite no campo *Servidor*, escolhem um apelido
   e clicam em *Entrar*.
3. Pronto: clique em *Transmitir minha tela* ou em quem está ao vivo para assistir.

O motor leve aproveita mais quando **quem transmite é quem hospeda** (ou está na mesma rede).

### Os amigos não conseguem entrar?
O app tenta abrir as portas no roteador sozinho (UPnP). Se o cartão *Seu servidor* na barra lateral avisar que não
conseguiu, abra no roteador a porta **TCP 7000** e as portas **TCP e UDP 40000** para o seu PC. O Transmit e o Rustmit
usam as mesmas portas: só um dos dois hospeda por vez neste PC.

## Servidor 24h
Também dá para deixar um servidor sempre no ar numa VPS: veja o [GUIA-SERVIDOR.md](GUIA-SERVIDOR.md).

## Para quem vai mexer no código
| Pasta | O que é |
|---|---|
| `app/` | O app (Electron + React) |
| `engine/` | Motor em Rust: som de cada app e o motor leve de vídeo (`AudioHelper.exe`) |
| `server/` | O servidor que repassa o vídeo para todo mundo (Node + mediasoup) |

```powershell
# motor (precisa do Rust)
cd app; npm run build:engine
# app
cd app; npm install; npm start
# instalador
cd app; npm run dist
```
Requer Windows 10 2004 ou mais novo.
