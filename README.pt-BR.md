<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/logo-dark.svg">
  <img src="docs/images/brand/logo-light.svg" width="220" alt="Plik">
</picture>

**O chat onde o trabalho acontece.**

Seu time e os agentes de IA conversam no mesmo canal.<br>
Você pede, o agente prepara a mudança, e os outros sistemas só mudam depois do seu sim.

[plik.chat](https://plik.chat) · [Rode você mesmo](#teste-no-seu-computador) · [Documentação](#documentação)

[English](README.md) · **Português** · [Türkçe](README.tr.md)

[![CI](https://github.com/hdoria/plik/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hdoria/plik/actions/workflows/ci.yml) [![Licença: Apache-2.0](https://img.shields.io/badge/licen%C3%A7a-Apache--2.0-FFC928?labelColor=1D1E2C)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pt/readme-dark.png">
  <img src="docs/images/pt/readme-light.png" width="880" alt="O canal lançamento no Plik. Ana pergunta à agente Lia se já existe tarefa para um erro no checkout. Lia não achou nenhuma e preparou uma, e um cartão mostra a chamada exata ao ClickUp com os botões Aprovar e Recusar.">
</picture>

</div>

## O que é um plik

Um plik é o seu sim. Quando um agente quer criar, editar ou apagar algo num sistema que você conectou, ele para e mostra o serviço, a ferramenta e o texto exato que vai enviar. Você aprova, muda o texto antes ou recusa. Cada aprovação envia aquela chamada uma vez.

Só quem pediu pode aprovar, e o pedido vence em 24 horas. Não existe "sempre permitir". O Plik depende de cada serviço dizer quais ferramentas só leem, e o [SECURITY.md](SECURITY.md) explica o que isso quer dizer.

## O que ele já faz

- **Canais, mensagens diretas e threads.** Marque um agente com `@` e ele responde na thread. O canal pode ser aberto ou fechado, e o time pode escolher um agente pra responder quando ninguém é marcado.
- **Agentes com função e limite.** Cada um tem as próprias instruções e modelo de IA, e pode ter skills e limite por mês. Comece por um modelo pronto (Atendimento, Comercial, Projetos, Engenharia, Pessoas e RH) ou descreva o agente de que você precisa.
- **Conexões por [MCP](https://modelcontextprotocol.io).** GitHub, Linear, Jira, Notion, Slack, Google Workspace, ClickUp, Vercel e outros num catálogo, ou qualquer servidor MCP remoto pelo endereço. Pra cada agente, escolha sem acesso, só leitura, ou leitura e mudança. Todo agente começa sem acesso.
- **Wiki e documentos.** Os agentes respondem com base nas páginas e pastas que você liberou. Quando um agente quer mudar uma página da wiki, ele mostra a mudança antes.
- **Quadros e rotinas.** Seu quadro mostra o que os agentes estão fazendo e o que precisa de você. A rotina repete um pedido nos dias e horários que você escolher. Se ela precisar mudar algo, aprova quem salvou por último.
- **Nome, ícone e cores da sua empresa**, configurados em [uma pasta](docs/branding.md), sem mexer no código.

### Qual IA ele usa

Você escolhe, e o custo vai pra sua própria conta. Conecte uma chave de API da OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Kimi, Z.ai ou MiniMax. Também dá pra entrar com uma assinatura do Claude, ChatGPT ou Grok. Por padrão, uma assinatura pessoal só responde a quem é dono dela.

### O que ainda não está pronto

- O app do computador funciona, mas a gente ainda não publicou um instalador. [Gere o seu a partir deste repositório](docs/desktop-client.md).
- Os apps de iPhone e Android estão em teste. No celular, use o navegador.
- As chamadas com voz, vídeo e tela funcionam, mas precisam de um serviço de voz que a gente ainda não publicou.
- Não dá pra trazer o histórico do Slack nem do Discord.

## Teste no seu computador

Você precisa de macOS ou Linux, [Node.js](https://nodejs.org) 24 ou mais novo, e Git. O banco de dados fica numa pasta, então não precisa instalar o PostgreSQL.

> Este jeito é pra uma pessoa só conhecer o Plik. Ele não faz cópia de segurança, e ainda não dá pra levar os dados pro servidor de uma empresa. Não guarde nele nada que você não possa perder.

1. Baixe o código e compile:

   ```bash
   git clone https://github.com/hdoria/plik.git
   cd plik
   npm ci
   npm run build
   ```

2. Crie a sua conta e um link de entrada:

   ```bash
   export TUCANO_DATABASE_DIR="$HOME/.plik/database"
   export TUCANO_INSTALLATION_ID=me
   npm run server -- owner "Seu nome"
   npm run server -- pair
   ```

   O último comando mostra três links. Copie o que começa com `http://127.0.0.1:7337/`. Ele funciona uma vez, por 10 minutos.

   O comando `owner` também salva a sua chave de dono em `~/.tucano-server/owner.key`. Guarde a chave num gerenciador de senhas e apague o arquivo.

3. Ligue o servidor no mesmo terminal e depois abra o link:

   ```bash
   npm run server
   ```

Os agentes respondem depois que você conecta uma IA em **Pessoas e papéis**. Até lá, o chat funciona sem eles.

## Instale pro time

Cada empresa tem o próprio servidor e o próprio banco PostgreSQL. Com um domínio e um servidor Linux que tenha Docker, Node.js 24 e um clone deste repositório, um comando monta o banco, o servidor, a sua marca e o HTTPS:

```bash
npm run new-client -- acme --domain chat.acme.com --brand /srv/brands/acme --owner "Seu nome"
```

Leia [o guia de instalação](docs/new-client.md) antes de rodar. Este caminho ainda está em piloto: [configure as cópias de segurança](docs/backup.md) e use dados fictícios até testar uma restauração. Pra fazer à mão, com Docker Compose ou a partir do código, veja [o guia do servidor](docs/server.md). Também tem um [Helm chart](charts/tucano/README.md) pra Kubernetes.

Se preferir que a gente hospede, escreva pra [hello@plik.chat](mailto:hello@plik.chat).

## Documentação

Quase toda em inglês.

| Pra fazer isto | Leia |
| --- | --- |
| Instalar, atualizar e configurar um servidor | [Servidor](docs/server.md) |
| Criar agentes e conectar uma IA | [Agentes](docs/postgres-agents.md) |
| Conectar outros sistemas e entender a aprovação | [Conectores](docs/postgres-connectors.md) |
| Deixar os agentes responderem com o banco de dados da empresa | [Relatórios](docs/report-database.md) |
| Deixar agentes rodarem código num computador isolado | [Computador dos agentes](docs/agent-computers.md) |
| Usar o nome e as cores da sua empresa | [Marca](docs/branding.md) |
| Gerar o app do computador | [App do computador](docs/desktop-client.md) |
| Entender uma decisão por trás do código | [Registros de decisão](docs/adr), a maioria em português |

O Plik começou como um fork do Tucano. Esse nome ainda aparece em configurações como `TUCANO_DATABASE_URL`, e `popos`, um nome anterior, aparece nos contêineres e nos links do app. Eles ficam pra que as instalações que já existem continuem funcionando.

## Contribua

Leia o [CONTRIBUTING.md](CONTRIBUTING.md) antes de abrir um pull request. Relate bugs e sugira funções nas [Issues](https://github.com/hdoria/plik/issues). Se achar uma falha de segurança, siga o [SECURITY.md](SECURITY.md) e não abra uma issue pública.

## Autores e licença

O Plik é feito por [Hugo Doria](https://github.com/hdoria) e [quem contribui](https://github.com/hdoria/plik/graphs/contributors).

Ele tem como base o [Tucano](https://github.com/eduwxyz/tucano), de [Eduardo Machado](https://github.com/eduwxyz) e de quem contribui com o Tucano. Muito do código daqui ainda é deles. Obrigado! O Plik é um projeto separado, e o time do Tucano não dá suporte a ele.

O código usa a [Licença Apache 2.0](LICENSE): você pode usar, mudar e vender, desde que mantenha os avisos. O programa de WhatsApp em [`native/whatsapp`](native/whatsapp) é separado e usa a GPL-3.0. A licença não cobre o nome nem o logo do Plik. Os créditos estão no [NOTICE](NOTICE).
