
// Seu Delivery Impressão — fica na bandeja do Windows e imprime os pedidos sozinho
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, safeStorage, Notification, net, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const { autoUpdater } = require('electron-updater');
const { montarVia } = require('./via');
const { criarBanco } = require('./banco');
const { sincronizar } = require('./sync');
const { criarPonte } = require('./nota');
const { criarAviso, proximaPergunta, TEMPOS } = require('./aviso');

const API = process.env.SD_API || 'https://delivery.agendely.com.br/api/impressora';
const VIAS = ['cozinha', 'balcao', 'motoboy'];
const ARQ = () => path.join(app.getPath('userData'), 'config.json');

let janela = null, oculta = null, bandeja = null, cfg = {}, estado = { conectado: false, ultimo: null, erro: null, impressos: 0, sync: null }, rodando = false, bancoLocal = null;
let relogio = null, deNovo = false, erros = 0, ultimaSync = 0;
// 31/12/2026: o banco avisa quando há pedido; o programa só pergunta de vez em quando, por segurança.
const aviso = criarAviso({ aoAvisar: () => rodada('aviso'), aoMudar: (v) => { if (!v && !rodando) agenda(); } });

// ---------- configuração (o token fica criptografado pelo Windows) ----------
function lerCfg() {
  try {
    cfg = JSON.parse(fs.readFileSync(ARQ(), 'utf8'));
    if (cfg.tokenCripto && safeStorage.isEncryptionAvailable()) cfg.token = safeStorage.decryptString(Buffer.from(cfg.tokenCripto, 'base64'));
  } catch { cfg = {}; }
  cfg.vias ||= { cozinha: '', balcao: '', motoboy: '' }; // '' = impressora padrão do Windows, '-' = não imprimir
  cfg.copias ||= { cozinha: 1, balcao: 1, motoboy: 1 };
  if (cfg.modoTeste === undefined) cfg.modoTeste = false;
}
function salvarCfg() {
  const c = { ...cfg };
  if (c.token && safeStorage.isEncryptionAvailable()) { c.tokenCripto = safeStorage.encryptString(c.token).toString('base64'); delete c.token; }
  fs.mkdirSync(path.dirname(ARQ()), { recursive: true });
  fs.writeFileSync(ARQ(), JSON.stringify(c, null, 2));
}

async function chamar(corpo) {
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cfg.token ? { 'X-Dispositivo': cfg.token } : {}) }, body: JSON.stringify(corpo) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.erro || 'Sem conexão com o Seu Delivery'); e.status = r.status; throw e; }
  return j;
}

// ---------- impressão ----------
async function impressorasWindows() {
  if (!oculta || oculta.isDestroyed()) oculta = new BrowserWindow({ show: false });
  const lista = await oculta.webContents.getPrintersAsync();
  return lista.map((p) => ({ nome: p.name, padrao: p.isDefault }));
}

async function imprimir(html, impressora, copias = 1) {
  const w = new BrowserWindow({ show: !!cfg.modoTeste, width: 340, height: 800, title: 'Teste de impressão (não foi para a impressora)',
    webPreferences: { offscreen: false, javascript: false } });
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  if (cfg.modoTeste) { w.setMenuBarVisibility(false); return; } // só mostra na tela
  const altura = await w.webContents.executeJavaScript('document.body.scrollHeight', true).catch(() => 1200);
  await new Promise((ok, erro) => w.webContents.print({
    silent: true, printBackground: true, deviceName: impressora || undefined, copies: copias,
    margins: { marginType: 'none' }, pageSize: { width: 80000, height: Math.max(100000, Math.ceil(altura * 264.6) + 10000) },
  }, (sucesso, motivo) => (sucesso ? ok() : erro(new Error(motivo || 'A impressora não respondeu')))));
  w.destroy();
}

function agenda(trabalhou = false) { clearTimeout(relogio); relogio = setTimeout(() => rodada('relogio'), proximaPergunta({ confia: aviso.confia(), trabalhou, erros })); }

