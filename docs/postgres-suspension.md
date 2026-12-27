# Suspensão e reativação de contas no PostgreSQL

Suspender uma conta tira todo o acesso da pessoa na hora e guarda o que é dela. Reativar devolve a conta com um link novo. Remover é outra coisa: tira a pessoa das equipes e dos papéis e não tem volta.

As regras ficam em `suspendPerson` e `reactivatePerson`, em `src/core/postgres/administration.ts`. O que para na hora fica em `src/core/postgres/person-suspension.ts`. A parte das respostas, aprovações, perguntas e rotinas (`stopWorkOf`) vale também para quem é [removido ou sai](postgres-person-exit.md#what-ends-at-once). A [decisão sobre a coluna `active`](adr/0009-conta-suspensa.md) explica por que a verificação fica num lugar só.

## Quem pode

Suspender segue a regra de remover alguém. Reativar é só do dono e dos administradores, porque quem reativa recebe um link que entra como a pessoa. As duas regras são lidas no banco dentro da transação.

| Quem age | Suspender membros comuns | Reativar membros comuns | Suspender e reativar administradores e membros com permissão sensível |
|---|---|---|---|
| Dono | sim | sim | sim |
| Administradores | sim | sim | não |
| Membro com `manage_members` | sim | não | não |

Ninguém suspende o dono nem a si mesmo. São sensíveis `manage_members` e `manage_roles`. Para quem pode suspender e não reativar, a tela diz quem reativa.

## O que acaba

| Caminho | O que acontece |
|---|---|
| Aparelhos e sessões | As chaves são apagadas. O hash fica em `revoked_keys`, e o navegador antigo diz que foi desconectado |
| Páginas abertas e eventos | As linhas de `/events` fecham depois do commit |
| Pedidos já autenticados | Recebem 401, também se a conta for reativada antes da resposta ou antes de o corpo do pedido chegar inteiro |
| Trabalho longo já pedido (resumos, perguntas sobre documentos, curadoria da wiki, rascunho de agente, leitura de arquivo, conferência da chave de um provedor de IA ou de um conector) | O resultado não é gravado, também se a conta for reativada antes de ele ficar pronto |
| Entrada começada na página de um serviço | Não conecta nada. O [conector](postgres-connectors.md) que a pessoa já tinha conectado continua: é da instalação |
| Anexos e documentos por URL | Recebem 401, também se a leitura do arquivo já tinha começado |
| Links de pareamento pendentes | Não entram. Um link feito antes da reativação continua sem valer [depois dela](#o-que-começou-antes) |
| `server.js pair` | Recusa e diz que a conta está suspensa |
| Convites que a pessoa criou | Os que ninguém usou são cancelados, como na remoção |
| Respostas de agentes em andamento | Canceladas. A chamada ao serviço de IA é interrompida e nada é gravado |
| [Assinatura de IA](postgres-agents.md#whom-a-subscription-answers) que a pessoa conectou | Para de responder a todos, e as chamadas em andamento são interrompidas, também as de outras pessoas. Na reativação volta a responder, só a ela |
| Ações à espera de aprovação e perguntas de agentes | Expiram |
| Leitura num [serviço conectado](postgres-connectors.md#in-an-answer) | O que o serviço responder é descartado, e a resposta não é publicada |
| Ação num serviço, já aprovada | Não sai, se ainda não saiu. Uma que já saiu termina, e o resultado fica registrado |
| Rotinas | Pausadas |
| Mensagem, busca, tarefa, documento, equipe e as outras operações | O núcleo recusa em cada operação, mesmo sem passar pela entrada |

Chaves MCP e push não existem no servidor PostgreSQL. Quando chegarem, precisam ler `people.active`.

O que já saiu do servidor não volta. Um arquivo que a pessoa baixou continua com ela.

## O que fica

Nome, papel básico, papéis personalizados, seleção direta, equipes, a marca de gestor, conversas, tarefas e rotinas. As mensagens antigas continuam com o nome.

A pessoa some das menções, das listas de equipe e de canal e da escolha de quem lê. Num canal fechado, ela continua na lista de quem lê e, se cuidava do canal, continua cuidando. Quem edita a lista não a vê e não a tira sem querer.

Se todas as outras pessoas de um canal fechado estão suspensas, quem não cuida dele sai de verdade, e o canal espera por elas. Quem cuida dele não tem para quem passar: o canal é guardado, como quando só há uma pessoa.

## Uma operação que começou antes

A suspensão usa a trava exclusiva de administração. Toda escrita da pessoa toma a mesma trava em modo compartilhado: ou termina antes da suspensão, ou começa depois e é recusada.

Parear um aparelho segura só a linha da pessoa. Por isso a suspensão começa mudando essa linha: ela espera o pareamento terminar e depois apaga a chave que ele gravou.

## O que começou antes

O que a pessoa pediu antes da suspensão, ou durante ela, continua recusado quando a conta é reativada: trabalho longo, código por e-mail, link de pareamento, link feito por quem foi suspenso e ida à página da empresa.

A comparação é por número, não por hora. Cada reativação recebe o número seguinte da instalação, gravado em `people.reopening` na mesma linha que abre a conta (`0106_reopenings.sql`). O pedido e o código guardam quantas reativações havia quando começaram, e só valem para uma conta com número igual ou menor. A regra fica num lugar só: `openSince`, em `src/core/postgres/person-suspension.ts`.

- **Por que não a hora:** o relógio do servidor pode ser atrasado entre o pedido e a reativação. O pedido antigo passaria por novo, e um link novo, por antigo.
- **Por que o número sobe na reativação e não na suspensão:** com a conta suspensa, nada vale. O que falta recusar é o que começou antes de ela abrir de novo, também durante a suspensão.
- **Por que a contagem é da instalação e não de cada pessoa:** quem vai à página da empresa ou pede um código por e-mail ainda não disse quem é.
- **Quando o número é lido:** no banco, antes do resto do pedido. Uma reativação em andamento só conta depois de gravada, e o que foi pedido enquanto ela esperava é recusado. O código de Conectar um celular lê o número junto com a chave de quem pede: se a suspensão já levou a chave, não há código.

Um código, um link ou uma ida de antes desta versão não tem número e vale como zero: abre uma conta que nunca foi reativada, e nenhuma outra. Peça outro.

Restaurar uma cópia volta a contagem ao que era. Se a pasta de dados do servidor for mantida, um link feito depois da cópia ainda está nela. Por isso a restauração dá a todos um número maior do que os do servidor original, e nenhum link feito antes dela abre uma conta. A exceção é o link do dono feito com `server.js pair`, que não passa por essa conferência.

## Reativar

O acesso é o de agora. A pessoa volta com as equipes, os papéis e a seleção como estão naquele momento, não como estavam ao ser suspensa.

- A resposta traz um link que funciona uma vez e vale 24 horas. Ele aparece só para quem reativou.
- Quem tem o link entra como a pessoa. Envie só para ela.
- O link deixa de valer se quem o criou for suspenso ou removido, ou não puder mais reativar aquela pessoa. A conferência é feita quando o link é usado. Se quem o criou voltar a poder reativar dentro das 24 horas, o link vale de novo, a não ser que a conta dessa pessoa tenha sido suspensa e reativada.
- Se ainda sobrou alguma chave de aparelho da pessoa, ela é apagada e registrada em `revoked_keys`.
- Se o link se perder, use `server.js pair` no servidor, ou suspenda e reative de novo.
- Nenhuma rotina volta sozinha. A tela diz isso.
- Convites, respostas e pedidos que pararam não voltam.
- A [assinatura de IA](postgres-agents.md#whom-a-subscription-answers) dela volta a responder só a ela. Quem tem o link também pode usá-la: é mais um motivo para enviá-lo só para ela.
- O que foi dito enquanto a conta estava suspensa aparece nas conversas, mas não conta como não lido.

## RPC e tela

| Método | O que faz |
|---|---|
| `suspendPerson` | Suspende. Não devolve nada |
| `reactivatePerson` | Reativa e devolve o link novo |

`peopleAndRoles` traz `suspended`, a lista de contas suspensas, só para quem tem `manage_members` ou `manage_roles`. A abertura e o evento `people` trazem em `former` o nome de quem perdeu o acesso e aparece em algo que a pessoa lê: mensagens, conversas particulares entre duas pessoas, wiki, arquivos e [quadros de equipe](postgres-team-board.md). Removidos e suspensos vêm iguais, e a tela mostra "(sem acesso)" para os dois. Uma permissão de pasta de alguém suspenso só aparece para o dono e os administradores. Para as outras pessoas, salvar a pasta citando alguém suspenso dá a mesma resposta que citar alguém removido. Suspender ou reativar quem já está nessa situação responde `changed`.

A tela fica em Pessoas e papéis. A ação Suspender aparece na linha de quem pode ser suspenso, com uma confirmação que diz o que acaba e o que fica. As contas suspensas têm um cartão próprio com Reativar. No SQLite e em servidores anteriores, nada aparece.

O [histórico](postgres-team-history.md) registra `person.suspended` e `person.reactivated` com quem fez, a pessoa e a hora.

## Enquanto a conta está suspensa

- Papéis personalizados, seleção direta, nome e equipes da pessoa não podem ser editados: a resposta é a mesma de alguém que não existe. O papel básico pode, e remover também.
- Apagar uma equipe ou um papel, ou mudar o que eles dão, vale para ela também.
- Um canal fechado de que só ela cuidava espera por ela. Para passá-lo adiante, remova a pessoa. Quem lê o canal vê que ninguém ali cuida dele, e pode deduzir daí que a pessoa está suspensa.

## Restauração de uma cópia

[`npm run restore`](backup.md#who-gets-in-afterwards) suspende de novo quem foi suspenso depois da cópia, pela lista de quem pode fazer o quê. Quem estava suspenso na cópia e foi reativado depois continua suspenso, e o relatório diz o nome.

Uma lista feita antes desta versão não diz quem estava suspenso. O relatório então começa com `CHECK` e pede que um administrador confira. Ela nunca é lida como "ninguém suspenso".

## Voltar para uma imagem anterior

Uma imagem anterior não abre um banco que já tem uma migração que ela não conhece, como a `0054_account_suspension.sql` ou a `0106_reopenings.sql`: o servidor não sobe. Voltar exige [restaurar uma cópia](backup.md) feita antes da atualização, e o que foi escrito depois dela se perde.

Uma imagem de antes da `0054` não conhece a suspensão. Uma cópia de antes da suspensão, aberta nela, não sabe quem foi suspenso: a pessoa volta como conta ativa. A restauração apaga as chaves de todos, então ela só entra se alguém gerar um link para ela. Antes de voltar, anote quem está suspenso e, depois de restaurar, remova quem não pode entrar.

## Testes

```sh
npx vitest run test/postgres-active-reads.test.ts test/postgres-teams-ui.test.tsx test/pair.test.ts
npm run build
POSTGRES_PROOF=1 npx vitest run test/postgres-suspension.test.ts test/postgres-suspension-ui.test.ts test/postgres-standing.test.ts test/postgres-web-people.test.ts
POSTGRES_PROOF=1 npx vitest run test/postgres-email-sign-in.test.ts test/postgres-company-sign-in.test.ts
```

O primeiro comando não precisa de banco. `test/postgres-active-reads.test.ts` falha quando uma consulta nova lê `removed_at` para decidir quem tem acesso. O terceiro cobre cada caminho da tabela, as corridas, o relógio atrasado, as permissões, a restauração com lista nova, lista antiga e banco antigo, e a tela no navegador. O último, o código por e-mail e a entrada pela empresa de antes de uma suspensão.

`npm run build && node scripts/screens.mjs suspension` desenha as telas com um servidor de mentira.
