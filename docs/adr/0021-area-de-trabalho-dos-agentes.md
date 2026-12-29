# Área de trabalho dos agentes

**Decisão de 27/12/2026, com a medida de custo ainda por fazer.** Cada agente pode ter um computador Linux com tela, numa caixa isolada do [executor](0016-computador-dos-agentes.md). A pessoa vê a tela ao vivo no PopOS, assume o controle e devolve. O agente abre programas, clica e digita ([#1009](https://github.com/hdoria/popos/issues/1009)).

Vem desligada. Nada aqui muda a caixa que roda código nem o [navegador dos agentes](0017-navegador-dos-agentes.md).

## O que foi decidido por quem dirige o produto

| Pergunta | Resposta |
| --- | --- |
| Por onde começar | Pela tela ao vivo. O canal criado para ela serve depois ao navegador |
| O que fica guardado | Arquivos e logins ficam entre um uso e outro |
| Internet | A regra do computador que roda código: um sim por resposta |
| De quem é o que fica guardado | A regra do agentes.chat, descrita abaixo |

O agentes.chat é referência de comportamento. Nada do código dele é copiado aqui.

## De quem é

**Uma área por agente**, com os mesmos arquivos e logins para todos que o usam. Um login feito uma vez vale até o site encerrar. Outro agente não o recebe.

Como a área guarda contas que outras pessoas abriram, **controlar é mais restrito que pedir trabalho**:

| Quem | Pede trabalho nela | Vê a tela | Assume o controle |
| --- | --- | --- | --- |
| Dono e administradores | Sim | Sim, menos com outra pessoa no controle | Sim |
| Quem pediu o trabalho em andamento | Sim | Enquanto ele dura, menos com alguém no controle | Não |
| As outras | Não | Não | Não |

**Ter criado o agente não dá direito à tela** (decidido em 28/12/2026; antes, este texto dava). A área é uma só para a equipe toda, com contas que outras pessoas podem ter aberto. Quem criou o agente sem ser administrador fica na linha que lhe cabe: a de quem pediu o trabalho ou a das outras pessoas. A regra está num lugar só (`mayUseDesk`, em `src/core/postgres/desks.ts`): o servidor a consulta a cada imagem e a cada gesto, e a página mostra o que ele responder.

**Com alguém no controle, só essa pessoa vê a tela**, porque pode haver uma senha sendo digitada. As outras veem que ela está ocupada, e com quem. Isso vale para todas as linhas da tabela, inclusive o dono.

Quando precisa de uma pessoa, para entrar numa conta por exemplo, o agente só chama quem pode assumir. Se ninguém pode, ele diz isso.

Pedir trabalho exige também o que o computador que roda código já exige: a escolha do agente por um administrador e a permissão `use_computers`. Ver e assumir exige o mesmo, além de ser dono ou administrador.

Consequências, que a tela precisa dizer a quem vai entrar numa conta:

- **Quem pede trabalho ao agente faz ele agir com as contas abertas ali**, mesmo sem poder assumir. Uma conta pessoal não deve ser aberta num agente que outras pessoas usam.
- **Dono e administradores veem a tela** enquanto ele trabalha para outra pessoa, mesmo que o pedido tenha vindo de uma conversa privada. Isso é mais do que veem hoje, porque não entram em conversas privadas alheias. O aviso antes do primeiro uso diz isso. **A própria tela mostra quem está assistindo naquele momento**, e cada vez que alguém assiste ou assume entra no histórico da equipe, antes da primeira imagem ou do controle. Se o registro não pode ser gravado, nada é entregue.

**Quem perde o acesso** (removido, suspenso, sem a permissão ou sem ver o agente) para de ver e de controlar na hora. Se estava no controle, ele [termina](#quando-o-controle-termina) e a tela fica escondida. As contas que essa pessoa abriu **continuam na área**, porque são do agente. O PopOS não consegue sair delas no site. A tela de remoção lembra disso e oferece apagar a área.

**Apagar** é do dono e dos administradores. Apaga tudo: arquivos, logins e programas abertos. Arquivar o agente fecha a área, e excluí-lo apaga. Se o executor está desconectado, o pedido fica na fila, e a tela diz que ainda não foi apagado.

**Tirar só o computador do agente fecha a área e mantém os arquivos guardados** (decidido em 28/12/2026). Ninguém entra nela enquanto isso. Se o computador é devolvido, a área abre com eles. Só apagar a área ou excluir o agente os apaga. Assim, uma mudança de permissão feita por engano não perde os arquivos de todos. Em troca, eles ocupam disco até alguém apagar.

## Uma resposta por vez

**A área atende uma resposta de cada vez.** Com uma tela só, o sim de internet de uma pessoa valeria para o trabalho da outra, e uma veria o que a outra pediu. Enquanto alguém está no controle, nenhuma resposta começa.

Até três respostas esperam pela mesma área. A ordem e o prazo de 10 minutos começam quando o servidor autoriza o pedido a entrar na fila. A conversa mostra a espera e deixa pará-la. O quarto pedido recebe a mesma resposta de quem esperou os 10 minutos: a área está em uso. A resposta não diz com quem nem para quê. Cada pessoa tem uma resposta por vez em áreas de trabalho, como no computador que roda código. Enquanto espera pela área, o pedido fica fora do limite de quatro respostas simultâneas da instalação.

### A troca de quem usa a tela

**Quem vem depois só recebe a tela quando a saída anterior acabou e, se é o caso, quando ela está vazia.** Usa a tela uma resposta ou a pessoa no controle. A ordem é sempre a mesma:

1. Quem estava usando para na hora e deixa de ver a tela, inclusive quem pediu a resposta que acabou.
2. A internet que estava aberta fecha, seja da resposta ou da pessoa, e o elo confirma, como no ADR 0016. A página diz que está fechando a internet. Quando não havia internet aberta, não há o que esperar.
3. Se a tela [deve começar vazia](#quando-a-tela-começa-vazia), tudo o que roda como o usuário da área é encerrado, e a área de transferência é esvaziada. Os programas têm até 15 segundos para fechar enquanto trabalham, para que um documento que está sendo salvo chegue inteiro. Quem fica 0,3 segundo quase sem usar o processador está esperando uma pessoa, e ninguém vê a tela nesse tempo, então a espera acaba ali: a página avisa antes. Depois são encerrados à força, e o que não foi salvo se perde. Isso vale também para quem mandou salvar no instante anterior, quando a gravação ainda não tinha começado: o arquivo que existia fica inteiro, como estava. **A caixa confirma que não sobrou nenhum**, joga fora o que eles deixaram e começa a sessão de novo, como na abertura: a tela, as molduras das janelas e a barra com os programas também são encerradas aqui. Ela só confirma este passo com a tela nova pronta.
4. Só então a tela, as mãos e uma internet nova passam a quem vem depois. A internet de antes não vem junto. Uma saída nova só se abre [para quem tem direito a ela](#internet-e-contas-abertas-ao-mesmo-tempo).

**Sem a confirmação do passo 2 ou do 3, a área fecha.** Ninguém recebe a tela no lugar.

Isso vale para [assumir](#assumir-e-devolver), devolver, [a tela escondida](#quando-o-controle-termina) e a resposta seguinte. Vale também para quem escolhe fechar todos os programas ao devolver.

**Uma troca em andamento conta como uso**, desde o pedido de assumir até o controle começar ou o pedido falhar. A área já está reservada para quem vai receber a tela: não cede lugar, a contagem para fechar por estar parada não corre, e ninguém mais assume nem começa uma resposta. Uma tela escondida, enquanto uma resposta espera por alguém, também não cede lugar nem conta tempo, e quem pode assumir continua podendo abri-la.

### Quando a tela começa vazia

A resposta seguinte começa com a tela vazia:

- se quem usou a tela por último não é quem pede agora;
- se o pedido vem de outra conversa;
- se a tela está escondida, porque o controle terminou sem que a pessoa devolvesse.

Se é a mesma pessoa, na mesma conversa, as janelas continuam abertas, para que ela possa seguir o trabalho.

**Assumir o controle conta como usar.** Se a Ana pede algo, um administrador assume, abre uma conta e devolve, o próximo pedido da Ana começa com a tela vazia. Senão ela veria o que o administrador deixou aberto. Se foi durante uma resposta que alguém assumiu e devolveu, ela continua com a tela como está, e quem devolve é avisado de que quem pediu o trabalho vai ver.

O que passa de uma pessoa à outra são os arquivos e os logins, que são do agente. A tela avisa isso no primeiro uso.

## Quantas áreas cabem

As caixas são serviços fixos do Compose, então **a quantidade de caixas `desk` é a de áreas abertas ao mesmo tempo**. A instalação traz uma, num perfil desligado. Quem tem memória para mais acrescenta outras. A medida de custo pode mudar esse número.

**Uma área parada cede lugar.** Parada é a que não tem resposta em andamento ou esperando com a tela escondida, alguém no controle nem [uma troca](#a-troca-de-quem-usa-a-tela) em andamento. Só assistir não a segura. Cede a que está parada há mais tempo: ela guarda a pasta, fecha e a caixa volta vazia para o outro agente. Quem assistia é avisado do motivo. Se a pasta não pôde ser guardada, ela não cede.

Se nenhuma está parada, a resposta entra na espera descrita acima, e ouve a mesma coisa se o tempo acabar.

## Em qual executor ela mora

**A área de um agente mora num executor só**, escolhido na primeira abertura e gravado no banco. É lá que está a pasta guardada, que nunca passa pelo servidor. O agente volta sempre a ele, mesmo que outro tenha caixa livre.

| O que acontece | O que o PopOS faz |
| --- | --- |
| O executor está desconectado | O agente responde que a área está fora do ar. Nada se abre em outro |
| O executor voltou sem a pasta, por uma reinstalação, por exemplo | O servidor sabe que havia uma. A área não abre até quem pode apagá-la confirmar que ela começa vazia, que é a única escolha |
| O executor voltou com uma pasta mais antiga, por uma cópia da máquina, por exemplo | O servidor sabe qual foi a última cópia e vê a diferença. A área não abre até quem pode apagá-la escolher, numa tela que diz de quando a pasta é: usar essa, sem o que mudou depois dela e com os logins daquele dia, ou começar vazia, o que a apaga |
| A pasta do executor é mais nova que a cópia que vale no servidor | Acontece quando o servidor para antes de anotar que a última cópia terminou. Se o identificador dela é um que ele entregou depois da última escolha, ela vale, e ele a anota. Se não é, a área não abre até quem pode apagá-la escolher, como na linha anterior |
| O banco foi restaurado de um backup | Nenhuma área abre até o executor ser conectado de novo e quem pode apagá-la confirmar. A tela diz se o executor ainda tem a pasta, de quando ela é e se é mais nova que o backup. A pessoa escolhe entre usar essa pasta, com os logins que estão nela, e começar vazia, o que a apaga |
| Alguém decide seguir em outro executor, ou sem a pasta | Quem pode apagar a área confirma, numa tela que diz que ela começa vazia. Apagar a antiga fica na fila até aquele executor voltar |
| Um administrador remove o executor do PopOS | A tela lista os agentes que têm arquivos lá, pelo que o servidor sabe, e pergunta. Com ele conectado, dá para apagar as pastas antes, e se alguma não for apagada o executor não sai. Também dá para deixá-las, para trocar a chave ou mudar a conexão sem perder nada: a próxima abertura pergunta. Sem ele, só dá para deixar, e a tela diz que elas continuam naquela máquina e como apagá-las lá |

**Cada cópia leva um número e um identificador aleatório.** O servidor escolhe os dois e os grava no banco antes de entregá-los ao elo, que os grava no pacote. O elo recebe adiantados os da cópia seguinte, porque também guarda a pasta quando perde o contato com o servidor. O identificador diz se a cópia vale, e o número só diz qual é mais nova. O número é sempre maior que qualquer um que o servidor já anotou ou viu no executor, mas depois de restaurar o banco ele pode se repetir. O identificador, não.

**Sem perguntar, o servidor só abre a pasta com o identificador que ele anotou como válido ou, se for mais nova, a que traz um identificador que ele entregou depois da última escolha.** Toda escolha desta tabela grava qual cópia passa a valer, ou que nenhuma vale ainda, e as seguintes recebem números e identificadores novos. Por isso:

- A próxima cópia nunca parece mais antiga, e a pergunta não volta na abertura seguinte, mesmo antes da primeira cópia de uma área que começou vazia.
- Uma pasta deixada para trás que apareça depois, com qualquer número, não se abre nem é apagada sozinha, e a tela pergunta. Só a que alguém já mandou apagar sai sem perguntar, quando a fila chega nela.

Depois de restaurar o banco, o que ele diz também pode ser antigo. Por isso aquela linha pergunta sempre, sejam quais forem o número e o identificador da pasta.

Uma pasta só é oferecida à instalação e ao agente que a gravaram.

**Quando não está anotado onde a pasta mora, o servidor pergunta a todos os executores conectados antes de abrir.** Isso acontece na primeira abertura, depois de restaurar o banco e quando o executor dela foi removido. Se algum tem uma pasta daquele agente, a área pergunta. Uma pasta danificada só dá a escolha de começar vazia. Uma área só abre num executor que pode guardar a pasta.

**O que foi mandado apagar de um executor que saiu do PopOS é apagado em qualquer um onde aparecer.** A mesma máquina pode voltar com outra chave, e o identificador é de uma cópia só. O pedido continua gravado também depois de restaurar o banco. De um agente excluído sai qualquer cópia, em qualquer executor, mesmo uma que o servidor não conhecia. Esse pedido fica gravado para sempre, porque uma máquina com outra cópia pode aparecer depois.

**Depois de restaurar o banco, pergunta também a área que nunca tinha sido aberta até o backup.** Ela pode ter sido aberta depois dele, e o servidor não tem como saber.

**Não ter visto a pasta não é o mesmo que ela não existir.** Se nenhum executor conectado a tem e o dela saiu do PopOS, a pergunta diz que a pasta pode estar numa máquina que não está ligada.

**O PopOS nunca abre uma área vazia no lugar de outra sem alguém confirmar.** Levar a pasta de um executor para outro fica para depois.

## A caixa

A área roda num tipo próprio de caixa, `desk`, com as regras da caixa de código: sem rede, sistema só de leitura, sem privilégios, com limite de memória, processador e processos, e conferida pela sonda antes de cada uso. As provas de que a caixa de código volta vazia continuam valendo para ela. A `desk` tem provas próprias: a pasta de um agente nunca aparece na caixa de outro, e, quando duas pessoas pedem ao mesmo agente, a segunda não começa antes de a internet da primeira fechar nem vê o que a primeira tinha na tela. O mesmo vale para quem pede de novo depois que outra pessoa esteve no controle. Também são provados os fins do controle: por falta de sinal, por perda de acesso, por área fechada e por reinício, a internet da pessoa fecha, e nem a resposta em andamento nem quem assistia vê a tela que ela deixou. E o começo: quem assume com a internet da resposta aberta não recebe a tela nem as mãos antes de ela acabar. E a limpeza: com um programa que se recusa a fechar, ninguém recebe a tela, as mãos nem a internet antes de a caixa confirmar que ele acabou, e, sem essa confirmação, a área fecha. E a pasta: depois de restaurar o banco, uma cópia antiga com o mesmo número de uma nova não se abre sozinha. Três diferenças:

- **Dura mais que uma resposta.** A pessoa entra numa conta entre uma resposta e outra. A área fecha depois de 15 minutos parada e sem ninguém vendo, e em 12 horas de qualquer modo, mesmo com alguém no controle. Quando o servidor reinicia ou o elo perde o contato com ele, o elo guarda a pasta e fecha a área. Fechar encerra a internet, o controle e a resposta em andamento.
- **Guarda uma parte da pasta.** A caixa continua sem volume, porque uma pasta montada passaria de um agente ao outro por engano de configuração, e a sonda a recusa. O elo entrega o pacote guardado daquele agente ao abrir e recebe outro depois. A seção [A pasta guardada](#a-pasta-guardada) diz o que entra e como é gravado.
- **Só executa o que está numa lista.** É a seção seguinte.

### Os programas

No X11, um programa enxerga os outros da mesma sessão. Um programa deixado na área leria as teclas da pessoa. Montar as pastas com `noexec` impede que um arquivo baixado seja executado direto, mas **não impede que um programa da imagem o interprete**: uma macro do LibreOffice, um script lido por `sh` ou Python, um atalho `.desktop`. Por isso:

- **A imagem tem poucos programas:** gerenciador de janelas, painel, gerenciador de arquivos, LibreOffice, editor de texto e leitores de PDF e de imagem. Outro só entra por revisão.
- **O usuário da área não executa interpretador nenhum.** Terminal, `sh`, Python, Perl, Java e compiladores ficam fora da imagem ou sem permissão para ele. Isso inclui o Python do LibreOffice e o Node do programa que segura a caixa. Os lançadores abrem os programas direto, sem `sh`.
- **As macros ficam desligadas** pela configuração do sistema, travada para que a da pasta não a mude.
- **Atalhos `.desktop` só valem os da imagem.** O gerenciador de arquivos não abre os que estiverem na pasta.
- **A sonda confere pela lista, não por nomes conhecidos.** Como o usuário da área, ela procura tudo o que ele consegue executar. Qualquer coisa fora da lista da imagem recusa a caixa. Ela também confere que a configuração das macros está travada.

O que isso não segura: uma falha num desses programas, explorada por um arquivo, roda código dentro dele. Quem precisa rodar código usa a outra caixa.

## A pasta guardada

**Volta só o que está numa lista, nunca a pasta inteira.** Assim o que um ataque deixou não religa sozinho.

| Volta na próxima abertura | Nunca volta |
| --- | --- |
| A pasta de arquivos da área | Início automático, atalhos, menus e configuração da sessão |
| Os logins de cada programa, por caminhos escritos na imagem. No começo não há nenhum: eles chegam com o Chrome | Configuração, modelos, macros e extensões dos programas |
|  | Caches, área de transferência e o que não foi salvo |

Tudo da coluna da direita começa como na imagem. O custo é que uma preferência mudada num programa não fica. Na pasta de arquivos só entram arquivos comuns e pastas: atalhos do sistema de arquivos, arquivos especiais, nomes ocultos e permissão de executar ficam de fora. A caixa aplica essas regras ao guardar e **de novo ao abrir**, porque o pacote pode ter sido feito por uma caixa dominada.

Um documento malicioso guardado ali continua sendo malicioso quando alguém o abre. O que a regra evita é ele agir sem ninguém abrir.

**Como é gravada:**

- **Quando:** ao fechar, ao fim de cada resposta, quando o controle termina e a cada 10 minutos de uso. Ao fechar, os programas têm até 15 segundos para terminar antes. Nas outras vezes eles ficam parados enquanto a cópia é feita, para que ela seja de um momento só. Ainda assim, um arquivo que estava sendo salvo pode ficar pela metade, como numa queda de luz.
- **A nova só substitui a anterior quando está completa.** O elo grava ao lado, confere o tamanho e o resumo que a caixa disse, garante que está no disco e só então troca de uma vez. Se algo falha no meio, vale a anterior. Cada cópia tem um número e um identificador, que o servidor escolhe ([em qual executor ela mora](#em-qual-executor-ela-mora)).
- **Tamanho:** a pasta da área tem o mesmo limite do pacote. Quando ela enche, o programa diz que não há espaço, como num disco cheio, e a tela avisa antes disso. Se mesmo assim chega um pacote maior, o elo o recusa, a cópia anterior fica, e a tela diz que as últimas mudanças não foram guardadas.
- **Caminho:** o pacote tem um próprio entre a caixa e o elo, porque os arquivos de hoje têm no máximo 32 MB. O elo o trata como bytes e não o abre.
- **Sem cifra.** O pacote fica legível num volume que só o elo monta. Quem é administrador daquela máquina consegue ler os arquivos e usar os logins. Cifrar com uma chave guardada ao lado não mudaria isso. Quem quer essa proteção cifra o disco da máquina.

Se a caixa morre sem fechar, perde-se o que mudou desde a última cópia. O pacote fica fora do backup, como o perfil do navegador. Depois de uma restauração, vale a regra de [em qual executor ela mora](#em-qual-executor-ela-mora).

## O canal ao vivo

Hoje o servidor pede um trabalho e espera o resultado. Ver e controlar pede uma linha aberta.

**O servidor pede, o elo liga.** A resposta de `/runner/next` traz um pedido de linha (_attach_) para um ambiente aberto. O elo faz uma conexão nova ao servidor, com a chave do executor e o número daquele pedido, que vale uma vez e por 30 segundos. Do outro lado, ele abre uma conexão com a caixa. Depois disso só repassa bytes, nos dois sentidos, sem ler. Nenhuma porta se abre na máquina do executor.

- **É um WebSocket**, porque túneis e intermediários comuns passam esse tipo de conexão. O elo usa o cliente do próprio Node, que envia a chave no cabeçalho. O servidor precisa de uma biblioteca (`ws`).
- **O servidor confere antes de aceitar.** A chave é conferida antes de a conexão virar WebSocket. O número do pedido só vale para o executor e o ambiente para os quais foi feito, uma vez. As mensagens têm tamanho máximo, e a compressão fica desligada.
- **Várias linhas por ambiente.** O pedido de imagem espera a próxima mudança, e o clique da pessoa não pode ficar na fila atrás dele. Então imagem e mãos têm linhas separadas.
- **Cada lado segura o outro.** Se um não consegue receber, o outro para de mandar. Nada se acumula sem limite.
- **Queda é dita logo.** Uma linha que cai fecha a outra ponta, e o que estava em andamento falha. **Nada é repetido sozinho:** um clique sem resposta não é refeito.
- **Nada do que passa vai para log ou mensagem de erro.** Por ali passam senhas digitadas.

O navegador (#187) usa o mesmo canal, sem mudança: ele também só precisa de bytes, de mais de uma linha e de um ambiente que dure além da resposta.

## A imagem

**Uma imagem por pedido, sempre a mais nova**, como no navegador. A página pede, recebe um JPEG e só então pede outro. O servidor confere o acesso no pedido e de novo antes de entregar. A imagem vem de uma caixa em que não se confia, então ele também confere o tamanho e que é mesmo um JPEG, e a serve com `nosniff`. Uma linha lenta recebe menos imagens, nunca imagens atrasadas. Nada é gravado.

A alternativa era repassar o protocolo VNC até a página, com uma biblioteca pronta. Rola melhor e gasta menos processador. Ficou de fora por três motivos:

- a página leria um protocolo inteiro escrito por uma caixa em que não se confia, e um JPEG é bem menos que isso;
- o acesso seria conferido só de tempos em tempos, e não a cada imagem;
- seriam duas telas ao vivo no produto, uma para o navegador e outra para a área.

Se a medida mostrar que a imagem por pedido é lenta demais, essa escolha volta para revisão.

## Assumir e devolver

Valem as regras do navegador: um só no controle, um número de turno a cada troca, e o pedido de um turno que passou é recusado. O código é próprio (`src/core/desk-control.ts`), porque aqui há mais de uma pessoa que pode assumir, uma tela escondida e uma troca que só vale depois que a caixa confirma.

**O turno fica na memória do servidor, e o histórico no banco.** Uma área não sobrevive ao servidor, então o turno também não precisa. Cada abertura tem um identificador aleatório, que acompanha todo pedido: depois de um reinício, nada do que foi pedido antes vale na área nova, mesmo que o número do turno se repita.

- **Ao assumir**, vale [a regra da troca](#a-troca-de-quem-usa-a-tela): o agente para na hora, e a pessoa só recebe a tela e as mãos quando a internet da resposta acabou. Antes disso, essa saída ainda poderia levar o que ela digitasse. Com a pessoa no controle, o agente não vê nem age, e as outras pessoas não veem a tela. A resposta libera sua vaga e espera até 10 minutos, mesmo se a tela ficar escondida. Ao devolver, a área continua reservada enquanto a resposta consegue uma vaga de novo, dentro do prazo da mesma pausa. A soma de todas as pausas de uma resposta é de até 20 minutos. Passado qualquer um desses limites, a resposta termina e quem assumiu continua no controle se ainda estiver usando a área.
- **Ao devolver**, vale a mesma regra. A área de transferência é esvaziada, e o agente precisa olhar de novo antes de agir.

### Quando o controle termina

O controle termina quando a pessoa devolve, mas também sem ela querer. **Só devolver mostra a tela aos outros**, porque só aí a pessoa conferiu o que ficou nela. Em todos os casos vale [a regra da troca](#a-troca-de-quem-usa-a-tela).

| Como termina | A tela | A internet que a pessoa abriu | A resposta em andamento |
| --- | --- | --- | --- |
| Ela devolve | Volta a quem podia vê-la | Fecha | Continua, depois de olhar de novo |
| Fica 2 minutos sem sinal | Escondida | Fecha | Fica parada, sem ver nem agir |
| Perde o acesso | Escondida, na hora | Fecha | Fica parada, sem ver nem agir |
| A área fecha, por qualquer motivo, ou o servidor reinicia | Some com os programas | Fecha | Termina |

**Uma tela escondida só é aberta por quem pode assumir**, ao assumir. Até lá, ninguém a vê, e quem pode assumir é avisado. Depois de conferir, essa pessoa devolve, com os programas como estão ou todos fechados. A resposta parada espera por isso até 10 minutos e então termina, dizendo que precisa de alguém. Se ninguém abre, o próximo pedido começa com a tela vazia.

## A senha

| Caminho | O que o segura |
| --- | --- |
| Registro e banco | O que a pessoa digita vai pela linha das mãos, e o servidor não a grava nem a põe em erro |
| Modelo, com a pessoa no controle ou a tela escondida | O agente não recebe imagem nem texto da tela |
| Modelo, depois de devolver, por texto | Um campo de senha não tem o conteúdo lido, e nem o tamanho dele sai da caixa |
| Modelo, depois de devolver, por imagem | A janela que tem um campo de senha não é mostrada ao agente |

**O que fica sem proteção:** a senha que o próprio programa mostra fora de um campo de senha, como “mostrar senha” ligado ou um arquivo de texto. A tela de devolver pede para conferir isso. No navegador a proteção é mais forte, porque o Chrome diz o que foi digitado em cada campo.

A primeira versão do uso pelo agente é **só por texto**: ele lê a janela pela árvore de acessibilidade, como lista numerada. A do Tucano (`src/core/apps.ts`) lê janelas do Mac, então a daqui foi escrita para o Linux, com o mesmo comportamento. A leitura por imagem fica para depois, com teste próprio desta tabela.

## O que o agente lê e faz na tela

**Os programas dizem o que há nas janelas deles, e a caixa entrega isso em texto:** os botões, menus, campos e células que aparecem, com nome, conteúdo e posição. Só a janela da frente e o menu aberto sobre ela. Das outras, o programa e o título. O conteúdo de um PDF ou de uma imagem não aparece ali.

**O agente usa as mãos da pessoa**, pelo mesmo portão e com o mesmo turno. Ele não tem outro caminho para agir num programa.

- **A caixa lê de novo antes de cada gesto.** Se a janela, o item ou o que está sob o ponteiro não é mais o que o agente leu, nada é tocado, e ele recebe a leitura nova.
- **Num campo de senha, ele não digita nem aperta tecla.** Vale também para um campo que está fora da vista, porque a decisão sai de tudo o que foi lido, e não só do que é dito a ele. Se a leitura não veio inteira, ele só age onde se escreve ou se anda com o teclado: um botão pode dizer que tem o teclado quando ele já está em outro lugar. Com a leitura inteira e sem senha, uma tecla é aceita mesmo que nada diga onde ela cai. Quem escreve senha é uma pessoa.
- **As teclas são uma lista fechada**, sem letras. Senão ele escreveria letra por letra, por fora dessa regra.
- **Ele abre um programa da barra ou um arquivo da pasta**, pelo nome, e não escolhe as palavras com que o programa começa.

**Quem lê é um processo à parte**, com o usuário da tela, que não pode nada contra o programa que segura a caixa. Ele tem limite de itens, de texto e de tempo, e é encerrado se passar do tempo. O canal por onde os programas falam é do usuário da tela: os programas não o encerram nem se passam por quem o organiza.

**O que sobra:**

- **Um programa tomado por um arquivo pode mentir** sobre o nome, o tipo e a posição do que mostra. A leitura antes do gesto vem do mesmo programa e não pega isso. O que ela garante, pelo que a própria tela diz, é de que programa é a janela sob o ponteiro.
- **Entre a leitura e o gesto passa um instante**, em que a janela ainda pode mudar.
- **Um programa que não responde não é lido.** A leitura sai sem os itens e diz que está incompleta.
- **Um arquivo pode convencer o agente** a mudar outros arquivos da área ou a responder algo falso.

## Internet e contas abertas ao mesmo tempo

Este é o maior risco do desenho. No ADR 0016 a caixa termina com a resposta e não guarda nada, então um arquivo malicioso só alcança o que veio na mensagem. Aqui há contas abertas.

**A regra:** sem aprovação, a área não tem internet. Ela só se abre de dois jeitos, e cada um vale só para quem o recebeu. A rede interna fica fechada nos dois.

|  | A resposta | A pessoa no controle |
| --- | --- | --- |
| Quem abre | Quem pediu, aprovando o cartão | A própria pessoa, porque sem internet não dá para entrar em conta nenhuma |
| Fecha | Quando a resposta termina, por qualquer motivo | Quando o controle termina, por qualquer motivo |

**As duas nunca ficam abertas juntas, e nenhuma passa para a outra:**

- Quando alguém assume, a internet da resposta fecha. A pessoa começa sem internet, mesmo que a resposta tivesse aprovação, e decide se abre a sua.
- Quando o controle termina, a da pessoa fecha.
- Entre uma e outra, vale [a regra da troca](#a-troca-de-quem-usa-a-tela): nada se abre até o elo confirmar que a anterior acabou.
- Se a pessoa devolveu, a resposta que já tinha aprovação volta a ter internet, numa saída nova. A que não tinha continua sem, e precisa pedir.
- Se a tela ficou escondida, a internet da resposta também continua fechada até alguém devolver.

**O sim cobre tudo o que o agente fizer naquela resposta**, inclusive enviar, publicar e apagar com as contas abertas. O servidor não consegue segurar cada envio de um programa qualquer, e o cartão de aprovação diz isso com essas palavras. Se alguém assume, entra numa conta e devolve, a aprovação da resposta alcança também essa conta, e a tela de devolver avisa. O cartão diz também que o sim **alcança o que ficou guardado de outras respostas**. No computador que roda código, só pode sair o que entrou naquela.

| O que segura | O que não segura |
| --- | --- |
| Sem uma resposta aprovada nem uma pessoa que abriu a internet para si, nada sai | Durante a resposta aprovada, um texto lido na tela pode convencer o agente a agir com uma conta aberta |
| Com a pessoa no controle, o agente não age, e a internet fecha quando o controle termina | Enquanto a dela está aberta, o que já estava na área pode sair: um programa tomado por um arquivo não espera o agente. A tela avisa antes de abrir |
| A resposta que usa a área não lê wiki, documentos, memórias nem serviços conectados, então isso não vaza por ela | O que está na área pode vazar: arquivos e conteúdo das contas |
| Um arquivo baixado não é executado, e a imagem não tem interpretador para ele | Uma falha num programa da área pode ser explorada por um arquivo ou uma página |
| Configuração, início automático e extensões não voltam. Apagar a área volta ao começo | Até apagar, um arquivo malicioso continua na pasta, e as contas continuam abertas |
| Quem pode ver a tela acompanha ao vivo, e quem pediu pode parar a resposta | Só se estiver olhando |
| A instalação pode limitar os [destinos](../postgres-destinations.md) | A lista vem desligada |

Cliques em botões que dizem enviar, pagar, publicar ou apagar pedem aprovação, como no Tucano. É uma ajuda contra engano, **não uma trava**: a palavra do botão pode mentir.

Rotina e resposta que ninguém pediu não usam a área.

**A área só pode ser ligada com internet depois de um teste de ataque independente**, que inclua as contas abertas, o que volta com a pasta guardada, os interpretadores que um arquivo poderia alcançar, duas pessoas usando o mesmo agente, assumir com a internet da resposta aberta e cada jeito de o controle terminar, com a internet da pessoa aberta e uma senha à vista.

**O Chrome só entra na área depois da #529 e desse teste.** Ele precisa de um perfil de seccomp próprio e, dentro da área, não passa pela trava de envios do ADR 0017. Para trabalho num site, o navegador dos agentes continua sendo o caminho recomendado.

## O custo

Medido em 27/12/2026 na caixa `desk`, em três rodadas, fora do servidor do piloto. A máquina tem um Apple M2, **mais rápido que o servidor do piloto: estes números não provam que ele aguenta**. Vale o pior caso. O processador da caixa é a parte do limite dela, que é um processador.

| O que | Medido |
| --- | --- |
| Memória da caixa parada | 240 MB |
| Memória com todos os programas abertos | 694 MB no pico, 45% do limite de 1.536 MB |
| Processador com a área parada | 0,5% |
| Abrir | 0,8 segundo. Até 9,9 segundos logo depois de fechar uma que durou meio segundo |
| Passar limpando | 0,9 segundo, e 2,1 com vários programas perguntando se é para salvar |

**A tela é pedida no máximo 10 vezes por segundo, uma vez por área.** Com um texto rolando sem parar:

|  | 5 por segundo | 10 por segundo | 30 por segundo |
| --- | --- | --- | --- |
| Processador da caixa, uma pessoa vendo | 29% | 33% | 41% |
| Banda por pessoa | 0,22 MB/s | 0,45 MB/s | 1,37 MB/s |
| Processador do banco, dez pessoas vendo | 8% | 15% | 26% |
| Transações por segundo, dez pessoas vendo | 104 | 200 | 587 |
| Do gesto à imagem no servidor, p95, com a tela parada antes | 292 ms | 181 ms | 154 ms |
| O mesmo, num gesto atrás do outro | 217 ms | 111 ms | 110 ms |

Dez por segundo custa ao banco pouco mais da metade de 30, e quem digita sem parar vê a tela tão cedo quanto com 30.

**A leitura em texto**, medida em 29/12/2026 na mesma máquina: até 49 MB a mais na caixa desde a primeira. Com os sete programas abertos e lidos, os programas ocupam 506 MB, e a caixa chega a 1.092 de 1.536 MB com o que o sistema guarda dos arquivos já lidos. Ler a janela leva de 10 a 60 ms nos programas pequenos, e até 0,6 segundo numa planilha com os outros abertos. Um gesto, com a espera pelo programa e a leitura seguinte, leva de 0,3 a 1,8 segundo, e abrir um programa, até 2,7. Com um programa parado, a leitura espera por ele 2 segundos e diz que não o leu. Uma leitura do LibreOffice tem perto de 100 itens e 13 KB.

**Falta medir**, no PR que constrói cada parte: tamanho do pacote guardado, tempo para fechar guardando e o custo no servidor do piloto. Os limites deste texto (15 minutos, 12 horas, 10 minutos de espera, tamanho do pacote e número de caixas) são confirmados com isso.

Só como referência, o agentes.chat publicou para o desenho dele de 150 a 190 MB com a área parada e cerca de 780 MB com um navegador de duas abas. Como a pasta gravável daqui fica em memória, o pacote guardado soma a esse número.

## Em que ordem

Cada parte é um PR, desligado até a última:

1. O canal ao vivo, com uma caixa de teste. Serve também ao #187.
2. A caixa `desk`: imagem com a lista de programas, tela, mãos e sonda, com prova em contêiner.
3. Quem pode, os turnos, o histórico no banco e a tela de ver, assumir e devolver. Em dois PRs: o servidor e a página. Uma área em uso ainda não cede lugar, porque a pasta não é guardada.
4. A pasta guardada, o executor de cada área e o apagar.
5. O uso pelo agente, por texto, e a vez de cada resposta. Em cinco PRs: a caixa, que lê e age em texto; o servidor, com a espera e a parada; as ferramentas do agente; a página; e os arquivos pela conversa.
6. A internet com aprovação, depois da #529 e do teste de ataque.
7. O Chrome na área e a leitura por imagem, cada um com sua revisão.
