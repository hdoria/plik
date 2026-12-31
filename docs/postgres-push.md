# Avisos com o app fechado, no PostgreSQL

Cada pessoa escolhe, em cada aparelho, se quer ser avisada do que chega quando o app não está aberto. O aviso aparece na tela do celular ou do computador, como o de qualquer aplicativo, e um toque leva à conversa, no que acabou de chegar, e não onde a pessoa tinha parado de ler, ao documento ou à proposta da wiki que espera por ela ou a **Pra você**.

A escolha fica em **Pessoas e papéis**, no cartão **Avisos com o app fechado**, com três opções:

| Opção | O que avisa |
| --- | --- |
| Tudo | Toda mensagem que a pessoa ainda não leu, e o que é para ela. |
| O que é para mim | Pedido de aprovação, pergunta de um agente, menção, resposta em thread que ela acompanha, o que lhe escrevem numa conversa direta, seja pessoa ou agente, documento que espera a aprovação dela e, para quem administra, proposta de mudança da wiki, limite mensal de IA perto do fim e espaço dos arquivos quase cheio. |
| Nada | Nenhum aviso. É como todo aparelho começa. |

O navegador só pergunta se pode avisar quando a pessoa escolhe uma das duas primeiras. O app de mesa não tem o que perguntar: mostra um aviso de amostra, que também diz se o computador deixa.

## Onde funciona

