// node src/main.test.js — o programa inteiro com Electron e site de mentira: quantas vezes pergunta e se imprime na hora
const Module = require('module'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'); const { WebSocketServer } = require('ws');
let ok = 0, n = 0; const t = (m, c, x) => { n++; if (c) ok++; else console.log('FALHOU', m, x ?? ''); }; const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const T = require('./aviso').TEMPOS; Object.assign(T, { comAviso: 3000, semAviso: 300, imprimindo: 60, erroMax: 1200, sincronizar: 60000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-')); fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ token: 'x'.repeat(64), loja: 'Teste' }));
  let fila = [], comBanco = true, gatilho = true, fora = false, status401 = false, ws = null; const pedidos = [], feitos = [];
  const s = http.createServer((q, r) => { let b = ''; q.on('data', (x) => (b += x)); q.on('end', () => { const j = JSON.parse(b); pedidos.push(j.acao); const fim = (c, o) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
    if (fora) return fim(500, { erro: 'fora' }); if (status401) return fim(401, { erro: 'x' });
    if (j.acao === 'fila') { const l = fila.splice(0); fim(200, { loja_id: 'L', trabalhos: l, ...(comBanco && j.aviso ? { aviso: { url: 'http://localhost:' + s.address().port, chave: 'a', canal: 'c1' } } : {}) }); if (comBanco && j.aviso) manda('teste'); return; }
    if (j.acao === 'concluir') { feitos.push(j); return fim(200, { ok: true }); } fim(200, { produtos: [], categorias: [], desde: new Date().toISOString() }); }); });
  const wss = new WebSocketServer({ server: s }); wss.on('connection', (w) => { ws = w; w.on('message', (m) => { const j = JSON.parse(m); w.send(JSON.stringify({ topic: j.topic, event: 'phx_reply', ref: j.ref, payload: { status: 'ok' } })); }); w.on('close', () => { if (ws === w) ws = null; }); });
  const manda = (ev) => ws?.send(JSON.stringify({ topic: 'realtime:c1', event: 'broadcast', payload: { event: ev } }));
  const novo = (id) => { fila.push({ id, via: 'cozinha', pedido: { numero: 1, itens: [], loja: { nome: 'T' }, criado_em: new Date().toISOString() } }); if (gatilho) manda('tem'); };
  await new Promise((r) => s.listen(0, r)); process.env.SD_API = `http://localhost:${s.address().port}/api`;
  class W { constructor() { this.webContents = { getPrintersAsync: async () => [{ name: 'P', isDefault: true }], print: (_o, c) => c(true), executeJavaScript: async () => 500, send() {}, once() {} }; } isDestroyed() { return false; } async loadURL() {} loadFile() {} on() {} show() {} focus() {} destroy() {} setMenuBarVisibility() {} }
  const ev = {}; const E = { app: { requestSingleInstanceLock: () => true, on() {}, whenReady: async () => {}, setAppUserModelId() {}, getPath: () => dir, isPackaged: false, getVersion: () => 't', quit() {} }, BrowserWindow: W, Tray: class { on() {} setToolTip() {} setContextMenu() {} setImage() {} }, Menu: { buildFromTemplate: () => ({}) }, ipcMain: { handle() {} }, nativeImage: { createFromDataURL: () => ({}) }, safeStorage: { isEncryptionAvailable: () => false }, Notification: class { show() {} }, net: {}, powerMonitor: { on: (e, f) => (ev[e] = f) } };
  const orig = Module._load; Module._load = function (q, ...a) { if (q === 'electron') return E; if (q === 'electron-updater') return { autoUpdater: {} }; return orig.call(this, q, ...a); };
  const conta = async (ms) => { const a = pedidos.filter((x) => x === 'fila').length; await dorme(ms); return pedidos.filter((x) => x === 'fila').length - a; };
  require('./main.js'); await dorme(900); const parado = await conta(2000); t('com aviso quase não pergunta', parado <= 1, parado);
  t('sincroniza uma vez só', pedidos.filter((x) => x === 'puxar').length === 1, pedidos.filter((x) => x === 'puxar').length);
  let a = Date.now(); novo('j1'); while (!feitos.length && Date.now() - a < 2000) await dorme(10); t('imprime na hora do aviso', Date.now() - a < 400, Date.now() - a);
  novo('j2'); novo('j3'); novo('j4'); await dorme(600); t('vários seguidos: imprime todos, uma vez cada', feitos.map((x) => x.job).sort().join() === 'j1,j2,j3,j4', feitos.map((x) => x.job));
  gatilho = false; novo('j5'); await dorme(3600); t('aviso perdido: acha na conferência', feitos.some((x) => x.job === 'j5')); gatilho = true;
  comBanco = false; ws?.terminate(); await dorme(400); const sem = await conta(1500); t('sem aviso volta a perguntar', sem >= 3 && sem <= 6, sem); fila.push({ id: 'j6', via: 'cozinha', pedido: { numero: 1, itens: [], loja: {} } }); await dorme(600); t('sem aviso imprime', feitos.some((x) => x.job === 'j6'));
  fora = true; await dorme(400); const err = await conta(2500); t('site fora: espaça', err <= 4, err); fora = false; await dorme(1500); t('volta sozinho', (await conta(1000)) >= 1);
  status401 = true; await dorme(1500); t('desligado no painel: para de perguntar', (await conta(1200)) === 0);
  console.log(`main ${ok}/${n}`); process.exit(ok === n ? 0 : 1);
})();
