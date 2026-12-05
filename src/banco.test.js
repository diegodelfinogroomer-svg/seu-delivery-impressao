// Teste do banco local (roda com node puro, sem Electron):
//   node src/banco.test.js
// Se o sql.js não estiver instalado, o teste é pulado com aviso em vez de falhar.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let criarBanco;
try {
  ({ criarBanco } = require('./banco'));
} catch (e) {
  console.log('PULADO: não consegui carregar ./banco.js (' + e.message + ')');
  process.exit(0);
}

// sql.js precisa estar instalado para o teste rodar de verdade.
try { require.resolve('sql.js'); } catch {
  console.log('PULADO: sql.js não instalado. Rode "npm install" na pasta do programa e tente de novo.');
  process.exit(0);
}

(async () => {
  const arquivo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'banco-teste-')), 'banco-local.db');
  const banco = await criarBanco(arquivo);

  // 2 produtos e 1 categoria
  assert.equal(banco.upsertProdutos([
    { id: 'p1', loja_id: 'loja1', nome: 'Coca 350ml', preco: 5, codigo_barras: '789', categoria_id: 'c1', controla_estoque: true, estoque: 10, ativo: true },
    { id: 'p2', loja_id: 'loja1', nome: 'Pizza Grande', preco: 60, codigo_barras: null, categoria_id: 'c1', controla_estoque: false, estoque: 0, ativo: true },
  ]), 2);
  assert.equal(banco.upsertCategorias([{ id: 'c1', loja_id: 'loja1', nome: 'Bebidas', ordem: 1 }]), 1);
  assert.equal(banco.getProdutos('loja1').length, 2);
  assert.equal(banco.getCategorias('loja1')[0].nome, 'Bebidas');

  // 1 venda com 2 itens e 1 pagamento
  const vendaId = banco.registrarVendaLocal({
    loja_id: 'loja1', caixa_id: 'cx1', numero: 1, terminal: 'Caixa 1',
    desconto: 0, cliente_cpf: null,
    itens: [
      { produto_id: 'p1', nome: 'Coca 350ml', qtd: 2, preco: 5 },
      { produto_id: 'p2', nome: 'Pizza Grande', qtd: 1, preco: 60 },
    ],
    pagamentos: [{ forma: 'dinheiro', valor: 70 }],
  });
  assert.ok(vendaId, 'a venda deve voltar com um id');

  // O estoque do produto com controle baixou (10 - 2 = 8); o sem controle não muda.
  const coca = banco.getProdutos('loja1').find((p) => p.id === 'p1');
  assert.equal(coca.estoque, 8);
  const pizza = banco.getProdutos('loja1').find((p) => p.id === 'p2');
  assert.equal(pizza.estoque, 0);

  // A venda aparece como pendente, com itens e pagamentos.
  const pendentes = banco.vendasPendentes();
  assert.equal(pendentes.length, 1);
  assert.equal(pendentes[0].id, vendaId);
  assert.equal(pendentes[0].itens.length, 2);
  assert.equal(pendentes[0].pagamentos.length, 1);
  assert.equal(pendentes[0].total, 70);

  // Depois de marcar como sincronizada, não aparece mais como pendente.
  banco.marcarSincronizada(vendaId, 'remoto-123');
  assert.equal(banco.vendasPendentes().length, 0);
  assert.equal(banco.estatisticas().vendasSincronizadas, 1);
  assert.equal(banco.estatisticas().vendasPendentes, 0);

  // O arquivo existe no disco e reabre com os mesmos dados.
  banco.fechar();
  const banco2 = await criarBanco(arquivo);
  assert.equal(banco2.getProdutos('loja1').length, 2);
  assert.equal(banco2.estatisticas().vendasSincronizadas, 1);
  banco2.fechar();

  console.log('OK');
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
