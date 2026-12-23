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
      runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true,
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

function casco(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cruz = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const baixo = [], cima = [];
  for (const p of pts) { while (baixo.length >= 2 && cruz(baixo[baixo.length - 2], baixo[baixo.length - 1], p) <= 0) baixo.pop(); baixo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (cima.length >= 2 && cruz(cima[cima.length - 2], cima[cima.length - 1], p) <= 0) cima.pop(); cima.push(p); }
  return baixo.slice(0, -1).concat(cima.slice(0, -1));
}
// Distância (chanfro 3-4) de cada pixel até o fundo de fora.
function distanciaAteFora(fora, W, H) {
  const d = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) d[i] = fora[i] ? 0 : 1e9;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; let v = d[i];
    if (x > 0) v = Math.min(v, d[i - 1] + 1);
    if (y > 0) { v = Math.min(v, d[i - W] + 1); if (x > 0) v = Math.min(v, d[i - W - 1] + 1.4); if (x < W - 1) v = Math.min(v, d[i - W + 1] + 1.4); }
    d[i] = v;
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x; let v = d[i];
    if (x < W - 1) v = Math.min(v, d[i + 1] + 1);
    if (y < H - 1) { v = Math.min(v, d[i + W] + 1); if (x < W - 1) v = Math.min(v, d[i + W + 1] + 1.4); if (x > 0) v = Math.min(v, d[i + W - 1] + 1.4); }
    d[i] = v;
  }
  return d;
}
function limparLentes(buraco, fora, W, H) {
  const col = new Int32Array(W);
  let minX = W, maxX = -1;
  for (let i = 0; i < W * H; i++) if (buraco[i]) { const x = i % W; col[x]++; if (x < minX) minX = x; if (x > maxX) maxX = x; }
  if (maxX < 0) return buraco;
  // Ponte: coluna com menos abertura perto do meio separa as duas lentes.
  let corte = (minX + maxX) >> 1, menor = Infinity;
  for (let x = Math.round(minX + (maxX - minX) * 0.35); x <= Math.round(minX + (maxX - minX) * 0.65); x++) if (col[x] < menor) { menor = col[x]; corte = x; }
  const dist = distanciaAteFora(fora, W, H);
  // Espessura do aro: distância típica até o fundo nos pixels de armação colados na lente.
  const borda = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (buraco[i] || fora[i]) continue;
    if (buraco[i - 1] || buraco[i + 1] || buraco[i - W] || buraco[i + W]) borda.push(dist[i]);
  }
  if (!borda.length) return buraco;
  borda.sort((a, b) => a - b);
  const aro = borda[borda.length >> 1] * 1.2 + 1;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const cx = c.getContext('2d');
  cx.fillStyle = '#fff';
  for (const [a, b] of [[0, corte], [corte, W]]) {
    const pts = [];
    for (let y = 0; y < H; y++) {
      let e = -1, f = -1;
      for (let x = a; x < b; x++) if (buraco[y * W + x]) { if (e < 0) e = x; f = x; }
      if (e >= 0) pts.push([e, y], [f + 1, y + 1]);
    }
    if (pts.length < 6) continue;
    const h = casco(pts);
    // Engorda o contorno: as hastes encostadas no aro puxam a abertura para dentro.
    cx.beginPath(); h.forEach(([x, y], i) => (i ? cx.lineTo(x, y) : cx.moveTo(x, y))); cx.closePath(); cx.fill();
    cx.lineWidth = aro * 1.4; cx.lineJoin = 'round'; cx.strokeStyle = '#fff'; cx.stroke();
  }
  const dd = cx.getImageData(0, 0, W, H).data, out = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = buraco[i] || (dd[i * 4 + 3] > 127 && !fora[i] && dist[i] > aro) ? 1 : 0;
  return out;
}

