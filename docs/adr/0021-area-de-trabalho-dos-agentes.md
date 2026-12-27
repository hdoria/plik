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

O agentes.chat é referência de comportamento. A licença dele não permite copiar código para este projeto, e nada dele é copiado.

## De quem é

**Uma área por agente**, com os mesmos arquivos e logins para todos que o usam. Um login feito uma vez vale até o site encerrar. Outro agente não o recebe.

Como a área guarda contas que outras pessoas abriram, **controlar é mais restrito que pedir trabalho**:

| Quem | Pede trabalho nela | Vê a tela | Assume o controle |
| --- | --- | --- | --- |
| Dono e administradores | Sim | Sempre | Sempre |
| Quem criou o agente | Sim | Sempre | Sempre |
| Quem pediu o trabalho em andamento | Sim | Enquanto ele dura | Não |
| As outras | Não | Não | Não |

Quando precisa de uma pessoa, para entrar numa conta por exemplo, o agente só chama quem pode assumir. Se ninguém pode, ele diz isso.

Pedir trabalho exige também o que o computador que roda código já exige: a escolha do agente por um administrador e a permissão `use_computers`. Quem criou o agente só vê e assume enquanto tem essa permissão e acesso ao agente.

Consequências, que a tela precisa dizer a quem vai entrar numa conta:

- **Quem pede trabalho ao agente faz ele agir com as contas abertas ali**, mesmo sem poder assumir. Uma conta pessoal não deve ser aberta num agente que outras pessoas usam.
- **Dono e administradores veem a tela** enquanto o agente trabalha para outra pessoa. Isso é mais do que veem hoje, porque não entram em conversas privadas alheias. A pessoa é avisada antes do primeiro uso, e cada vez que alguém assiste ou assume entra no histórico da equipe.

**Quem perde o acesso** (removido, suspenso, sem a permissão ou sem ver o agente) para de ver e de controlar na hora. As contas que essa pessoa abriu **continuam na área**, porque são do agente. O PopOS não consegue sair delas no site. A tela de remoção lembra disso e oferece apagar a área.

**Apagar** é do dono, dos administradores e de quem criou o agente. Apaga tudo: arquivos, logins e programas abertos. Arquivar o agente fecha a área, e excluí-lo apaga. Se o executor está desconectado, o pedido fica na fila, e a tela diz que ainda não foi apagado.

## A caixa

A área roda num tipo próprio de caixa, `desk`, com as regras da caixa de código: sem rede, sistema só de leitura, sem privilégios, com limite de memória, processador e processos, e conferida pela sonda antes de cada uso. As provas de que a caixa de código volta vazia continuam valendo para ela. A `desk` tem provas próprias: a pasta de um agente nunca aparece na caixa de outro. Três diferenças:

- **Dura mais que uma resposta.** A pessoa entra numa conta entre uma resposta e outra. A área fecha depois de 15 minutos sem ninguém ver nem o agente agir, e em 12 horas de qualquer modo. Um reinício do servidor também a fecha.
- **Guarda a pasta da pessoa.** A caixa continua sem volume, porque uma pasta montada passaria de um agente ao outro por engano de configuração, e a sonda a recusa. Ao abrir, o elo entrega à caixa o pacote guardado daquele agente. Ao fechar, e de tempos em tempos, recebe outro. O elo trata o pacote como bytes: não o abre. Ele fica num volume que só o elo alcança, com tamanho máximo por agente, sem os caches dos programas. Vai e volta por um caminho próprio, porque os arquivos de hoje têm no máximo 32 MB. Os programas têm até 15 segundos para fechar antes da cópia.
- **Não tem terminal, interpretador nem compilador para o agente.** As pastas em que se grava não deixam executar (`noexec`). Quem precisa rodar código usa a outra caixa. Sem isso, um programa deixado ali leria as teclas da pessoa: no X11, um programa da mesma sessão enxerga os outros.

Se a caixa morre sem fechar, perde-se o que mudou desde o último pacote guardado. O pacote fica fora do backup, como o perfil do navegador, e a restauração começa com a área vazia.

## O canal ao vivo

Hoje o servidor pede um trabalho e espera o resultado. Ver e controlar pede uma linha aberta.

**O servidor pede, o elo liga.** A resposta de `/runner/next` traz um pedido de linha (_attach_) para um ambiente aberto. O elo faz uma conexão nova ao servidor, com a chave do executor e o número daquele pedido, que vale uma vez e por 30 segundos. Do outro lado, ele abre uma conexão com a caixa. Depois disso só repassa bytes, nos dois sentidos, sem ler. Nenhuma porta se abre na máquina do executor.

- **É um WebSocket**, porque túneis e intermediários comuns passam esse tipo de conexão. O elo usa o cliente do próprio Node, que envia a chave no cabeçalho. O servidor precisa de uma biblioteca (`ws`).
- **Várias linhas por ambiente.** O pedido de imagem espera a próxima mudança, e o clique da pessoa não pode ficar na fila atrás dele. Então imagem e mãos têm linhas separadas.
- **Cada lado segura o outro.** Se um não consegue receber, o outro para de mandar. Nada se acumula sem limite.
- **Queda é dita logo.** Uma linha que cai fecha a outra ponta, e o que estava em andamento falha. **Nada é repetido sozinho:** um clique sem resposta não é refeito.
- **Nada do que passa vai para log ou mensagem de erro.** Por ali passam senhas digitadas.