async function rodada(motivo) {
  if (rodando) { deNovo = true; return; } // chegou aviso no meio: busca outra vez ao terminar
  if (!cfg.token) { aviso.desconfia(); return; } // parear chama a rodada de novo
  rodando = true; clearTimeout(relogio); let trabalhou = false;
  try {
    const nomes = (await impressorasWindows()).map((p) => p.nome);
    const r = await chamar({ acao: 'fila', impressoras: nomes, aviso: (aviso.vaiTestar(), true) });
    erros = 0; aviso.usa(r.aviso); trabalhou = !!(r.trabalhos || []).length;
    if (trabalhou && motivo === 'relogio' && aviso.confia()) aviso.desconfia(); // havia pedido e o aviso não veio
    estado = { ...estado, conectado: true, erro: null, ultimo: new Date().toISOString(), loja_id: r.loja_id };
    for (const job of r.trabalhos || []) {
      const destino = cfg.vias[job.via] ?? '';
      try {
        if (destino !== '-') await imprimir(await montarVia(job.via, job.pedido), destino, Number(cfg.copias[job.via] || 1));
        await chamar({ acao: 'concluir', job: job.id, ok: true });
        estado.impressos++;
      } catch (e) {
        estado.erro = `Pedido #${job.pedido?.numero} (${job.via}): ${e.message}`;
        await chamar({ acao: 'concluir', job: job.id, ok: false, erro: e.message }).catch(() => {});
        avisar('Problema na impressão', estado.erro);
      }
    }
    // ---------- banco local: sobe o que nasceu no PC e desce o que mudou ----------
    // Não trava a impressão: qualquer erro fica só registrado em estado.sync.
    if (bancoLocal && precisaSincronizar()) {
      ultimaSync = Date.now();
      try {
        const r = await sincronizar({ banco: bancoLocal, token: cfg.token, apiBase: API });
        estado.sync = { ok: r.ok, enviadas: r.enviadas || 0, recebidas: r.recebidas || 0, erro: r.erro || null, ultimo: new Date().toISOString() };
      } catch (e) {
        estado.sync = { ok: false, enviadas: 0, recebidas: 0, erro: e.message, ultimo: new Date().toISOString() };
      }
    }
  } catch (e) {
    erros++; estado = { ...estado, conectado: false, erro: e.message };
    if (e.status === 401) { avisar('Computador desconectado', 'Conecte de novo com um código gerado no painel.'); cfg.token = null; salvarCfg(); }
  } finally {
    rodando = false;
    atualizarTela(); atualizarIcone();
    if (cfg.token) { if (deNovo && !erros) { deNovo = false; setTimeout(() => rodada('aviso'), 200); } else { deNovo = false; agenda(trabalhou); } }
  }
}

// o que nasceu no PC sobe na próxima rodada; o que mudou no site desce a cada 30 minutos
function precisaSincronizar() {
  if (Date.now() - ultimaSync >= TEMPOS.sincronizar) return true;
  try { const e = bancoLocal.estatisticas(); return e.vendasPendentes + e.caixasPendentes + e.movimentosPendentes > 0; } catch { return false; }
}
let ultIco = null;
function atualizarIcone() { if (ultIco !== estado.conectado) { ultIco = estado.conectado; bandeja?.setImage(iconeBandeja()); } }

function avisar(titulo, corpo) { try { new Notification({ title: titulo, body: corpo }).show(); } catch {} }
function atualizarTela() { janela?.webContents.send('estado', { estado, cfg: { ...cfg, token: !!cfg.token } }); atualizarBandeja(); }

// ---------- telas ----------
function abrirJanela() {
  if (janela) { janela.show(); janela.focus(); return; }
  janela = new BrowserWindow({ width: 520, height: 720, title: 'Seu Delivery Impressão', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false } });
  janela.loadFile(path.join(__dirname, 'ui.html'));
  janela.on('close', (e) => { if (!app.sair) { e.preventDefault(); janela.hide(); } });
  janela.on('closed', () => { janela = null; });
}