async function prepararArmacao(url, sol, metal) {
  const chave = url + '|' + (sol ? 's' : 'g') + (metal ? 'm' : '');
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

    // 1b) Sombra cinza do estúdio encostada no fundo (embaixo da armação): também é fundo.
    {
      const cinza = (i) => { const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], mn = Math.min(r, g, b); return mn >= (metal ? 214 : 180) && Math.max(r, g, b) - mn <= 16; };
      ini = 0; fimF = 0;
      for (let i = 0; i < n; i++) if (fora[i]) fila[fimF++] = i;
      while (ini < fimF) {
        const i = fila[ini++], x = i % W, y = (i / W) | 0;
        for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
          if (j >= 0 && !fora[j] && cinza(j)) { fora[j] = 1; fila[fimF++] = j; }
        }
      }
    }

    // 1c) Óculos de sol: o degradê clareia até quase branco embaixo. Dentro do contorno de cada
    //     lente nada é fundo; a opacidade vem da cor (vai sumindo suave, como a lente real).
    const lenteSol = new Uint8Array(n);
    if (sol) {
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const cc = c.getContext('2d'); cc.fillStyle = '#fff';
      for (const [a, b] of [[0, W >> 1], [W >> 1, W]]) {
        const pts = [];
        for (let y = 0; y < H; y++) {
          let e = -1, f = -1;
          for (let x = a; x < b; x++) if (!fora[y * W + x]) { if (e < 0) e = x; f = x; }
          if (e >= 0 && f - e > 2) pts.push([e, y], [f + 1, y + 1]);
        }
        if (pts.length < 6) continue;
        const h = casco(pts);
        cc.beginPath(); h.forEach(([x, y], i) => (i ? cc.lineTo(x, y) : cc.moveTo(x, y))); cc.closePath(); cc.fill();
      }
      const d = cc.getImageData(0, 0, W, H).data;
      const casca = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (d[i * 4 + 3] > 127) { fora[i] = 0; casca[i] = 1; }
      // Lente = faixa de cor contínua linha a linha. Em cada linha, a cor da lente é a mediana do
      // miolo da metade (as hastes vistas através dela são minoria); subindo e descendo a partir
      // do centro, a cor só pode mudar devagar (degradê) — quando salta, chegou no aro.
      const visto = new Uint8Array(n);
      const TOL = 26;
      const difCor = (i, c) => Math.max(Math.abs(px[i * 4] - c[0]), Math.abs(px[i * 4 + 1] - c[1]), Math.abs(px[i * 4 + 2] - c[2]));
      for (const [a, b] of [[0, W >> 1], [W >> 1, W]]) {
        let e = b, f = a, t = H, u = -1;
        for (let y = 0; y < H; y++) for (let x = a; x < b; x++) if (casca[y * W + x]) { if (x < e) e = x; if (x > f) f = x; if (y < t) t = y; if (y > u) u = y; }
        if (u < 0) continue;
        const m0 = Math.round(e + (f - e) * 0.3), m1 = Math.round(e + (f - e) * 0.7);
        const corLinha = (y) => {
          const r = [], g = [], bb = [];
          for (let x = m0; x <= m1; x++) { const i = y * W + x; if (!casca[i]) continue; r.push(px[i * 4]); g.push(px[i * 4 + 1]); bb.push(px[i * 4 + 2]); }
          if (r.length < 6) return null;
          const med = (v) => v.sort((p, q) => p - q)[v.length >> 1];
          return [med(r), med(g), med(bb)];
        };
        const cy = Math.round((t + u) / 2);
        const cores = new Array(H).fill(null);
        cores[cy] = corLinha(cy);
        if (!cores[cy]) continue;
        for (const passo of [-1, 1]) {
          let ant = cores[cy];
          for (let y = cy + passo; y >= t && y <= u; y += passo) {
            const c = corLinha(y);
            if (!c || Math.max(Math.abs(c[0] - ant[0]), Math.abs(c[1] - ant[1]), Math.abs(c[2] - ant[2])) > 10) break;
            // a maioria do miolo precisa ser dessa cor (senão é o aro)
            let ok = 0, tot = 0;
            for (let x = m0; x <= m1; x++) { const i = y * W + x; if (!casca[i]) continue; tot++; if (difCor(i, c) <= TOL) ok++; }
            if (ok < tot * 0.6) break;
            cores[y] = c; ant = c;
          }
        }
        // componente ligada ao centro, só com pixels da cor da sua linha
        ini = 0; fimF = 0;
        const s0 = cy * W + Math.round((e + f) / 2);
        let semente = -1;
        for (let dx = 0; dx < (f - e) / 2 && semente < 0; dx++) for (const sx of [s0 + dx, s0 - dx]) if (casca[sx] && difCor(sx, cores[cy]) <= TOL) { semente = sx; break; }
        if (semente < 0) continue;
        visto[semente] = 1; fila[fimF++] = semente;
        while (ini < fimF) {
          const i = fila[ini++], x = i % W, y = (i / W) | 0;
          for (const j of [x > a ? i - 1 : -1, x < b - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
            if (j < 0 || visto[j] || !casca[j]) continue;
            const cj = cores[(j / W) | 0];
            if (!cj || difCor(j, cj) > TOL) continue;
            visto[j] = 1; fila[fimF++] = j;
          }
        }
        // preenche cada linha de ponta a ponta (engole as hastes vistas através da lente)
        for (let y = t; y <= u; y++) {
          let p0 = -1, p1 = -1;
          for (let x = a; x < b; x++) if (visto[y * W + x]) { if (p0 < 0) p0 = x; p1 = x; }
          if (p0 >= 0) for (let x = p0; x <= p1; x++) lenteSol[y * W + x] = 1;
        }
      }
      // Hastes pretas vistas através da lente: troca pela cor da lente naquela altura (o degradê
      // é vertical). A mediana de cada linha vem dos pixels de lente (cinza, nem preto nem branco).
      const margem = Math.round(W * 0.05);
      for (const [a, b] of [[margem, (W >> 1) - 4], [(W >> 1) + 4, W - margem]]) {
        for (let y = 0; y < H; y++) {
          const amostras = [];
          for (let x = a; x < b; x++) {
            const i = y * W + x; if (visto[i] && lenteSol[i]) amostras.push(i);
          }
          if (amostras.length < 8) continue;
          amostras.sort((i, j) => Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]) - Math.min(px[j * 4], px[j * 4 + 1], px[j * 4 + 2]));
          // Mediana da linha = cor da lente nessa altura (as hastes ocupam a minoria dos pixels).
          const ref = amostras[amostras.length >> 1];
          // Só o que a lente "pulou" (haste atrás dela) recebe a cor da lente.
          for (let x = a; x < b; x++) {
            const i = y * W + x;
            if (lenteSol[i] && !visto[i]) for (let c = 0; c < 3; c++) px[i * 4 + c] = px[ref * 4 + c];
          }
        }
      }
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
      // A borda biselada da lente aparece como um anel cinza-claro: cresce a abertura por ele.
      for (let passo = 0; passo < (metal ? 0 : 8); passo++) {
        const novo = buraco.slice();
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
          const i = y * W + x;
          if (buraco[i] || fora[i]) continue;
          if (!(buraco[i - 1] || buraco[i + 1] || buraco[i - W] || buraco[i + W])) continue;
          const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], mn = Math.min(r, g, b), mx = Math.max(r, g, b);
          if (mn >= 150 && mx - mn <= 14) novo[i] = 1;
        }
        buraco = novo;
      }
      // Hastes vistas através da lente: o que está dentro do contorno convexo de cada lente e
      // mais longe da borda de fora que a espessura do aro não é armação.
      buraco = limparLentes(buraco, fora, W, H);
      for (let i = 0; i < n; i++) if (buraco[i]) { areaBuraco++; somaY += (i / W) | 0; }
    }

    // 3) Alfa com borda suave (desfoque 3×3 da máscara) e recorte justo.
    const alfa = new Float32Array(n);
    // Opacidade pela distância ao branco do fundo (fundo conhecido): acetato e metal ficam
    // sólidos; cristal e degradê de lente ficam translúcidos, como são.
    for (let i = 0; i < n; i++) {
      if (fora[i] || buraco[i]) { alfa[i] = 0; continue; }
      const mn = Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
      // Lente de sol: deixa passar um pouco de luz (vê-se o olho, escurecido); o resto é sólido.
      // Lente de sol: na vida real os olhos aparecem através dela (categoria 2–3).
      const ganho = lenteSol[i] ? 1.0 : 3.2;
      alfa[i] = Math.min(lenteSol[i] ? 0.7 : 1, ((255 - mn) / 255) * ganho);
    }
    // Ilhas soltas (texto "100% nylon" na lente, poeira): some tudo que não encosta na armação.
    {
      const rot = new Int32Array(n).fill(-1), tamanhos = [], somas = [], larguras = [];
      for (let i0 = 0; i0 < n; i0++) {
        if (alfa[i0] < 0.04 || rot[i0] >= 0) continue;
        const id = tamanhos.length; let qt = 0, soma = 0, xa = W, xb = 0;
        ini = 0; fimF = 0; fila[fimF++] = i0; rot[i0] = id;
        while (ini < fimF) {
          const i = fila[ini++], x = i % W, y = (i / W) | 0; qt++; soma += alfa[i]; if (x < xa) xa = x; if (x > xb) xb = x;
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
            const j = yy * W + xx;
            if (rot[j] < 0 && alfa[j] >= 0.04) { rot[j] = id; fila[fimF++] = j; }
          }
        }
        tamanhos.push(qt); somas.push(soma); larguras.push(xb - xa + 1);
      }
      const maior = Math.max(0, ...tamanhos);
      // Só ilhas pequenas, escuras e curtas (texto impresso); pedaços de aro (compridos) ficam.
      for (let i = 0; i < n; i++) { const k = rot[i]; if (k >= 0 && tamanhos[k] < maior * 0.04 && somas[k] / tamanhos[k] > 0.55 && larguras[k] < W * 0.2) alfa[i] = 0; }
    }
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
      if (a > 0.12) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) throw new Error('recorte');
    cx.putImageData(dados, 0, 0);
    const largura = x1 - x0 + 1, altura = y1 - y0 + 1;
    const recorte = document.createElement('canvas'); recorte.width = largura; recorte.height = altura;
    recorte.getContext('2d').drawImage(cv, x0, y0, largura, altura, 0, 0, largura, altura);
    // Máscara das lentes (para o reflexo no 3D), no mesmo recorte.
    let lentes = null;
    if (areaBuraco > n * 0.01) {
      lentes = document.createElement('canvas'); lentes.width = largura; lentes.height = altura;
      const lx = lentes.getContext('2d'), ld = lx.createImageData(largura, altura);
      for (let y = 0; y < altura; y++) for (let x = 0; x < largura; x++) {
        const i = (y + y0) * W + (x + x0), o = (y * largura + x) * 4;
        ld.data[o] = ld.data[o + 1] = ld.data[o + 2] = 255; ld.data[o + 3] = buraco[i] ? 255 : 0;
      }
      lx.putImageData(ld, 0, 0);
    }

    // Régua da foto: da borda de fora de uma lente à borda de fora da outra = 2 × lente + ponte
    // (sistema boxing, o mesmo do cadastro). Vale para lente transparente e para lente de sol.
    let lenteFrac = null, caixaFrac = null;
    const mascaraLente = areaBuraco > n * 0.01 ? buraco : sol ? lenteSol : null;
    if (mascaraLente) {
      const meio = (x0 + x1) / 2, ext = [[W, -1], [W, -1]];
      for (let i = 0; i < n; i++) if (mascaraLente[i]) { const x = i % W, e = ext[x < meio ? 0 : 1]; if (x < e[0]) e[0] = x; if (x > e[1]) e[1] = x; }
      if (ext[0][1] > 0 && ext[1][1] > 0) {
        lenteFrac = ((ext[0][1] - ext[0][0]) + (ext[1][1] - ext[1][0]) + 2) / 2 / (x1 - x0 + 1);
        caixaFrac = (ext[1][1] - ext[0][0] + 1) / (x1 - x0 + 1);
      }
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
    return { imagem: recorte, lentes, olhoY, proporcao: altura / largura, corHaste, hasteY, lenteFrac, caixaFrac };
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
    cantos, iris, giro, virada, aceno, dp: tam(sub(pts[L.irisDir], pts[L.irisEsq])),
    centroX: pts[L.ponte].x, centroY: (pA.y + pB.y) / 2,
    orelhaEsq: oA.x < oB.x ? oA : oB, orelhaDir: oA.x < oB.x ? oB : oA,
  };
}

