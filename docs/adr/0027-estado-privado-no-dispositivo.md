# Estado privado no dispositivo

**Estado: proposta.** O rascunho precisa sobreviver ao fechamento sem aparecer em outra sessão. O bloqueio opcional do aplicativo precisa proteger o que já chegou ao aparelho. O servidor mantém a autoridade sobre a [sessão e o acesso](0005-nucleo-unico.md).

## Decisão

- O rascunho é local ao aparelho, por instalação, pessoa, conversa e thread. A página restaura só o que a sessão atual pode usar. Sair, trocar de servidor ou perder acesso descarta o estado correspondente. Anexos e conteúdo de aprovações pendentes ficam fora da persistência de texto.
- Com envio inconclusivo, o cliente preserva o identificador da tentativa junto ao rascunho e reconcilia a gravação pelo [recibo de envio](../server.md#sending-files-and-retrying-a-message). Expiração ou falta de confirmação mantém o resultado desconhecido e o cliente não repete o envio. Após confirmação, vai embora somente o texto daquela tentativa.
- No celular, bloquear é opcional e usa a autenticação oferecida pelo sistema. A prévia do seletor de apps, as notificações abertas com o app bloqueado e os links recebidos seguem o mesmo bloqueio. O aplicativo recebe o resultado da autenticação, sem guardar credencial biométrica ou código do aparelho.
- A primeira tela útil após desbloquear depende da sessão válida e dos acessos vigentes. Revogação remota e troca de instalação invalidam também leituras e conclusões assíncronas da sessão anterior.

## Consequências

Os clientes preservam as regras do [contrato do chat](0002-preservar-contrato-do-chat.md). Um aparelho indisponível pode exigir nova entrada. A instalação não ganha sincronização de rascunhos.