// ícone em PNG (o Windows não mostra SVG na bandeja)
const ICO_ON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAFSUlEQVR4XsVXXWwUVRT+7r0zOzO73d1SKEiJBCTERJDGVIyAgBAjhKQRMFBjfCEBfxKMRo3RBF4UEx/kQRP/jU8+FTWoPGDUYCUiMdZYJEAAJSk1CJTabtnd2Zm595pzZ7c/221RoPAlTWabe+93zne+c2YuAwC9aZNge/bI91tgr5/fvEMqvSph8eXFSCnGwGnN1UJrKM/iPIjUQcHZgb2nunY90YmwwskqD39svvOBabZ43hF8bS6UKCkNdrWsVdAAHM6QsQVKUu3vDeXuee2/f2u4ae1fm5uXJW12kDPGckEUAkxca+ZjgtBQgJaZhGUrrXUh1MtntXf9yM481Fxvu3pvxhYrB0IZMCBxnRKvCQ0EWVskcqHsCH22nluufLLRtVYOBFE42eQE4iAu4iRurjVrzQVSMcbEZGY+EsRFnMRtJS2xtBgpsOvluP8G7ksN4ublVrvhoISJ25rQ7bSKcQzLo0GNPfRnisrA+HD1qOUMzDoy/tB/xoC4rXFTJ2IZQvlFQEZ0IsAFmLDAEo55NpaKQsh83/AxVEraS2sTTry2EnQN1A6AcehSEaJ+Krxl62A1Npmt6nIO0YWzCM+cgMoPQMsI1rQmpDdvNLGYjMMIKihC9V9CcPooop7TYAkXEKKmGmMDKJMn5i9Cw7NvwJo5e0zchR/2oe+tF2muQDTORGbTUzWFVMU8ih1fYOCT3VBByahXXZKxAZBcQiD72HOGXOUHUTz8NWTfBYiGGfDuWQ2ezpYJqQQRdFAye4KTv8Hv7DCquC0rIBpnIbX2UfDGJlx6fbupYjVGB0CmkxF4Kg2raQ6gFIoH96H31a1gqbSR0p41F+KW2WC2A10qQJP0nJvsguOd6P/wFRMor5+KqS+8CeeOu+G13I/kfeuQ/+6zOHgph+KoetOR0Ti075t607PTvATZrTvgLVkLq2kuovM98H/5PjZaFZiThJgyHTzTANn7N3KfvgtdNqB713Jz3sQlIImYgPbzyLW/jYbtr8GaOQf1W16OTZjPITjWicEvP0bpWOeI9qy0njLGpM5gXgrRuW6g5ANeCqJ+GrjjGlVHooYHFJibRPHQflw83w3v3jWw59wO+7YFEA3T4S5ehcTCxbjwUhvCM8dprI7WgX6XM2WOB5SNp8MStJRgFrXvsBnGnQPM9eAf/Rn+kcPg6XowMKQffhyZR54G9+rgLliM4MSvo0tBbUimDEtQuT4kN2wDsxNGqbD7lGltRiqM8EBVAMy0FmwPU7btRNjzJ4KjhxH1noMOA7BUZihbVSyMII+nI7McsLosrBm3oq51C9IbthlyVSoif2BvPA+qJmMNBeJOcJqXIrmiFcAzMTkNkvLIjc6fRenIT+AksSGOPyFSa9qQXL0xnn7l0pBv/nlnJ8Luk+DJuit5QMcbZYSBj3bBbVkJe95CU3sil/29CE52YfDzDyAHLgGWbUynC5fjfWVS2X/RdEFw6gjy37Qbr9QiJ7CetkU13xaqcNlkzZJ1cYZ0eBSZERzPeZJTxs+kxFAnaEBJo5rOD5ogyU/V7q9gXBPyumxcL2OqIF5Pbz4vFZuYDGfKJaFpZlRgmiJWg/xgzqhqvYnbsAJVnlbmzVYeOkRcfRgpY9XIw6wdnnjjwaKv1Ym/gMnh4+6PMcE7fyIQN6dLw1XuvyYQJ3HzQiQPuYJRQUfPyMmFIk7i5ozprzIJwbUmS98YEBdxEjePfPHeRT/qyCYsmy4Nkx2CuZgkLJs4ifumX804XRDpjtYXygeh9f5G17YdwfiVjP9/YC6ngnE6mziIiziHLqc383r+Lxq8kSPQzhDlAAAAAElFTkSuQmCC';
const ICO_OFF = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAEcklEQVR4XsVXO0grWRj+ZzIzGU0iPoOFCCLiA1QEC3EJ63OxCdqksLCV7ddGWbBZsHE7i4tgYydaKFt4i5U1XHYLH6gg2ii+wEdAxUd0MomZ5ftvTjYmEy/c9fGBzGDO+b/v///vnDNHIiIKBAKO2dnZp8HBQdXr9f5qWVa7oig+0zTjkiTJGPO9sCwrrmmaHIvFvkiS9FcoFPptcnIyKjgl8TI0NNTl8Xh+URSlxzAMisViJEnS9/I+g2VZpCgK6bqOuJ/v7u5+Hx8f/xPczDA8PPyDpmlfZFmWDMOIEpHj/2aeDlSCiJ50XVfj8bhlmqZvbGzsb2l0dDQ/Go3OO53OHw3DMCVJ0l4l7SywLMvUdV2LRCJBVVX7ZNM0f3a5XCCPvjU5AA5wgRPcMJjfMAyUx/GWmafBkeD0y5qmtcZiMfm1e/4SwAVOcKMFWGrvmPxXgBPcykuZY1C6OCwp/AnYjRFIH5sOcCvZUkfgp6cnqOQnIMsyORwOXtN4B/Db4+PjszCYi99VVeWxQKroVNgKSJSHPB4PNTY2UkFBAc8B0dXVFZ2envJ7PB6n/Px86urqSpJAUDQapfv7ezo5OaFQKMRCIMhORIYAQV5eXk79/f1UVFSUUaSNjQ2amZnhgBDQ2dlpW8hIJELr6+u0uLjIOyuqly4iQwAGQG1PTw+TI9Pt7W26vb2lvLw8qquro9zc3CQhMkZwzDk+Pqbd3V0WVVNTw5VrbW3l5/T0tK3IDAEoa05ODpWUlLCYzc1Nmpqa4n0cpfR6vSwMvYU/hAkh4ODggObn51mo2+2mgYEBqqiooNraWm7l6uoqiweHQMZJh0AI/PDwwMGrqqqot7eXGhoaWBQ8sLOzY3tQaZrG5C6Xi25ubmhpaSm5Eqqrq5PGfdGEIEXvMDkQCFBxcTH5/f6kCQ8PDykYDHK2dksULUGGTqeTLi8v2ZB4h6FRwdTsAVsPYMLW1hYHqK+vp9LSUiorK+PsUE6UdWJigs7OzuzWNgtD+0AI4wHwCcjRulQjZt0HIGJ/f5/29vaSpuvo6KDu7m72Q2VlJR0dHT0rKwILU4bDYWpvb0/uA+fn59xaiHpRgPh46Ovr4zUMEdfX1xwY5hRAm9JbgOxgssLCQvL5fNTW1sbDQby2tpZBbtsCsbvBfE1NTcnywZxi94MRURmYDoJFmVtaWqi5uZmJBLCM5+bm6OLigiv3TQ8gKwxaWFjgtSx6D3Lsbij78vIyv4MYlcEnXOqZgD0DqwD7wsrKCu+caGk6OSCNjIz8d7KkQJQYqsV+jgBYnmKfF5tWasb4H8aJMwJzUSk78qwtANDvVFOxWkniTABhJAS2O4wwFn4QgrIh6yoQitOPW7sDRXgjHdmyToWc+Fr9EIAbn0UQ8e4CwAlufJL9oyhK/D0rAS5wghuH0R+6ruP59bPnfYALCnOjBZ/C4XAQNxZcGt6aP3ExUcEJ7g+/msm4IOKOFg6HfyKiz263W1UU5VWNmThfZMQGB7jAmbycfuT1/F+nkbAJxdIZoAAAAABJRU5ErkJggg==';
function iconeBandeja() { return nativeImage.createFromDataURL(estado.conectado ? ICO_ON : ICO_OFF); }
function atualizarBandeja() {
  if (!bandeja) return;
  bandeja.setToolTip(`Seu Delivery Impressão — ${cfg.token ? (estado.conectado ? 'conectado' : 'sem conexão') : 'não conectado à loja'}`);
  bandeja.setContextMenu(Menu.buildFromTemplate([
    { label: estado.conectado ? '● Imprimindo os pedidos' : '○ Sem conexão', enabled: false },
    { label: 'Abrir', click: abrirJanela },
    { label: cfg.modoTeste ? 'Desligar modo de teste' : 'Ligar modo de teste', click: () => { cfg.modoTeste = !cfg.modoTeste; salvarCfg(); atualizarTela(); } },
    { type: 'separator' },
    { label: 'Fechar o programa (para de imprimir)', click: () => { app.sair = true; app.quit(); } },
  ]));
}