// Calibração: com o rosto de frente, a íris (11,7 mm) diz quantos mm tem entre os cantos dos
// olhos dessa pessoa; dali em diante a escala vem dos cantos (estável em qualquer ângulo).
// A régua do rosto é a DP (distância entre as pupilas): vem da câmera (íris de 11,7 mm) ou,
// melhor, da receita do cliente. Os cantos dos olhos servem para manter a escala em qualquer
// ângulo (a razão cantos/DP é da pessoa e não muda quando a cabeça gira).
const DP_MEDIA_MM = 63;
class Escala {
  constructor(dpFixa) { this.dpMm = dpFixa || DP_MEDIA_MM; this.fixa = !!dpFixa; this.amostras = 0; this.razao = CANTOS_MM_MEDIO / DP_MEDIA_MM; this.nr = 0; }
  observar(m) {
    if (m.dp > 1 && Math.abs(m.virada) < 0.35) {
      this.nr = Math.min(this.nr + 1, 90);
      this.razao += (Math.min(1.75, Math.max(1.2, m.cantos / m.dp)) - this.razao) / this.nr;
    }
    if (this.fixa || Math.abs(m.virada) > 0.26 || Math.abs(m.aceno) > 0.35 || m.iris < 4) return;
    const mm = Math.min(74, Math.max(52, (m.dp / m.iris) * IRIS_MM));
    this.amostras = Math.min(this.amostras + 1, 60);
    this.dpMm += (mm - this.dpMm) / this.amostras;   // média móvel que firma com o tempo
  }
  fixar(dp) { if (dp) { this.dpMm = dp; this.fixa = true; } else { this.fixa = false; this.amostras = 0; } }
  get cantosMm() { return this.dpMm * this.razao; }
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
  const metal = /metal/i.test(produto.material || '');
  const caixa = med.lente && med.ponte ? 2 * med.lente + med.ponte : null;
  // Frente inteira em mm. O "frontal" do cadastro é 2 × lente + ponte (sem as pontas da
  // armação). Na foto, medimos a caixa das duas lentes e escalamos a frente toda a partir dela;
  // a abertura visível fica ~0,75 mm por lado dentro do canal onde a lente encaixa.
  const larguraMm = (a) => {
    if (med.frontal && (!caixa || Math.abs(med.frontal - caixa) > 2)) return med.frontal;
    // Sem lente/ponte no cadastro: frente típica (sol um pouco maior). O selo diz "Tamanho aproximado".
    if (!caixa) return atual && atual.tipo === 'sol' ? 142 : 136;
    const estimada = a && a.caixaFrac ? (caixa - 1.5) / a.caixaFrac : a && a.lenteFrac ? (med.lente - 0.75) / a.lenteFrac : caixa * 1.1;
    // Trava física: a frente inteira fica entre 2 e 26 mm além da caixa das lentes.
    return Math.min(caixa + 26, Math.max(caixa + 2, estimada));
  };
  const frontalMm = caixa || med.frontal || null; // só a medida do cadastro (tamanho real)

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
      '<div class="provador-dp"><label>Sua DP <input type="number" inputmode="decimal" min="50" max="80" step="0.5" aria-describedby="provador-dp-info"> mm</label>' +
        '<span id="provador-dp-info">medindo pela câmera… tem receita? digite a DP dela</span></div>' +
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
  // Pose: matriz 4×4 do rosto suavizada elemento a elemento (rotação e translação em cm).
  const filtros = Array.from({ length: 16 }, (_, i) => (i >= 12 ? new UmEuro(1.2, 0.05) : new UmEuro(1.2, 0.6)));
  let dpSalva = null;
  try { dpSalva = parseFloat(localStorage.getItem('sa_dp')) || null; } catch (e) {}
  const escala = new Escala(dpSalva);
  let pose = null, cena = null, montadoPara = null, ultimaLuz = 0;
  // Medição de uso (sem imagem nem medida do rosto): tempo com a aba na frente, cores/modelos
  // provados e se o rosto chegou a ser encontrado.
  const uso = { desde: performance.now(), ms: 0, provados: new Set([atual.sku]), rosto: false, fechado: false };
  const contarTempo = () => { if (uso.desde != null) { uso.ms += performance.now() - uso.desde; uso.desde = null; } };
  const aoVisibilidade = () => { if (document.hidden) contarTempo(); else if (uso.desde == null && !uso.fechado) uso.desde = performance.now(); };
  document.addEventListener('visibilitychange', aoVisibilidade);
  const carregarCena = () => (cena ? Promise.resolve(cena) : import('/provador-3d.js' + new URL(import.meta.url).search).then((m) => { if (!cena) { cena = m.criarCena(); cena.CANTOS = m.CANTOS_CANON_MM; } return cena; }));
  const amostra = document.createElement('canvas'); amostra.width = 16; amostra.height = 12;
  const amostraCtx = amostra.getContext('2d', { willReadFrequently: true });
  // Luz do ambiente: cor e brilho médios do centro da imagem (onde está o rosto).
  function medirLuz(fonte, fw, fh) {
    amostraCtx.drawImage(fonte, fw * 0.3, fh * 0.2, fw * 0.4, fh * 0.6, 0, 0, 16, 12);
    const d = amostraCtx.getImageData(0, 0, 16, 12).data;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4; r /= n; g /= n; b /= n;
    cena.luz({ r, g, b, lum: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 });
  }

