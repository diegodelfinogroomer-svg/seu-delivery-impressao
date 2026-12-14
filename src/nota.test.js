// Teste da ponte da nota do mercado (roda com node puro, sem Electron):
//   node src/nota.test.js
const assert = require('node:assert/strict');
const { criarPonte, permitido, PORTA } = require('./nota');

const ORIGEM = 'https://delivery.agendely.com.br';
const porta = PORTA + 1; // não briga com o programa aberto no PC

assert.equal(permitido('https://www.nfce.fazenda.sp.gov.br/qrcode?p=35|2'), true);
assert.equal(permitido('https://exemplo.com/qualquer'), false, 'só a Fazenda');
assert.equal(permitido('http://www.nfce.fazenda.sp.gov.br/qrcode'), false, 'só https');

const fetchReal = global.fetch;
let pedido = null;
global.fetch = async (url, opc) => { pedido = { url, opc }; return new Response('<html>PAGINA DA NOTA</html>', { status: 200 }); };

const servidor = criarPonte(porta);
const base = `http://127.0.0.1:${porta}`;

(async () => {
  await new Promise((ok) => servidor.on('listening', ok));

  const semOrigem = await fetchReal(`${base}/ping`);
  assert.equal(semOrigem.status, 403, 'sem origem conhecida, nega');

  const pre = await fetchReal(`${base}/nota`, { method: 'OPTIONS', headers: { Origin: ORIGEM } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-private-network'), 'true', 'o Chrome exige isso para rede local');
  assert.equal(pre.headers.get('access-control-allow-origin'), ORIGEM);

  const fora = await fetchReal(`${base}/nota?url=${encodeURIComponent('https://exemplo.com/x')}`, { headers: { Origin: ORIGEM } });
  assert.equal(fora.status, 400, 'endereço fora da Fazenda é recusado');

  const alvo = 'https://www.nfce.fazenda.sp.gov.br/qrcode?p=35240712345678000195650010000000011000000017|2|1|1|abc';
  const r = await fetchReal(`${base}/nota?url=${encodeURIComponent(alvo)}`, { headers: { Origin: ORIGEM } });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /PAGINA DA NOTA/);
  assert.equal(pedido.url, alvo, 'busca o endereço pedido, sem mexer nos pipes');
  assert.match(pedido.opc.headers['User-Agent'], /Chrome/);

  global.fetch = async () => { throw new Error('conexão fechada'); };
  const erro = await fetchReal(`${base}/nota?url=${encodeURIComponent(alvo)}`, { headers: { Origin: ORIGEM } });
  assert.equal(erro.status, 502);

  servidor.close();
  global.fetch = fetchReal;
  console.log('OK ponte da nota');
})().catch((e) => { servidor.close(); console.error('FALHOU:', e.message); process.exit(1); });