// ---------- comunicação com a tela ----------
ipcMain.handle('estado', async () => ({ estado, cfg: { ...cfg, token: !!cfg.token }, impressoras: await impressorasWindows(), versao: app.getVersion() }));
ipcMain.handle('banco-estado', async () => {
  if (!bancoLocal) return { disponivel: false, sync: estado.sync || null };
  return { disponivel: true, ...bancoLocal.estatisticas(), sync: estado.sync || null };
});
ipcMain.handle('parear', async (_e, { codigo, nome }) => {
  const r = await chamar({ acao: 'parear', codigo, nome });
  cfg.token = r.token; cfg.loja = r.loja; salvarCfg(); rodada();
  return r.loja;
});
ipcMain.handle('salvar', async (_e, novo) => {
  if (novo.vias) cfg.vias = { ...cfg.vias, ...novo.vias };
  if (novo.copias) cfg.copias = { ...cfg.copias, ...novo.copias };
  if (novo.modoTeste !== undefined) cfg.modoTeste = !!novo.modoTeste;
  salvarCfg(); atualizarTela(); return true;
});
ipcMain.handle('teste', async (_e, via) => {
  const exemplo = { numero: 123, criado_em: new Date().toISOString(), tipo_entrega: 'entrega', cliente_nome: 'Cliente Teste', cliente_telefone: '11999990000',
    endereco: { rua: 'Rua das Flores', numero: '100', complemento: 'Apto 12' }, bairro_nome: 'Centro', subtotal: 81, taxa_entrega: 5, desconto: 0, total: 86,
    pagamento: 'dinheiro', troco_para: 100, pago: false, maior_18: true, observacao: 'Tocar o interfone', loja: { nome: cfg.loja || 'Sua loja' },
    itens: [{ quantidade: 3, nome: 'Heineken 330ml', total: 21, temperatura: 'Gelada', opcoes: [] },
      { quantidade: 1, nome: 'Pizza Grande', total: 60, opcoes: [{ nome: '1/2 Calabresa' }, { nome: '1/2 Portuguesa' }, { nome: 'Borda catupiry' }], observacao: 'Sem cebola' }] };
  const destino = cfg.vias[via] ?? '';
  if (destino === '-') throw new Error('Esta via está marcada para não imprimir');
  await imprimir(await montarVia(via, exemplo), destino, 1);
  return true;
});
ipcMain.handle('desconectar', async () => { cfg.token = null; cfg.loja = null; salvarCfg(); estado.conectado = false; atualizarTela(); return true; });

