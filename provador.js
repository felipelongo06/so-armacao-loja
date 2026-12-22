/**
 * Provador ao vivo (protótipo): a armação no rosto pela câmera, sem sair da página.
 *
 * Tudo roda no aparelho do cliente: o rastreamento do rosto é o MediaPipe Face Landmarker
 * (Google, Apache 2.0), hospedado em /vendor; a imagem da câmera nunca sai do navegador.
 *
 * Tamanho real: a íris humana tem ~11,7 mm de diâmetro em quase todo adulto. Medindo a íris
 * em pixels, sabemos quantos mm vale cada pixel no rosto da pessoa e desenhamos a armação
 * com a largura frontal cadastrada (ou 2 × lente + ponte). A distância entre as pupilas
 * serve de conferência (adulto: ~54 a 74 mm).
 *
 * A armação vem da foto frontal do produto (fundo branco): o fundo vira transparente, e as
 * lentes transparentes também (com as hastes e textos que aparecem através delas, que no rosto
 * ficariam errados). Óculos de sol mantêm a lente.
 *
 * Carregado sob demanda pelo app.js: import('/provador.js').then((m) => m.abrir(opcoes)).
 */

const MP = '/vendor/mediapipe-1.3.0';
const IRIS_MM = 11.7;

// ---------------------------------------------------------------- rosto (MediaPipe)
let detector = null;
let carregandoDetector = null;
let modoAtual = null;

