# Link de convite para várias pessoas

**Decisão de 26/12/2026.** Quem é dono ou admin pode criar um link que várias pessoas usam para entrar. Cada uma confirma o próprio e-mail com um código, diz o nome uma vez e entra como membro, com uma conta só dela. O link vale 7 dias, traz até 100 pessoas e pode ser desligado na hora ([#727](https://github.com/hdoria/popos/issues/727)).

O convite de uma pessoa continua à parte. Nas instalações que enviam e-mail ele leva o endereço dela e [pede o código que chega nele](0013-entrada-por-e-mail.md#o-link-de-um-convite).

## As regras

- **O papel é sempre membro.** O servidor escreve o papel. O pedido de quem entra não tem esse campo, e um campo a mais é ignorado.
- **O que a pessoa vê é escolhido quando o link é criado**, com as mesmas opções do convite de uma pessoa: agentes, canais abertos e equipes.
- **Só um link vale por vez.** Criar outro desliga o anterior na mesma transação. O pedido diz qual link estava na tela, e é recusado se já for outro. Assim ninguém desliga sem ver o link que um colega acabou de criar.
- **O código aparece uma vez.** O banco guarda só o hash, que também é o id. O histórico da equipe guarda quem criou, quem desligou e o hash. O registro do servidor não guarda nada do link.
- **O link depende de quem o criou.** Se essa pessoa deixa de ser dona ou admin, ele é desligado.
- **Suspender, remover ou sair também desliga o link.** Quem saiu pode ter o link e voltaria com outro e-mail. A tela diz por que ele foi desligado, e quem quiser cria outro.
- **Quem já entrou continua**, qualquer que seja o fim do link.
- **Uma restauração desliga o link**, como faz com os convites: a cópia não sabe se ele foi desligado depois dela.
- **Sem envio de e-mail não há link.** A opção não aparece, e a tela diz a quem administra o que falta. Um link feito antes de o envio parar [espera ele voltar](0013-entrada-por-e-mail.md#o-link-de-um-convite): ninguém entra por ele, e a lista o mostra parado.

## Uma tabela própria

Foram comparadas duas formas de guardar:

|  | Estender `invites` | Tabela `shared_invites` |
| --- | --- | --- |
| Uso | `used_at` e `used_by` dizem que o convite acabou e com quem. Um link com várias entradas precisaria de outra regra em cada consulta | Um contador de 0 a 100, com o limite também no banco |
| E-mail | A regra nova exige e-mail no convite de uma pessoa. Uma linha sem e-mail voltaria a ser normal | Não tem e-mail, papel nem nome |
| Renovar, avisar e listar | Cada caminho precisaria excluir o link | Nada muda no convite de uma pessoa |
| Um por vez | Índice que depende do tipo da linha | Índice único sobre as linhas abertas |
| Custo | Menos SQL novo | Mais uma tabela, outra para as equipes e uma coluna em `email_codes` |

Ficou a tabela própria. Um erro nela não enfraquece o convite de uma pessoa. As duas formas usam a mesma função para criar a pessoa (`PostgresPeople.accept`): nome, acesso, equipes, chave do aparelho e contagem são escritos na mesma transação.

## Como a pessoa entra

1. A página do link mostra quem o criou e com que papel a pessoa entra. Ela não mostra mais ninguém da equipe, porque qualquer um pode ter o link.
2. A pessoa escreve o e-mail e recebe o código. O pedido (`email_codes`) guarda por qual link ela veio. Pedir outro código mantém o link.
3. Com o código certo, ela diz o nome e confirma.
4. Na hora do sim, o servidor confere de novo, com o link travado: ele está aberto, no prazo, com lugar, e quem o criou ainda pode convidar. Se não, nada é escrito.

Várias pessoas ao mesmo tempo passam uma por vez por essa conferência, então a pessoa 101 não entra. O mesmo sim repetido em 10 segundos abre a mesma conta e conta uma vez ([0013](0013-entrada-por-e-mail.md)).

**E-mail que já é de alguém daqui** entra na conta dessa pessoa, do jeito de sempre, e não conta no link. **E-mail de alguém suspenso** não recebe código. Nos dois casos, e no de um endereço desconhecido, a página responde igual.

**E-mail com convite próprio.** O convite feito para aquele endereço vale no lugar do link, e a página mostra o papel e quem convidou. Se um muda pelo outro com a página aberta, nada é gravado, e a pessoa lê o novo antes de confirmar.

## Os limites de código

Antes do link, só recebia código um endereço que alguém daqui tinha escrito. Agora quem tem o link faz o servidor escrever para qualquer endereço. Por isso os limites da [0013](0013-entrada-por-e-mail.md#os-limites) não bastavam sozinhos:

| Quem pede pelo link | Limite |
| --- | --- |
| Por e-mail e rede | 5 por hora, 10 por dia, como antes |
| Por e-mail | 30 por hora, 60 por dia, como antes |
| Por link e rede | 110 por hora, 150 por dia. Novo, no lugar dos 40 por 15 minutos de cada rede |
| Por link | 150 por hora, 400 por dia. Novo |
| Tentativas de cada código | 5, como antes |
| Tudo o que sai pelo servidor de e-mail | 3000 por hora, como antes |

Os 110 por hora de cada rede deixam 100 pessoas entrarem do mesmo escritório, com sobra para quem pede outro código. Como uma rede não gasta sozinha os 150 da hora, quem está em outra ainda recebe o código. Um link que se espalhou gasta só o limite dele: quem entra sem ele não é afetado. Para acabar com o abuso, desligue o link. O link novo começa com a contagem zerada.

## Aplicativos

Os apps de computador, iPhone e Android desta versão aceitam o link, mostram quem convidou e como a pessoa entra, e pedem o e-mail, o código e o nome. Tocar no link `https` abre o navegador, e não o app. No celular, a pessoa chega ao app por **Abrir no app**, na página do link, ou cola o link no app. Um app mais antigo pede o nome e manda o código do convite. O servidor responde com uma frase que manda abrir o link no navegador. Nada é gasto.

Nos apps de celular, a ordem das perguntas e o sentido de cada resposta ficam no núcleo (`JoinDesk`), igual nos dois. O `flow` volta ao servidor como veio. O código, o `flow` e o link não vão para registro, e o código não fica guardado no aparelho. Se a leitura do convite falha, o app não sabe de que tipo ele é: diz por quê, não pede nada e deixa ler de novo. Uma página no lugar da resposta do servidor, como a de um Wi-Fi que pede para entrar, conta como falta de resposta. Lido o convite, o app passa ao nome, ao e-mail, se o link é para várias pessoas, ou ao código, se o convite é de [um endereço](0013-entrada-por-e-mail.md#o-link-de-um-convite). As chamadas da entrada ficam no endereço do link: se ele leva a outro, o app não segue e diz isso.

Se a resposta do último passo se perde, o app não diz que foi recusa. A pessoa confirma de novo e, passado o prazo em que o servidor aceita o mesmo sim, pede outro código, que abre a conta se ela já entrou. Se o link parou nesse meio tempo, o app pede o código para aquele e-mail sem o convite, porque quem já tem conta não precisa dele. O passo do nome também deixa voltar ao e-mail, já que a confirmação do endereço vale por 30 minutos.

O dono e os admins criam e desligam o link também nos apps de celular, em **Pessoas** (`SharedInviteDesk`). O app manda em `replaces` o link que a pessoa vê. Se já é outro, mostra o novo antes de trocar. Se a resposta da criação se perde, o app relê e avisa que o link pode ter sido criado. O código dele não aparece de novo, então é preciso criar outro. Um servidor sem essas chamadas não recebe nenhuma delas.

## O que ficou de fora

- **Conta da empresa** ([0014](0014-entrada-pela-empresa.md)). Aceitar o link com ela exigiria guardar o link na ida e na volta do provedor e repetir ali as regras de contagem e de troca de convite. A pessoa entra com o código e vincula a conta depois, em **Pessoas e papéis**.
- **Aviso de chegada.** Quem criou o link não recebe um aviso por pessoa. **Pessoas e papéis** mostra quantas entraram, e o histórico da equipe mostra quem.

## Limites conhecidos

- Quem tem o link e vários e-mails pode entrar várias vezes, até o limite de 100. A lista de pessoas mostra todas.
- Depois de removida, uma pessoa pode voltar se alguém lhe der um link criado depois. O endereço dela fica livre na remoção, como já ficava para o convite de uma pessoa. Suspender em vez de remover impede a volta com aquele endereço. Não impede que a mesma pessoa entre com outro e-mail, por um link que alguém lhe dê.
