/**
 * GET /, /modelos, /ajuda, /p/:codigo, páginas institucionais e /llms.txt
 * (rewrites no vercel.json apontam pra cá).
 *
 * A loja é uma SPA: sem isto, quem não roda JavaScript (GPTBot, ClaudeBot,
 * PerplexityBot e o primeiro passe do Google) recebe só "Carregando…".
 * Aqui o servidor monta o mesmo app.html (a casca da SPA) já com título, description,
 * canonical, og:*, dados estruturados (JSON-LD) e o conteúdo da página dentro
 * do <main id="app" data-ssr>. No navegador o app.js assume a página como
 * sempre (sem mostrar o "Carregando" por cima desse conteúdo).
 *
 * Modelo que não está no catálogo (desativado ou endereço inventado) responde
 * 404 com noindex. Se o catálogo estiver fora do ar, devolve o app.html puro
 * com 200: a loja abre como antes e nada quebra.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../conteudo.js';

const SITE = 'https://soarmacao.com.br';
const CATALOGO = process.env.CATALOGO_URL || 'https://api.soarmacao.com.br/api/catalogo';
const CACHE_MS = 2 * 60 * 1000;
const FOTOS_VERSAO = '2'; // igual ao app.js
const RE_FOTO_CDN = /^(.*\/so-armacao-fotos(?:@[^/]+)?\/[^/]+?)\.(jpe?g|png|webp)$/i;
const TIPOS = { grau: 'De grau', sol: 'De sol', 'grau-e-sol': 'Grau ou sol' };
const C = globalThis.SA_CONTEUDO;

// Troca e envio em dados estruturados: as mesmas regras das páginas Trocas e
// devoluções e Entrega (7 dias de arrependimento, devolução grátis, reembolso
// integral; até 3 dias úteis na Grande SP e até 5 no resto do Brasil).
// Frete: um OfferShippingDetails por região, com o valor da tabela fixa do
// checkout (regras.frete_regioes do /api/catalogo — fonte única, nada digitado
// aqui). O Melhor Envio cobra igual ou menos; Entrega Full e frete grátis ficam de fora.
const POLITICA_TROCA = {
  '@type': 'MerchantReturnPolicy',
  applicableCountry: 'BR',
  returnPolicyCountry: 'BR',
  returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
  merchantReturnDays: 7,
  returnMethod: 'https://schema.org/ReturnByMail',
  returnFees: 'https://schema.org/FreeReturn',
  refundType: 'https://schema.org/FullRefund',
  merchantReturnLink: `${SITE}/trocas-e-devolucoes`,
};
const PRAZO_ENVIO = {
  '@type': 'ShippingDeliveryTime',
  handlingTime: { '@type': 'QuantitativeValue', minValue: 0, maxValue: 1, unitCode: 'DAY' },
  // Até 5 dias úteis no total (preparo + transporte); a Grande SP chega antes (até 3),
  // mas o estado de SP inteiro está numa região só, então vale o teto de 5.
  transitTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 4, unitCode: 'DAY' },
};
const envio = (cat) => {
  const regioes = (cat?.regras?.frete_regioes || []).filter((z) => z?.ufs?.length && Number(z.centavos) > 0);
  if (!regioes.length) return { '@type': 'OfferShippingDetails', shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'BR' }, deliveryTime: PRAZO_ENVIO };
  return regioes.map((z) => ({
    '@type': 'OfferShippingDetails',
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'BR', addressRegion: z.ufs },
    shippingRate: { '@type': 'MonetaryAmount', value: Number((z.centavos / 100).toFixed(2)), currency: 'BRL' },
    deliveryTime: PRAZO_ENVIO,
  }));
};
const ldLista = (produtos) => ({
  '@context': 'https://schema.org', '@type': 'ItemList', numberOfItems: produtos.length,
  itemListElement: produtos.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: SITE + urlProduto(p), name: p.nome })),
});
const ldPerguntas = (pares) => ({ '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: pares.map(([q, r]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: C.semLinks(r) } })) });
const ldFaq = (l2) => ({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: C.faq(l2).map(([q, r]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: r } })),
});

let BASE = null;
// Versão nos scripts e no CSS (?v=<commit>): o robô do Google guarda JS em cache por
// semanas, ignorando o Cache-Control; sem versão ele renderizava com um app.js antigo
// (que punha um 2º Product no JSON-LD sem hasMerchantReturnPolicy).
const VERSAO = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 8) || String(Date.now().toString(36));
function base() {
  if (!BASE) {
    BASE = readFileSync(join(process.cwd(), 'app.html'), 'utf8')
      .replace(/(src|href)="\/(boot\.js|conteudo\.js|medida\.js|app\.js|styles\.css)"/g, `$1="/$2?v=${VERSAO}"`);
  }
  return BASE;
}

let cache = { ts: 0, dados: null };
async function catalogo() {
  if (cache.dados && Date.now() - cache.ts < CACHE_MS) return cache.dados;
  try {
    // Chave por minuto: evita a cópia velha que o CDN da região guarda (stale-while-revalidate de 1 dia).
    const url = `${CATALOGO}${CATALOGO.includes('?') ? '&' : '?'}m=${Math.floor(Date.now() / 60_000)}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    if (!r.ok) throw new Error(`catalogo ${r.status}`);
    cache = { ts: Date.now(), dados: await r.json() };
  } catch (e) {
    if (!cache.dados) throw e;
    console.error('[pagina] catálogo falhou, usando o guardado:', e.message);
  }
  return cache.dados;
}

// --- utilidades (mesmas regras do app.js) ---------------------------------
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const fmt = (v) => brl.format(Number(v) || 0).replace(/ /g, ' ');
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const foto = (url) => (url && RE_FOTO_CDN.test(url) && !url.includes('?') ? `${url}?v=${FOTOS_VERSAO}` : url);
const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function textoPuro(html) {
  return String(html || '')
    .replace(/<\s*(br|\/p|\/li|\/div)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n ? String.fromCodePoint(n) : m; }
      return ENTIDADES[e.toLowerCase()] || m;
    });
}
function limparDescricao(texto) {
  return textoPuro(texto)
    .replace(/compre com nota fiscal,?\s*garantia de 1 ano( contra defeito de fabricação)?\s*e\s*troca em até 30 dias\.?/gi, 'Compre com nota fiscal e troca grátis em até 7 dias úteis.')
    .replace(/,?\s*garantia de 1 ano( contra defeito de fabricação)?/gi, '')
    .replace(/,?\s*(e\s*)?troca (grátis )?em até 30 dias/gi, '')
    .replace(/\s{2,}/g, ' ').replace(/\s+([.,])/g, '$1').trim();
}
const resumo = (t, n = 155) => (t.length <= n ? t : t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…');
const urlProduto = (p) => String(p.url || `/p/${encodeURIComponent(p.codigo)}/`).split('?')[0];
const variacoesOrdenadas = (p) => (p.variacoes || []).slice().sort((a, b) => (a.ordem || 0) - (b.ordem || 0));
const vende = (v) => v.estoque > 0 && v.preco > 0;
// % de desconto da loja em todos os óculos (já incluído em `preco`; `preco_de` é o de tabela).
const pctLoja = (cat) => Number(cat?.regras?.desconto_pct ?? 30) || 0;
function precoMinimo(cat) {
  let min = null;
  for (const p of cat.produtos || []) for (const v of p.variacoes || []) if (vende(v) && (min == null || v.preco < min)) min = v.preco;
  return min ?? 48.23;
}

// Mesma busca do app.js (produtoPorRota): código, slug, endereço de SEO, SKU de uma cor
// ou, se o nome mudou depois que o link circulou, o código no fim do endereço.
function acharProduto(cat, codigo) {
  const c = String(codigo || '').toUpperCase().replace(/\/+$/, '');
  const s = slug(c).toUpperCase();
  const lista = cat.produtos || [];
  for (const p of lista) {
    const seg = String(p.url || '').split('/')[2];
    if ([String(p.codigo).toUpperCase(), String(p.slug || '').toUpperCase(), String(seg || '').toUpperCase()].some((k) => k && (k === c || k === s))) return { produto: p, variacao: null };
  }
  for (const p of lista) for (const v of p.variacoes || []) if (String(v.sku).toUpperCase() === c) return { produto: p, variacao: v };
  for (const p of lista) {
    const cod = slug(p.codigo).toUpperCase();
    if (cod && s.slice(-(cod.length + 1)) === '-' + cod) return { produto: p, variacao: null };
  }
  return null;
}

// Endereço com o código antigo do fornecedor (/p/...-ll307/, /p/LL307-PRETO/): pergunta ao
// backend o código próprio (SA…). Só pra endereço que não bateu com nenhum produto.
async function codigoNovo(codigo) {
  const c = String(codigo || '').replace(/\/+$/, '');
  if (!c || c.length > 200) return null;
  try {
    const r = await fetch(`${CATALOGO}?antigo=${encodeURIComponent(c)}`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    const d = await r.json();
    return typeof d?.codigo === 'string' && /^[A-Z0-9][A-Z0-9-]{0,63}$/.test(d.codigo) ? d.codigo : null;
  } catch { return null; }
}

function migalhas(itens) {
  return '<nav class="migalhas" aria-label="Você está em">' +
    itens.map(([nome, url]) => (url ? `<a href="${h(url)}" data-link>${h(nome)}</a>` : `<span>${h(nome)}</span>`)).join(' › ') + '</nav>';
}
function ldMigalhas(itens) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: itens.map(([nome, url], i) => ({ '@type': 'ListItem', position: i + 1, name: nome, ...(url ? { item: SITE + url } : {}) })),
  };
}
function listaModelos(produtos) {
  return '<ul class="ssr-lista">' + produtos.map((p) => {
    const vs = variacoesOrdenadas(p);
    const v = vs.find(vende) || vs[0] || {};
    const partes = [p.formato, TIPOS[p.tipo], p.material, p.genero].filter(Boolean).join(' · ');
    return `<li><a href="${h(urlProduto(p))}" data-link>${h(p.nome)}</a> <span>${h(partes)} · ${p.estoque_total > 0 ? h(fmt(v.preco || p.preco)) + ' no Pix' : 'esgotado'}</span></li>`;
  }).join('') + '</ul>';
}
function faqHtml(l2) {
  return '<div class="faq">' + C.faq(l2).map(([p, r]) => `<details><summary>${h(p)}</summary><p>${h(r)}</p></details>`).join('') + '</div>';
}

// Endereço antigo ou alternativo de produto (/p/FL5534/, /p/FL5534-PRETO/, slug com
// maiúscula…): devolve o endereço oficial pra um 301 de verdade. Antes respondia 200 e
// só a canonical / o JavaScript levavam ao endereço novo. null = já é o oficial ou não existe.
// `comBarra` = o endereço pedido terminava em "/" (vercel.json manda barra=1). Sem a barra,
// até o endereço oficial leva 301 para a versão com barra: uma URL só por produto.
function enderecoOficial(cat, codigo, cor, comBarra = true) {
  const achado = acharProduto(cat, codigo);
  if (!achado) return null;
  const oficial = urlProduto(achado.produto);
  const pedido = `/p/${String(codigo || '').replace(/\/+$/, '')}/`;
  if (pedido === oficial && comBarra) return null;
  // Link por SKU leva à cor daquele SKU; senão mantém a ?cor= que veio.
  if (achado.variacao?.url) return achado.variacao.url;
  const corOk = cor && /^[a-z0-9-]{1,60}$/.test(cor) ? cor : null;
  return corOk ? `${oficial}?cor=${corOk}` : oficial;
}

// --- páginas -------------------------------------------------------------
function paginaProduto(cat, codigo, cor) {
  const achado = acharProduto(cat, codigo);
  if (!achado) {
    return {
      status: 404, titulo: 'Modelo não encontrado — Só Armação', descricao: 'Esse modelo não está mais disponível na Só Armação.', caminho: `/p/${codigo}/`, noindex: true,
      corpo: '<div class="container institucional"><h1 class="display">Não achamos esse modelo.</h1><p>Ele pode ter saído de linha. <a href="/modelos" data-link>Ver todos os modelos →</a></p></div>',
    };
  }
  const p = achado.produto;
  const l2 = pctLoja(cat);
  const vs = variacoesOrdenadas(p);
  const v = achado.variacao || vs.find((x) => cor && (x.cor_slug || slug(x.cor)) === cor) || vs.find((x) => x.estoque > 0) || vs[0] || {};
  const url = urlProduto(p);
  // Descrição nunca vazia (Search Console: "description" obrigatório no Product).
  const desc = limparDescricao(p.descricao) || C.descricaoReserva(p, achado.variacao || {});
  const med = p.medidas || {};
  const sol = v.tipo === 'sol';
  const imagens = [...new Set([v.imagem, ...(v.imagens || []), p.imagem].filter(Boolean))].slice(0, 5).map(foto);
  const trilha = [['Início', '/'], ['Modelos', '/modelos'], ...(p.formato ? [[p.formato, `/modelos?formato=${slug(p.formato)}`]] : []), [p.nome, null]];
  const linhasMedidas = [
    med.lente && ['Largura da lente', `${med.lente} mm`],
    med.ponte && ['Ponte', `${med.ponte} mm`],
    med.haste && ['Haste', `${med.haste} mm`],
    med.frontal && ['Largura frontal', `${med.frontal} mm`],
    p.peso_gramas && ['Peso', `${p.peso_gramas} g`],
    ['Tipo', sol ? 'Óculos de sol' : 'Armação para óculos de grau (vem sem lentes)'],
    p.material && ['Material', p.material],
    p.genero && ['Gênero', p.genero],
    p.formato && ['Formato', p.formato],
  ].filter(Boolean);
  const avisoLentes = sol
    ? 'Vem com lentes de sol, sem grau. Precisa de grau? Leve à ótica da sua preferência com a sua receita e peça para colocarem as lentes do seu grau.'
    : 'Vendemos só a armação: ela vem sem lentes de grau. Quando chegar, leve à ótica da sua preferência com a sua receita (ou faça lá o exame de vista) e peça para colocarem as lentes de grau.';
  const relacionados = (cat.produtos || []).filter((x) => x.codigo !== p.codigo && x.formato === p.formato && x.estoque_total > 0).slice(0, 4);
  const ficha = C.fichaModelo(p, v);
  const nota = p.avaliacao && p.avaliacao.total > 0 && p.avaliacao.media ? p.avaliacao : null;

  const corpo = '<div class="container">' + migalhas(trilha) +
    '<div class="produto">' +
      (imagens.length ? `<figure class="ssr-foto"><img src="${h(imagens[0])}" alt="${h(p.nome + (v.cor ? ' ' + v.cor : ''))}" width="800" height="800"></figure>` : '') +
      '<div class="produto-info">' +
        `<div><span class="card-linha">${h([p.formato || 'Armação', TIPOS[v.tipo || p.tipo], p.marca].filter(Boolean).join(' · '))}</span><h1 class="display">${C.h1Produto(p, v)}</h1></div>` +
        (nota ? `<p class="aval-resumo">Nota ${h(String(Number(nota.media).toFixed(1)).replace('.', ','))} de 5, em ${nota.total} avaliaç${nota.total === 1 ? 'ão' : 'ões'} de compra verificada</p>` : '') +
        `<div class="preco-bloco">${v.preco_de > v.preco ? `<s>${h(fmt(v.preco_de))}</s> ` : ''}<span class="valor">${h(fmt(v.preco))} <small>no Pix</small></span>` +
          (l2 ? `<span class="segunda">${l2}% OFF em todos os óculos, em qualquer quantidade</span>` : '') + `<span class="parcelas">ou no cartão em até 6x</span></div>` +
        (vs.length ? `<div class="cores"><span class="rotulo">${vs.length > 1 ? `${vs.length} cores` : 'Cor'}:</span><ul>` +
          vs.map((x) => `<li><a href="${h(x.url || url)}" data-link>${h(x.cor)}</a>${x.tipo === 'sol' ? ' (sol)' : ''}${x.estoque > 0 ? '' : ' — esgotada'}</li>`).join('') + '</ul></div>' : '') +
        `<p class="aviso-lentes" role="note">${h(avisoLentes)} <a href="/como-comprar" data-link>Como funciona</a></p>` +
        '<ul class="garantias"><li>Nota fiscal em todo pedido</li><li>Troca grátis em até 7 dias úteis (arrependimento)</li><li>Depois, troca só por defeito de fabricação, conforme o Código de Defesa do Consumidor</li><li>Pix aprovado na hora · cartão em até 6x</li></ul>' +
        '<div><h2 class="bloco-titulo">Medidas</h2><table class="medidas"><tbody>' +
          linhasMedidas.map(([k, val]) => `<tr><th>${h(k)}</th><td>${h(val)}</td></tr>`).join('') +
          `<tr><th>Código</th><td>${h(v.sku)}</td></tr></tbody></table></div>` +
        (desc ? `<div><h2 class="bloco-titulo">Sobre o modelo</h2><p class="descricao">${h(desc)}</p></div>` : '') +
        C.fichaHtml(ficha) +
      '</div>' +
    '</div>' +
    C.faqModeloHtml(ficha) +
    (relacionados.length ? '<section class="secao"><h2 class="display">Combina com</h2>' + listaModelos(relacionados) + '</section>' : '') +
    '</div>';

  const ENVIO = envio(cat);
  const propriedades = linhasMedidas.filter(([k]) => /lente|ponte|haste|frontal/i.test(k))
    .map(([k, val]) => ({ '@type': 'PropertyValue', name: k, value: parseFloat(val), unitCode: 'MMT' }));
  propriedades.push(...propriedadesTecnicas(p, desc, sol));
  const variante = (x) => ({
    '@type': 'Product',
    name: `${p.nome}${x.cor ? ' ' + x.cor : ''}`,
    sku: x.sku,
    color: x.cor,
    description: desc,
    brand: { '@type': 'Brand', name: p.marca || 'Só Armação' },
    image: [...new Set([x.imagem, ...(x.imagens || [])].filter(Boolean))].slice(0, 5).map(foto),
    offers: {
      '@type': 'Offer',
      url: SITE + (x.url || url),
      priceCurrency: 'BRL',
      price: Number(x.preco).toFixed(2),
      // Preço de tabela riscado (o desconto da loja já está em `price`).
      ...(x.preco_de > x.preco ? { priceSpecification: { '@type': 'UnitPriceSpecification', priceType: 'https://schema.org/StrikethroughPrice', price: Number(x.preco_de).toFixed(2), priceCurrency: 'BRL' } } : {}),
      availability: x.estoque > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@type': 'Organization', name: 'Só Armação' },
      shippingDetails: ENVIO,
      hasMerchantReturnPolicy: POLITICA_TROCA,
    },
  });
  const ld = [
    {
      '@context': 'https://schema.org',
      '@type': 'ProductGroup',
      name: p.nome,
      productGroupID: p.codigo,
      url: SITE + url,
      description: desc,
      brand: { '@type': 'Brand', name: p.marca || 'Só Armação' },
      image: imagens,
      ...(p.material ? { material: p.material } : {}),
      ...(p.peso_gramas ? { weight: { '@type': 'QuantitativeValue', value: p.peso_gramas, unitCode: 'GRM' } } : {}),
      ...(propriedades.length ? { additionalProperty: propriedades } : {}),
      ...(GENERO_SCHEMA[p.genero] ? { audience: { '@type': 'PeopleAudience', suggestedGender: GENERO_SCHEMA[p.genero] } } : {}),
      ...(nota ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: Number(nota.media).toFixed(1), reviewCount: nota.total, bestRating: 5, worstRating: 1 } } : {}),
      variesBy: 'https://schema.org/color',
      hasVariant: vs.map(variante),
    },
    { '@context': 'https://schema.org', ...ldMigalhas(trilha) },
    ldPerguntas(ficha.faq),
  ];
  return {
    status: 200,
    titulo: C.tituloProduto(p, v, fmt(v.preco)),
    descricao: resumo(desc),
    caminho: url, imagem: imagens[0], ogType: 'product', ld, corpo,
  };
}

// Dados técnicos que saem das medidas cadastradas e do próprio texto do produto
// (nada inventado): notação boxing, DBC, faixa de DP e proteção UV quando a descrição diz.
const GENERO_SCHEMA = { Feminino: 'female', Masculino: 'male', Unissex: 'unisex' };
const temUv400 = (desc) => /\bUV\s?-?400\b/i.test(desc || '');
function propriedadesTecnicas(p, desc, sol) {
  const opt = C.opticaDe(p.medidas);
  const out = [];
  if (opt) {
    out.push({ '@type': 'PropertyValue', name: 'Medida no sistema boxing (ISO 8624)', value: opt.caixa });
    out.push({ '@type': 'PropertyValue', name: 'Distância entre centros (DBC)', value: opt.dbc, unitCode: 'MMT' });
    if (!sol) out.push({ '@type': 'PropertyValue', name: 'Distância pupilar (DP) de referência', minValue: opt.dpMin, maxValue: opt.dpMax, unitCode: 'MMT' });
  }
  if (sol && temUv400(desc)) out.push({ '@type': 'PropertyValue', name: 'Proteção UV', value: 'UV400' });
  return out;
}

// /llms-full.txt: o catálogo inteiro em Markdown, com a ficha técnica de cada modelo
// (o /llms.txt fica curto, como o padrão pede, e aponta pra cá).
function llmsFullTxt(cat) {
  const l2 = pctLoja(cat);
  const produtos = (cat.produtos || []).filter((p) => p.estoque_total > 0);
  const bloco = (p) => {
    const vs = variacoesOrdenadas(p).filter(vende);
    const v = vs[0] || {};
    const sol = (v.tipo || p.tipo) === 'sol';
    const med = p.medidas || {};
    const tam = C.tamanhoDe(med);
    const opt = C.opticaDe(med);
    const desc = limparDescricao(p.descricao) || C.descricaoReserva(p, v);
    const ficha = C.fichaModelo(p, v);
    const linhas = [
      `### ${p.nome} (${p.codigo})`,
      '',
      `${SITE}${urlProduto(p)}`,
      '',
      `- Tipo: ${sol ? 'óculos de sol (lentes solares, sem grau)' : 'armação para óculos de grau, vendida sem lentes'}`,
      p.formato && `- Formato: ${p.formato}`,
      p.genero && `- Gênero: ${p.genero}`,
      p.material && `- Material/acabamento (cadastro): ${p.material}`,
      med.lente && `- Medidas: lente ${med.lente} mm, ponte ${med.ponte} mm${med.haste ? `, haste ${med.haste} mm` : ''}${med.frontal ? `, largura frontal ${med.frontal} mm` : ''}`,
      !med.lente && '- Medidas: ainda não cadastradas',
      opt && `- Sistema boxing (ISO 8624): ${opt.caixa}; distância entre centros (DBC) ${opt.dbc} mm`,
      opt && !sol && `- DP de referência: ${opt.dpMin} a ${opt.dpMax} mm (até 3 mm de descentração por lado)`,
      tam && `- Tamanho: ${tam.sigla} (${tam.nome}), ${tam.frontal} mm de frente${tam.estimado ? ' (estimado: 2 × lente + ponte)' : ''}`,
      p.peso_gramas && `- Peso: ${p.peso_gramas} g`,
      sol && temUv400(desc) && '- Proteção UV: UV400',
      `- Preço: ${fmt(v.preco || p.preco)} no Pix${v.preco_de > v.preco ? ` (de ${fmt(v.preco_de)}; ${l2}% OFF da loja)` : ''}, ou no cartão em até 6x`,
      vs.length && `- Cores em estoque: ${vs.map((x) => x.cor).join('; ')}`,
      '',
      desc,
      '',
      ...ficha.faq.map(([q, r]) => `**${q}** ${C.semLinks(r)}`),
      '',
    ];
    return linhas.filter((x) => x !== false && x != null && x !== 0 && x !== '0').join('\n');
  };
  return [
    '# Só Armação: catálogo técnico completo',
    '',
    `> Ficha técnica de todos os modelos em estoque (${produtos.length}), gerada do catálogo ao vivo. Versão curta: ${SITE}/llms.txt`,
    '',
    '## Como ler as medidas',
    '',
    '- Medidas no sistema boxing (ISO 8624), o padrão gravado na haste: largura da lente □ ponte, seguida do comprimento da haste. Ex.: 53□18 145.',
    '- DBC (distância entre centros) = largura da lente + ponte. A ótica compara a DBC com a distância pupilar (DP) do cliente: a diferença, dividida por dois, é a descentração de cada lente. Até cerca de 3 mm por lado costuma ser tranquilo mesmo em grau alto.',
    '- Tamanho pela largura frontal: P até 120 mm, M de 121 a 128 mm, G a partir de 129 mm.',
    '- Armações de grau vêm sem lentes: o cliente leva à ótica da preferência dele, com a receita, para colocar as lentes. A loja não vende lentes de grau nem faz exame de vista.',
    `- Preços já com ${l2}% de desconto da loja; frete por região, prazo de até 3 dias úteis na Grande SP e até 5 no resto do Brasil; troca grátis em até 7 dias úteis.`,
    '',
    '## Modelos',
    '',
    ...produtos.map(bloco),
  ].join('\n');
}

// /feeds/google.xml: feed de produtos no padrão do Google Merchant Center (RSS 2.0 + g:).
// Uma linha por cor em estoque, agrupada pelo modelo (item_group_id). O mesmo arquivo serve
// de base pro feed do ChatGPT quando a OpenAI abrir o Brasil (hoje só EUA, Canadá e México).
const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
function feedGoogle(cat) {
  const regioes = (cat?.regras?.frete_regioes || []).filter((z) => z?.ufs?.length && Number(z.centavos) > 0);
  const itens = [];
  for (const p of cat.produtos || []) {
    const med = p.medidas || {};
    const opt = C.opticaDe(med);
    for (const v of variacoesOrdenadas(p).filter(vende)) {
      const sol = (v.tipo || p.tipo) === 'sol';
      const desc = limparDescricao(p.descricao) || C.descricaoReserva(p, v);
      const imgs = [...new Set([v.imagem, ...(v.imagens || [])].filter(Boolean))].map(foto);
      const detalhes = [
        med.lente && ['Medidas', 'Largura da lente', `${med.lente} mm`],
        med.ponte && ['Medidas', 'Ponte', `${med.ponte} mm`],
        med.haste && ['Medidas', 'Haste', `${med.haste} mm`],
        med.frontal && ['Medidas', 'Largura frontal', `${med.frontal} mm`],
        opt && ['Medidas', 'Sistema boxing (ISO 8624)', opt.caixa],
        opt && ['Medidas', 'Distância entre centros (DBC)', `${opt.dbc} mm`],
        p.peso_gramas && ['Geral', 'Peso', `${p.peso_gramas} g`],
        p.formato && ['Geral', 'Formato', p.formato],
        sol && temUv400(desc) && ['Lentes', 'Proteção UV', 'UV400'],
        ['Geral', 'Vem com', sol ? 'Lentes de sol, sem grau' : 'Só a armação, sem lentes de grau'],
      ].filter(Boolean);
      itens.push([
        '<item>',
        `<g:id>${xml(v.sku)}</g:id>`,
        `<g:item_group_id>${xml(p.codigo)}</g:item_group_id>`,
        `<g:title>${xml(`${p.nome}${v.cor ? ' ' + v.cor : ''}`.slice(0, 150))}</g:title>`,
        `<g:description>${xml(desc.slice(0, 5000))}</g:description>`,
        `<g:link>${xml(SITE + (v.url || urlProduto(p)))}</g:link>`,
        imgs[0] ? `<g:image_link>${xml(imgs[0])}</g:image_link>` : '',
        ...imgs.slice(1, 10).map((u) => `<g:additional_image_link>${xml(u)}</g:additional_image_link>`),
        '<g:availability>in_stock</g:availability>',
        '<g:condition>new</g:condition>',
        `<g:price>${Number(v.preco_de > v.preco ? v.preco_de : v.preco).toFixed(2)} BRL</g:price>`,
        v.preco_de > v.preco ? `<g:sale_price>${Number(v.preco).toFixed(2)} BRL</g:sale_price>` : '',
        `<g:brand>${xml(p.marca || 'Só Armação')}</g:brand>`,
        `<g:mpn>${xml(v.sku)}</g:mpn>`,
        '<g:identifier_exists>no</g:identifier_exists>',
        `<g:product_type>${xml(['Óculos', sol ? 'Óculos de sol' : 'Armações de grau', p.formato].filter(Boolean).join(' > '))}</g:product_type>`,
        v.cor ? `<g:color>${xml(v.cor.slice(0, 100))}</g:color>` : '',
        GENERO_SCHEMA[p.genero] ? `<g:gender>${GENERO_SCHEMA[p.genero]}</g:gender>` : '',
        '<g:age_group>adult</g:age_group>',
        p.material && p.material !== 'Cristal' ? `<g:material>${xml(p.material)}</g:material>` : '',
        p.peso_gramas ? `<g:product_weight>${p.peso_gramas} g</g:product_weight>` : '',
        ...detalhes.map(([sec, nome, val]) => `<g:product_detail><g:section_name>${xml(sec)}</g:section_name><g:attribute_name>${xml(nome)}</g:attribute_name><g:attribute_value>${xml(val)}</g:attribute_value></g:product_detail>`),
        ...regioes.flatMap((z) => z.ufs.map((uf) => `<g:shipping><g:country>BR</g:country><g:region>${uf}</g:region><g:service>Padrão</g:service><g:price>${(z.centavos / 100).toFixed(2)} BRL</g:price><g:min_handling_time>0</g:min_handling_time><g:max_handling_time>1</g:max_handling_time><g:min_transit_time>1</g:min_transit_time><g:max_transit_time>4</g:max_transit_time></g:shipping>`)),
        '</item>',
      ].filter(Boolean).join(''));
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>Só Armação</title><link>${SITE}/</link><description>Armações de óculos de grau e óculos de sol</description>\n${itens.join('\n')}\n</channel></rss>\n`;
}

// --- kits prontos (/kits/:kit/:slug): lista em cat.regras.kit.fixos, foto em /kit-fotos/ ---
const KITS_NOMES = { '2-oculos-de-sol': ['Kit 2 óculos de sol', '2 óculos de sol'], '2-armacoes-de-grau': ['Kit 2 armações de grau', '2 armações de grau'], 'grau-e-sol': ['Kit 1 armação de grau + 1 óculos de sol', '1 de grau + 1 de sol'] };
function nomeModeloKit(nome) {
  const p = String(nome || '').split(' ');
  let k = 0;
  while (k < p.length - 1 && /^(óculos|oculos|de|sol)$/i.test(p[k])) k++;
  return p[k] === 'Monte' && p[k + 1] === 'Carlo' ? 'Monte Carlo' : p[k];
}
function paginaKitPronto(cat, tipoKit, chave) {
  const k = cat?.regras?.kit;
  const f = (k?.fixos || []).find((x) => x.kit === tipoKit && x.slug === chave);
  const itens = f ? f.skus.map((s) => acharProduto(cat, s)) : [];
  if (!f || !KITS_NOMES[tipoKit] || itens.some((a) => !a?.variacao)) return null;
  const preco = Number(k.preco) || 127.9;
  const soma = Math.round(itens.reduce((t, a) => t + Number(a.variacao.preco || 0), 0) * 100) / 100;
  const estoque = Math.min(...itens.map((a) => Number(a.variacao.estoque) || 0));
  const nome = itens.map((a) => nomeModeloKit(a.produto.nome)).join(' + ');
  const [tipoNome, curto] = KITS_NOMES[tipoKit];
  const caminho = `/kits/${tipoKit}/${f.slug}`;
  const imagem = `${SITE}/kit-fotos/${f.id.toLowerCase()}.jpg`;
  const temGrau = itens.some((a) => (a.variacao.tipo || a.produto.tipo) !== 'sol');
  const pecas = itens.map((a) => `${a.produto.nome} ${a.variacao.cor || ''}`.trim());
  const desc = `Kit com ${pecas.join(' e ')}: os 2 por ${fmt(preco)} (avulso sairia ${fmt(soma)}).` +
    (temGrau ? ' A armação de grau vem sem lentes: leve à ótica da sua preferência com a sua receita.' : '') + ' Nota fiscal e troca grátis em até 7 dias úteis.';
  const trilha = [['Início', '/'], ['Kits', '/kits'], [curto, `/kits/${tipoKit}`], [nome, null]];
  const corpo = '<section class="secao kits-montar"><div class="container">' + migalhas(trilha) +
    `<h1 class="display kit-tit">${h(tipoNome)} ${h(nome)} por ${h(fmt(preco))}</h1>` +
    `<figure class="ssr-foto"><img src="/kit-fotos/${h(f.id.toLowerCase())}.jpg" alt="${h('Kit ' + pecas.join(' e '))}" width="1200" height="1200"></figure>` +
    '<ul class="ssr-lista">' + itens.map((a) => `<li><a href="${h(a.variacao.url || urlProduto(a.produto))}" data-link>${h(a.produto.nome)}</a> <span>${h(a.variacao.cor || '')} · avulso ${h(fmt(a.variacao.preco))}</span></li>`).join('') + '</ul>' +
    `<div class="kit-fecha"><p>Avulso: <s>${h(fmt(soma))}</s></p><p class="kit-fecha-preco">Kit: <strong>${h(fmt(preco))}</strong></p><p class="kit-fecha-eco">Você economiza ${h(fmt(Math.round((soma - preco) * 100) / 100))}</p></div>` +
    `<p>${h(desc)}</p><p><a href="/kits/${h(tipoKit)}" data-link>Prefere outros modelos? Monte o seu kit →</a></p>` +
    '</div></section>';
  const ld = [{
    '@context': 'https://schema.org', '@type': 'Product',
    name: `${tipoNome} ${nome}`, sku: f.id, description: desc, image: [imagem, ...itens.map((a) => foto(a.variacao.imagem || a.produto.imagem)).filter(Boolean)],
    brand: { '@type': 'Brand', name: 'Só Armação' },
    offers: {
      '@type': 'Offer', url: SITE + caminho, priceCurrency: 'BRL', price: preco.toFixed(2),
      priceSpecification: { '@type': 'UnitPriceSpecification', priceType: 'https://schema.org/StrikethroughPrice', price: soma.toFixed(2), priceCurrency: 'BRL' },
      availability: estoque > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition', seller: { '@type': 'Organization', name: 'Só Armação' },
      shippingDetails: envio(cat), hasMerchantReturnPolicy: POLITICA_TROCA,
    },
  }, { '@context': 'https://schema.org', ...ldMigalhas(trilha) }];
  return { status: 200, titulo: `${tipoNome} ${nome} por ${fmt(preco)} — Só Armação`, descricao: resumo(desc), caminho, imagem, ogType: 'product', ld, corpo };
}

function paginaHome(cat) {
  const l2 = pctLoja(cat);
  const min = precoMinimo(cat);
  const produtos = (cat.produtos || []).filter((p) => p.estoque_total > 0);
  const corpo = '<section class="secao"><div class="container">' +
    `<h1 class="display">Armações de óculos de grau a partir de ${h(fmt(min))}</h1>` +
    `<p>A Só Armação é uma loja 100% online de armações para óculos de grau e óculos de sol, de São Bernardo do Campo/SP. Vendemos só a armação, sem lentes de grau: você leva à ótica da sua preferência com a sua receita. Preço baixo todo dia, Pix aprovado na hora, nota fiscal em todo pedido e troca grátis em até 7 dias úteis. Todos os óculos estão com ${l2}% de desconto, em qualquer quantidade, já no preço.</p>` +
    `<h2 class="display">Todos os modelos (${produtos.length})</h2>` + listaModelos(produtos) +
    '<h2 class="display">Como funciona</h2><ol>' +
      '<li><strong>Escolha a armação.</strong> Filtre por formato e cor. Todas as medidas estão na página do modelo.</li>' +
      `<li><strong>Adicione ao carrinho.</strong> Todos os óculos estão com ${l2}% OFF, em qualquer quantidade, e o preço da página já é o com desconto. O frete é calculado pelo seu CEP.</li>` +
      '<li><strong>Pague no Pix ou cartão.</strong> No Pix a confirmação é automática, em segundos. No cartão, dá pra parcelar.</li>' +
      '<li><strong>Receba e leve à ótica.</strong> Chega com rastreio e nota fiscal. Aí é só levar à sua ótica, com a receita, para colocar as lentes de grau.</li>' +
    '</ol><h2 class="display">Perguntas frequentes</h2>' + faqHtml(l2) +
    '</div></section>';
  return {
    status: 200,
    titulo: `Só Armação — armações de grau a partir de ${fmt(min)}`,
    descricao: 'Armações para óculos de grau (vendidas sem lentes) com preço baixo todo dia, nota fiscal e troca grátis em até 7 dias úteis. Pix aprovado na hora ou cartão. Ninguém faz melhor por menos.',
    caminho: '/', ld: [ldLista(produtos), ldFaq(l2)], corpo,
  };
}

function paginaModelos(cat, tipo) {
  const t = tipo === 'sol' ? 'Óculos de sol' : tipo === 'grau' ? 'Óculos de grau' : 'Todos os modelos';
  const produtos = (cat.produtos || []).filter((p) => !tipo || (p.tipos || [p.tipo]).includes(tipo) || p.tipo === 'grau-e-sol');
  const trilha = [['Início', '/'], [t, null]];
  const corpo = '<section class="secao"><div class="container">' + migalhas(trilha) +
    `<h1 class="display">${h(t)}</h1><p>${produtos.length} modelos. Preço baixo todo dia, nota fiscal e troca grátis em até 7 dias úteis.</p>` +
    listaModelos(produtos) + '</div></section>';
  return {
    status: 200, titulo: `${t} — Só Armação`,
    descricao: (tipo === 'sol' ? 'Óculos de sol da Só Armação' : tipo === 'grau' ? 'Armações de óculos de grau da Só Armação' : 'Todas as armações da Só Armação') + ': gatinho, redondo, retangular, quadrado e hexagonal. Preço baixo todo dia e troca grátis em até 7 dias úteis.',
    caminho: '/modelos', ld: [{ '@context': 'https://schema.org', ...ldMigalhas([['Início', '/'], [t, '/modelos']]) }, ldLista(produtos)], corpo,
  };
}

function paginaAjuda(cat) {
  const l2 = pctLoja(cat);
  const corpo = '<div class="container institucional">' + migalhas([['Início', '/'], ['Ajuda', null]]) +
    '<h1 class="display">Ajuda</h1><p>Tudo o que você precisa saber antes e depois de comprar.</p><ul class="ajuda-links">' +
    Object.entries(C.paginas).map(([k, pg]) => `<li><a href="/${k}" data-link>${h(pg.t)}</a></li>`).join('') +
    '</ul><h2>Perguntas frequentes</h2>' + faqHtml(l2) + '</div>';
  return { status: 200, titulo: 'Ajuda — Só Armação', descricao: 'Central de ajuda da Só Armação: como comprar, entrega, pagamento, trocas e devoluções.', caminho: '/ajuda', ld: [ldFaq(l2)], corpo };
}

function paginaInstitucional(chave) {
  const pg = C.paginas[chave];
  const trilha = [['Início', '/'], ['Ajuda', '/ajuda'], [pg.t, null]];
  const corpo = '<div class="container institucional">' + migalhas(trilha) + `<h1 class="display">${h(pg.t)}</h1>` +
    pg.b.map(([tit, txt]) => (tit ? `<h2>${h(tit)}</h2>` : '') + `<p>${h(txt)}</p>`).join('') + '</div>';
  return { status: 200, titulo: `${pg.t} — Só Armação`, descricao: pg.d, caminho: `/${chave}`, ld: [{ '@context': 'https://schema.org', ...ldMigalhas(trilha) }], corpo };
}

function paginaCategoria(cat, chave) {
  const c = C.categorias[chave];
  if (!c) return null;
  const produtos = (cat.produtos || []).filter((p) => C.naCategoria(c, p));
  const min = produtos.reduce((a, p) => (a == null || p.preco < a ? p.preco : a), null);
  const trilha = [['Início', '/'], ['Modelos', '/modelos'], [c.t, null]];
  const corpo = '<div class="container"><div class="institucional categoria">' + migalhas(trilha) + `<h1 class="display">${h(c.t)}</h1>` +
    C.categoriaTopoHtml(c, produtos.length, min, fmt) + '</div>' + listaModelos(produtos) +
    '<p class="categoria-outras">Veja também: ' + Object.keys(C.categorias).filter((k) => k !== chave)
      .map((k) => `<a href="/armacoes/${k}" data-link>${h(C.categorias[k].t.replace('Armação de óculos ', ''))}</a>`).join(' · ') + '</p></div>';
  return {
    status: 200, titulo: `${c.t}${min && !c.filtro.precoMax ? ' a partir de ' + fmt(min) : ''} | Só Armação`, descricao: c.d, caminho: `/armacoes/${chave}`, corpo,
    ld: [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: c.t, description: c.d, url: `${SITE}/armacoes/${chave}` },
      { '@context': 'https://schema.org', ...ldMigalhas([['Início', '/'], ['Modelos', '/modelos'], [c.t, `/armacoes/${chave}`]]) }, ldLista(produtos)],
  };
}
function paginaGuias() {
  return {
    status: 200, titulo: 'Guias para escolher a armação de óculos | Só Armação', caminho: '/guia', corpo: C.guiasIndiceHtml(),
    descricao: 'Guias da Só Armação para escolher a armação certa: tamanho, formato de rosto, material e quanto custa o óculos de grau.',
    ld: [{ '@context': 'https://schema.org', ...ldMigalhas([['Início', '/'], ['Guias', '/guia']]) },
      { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: Object.keys(C.guias).map((k, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/guia/${k}`, name: C.guias[k].t })) }],
  };
}
function paginaGuia(cat, chave) {
  const g = C.guias[chave];
  if (!g) return null;
  const caminho = `/guia/${chave}`;
  return {
    status: 200, titulo: `${g.t} | Só Armação`, descricao: g.d, caminho, ogType: 'article',
    corpo: C.guiaHtml(chave, g, fmt(precoMinimo(cat))),
    ld: [{
      '@context': 'https://schema.org', '@type': 'Article', headline: g.t, description: g.d, inLanguage: 'pt-BR',
      mainEntityOfPage: SITE + caminho, image: `${SITE}/og.jpg`, datePublished: GUIAS_DATA, dateModified: GUIAS_DATA,
      author: { '@type': 'Organization', name: 'Só Armação', url: SITE + '/' }, publisher: { '@type': 'Organization', name: 'Só Armação', logo: { '@type': 'ImageObject', url: `${SITE}/icon-512.png` } },
    }, { '@context': 'https://schema.org', ...ldMigalhas([['Início', '/'], ['Guias', '/guia'], [g.t, caminho]]) }],
  };
}
const GUIAS_DATA = '2026-11-27';
const naoAchou = (caminho, voltar) => ({
  status: 404, titulo: 'Página não encontrada — Só Armação', descricao: 'Essa página não existe na Só Armação.', caminho, noindex: true,
  corpo: `<div class="container institucional"><h1 class="display">Essa página não existe.</h1><p><a href="${voltar}" data-link>Voltar →</a></p></div>`,
});

// /llms.txt: resumo da loja em Markdown pra assistentes de IA (llmstxt.org).
function llmsTxt(cat) {
  const l2 = pctLoja(cat);
  const produtos = (cat.produtos || []).filter((p) => p.estoque_total > 0);
  const linha = (p) => {
    const v = variacoesOrdenadas(p).find(vende) || {};
    const med = p.medidas || {};
    const medidas = med.lente ? `, lente ${med.lente} mm, ponte ${med.ponte} mm, haste ${med.haste} mm` : '';
    return `- [${p.nome}](${SITE}${urlProduto(p)}): ${[p.formato, TIPOS[p.tipo], p.material, p.genero].filter(Boolean).join(', ')}${medidas}; ${fmt(v.preco || p.preco)} no Pix`;
  };
  return [
    '# Só Armação',
    '',
    `> Loja 100% online de armações para óculos de grau (vendidas sem lentes de grau) e óculos de sol, com sede em São Bernardo do Campo/SP e entrega para todo o Brasil. Preços a partir de ${fmt(precoMinimo(cat))}, nota fiscal em todo pedido, Pix aprovado na hora ou cartão em até 6x, e troca grátis em até 7 dias úteis.`,
    '',
    `- As armações de grau chegam sem lentes: o cliente leva à ótica da preferência dele, com a receita, para colocar as lentes. A loja não faz exame de vista nem vende lentes de grau.`,
    `- Todos os óculos estão com ${l2}% de desconto, em qualquer quantidade. O preço listado já é o com desconto. Na 1ª compra, o cupom PRIMEIRACOMPRA dá 40% sobre o preço de tabela, no lugar desse desconto (não soma).`,
    '- Entrega em até 3 dias úteis na Grande São Paulo e até 5 dias úteis no resto do Brasil, contados da confirmação do pagamento.',
    '- Cada página de modelo traz as medidas (largura da lente, ponte, haste, largura frontal), o peso, o material e as cores.',
    `- Contato: ${C.email}. Empresa: So Armacao Comercio de Armacoes Ltda, Avenida Armando Italo Setti, 520, sala 81, São Bernardo do Campo/SP.`,
    '',
    '## Catálogo',
    '',
    `- [Todos os modelos](${SITE}/modelos)`,
    `- [Óculos de grau](${SITE}/modelos?tipo=grau)`,
    `- [Óculos de sol](${SITE}/modelos?tipo=sol)`,
    '',
    '## Guias',
    '',
    ...Object.entries(C.guias).map(([k, g]) => `- [${g.t}](${SITE}/guia/${k}): ${g.d}`),
    '',
    '## Armações por categoria',
    '',
    ...Object.entries(C.categorias).map(([k, c]) => `- [${c.t}](${SITE}/armacoes/${k}): ${c.d}`),
    '',
    '## Como comprar e políticas',
    '',
    ...Object.entries(C.paginas).filter(([k]) => k !== 'privacidade').map(([k, pg]) => `- [${pg.t}](${SITE}/${k}): ${pg.d}`),
    '',
    `## Modelos disponíveis (${produtos.length})`,
    '',
    ...produtos.map(linha),
    '',
    '## Opcional',
    '',
    `- [Catálogo técnico completo](${SITE}/llms-full.txt): ficha de cada modelo com medidas no sistema boxing, DBC, DP de referência, cores e perguntas frequentes`,
    `- [Política de privacidade](${SITE}/privacidade)`,
    `- [Sitemap](${SITE}/sitemap.xml)`,
    '',
  ].join('\n');
}

// --- montagem do HTML ------------------------------------------------------
const attr = (s) => h(s).replace(/\$/g, '$$$$');
function montar(pg) {
  const url = SITE + pg.caminho;
  let html = base()
    .replace(/<title>[^<]*<\/title>/, `<title>${attr(pg.titulo)}</title>`)
    .replace(/(<meta name="description" content=")[^"]*/, `$1${attr(pg.descricao)}`)
    .replace(/(<link rel="canonical" href=")[^"]*/, `$1${attr(url)}`)
    .replace(/(<meta property="og:title" content=")[^"]*/, `$1${attr(pg.titulo)}`)
    .replace(/(<meta property="og:description" content=")[^"]*/, `$1${attr(pg.descricao)}`)
    .replace(/(<meta property="og:url" content=")[^"]*/, `$1${attr(url)}`);
  if (pg.ogType) html = html.replace(/(<meta property="og:type" content=")[^"]*/, `$1${pg.ogType}`);
  if (pg.imagem) {
    html = html.replace(/(<meta property="og:image" content=")[^"]*/, `$1${attr(pg.imagem)}`)
      .replace(/\s*<meta property="og:image:width"[^>]*>\s*<meta property="og:image:height"[^>]*>/, '');
  }
  let extra = '';
  if (pg.noindex) extra += '\n  <meta name="robots" content="noindex">';
  if (pg.ld?.length) {
    const json = JSON.stringify(pg.ld.length === 1 ? pg.ld[0] : pg.ld).replace(/</g, '\\u003c');
    extra += `\n  <script type="application/ld+json" id="ld-servidor" data-caminho="${attr(pg.caminho)}">${json.replace(/\$/g, '$$$$')}</script>`;
  }
  if (extra) html = html.replace('</head>', `${extra}\n</head>`);
  return html.replace(/<main id="app"[^>]*>[\s\S]*?<\/main>/, `<main id="app" aria-live="polite" data-ssr>${pg.corpo.replace(/\$/g, '$$$$')}</main>`);
}

