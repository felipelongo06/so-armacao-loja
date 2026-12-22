/**
 * Provador 3D: a armação como objeto 3D (three.js) preso à pose do rosto que a MediaPipe estima.
 *
 * Espaço de trabalho = rosto canônico da MediaPipe (cm; x à direita da imagem, y para cima,
 * z para a câmera). A matriz de transformação facial leva esse rosto para o espaço da câmera
 * (câmera perspectiva de 63° vertical, a mesma que a MediaPipe usa para estimar a pose), então
 * tudo o que é posicionado no rosto canônico cai certinho no rosto do vídeo.
 *
 * A armação é montada a partir da foto frontal do produto: frente em camadas (espessura real
 * de acetato), curvatura da frente, inclinação pantoscópica, hastes até as orelhas e reflexo nas lentes.
 * Uma "cabeça invisível" (malha do rosto + crânio + orelhas, só profundidade) esconde o que
 * passaria por trás da cabeça. Sombra suave da armação na pele.
 */
import * as THREE from '/vendor/three-0.170.0/three.module.min.js';
import { RoomEnvironment } from '/vendor/three-0.170.0/RoomEnvironment.js';
import { VERTICES, FACES } from '/vendor/mediapipe-1.3.0/rosto-canonico.js';

export const CANTOS_CANON_MM = 88.92;            // canto externo a canto externo, rosto canônico
const v = (i) => new THREE.Vector3(VERTICES[i * 3], VERTICES[i * 3 + 1], VERTICES[i * 3 + 2]);
const PUPILA_Y = (v(159).y + v(145).y) / 2;        // altura do centro dos olhos
const OLHOS_Z = (v(33).z + v(263).z) / 2;          // profundidade dos cantos dos olhos
const FRENTE_Z = 5.9;                               // frente da armação na ponte do nariz
const CURVA = 0.02;                                 // curvatura da frente: z = -CURVA·x²
const ESPESSURA = 0.38;                             // acetato ~4 mm
const ORELHA = new THREE.Vector3(7.9, 1.6, -4.6);   // apoio da haste, em cima da orelha

function texturaDe(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
function planoCurvo(w, h, z0) {
  const g = new THREE.PlaneGeometry(w, h, 48, 4);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, z0 - CURVA * p.getX(i) ** 2);
  g.computeVertexNormals();
  return g;
}
function sombraDe(img) {
  const c = document.createElement('canvas');
  const pad = Math.round(img.width * 0.08);
  c.width = img.width + pad * 2; c.height = img.height + pad * 2;
  const x = c.getContext('2d');
  x.filter = 'blur(' + Math.round(img.width * 0.018) + 'px) brightness(0)';
  x.drawImage(img, pad, pad);
  return { canvas: c, escala: c.width / img.width };
}