- Nos navegadores com Web Push, no computador e no Android: Chrome, Edge, Brave, Opera, Samsung Internet e Firefox. O Safari, no Mac.
- O Brave vem com o serviço de avisos do Google desligado, e aí a escolha não é aceita. Ele se liga nas configurações de privacidade do próprio Brave.
- No iPhone e no iPad, só depois de pôr a página na Tela de Início, que é uma regra da Apple. O cartão explica como.
- Só com o endereço em HTTPS. `localhost` também serve, para testar.
- A Apple recusa o aviso de um servidor cujo `TUCANO_URL` tem nome só da rede interna, como `https://chat.internal`: o Safari não é avisado.
- No [app de mesa](desktop-client.md), no Mac, no Windows e no Linux, com a janela fechada, minimizada ou atrás de outra. [Como funciona](#no-app-de-mesa).

Não é preciso conta, chave nem variável nova. O servidor precisa alcançar por HTTPS o serviço de avisos de cada navegador: `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com` e `*.push.apple.com`.

## O que sai do servidor

O aviso diz o nome da instalação e uma frase pronta, no idioma do aparelho: "Mencionaram você", por exemplo. Nunca diz quem escreveu, em que canal nem o que escreveu, de um documento não diz o nome, a pasta nem quem mandou, de uma proposta da wiki não diz a página, a fonte nem quem propôs, e de um limite não diz de quem é nem quanto foi usado, porque a tela bloqueada é de quem passar por ela.

O serviço do navegador entrega, mas não lê. A frase e o endereço da conversa, do documento, da proposta ou da página, só com os códigos deles, vão cifrados para aquele aparelho (RFC 8291), sempre com o mesmo tamanho. O serviço fica sabendo que esta instalação avisou aquele aparelho, a que horas e com que urgência. Também percebe quando dois avisos são da mesma conversa, os dois de documentos, os dois da wiki ou os dois de limites, para um tomar o lugar do outro, mas não qual é a conversa nem que são de documentos, da wiki ou de limites.

A cada envio, o servidor diz ao serviço o endereço dele, para quem cuida do serviço saber de quem é: o de `TUCANO_URL` ou, sem ele, aquele em que atende. Quando só a própria máquina responde ali, como em `localhost`, não diz nenhum.

A chave com que o servidor se identifica (RFC 8292) sai da chave do próprio servidor, `server.key`. Ela é a mesma depois de reiniciar ou de restaurar uma cópia. Se a `server.key` for trocada, cada aparelho se inscreve de novo sozinho, na próxima vez que abrir o app.

## Quem é avisado

- Só quem ficou com a mensagem por ler. Quem não lê a conversa, ou não lê aquele trecho do histórico, não é avisado.
- A mensagem de uma rotina que não avisa a pessoa só chega se houver nela uma aprovação ou uma pergunta para ela.
- Não é avisado quem está com a conversa aberta na tela. Outra aba na frente ou o celular bloqueado não contam como tela: o que chega nessa hora fica por ler, e o aparelho avisa. No app de mesa, conta só a janela em uso: atrás de outra, minimizada ou com outro servidor na frente, a conversa não está na tela.
- Mensagem repetida ou que não gravou não avisa ninguém.
- A nota de uma [rotina que falhou](postgres-routines.md#dispatch-and-recovery) é uma mensagem do agente e avisa como as outras. Na conversa direta com ele, avisa o dono da rotina nas duas opções. Num canal, avisa quem acompanha a rotina, ou o dono, se ela é só dele, e só em "Tudo".

Vários avisos do mesmo tipo e da mesma conversa ocupam um lugar só na tela, com o mais novo. Os que são para a pessoa tocam de novo; os outros trocam em silêncio.

### Documento à espera de aprovação

Numa pasta da equipe que [pede aprovação](postgres-documents.md#approval), o arquivo que passa a esperar avisa quem decide ali: o dono e os administradores com acesso naquela hora, nas duas opções. Quem mandou o arquivo não é avisado dele, nem quem o mudou de pasta ou o tirou da lixeira.

- Avisa o arquivo novo, a versão nova ou restaurada, o que muda para uma pasta que pede, o que volta da lixeira ainda à espera e o que um agente propôs e a pessoa mandou guardar. Mudar o nome não avisa. Uma pasta que passa a pedir aprovação também não: o que já estava nela só espera quando um editor grava outra versão.
- O que já esperava não avisa quem vira administrador depois. Aparece em **Pra você**, como sempre.
- Todos os documentos ocupam um lugar só na tela, com o mais novo, e a troca não toca de novo: vinte arquivos mandados de uma vez não viram vinte toques. O toque abre o mais novo, e os outros estão em **Pra você**.
- Se o documento já não estiver lá quando a pessoa tocar, abre a pasta em que ele estava ou, sem ela, a tela de Documentos, que diz que ele não está mais ali.

### Proposta de mudança da wiki

Uma [proposta de mudança](postgres-wiki-changes.md) só vale depois que o dono ou um administrador aprova. Quando ela nasce, eles são avisados, nas duas opções, menos quem a pediu.

- Avisa a proposta feita a partir de uma fonte e a que alguém pede de novo depois de um conflito. Entrar em conflito não avisa: ela continua à espera, em **Pra você**.
- Avisa também a que nasce da [leitura automática de um canal](postgres-wiki.md#automatic-proposals-from-a-channel), sem ninguém pedir. Dessa são avisados todos os que decidem, também quem ativou a leitura naquele canal, que não tem como saber a hora em que ela vem.
- A que já esperava não avisa quem vira administrador depois. Aparece em **Pra você**.
- Todas as propostas ocupam um lugar só na tela, com a mais nova, e a troca não toca de novo: vinte fontes lidas de uma vez não viram vinte toques. O toque abre a mais nova na wiki, com as outras logo abaixo.
- Se a proposta já foi decidida quando a pessoa tocar, abrem as que ainda esperam.
- Quem está com a wiki aberta também é avisado: o servidor só sabe qual conversa cada página tem na tela.

### Limite de IA perto do fim

Quando 80% de um [limite mensal de IA](postgres-reports.md#when-a-limit-is-near) já foi usado, ou quando um pedido não coube nele antes disso, o dono e os administradores são avisados, nas duas opções. Vale para o limite da instalação, de um agente ou de uma pessoa. Quem atingiu o próprio limite sem ter um desses papéis não recebe este aviso.

- Aos 80%, avisa uma vez no mês, e não a cada resposta. Se antes disso um pedido não coube, também avisa uma vez. Um limite novo avisa de novo quando chegar a sua vez.
- Todos os limites ocupam um lugar só na tela, com o mais novo, e cada um toca, porque é outra notícia. Os que a mesma resposta deixou perto do fim saem num aviso só. O toque abre **Pra você**, que diz de quem é cada um e quanto já foi usado.

### Espaço dos arquivos quase cheio

Quando os arquivos das conversas passam de 80% do [espaço da equipe](server.md#when-it-is-nearly-full), o dono e os administradores são avisados, nas duas opções.

- Avisa uma vez a cada subida, e não a cada arquivo. Se alguém abriu espaço e ele voltou a passar de 80%, avisa de novo.
- O aviso não diz de quem são os arquivos nem quanto já foi usado. O toque abre **Pra você**, que diz quanto e leva a **Uso**, onde se libera espaço.

## No app de mesa

Nenhum serviço de avisos chega ao app de mesa. Quem entrega é o próprio servidor, pela ligação que a página dele já mantém, e o app mostra o aviso do sistema. A janela fechada não encerra a página: só **Sair**, no menu do app, encerra.

- A escolha é daquele app, naquele computador e naquele servidor. Quem também liga os avisos no navegador do mesmo computador recebe dois, um de cada, porque são dois aparelhos.
- O aviso, quem o recebe e quando ele para são os mesmos do navegador. Ele só desce pela ligação do aparelho que o escolheu, e a frase nunca passa por um serviço de fora.
- O toque traz a janela de volta, no servidor que avisou e na conversa, no documento, na proposta ou na página. Com mais de um servidor no app, o título começa pelo endereço de cada um.
- Se o computador não deixa o app avisar, a escolha não é aceita, e o cartão diz onde liberar. O Mac e o Windows contam a recusa; o Linux não conta.
- A página confirma cada aviso que recebeu. O que não foi confirmado em 10 segundos, ou chegou com o app sem ligação, como num computador dormindo, espera até 24 horas. Na volta, cada um é conferido de novo, e saem no máximo 3: primeiro os que pedem algo da pessoa, depois os mais novos. O resto continua por ler no app.
- São no máximo 20 avisos por minuto de cada servidor. O som é o do sistema, e segue o que a pessoa escolheu nele.
- Se o servidor voltar a uma versão de antes desta, o primeiro aviso apaga a escolha daquele app, e a pessoa escolhe de novo depois.
- Um app de antes desta versão não sabe mostrar estes avisos, e o cartão pede para atualizá-lo.

## Quando para

O registro do aparelho fica em `push_devices`, preso à chave com que ele entrou. O registro some na mesma transação em que a pessoa sai, [desconecta o aparelho](postgres-devices.md), é [suspensa](postgres-suspension.md) ou removida, e quando uma cópia é restaurada. Antes de cada envio, também numa nova tentativa, o servidor confere de novo se o registro ainda vale, se a mensagem continua lá e por ler e se a pessoa ainda lê a conversa. De um documento, confere se aquela versão continua à espera naquela pasta e se a pessoa ainda decide ali: decidido, na lixeira, apagado, com outra versão ou em outra pasta, o aviso não sai, e o que passou a esperar de novo tem o seu. De uma proposta da wiki, confere se ela ainda espera, também em conflito, e se a pessoa ainda decide: aprovada, recusada ou com a fonte removida, o aviso não sai. De um limite, confere se a pessoa ainda administra, se não o dispensou e se ele ainda é o mesmo, no mesmo mês. Do espaço dos arquivos, confere se ela ainda administra, se não dispensou o aviso e se ele continua acima de 80%. O motivo também é o da hora: se o pedido de aprovação já foi decidido e a mensagem segue por ler, o aviso sai como o de uma mensagem comum. O que já foi entregue ao serviço do navegador não volta.

Também apaga o registro o serviço que responde que aquele endereço não existe mais (404 ou 410), e quem entra com outra conta no mesmo navegador e liga os avisos. Se a nova pessoa não ligar, a página cancela a inscrição antiga ao abrir.

## Quando o serviço falha

O envio acontece depois que a mensagem, com os arquivos dela, o documento, a proposta ou a conta do mês foi gravada e não segura o chat, a resposta, quem mandou o arquivo nem quem pediu a proposta. Cada aviso tem até 3 tentativas, com 10 segundos cada, e espera o prazo que o serviço pedir, até 5 minutos. Quando o prazo vem como uma data, a espera se conta a partir da hora que o serviço põe na mesma resposta; a do servidor só vale se essa faltar ou não se ler. Um aviso mais novo que toma o lugar do que esperava respeita esse mesmo prazo. Se o motivo mudou enquanto ele esperava, vale o prazo pedido para o motivo novo, e ele não sai quando outro mais novo já vai por esse motivo. Quem cede o lugar não volta: se a mensagem mais nova for apagada, ou o motivo dela mudar, antes de o aviso sair, aquele aparelho não é avisado da antiga, que continua por ler no app. O mesmo vale entre dois documentos, duas propostas ou dois limites, e o que ficou sem aviso continua em **Pra você**. Os prazos contam o tempo passado, e acertar o relógio do servidor não os muda. Depois da última tentativa o aviso se perde, e a mensagem continua por ler no app.

São no máximo 8 envios ao mesmo tempo, na instalação toda, e 3 para o mesmo serviço. O que responde em até 2 segundos pode ter mais, até 6, enquanto sobrarem 2 vagas para os outros; se demora ou falha, volta a 3. Assim, um serviço que para de responder atrasa os próprios avisos, não os dos outros.

A fila fica na memória, e nela o que espera a volta de um app de mesa. Se o servidor parar, perde-se o que ainda não tinha saído. O aparelho que estiver sem rede recebe quando voltar, até 24 horas depois.

O log diz só que um serviço recusou, com o código da resposta. O endereço do aparelho e as chaves nunca entram nele.

## As peças

- `src/shared/push.ts`: as opções, os motivos e o que chega ao aparelho.
- `src/core/web-push/`: a cifra, a identidade do servidor, o envio e a fila. Não conhecem o banco.
- `src/core/postgres/push-devices.ts` e `push.ts`: os aparelhos, quem é avisado e por quê.
- `src/server/postgres-push.ts`: `webPush`, com a escolha do aparelho e a chave pública, `setWebPush`, que a troca, e `noticeTaken`, com que o app de mesa confirma um aviso. Valem só para o aparelho que fez o pedido.
- `src/server/push-worker.ts`: `/sw.js`, o que o navegador acorda quando um aviso chega. Ele não atende pedido nenhum da página.
- `src/renderer/src/push.ts` e `components/PushCard.tsx`: a inscrição, o cartão e, no app de mesa, o aviso que chega à página.
- `src/core/desktop-notices.ts`: o que desce para o app de mesa, a confirmação e o que espera a volta. O registro dele em `push_devices` é `desktop:` com o código do aparelho, sem chaves.
- `src/main/server-notices.ts`: o aviso do sistema, no app de mesa. `src/main/servers.ts` diz a cada página se ela é a que está em uso.

## O que ainda não avisa

O aplicativo nativo do celular não recebe estes avisos. O app de mesa encerrado, por **Sair** ou com o computador desligado, só avisa ao abrir de novo.

## Testes

- `test/web-push.test.ts`: a cifra com o exemplo da RFC 8291, a assinatura, os endereços aceitos, as respostas do serviço e a fila. Sem banco.
- `test/postgres-push.test.ts`: quem é avisado, o que sai, cada jeito de um aparelho parar e o que deixa de valer entre duas tentativas, no PostgreSQL (`POSTGRES_PROOF=1`), com um serviço de mentira.
- `test/postgres-push-server.test.ts`: no servidor montado, com a IA e o serviço de mentira, que cada ligação de `src/server/index.ts` com o envio leva o aviso até o aparelho: a mensagem que menciona alguém, o documento à espera, a proposta da wiki que alguém pede, a que nasce da leitura automática de um canal, o limite de IA e o espaço dos arquivos, tanto o que uma mensagem enche quanto o que já estava quase cheio quando o servidor ligou, avisado uma vez só. Cada uma tem o seu caso, que falha se ela sair.
- `test/push-worker.test.ts`: o que o `/sw.js` mostra e aonde o toque leva, com o app fechado e com a página aberta.
- `test/postgres-document-approvals.test.ts`: de que arquivo se avisa e a quem, na hora em que ele passa a esperar.
- `test/postgres-wiki-curation.test.ts`: de que proposta se avisa, só depois de gravada.
- `test/postgres-ai-limit.test.ts`: de que limite se avisa, quando e uma vez só, também com chamadas ao mesmo tempo, e quem o vê e o dispensa. `test/postgres-limits-near-server.test.ts`: o mesmo no servidor montado.
- `test/postgres-attachment-room-near.test.ts`: quando se avisa do espaço dos arquivos, uma vez a cada subida, e quem o vê e o dispensa.
- `test/push-card-ui.test.tsx`: o cartão e o que a página faz ao abrir, no navegador e no app de mesa.
- `test/desktop-notices.test.ts`: a confirmação, a espera e a volta de um app de mesa, sem banco. O resto dele está em `test/postgres-push.test.ts`.
- `test/server-notices.test.ts` e `test/desktop-in-use.test.ts`: o aviso do sistema, a janela em uso e aonde o toque leva, com um Electron de mentira.
