# Limites das integrações operacionais

**Estado: proposta.** Eventos externos, sessões de código e controles interativos precisam passar pelas mesmas concessões dos [conectores remotos](0011-conectores-remotos.md) e pelas regras de [acesso efetivo](0008-acesso-efetivo-das-equipes.md).

## Decisão

- O servidor autentica, valida e limita um evento antes de enfileirar uma rotina. Uma entrega identificada pelo serviço e pelo destino cria uma execução. O conteúdo entra como dado externo. A execução fixa a revisão da rotina e revalida o acesso da pessoa que a salvou, o destino e as aprovações aplicáveis. O remetente externo não se torna uma pessoa da instalação.
- O T3 Code mantém o projeto e a sessão de código. O PopOS guarda a referência, mostra as perguntas e publica progresso e evidência na conversa autorizada. Cada projeto é concedido por instalação e por agente. Pedidos de escrita usam as aprovações vigentes.
- Uma interface MCP roda em área isolada, com autorização por conector e origens explícitas. A interface usa o mesmo caminho de permissões e aprovações das outras ferramentas. O texto é a saída disponível onde a interface não roda.
- Trocar a origem de um conector exige nova entrada. As concessões aguardam reconfirmação e os pedidos ligados à entrada antiga são encerrados. Uma escrita incerta permanece ligada à entrada original e só é consultada com autorização vigente. A conta nova não pode repetir a ação.
- Caixa compartilhada começa com leitura e rascunho, e envio aprovado por ocorrência. Para Google Docs e Slides, a aprovação cobre o trecho e a revisão exatos. Aplicar ou desfazer confere a versão e recusa uma alteração concorrente.
- O Postgres de relatórios é acessado por MCP remoto autorizado, com uma identidade de menor privilégio e transações de leitura. O primeiro recorte oferece somente operações parametrizadas em relações previamente autorizadas, com teto de tempo e de resultado. O banco da instalação fica fora do conector.

## Consequências

O [núcleo único](0005-nucleo-unico.md) mantém a identidade, o histórico e a retomada no PopOS. Credenciais ficam no servidor. Uma escrita incerta bloqueia nova execução até uma conferência conclusiva do resultado original.