function carregarDetector() {
  if (detector) return Promise.resolve(detector);
  if (carregandoDetector) return carregandoDetector;
  carregandoDetector = (async () => {
    const mp = await import(`${MP}/vision_bundle.mjs`);
    const arquivos = await mp.FilesetResolver.forVisionTasks(MP);
    const criar = (delegate) => mp.FaceLandmarker.createFromOptions(arquivos, {
      baseOptions: { modelAssetPath: `${MP}/face_landmarker.task`, delegate },
      runningMode: 'VIDEO', numFaces: 1,
      minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { detector = await criar('GPU'); } catch (e) { detector = await criar('CPU'); }
    modoAtual = 'VIDEO';
    return detector;
  })();
  carregandoDetector.catch(() => { carregandoDetector = null; });
  return carregandoDetector;
}
async function modo(m) {
  if (modoAtual !== m) { await detector.setOptions({ runningMode: m }); modoAtual = m; }
}

// ---------------------------------------------------------------- suavização (One Euro)
// Filtro adaptativo: parado, segura firme (sem tremer); em movimento, acompanha sem atraso.
class UmEuro {
  constructor(minCorte = 1.2, beta = 0.02, dCorte = 1) { Object.assign(this, { minCorte, beta, dCorte }); this.x = null; this.dx = 0; this.t = 0; }
  static alfa(corte, dt) { const tau = 1 / (2 * Math.PI * corte); return 1 / (1 + tau / dt); }
  filtrar(v, t) {
    if (this.x == null || !Number.isFinite(this.x)) { this.x = v; this.t = t; return v; }
    const dt = Math.max(1e-3, (t - this.t) / 1000); this.t = t;
    const a = UmEuro.alfa(this.dCorte, dt);
    this.dx = a * ((v - this.x) / dt) + (1 - a) * this.dx;
    const corte = this.minCorte + this.beta * Math.abs(this.dx);
    this.x = this.x + UmEuro.alfa(corte, dt) * (v - this.x);
    return this.x;
  }
  zerar() { this.x = null; this.dx = 0; }
}

// ---------------------------------------------------------------- armação (foto → recorte)
const cacheArmacao = new Map();

function carregarImagem(url) {
  return new Promise((ok, falha) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => ok(img);
    img.onerror = () => falha(new Error('foto'));
    img.src = url;
  });
}

// Máximo/mínimo numa janela (2r+1) em linhas e colunas: dilatação/erosão quadrada em O(n·r).
function janela(mascara, w, h, r, max) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = max ? 0 : 1;
      for (let k = Math.max(0, x - r), fim = Math.min(w - 1, x + r); k <= fim; k++) {
        const m = mascara[y * w + k];
        if (max ? m : !m) { v = max ? 1 : 0; break; }
      }
      tmp[y * w + x] = v;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let v = max ? 0 : 1;
      for (let k = Math.max(0, y - r), fim = Math.min(h - 1, y + r); k <= fim; k++) {
        const m = tmp[k * w + x];
        if (max ? m : !m) { v = max ? 1 : 0; break; }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

async function prepararArmacao(url, sol) {
  const chave = url + '|' + (sol ? 's' : 'g');
  if (cacheArmacao.has(chave)) return cacheArmacao.get(chave);
  const pronto = (async () => {
    const img = await carregarImagem(url);
    const W = 640, H = Math.round(img.naturalHeight * (W / img.naturalWidth));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0, W, H);
    const dados = cx.getImageData(0, 0, W, H);
    const px = dados.data, n = W * H;

    // 1) Fundo: pixels quase brancos ligados à borda (inclui a sombra cinza-clara embaixo).
    const claro = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
      const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
      claro[i] = mn >= 222 && mx - mn <= 24 ? 1 : 0;
    }
    const fora = new Uint8Array(n);
    const fila = new Int32Array(n); let ini = 0, fimF = 0;
    const semear = (i) => { if (claro[i] && !fora[i]) { fora[i] = 1; fila[fimF++] = i; } };
    for (let x = 0; x < W; x++) { semear(x); semear((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { semear(y * W); semear(y * W + W - 1); }
    while (ini < fimF) {
      const i = fila[ini++], x = i % W, y = (i / W) | 0;
      if (x > 0) semear(i - 1); if (x < W - 1) semear(i + 1);
      if (y > 0) semear(i - W); if (y < H - 1) semear(i + W);
    }

    // 2) Lentes transparentes: áreas claras cercadas pela armação. O "fechamento" engole
    //    o que aparece através da lente (hastes, texto "100% nylon").
    let buraco = new Uint8Array(n);
    let areaBuraco = 0, somaY = 0;
    if (!sol) {
      for (let i = 0; i < n; i++) if (claro[i] && !fora[i]) buraco[i] = 1;
      const r = Math.max(4, Math.round(W * 0.024));
      buraco = janela(janela(buraco, W, H, r, true), W, H, r, false);
      for (let i = 0; i < n; i++) if (buraco[i] && fora[i]) buraco[i] = 0;
      for (let i = 0; i < n; i++) if (buraco[i]) { areaBuraco++; somaY += (i / W) | 0; }
    }

    // 3) Alfa com borda suave (desfoque 3×3 da máscara) e recorte justo.
    const alfa = new Float32Array(n);
    for (let i = 0; i < n; i++) alfa[i] = fora[i] || buraco[i] ? 0 : 1;
    const suave = new Float32Array(n);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < H && xx >= 0 && xx < W) { s += alfa[yy * W + xx]; c++; }
      }
      suave[y * W + x] = s / c;
    }
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, a = suave[i];
      // Na borda, clareia o halo branco: tira o branco do fundo misturado no pixel.
      if (a > 0 && a < 1) {
        for (let c = 0; c < 3; c++) px[i * 4 + c] = Math.max(0, Math.min(255, (px[i * 4 + c] - 255 * (1 - a)) / a));
      }
      px[i * 4 + 3] = Math.round(a * 255);
      if (a > 0.35) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) throw new Error('recorte');
    cx.putImageData(dados, 0, 0);
    const largura = x1 - x0 + 1, altura = y1 - y0 + 1;
    const recorte = document.createElement('canvas'); recorte.width = largura; recorte.height = altura;
    recorte.getContext('2d').drawImage(cv, x0, y0, largura, altura, 0, 0, largura, altura);

    // Largura das lentes (medida "lente" do cadastro): maior extensão horizontal de cada abertura.
    let lenteFrac = null;
    if (areaBuraco > n * 0.01) {
      const meio = (x0 + x1) / 2, ext = [[W, -1], [W, -1]];
      for (let i = 0; i < n; i++) if (buraco[i]) { const x = i % W, e = ext[x < meio ? 0 : 1]; if (x < e[0]) e[0] = x; if (x > e[1]) e[1] = x; }
      if (ext[0][1] > 0 && ext[1][1] > 0) lenteFrac = ((ext[0][1] - ext[0][0]) + (ext[1][1] - ext[1][0]) + 2) / 2 / (x1 - x0 + 1);
    }
    // Linha dos olhos: centro das lentes transparentes; nas de sol, ~46% da altura.
    const olhoY = areaBuraco > n * 0.01 ? Math.min(0.75, Math.max(0.25, (somaY / areaBuraco - y0) / altura)) : 0.46;
    // Cor da haste: média dos pixels opacos nas pontas da frente (onde fica a dobradiça).
    const dr = recorte.getContext('2d').getImageData(0, 0, largura, altura).data;
    let sr = 0, sg = 0, sb = 0, sn = 0, topoSoma = 0, topoN = 0;
    const faixa = Math.max(2, Math.round(largura * 0.05));
    for (let y = 0; y < altura; y++) for (let x = 0; x < largura; x++) {
      if (x >= faixa && x < largura - faixa) continue;
      const i = (y * largura + x) * 4;
      if (dr[i + 3] > 230) { sr += dr[i]; sg += dr[i + 1]; sb += dr[i + 2]; sn++; topoSoma += y; topoN++; }
    }
    const rgb = sn ? [sr / sn, sg / sn, sb / sn].map((v) => Math.round(v * 0.85)) : [40, 30, 25];
    const corHaste = (a) => 'rgba(' + rgb.join(',') + ',' + a.toFixed(3) + ')';
    const hasteY = topoN ? Math.min(0.6, Math.max(0.12, topoSoma / topoN / altura - 0.05)) : 0.3;
    return { imagem: recorte, olhoY, proporcao: altura / largura, corHaste, hasteY, lenteFrac };
  })();
  cacheArmacao.set(chave, pronto);
  pronto.catch(() => cacheArmacao.delete(chave));
  return pronto;
}

