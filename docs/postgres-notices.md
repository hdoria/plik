# O que há para ler em "Pra você" no PostgreSQL

"Pra você" tem duas partes. A primeira pede uma decisão: perguntas, ações à espera de aprovação, documentos e [mudanças propostas para a wiki](postgres-wiki-changes.md#who-is-told). A segunda só pede leitura: mensagens de canal que chamam a pessoa pelo nome e respostas nas threads que ela segue. Este documento trata da segunda. A primeira está em [Inbox](postgres-agents.md#inbox).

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

## Dados

A migração `0072_message_notices.sql` cria `message_notices`, com uma linha por pessoa e mensagem. A linha é gravada na mesma transação da mensagem: se a mensagem não fica, o aviso também não.

O que foi dito antes da atualização não gera aviso.

O aviso já lido continua na tabela, porque é ele que diz quem foi chamado numa thread e por isso a segue.
