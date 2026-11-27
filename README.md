# Transmitada

**⬇ [Baixar o Transmitada para Windows](https://github.com/WilzoZiza/transmitada/releases/latest/download/Transmitada-Setup.exe)**: depois de instalado, o app se atualiza sozinho.

Transmita a tela do seu PC para os amigos, em alta qualidade, sem depender do Discord.

## O que ele faz
- **Imagem boa de verdade**: na resolução do seu monitor e a até **120 fps**, usando a placa de vídeo.
- **Até 4 telas ou janelas** na mesma transmissão.
- **Som só dos apps que você escolher**: o Discord fica de fora e cada app tem o próprio volume. Não usa microfone.
- **Assistir várias pessoas ao mesmo tempo**, com divisórias que dá para arrastar entre as telas.
- **Lista de quem está ao vivo**: abriu, clicou, assistiu.
- **Fica na bandeja do Windows** (os ícones perto do relógio): fechar a janela não derruba a transmissão.
- **Atualiza sozinho** e tem temas de cores.

## Como usar
1. Uma pessoa do grupo **hospeda**: clica em *Hospedar servidor neste PC*. O PC dela vira o "ponto de encontro" do
   grupo, e o app gera um **convite** (endereço + senha).
2. Ela manda o convite no Discord ou no WhatsApp. Os outros colam o convite no campo *Servidor*, escolhem um apelido
   e clicam em *Entrar*.
3. Pronto: clique em *Transmitir minha tela* ou em quem está ao vivo para assistir.

Só **uma pessoa** precisa hospedar. Todo o resto só entra.

## Modos Will e Bapo
Na tela inicial você escolhe entre **Will** e **Bapo**. O modo **só importa para quem hospeda**: entrar, transmitir e
assistir funcionam igual nos dois.

| | **Will** | **Bapo** |
|---|---|---|
| Para quem | A maioria das pessoas | Quem tem **CGNAT** (explicado abaixo) |
| Como funciona | Abre as portas no roteador sozinho e manda o seu IP no convite | Descobre se a sua internet tem CGNAT e, se tiver, manda o seu **IPv6** no convite |
| Endereço fixo (DuckDNS) | Não | Sim, opcional |

**Na dúvida, comece pelo Will.** Se os amigos não conseguirem entrar no seu servidor, troque para o Bapo e hospede de
novo: o cartão *Seu servidor* na barra lateral diz o que está acontecendo com a sua internet e o que fazer.

### O que é CGNAT, sem complicação
O seu IP é o "endereço" da sua casa na internet. Algumas operadoras (comum em fibra, rádio e 4G/5G) colocam **vários
clientes atrás do mesmo endereço** para economizar. Isso é o CGNAT. Navegar, jogar e assistir funcionam normalmente,
mas **ninguém de fora consegue chegar até o seu PC** pelo endereço normal, como se o prédio tivesse um só número e
nenhum interfone.

A saída é o **IPv6**, um tipo de endereço mais novo em que cada casa tem o seu. Quase todas as operadoras do Brasil já
entregam IPv6. O modo Bapo usa ele no convite.

- **Quem vai entrar também precisa ter IPv6.** Celular e a maioria das internets de casa têm.
- **Não tem IPv6?** Procure "IPv6" nas configurações do roteador e ative, ou peça para a operadora ativar.
- **Ninguém consegue entrar mesmo com IPv6?** Alguns roteadores bloqueiam conexões IPv6 de fora. Procure "firewall
  IPv6" nas configurações do roteador e libere.
- **Sem IPv6 de jeito nenhum?** Deixe outra pessoa do grupo, sem CGNAT, hospedar. Você transmite e assiste normalmente
  no servidor dela. Outra opção é pedir à operadora um "IP público" ou "IP sem CGNAT" (algumas fazem de graça, outras
  cobram).

### Endereço fixo com o DuckDNS (modo Bapo)
A operadora troca o seu IP de vez em quando, e aí o convite antigo para de funcionar. Com o **DuckDNS** o convite vira
um nome fixo, como `meugrupo.duckdns.org:7000`, e o app atualiza o IP por trás dele sozinho. É grátis:

1. Entre em [duckdns.org](https://www.duckdns.org) e faça login (com Google, GitHub etc.).
2. Escolha um nome em *sub domain* (ex.: `meugrupo`) e clique em *add domain*.
3. Copie o **token** que aparece no topo da página.
4. No Transmitada, no modo Bapo: **Configurações → Endereço fixo para hospedar (DuckDNS)**. Coloque o nome e o
   token e clique em *Salvar e testar*.

O token é como uma senha: não mande para ninguém.

### Servidor 24h
Também dá para deixar um servidor sempre no ar numa VPS (um computador alugado na internet), sem depender do PC de
ninguém: veja o [GUIA-SERVIDOR.md](GUIA-SERVIDOR.md).

## Histórico de versões
| Versão | O que mudou |
|---|---|
| **1.2.0** | Modos **Will** e **Bapo** na tela inicial: hospedar com CGNAT (IPv6) e endereço fixo pelo DuckDNS. |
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