// ---------------------------------------------------------------- geometria do rosto (3D)
// Pontos na tela com profundidade (z da MediaPipe, na mesma escala do x). Distâncias em 3D
// não mudam quando a cabeça gira: é isso que mantém o tamanho certo de lado.
const L = { irisDir: 468, irisEsq: 473, cantoA: 33, cantoB: 263, testa: 10, queixo: 152, ponte: 168, orelhaA: 234, orelhaB: 454 };
const IRIS_DIAM = [[469, 471], [470, 472], [474, 476], [475, 477]];
const CANTOS_MM_MEDIO = 92; // canto externo a canto externo dos olhos, adulto médio
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const tam = (v) => Math.hypot(v.x, v.y, v.z);

function medirRosto(pts) {
  const cA = pts[L.cantoA], cB = pts[L.cantoB];
  const [ce, cd] = cA.x < cB.x ? [cA, cB] : [cB, cA];
  const eixo = sub(cd, ce);                                  // olho esquerdo → direito, na tela
  const cantos = tam(eixo);
  const iris = IRIS_DIAM.reduce((s, [a, b]) => s + tam(sub(pts[a], pts[b])), 0) / IRIS_DIAM.length;
  const giro = Math.atan2(eixo.y, eixo.x);                   // inclinação lateral (roll)
  const virada = Math.atan2(eixo.z, Math.hypot(eixo.x, eixo.y)); // >0: lado direito mais longe (yaw)
  const vert = sub(pts[L.queixo], pts[L.testa]);
  const aceno = Math.atan2(-vert.z, Math.hypot(vert.x, vert.y)); // olhar pra cima/baixo (pitch)
  const pA = pts[L.irisDir], pB = pts[L.irisEsq];
  const oA = pts[L.orelhaA], oB = pts[L.orelhaB];
  return {
    cantos, iris, giro, virada, aceno,
    centroX: pts[L.ponte].x, centroY: (pA.y + pB.y) / 2,
    orelhaEsq: oA.x < oB.x ? oA : oB, orelhaDir: oA.x < oB.x ? oB : oA,
  };
}

