# Banco embutido para uma pessoa

**Decisão de 30/12/2026.** No computador de uma pessoa, o servidor liga com um banco dentro do próprio processo, numa pasta, sem instalar nada. É o [PGlite](https://pglite.dev), o PostgreSQL 18 compilado para WebAssembly. A instalação de uma empresa continua com o seu próprio servidor PostgreSQL ([ADR 0001](0001-postgresql-por-instalacao.md)).

O produto fica com um banco só. As migrações, as consultas e as regras são as mesmas nos dois casos, e os mesmos testes rodam nos dois. Um segundo banco, como o SQLite, pediria tudo isso duas vezes.

## Decisão

- `TUCANO_DATABASE_DIR` escolhe a pasta. Junto de `TUCANO_DATABASE_URL`, o servidor recusa ligar: a instalação está em um lugar ou no outro.
- As conexões do servidor entregam o que escreveriam na rede a uma thread com o PGlite. Nenhuma porta é aberta para o banco.
- O PGlite tem uma sessão só. As conexões se revezam: cada uma fica com o banco por uma consulta ou por uma transação inteira. Quem espera mais de 60 segundos recebe uma recusa. O que uma deixasse na sessão (um `SET` sem `LOCAL`, um `LISTEN`, uma trava de sessão, uma consulta com nome) valeria para as outras, então o código do servidor não usa nada disso.
- A pasta é de um processo por vez. O sistema guarda a trava, que acaba com o processo, também quando ele é morto. O PGlite não confere isso, e dois processos na mesma pasta estragariam o banco. No Linux a trava vale para o computador, e não entre dois contêineres com a mesma pasta.
- Cada gravação confirmada espera o disco (`fsync`). De fábrica, o PGlite não espera. Quando o disco recusa uma gravação, a thread termina, quem gravava fica sem saber se valeu, e o próximo lê o que está no disco, como num PostgreSQL que cai.
- O banco nasce ao lado do lugar dele e só é movido para lá quando está inteiro. Só o dono do computador entra na pasta. A pasta escrita por outra versão do PostgreSQL é recusada sem ser tocada.
- O servidor faz o que os processos auxiliares do PostgreSQL fariam: checkpoint quando o registro de mudanças cresce, e limpeza e estatísticas das tabelas que mudaram.

## Consequências

- O PGlite não interrompe uma consulta. Quando uma passa do limite da transação, a thread termina, outra abre a mesma pasta e a transação inteira é desfeita. No PostgreSQL, um `SAVEPOINT` salva a parte de antes. A única leitura do produto que conta com isso é a da publicação anterior de uma rotina: lenta demais, ela falha a execução em vez de seguir sem o texto anterior.
- No Node 24, trocar uma thread por outra às vezes derruba o processo inteiro. É um defeito do V8, que libera duas vezes o mesmo código compilado (`nodejs/node`, tarefa 66366). Por isso, antes da primeira thread, o servidor pede ao V8 que não libere esse código (`--no-wasm-code-gc`). O que fica preso é pouco: depois de 60 threads encerradas, o processo ocupava a mesma memória com e sem a opção. Ela sai quando o Node do projeto tiver o conserto. O 22 e o 26 não têm o defeito.
- Uma consulta sem limite de tempo segura todas as outras enquanto roda. Quando a conexão dela vai embora, ela tem 5 segundos para acabar.
- `server.js owner`, `pair` e `agents` abrem a pasta e por isso só rodam com o servidor parado.
- A pasta inteira tem os dados. Há um usuário só no banco, o dono do computador, sem a separação de papéis da instalação de uma empresa.
- O PGlite fica preso na versão `0.5.17`. As versões `0.6` trazem o PostgreSQL 19, que não abre a pasta do 18. A troca pede uma migração dos dados.

## Fora desta decisão

O aplicativo que liga este servidor, a cópia de segurança da pasta, a mudança para o servidor de uma empresa e a troca de versão do PostgreSQL são etapas seguintes. Até a troca de versão existir, a versão do PGlite não muda.
