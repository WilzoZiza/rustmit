# Transmit

*(até a versão 1.3 se chamava Transmitada)*

**⬇ [Baixar o Transmit para Windows](https://github.com/WilzoZiza/transmitada/releases/latest/download/Transmit-Setup.exe)**: depois de instalado, o app se atualiza sozinho.

Transmita a tela do seu PC para os amigos, em alta qualidade, sem depender do Discord.

> **PC mais fraco ou quer sobrar mais processador para o jogo?** Experimente o
> **[Rustmit](https://github.com/WilzoZiza/rustmit)**, a versão *lite* do Transmit: mesmo app, com um motor em Rust que
> manda a tela direto da placa de vídeo e usa bem menos processador. Pode ficar instalado junto, e quem usa um assiste
> quem usa o outro. **⬇ [Baixar o Rustmit](https://github.com/WilzoZiza/rustmit/releases/latest/download/Rustmit-Setup.exe)**

## O que ele faz
- **Imagem boa de verdade**: na resolução do seu monitor e a até **120 fps**, usando a placa de vídeo.
- **Até 4 telas ou janelas** na mesma transmissão.
- **Som só dos apps que você escolher**: o Discord fica de fora e cada app tem o próprio volume. Não usa microfone.
- **Mixer de quem assiste**: cada um ajusta o volume de cada app que você está transmitindo (o jogo mais alto, a
  música do navegador mais baixa…), só para si, pela setinha ao lado do volume.
- **Assistir várias pessoas ao mesmo tempo**, com divisórias que dá para arrastar entre as telas.
- **Lista de quem está ao vivo**: abriu, clicou, assistiu.
- **Salas ativas**: os servidores em que você já entrou aparecem na tela inicial (só os que estão no ar, com quem está
  lá), e dá para trocar de sala pela barra lateral.
- **Fica na bandeja do Windows** (os ícones perto do relógio): fechar a janela não derruba a transmissão.
- **Atualiza sozinho** e mostra as novidades de cada versão no menu, sem atrapalhar. Tem temas de cores.

## Como usar
1. Uma pessoa do grupo **hospeda**: clica em *Hospedar servidor neste PC*. O PC dela vira o "ponto de encontro" do
   grupo, e o app gera um **convite** (endereço + senha).
2. Ela manda o convite no Discord ou no WhatsApp. Os outros colam o convite no campo *Servidor*, escolhem um apelido
   e clicam em *Entrar*.
3. Pronto: clique em *Transmitir minha tela* ou em quem está ao vivo para assistir.

Só **uma pessoa** precisa hospedar. Todo o resto só entra.

### Os amigos não conseguem entrar?
O app tenta abrir as portas no roteador sozinho (UPnP). Se o cartão *Seu servidor* na barra lateral avisar que não
conseguiu, abra no roteador a porta **TCP 7000** e as portas **TCP e UDP 40000** para o seu PC. Se mesmo assim ninguém
entrar, a sua internet pode ter **CGNAT** (a operadora coloca vários clientes atrás do mesmo endereço): aí deixe outra
pessoa do grupo hospedar, ou use um servidor 24h (abaixo).

## Servidor 24h
Também dá para deixar um servidor sempre no ar numa VPS (um computador alugado na internet), sem depender do PC de
ninguém: veja o [GUIA-SERVIDOR.md](GUIA-SERVIDOR.md).

## Histórico de versões
| Versão | O que mudou |
|---|---|
| **1.4.0** | Novo nome: Transmit. Mixer de quem assiste (volume de cada app), sons de aviso começando em 5% e pacote de sons opcional. |
| 1.3.0 | Novidades de cada versão no menu, seletor de salas ativas e cursor de jogo só no que está sendo transmitido. Modo Bapo removido. |
| 1.2.2 | Aviso de atualização pronta com o app na bandeja. |
| 1.2.1 | Some a seta parada no meio do jogo e cada um escolhe o próprio ícone. |
| 1.2.0 | Modos Will e Bapo na tela inicial (o Bapo saiu na 1.3.0). |
| 1.1.2 | Bandeja do Windows, divisórias arrastáveis entre as telas e assistir várias pessoas ao mesmo tempo. |
| 1.1.1 | Corrige nomes repetidos na lista e o volume do player; tema Claro removido. |
| 1.1.0 | Visual novo do app inteiro. |
| 1.0.8 | Várias telas na mesma transmissão, editor de temas e ícone novo. |
| 1.0.7 | Versão na barra lateral e aviso depois de atualizar. |
| 1.0.6 | Primeira versão pública. |

## Para quem vai mexer no código
| Pasta | O que é |
|---|---|
| `app/` | O app (Electron + React) |
| `audio-helper/` | Captura do som de cada app (C#) |
| `server/` | O servidor que repassa o vídeo para todo mundo (Node + mediasoup) |

```powershell
# helper de áudio
cd audio-helper; dotnet publish -c Release -o ..\app\resources\audio-helper
# app
cd app; npm install; npm start
# instalador
cd app; npm run dist
```
Requer Windows 10 2004 ou mais novo.
