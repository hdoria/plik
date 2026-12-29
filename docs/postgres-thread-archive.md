# Arquivar uma thread

Decisão para a #1314 sobre a base `871ae4aa75c7a99f616be7a34711cfa122566d42`. A referência é o [Tucano em 564bf7ae](https://github.com/eduwxyz/tucano/tree/564bf7aea18f0db8b30fb4135ab00a4001586e48). Não há dependência de versões de mensagens nem de outra issue da fila. O servidor já guarda raízes, respostas, perguntas e propostas.

- Em `src/core/index.ts`, `archiveThread` usa `reachMessage`. Qualquer pessoa ativa que lê a raiz pode arquivar e trazer de volta para todos, inclusive outra pessoa que não escreveu a mensagem. A permissão de escrever não participa, e por isso a ação também vale num canal guardado: ela só muda uma marca para quem já lê a thread. No PostgreSQL, a transação confere acesso efetivo, canal fechado, conversa privada e limite do histórico sob a trava da conversa. Uma resposta, uma raiz ausente e uma inacessível recebem a mesma recusa. A raiz pode existir antes da primeira resposta.
- Como em `test/message-changes-core.test.ts`, a marca pertence à raiz. A busca, as respostas e os arquivos continuam disponíveis. Repetir a mesma ação não muda a data nem gera evento. Usamos `message_changed` após o commit para atualizar a mensagem inteira conforme cada leitor a vê, sem criar atividade, aviso ou contagem de não lidas.
- Em `bringThreadBack`, uma nova fala reabre a thread. O PostgreSQL registra a hora do arquivamento depois de obter a trava da conversa e ordena envios de pessoas pela gravação, mesmo no mesmo milissegundo. Reenviar um recibo já gravado não conta. Como o PostgreSQL só escreve a mensagem final de um agente, usamos a data de criação da tentativa para distinguir o trabalho em andamento. Novas tentativas, inclusive após aprovação explícita do uso da internet, recebem a data depois de obter a trava. Uma pergunta ou proposta de aprovação reabre mesmo quando a tentativa já existia. Arquivar não muda a tentativa, não decide a proposta e não concede acesso a recurso algum.
- A web e o desktop compartilham o painel e a linha recolhida. Os apps da referência não implementam a ação. Nos apps do PopOS a thread continua acessível pela linha recolhida e pode ser arquivada ou reaberta no cabeçalho. Numa conversa direta, pressione a mensagem inicial que já tem respostas para abrir o menu e arquivar a thread. No Android, o botão Mais opções da mensagem abre o mesmo menu. O histórico exibe a conversa inteira ao abrir a thread. No modo Leve, as respostas de uma conversa direta continuam na própria conversa. Se a busca ou um link aponta para uma resposta arquivada, o cliente carrega a raiz para abrir o painel. O painel fica aberto até a pessoa fechá-lo. Assim, uma nova pergunta ou a abertura de um aviso da mesma thread preserva o rascunho.
- Uma recusa mostra o motivo. Sem confirmação, o cliente consulta o estado da raiz sem repetir a alteração. No celular, recarregar a conversa mantém esse pedido ativo, mas perder acesso ou sair da conta o invalida. Se uma atualização completa chegar durante a consulta, ela prevalece sobre a leitura antiga.

![No canal geral, a thread arquivada ocupa uma linha. A busca abre a resposta no painel lateral.](images/pt/thread-archive.png)

## Como conferir

Com o build atual, Docker e Chromium, use o [ambiente da prova](postgres-proof.md). Os testes criam instalações e perfis descartáveis. Nenhuma chamada sai para provedor de IA. Os testes usam provedores e computadores simulados para controlar quando chegam as respostas, perguntas e propostas. As transações e as travas são do PostgreSQL.

```sh
NODE_OPTIONS=--no-experimental-sqlite POSTGRES_PROOF=1 npx vitest run --maxWorkers=1 \
  test/postgres-drizzle-schema.test.ts test/postgres-message-edits.test.ts \
  test/postgres-message-edits-ui.test.tsx test/postgres-phone-history.test.ts \
  test/postgres-web-chat.test.ts test/postgres-web-chat-ui.test.ts \
  test/postgres-agent-attempts.test.ts test/postgres-computer-use.test.ts \
  test/postgres-attachments-desktop.test.ts
```

- O teste de mensagens usa HTTP e SSE para conferir os leitores, uma página adicional, o histórico, a busca, a reversão de uma transação e as decisões que continuam pendentes. Os testes de tentativas e de uso do computador colocam uma nova tentativa e uma aprovação explícita na fila atrás do arquivamento. O de interface simula a perda da confirmação e a revogação durante a releitura.
- O teste web abre dois navegadores no mesmo servidor. A busca por uma resposta abre a thread recolhida. O teste do desktop usa a janela conectada do Electron e precisa de uma sessão gráfica e armazenamento de credenciais.
- O teste de histórico usa dois clientes Android com o código de rede e estado do app. No Mac, acrescente `IPHONE_PROOF=1` para exercitar também o núcleo do iPhone. Os testes de estado em `mobile/android` e `mobile/ios/Core` incluem a conversa privada com respostas em linha. A prova de rede não desenha as telas nativas.