  const mostrarStatus = (txt, carregando) => {
    status.hidden = !txt;
    if (txt) status.innerHTML = (carregando ? '<span class="spinner"></span>' : '') + '<span>' + esc(txt) + '</span>';
  };
  const atualizarRotulos = () => {
    raiz.querySelector('.provador-cor').textContent = atual.cor || '';
    btnComprar.textContent = atual.estoque > 0 ? 'Comprar · ' + fmt(atual.preco) : 'Cor esgotada';
    btnComprar.disabled = !(atual.estoque > 0);
    raiz.querySelectorAll('.provador-cores button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.sku === atual.sku)));
    const frenteMm = arm && caixa ? Math.round(larguraMm(arm)) : null;
    selo.textContent = caixa ? 'Tamanho real · ' + (frenteMm ? 'frente ' + frenteMm + ' mm · ' : '') + 'lente ' + med.lente + ' · ponte ' + med.ponte : 'Tamanho aproximado';
  };
  const trocarCor = async (sku) => {
    const v = variacoes.find((x) => x.sku === sku);
    if (!v) return;
    atual = v; atualizarRotulos();
    try { arm = await prepararArmacao(v.imagem, v.tipo === 'sol', metal); atualizarRotulos(); } catch (e) { mostrarStatus('Não consegui carregar a foto dessa cor.'); }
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
  // Pose do rosto: matriz da MediaPipe + escala de tamanho real (rosto canônico ÷ rosto da pessoa).
  function poseDe(res, fw, fh, t, suavizar) {
    const lm = res && res.faceLandmarks && res.faceLandmarks[0];
    const mt = res && res.facialTransformationMatrixes && res.facialTransformationMatrixes[0];
    if (!lm || lm.length < 478 || !mt || !cena) return null;
    const m = medirRosto(lm.map((p) => ({ x: p.x * fw, y: p.y * fh, z: p.z * fw })));
    // Foto: uma medida só. Vídeo: calibra a cada quadro de frente e acumula.
    const esc = suavizar ? escala : new Escala(escala.fixa ? escala.dpMm : null);
    esc.observar(m);
    const matriz = suavizar ? Array.from(mt.data, (v, i) => filtros[i].filtrar(v, t)) : Array.from(mt.data);
    return { matriz, escala: cena.CANTOS / esc.cantosMm };
  }
  function desenharOculos(fw, fh, aj, espelhar) {
    if (!pose || !arm || !cena) return;
    if (montadoPara !== arm) { cena.montar(arm, larguraMm(arm), med.haste); montadoPara = arm; }
    const k = Math.min(1.5, aj.esc);
    const c3 = cena.desenhar(pose.matriz, pose.escala, Math.round(fw * k), Math.round(fh * k));
    // Leve desfoque: a câmera nunca é tão nítida quanto um render.
    ctx.filter = 'blur(' + (0.35 * aj.esc).toFixed(2) + 'px)';
    desenharFonte(c3, fw, fh, aj, espelhar);
    ctx.filter = 'none';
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
      const nova = poseDe(res, vw, vh, t, true);
      if (nova) { semRosto = 0; pose = nova; uso.rosto = true; }
      else if (++semRosto > 8) { pose = null; filtros.forEach((x) => x.zerar()); }
      if (cena && t - ultimaLuz > 500) { ultimaLuz = t; medirLuz(video, vw, vh); }
    }
    guia.hidden = !!pose;
    desenharOculos(vw, vh, aj, true);
  }

  async function iniciarCamera() {
    mostrarStatus('Preparando o provador…', true);
    try {
      const [s] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false }),
        carregarDetector(),
        carregarCena(),
        prepararArmacao(atual.imagem, atual.tipo === 'sol', metal).then((a) => { arm = a; atualizarRotulos(); }),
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
    pose = poseDe(foto.res, foto.w, foto.h, 0, false);
    guia.hidden = true;
    medirLuz(foto.img, foto.w, foto.h);
    desenharOculos(foto.w, foto.h, aj, false);
  }
  async function usarFoto(arquivo) {
    if (!arquivo) return;
    querFoto = true;
    pararCamera();
    mostrarStatus('Lendo a foto…', true);
    try {
      const url = URL.createObjectURL(arquivo);
      const img = await carregarImagem(url);
      await Promise.all([carregarDetector(), carregarCena()]);
      if (!arm) arm = await prepararArmacao(atual.imagem, atual.tipo === 'sol', metal);
      await modo('IMAGE');
      const res = detector.detect(img);
      URL.revokeObjectURL(url);
      foto = { img, w: img.naturalWidth, h: img.naturalHeight, res, lm: res.faceLandmarks && res.faceLandmarks[0] };
      raiz.classList.remove('sem-camera');
      mostrarStatus(foto.lm ? '' : 'Não achamos um rosto nessa foto. Tente uma de frente, com o rosto inteiro.');
      desenharFoto();
      if (foto.lm) uso.rosto = true;
      track('provador_foto_enviada', { achou_rosto: !!foto.lm });
    } catch (e) { mostrarStatus('Não deu para ler essa foto. Tente outra.'); }
  }

