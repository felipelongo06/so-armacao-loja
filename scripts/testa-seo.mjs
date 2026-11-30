#!/usr/bin/env node
/**
 * SEO da loja (indexação no Google). Roda as funções reais (api/pagina.js e api/sitemap.js)
 * com o catálogo de produção, sem deploy:
 *   node scripts/testa-seo.mjs
 * Cobre: robots.txt × sitemap, 301 de produto sem barra, HEAD, canonical/título/H1/descrição
 * de todos os produtos, JSON-LD de Product completo, categorias e guias indexáveis.
 */
import { readFileSync } from 'node:fs';

const SITE = 'https://soarmacao.com.br';
const { GET: pagina, HEAD: paginaHead } = await import('../api/pagina.js');
const { GET: sitemap } = await import('../api/sitemap.js');
await import('../conteudo.js');
const C = globalThis.SA_CONTEUDO;

let passou = 0, falhou = 0;
const t = async (nome, fn) => { try { await fn(); console.log(`  \x1b[32m✓\x1b[0m ${nome}`); passou++; } catch (e) { console.log(`  \x1b[31m✗\x1b[0m ${nome}\n      ${e.message}`); falhou++; } };
const ok = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: esperado ${JSON.stringify(b)}, veio ${JSON.stringify(a)}`); };
const chamar = (qs, metodo = pagina) => metodo(new Request(`https://soarmacao.com.br/api/pagina?${qs}`, { headers: { 'user-agent': 'Googlebot/2.1' } }));
const g = (html, re) => (html.match(re) || [])[1] || '';

// robots.txt com a regra do Google: vale a regra mais longa que casa; "*" curinga, "$" fim.
const ROBOTS = readFileSync(new URL('../robots.txt', import.meta.url), 'utf8');
const regras = ROBOTS.split('\n').map((l) => l.trim()).filter((l) => /^(dis)?allow:/i.test(l))
  .map((l) => { const [k, ...v] = l.split(':'); return { permite: k.toLowerCase() === 'allow', p: v.join(':').trim() }; }).filter((r) => r.p);
