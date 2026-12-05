// Monta o HTML de cada via (bobina de 80 mm)
const QR = require('qrcode');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');
const TITULO = { cozinha: 'COZINHA', balcao: 'BALCÃO', motoboy: 'MOTOBOY' };

function endereco(p) {
  if (!p.endereco) return 'RETIRADA NA LOJA';
  const e = p.endereco;
  return [e.rua, e.numero].filter(Boolean).join(', ') + (e.complemento ? ' - ' + e.complemento : '') + (p.bairro_nome ? ' - ' + p.bairro_nome : '');
}

function pagamento(p) {
  if (p.pago) return 'PAGO (' + (p.pagamento === 'pix' ? 'Pix' : p.pagamento) + ') - NÃO COBRAR';
  if (p.pagamento === 'dinheiro') return 'COBRAR ' + brl(p.total) + ' EM DINHEIRO' + (p.troco_para ? `<br>Troco para ${brl(p.troco_para)} → levar ${brl(p.troco_para - p.total)}` : '<br>Sem troco');
  if (p.pagamento === 'cartao') return 'COBRAR ' + brl(p.total) + ' NO CARTÃO' + (p.cartao_tipo ? ' (' + esc(p.cartao_tipo) + ')' : '') + '<br>Levar maquininha';
  return 'COBRAR ' + brl(p.total);
}

async function montarVia(via, p) {
  const data = new Date(p.criado_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const comPreco = via !== 'cozinha';
  const grande = via === 'cozinha';
  const itens = (p.itens || []).map((i) => `<div class="it ${grande ? 'g' : ''}"><div class="l"><b>${i.quantidade}x ${esc(i.nome)}</b>${comPreco ? `<span>${brl(i.total)}</span>` : ''}</div>
    ${i.temperatura ? `<div class="d">• ${esc(i.temperatura)}</div>` : ''}
    ${(i.opcoes || []).map((o) => `<div class="d">• ${esc(o.nome)}</div>`).join('')}
    ${i.observacao ? `<div class="obs">OBS: ${esc(i.observacao)}</div>` : ''}</div>`).join('');
  let qr = '';
  if (via === 'motoboy' && p.endereco) {
    const destino = encodeURIComponent(endereco(p) + (p.loja?.cidade ? ', ' + p.loja.cidade + (p.loja.uf ? ' - ' + p.loja.uf : '') : ''));
    qr = `<div class="c"><img src="${await QR.toDataURL('https://www.google.com/maps/dir/?api=1&destination=' + destino, { margin: 1, width: 170 })}"><div class="p">Aponte a câmera para abrir a rota</div></div>`;
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    @page{margin:0} *{box-sizing:border-box}
    body{margin:0;width:72mm;padding:2mm 1mm 6mm;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#000}
    .c{text-align:center}.t{font-size:15px;font-weight:bold}.n{font-size:30px;font-weight:900;margin:2px 0}
    .tag{border:2px solid #000;font-weight:900;padding:2px 6px;display:inline-block;margin:3px 0;font-size:14px}
    hr{border:0;border-top:1px dashed #000;margin:6px 0}
    .it{margin:4px 0}.it .l{display:flex;justify-content:space-between;gap:6px}.it.g{font-size:16px}
    .d{padding-left:10px}.obs{font-weight:900;padding-left:10px;font-size:14px}
    .tot{display:flex;justify-content:space-between}.tot.g{font-size:16px;font-weight:900}
    .p{font-size:11px}.big{font-size:15px;font-weight:900}
    img{width:40mm;height:40mm}
  </style></head><body>
    <div class="c"><div class="t">${esc(p.loja?.nome)}</div><div class="tag">VIA ${TITULO[via]}</div>
      <div class="n">#${p.numero}</div><div>${data} • ${p.tipo_entrega === 'entrega' ? 'ENTREGA' : p.tipo_entrega === 'mesa' ? 'MESA' : 'RETIRADA'}</div></div><hr>
    ${via !== 'cozinha' ? `<div><b>${esc(p.cliente_nome)}</b> • ${esc(p.cliente_telefone)}</div><div class="${via === 'motoboy' ? 'big' : ''}">${esc(endereco(p))}</div>${p.cpf_mascarado ? `<div>CPF ${esc(p.cpf_mascarado)}</div>` : ''}${p.maior_18 ? '<div class="tag">+18 CONFERIR DOCUMENTO</div>' : ''}<hr>` : `<div><b>${esc(p.cliente_nome)}</b></div><hr>`}
    ${via === 'motoboy' ? '' : itens}
    ${p.observacao ? `<hr><div class="obs" style="padding:0">OBS DO PEDIDO: ${esc(p.observacao)}</div>` : ''}
    ${comPreco ? `<hr>${via === 'balcao' ? `<div class="tot"><span>Subtotal</span><span>${brl(p.subtotal)}</span></div>${p.taxa_entrega > 0 ? `<div class="tot"><span>Entrega</span><span>${brl(p.taxa_entrega)}</span></div>` : ''}${p.desconto > 0 ? `<div class="tot"><span>Desconto</span><span>-${brl(p.desconto)}</span></div>` : ''}` : ''}
      <div class="tot g"><span>TOTAL</span><span>${brl(p.total)}</span></div><div class="big" style="margin-top:4px">${pagamento(p)}</div>` : ''}
    ${qr ? '<hr>' + qr : ''}
    <hr><div class="c p">Seu Delivery • delivery.agendely.com.br</div>
  </body></html>`;
}

module.exports = { montarVia };