  function pararCamera() {
    rodando = false;
    cancelAnimationFrame(quadro);
    if (stream) stream.getTracks().forEach((tr) => tr.stop());
    stream = null;
  }
  function fechar(saida) {
    if (!uso.fechado) {
      uso.fechado = true; contarTempo();
      document.removeEventListener('visibilitychange', aoVisibilidade);
      const segundos = Math.min(1800, Math.round(uso.ms / 1000));
      track('provador_fechado', { sku: atual.sku, segundos, provados: uso.provados.size, rosto: uso.rosto, saida: typeof saida === 'string' ? saida : 'fechar' });
      if (saida !== 'comprar' && uso.rosto && segundos >= 8) setTimeout(() => pesquisaUtil(track), 400);
    }
    pararCamera();
    if (cena) { cena.descartar(); cena = null; }
    clearInterval(relogioDp);
    raiz.remove();
    document.documentElement.classList.remove('provador-aberto');
    document.removeEventListener('keydown', teclado);
    window.removeEventListener('resize', aoRedimensionar);
    if (aberto && aberto.raiz === raiz) aberto = null;
    if (opcoes.devolverFoco) try { opcoes.devolverFoco.focus(); } catch (e) {}
  }
  function teclado(e) { if (e.key === 'Escape') fechar('esc'); }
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

