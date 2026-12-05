// Motor de sincronização entre o banco local do PC (ver banco.js) e o servidor
// do Seu Delivery. Usa o mesmo padrão do main.js: fetch POST para a API com
// header X-Dispositivo: token (o token do computador pareado).
//
// Ordem: primeiro EMPURRA o que nasceu no PC (caixas, movimentos e vendas —
// nesta ordem, porque a venda no servidor exige caixa aberto), depois PUXA
// o que mudou no servidor (loja, produtos e categorias).
//
// Nada aqui derruba o processo: qualquer erro de rede ou do servidor retorna
// { ok: false, erro } e o que não subiu fica pendente para a próxima tentativa.

const API_SYNC = process.env.SD_SYNC_API || 'https://delivery.agendely.com.br/api/impressora'; // sincronização vive em /api/impressora desde 04/12/2026 (limite de 12 funções do Vercel Hobby)

async function chamar(apiBase, token, corpo) {
  const r = await fetch(apiBase, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Dispositivo': token },
    body: JSON.stringify(corpo),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.erro || ('Sem conexão com o servidor (' + r.status + ')'));
    e.status = r.status;
    throw e;
  }
  return j;
}

async function sincronizar({ banco, token, apiBase = API_SYNC, lojaId = null } = {}) {
  if (!banco) return { ok: false, erro: 'Banco local não aberto' };
  if (!token) return { ok: false, erro: 'Computador não pareado com a loja' };
  let enviadas = 0;
  let recebidas = 0;
  try {
    // ---------- 1) EMPURRAR: caixas, movimentos e vendas do PC ----------
    for (const caixa of banco.caixasPendentes()) {
      await chamar(apiBase, token, {
        acao: 'empurrar_caixa',
        caixa: { valor_abertura: caixa.valor_abertura, terminal: caixa.terminal },
      });
      banco.marcarCaixaSincronizado(caixa.id);
      enviadas++;
    }
    for (const mov of banco.movimentosPendentes()) {
      await chamar(apiBase, token, {
        acao: 'empurrar_movimento',
        mov: { tipo: mov.tipo, valor: mov.valor, descricao: mov.descricao, terminal: mov.terminal },
      });
      banco.marcarMovimentoSincronizado(mov.id);
      enviadas++;
    }
    for (const venda of banco.vendasPendentes()) {
      // O servidor resolve o caixa pelo terminal (pdv_vender exige caixa aberto).
      const resp = await chamar(apiBase, token, {
        acao: 'empurrar_venda',
        venda: {
          itens: venda.itens.map((i) => ({ produto_id: i.produto_id, qtd: i.qtd })),
          desconto: venda.desconto,
          pagamentos: venda.pagamentos,
          cliente_cpf: venda.cliente_cpf,
          terminal: venda.terminal || 'Caixa 1',
        },
      });
      const remotoId = (resp && (resp.venda?.id || resp.id)) || null;
      banco.marcarSincronizada(venda.id, remotoId);
      enviadas++;
    }

    // ---------- 2) PUXAR: o que mudou no servidor ----------
    const desde = banco.getMeta('ultimo_puxar');
    const puxado = await chamar(apiBase, token, { acao: 'puxar', desde });
    if (puxado.loja) banco.salvarLoja(puxado.loja);
    if (Array.isArray(puxado.produtos)) recebidas += banco.upsertProdutos(puxado.produtos);
    if (Array.isArray(puxado.categorias)) recebidas += banco.upsertCategorias(puxado.categorias);
    const agora = new Date().toISOString();
    banco.setMeta('ultimo_puxar', (puxado && puxado.desde) || agora);
    banco.setMeta('ultima_sincronizacao', agora);
    banco.setMeta('ultimo_erro', null);

    return { ok: true, enviadas, recebidas, lojaId: (puxado.loja && puxado.loja.id) || lojaId };
  } catch (e) {
    // Não marca nada como sincronizado: o que falhou fica pendente.
    try { banco.setMeta('ultimo_erro', e.message || String(e)); } catch {}
    return { ok: false, enviadas, recebidas, erro: e.message || String(e) };
  }
}

module.exports = { sincronizar, API_SYNC };
