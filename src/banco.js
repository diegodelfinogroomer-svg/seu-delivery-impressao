// Banco local do PDV — SQLite (sql.js, puro JavaScript, sem compilação nativa).
// Fica num arquivo no computador da loja (banco-local.db) e é a cópia local do
// banco online: produtos e categorias descem do servidor; vendas, caixas e
// movimentos nascem aqui e sobem quando há internet (ver sync.js).
//
// Uso (sem Electron — funciona com node puro, para testes):
//   const { criarBanco } = require('./banco');
//   const banco = await criarBanco('/caminho/para/banco-local.db');
//   banco.upsertProdutos([...]); banco.registrarVendaLocal({...}); ...

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS produtos (
  id text PRIMARY KEY, loja_id text, nome text, preco real,
  codigo_barras text, categoria_id text, controla_estoque int,
  estoque real, estoque_ml real, volume_ml real, ativo int, atualizado_em text
);
CREATE TABLE IF NOT EXISTS categorias (
  id text PRIMARY KEY, loja_id text, nome text, ordem int
);
CREATE TABLE IF NOT EXISTS lojas (
  id text PRIMARY KEY, nome text, slug text, aberto int, pdv int, produto text
);
CREATE TABLE IF NOT EXISTS caixas (
  id text PRIMARY KEY, loja_id text, numero int, terminal text,
  valor_abertura real, aberto_em text, fechado_em text, valor_contado real,
  sincronizado int NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS vendas (
  id text PRIMARY KEY, loja_id text, caixa_id text, numero int,
  subtotal real, desconto real, total real, troco real, status text,
  cliente_cpf text, terminal text, criado_em text,
  sincronizada int NOT NULL DEFAULT 0, venda_remota_id text
);
CREATE TABLE IF NOT EXISTS venda_itens (
  id integer PRIMARY KEY AUTOINCREMENT, venda_id text, produto_id text,
  nome text, qtd real, preco real, total real
);
CREATE TABLE IF NOT EXISTS venda_pagamentos (
  id integer PRIMARY KEY AUTOINCREMENT, venda_id text, forma text, valor real
);
CREATE TABLE IF NOT EXISTS caixa_movs (
  id text PRIMARY KEY, loja_id text, caixa_id text, tipo text, forma text,
  valor real, descricao text, terminal text, criado_em text, sincronizado int NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_meta (chave text PRIMARY KEY, valor text);
CREATE INDEX IF NOT EXISTS idx_vendas_pendentes ON vendas (sincronizada);
CREATE INDEX IF NOT EXISTS idx_caixas_pendentes ON caixas (sincronizado);
CREATE INDEX IF NOT EXISTS idx_movs_pendentes ON caixa_movs (sincronizado);
`;

const NUM = (v, dflt = 0) => { const n = Number(v); return Number.isFinite(n) ? n : dflt; };
const INT = (v, dflt = 0) => (v === true ? 1 : v === false ? 0 : NUM(v, dflt));
const TXT = (v) => (v === undefined || v === null ? null : String(v));

async function criarBanco(caminhoArquivo) {
  const dir = path.dirname(caminhoArquivo);
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}

  let initSqlJs;
  try {
    initSqlJs = require('sql.js');
  } catch (e) {
    throw new Error('sql.js não instalado. Rode "npm install" no programa de impressão. (' + e.message + ')');
  }
  // O arquivo .wasm do sql.js fica junto do pacote; apontar para ele funciona
  // no node de teste e no Electron empacotado (o require.resolve acha o caminho
  // dentro do app.asar também).
  let wasmDir = null;
  try { wasmDir = path.dirname(require.resolve('sql.js')); } catch {}
  const SQL = await initSqlJs(wasmDir ? { locateFile: (f) => path.join(wasmDir, f) } : undefined);

  let db = null;
  try {
    if (fs.existsSync(caminhoArquivo)) {
      db = new SQL.Database(fs.readFileSync(caminhoArquivo));
    } else {
      db = new SQL.Database();
    }
    db.run(SCHEMA);
  } catch (e) {
    // Arquivo corrompido ou ilegível: guardar o original e começar do zero,
    // sem derrubar o programa.
    try { if (db) db.close(); } catch {}
    try {
      if (fs.existsSync(caminhoArquivo)) {
        fs.renameSync(caminhoArquivo, caminhoArquivo + '.corrompido.' + Date.now());
      }
    } catch {}
    db = new SQL.Database();
    db.run(SCHEMA);
  }

  function salvar() {
    try {
      const dados = db.export();
      fs.writeFileSync(caminhoArquivo, Buffer.from(dados));
    } catch (e) {
      console.error('Banco local: não consegui salvar o arquivo:', e.message);
    }
  }
  salvar(); // garante que o arquivo existe no disco desde a primeira abertura

  function run(sql, params = []) {
    const stmt = db.prepare(sql);
    try { stmt.run(params); } finally { stmt.free(); }
  }
  // SELECT simples: usa prepare + step manual para não concatenar strings.
  function query(sql, params = []) {
    const stmt = db.prepare(sql);
    const out = [];
    try {
      stmt.bind(params);
      while (stmt.step()) out.push(stmt.getAsObject());
    } finally { stmt.free(); }
    return out;
  }
  function queryUm(sql, params = []) {
    const r = query(sql, params);
    return r.length ? r[0] : null;
  }

  const api = {
    caminho: caminhoArquivo,
    salvar,

    setMeta(chave, valor) {
      run('INSERT INTO sync_meta (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor', [String(chave), valor === null || valor === undefined ? null : String(valor)]);
      salvar();
    },
    getMeta(chave) {
      const r = queryUm('SELECT valor FROM sync_meta WHERE chave = ?', [String(chave)]);
      return r ? r.valor : null;
    },

    upsertProdutos(lista) {
      if (!Array.isArray(lista) || !lista.length) return 0;
      db.run('BEGIN');
      try {
        for (const p of lista) {
          run(`INSERT OR REPLACE INTO produtos
            (id, loja_id, nome, preco, codigo_barras, categoria_id, controla_estoque, estoque, estoque_ml, volume_ml, ativo, atualizado_em)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            TXT(p.id), TXT(p.loja_id), TXT(p.nome), NUM(p.preco), TXT(p.codigo_barras),
            TXT(p.categoria_id), INT(p.controla_estoque), NUM(p.estoque), NUM(p.estoque_ml),
            p.volume_ml === null || p.volume_ml === undefined ? null : NUM(p.volume_ml),
            INT(p.ativo === undefined ? true : p.ativo), TXT(p.atualizado_em || new Date().toISOString()),
          ]);
        }
        db.run('COMMIT');
      } catch (e) { try { db.run('ROLLBACK'); } catch {} throw e; }
      salvar();
      return lista.length;
    },
    upsertCategorias(lista) {
      if (!Array.isArray(lista) || !lista.length) return 0;
      db.run('BEGIN');
      try {
        for (const c of lista) {
          run('INSERT OR REPLACE INTO categorias (id, loja_id, nome, ordem) VALUES (?, ?, ?, ?)',
            [TXT(c.id), TXT(c.loja_id), TXT(c.nome), NUM(c.ordem)]);
        }
        db.run('COMMIT');
      } catch (e) { try { db.run('ROLLBACK'); } catch {} throw e; }
      salvar();
      return lista.length;
    },
    getProdutos(loja_id) {
      return query('SELECT * FROM produtos WHERE loja_id = ? AND (ativo IS NULL OR ativo = 1) ORDER BY nome', [TXT(loja_id)]);
    },
    getCategorias(loja_id) {
      return query('SELECT * FROM categorias WHERE loja_id = ? ORDER BY ordem, nome', [TXT(loja_id)]);
    },
    getLoja(loja_id) {
      return queryUm('SELECT * FROM lojas WHERE id = ?', [TXT(loja_id)]);
    },
    salvarLoja(loja) {
      if (!loja || !loja.id) return;
      run(`INSERT OR REPLACE INTO lojas (id, nome, slug, aberto, pdv, produto)
        VALUES (?, ?, ?, ?, ?, ?)`, [
        TXT(loja.id), TXT(loja.nome), TXT(loja.slug),
        INT(loja.aberto), INT(loja.pdv), TXT(loja.produto),
      ]);
      salvar();
    },

    registrarVendaLocal(venda) {
      const id = TXT(venda.id) || crypto.randomUUID();
      const itens = Array.isArray(venda.itens) ? venda.itens : [];
      const pagamentos = Array.isArray(venda.pagamentos) ? venda.pagamentos : [];
      const subtotal = NUM(venda.subtotal, itens.reduce((s, i) => s + NUM(i.preco) * NUM(i.qtd), 0));
      const desconto = NUM(venda.desconto);
      const total = NUM(venda.total, subtotal - desconto);
      db.run('BEGIN');
      try {
        run(`INSERT INTO vendas
          (id, loja_id, caixa_id, numero, subtotal, desconto, total, troco, status, cliente_cpf, terminal, criado_em, sincronizada)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`, [
          id, TXT(venda.loja_id), TXT(venda.caixa_id),
          venda.numero === undefined || venda.numero === null ? null : NUM(venda.numero),
          subtotal, desconto, total, NUM(venda.troco),
          TXT(venda.status) || 'ok', TXT(venda.cliente_cpf), TXT(venda.terminal),
          TXT(venda.criado_em) || new Date().toISOString(),
        ]);
        for (const it of itens) {
          run('INSERT INTO venda_itens (venda_id, produto_id, nome, qtd, preco, total) VALUES (?, ?, ?, ?, ?, ?)',
            [id, TXT(it.produto_id), TXT(it.nome), NUM(it.qtd), NUM(it.preco), NUM(it.total, NUM(it.preco) * NUM(it.qtd))]);
          // Baixa o estoque local na hora (só para produtos com controle).
          run('UPDATE produtos SET estoque = estoque - ? WHERE id = ? AND controla_estoque = 1',
            [NUM(it.qtd), TXT(it.produto_id)]);
        }
        for (const pg of pagamentos) {
          run('INSERT INTO venda_pagamentos (venda_id, forma, valor) VALUES (?, ?, ?)',
            [id, TXT(pg.forma), NUM(pg.valor)]);
        }
        db.run('COMMIT');
      } catch (e) { try { db.run('ROLLBACK'); } catch {} throw e; }
      salvar();
      return id;
    },
    vendasPendentes() {
      const vendas = query('SELECT * FROM vendas WHERE sincronizada = 0 ORDER BY criado_em');
      return vendas.map((v) => ({
        ...v,
        itens: query('SELECT produto_id, nome, qtd, preco, total FROM venda_itens WHERE venda_id = ?', [v.id]),
        pagamentos: query('SELECT forma, valor FROM venda_pagamentos WHERE venda_id = ?', [v.id]),
      }));
    },
    marcarSincronizada(vendaId, vendaRemotaId) {
      run('UPDATE vendas SET sincronizada = 1, venda_remota_id = ? WHERE id = ?',
        [TXT(vendaRemotaId), TXT(vendaId)]);
      salvar();
    },

    registrarCaixaLocal(caixa) {
      const id = TXT(caixa.id) || crypto.randomUUID();
      run(`INSERT OR REPLACE INTO caixas
        (id, loja_id, numero, terminal, valor_abertura, aberto_em, fechado_em, valor_contado, sincronizado)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        id, TXT(caixa.loja_id),
        caixa.numero === undefined || caixa.numero === null ? null : NUM(caixa.numero),
        TXT(caixa.terminal) || 'Caixa 1', NUM(caixa.valor_abertura),
        TXT(caixa.aberto_em) || new Date().toISOString(),
        TXT(caixa.fechado_em), caixa.valor_contado === undefined || caixa.valor_contado === null ? null : NUM(caixa.valor_contado),
        INT(caixa.sincronizado),
      ]);
      salvar();
      return id;
    },
    caixaAbertoLocal(loja_id, terminal) {
      return queryUm(
        'SELECT * FROM caixas WHERE loja_id = ? AND terminal = ? AND fechado_em IS NULL ORDER BY aberto_em DESC LIMIT 1',
        [TXT(loja_id), TXT(terminal) || 'Caixa 1']);
    },
    caixasPendentes() {
      return query('SELECT * FROM caixas WHERE sincronizado = 0 ORDER BY aberto_em');
    },
    marcarCaixaSincronizado(caixaId, caixaRemotoId) {
      // O id remoto não tem coluna própria: o id local continua valendo no PC;
      // só marcamos como sincronizado (o servidor é a referência do número).
      run('UPDATE caixas SET sincronizado = 1 WHERE id = ?', [TXT(caixaId)]);
      salvar();
    },
    registrarMovimentoLocal(mov) {
      const id = TXT(mov.id) || crypto.randomUUID();
      run(`INSERT OR REPLACE INTO caixa_movs
        (id, loja_id, caixa_id, tipo, forma, valor, descricao, terminal, criado_em, sincronizado)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`, [
        id, TXT(mov.loja_id), TXT(mov.caixa_id), TXT(mov.tipo),
        TXT(mov.forma) || 'dinheiro', NUM(mov.valor), TXT(mov.descricao),
        TXT(mov.terminal) || 'Caixa 1',
        TXT(mov.criado_em) || new Date().toISOString(),
      ]);
      salvar();
      return id;
    },
    movimentosPendentes() {
      return query('SELECT * FROM caixa_movs WHERE sincronizado = 0 ORDER BY criado_em');
    },
    marcarMovimentoSincronizado(movId) {
      run('UPDATE caixa_movs SET sincronizado = 1 WHERE id = ?', [TXT(movId)]);
      salvar();
    },

    estatisticas() {
      const um = (sql, params = []) => NUM((queryUm(sql, params) || {}).n, 0);
      return {
        produtos: um('SELECT COUNT(*) AS n FROM produtos'),
        vendasPendentes: um('SELECT COUNT(*) AS n FROM vendas WHERE sincronizada = 0'),
        vendasSincronizadas: um('SELECT COUNT(*) AS n FROM vendas WHERE sincronizada = 1'),
        caixasPendentes: um('SELECT COUNT(*) AS n FROM caixas WHERE sincronizado = 0'),
        movimentosPendentes: um('SELECT COUNT(*) AS n FROM caixa_movs WHERE sincronizado = 0'),
        ultimaSincronizacao: this.getMeta('ultima_sincronizacao'),
        ultimoErro: this.getMeta('ultimo_erro'),
      };
    },

    fechar() { try { db.close(); } catch {} },
  };

  return api;
}

module.exports = { criarBanco };