// Calibração: com o rosto de frente, a íris (11,7 mm) diz quantos mm tem entre os cantos dos
// olhos dessa pessoa; dali em diante a escala vem dos cantos (estável em qualquer ângulo).
class Escala {
  constructor() { this.cantosMm = CANTOS_MM_MEDIO; this.amostras = 0; }
  observar(m) {
    if (Math.abs(m.virada) > 0.26 || Math.abs(m.aceno) > 0.35 || m.iris < 4) return;
    const mm = Math.min(104, Math.max(80, (m.cantos / m.iris) * IRIS_MM));
    this.amostras = Math.min(this.amostras + 1, 60);
    this.cantosMm += (mm - this.cantosMm) / this.amostras;   // média móvel que firma com o tempo
  }
  mmPorPx(m) { return this.cantosMm / Math.max(1, m.cantos); }
}

// ---------------------------------------------------------------- desenho
// A frente da armação é um plano que gira com o rosto: faixas verticais em perspectiva
// (o lado que se afasta encolhe), altura corrigida pela inclinação, e a haste do lado que
// fica de frente para a câmera indo até a orelha. Tudo num canvas à parte; sombra no fim.
const tela2 = document.createElement('canvas');
function desenharArmacao(ctx, arm, pose) {
  const Wd = pose.largura;
  const virada = Math.max(-0.75, Math.min(0.75, pose.virada));
  const Hd = Wd * arm.proporcao * Math.max(0.72, Math.cos(pose.aceno));
  const f = 2.4 * Wd, s = Math.sin(virada), c = Math.cos(virada);
  const pad = Math.ceil(Wd * 0.15);
  const cw = Math.ceil(Wd * 1.4 + pad * 2), ch = Math.ceil(Hd * 1.6 + pad * 2);
  if (tela2.width !== cw || tela2.height !== ch) { tela2.width = cw; tela2.height = ch; }
  const t = tela2.getContext('2d');
  t.clearRect(0, 0, cw, ch);
  const N = 32, img = arm.imagem, sw = img.width / N;
  // A pupila fica ~4 mm acima do centro da lente (a armação apoia no nariz).
  const ox = cw / 2, oy = pad + Hd * arm.olhoY * 1.3, baixo = Wd * (4 / 135);
  // A frente fica ~12 mm à frente dos olhos: ao virar, ela desliza um pouco para o lado do giro.
  const desloc = -s * Wd * (12 / 135);
  const proj = (u) => { const xl = (u - 0.5) * Wd, k = f / (f + xl * s); return { x: desloc + xl * c * k, k }; };
  for (let i = 0; i < N; i++) {
    const a = proj(i / N), b = proj((i + 1) / N), km = (a.k + b.k) / 2;
    const h = Hd * km;
    t.drawImage(img, i * sw, 0, sw + 0.6, img.height, ox + a.x, oy + baixo - h * arm.olhoY, b.x - a.x + 0.6, h);
  }

  // Haste visível (rosto virado > ~10°): da dobradiça até a orelha do lado próximo.
  let haste = null;
  if (Math.abs(virada) > 0.17 && pose.orelha) {
    const ladoEsq = virada > 0;                     // lado direito longe → esquerdo perto
    const p = proj(ladoEsq ? 0.004 : 0.996);
    const hl = Hd * p.k;
    const local = { x: p.x, y: baixo - hl * arm.olhoY + hl * arm.hasteY };
    const cg = Math.cos(pose.giro), sg = Math.sin(pose.giro);
    const ini = { x: pose.x + local.x * cg - local.y * sg, y: pose.y + local.x * sg + local.y * cg };
    // Ponta: na altura da orelha, um pouco acima do ponto de contorno do rosto.
    const o = pose.orelha;
    const fim = { x: o.x, y: o.y - Wd * 0.05 };
    const comp = Math.hypot(fim.x - ini.x, fim.y - ini.y);
    if (comp > Wd * 0.06) haste = { ini, fim, opac: Math.min(1, (Math.abs(virada) - 0.17) / 0.15) };
  }

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur = Wd * 0.03;
  ctx.shadowOffsetY = Wd * 0.018;
  if (haste) {
    const { ini, fim, opac } = haste;
    const ang = Math.atan2(fim.y - ini.y, fim.x - ini.x), nx = -Math.sin(ang), ny = Math.cos(ang);
    const e0 = Wd * 0.034, e1 = Wd * 0.02;
    const g = ctx.createLinearGradient(ini.x, ini.y, fim.x, fim.y);
    g.addColorStop(0, arm.corHaste(opac));
    g.addColorStop(0.8, arm.corHaste(opac));
    g.addColorStop(1, arm.corHaste(0));             // some atrás da orelha
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(ini.x + nx * e0 / 2, ini.y + ny * e0 / 2);
    ctx.lineTo(fim.x + nx * e1 / 2, fim.y + ny * e1 / 2);
    ctx.lineTo(fim.x - nx * e1 / 2, fim.y - ny * e1 / 2);
    ctx.lineTo(ini.x - nx * e0 / 2, ini.y - ny * e0 / 2);
    ctx.closePath();
    ctx.fill();
  }
  ctx.translate(pose.x, pose.y);
  ctx.rotate(pose.giro);
  ctx.drawImage(tela2, -ox, -oy);
  ctx.restore();
}