export function criarCena() {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // Sem tone mapping: a foto do produto já vem com as cores certas; o 3D não pode lavá-las.
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.toneMappingExposure = 1;

  const cena = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  cena.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(63, 4 / 3, 1, 10000);
  const ceu = new THREE.HemisphereLight(0xffffff, 0x3a3330, 1.1);
  const sol = new THREE.DirectionalLight(0xffffff, 1.3);
  sol.position.set(0.4, 1, 0.8);
  cena.add(ceu, sol);

  const rosto = new THREE.Group();
  rosto.matrixAutoUpdate = false;
  cena.add(rosto);

  // Cabeça invisível: só escreve profundidade.
  const oculto = new THREE.MeshBasicMaterial({ colorWrite: false });
  const gRosto = new THREE.BufferGeometry();
  gRosto.setAttribute('position', new THREE.BufferAttribute(VERTICES, 3));
  gRosto.setIndex(new THREE.BufferAttribute(FACES, 1));
  const malha = new THREE.Mesh(gRosto, oculto);
  malha.position.z = -0.15;
  const cranio = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), oculto);
  cranio.scale.set(7.4, 9.5, 8); cranio.position.set(0, 1.5, -3.5);
  const orelhas = [-1, 1].map((lado) => {
    const o = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), oculto);
    o.scale.set(1.0, 3.0, 1.9); o.position.set(lado * 8.6, 0.2, -5.4);
    return o;
  });
  for (const m of [malha, cranio, ...orelhas]) { m.renderOrder = -1; rosto.add(m); }

  // Âncora da armação: ponte do nariz. A escala dela é a da pessoa (tamanho real).
  const ancora = new THREE.Group();
  ancora.position.set(0, PUPILA_Y - 0.5, FRENTE_Z);
  ancora.rotation.x = 0.14;   // inclinação pantoscópica (~8°): a base da armação fica mais perto do rosto
  rosto.add(ancora);
  let oculos = null, hastes = [], dadosHaste = null, paredes = [];
  const tom = new THREE.Color(1, 1, 1);   // luz do ambiente aplicada às cores da foto

  function limpar() {
    if (!oculos) return;
    oculos.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { for (const k of ['map', 'alphaMap']) if (o.material[k]) o.material[k].dispose(); o.material.dispose(); } });
    ancora.remove(oculos);
    oculos = null; hastes = []; paredes = [];
  }

  /** arm: saída de prepararArmacao; larguraMm: frente inteira; hasteMm: comprimento da haste. */
  function montar(arm, larguraMm, hasteMm) {
    limpar();
    oculos = new THREE.Group();
    const W = larguraMm / 10, H = W * arm.proporcao;
    // A pupila fica ~1 mm acima do centro da lente.
    const yc = -0.1 - H / 2 + arm.olhoY * H;
    // Pré-multiplicada: sem isso o branco dos pixels transparentes vaza nas miniaturas (mipmaps)
    // e a armação preta fica cinza quando aparece pequena na tela.
    const mapa = texturaDe(arm.imagem);
    mapa.premultiplyAlpha = true;

    // Paredes (espessura): cor sólida média da armação, recortada pelo mesmo contorno.
    const alfa = document.createElement('canvas');
    alfa.width = arm.imagem.width; alfa.height = arm.imagem.height;
    const ax = alfa.getContext('2d');
    ax.drawImage(arm.imagem, 0, 0);
    const ad = ax.getImageData(0, 0, alfa.width, alfa.height);
    let sr = 0, sg = 0, sb = 0, sn = 0;
    for (let i = 0; i < ad.data.length; i += 4) {
      const a = ad.data[i + 3];
      if (a > 200) { sr += ad.data[i]; sg += ad.data[i + 1]; sb += ad.data[i + 2]; sn++; }
      // Paredes só onde a armação é sólida (cristal fica sem parede: é transparente).
      ad.data[i] = ad.data[i + 1] = ad.data[i + 2] = a > 215 ? 255 : 0; ad.data[i + 3] = 255;
    }
    ax.putImageData(ad, 0, 0);
    const mapaAlfa = new THREE.CanvasTexture(alfa);
    const corParede = sn ? new THREE.Color().setRGB(sr / sn / 255, sg / sn / 255, sb / sn / 255, THREE.SRGBColorSpace).multiplyScalar(0.45) : new THREE.Color(0.1, 0.1, 0.1);

    // Frente: a cor exata da foto (sem reiluminar), com a transparência medida no recorte.
    const frente = new THREE.Mesh(planoCurvo(W, H, 0), new THREE.MeshBasicMaterial({ map: mapa, color: tom, transparent: true, premultipliedAlpha: true, side: THREE.DoubleSide, depthWrite: true }));
    frente.position.y = yc; frente.renderOrder = 1;
    oculos.add(frente);
    // Sem camada de verniz: o brilho de estúdio já está na foto; reflexo extra deixava o preto cinza.
    // Espessura: camadas sólidas atrás da frente.
    const matParede = new THREE.MeshLambertMaterial({ alphaMap: mapaAlfa, alphaTest: 0.5, color: corParede, side: THREE.DoubleSide });
    paredes.push(matParede);
    const camadas = 12;
    for (let i = 1; i < camadas; i++) {
      const m = new THREE.Mesh(planoCurvo(W, H, -ESPESSURA * (i / (camadas - 1))), matParede);
      m.position.y = yc;
      oculos.add(m);
    }

    if (arm.lentes) {
      const lente = new THREE.Mesh(planoCurvo(W, H, -ESPESSURA * 0.5), new THREE.MeshPhysicalMaterial({
        color: 0x000000, roughness: 0.04, metalness: 0, envMapIntensity: 0.55, alphaMap: texturaDe(arm.lentes),
        // Soma só o reflexo à imagem, sem tocar no alfa (canvas pré-multiplicado: brilho puro).
        transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
        blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
        depthWrite: false, side: THREE.DoubleSide,
      }));
      lente.position.y = yc;
      lente.renderOrder = 2;
      oculos.add(lente);
    }

    const s = sombraDe(arm.imagem);
    const sombra = new THREE.Mesh(planoCurvo(W * s.escala, H * s.escala, -0.7), new THREE.MeshBasicMaterial({
      map: texturaDe(s.canvas), transparent: true, opacity: 0.18, depthWrite: false, color: 0x000000,
    }));
    sombra.position.y = yc - 0.35;
    sombra.renderOrder = 1;
    oculos.add(sombra);

    // Hastes: segmento reto da dobradiça até em cima da orelha + ponta curvada atrás dela.
    const corte = document.createElement('canvas');
    corte.width = 64; corte.height = 8;
    corte.getContext('2d').drawImage(arm.imagem, 0, arm.imagem.height * arm.hasteY, arm.imagem.width * 0.05, arm.imagem.height * 0.08, 0, 0, 64, 8);
    const mapaHaste = texturaDe(corte);
    mapaHaste.wrapS = THREE.RepeatWrapping; mapaHaste.repeat.set(4, 1);
    const matHaste = new THREE.MeshPhysicalMaterial({ map: mapaHaste, roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.1, envMapIntensity: 0.5 });
    const yDob = yc + H / 2 - arm.hasteY * H;
    for (const lado of [-1, 1]) {
      const g1 = new THREE.BoxGeometry(0.26, 0.5, 1); g1.translate(0, 0, -0.5);
      const pos = g1.attributes.position;
      for (let i = 0; i < pos.count; i++) if (pos.getZ(i) < -0.5) pos.setY(i, pos.getY(i) * 0.7);
      const g2 = new THREE.BoxGeometry(0.26, 0.34, 1); g2.translate(0, 0, -0.5);
      const raiz = new THREE.Group();
      const reto = new THREE.Mesh(g1, matHaste);
      const curva = new THREE.Group();
      const ponta = new THREE.Mesh(g2, matHaste);
      ponta.rotation.x = -0.75;
      curva.add(ponta); raiz.add(reto, curva); oculos.add(raiz);
      const xDob = lado * (W / 2 - 0.12);
      hastes.push({ lado, raiz, reto, curva, ponta, dob: new THREE.Vector3(xDob, yDob, -CURVA * xDob * xDob - ESPESSURA * 0.6) });
    }
    dadosHaste = { total: (hasteMm || 140) / 10 };
    ancora.add(oculos);
  }

  const tmp = new THREE.Vector3(), frenteZ = new THREE.Vector3(0, 0, -1);
  const invAncora = ancora.quaternion.clone().invert();
  function ajustarHastes(escala) {
    for (const h of hastes) {
      // Alvo (rosto) para o espaço da armação: desfaz âncora e escala.
      tmp.set(h.lado * ORELHA.x, ORELHA.y, ORELHA.z).sub(ancora.position).applyQuaternion(invAncora).divideScalar(escala);
      const dir = tmp.clone().sub(h.dob);
      const comp = dir.length();
      h.raiz.position.copy(h.dob);
      h.raiz.quaternion.setFromUnitVectors(frenteZ, dir.normalize());
      h.reto.scale.z = comp;
      h.curva.position.set(0, 0, -comp);
      h.ponta.scale.z = Math.max(1, dadosHaste.total - comp);
    }
  }

  function luz({ r, g, b, lum }) {
    const cor = new THREE.Color(r / 255, g / 255, b / 255);
    const m = Math.max(cor.r, cor.g, cor.b, 1e-3);
    cor.multiplyScalar(1 / m).lerp(new THREE.Color(1, 1, 1), 0.55);
    const brilho = Math.min(1.05, Math.max(0.5, 0.45 + lum));
    ceu.color.copy(cor).multiplyScalar(brilho); sol.color.copy(cor).multiplyScalar(brilho);
    tom.copy(cor).multiplyScalar(brilho);
  }

  /** matriz: 16 números (coluna maior) da MediaPipe; escala: rosto canônico / rosto da pessoa. */
  function desenhar(matriz, escala, w, h) {
    if (canvas.width !== w || canvas.height !== h) renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    if (matriz && oculos) {
      rosto.visible = true;
      rosto.matrix.fromArray(matriz);
      rosto.matrixWorldNeedsUpdate = true;
      // Perspectiva: a MediaPipe supõe uma câmera de 63° e põe o rosto perto dela; a frente da
      // armação (uns 3 cm à frente dos olhos) sairia ampliada além do real — ainda mais em fotos
      // de longe/teleobjetiva. Desfaz essa ampliação e deixa a de uma selfie a ~45 cm (≈ 6%).
      const s = Math.hypot(matriz[0], matriz[1], matriz[2]) || 1, Z = Math.abs(matriz[14]) || 50;
      const dz = (FRENTE_Z - OLHOS_Z) * s * escala;
      const perto = Math.min(1, Math.max(0.7, (Z - dz) / Z)) * 1.06;
      ancora.scale.setScalar(escala * perto);
      ajustarHastes(escala * perto);
    } else rosto.visible = false;
    renderer.render(cena, camera);
    return canvas;
  }

  return { montar, desenhar, luz, canvas, descartar: () => { limpar(); renderer.dispose(); } };
}
