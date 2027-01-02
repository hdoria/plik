# Chat empresarial

Este vocabulário descreve o [piloto empresarial](docs/plans/enterprise-pilot.md). Uma pessoa pode participar de várias equipes da mesma empresa.

## Pessoas e acesso

**Empresa** é a organização que administra seu espaço de trabalho e decide quem tem acesso a ele.
_Evitar_ usar “equipe” para a empresa inteira.

**Instalação** é o ambiente de uma empresa, com identidade, histórico e permissões próprios.

**Visita ao servidor** é o período em que a pessoa abre uma instalação no celular e usa a cópia local dos seus dados. A visita é confirmada quando o servidor entrega os dados atuais e os acessos da pessoa.

**Equipe** é um grupo de pessoas que compartilha acesso a recursos da empresa.
_Evitar_ “setor”, que agrupa agentes.

**Gestor de equipe** é um membro que põe e tira pessoas de uma equipe específica. O dono e os administradores escolhem o que a equipe concede.
_Evitar_ “administrador”, que tem atribuições na empresa.

**Papel base** é a posição de uma pessoa na instalação. Cada pessoa tem um só papel base, de dono, administrador ou membro.

**Padrão dos membros** é o conjunto de permissões que todo membro recebe na instalação.

**Papel personalizado** é um conjunto de permissões que se soma ao padrão dos membros. Só membros recebem papéis personalizados e podem acumular vários.

**Concessão** é uma autorização para usar um recurso. Uma pessoa recebe a concessão diretamente ou por uma equipe.

**Acesso efetivo** é o conjunto de recursos que a pessoa pode usar agora, consideradas as concessões, a situação da conta e as restrições de cada conversa.

**Convite** é o que deixa uma pessoa nova entrar, com o papel e o acesso escolhidos por quem convida. Serve a uma pessoa e acaba quando ela entra.

**Link para várias pessoas** é um link que deixa várias pessoas entrarem como membro, cada uma com o próprio e-mail confirmado. Só um vale por vez.
_Evitar_ “convite geral”.

## Conversas

**Envio pendente** é uma mensagem que a pessoa já pediu para enviar e que ainda aguarda envio, confirmação de entrega ou revisão no aparelho. Inclui os anexos e, quando for uma resposta, a referência à thread original.

**Canal fechado** é um canal que exige participação explícita. Um papel base ou personalizado, por si só, não dá acesso ao conteúdo.

**Conversa privada entre 2 pessoas** é a conversa restrita a esse par.
_Evitar_ “DM” para esse caso. No Tucano, a DM é a conversa de uma pessoa com um agente.

**Limite de histórico** é o momento do primeiro convite na instalação. Nos canais a que tem acesso, só o dono vê as mensagens anteriores a esse limite.

**Reunião** é uma chamada de áudio ou vídeo vinculada a uma conversa. O acesso depende da participação atual nessa conversa.

**Chamada com um agente** é a reunião de uma pessoa com o agente da conversa privada dela, por voz. O que os dois dizem fica na conversa como mensagens.

## Rotinas e skills

**Rascunho** é a versão que a pessoa está preparando ao criar ou editar uma rotina ou skill. Pode incluir mudanças feitas depois do último envio.

**Tentativa de salvamento** é o pedido para salvar uma versão do rascunho. Reenviar o mesmo pedido de criação sem confirmação mantém a tentativa, e escolher criar outro item inicia uma nova.

**Recibo de criação** é o registro que liga uma tentativa à rotina ou skill que ela criou. A falta de um recibo não prova que a criação falhou.

## Navegador dos agentes

**Sessão do navegador** é um perfil do Chrome que pertence a um agente, com seus logins, sua lista de sites e a lista de quem pode usar.

**Assumir** é tirar o navegador do agente para usá-lo. **Devolver** é passá-lo de volta.

**Turno** é o período entre duas trocas de controle do navegador. Um pedido só vale no turno em que foi feito.

## Área de trabalho dos agentes

**Área de trabalho** é o computador com tela que pertence a um agente, com seus arquivos e logins. Assumir, devolver e turno valem nela como no navegador.
_Evitar_ “computador do agente” para ela. Esse é o ambiente que roda código, sem tela, e termina com a resposta.
