# Identidade e evidência do trabalho dos agentes

**Estado: proposta.** O cartão, o resultado, as etapas de uma rotina e o assistente precisam retomar o mesmo trabalho depois de uma interrupção sem repetir o que já aconteceu. Mantemos o [contrato do chat](0002-preservar-contrato-do-chat.md) e o [núcleo único](0005-nucleo-unico.md).

## Decisão

- O servidor vincula cada trabalho a uma solicitação, à conversa e à pessoa que solicitou. O executor e quem aprova uma ação ficam registrados separadamente. Dividir o trabalho cria partes com identidade, contexto, saídas e cancelamento próprios, dentro dos limites da instalação. Um recado em andamento vai à parte escolhida.
- O evento de andamento e o resultado se referem ao trabalho existente. O estado persistente vem antes de publicar os eventos. Um resultado referencia versões de arquivos, registros do executor ou links de verificações que de fato existem.
- Na conversa ou rotina, o histórico mostra etapas, estados, horários e desfechos resumidos. A pessoa só lê o que a conversa, a rotina e o artefato permitem naquele momento. O histórico fica sem prompts, saída bruta, valores secretos e raciocínio privado.
- Uma rotina herda o modelo do agente ou usa uma escolha explícita entre os modelos autorizados. A execução registra o modelo que usou. Uma edição vale em disparos futuros e não muda os recibos. As regras de [provedores e orçamentos](0010-provedores-de-ia-e-chaves.md) continuam valendo.
- O assistente distribui trabalho com o acesso da pessoa e do agente. A pausa à espera de uma conexão guarda a etapa e sua condição de retomada. A concessão atual, o vínculo da conta externa e o estado do trabalho são conferidos antes de retomar uma vez.
- A visão diária lê os mesmos registros do Quadro, das rotinas e do Pra você, com os filtros de [acesso efetivo](0008-acesso-efetivo-das-equipes.md). Marcar que viu algo continua sendo uma decisão da superfície que o registrou.

## Consequências

Após queda ou troca de conta, o servidor reconcilia a tentativa original com acesso vigente. Se a escrita continuar incerta, ela fica bloqueada. Revogação ou suspensão invalida o trabalho daquela geração de acesso, mesmo após reativar a pessoa. O piloto começa com evidência de um trabalho individual. Partes paralelas e coordenação reusam a mesma identidade.
