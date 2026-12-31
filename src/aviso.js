// Aviso do banco (Supabase Realtime): em vez de perguntar ao site a cada 4 segundos,
// o programa fica ouvindo e só busca quando chega "tem trabalho".
// Só confia no aviso depois de receber um de teste; sem ele, volta a perguntar de tempos em tempos.
const WS = globalThis.WebSocket || require('ws');

function criarAviso({ aoAvisar, aoMudar = () => {}, Soquete = WS, espera = 10000, batida = 25000, religar = 15000 }) {
  let ws = null, dados = null, ref = 0, confia = false, tBatida = null, tTeste = null, tReligar = null, pendente = null, fechado = false;
  const muda = (v) => { if (confia !== v) { confia = v; aoMudar(v); } };
  const manda = (topic, event, payload) => { const r = String(++ref); try { ws.send(JSON.stringify({ topic, event, payload, ref: r, join_ref: '1' })); } catch {} return r; };
  function cai(s) {
    if (s && s !== ws) return; // soquete antigo
    const velho = ws; ws = null; clearInterval(tBatida); clearTimeout(tTeste); tTeste = null; pendente = null; muda(false);
    try { velho?.close(); } catch {}
    clearTimeout(tReligar); if (!fechado && dados) tReligar = setTimeout(abre, religar);
  }
  function abre() {
    clearTimeout(tReligar); if (fechado || !dados || ws) return;
    let s; try { s = new Soquete(dados.url.replace(/^http/, 'ws').replace(/\/$/, '') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(dados.chave) + '&vsn=1.0.0'); } catch { return cai(); }
    ws = s; const topico = 'realtime:' + dados.canal;
    s.onopen = () => {
      if (s !== ws) return;
      manda(topico, 'phx_join', { config: { broadcast: { ack: false, self: false }, presence: { enabled: false }, private: false } });
      tBatida = setInterval(() => { if (pendente) return cai(s); pendente = manda('phoenix', 'heartbeat', {}); }, batida);
    };
    s.onmessage = (m) => {
      if (s !== ws) return;
      let j; try { j = JSON.parse(String(m.data)); } catch { return; }
      if (j.topic === 'phoenix' && j.ref === pendente) { pendente = null; return; }
      if (j.topic !== topico) return;
      if (j.event === 'phx_error' || j.event === 'phx_close' || (j.event === 'phx_reply' && j.payload?.status === 'error')) return cai(s);
      if (j.event === 'phx_reply') return aoAvisar('entrou'); // entrou no canal: quem usa pede o teste
      if (j.event !== 'broadcast') return;
      if (j.payload?.event === 'teste') { clearTimeout(tTeste); tTeste = null; return muda(true); }
      if (j.payload?.event === 'tem') aoAvisar('tem');
    };
    s.onclose = () => cai(s); s.onerror = () => cai(s);
  }
  return {
    // chamado com o que o site devolveu; liga na primeira vez ou se o canal mudar
    usa(d) {
      if (!d?.url || !d?.canal) return;
      const mudou = !dados || dados.canal !== d.canal || dados.url !== d.url; dados = d;
      if (mudou) { if (ws) { const v = ws; ws = null; clearInterval(tBatida); muda(false); try { v.close(); } catch {} } abre(); }
    },
    // antes de pedir o aviso de teste: se ele não chegar no prazo, deixa de confiar
    vaiTestar() { if (!ws || tTeste) return; tTeste = setTimeout(() => { tTeste = null; muda(false); }, espera); },
    desconfia() { muda(false); },
    confia: () => confia,
    fecha() { fechado = true; clearTimeout(tReligar); cai(); },
  };
}

// De quanto em quanto tempo perguntar ao site.
const TEMPOS = { comAviso: 5 * 60000, semAviso: 15000, imprimindo: 3000, erroMax: 60000, sincronizar: 30 * 60000 };
function proximaPergunta({ confia, trabalhou, erros }) {
  if (erros > 0) return Math.min(TEMPOS.semAviso * 2 ** (erros - 1), TEMPOS.erroMax);
  if (trabalhou) return TEMPOS.imprimindo;
  return confia ? TEMPOS.comAviso : TEMPOS.semAviso;
}
module.exports = { criarAviso, proximaPergunta, TEMPOS };
