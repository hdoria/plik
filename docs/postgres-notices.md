# O que há para ler em "Pra você" no PostgreSQL

"Pra você" tem três partes. A primeira pede uma decisão: perguntas, ações à espera de aprovação, documentos e [mudanças propostas para a wiki](postgres-wiki-changes.md#who-is-told). A segunda só pede leitura: mensagens de canal que chamam a pessoa pelo nome e respostas nas threads que ela segue. A terceira conta [como anda o dia dela](#o-dia). Este documento trata da segunda e da terceira. A primeira está em [Inbox](postgres-agents.md#inbox).

Quem recebe está em `src/core/postgres/notices.ts`; a lista e a leitura, em `src/core/postgres/notices-to-read.ts`; a tela, em `src/renderer/src/components/Notices.tsx`.

## Quem recebe

| Mensagem num canal | Quem recebe |
| --- | --- |
| Chama alguém com `@nome`, dentro ou fora de uma thread | Quem foi chamado, se lê o canal |
| Uma pessoa escreve `@everyone` ou `@all`, dentro ou fora de uma thread | Todas as outras pessoas que podem ler a mensagem naquele canal |
| Responde numa thread | Quem segue a thread |

Segue uma thread quem escreveu a primeira mensagem, quem escreveu nela e quem foi chamado nela. Não há botão para seguir ou deixar de seguir.

- Ninguém recebe aviso do que escreveu. Quem é chamado numa thread que já segue recebe um aviso só, o de menção.
- No menu de `@`, escolha **Pessoas do canal**. Os dois atalhos aceitam maiúsculas e minúsculas e valem fora de código. Usar os dois ou marcar alguém também pelo nome gera um único aviso por pessoa.
- Se alguém se chama All Lima, tanto `@All Lima` quanto `@alllima` chamam só essa pessoa. Para avisar o canal também, acrescente um `@all` separado. A mesma regra vale para nomes que começam com Everyone.
- Para um agente responder, chame-o pelo nome na mesma mensagem, como em `@all @lia pode resumir?`. Uma resposta de agente pode chamar pessoas pelo nome, mas não aciona a menção coletiva.
- `@nome` segue as regras do resto do chat (`src/core/person-mentions.ts`): vale o primeiro nome, o nome inteiro ou o nome sem espaços, fora de trechos de código. O nome de duas pessoas, ou o que um agente usa, não chama ninguém.
- Um agente também chama e responde. Se a resposta dele avisa só algumas pessoas, só elas recebem.
- Uma rotina não avisa por aqui: ela tem a própria lista de quem é avisado.
- Conversas entre duas pessoas e conversas com um agente ficam de fora, porque já têm a própria contagem.

## O que a pessoa vê

As 100 mensagens mais novas ainda não lidas, com quem escreveu, o canal, a hora e até 200 caracteres do texto. Se houver outras, a tela diz. Abrir uma leva à mensagem ou à thread em que ela está.

O número no botão "Pra você" continua a contar só o que espera uma decisão, com os [limites de IA perto do fim](postgres-reports.md#when-a-limit-is-near) que quem administra ainda não dispensou. O que há para ler acende um ponto, sem número, quando não há decisão pendente.

## Quando fica lida

| O que a pessoa faz | O que fica lido |
| --- | --- |
| Abre o canal | O que a chamou fora das threads |
| Abre a thread, ou está com ela aberta quando a resposta chega | Tudo daquela thread |
| Usa "Marcar como lido" ou "Marcar tudo como lido" | A mensagem, ou as da lista |

Abrir o canal não lê as threads, porque elas ficam fechadas nele. Uma thread só conta como aberta quando a mensagem que a começou está na tela.

A leitura fica no banco, e não no aparelho. Depois do commit, as outras páginas da pessoa recebem o evento `inbox` e leem a lista de novo. O evento não leva texto.

`readNotices` recebe `{ ids }`, com até 100 ids de mensagem, ou `{ threadId }`, que vale para a thread inteira, também para o que passou das 100 da lista. O servidor usa a pessoa que entrou e só mexe nos avisos dela. Um id que não existe, já lido ou de outra pessoa tem a mesma resposta: nada muda.

## Quem perde o acesso

O aviso não guarda o texto. Ele aponta para a mensagem, e cada leitura da lista confere de novo se a pessoa lê aquela conversa. Quem sai do canal, perde o acesso a ele ou é suspenso deixa de ver o aviso e o trecho na mesma hora, também com a página aberta. Se o acesso volta, o que não tinha sido lido volta com ele.

- O que é de um canal arquivado sai da lista e volta com ele.
- Mensagens anteriores ao limite do histórico do time, e respostas em threads que começaram antes dele, só aparecem para o dono, porque só ele as abre.
- Apagar a conversa apaga os avisos dela. Apagar os dados de uma pessoa removida apaga os dela.

## Quando a mensagem muda

Quem escreveu pode [editar ou apagar](postgres-message-edits.md) a mensagem depois que o aviso saiu.

| Mudança | O que acontece com os avisos |
| --- | --- |
| Edição | Os mesmos avisos continuam, lidos ou não, e o trecho passa a ser o do texto novo |
| Edição que acrescenta um `@nome` | Ninguém recebe aviso novo nem passa a seguir a thread. Para chamar alguém, é preciso mandar outra mensagem |
| Edição que tira um `@nome` | Quem tinha sido chamado continua com o aviso e continua a seguir a thread |
| Remoção | Os avisos da mensagem saem do banco e das páginas abertas, com o trecho. Quem só seguia a thread porque essa mensagem o chamou deixa de seguir |

Quem apaga o que escreveu numa thread continua a segui-la. Os avisos das respostas de uma thread ficam quando a mensagem que a começou é apagada, porque as respostas também ficam.

## O dia

Depois do que espera a pessoa, a página mostra como anda o trabalho dela:

| Grupo | O que tem |
| --- | --- |
| Em andamento | O que ela pediu a um agente e está na fila ou sendo feito, e os cartões dela na coluna que a equipe começou como "Fazendo" |
| Terminou hoje | O que ela pediu e acabou hoje: terminou, não terminou ou foi parado |
| Recentes | O mesmo, dos 7 dias antes de hoje |

Cada linha é um trabalho, e não uma resposta: a mensagem que pediu, com quantos agentes, tentativas e passos tiver levado. Ela diz quem faz, onde e como está, e abre a resposta, na thread dela. A de um cartão abre o quadro já nesse cartão. O que mudou por último vem primeiro. Os cartões vêm na ordem do quadro, depois dos pedidos.

- O que espera uma decisão da pessoa fica só na primeira parte da página, mesmo com outro agente ainda trabalhando no mesmo pedido, e volta ao dia quando ela decide ou o prazo acaba.
- Um pedido em que outro agente ainda trabalha está só em andamento.
- Uma rotina conta para quem ela responde. A de um canal também aparece, para quem lê o canal, quando deixou uma resposta ali, e uma rodada refeita vale pela última resposta. Uma rodada que não achou nada novo não aparece.
- Um agente que ninguém chamou só aparece depois que responde.
- Um cartão que foi para "Feito" sai da lista e não entra em "Terminou hoje", porque o quadro não guarda quando ele mudou de coluna.
- Abrir uma linha não marca nada como lido além do que a conversa já marca quando abre.
- O número no botão "Pra você" não conta nada do dia.

Hoje começa à meia-noite do relógio do servidor, e não do aparelho: o mesmo fuso das [rotinas](postgres-routines.md), onde está escrito como escolher outro.

### O que cada pessoa vê

O servidor lê tudo numa transação só, de um mesmo momento: primeiro quem a pessoa é agora, as conversas que ela lê e os agentes que ela vê, e depois só o que está ali dentro. O que ela não vê não está em título, em link nem na conta, e não faz a página dizer que há outros. Valem as regras do chat, também o limite do histórico do time.

O andamento de uma resposta é só de [quem pediu](postgres-reply-work.md). Quem lê o canal não fica sabendo por aqui que outra pessoa pediu algo, nem que a rotina de outra pessoa está rodando ou falhou sem deixar resposta.

Quem perde uma conversa ou um agente com a página aberta deixa de ver as linhas na hora, e uma resposta do servidor que já estava a caminho é descartada. A página não sabe de que equipes a pessoa participa. Por isso, quando o acesso de alguém muda ou a conexão volta, os cartões dos quadros saem na hora, com a conta deles e o aviso de que há outros, e só voltam se a leitura seguinte os trouxer. Se ela falha, nada de antes fica. Quem entra com outra conta no mesmo aparelho começa do zero.

### Quando algo não carrega

`dayWork` faz três leituras: o que foi pedido, o que terminou e os cartões. Se uma falha, as outras vêm, `missing` diz qual faltou, a página avisa e mantém o que já tinha daquela parte. Cada uma tem 5 segundos.

A página lê de novo quando algo muda, no máximo uma vez a cada 3 segundos, e quando o dia vira. Cada grupo traz até 30 linhas, e a página diz quando há outras. Nada disso vai com a abertura do app nem com os eventos, e não há tabela própria.

A consulta está em `src/core/postgres/day-work.ts`, e a tela, em `src/renderer/src/components/DayWork.tsx`.

No iPhone e no Android, o dia fica na tela Hoje, no lugar do resumo e da atividade que o aplicativo montava sozinho com as mensagens que já tinha. Aparecem três linhas de cada grupo, e **Ver tudo** abre o resto, com os sete dias anteriores. Uma linha abre a resposta, e um cartão abre, nele, o quadro da equipe na página do servidor, dentro do aplicativo. As regras de acesso, de falha e de nova leitura são as mesmas da página, e nada do dia fica gravado no aparelho. Num servidor que ainda não conta o dia, a tela continua como era. O código está em `mobile/android/src/core/DayWork.ts` e `mobile/ios/Core/Sources/TucanoCore/DayWork.swift`.

## Dados

A migração `0072_message_notices.sql` cria `message_notices`, com uma linha por pessoa e mensagem. A linha é gravada na mesma transação da mensagem: se a mensagem não fica, o aviso também não.

O que foi dito antes da atualização não gera aviso.

O aviso já lido continua na tabela, porque é ele que diz quem foi chamado numa thread e por isso a segue.
