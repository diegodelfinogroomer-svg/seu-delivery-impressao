// Ponte da nota do mercado: o PDV pede e este programa busca a página na Fazenda
// pela internet da própria loja. A Fazenda recusa a consulta quando ela sai de um
// servidor, mas aceita quando sai do computador da loja, como no navegador.
// Só atende o site do Seu Delivery e só busca endereços da Fazenda.
const http = require('node:http');

const PORTA = 53124;
const ORIGENS = ['https://delivery.agendely.com.br'];
const HOSTS = ['www.nfce.fazenda.sp.gov.br', 'nfce.fazenda.sp.gov.br'];
const CABECALHOS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9',
};

function permitido(endereco) {
  try {
    const u = new URL(String(endereco));
    return u.protocol === 'https:' && HOSTS.includes(u.hostname);
  } catch { return false; }
}

function liberarOrigem(req, res) {
  const origem = req.headers.origin;
  if (!origem || !ORIGENS.includes(origem)) return false;
  res.setHeader('Access-Control-Allow-Origin', origem);
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Vary', 'Origin');
  return true;
}

// `buscar` existe para o programa usar o Chromium do Electron (a Fazenda recusa o fetch
// comum do Node, mesmo saindo do PC da loja: devolve a página "Request Rejected").
function criarPonte(porta = PORTA, buscar = null) {
  const pegar = buscar || (async (endereco) => {
    const r = await fetch(endereco, { headers: CABECALHOS, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    return { ok: r.ok, status: r.status, html: await r.text() };
  });
  const servidor = http.createServer(async (req, res) => {
    const origemOk = liberarOrigem(req, res);
    if (req.method === 'OPTIONS') return res.writeHead(origemOk ? 204 : 403).end();
    if (req.method !== 'GET') return res.writeHead(405).end('só GET');
    let caminho = '/';
    let endereco = '';
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      caminho = u.pathname;
      endereco = u.searchParams.get('url') || '';
    } catch { /* caminho fica '/' */ }
    // /ler é aberto como janela pelo navegador: navegação não manda Origin.
    // O resultado só é entregue ao site do Seu Delivery (postMessage com destino fixo).
    if (!origemOk && caminho !== '/ler') return res.writeHead(403).end('origem não autorizada');
    if (caminho === '/ping') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ programa: 'seu-delivery-impressao' }));
    }
    // Janelinha: o PDV abre este endereço numa janela (o Chrome não deixa a página https
    // falar com 127.0.0.1 por fetch). Buscamos a nota e devolvemos por postMessage.
    if (caminho === '/ler') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const volta = (dados) => res.end(`<!doctype html><meta charset="utf-8"><title>Lendo a nota</title>
<body style="font:16px system-ui;padding:24px;color:#111">Lendo a nota do mercado…
<script>
  var dados = ${JSON.stringify(dados).replace(/</g, '\\u003c')};
  try { window.opener && window.opener.postMessage({ sdNota: dados }, ${JSON.stringify(ORIGENS[0])}); } catch (e) {}
  setTimeout(function () { window.close(); }, 200);
</script></body>`);
      if (!permitido(endereco)) return volta({ ok: false, erro: 'endereço não permitido' });
      try {
        const r = await pegar(endereco);
        if (!r.ok || !r.html) return volta({ ok: false, erro: 'a Fazenda respondeu ' + r.status });
        if (/requested URL was rejected|Request Rejected/i.test(r.html)) return volta({ ok: false, erro: 'o firewall da Fazenda recusou a consulta' });
        return volta({ ok: true, html: r.html });
      } catch (e) {
        return volta({ ok: false, erro: 'a Fazenda não respondeu: ' + (e && e.message ? e.message : e) });
      }
    }
    if (caminho !== '/nota') return res.writeHead(404).end('não existe');
    if (!permitido(endereco)) return res.writeHead(400).end('endereço não permitido');
    try {
      const r = await pegar(endereco);
      if (!r.ok || !r.html) return res.writeHead(502).end('a Fazenda respondeu ' + r.status);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.end(r.html);
    } catch (e) {
      return res.writeHead(502).end('a Fazenda não respondeu: ' + (e && e.message ? e.message : e));
    }
  });
  servidor.on('error', (e) => console.error('Ponte da nota indisponível:', e.message));
  servidor.listen(porta, '127.0.0.1');
  return servidor;
}

module.exports = { criarPonte, permitido, liberarOrigem, PORTA, ORIGENS };