function resposta(corpo, status, tipo = 'text/html; charset=utf-8') {
  return new Response(corpo, {
    status,
    headers: {
      'Content-Type': tipo,
      // navegador sempre confere; a CDN da Vercel guarda 5 min e serve a versão velha enquanto renova
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'CDN-Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400',
    },
  });
}

const ROBOS = /GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-User|Claude-SearchBot|PerplexityBot|Perplexity-User|Google-Extended|Googlebot|bingbot|Applebot|Bytespider|CCBot|meta-externalagent|DuckAssistBot|Amazonbot/i;

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  const r = q.get('r') || 'home';
  const robo = (request.headers.get('user-agent') || '').match(ROBOS);
  if (robo) console.log(`[robo] ${robo[0]} ${r} ${q.get('codigo') || q.get('slug') || q.get('pagina') || ''}`.trim());
  try {
    if (r === 'institucional') {
      const chave = q.get('pagina');
      if (!C.paginas[chave]) return resposta(base(), 200);
      return resposta(montar(paginaInstitucional(chave)), 200);
    }
    if (r === 'ajuda') {
      let cat = null;
      try { cat = await catalogo(); } catch { /* a ajuda não depende do catálogo */ }
      return resposta(montar(paginaAjuda(cat)), 200);
    }
    const cat = await catalogo();
    if (r === 'llms') return resposta(llmsTxt(cat), 200, 'text/plain; charset=utf-8');
    if (r === 'llms-full') return resposta(llmsFullTxt(cat), 200, 'text/markdown; charset=utf-8');
    if (r === 'feed-google') return resposta(feedGoogle(cat), 200, 'application/xml; charset=utf-8');
    if (r === 'produto') {
      let destino = enderecoOficial(cat, q.get('codigo'), q.get('cor'), q.get('barra') === '1');
      // Código antigo do fornecedor (antes dos códigos próprios SA…): o backend diz o novo.
      if (!destino && !acharProduto(cat, q.get('codigo'))) {
        const novo = await codigoNovo(q.get('codigo'));
        if (novo) destino = enderecoOficial(cat, novo, q.get('cor'), true) || (acharProduto(cat, novo) ? urlProduto(acharProduto(cat, novo).produto) : null);
      }
      if (destino) return new Response(null, { status: 301, headers: { Location: SITE + destino, 'Cache-Control': 'public, max-age=3600' } });
    }
    const chave = String(q.get('slug') || '').replace(/\/+$/, '');
    const pg = r === 'categoria' ? (paginaCategoria(cat, chave) || naoAchou(`/armacoes/${chave}`, '/modelos'))
      : r === 'guias' ? paginaGuias()
      : r === 'guia' ? (paginaGuia(cat, chave) || naoAchou(`/guia/${chave}`, '/guia'))
      : r === 'produto' ? paginaProduto(cat, q.get('codigo'), q.get('cor'))
      : r === 'kit' ? (paginaKitPronto(cat, q.get('kit'), chave) || naoAchou(`/kits/${q.get('kit')}/${chave}`, '/kits'))
      : r === 'modelos' ? paginaModelos(cat, ['sol', 'grau'].includes(q.get('tipo')) ? q.get('tipo') : null)
      : paginaHome(cat);
    return resposta(montar(pg), pg.status);
  } catch (e) {
    console.error('[pagina] erro, devolvendo a SPA pura:', r, e.message);
    if (r === 'llms' || r === 'llms-full' || r === 'feed-google') return new Response('Indisponível no momento.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60' } });
    return new Response(base(), { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
}

// HEAD (curl -I, verificadores de link): mesmo status e cabeçalhos do GET, sem corpo. Antes dava 405.
export async function HEAD(request) {
  const r = await GET(request);
  return new Response(null, { status: r.status, headers: r.headers });
}
