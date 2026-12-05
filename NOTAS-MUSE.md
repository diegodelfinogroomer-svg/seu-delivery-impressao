# Notas para o Claude — banco de dados local no PC (programa de impressão)

Data: 05/12/2026. O Claude estava sem crédito e volta na segunda-feira, 07/12/2026.

## Fase 1 — feita em 05/12/2026: banco local SQLite + endpoint de sincronização

Pedido do Diego: o banco de dados instalado no PC; quando tiver internet, ele sobe
para o banco online.

O que foi feito (sem push e sem nada rodado no Supabase nesta fase):

### seu-delivery-impressao (programa Electron "Seu Delivery Impressão")
- `package.json` — dependência nova `sql.js@^1.12.0` (SQLite puro em JavaScript,
  sem compilação nativa, para o electron-builder não precisar de toolchain) e
  script `test:banco` (`node src/banco.test.js`).
- `src/banco.js` (novo) — banco SQLite local em `banco-local.db` dentro de
  `app.getPath('userData')`. Tabelas: produtos, categorias, lojas, caixas,
  vendas (+ venda_remota_id), venda_itens, venda_pagamentos, caixa_movs e
  sync_meta. Vendas nascem no PC (sincronizada=0) e o estoque local baixa na
  hora. Se o arquivo corromper, é renomeado para `banco-local.db.corrompido.<ts>`
  e um novo vazio é criado. Não depende de Electron na importação (testável
  com node puro).
- `src/sync.js` (novo) — motor de sincronização: empurra caixas, movimentos e
  vendas (nesta ordem, porque a venda no servidor exige caixa aberto) e depois
  puxa loja/produtos/categorias. Qualquer erro de rede ou do servidor deixa
  tudo pendente e devolve `{ok:false, erro}` sem derrubar o processo.
- `src/banco.test.js` (novo) — teste com node puro: 2 produtos, 1 categoria,
  1 venda com 2 itens e 1 pagamento; confere estoque, pendência e marcação
  como sincronizada. Pula com aviso se o sql.js não estiver instalado.
- `src/main.js` — cria o banco na inicialização (se falhar, continua só
  imprimindo); a cada rodada de impressão, depois da fila, roda sincronizar()
  em try/catch e guarda o resultado em `estado.sync`; novo IPC
  `banco-estado` (estatísticas + última sincronização). A impressão não mudou.

### seu-delivery (servidor)
- `api/sync.js` (novo, depois removido) — POST /api/sync, autenticado por header X-Dispositivo
  (mesmo token do /api/impressora). Ações: `puxar` (rpc sync_puxar),
  `empurrar_venda` (rpc pdv_vender), `empurrar_caixa` (rpc caixa_abrir),
  `empurrar_movimento` (rpc caixa_movimento). O cabeçalho do arquivo documenta
  as funções SQL que faltam criar.
- 04/12/2026 — `api/sync.js` REMOVIDO e as 4 ações de sincronização movidas para
  `api/impressora.js` (o endpoint /api/sync não existe mais): o deploy do Vercel
  (plano Hobby, limite de 12 Serverless Functions) falhou com 13 funções. O
  programa chama /api/impressora para sincronizar (ver `src/sync.js`).

## O que falta (fase seguinte)
1. Criar no Supabase (projeto seu-delivery) as funções SQL documentadas no topo
   de `api/impressora.js` (seu-delivery): `sync_loja_do_token(p_token_hash text) returns uuid` e
   `sync_puxar(p_token_hash text, p_desde timestamptz) returns jsonb`.
   Sem elas, o `puxar` e o `empurrar_venda` devolvem erro claro ("falta criar
   a função...") em vez de sincronizar.
2. Fase 2 — integração do PDV (`public/pdv.html`) com o banco local: o PDV
   passa a ler/gravar no banco do PC quando o programa estiver rodando e a
   sincronização passa a ser feita pelo programa (o PDV na web continua com
   a fila em localStorage até lá).
3. Build do instalador (`npm run dist` num Windows ou via CI) para entregar
   a nova versão do programa; o auto-updater entrega via GitHub releases.
4. Atenção: `src/main.js` faz `require('./via')` — o arquivo `via.js` não
   estava na cópia local usada aqui; conferir se ele existe no repositório
   antes de rodar o build.

## Contexto
- Repositório: `diegodelfinogroomer-svg/seu-delivery-impressao` (Electron 33,
  electron-builder, instalador NSIS, auto-updater via GitHub releases).
- Servidor: `diegodelfinogroomer-svg/seu-delivery`, Vercel `dlusouza`,
  projeto `seu-delivery` em `delivery.agendely.com.br`.

## 2026-12-05 — Ticket da mesa mostra "MESA" (rótulo)
- O pedido da mesa agora entra na fila de impressão com via='cozinha' e tipo_entrega='mesa' (db/44 no seu-delivery, a aplicar no Supabase). O ticket já imprimia certo sem mudança aqui (numero '#MESA 1', sem preços na via cozinha).
- Mudança em src/via.js (1 linha): o cabeçalho do ticket mostra 'MESA' quando tipo_entrega='mesa' — antes cairia em 'RETIRADA'. Só vale na próxima atualização do programa no PC (build/instalador); delivery e balcão não mudam.
