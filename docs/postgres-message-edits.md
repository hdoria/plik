# Editar e apagar mensagens no PostgreSQL

Quem escreveu uma mensagem pode mudar o texto dela ou apagá-la. Ninguém muda a mensagem de outra pessoa nem a de um agente, também não o dono da instalação.

As regras ficam em `src/core/postgres/message-edits.ts`, e `src/server/postgres-message-edits.ts` as liga às páginas. Tudo roda numa transação só, que segura a linha da conversa. Por isso, a mudança espera o envio, o resumo ou a resposta que estiver sendo gravado ali, e eles a enxergam depois do commit.

## Quem pode

| Ação | O que a pessoa precisa ter |
| --- | --- |
| Editar | Ter escrito a mensagem, ainda poder lê-la e poder enviar mensagens. Num canal guardado, ninguém edita |
| Apagar | Ter escrito a mensagem e ainda poder lê-la. Vale também num canal guardado e para quem perdeu a permissão de enviar |

Para quem não lê a mensagem, a recusa é a mesma de uma mensagem que nunca existiu.

## Só corrigir ou pedir outra resposta

No navegador e no desktop, **Salvar** e Enter corrigem o texto em exibição. Um cliente antigo que só envia o texto pode corrigir uma mensagem sem versões. Quando já há versões, o servidor exige a data da edição que a pessoa viu ao abrir o campo. Se alguém trocou a versão em outra aba, a correção é recusada. A correção não cria uma versão. Quando já há histórico, as outras versões continuam e o texto substituído na versão atual sai do banco.

**Salvar e pedir outra resposta** guarda o texto anterior e as respostas diretas dos agentes. O aviso aparece antes de escolher. As setas sob a mensagem mostram qual versão está em exibição, por exemplo 2/3. Só quem escreveu e ainda pode editar consegue trocar de versão. Todos que leem a conversa passam a ver a versão escolhida, cada mensagem dentro do seu limite de histórico. Nenhuma lista de textos ocultos vai ao cliente. Se uma resposta no fim de uma página for recolhida, a próxima pode continuar pela posição dela, sem trazer a resposta oculta. Veja a [decisão sobre privacidade](adr/0023-versoes-de-mensagens.md).

O pedido de outra resposta usa os agentes chamados pelo novo texto. Num canal, mencione quem deve responder. Se nenhum puder responder, nada muda. O novo pedido não leva as permissões anteriores de enviar arquivos, consultar pastas pessoais, buscar na web ou usar a rede. O servidor não repete aprovações. Toda proposta nova depende de uma nova decisão. Uma pergunta ou aprovação pendente precisa ser resolvida antes da troca. Uma resposta com arquivos ou com sua própria conversa lateral não pode ser recolhida como texto. O servidor recusa a troca nesse caso. Se outra aba tentar iniciar uma conversa lateral numa resposta já oculta, o envio é recusado. A mensagem permanece fora do canal.

O servidor interrompe a resposta antiga ao enfileirar a nova. Uma tentativa atrasada não publica. Para usar as setas é preciso aguardar o fim da resposta. Trocar de versão não aciona o agente. A busca, o próximo pedido e o próximo resumo usam apenas os textos em exibição. Resumos automáticos afetados saem, mesmo quando só a resposta entrou no resumo. Uma chamada que já recebeu um resumo automático invalidado não publica o resultado. Uma lembrança aprovada fica no registro pessoal, mas o agente não a recebe na outra versão.

Ao recolher uma resposta, o servidor guarda junto dela o motivo da escolha do agente, as páginas lidas e as buscas que ela mostrava. Esses dados só reaparecem ao restaurar a resposta. Apagar um pedido com histórico apaga os textos de todas as versões, as respostas diretas e esses dados, além do que a tabela abaixo descreve. Ações concluídas, cópias deliberadas e backups anteriores continuam sujeitos às mesmas regras de retenção. Não há como retirar algo que outra pessoa ou o provedor de IA já recebeu.