O navegador (#187) usa o mesmo canal, sem mudança: ele também só precisa de bytes, de mais de uma linha e de um ambiente que dure além da resposta.

## A imagem

**Uma imagem por pedido, sempre a mais nova**, como no navegador. A página pede, recebe um JPEG e só então pede outro. O servidor confere o acesso no pedido e de novo antes de entregar. Uma linha lenta recebe menos imagens, nunca imagens atrasadas. Nada é gravado.

A alternativa era repassar o protocolo VNC até a página, com uma biblioteca pronta. Rola melhor e gasta menos processador. Ficou de fora por três motivos:

- a página leria um protocolo inteiro escrito por uma caixa em que não se confia, e um JPEG é bem menos que isso;
- o acesso seria conferido só de tempos em tempos, e não a cada imagem;
- seriam duas telas ao vivo no produto, uma para o navegador e outra para a área.

Se a medida mostrar que a imagem por pedido é lenta demais, essa escolha volta para revisão.

## Assumir e devolver

Valem as regras do navegador: um só no controle, um número de turno a cada troca, e o pedido de um turno que passou é recusado. O código de `src/core/browser-control.ts` serve às duas.

- **Ao assumir**, o agente para na hora. Com a pessoa no controle, ele não vê nem age, e as outras pessoas veem só que a tela está ocupada, e com quem.
- **Ao devolver**, a área de transferência é esvaziada, e o agente precisa olhar de novo antes de agir.
- **Sem sinal da pessoa por 2 minutos**, o controle termina, mas a tela não vai para o agente. Ela fica escondida até alguém que pode assumir abri-la e devolver, ou até a área fechar, porque a senha pode ter ficado à vista.

## A senha

| Caminho | O que o segura |
| --- | --- |
| Registro e banco | O que a pessoa digita vai pela linha das mãos, e o servidor não a grava nem a põe em erro |
| Modelo, enquanto a pessoa está no controle | O agente não recebe imagem nem texto da tela |
| Modelo, depois de devolver, por texto | Um campo de senha não tem o conteúdo lido |
| Modelo, depois de devolver, por imagem | A janela que tem um campo de senha não é mostrada ao agente |

**O que fica sem proteção:** a senha que o próprio programa mostra fora de um campo de senha, como “mostrar senha” ligado ou um arquivo de texto. A tela de devolver pede para conferir isso. No navegador a proteção é mais forte, porque o Chrome diz o que foi digitado em cada campo.

A primeira versão do uso pelo agente é **só por texto**: ele lê a janela pela árvore de acessibilidade, como lista numerada. Essa parte pode ser portada do Tucano (`src/core/apps.ts`), que tem licença compatível. A leitura por imagem fica para depois, com teste próprio desta tabela.

## Internet e contas abertas ao mesmo tempo

Este é o maior risco do desenho. No ADR 0016 a caixa termina com a resposta e não guarda nada, então um arquivo malicioso só alcança o que veio na mensagem. Aqui há contas abertas.

**A regra:** sem aprovação, a área não tem internet. Uma aprovação a abre até a resposta terminar. Quem assume o controle pode abri-la para si, até devolver, porque sem internet não dá para entrar em conta nenhuma. A rede interna fica sempre fechada.

**O sim cobre tudo o que o agente fizer naquela resposta**, inclusive enviar, publicar e apagar com as contas abertas. O servidor não consegue segurar cada envio de um programa qualquer, e o cartão de aprovação diz isso com essas palavras. Ele diz também que o sim **alcança o que ficou guardado de outras respostas**. No computador que roda código, só pode sair o que entrou naquela.

| O que segura | O que não segura |
| --- | --- |
| Fora da resposta aprovada, nada sai | Durante ela, um texto lido na tela pode convencer o agente a agir com uma conta aberta |
| A resposta que usa a área não lê wiki, documentos, memórias nem serviços conectados, então isso não vaza por ela | O que está na área pode vazar: arquivos e conteúdo das contas |
| Sem terminal nem execução, um arquivo baixado não vira programa | Uma falha num programa da área pode ser explorada por um arquivo ou uma página |
| Apagar a área volta ao começo | Até apagar, o que um ataque deixou na pasta volta na próxima abertura |
| A pessoa vê ao vivo e pode parar a resposta | Só se estiver olhando |
| A instalação pode limitar os [destinos](../postgres-destinations.md) | A lista vem desligada |

Cliques em botões que dizem enviar, pagar, publicar ou apagar pedem aprovação, como no Tucano. É uma ajuda contra engano, **não uma trava**: a palavra do botão pode mentir.

Rotina e resposta que ninguém pediu não usam a área.

**A área só pode ser ligada com internet depois de um teste de ataque independente**, que inclua a pasta guardada e as contas abertas.

**O Chrome só entra na área depois da #529 e desse teste.** Ele precisa de um perfil de seccomp próprio e, dentro da área, não passa pela trava de envios do ADR 0017. Para trabalho num site, o navegador dos agentes continua sendo o caminho recomendado.

## O custo

**Por medir, fora do servidor do piloto**, antes do PR da imagem: memória parada e com um programa aberto, processador por pessoa vendo, tamanho do pacote guardado, tempo para abrir e fechar, banda e idade da imagem. Os limites deste texto (15 minutos, 12 horas, tamanho do pacote) saem dessa medida.

Só como referência, o agentes.chat publicou para o desenho dele de 150 a 190 MB com a área parada e cerca de 780 MB com um navegador de duas abas. Como a pasta gravável daqui fica em memória, o pacote guardado soma a esse número.

## Em que ordem

Cada parte é um PR, desligado até a última:

1. O canal ao vivo, com uma caixa de teste. Serve também ao #187.
2. A caixa `desk`: imagem, tela, mãos e sonda, com prova em contêiner.
3. Quem pode, turnos e histórico no banco, e a tela de ver, assumir e devolver.
4. A pasta guardada e o apagar.
5. O uso pelo agente, por texto.
6. A internet com aprovação, depois da #529 e do teste de ataque.
7. O Chrome na área e a leitura por imagem, cada um com sua revisão.
