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

function criarPonte(porta = PORTA) {
  const servidor = http.createServer(async (req, res) => {
    const origemOk = liberarOrigem(req, res);
    if (req.method === 'OPTIONS') return res.writeHead(origemOk ? 204 : 403).end();
    if (!origemOk) return res.writeHead(403).end('origem não autorizada');
    if (req.method !== 'GET') return res.writeHead(405).end('só GET');
    let caminho = '/';
    let endereco = '';
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      caminho = u.pathname;
      endereco = u.searchParams.get('url') || '';
    } catch { /* caminho fica '/' */ }
    if (caminho === '/ping') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ programa: 'seu-delivery-impressao' }));
    }
    if (caminho !== '/nota') return res.writeHead(404).end('não existe');
    if (!permitido(endereco)) return res.writeHead(400).end('endereço não permitido');
    try {
      const r = await fetch(endereco, { headers: CABECALHOS, redirect: 'follow', signal: AbortSignal.timeout(15000) });
      const html = await r.text();
      if (!r.ok || !html) return res.writeHead(502).end('a Fazenda respondeu ' + r.status);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.end(html);
    } catch (e) {
      return res.writeHead(502).end('a Fazenda não respondeu: ' + (e && e.message ? e.message : e));
    }
  });
  servidor.on('error', (e) => console.error('Ponte da nota indisponível:', e.message));
  servidor.listen(porta, '127.0.0.1');
  return servidor;
}

module.exports = { criarPonte, permitido, liberarOrigem, PORTA, ORIGENS };