  const campoDp = raiz.querySelector('.provador-dp input');
  const infoDp = raiz.querySelector('#provador-dp-info');
  const mostrarDp = () => {
    if (escala.fixa) { infoDp.textContent = 'da sua receita: o tamanho fica exato'; if (document.activeElement !== campoDp) campoDp.value = escala.dpMm; }
    else if (escala.amostras > 5) { infoDp.textContent = 'medida pela câmera (±2 mm) · tem receita? digite a DP dela'; if (document.activeElement !== campoDp) campoDp.value = Math.round(escala.dpMm); }
  };
  campoDp.addEventListener('change', () => {
    const v = parseFloat(String(campoDp.value).replace(',', '.'));
    if (v >= 50 && v <= 80) { escala.fixar(v); try { localStorage.setItem('sa_dp', String(v)); } catch (e) {} track('provador_dp_receita', { dp: v }); }
    else { escala.fixar(null); campoDp.value = ''; try { localStorage.removeItem('sa_dp'); } catch (e) {} infoDp.textContent = 'medindo pela câmera…'; }
    if (foto) desenharFoto();
    mostrarDp();
  });
  const relogioDp = setInterval(mostrarDp, 600);
  mostrarDp();
  raiz.querySelector('.provador-fechar').addEventListener('click', () => fechar('fechar'));
  raiz.querySelector('.provador-tirar').addEventListener('click', tirarFoto);
  btnComprar.addEventListener('click', () => { track('provador_comprar', { sku: atual.sku }); fechar('comprar'); if (onComprar) onComprar(atual.sku); });
  raiz.querySelectorAll('.provador-cores button').forEach((b) => b.addEventListener('click', () => { trocarCor(b.dataset.sku); uso.provados.add(b.dataset.sku); track('provador_trocou_cor', { sku: b.dataset.sku }); }));
  raiz.querySelector('.provador-upload input').addEventListener('change', (e) => usarFoto(e.target.files && e.target.files[0]));
  document.addEventListener('keydown', teclado);
  window.addEventListener('resize', aoRedimensionar);