const casa = (padrao, url) => new RegExp('^' + padrao.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$').replace(/\$$/, '$')).test(url);
function bloqueado(caminho) {
  let melhor = null;
  for (const r of regras) if (casa(r.p, caminho) && (!melhor || r.p.length > melhor.p.length)) melhor = r;
  return !!melhor && !melhor.permite;
}

console.log('\nSEO da loja\n');
const xml = await (await sitemap()).text();
const locs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
const produtos = locs.filter((u) => u.includes('/p/'));

await t('robots.txt: nenhuma URL do sitemap bloqueada', () => {
  const presos = locs.filter((u) => bloqueado(new URL(u).pathname + new URL(u).search));
  eq(presos, [], 'bloqueadas');
});
await t('robots.txt: /contato e /pagamento liberados; conta, entrar, checkout e carrinho bloqueados', () => {
  for (const u of ['/contato', '/pagamento', '/p/oculos-padova-gatinho-ll307/', '/armacoes/armacao-feminina', '/guia', '/confirmacao-de-algo-publico-nao-existe']) ok(!bloqueado(u) || u.startsWith('/confirmacao-'), `${u} não pode estar bloqueado`);
  for (const u of ['/conta', '/conta/', '/conta/compras', '/entrar', '/entrar?voltar=%2Fcheckout', '/checkout', '/checkout?x=1', '/carrinho', '/pix', '/confirmacao', '/api/catalogo', '/admin', '/admin/whatsapp', '/avaliar/abc', '/atendimento/abc']) ok(bloqueado(u), `${u} deveria estar bloqueado`);
});
await t('sitemap: só https, produtos com barra no fim, sem repetição, lastmod nas páginas de lista e nos produtos', () => {
  ok(locs.every((u) => u.startsWith(SITE + '/')), 'tudo em https://soarmacao.com.br');
  ok(produtos.length >= 70, `produtos no sitemap: ${produtos.length}`);
  ok(produtos.every((u) => u.endsWith('/')), 'produto sem barra no sitemap');
  eq(new Set(locs).size, locs.length, 'URL repetida');
  ok(/<loc>https:\/\/soarmacao\.com\.br\/modelos<\/loc><lastmod>/.test(xml), 'lastmod em /modelos');
  ok(/<loc>https:\/\/soarmacao\.com\.br\/guia<\/loc><lastmod>/.test(xml), 'lastmod em /guia');
});

await t('produto sem barra: 301 para a versão com barra (inclusive o endereço oficial)', async () => {
  const r = await chamar('r=produto&codigo=oculos-padova-gatinho-ll307');
  eq([r.status, r.headers.get('location')], [301, `${SITE}/p/oculos-padova-gatinho-ll307/`], 'sem barra');
  const c = await chamar('r=produto&codigo=oculos-padova-gatinho-ll307&barra=1');
  eq([c.status, c.headers.get('location')], [200, null], 'com barra');
});
await t('/p/LL316/ e /p/LL316: 301 direto para o endereço oficial do Marbella', async () => {
  for (const qs of ['r=produto&codigo=LL316&barra=1', 'r=produto&codigo=LL316']) {
    const r = await chamar(qs);
    eq([r.status, r.headers.get('location')], [301, `${SITE}/p/oculos-marbella-gatinho-ll316/`], qs);
  }
});
await t('HEAD responde como o GET (antes: 405)', async () => {
  const r = await chamar('r=produto&codigo=oculos-padova-gatinho-ll307&barra=1', paginaHead);
  eq([r.status, (await r.text()).length], [200, 0], 'HEAD');
  eq((await chamar('r=categoria&slug=armacao-feminina', paginaHead)).status, 200, 'HEAD categoria');
});

const paginas = [];
await t(`todos os ${produtos.length} produtos do sitemap: 200, canonical própria com barra, title/description únicos, H1 com cor`, async () => {
  const erros = [];
  for (const u of produtos) {
    const codigo = new URL(u).pathname.split('/')[2];
    const r = await chamar(`r=produto&codigo=${encodeURIComponent(codigo)}&barra=1`);
    const html = await r.text();
    const p = { u, status: r.status, html, canonical: g(html, /<link rel="canonical" href="([^"]*)"/), title: g(html, /<title>([^<]*)/), desc: g(html, /<meta name="description" content="([^"]*)"/),
      h1: g(html, /<h1[^>]*>([\s\S]*?)<\/h1>/), robots: g(html, /<meta name="robots" content="([^"]*)"/) };
    paginas.push(p);
    if (p.status !== 200) erros.push(`${u}: status ${p.status}`);
    if (p.canonical !== u) erros.push(`${u}: canonical ${p.canonical}`);
    if (p.robots) erros.push(`${u}: meta robots ${p.robots}`);
    if (!p.desc) erros.push(`${u}: sem description`);
    if (!/class="h1-cor"/.test(p.h1)) erros.push(`${u}: H1 sem cor (${p.h1})`);
    if (!/<img [^>]*alt="[^"]{10,}"/.test(html)) erros.push(`${u}: imagem sem alt descritivo`);
    if (!/<table class="medidas">/.test(html) || !/class="valor"/.test(html)) erros.push(`${u}: sem medidas ou preço no HTML`);
  }
  const rep = (k) => paginas.filter((p, i) => paginas.findIndex((q) => q[k] === p[k]) !== i).map((p) => p.u);
  erros.push(...rep('title').map((u) => `title repetido: ${u}`), ...rep('desc').map((u) => `description repetida: ${u}`));
  eq(erros, [], 'problemas');
});
await t('JSON-LD: todo produto com name, description, image, sku, brand e offers completos', async () => {
  const erros = [];
  for (const p of paginas) {
    const ld = JSON.parse(g(p.html, /<script type="application\/ld\+json" id="ld-servidor"[^>]*>([\s\S]*?)<\/script>/).replace(/\\u003c/g, '<'));
    const grupo = (Array.isArray(ld) ? ld : [ld]).find((x) => x['@type'] === 'ProductGroup');
    if (!grupo) { erros.push(`${p.u}: sem ProductGroup`); continue; }
    if (!grupo.description) erros.push(`${p.u}: grupo sem description`);
    for (const v of grupo.hasVariant || []) {
      const o = v.offers || {};
      const faltam = [!v.name && 'name', !v.description && 'description', !v.image?.length && 'image', !v.sku && 'sku', !v.brand?.name && 'brand',
        !(Number(o.price) > 0) && 'price', o.priceCurrency !== 'BRL' && 'priceCurrency', !/^https:\/\/schema\.org\/(InStock|OutOfStock)$/.test(o.availability) && 'availability',
        !String(o.url).startsWith('https://soarmacao.com.br/p/') && 'url', !o.itemCondition && 'itemCondition', !o.hasMerchantReturnPolicy && 'hasMerchantReturnPolicy',
        !(Array.isArray(o.shippingDetails) ? o.shippingDetails : [o.shippingDetails]).every((s) => s?.shippingRate && s?.shippingDestination?.addressCountry === 'BR' && s?.deliveryTime) && 'shippingDetails',
      ].filter(Boolean);
      if (faltam.length) erros.push(`${p.u} ${v.sku}: falta ${faltam.join(', ')}`);
    }
  }
  eq(erros, [], 'JSON-LD');
});
await t('categorias e guias: 200, sem noindex, canonical absoluta e autorreferente', async () => {
  const alvos = [...Object.keys(C.categorias).map((k) => [`r=categoria&slug=${k}`, `/armacoes/${k}`]), ['r=guias', '/guia'],
    ...Object.keys(C.guias).map((k) => [`r=guia&slug=${k}`, `/guia/${k}`]), ['r=institucional&pagina=contato', '/contato']];
  const erros = [];
  for (const [qs, cam] of alvos) {
    const r = await chamar(qs); const html = await r.text();
    if (r.status !== 200) erros.push(`${cam}: ${r.status}`);
    if (/<meta name="robots"/.test(html) || r.headers.get('x-robots-tag')) erros.push(`${cam}: noindex`);
    if (g(html, /<link rel="canonical" href="([^"]*)"/) !== SITE + cam) erros.push(`${cam}: canonical`);
  }
  eq(erros, [], 'páginas');
});
await t('app.js: JavaScript não põe noindex em página que veio do servidor; mesmo título e H1 do servidor', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  ok(/if \(sim && ssrIndexavel\) return;/.test(app), 'guarda do noindex');
  ok(/if \(!rota && ssrIndexavel && app\.hasAttribute\('data-ssr'\)\)/.test(app), 'rota desconhecida mantém o conteúdo do servidor');
  ok(app.includes("titulo(SA.tituloProduto(p, v, fmt(v.preco))") && app.includes("SA.h1Produto(p, v)"), 'título e H1 compartilhados');
});

console.log(`\n${passou} passaram, ${falhou} falharam\n`);
process.exit(falhou ? 1 : 0);