### Comparação com o Tucano

A referência é [564bf7aea](https://github.com/eduwxyz/tucano/commit/564bf7aea18f0db8b30fb4135ab00a4001586e48), em especial `message-versions-core.test.ts`, `message-versions.test.ts` e `message-versions-ui.test.tsx`.

| Caso | Tucano | PopOS com PostgreSQL |
| --- | --- | --- |
| Edição | Reenvia quando chama um agente | Reenvia e guarda histórico só por escolha explícita |
| Resposta em curso ao reenviar | Interrompe a anterior | Cancela a tentativa na transação e interrompe o serviço depois do commit |
| Escolha | Retoma a versão e o que se seguiu nela | Alterna pedido e respostas diretas. Não leva falas posteriores das pessoas |
| Leitura | Agentes seguem a versão na tela | Abertura, histórico, busca, agentes e resumos usam o texto selecionado |
| Efeitos | Informa ao agente o que já foi feito | Preserva as decisões sem reproduzir o texto da outra versão ou reutilizar autorizações |
| Exclusão | Remove as versões com o pedido | Limpa os textos e conserva as linhas necessárias a referências e decisões |

O Android e o iPhone recebem as mudanças pelos eventos que já tratam. Assim como na referência, os controles de edição e seleção ficam na interface web e no desktop.

## O que muda na correção simples e na remoção sem histórico

| Onde | Edição | Remoção |
| --- | --- | --- |
| Texto | O novo no lugar do antigo, com "(editada)" e o horário. O antigo não fica guardado | Sai do banco. No lugar fica "Mensagem apagada", com a conversa que nasceu dela |
| Fotos e arquivos da mensagem | Ficam | Saem do banco, também para quem tem o endereço deles |
| Linha dos arquivos [retirados para liberar espaço](server.md#see-the-room-and-free-it) | Fica | Sai, com quantos eram |
| [Reações](postgres-message-reactions.md) | Ficam | Saem do banco e das páginas abertas. Ninguém reage mais a ela |
| Busca | Acha o texto novo | Não acha mais |
| Não lidas | Não muda | Deixa de contar |
| [Avisos em "Pra você"](postgres-notices.md#quando-a-mensagem-muda) | Ficam, com o trecho do texto novo. Acrescentar ou tirar um `@nome` não cria nem desfaz aviso | Saem do banco e das páginas abertas |
| Páginas abertas de quem lê | Mudam, na ordem em que as coisas aconteceram na conversa | Igual |
| Chamada de agente | Nenhum agente é chamado de novo, nem se o texto novo citar um | A resposta que estava na fila ou em andamento é cancelada |
| Ação já decidida ou vencida | Não muda | A aprovada e feita fica como está, e a que ainda não saiu para o serviço é retirada. O canal, a tarefa, a rotina, a página da wiki e o documento que terminaram [sem ser feitos](#o-que-fica) somem da conversa, e o texto deles sai do banco |
| Ação à espera de aprovação | Continua, mesmo que o texto novo não cite mais o agente | É retirada: some da caixa de entrada e da conversa e não pode mais ser aprovada. O que ela faria sai do banco |
| O que um agente [guardou](postgres-agent-memories.md) a partir dela | Fica como foi aprovado | Sai do banco, também se alguém tiver mudado o texto depois |
| Pergunta aberta do agente | Continua | Fecha, e o texto e as opções saem do cartão no banco |
| Orientação dada numa nova tentativa da resposta | Fica | Sai do banco |
| Motivo que a IA deu ao [escolher quem responde](postgres-agents.md#when-the-ai-chooses) | Fica, como a resposta | Sai do banco e das páginas abertas. A resposta passa a dizer só que foi por escolha automática |
| [Buscas e páginas da web](adr/0018-paginas-da-web.md#o-que-fica-à-mostra) à mostra embaixo da resposta a ela | As buscas ficam. Some a página cujo endereço só estava no texto antigo | Somem do banco e das páginas abertas |

Editar com o mesmo texto não muda nada, e a página não recebe aviso. Apagar de novo também não. Uma mensagem sem texto só pode existir se tiver foto ou arquivo: sem eles, o servidor pede para apagar.

Enquanto um agente ainda vai responder à mensagem, ou está respondendo, o texto novo tem o mesmo limite do envio a um agente (`AGENT_LIMITS.input`), e a recusa é a mesma. Depois disso pode passar dele, mas aí a resposta não pode ser tentada de novo nem continuada.

Quando a mesma pessoa edita em dois aparelhos ao mesmo tempo, fica o último texto que chegou. Na mesma página, fica [o último que ela salvou](#duas-edições-seguidas). Uma edição que chega depois da remoção é recusada.

Na tela, o campo de **Editar** fecha quando o servidor confirma o que saiu dele, e só se nada foi escrito depois. Quem sai com Esc antes da confirmação e abre **Editar** de novo encontra o último texto que enviou, e a confirmação atualiza a revisão sem apagar o que a pessoa digitou nesse campo. Se o servidor recusar com o campo fechado, a tela avisa, e o texto recusado volta da próxima vez que a pessoa abrir **Editar**. No servidor atual, ele fica somente na memória da página. A compatibilidade com servidores antigos ainda permite restaurá-lo após recarregar a aba.

### Duas edições seguidas

Dois pedidos que saem juntos podem chegar trocados. Por isso, as edições de uma mensagem saem da página uma de cada vez: a seguinte espera a resposta da anterior, boa ou não. Se mais de uma estiver esperando, só a última sai. O campo e o botão **Editar** tratam a que espera como já enviada, e a tela só avisa da recusa da última.

A rede também pode perder o pedido ou a resposta dele, e a página não sabe qual dos dois. No servidor atual, a página relê a versão e permite conferir o rascunho antes de outra gravação. Com um servidor antigo, a seguinte espera até 160 segundos depois da saída da anterior: a página desiste de um pedido em 120, e o servidor pode segurar por mais 30 o que já chegou. Antes disso, a anterior ainda poderia ser gravada por cima. Se nenhuma outra estiver esperando, o campo volta, e a tela avisa.

- **A pessoa apaga a mensagem:** a edição que esperava não sai, e a tela não avisa de nenhuma. Se a remoção falhar, ela segue.
- **A página recarrega, também sozinha, para se reconectar:** no servidor atual, o rascunho que esperava perde-se com a página. Num servidor antigo, a página nova avisa que a edição não foi feita e o texto volta em **Editar**. Fechar a aba perde os textos que ainda esperavam.
- **A pessoa sai da conta:** a edição que esperava não sai nem fica no aparelho.

O reenvio de uma mensagem cuja confirmação se perdeu usa o mesmo identificador e não grava nada: a mensagem continua como está agora, editada ou apagada. O recibo do envio guardava um resumo criptográfico (SHA-256) do que foi enviado, e de um texto curto dá para descobrir o original. Por isso, a edição e a remoção o limpam. Daí em diante, o identificador basta para reconhecer o reenvio, sem comparar o conteúdo.

## O que os agentes leem

A partir da resposta seguinte, o agente lê o texto novo de uma mensagem editada, e uma apagada não vai mais no pedido, nem com as fotos e os arquivos.

Ao escolher **Salvar** explicitamente, a página envia `answerAgain: false` e para as respostas pendentes ou em andamento para o pedido alterado. Clientes antigos que omitem essa escolha conservam as regras abaixo.

- **Edição de uma mensagem que ele leu:** o agente termina com o texto que já leu, também se o novo não citar mais ele.
- **Edição enquanto a primeira chamada espera a vez na assinatura:** nada saiu para o serviço de IA ainda. A chamada é montada de novo com o texto novo, e o antigo não sai. Valem as duas regras abaixo, como antes de ele começar.
- **Edição que tira a citação do agente, antes de ele começar:** ele não é mais chamado. Vale também quando outro agente entra no lugar dele, e o que entrou não é chamado.
- **Edição que deixa só os arquivos, antes de ele começar:** ele não é mais chamado, porque arquivo sem texto não chama ninguém.
- **Remoção do pedido:** a resposta é cancelada, e a chamada ao serviço de IA, interrompida.
- **Remoção de outra mensagem que ele leu:** ela fica fora das próximas rodadas da mesma resposta, com o aviso dos arquivos que tinha, e o resumo privado que saiu com ela também. Se a chamada ainda esperava a vez na assinatura, é montada de novo sem ela. O que já saiu para o serviço de IA não volta.
- **Edição ou remoção de uma mensagem que ele leu, antes de uma [busca na web](adr/0018-paginas-da-web.md#pesquisar) sair:** a busca não sai, seja de quem for a mensagem, e o agente é avisado.
- **Edição ou remoção numa conversa lateral que ele pesquisou:** a resposta para sem ser publicada, porque o que ele achou mudou.

## Resumos

Um resumo feito por IA pode repetir o que a mensagem dizia. Por isso:

| Resumo | Edição | Remoção |
| --- | --- | --- |
| Do canal e da conversa lateral, feito por IA a partir da mensagem | Sai, também se alguém tiver acertado o texto depois | Igual |
| Do canal e da conversa lateral, escrito à mão desde o começo | Fica | Fica |
| Da conversa privada, feito por IA a partir da mensagem | Sai, também se a pessoa tiver acertado o texto depois | Igual |
| Da conversa privada, escrito à mão desde o começo | Fica: é um texto da própria pessoa | Sai, se foi escrito depois da mensagem |

Antes de apagar numa conversa privada, a tela avisa quando o resumo vai junto. Um resumo que a IA estava fazendo com o texto antigo não é guardado.

Os resumos de conversa privada anteriores à migração não dizem quem os fez. Todos contam como feitos por IA a partir do que havia na conversa quando foram salvos: saem na edição e na remoção de uma mensagem anterior a eles, mesmo os escritos à mão. Perder um resumo é melhor do que deixar nele, sem ninguém saber, o texto que alguém tirou. Quem esvazia o resumo e escreve de novo passa a ter um escrito à mão.

Quem quiser pede um resumo novo, que já nasce sem o texto antigo.

## O que fica

- O que alguém copiou de propósito: página da wiki, documento, lembrança ou tarefa.
- A resposta de um agente ou de uma pessoa que repete o texto. Cada um apaga só o que escreveu.
- A busca na web que já tinha saído na resposta a outra mensagem, mesmo que repita o texto desta. O que foi ao serviço de busca não volta.
- O motivo que a IA deu ao escolher quem respondia a outra mensagem. Ela lê também as anteriores, e o motivo sai com a pergunta que ele acompanha.
- A mensagem em que o agente perguntou ou propôs algo. Ela pode repetir o texto da pergunta e, na conversa privada, o nome do que foi proposto: o canal, a tarefa, a rotina, a página da wiki ou o documento. Vale também quando o que foi proposto não chegou a ser feito.
- A ação aprovada e feita, com os dados dela, e a pergunta que já tinha sido fechada. São o registro do que foi decidido, e só quem pediu os lê.
- A ação num serviço conectado que já tinha sido decidida ou vencida, seja qual for o fim dela, também a aprovada que a remoção impediu de sair. O que ela tentou no serviço pode precisar ser conferido depois.
- Do que saiu ou foi fechado com a mensagem e das respostas do agente, as linhas sem o texto: quando foram feitas, por qual agente e como terminaram. A busca em conversas laterais depende delas.
- As cópias de segurança. A mensagem volta se uma cópia feita antes da remoção for restaurada.

O canal, a tarefa, a rotina, a página da wiki e o documento que o agente propôs e que não foram feitos não ficam. Fora o nome, que pode estar na mensagem do agente, o texto deles só existia na proposta, e sai com a mensagem, seja qual for o motivo: a pessoa recusou, o prazo passou, alguém perdeu o acesso ou o agente foi arquivado, a criação não deu certo depois do sim, ou a página ou a pasta mudou antes do sim. Quando o agente é [apagado de vez](postgres-agents.md#deleting-an-archived-agent), o texto sai do mesmo jeito. O das mensagens e dos agentes apagados antes de esta regra existir continua no banco.

A lista de citações de uma resposta de agente aponta para a mensagem. Quem abre a citação vê a mensagem como está agora.

## No banco

A migração `0071_message_edits.sql` acrescenta `edited_at` e `deleted_at` a `messages`. Uma mensagem apagada mantém a linha, para a conversa que nasceu dela continuar no lugar, e o banco recusa que ela tenha texto. Duas colunas guardam o que a edição não deixaria mais saber: `sent_with_handles`, em `messages`, diz se a mensagem citava alguém quando foi enviada; `summary_through`, em `conversations`, diz até que mensagem a IA leu para fazer o resumo privado, e a migração a preenche nos resumos que já existiam. A migração também aceita sem texto uma pergunta cancelada (`agent_questions`) e sem o resumo criptográfico um recibo de envio (`message_receipts`).

As páginas usam `editMessage` e `deleteMessage`. A mudança chega como `message_changed`, com a mensagem inteira como está agora, só a quem a lê.

Os testes estão em `test/postgres-message-edits.test.ts` e `test/postgres-message-edits-ui.test.tsx`. Os de duas edições seguidas, em `test/message-edits-in-order-ui.test.tsx` e, no navegador, em `test/postgres-web-message-edits-in-order-ui.test.ts`.

### Histórico no PostgreSQL

A migração `0121_message_versions.sql` acrescenta a posição atual e os textos inativos à mensagem. O espaço da versão em exibição fica nulo. O texto de uma resposta oculta sai de `text` e vai para `saved_answer`. A coluna `version_handles` indica quais versões mencionavam agentes no momento do envio. A tentativa fica identificada por `stored_version`, fora das tentativas que podem ser retomadas. Depois da exclusão, o valor zero permite recusar uma resposta que já havia lido o pedido apagado. O servidor também retira os resumos automáticos das conversas laterais abertas nas respostas apagadas. A troca manda `message_changed` para o pedido, `messages_removed` para as respostas recolhidas e `message` para as restauradas.

Para reenviar, `editMessage` exige `answerAgain: true` e `expectedAt` igual ao horário da edição vista, ou zero para uma mensagem original. Uma gravação avança esse número mesmo quando duas chegam no mesmo milissegundo. Uma segunda chamada baseada na mesma tela não cria outra versão. A página usa a revisão que a pessoa viu em toda correção explícita, inclusive numa mensagem sem versões. O servidor devolve a revisão gravada. Se a pessoa continuou digitando enquanto a gravação aguardava confirmação, a próxima correção parte dessa revisão, inclusive se a pessoa reabrir o editor enquanto espera. Uma troca em outra aba continua a invalidar a correção pendente. Se a confirmação de uma versão se perder enquanto a pessoa digita, o editor preserva o rascunho, consulta o servidor e pede que a pessoa confira a versão em exibição antes de gravar de novo. As setas usam `showVersion`. Ao perder a confirmação, a página consulta a conversa lateral antes de avisar.

A prova HTTP usa um servidor PostgreSQL descartável em `test/postgres-message-edits.test.ts`. A página compilada passa pelo mesmo fluxo em Chromium em `test/postgres-web-message-versions-ui.test.ts`. Apenas o provedor de IA é simulado.