// ---------------------------------------------------------------- interface
const ICONE = {
  fechar: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  foto: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  selfie: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 5h16v14H4z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 16l5-5 4 4 3-3 4 4" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

let aberto = null;

/**
 * opcoes: { produto: { nome, medidas, variacoes: [{ sku, cor, imagem, preco, estoque, tipo }] },
 *           sku, fmt(valor), onComprar(sku), track(nome, dados) }
 */
export function abrir(opcoes) {
  if (aberto) aberto.fechar();
  const { produto, fmt = (v) => 'R$ ' + Number(v).toFixed(2).replace('.', ','), onComprar, track = () => {} } = opcoes;
  const variacoes = (produto.variacoes || []).filter((v) => v.imagem);
  if (!variacoes.length) return;
  let atual = variacoes.find((v) => v.sku === opcoes.sku) || variacoes[0];
  const med = produto.medidas || {};
  const caixa = med.lente && med.ponte ? 2 * med.lente + med.ponte : null;
  // Frente inteira em mm. O "frontal" do cadastro quase sempre é 2 × lente + ponte (sem as
  // pontas da armação); então medimos a lente na foto e escalamos a frente toda a partir dela.
  const larguraMm = (a) => {
    if (med.frontal && (!caixa || Math.abs(med.frontal - caixa) > 2)) return med.frontal;
    if (!caixa) return null;
    const pelaLente = a && a.lenteFrac ? med.lente / a.lenteFrac : caixa * 1.1;
    return Math.min(caixa * 1.28, Math.max(caixa * 1.02, pelaLente));
  };
  const frontalMm = caixa || med.frontal || null;

  const raiz = document.createElement('div');
  raiz.className = 'provador';
  raiz.setAttribute('role', 'dialog');
  raiz.setAttribute('aria-modal', 'true');
  raiz.setAttribute('aria-label', 'Provar ' + produto.nome + ' ao vivo');
  raiz.innerHTML =
    '<div class="provador-palco">' +
      '<video playsinline muted autoplay></video><canvas></canvas>' +
      '<div class="provador-guia" aria-hidden="true"></div>' +
      '<div class="provador-status" role="status"><span class="spinner"></span><span>Preparando o provador…</span></div>' +
      '<header class="provador-topo"><div><strong>' + esc(produto.nome) + '</strong><span class="provador-cor"></span></div>' +
        '<button type="button" class="provador-fechar" aria-label="Fechar">' + ICONE.fechar + '</button></header>' +
      '<span class="provador-selo"></span>' +
    '</div>' +
    '<div class="provador-painel">' +
      (variacoes.length > 1 ? '<div class="provador-cores" role="radiogroup" aria-label="Cor">' + variacoes.map((v) =>
        '<button type="button" role="radio" data-sku="' + esc(v.sku) + '" title="' + esc(v.cor) + '"' + (v.estoque > 0 ? '' : ' class="esgotada"') + '><img src="' + esc(v.imagem) + '" alt="' + esc(v.cor) + '"></button>').join('') + '</div>' : '') +
      '<div class="provador-acoes">' +
        '<button type="button" class="btn btn-contorno provador-tirar">' + ICONE.foto + '<span>Tirar foto</span></button>' +
        '<button type="button" class="btn btn-laranja provador-comprar"></button>' +
      '</div>' +
      '<div class="provador-rodape"><span>A imagem da câmera fica só no seu aparelho: nada é gravado nem enviado.</span>' +
        '<label class="provador-upload">' + ICONE.selfie + '<span>Usar uma foto</span><input type="file" accept="image/*" hidden></label></div>' +
    '</div>';
  document.body.appendChild(raiz);
  document.documentElement.classList.add('provador-aberto');

  const video = raiz.querySelector('video');
  const canvas = raiz.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const status = raiz.querySelector('.provador-status');
  const guia = raiz.querySelector('.provador-guia');
  const selo = raiz.querySelector('.provador-selo');
  const btnComprar = raiz.querySelector('.provador-comprar');
  let stream = null, rodando = false, querFoto = false, quadro = 0, foto = null, arm = null, ultimoT = -1, semRosto = 0;
  const filtros = { x: new UmEuro(1.6, 0.03), y: new UmEuro(1.6, 0.03), w: new UmEuro(0.8, 0.004), giro: new UmEuro(1.4, 0.2), virada: new UmEuro(1.4, 0.3), aceno: new UmEuro(1.2, 0.3), ox: new UmEuro(1.6, 0.03), oy: new UmEuro(1.6, 0.03) };
  const escala = new Escala();
  let pose = null;

  const mostrarStatus = (txt, carregando) => {
    status.hidden = !txt;
    if (txt) status.innerHTML = (carregando ? '<span class="spinner"></span>' : '') + '<span>' + esc(txt) + '</span>';
  };
  const atualizarRotulos = () => {
    raiz.querySelector('.provador-cor').textContent = atual.cor || '';
    btnComprar.textContent = atual.estoque > 0 ? 'Comprar · ' + fmt(atual.preco) : 'Cor esgotada';
    btnComprar.disabled = !(atual.estoque > 0);
    raiz.querySelectorAll('.provador-cores button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.sku === atual.sku)));
    selo.textContent = caixa ? 'Tamanho real · lente ' + med.lente + ' · ponte ' + med.ponte : frontalMm ? 'Tamanho real · ' + frontalMm + ' mm de frente' : 'Tamanho aproximado';
  };
  const trocarCor = async (sku) => {
    const v = variacoes.find((x) => x.sku === sku);
    if (!v) return;
    atual = v; atualizarRotulos();
    try { arm = await prepararArmacao(v.imagem, v.tipo === 'sol'); } catch (e) { mostrarStatus('Não consegui carregar a foto dessa cor.'); }
    if (foto) desenharFoto();
  };

  // Ajuste da tela ao vídeo/foto (como object-fit: cover) e pontos já em coordenadas da tela.
  function ajustar(fonteW, fonteH) {
    const r = canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.round(r.width * dpr), chh = Math.round(r.height * dpr);
    if (canvas.width !== cw || canvas.height !== chh) { canvas.width = cw; canvas.height = chh; }
    const esc2 = Math.max(cw / fonteW, chh / fonteH);
    return { cw, ch: chh, esc: esc2, dx: (cw - fonteW * esc2) / 2, dy: (chh - fonteH * esc2) / 2 };
  }
  function pontosNaTela(lm, fonteW, fonteH, aj, espelhar) {
    return lm.map((p) => {
      const x = p.x * fonteW * aj.esc + aj.dx;
      return { x: espelhar ? aj.cw - x : x, y: p.y * fonteH * aj.esc + aj.dy, z: p.z * fonteW * aj.esc };
    });
  }
  function poseDe(pts, t, suavizar) {
    const m = medirRosto(pts);
    if (!frontalMm || !arm) return null;
    // Foto: uma medida só. Vídeo: calibra a cada quadro de frente e acumula.
    const esc = suavizar ? escala : new Escala();
    esc.observar(m);
    const largura = larguraMm(arm) / esc.mmPorPx(m);
    const f = (k, v) => (suavizar ? filtros[k].filtrar(v, t) : v);
    const virada = f('virada', m.virada);
    const orelha = virada > 0 ? m.orelhaEsq : m.orelhaDir;
    return {
      x: f('x', m.centroX), y: f('y', m.centroY), largura: f('w', largura), giro: f('giro', m.giro), virada, aceno: f('aceno', m.aceno),
      orelha: { x: f('ox', orelha.x), y: f('oy', orelha.y) },
    };
  }
  function desenharFonte(fonte, fw, fh, aj, espelhar) {
    ctx.save();
    if (espelhar) { ctx.translate(aj.cw, 0); ctx.scale(-1, 1); }
    ctx.drawImage(fonte, aj.dx, aj.dy, fw * aj.esc, fh * aj.esc);
    ctx.restore();
  }

  function laco() {
    if (!rodando) return;
    quadro = requestAnimationFrame(laco);
    if (video.readyState < 2 || !detector) return;
    const t = performance.now();
    const vw = video.videoWidth, vh = video.videoHeight;
    const aj = ajustar(vw, vh);
    desenharFonte(video, vw, vh, aj, true);
    if (video.currentTime !== ultimoT) {
      ultimoT = video.currentTime;
      let res = null;
      try { res = detector.detectForVideo(video, t); } catch (e) { res = null; }
      const lm = res && res.faceLandmarks && res.faceLandmarks[0];
      if (lm && lm.length > 477) {
        semRosto = 0;
        pose = poseDe(pontosNaTela(lm, vw, vh, aj, true), t, true);
      } else if (++semRosto > 8) { pose = null; Object.values(filtros).forEach((x) => x.zerar()); }
    }
    guia.hidden = !!pose;
    if (pose && arm) desenharArmacao(ctx, arm, pose);
  }

  async function iniciarCamera() {
    mostrarStatus('Preparando o provador…', true);
    try {
      const [s] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false }),
        carregarDetector(),
        prepararArmacao(atual.imagem, atual.tipo === 'sol').then((a) => { arm = a; }),
      ]);
      // Fechou ou escolheu "usar uma foto" enquanto a câmera abria: desliga na hora.
      if (!raiz.isConnected || querFoto) { s.getTracks().forEach((tr) => tr.stop()); return; }
      stream = s;
      video.srcObject = s;
      await video.play().catch(() => {});
      await modo('VIDEO');
      foto = null;
      mostrarStatus('');
      rodando = true;
      laco();
    } catch (e) {
      if (querFoto || !raiz.isConnected) return;
      const negado = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      const semCam = e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError' || !navigator.mediaDevices);
      mostrarStatus(negado ? 'Sem acesso à câmera. Libere a câmera para este site ou use uma foto sua.'
        : semCam ? 'Não achamos uma câmera. Use uma foto sua de frente.'
          : 'Não deu para abrir o provador aqui. Tente usar uma foto sua de frente.');
      raiz.classList.add('sem-camera');
    }
  }

  // Foto (selfie da galeria): mesmo cálculo, uma vez, sem espelhar.
  function desenharFoto() {
    if (!foto) return;
    const aj = ajustar(foto.w, foto.h);
    desenharFonte(foto.img, foto.w, foto.h, aj, false);
    const p = foto.lm ? poseDe(pontosNaTela(foto.lm, foto.w, foto.h, aj, false), 0, false) : null;
    guia.hidden = true;
    if (p && arm) desenharArmacao(ctx, arm, p);
  }
  async function usarFoto(arquivo) {
    if (!arquivo) return;
    querFoto = true;
    pararCamera();
    mostrarStatus('Lendo a foto…', true);
    try {
      const url = URL.createObjectURL(arquivo);
      const img = await carregarImagem(url);
      await carregarDetector();
      if (!arm) arm = await prepararArmacao(atual.imagem, atual.tipo === 'sol');
      await modo('IMAGE');
      const res = detector.detect(img);
      URL.revokeObjectURL(url);
      foto = { img, w: img.naturalWidth, h: img.naturalHeight, lm: res.faceLandmarks && res.faceLandmarks[0] };
      raiz.classList.remove('sem-camera');
      mostrarStatus(foto.lm ? '' : 'Não achamos um rosto nessa foto. Tente uma de frente, com o rosto inteiro.');
      desenharFoto();
      track('provador_foto_enviada', { achou_rosto: !!foto.lm });
    } catch (e) { mostrarStatus('Não deu para ler essa foto. Tente outra.'); }
  }

  function pararCamera() {
    rodando = false;
    cancelAnimationFrame(quadro);
    if (stream) stream.getTracks().forEach((tr) => tr.stop());
    stream = null;
  }
  function fechar() {
    pararCamera();
    raiz.remove();
    document.documentElement.classList.remove('provador-aberto');
    document.removeEventListener('keydown', teclado);
    window.removeEventListener('resize', aoRedimensionar);
    if (aberto && aberto.raiz === raiz) aberto = null;
    if (opcoes.devolverFoco) try { opcoes.devolverFoco.focus(); } catch (e) {}
  }
  function teclado(e) { if (e.key === 'Escape') fechar(); }
  function aoRedimensionar() { if (foto) desenharFoto(); }

  async function tirarFoto() {
    const saida = document.createElement('canvas');
    saida.width = canvas.width; saida.height = canvas.height;
    const sx = saida.getContext('2d');
    sx.drawImage(canvas, 0, 0);
    const tam = Math.round(saida.width * 0.032);
    sx.font = '600 ' + tam + 'px system-ui, sans-serif';
    sx.textAlign = 'right';
    sx.fillStyle = 'rgba(255,255,255,0.9)';
    sx.shadowColor = 'rgba(0,0,0,0.45)'; sx.shadowBlur = tam * 0.4;
    sx.fillText(produto.nome + ' · soarmacao.com.br', saida.width - tam, saida.height - tam);
    track('provador_tirou_foto', { sku: atual.sku });
    const blob = await new Promise((ok) => saida.toBlob(ok, 'image/jpeg', 0.9));
    if (!blob) return;
    const nome = 'so-armacao-' + atual.sku.toLowerCase() + '.jpg';
    const arquivo = new File([blob], nome, { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
      try { await navigator.share({ files: [arquivo], title: produto.nome }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = nome;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  raiz.querySelector('.provador-fechar').addEventListener('click', fechar);
  raiz.querySelector('.provador-tirar').addEventListener('click', tirarFoto);
  btnComprar.addEventListener('click', () => { track('provador_comprar', { sku: atual.sku }); fechar(); if (onComprar) onComprar(atual.sku); });
  raiz.querySelectorAll('.provador-cores button').forEach((b) => b.addEventListener('click', () => { trocarCor(b.dataset.sku); track('provador_trocou_cor', { sku: b.dataset.sku }); }));
  raiz.querySelector('.provador-upload input').addEventListener('change', (e) => usarFoto(e.target.files && e.target.files[0]));
  document.addEventListener('keydown', teclado);
  window.addEventListener('resize', aoRedimensionar);

  aberto = { raiz, fechar };
  atualizarRotulos();
  raiz.querySelector('.provador-fechar').focus();
  track('provador_aberto', { sku: atual.sku, tamanho_real: !!frontalMm });
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) iniciarCamera();
  else { mostrarStatus('Este navegador não abre a câmera. Use uma foto sua de frente.'); raiz.classList.add('sem-camera'); }
  return aberto;
}

export function fechar() { if (aberto) aberto.fechar(); }
