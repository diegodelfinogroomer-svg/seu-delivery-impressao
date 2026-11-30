// Seu Delivery Impressão — fica na bandeja do Windows e imprime os pedidos sozinho
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, safeStorage, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { autoUpdater } = require('electron-updater');
const { montarVia } = require('./via');

const API = process.env.SD_API || 'https://delivery.agendely.com.br/api/impressora';
const VIAS = ['cozinha', 'balcao', 'motoboy'];
const ARQ = () => path.join(app.getPath('userData'), 'config.json');

let janela = null, oculta = null, bandeja = null, cfg = {}, estado = { conectado: false, ultimo: null, erro: null, impressos: 0 }, rodando = false;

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

async function rodada() {
  if (rodando || !cfg.token) return;
  rodando = true;
  try {
    const nomes = (await impressorasWindows()).map((p) => p.nome);
    const r = await chamar({ acao: 'fila', impressoras: nomes });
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
  } catch (e) {
    estado = { ...estado, conectado: false, erro: e.message };
    if (e.status === 401) { avisar('Computador desconectado', 'Conecte de novo com um código gerado no painel.'); cfg.token = null; salvarCfg(); }
  } finally {
    rodando = false;
    atualizarTela();
  }
}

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

function iconeBandeja() {
  // ícone simples desenhado em código (quadrado na cor do Seu Delivery)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect rx="7" width="32" height="32" fill="${estado.conectado ? '#e4572e' : '#888'}"/><text x="16" y="22" font-size="16" font-family="Arial" font-weight="bold" fill="#fff" text-anchor="middle">SD</text></svg>`;
  return nativeImage.createFromDataURL('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
}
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
app.on('second-instance', abrirJanela);
app.on('window-all-closed', (e) => e.preventDefault?.());
app.whenReady().then(() => {
  app.setAppUserModelId('br.com.agendely.seudelivery.impressao');
  lerCfg();
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true, args: ['--oculto'] }); // abre junto com o Windows
  bandeja = new Tray(iconeBandeja());
  bandeja.on('click', abrirJanela);
  atualizarBandeja();
  if (!process.argv.includes('--oculto') || !cfg.token) abrirJanela();
  setInterval(() => { rodada(); bandeja?.setImage(iconeBandeja()); }, 4000);
  rodada();
  if (app.isPackaged) { autoUpdater.checkForUpdatesAndNotify().catch(() => {}); setInterval(() => autoUpdater.checkForUpdatesAndNotify().catch(() => {}), 6 * 3600 * 1000); }
});
