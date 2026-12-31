// node src/aviso.test.js — servidor de mentira do Supabase Realtime
const { WebSocketServer } = require('ws'); const { criarAviso, proximaPergunta, TEMPOS } = require('./aviso');
let ok = 0, n = 0; const t = (m, c) => { n++; if (c) ok++; else console.log('FALHOU', m); }; const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  t('com aviso: 5 minutos', proximaPergunta({ confia: true, erros: 0 }) === 300000); t('sem aviso: 15 s', proximaPergunta({ confia: false, erros: 0 }) === 15000);
  t('com pedido: 3 s', proximaPergunta({ confia: true, trabalhou: true, erros: 0 }) === 3000);
  t('site fora: espaça até 60 s', [1, 2, 3, 9].map((e) => proximaPergunta({ confia: true, erros: e })).join() === '15000,30000,60000,60000');
  const s = new WebSocketServer({ port: 0 }); await new Promise((r) => s.on('listening', r));
  let responde = true, cli = null, joins = [], conex = 0;
  s.on('connection', (w, q) => { conex++; cli = w; w.url = q.url; w.on('message', (m) => { const j = JSON.parse(m); if (j.event === 'phx_join') joins.push(j); if (responde) w.send(JSON.stringify({ topic: j.topic, event: 'phx_reply', ref: j.ref, payload: { status: 'ok', response: {} } })); }); });
  const envia = (ev, topic = 'realtime:imp-abc') => cli.send(JSON.stringify({ topic, event: 'broadcast', ref: null, payload: { type: 'broadcast', event: ev, payload: {} } }));
  const veio = [], mud = []; const a = criarAviso({ aoAvisar: (x) => veio.push(x), aoMudar: (v) => mud.push(v), espera: 150, batida: 100, religar: 80 });
  a.usa(null); a.usa({}); await dorme(50); t('sem dados do site não conecta', conex === 0);
  const d = { url: 'http://localhost:' + s.address().port, chave: 'anon', canal: 'imp-abc' }; a.usa(d); await dorme(80);
  t('entra no canal público certo', joins[0]?.topic === 'realtime:imp-abc' && joins[0].payload.config.private === false); t('avisa que entrou', veio.join() === 'entrou'); t('ainda não confia', !a.confia());
  a.vaiTestar(); envia('teste'); await dorme(40); t('teste chegou: confia', a.confia()); envia('tem'); await dorme(40); t('aviso de pedido chega', veio.at(-1) === 'tem');
  const q = veio.length; envia('tem', 'realtime:outra'); envia('nada'); cli.send('lixo'); await dorme(40); t('outro canal e lixo não contam', veio.length === q);
  a.usa({ ...d }); await dorme(40); t('mesmos dados não reconectam', conex === 1);
  a.vaiTestar(); await dorme(200); t('teste não chegou: deixa de confiar', !a.confia()); envia('teste'); await dorme(40); t('voltou a chegar: confia', a.confia());
  cli.terminate(); await dorme(30); t('caiu: deixa de confiar', !a.confia()); await dorme(120); t('religa sozinho', conex === 2 && veio.at(-1) === 'entrou');
  envia('teste'); await dorme(30); responde = false; await dorme(260); t('sem resposta à batida: deixa de confiar e religa', !a.confia() || conex > 2); responde = true; await dorme(250);
  a.usa({ ...d, canal: 'imp-novo' }); await dorme(80); t('canal novo: troca', joins.at(-1).topic === 'realtime:imp-novo'); const c = conex; a.fecha(); await dorme(200); t('fechou: não religa', conex === c && !a.confia());
  s.close(); console.log(`aviso ${ok}/${n}`); process.exit(ok === n ? 0 : 1);
})();