// ---------- início ----------
if (!app.requestSingleInstanceLock()) app.quit();
// A Fazenda recusa cliente automático: devolve "Request Rejected" até para o fetch do Node
// saindo do PC da loja. Então buscamos com o Chromium do próprio programa — primeiro
// net.fetch (pilha de rede do Chrome) e, se ainda recusar, uma janela escondida de verdade.
const CAB_NAVEGADOR = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
  'Upgrade-Insecure-Requests': '1',
  'sec-ch-ua': '"Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
};
const recusada = (h) => !h || /requested URL was rejected|Request Rejected/i.test(h);

function pelaJanelaEscondida(endereco) {
  return new Promise((resolve) => {
    let janela = null, pronto = false;
    const terminar = async (ok) => {
      if (pronto) return; pronto = true;
      let html = '';
      try { html = await janela.webContents.executeJavaScript('document.documentElement.outerHTML'); } catch { /* fica vazio */ }
      try { janela.destroy(); } catch { /* já foi */ }
      resolve({ ok: ok && !recusada(html), status: 200, html });
    };
    try {
      janela = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true } });
      janela.webContents.once('did-finish-load', () => setTimeout(() => terminar(true), 500));
      janela.webContents.once('did-fail-load', () => terminar(false));
      setTimeout(() => terminar(false), 25000);
      janela.loadURL(endereco).catch(() => terminar(false));
    } catch { resolve({ ok: false, status: 0, html: '' }); }
  });
}

async function buscarComoNavegador(endereco) {
  try {
    const r = await net.fetch(endereco, { headers: CAB_NAVEGADOR, redirect: 'follow' });
    const html = await r.text();
    if (r.ok && !recusada(html)) return { ok: true, status: r.status, html };
  } catch { /* tenta a janela escondida */ }
  return pelaJanelaEscondida(endereco);
}

app.on('second-instance', abrirJanela);
app.on('window-all-closed', (e) => e.preventDefault?.());
app.whenReady().then(async () => {
  app.setAppUserModelId('br.com.agendely.seudelivery.impressao');
  lerCfg();
  // Banco local no PC (SQLite): se falhar, o programa continua só imprimindo.
  try {
    bancoLocal = await criarBanco(path.join(app.getPath('userData'), 'banco-local.db'));
  } catch (e) {
    console.error('Banco local indisponível:', e.message);
  }
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args: ['--oculto'], name: 'Seu Delivery Impressão' }); // abre junto com o Windows
  // Ponte para o PDV ler a nota do mercado pela internet da loja (a Fazenda recusa servidor).
  try { criarPonte(undefined, buscarComoNavegador); } catch (e) { console.error('Ponte da nota indisponível:', e.message); }
  bandeja = new Tray(iconeBandeja());
  bandeja.on('click', abrirJanela);
  atualizarBandeja();
  if (!process.argv.includes('--oculto') || !cfg.token) abrirJanela();
  else avisar('Seu Delivery Impressão', 'Ligado e imprimindo os pedidos. Fica ao lado do relógio.');
  rodada();
  powerMonitor.on('resume', () => { aviso.desconfia(); setTimeout(() => rodada('aviso'), 5000); }); // voltou da suspensão
  if (app.isPackaged) { autoUpdater.checkForUpdatesAndNotify().catch(() => {}); setInterval(() => autoUpdater.checkForUpdatesAndNotify().catch(() => {}), 6 * 3600 * 1000); }
});