  aberto = { raiz, fechar };
  atualizarRotulos();
  raiz.querySelector('.provador-fechar').focus();
  track('provador_aberto', { sku: atual.sku, origem: opcoes.origem || '', tamanho_real: !!frontalMm, camera: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) });
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) iniciarCamera();
  else { mostrarStatus('Este navegador não abre a câmera. Use uma foto sua de frente.'); raiz.classList.add('sem-camera'); }
  return aberto;
}

export function fechar() { if (aberto) aberto.fechar('fechar'); }

// ---------------------------------------------------------------- pesquisa "foi útil?"
// Uma vez por aparelho, depois de usar o provador de verdade (rosto encontrado, 8 s+).
// Cartão discreto no canto; some sozinho em 25 s. Nada pessoal: só sim / não.
const CHAVE_PESQUISA = 'sa_provador_pesquisa';
function pesquisaUtil(track) {
  try { if (localStorage.getItem(CHAVE_PESQUISA)) return; localStorage.setItem(CHAVE_PESQUISA, String(Date.now())); } catch (e) { return; }
  if (document.querySelector('.provador-pesquisa')) return;
  const el = document.createElement('div');
  el.className = 'provador-pesquisa';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-labelledby', 'provador-pesquisa-titulo');
  el.innerHTML = '<button type="button" class="provador-pesquisa-fechar" aria-label="Fechar sem responder">×</button>' +
    '<p id="provador-pesquisa-titulo">O provador virtual te ajudou a escolher?</p>' +
    '<div class="provador-pesquisa-opcoes"><button type="button" data-r="sim">👍 Ajudou</button><button type="button" data-r="nao">👎 Não ajudou</button></div>';
  let feito = false;
  const sair = (resposta) => {
    if (feito) return; feito = true;
    clearTimeout(relogio);
    if (resposta) {
      track('provador_pesquisa', { resposta });
      el.innerHTML = '<p>Obrigado! 💚</p>';
      setTimeout(() => el.remove(), 1600);
    } else { track('provador_pesquisa_fechada', {}); el.remove(); }
  };
  el.querySelector('.provador-pesquisa-fechar').addEventListener('click', () => sair(null));
  el.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => sair(b.dataset.r)));
  const relogio = setTimeout(() => sair(null), 25000);
  document.body.appendChild(el);
  track('provador_pesquisa_vista', {});
  requestAnimationFrame(() => el.classList.add('aberto'));
}
