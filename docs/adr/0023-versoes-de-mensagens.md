# Versões ao pedir outra resposta

**Proposta de 29/12/2026 para a [#1313](https://github.com/hdoria/popos/issues/1313).** Base do PopOS `46bad2298262a4aac7794a0cef6797e47aac1a0c`. A [edição simples](../postgres-message-edits.md) descarta o texto substituído. Preservamos essa escolha inclusive para quem usa um cliente antigo. Guardar o texto anterior sem avisar poderia reter uma senha que alguém acabou de retirar.

## Escolha e acesso

Salvar ou apertar Enter apenas corrige o texto em exibição. Essa correção não cria histórico nem chama o agente outra vez. Se já existem outras versões, elas continuam guardadas. A segunda ação, separada, avisa antes do envio que guarda versões do pedido e das respostas e que a troca vale para todos. Só essa escolha permite guardar os textos. Se o servidor não puder enfileirar outra resposta, desfaz também a edição e a criação de histórico.

Só quem escreveu, ainda lê e pode escrever ali pode criar ou trocar versões. O servidor confere o [acesso efetivo](0008-acesso-efetivo-das-equipes.md) e o limite de histórico na transação da conversa. Não há consulta às versões ocultas. As setas publicam a escolhida para quem pode ler cada mensagem agora, inclusive quem entrou desde a primeira versão. A seleção é comum à conversa. Quem perdeu o acesso não recebe o texto. Administrar a instalação não dá o direito de trocar a versão de outra pessoa.

## O que fica

Guardamos no PostgreSQL da instalação o texto das versões não selecionadas do pedido e das respostas diretas do agente. O texto selecionado continua na mensagem. Uma correção simples substitui apenas esse texto, mesmo depois de usar as setas. Os anexos do pedido pertencem à mensagem inteira. Não copiamos anexos, permissões de envio de arquivos, consultas pessoais, autorização de rede nem aprovações para o novo pedido. Trocar de versão não executa nada. Uma nova ação proposta exige decisão própria. Uma decisão anterior continua registrada.

Ao apagar o pedido, apagam-se os textos de todas as versões, inclusive os das respostas que fazem parte desse histórico. Continuam as regras existentes para registros de decisões, cópias feitas por pessoas e backups anteriores. Uma resposta já enviada a um provedor ou vista por alguém não pode ser recolhida. O histórico aumenta o que pode aparecer em cópias de segurança e o que um administrador com acesso ao banco pode ler.

## Escopo da troca

No [Tucano](https://github.com/eduwxyz/tucano/commit/564bf7aea18f0db8b30fb4135ab00a4001586e48) uma troca pode levar consigo a continuação da conversa. Aqui o histórico é do pedido e das respostas diretas. As mensagens posteriores das pessoas permanecem, inclusive em conversas laterais. Uma edição com nova resposta interrompe a anterior, inclusive na fila. A troca invalida resumos automáticos afetados e retira os textos ocultos da busca e do contexto dos agentes. Eventos saem depois do commit, conforme o [contrato do chat](0002-preservar-contrato-do-chat.md).
