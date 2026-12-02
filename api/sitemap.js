/**
 * GET /sitemap.xml (rewrite pra /api/sitemap no vercel.json)
 *
 * Lista oficial de páginas pro Google, montada do catálogo em tempo real: home,
 * modelos, páginas institucionais e cada produto com as fotos (image sitemap).
 * Ajuda o Google a indexar a loja primeiro e a associar textos e fotos a este
 * domínio — o que conta quando alguém copia o conteúdo pra outro site.
 */
import '../conteudo.js';

const SITE = 'https://soarmacao.com.br';
const CATALOGO = process.env.CATALOGO_URL || 'https://api.soarmacao.com.br/api/catalogo';
const FIXAS = ['/', '/modelos', '/ajuda', '/quem-somos', '/como-comprar', '/entrega', '/pagamento', '/trocas-e-devolucoes', '/privacidade', '/termos', '/contato'];
// Fase 3 (GEO): categorias e guias, com os mesmos endereços de conteudo.js
const C = globalThis.SA_CONTEUDO;
FIXAS.push(...Object.keys(C.categorias).map((k) => `/armacoes/${k}`), '/guia', ...Object.keys(C.guias).map((k) => `/guia/${k}`));

const xml = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const data = (s) => (s ? String(s).slice(0, 10) : null);

// lastmod das páginas fixas: as que listam produtos mudam com o catálogo; os guias têm data própria.
const GUIAS_DATA = '2026-11-27'; // igual a api/pagina.js
const LISTAS = (p) => p === '/' || p === '/modelos' || p.startsWith('/armacoes/');

export async function GET() {
  let produtos = [], atualizado = null, kits = [];
  try {
    const r = await fetch(CATALOGO);
    if (!r.ok) throw new Error(`catalogo ${r.status}`);
    const cat = await r.json();
    produtos = cat.produtos || [];
    kits = cat.regras?.kit?.fixos || [];
    atualizado = data(cat.atualizado_em);
  } catch (e) {
    console.error('[sitemap] catálogo indisponível, só páginas fixas:', e.message);
  }

  const urls = FIXAS.map((p) => {
    const mod = LISTAS(p) ? atualizado : p.startsWith('/guia') ? GUIAS_DATA : null;
    return `<url><loc>${SITE}${p}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ''}</url>`;
  });
  urls.push(`<url><loc>${SITE}/kits</loc>${atualizado ? `<lastmod>${atualizado}</lastmod>` : ''}</url>`);
  for (const k of kits) {
    urls.push(`<url><loc>${xml(`${SITE}/kits/${k.kit}/${k.slug}`)}</loc>${atualizado ? `<lastmod>${atualizado}</lastmod>` : ''}` +
      `<image:image><image:loc>${xml(`${SITE}/kit-fotos/${String(k.id).toLowerCase()}.jpg`)}</image:loc></image:image></url>`);
  }
  for (const p of produtos) {
    // Produto sempre com a barra no fim (é a canonical; sem barra leva 301).
    const caminho = String(p.url || `/p/${encodeURIComponent(p.codigo)}/`).split('?')[0].replace(/\/?$/, '/');
    const fotos = [...new Set((p.variacoes || []).flatMap((v) => [v.imagem, ...(v.imagens || [])]).filter(Boolean))].slice(0, 10);
    urls.push(`<url><loc>${xml(SITE + caminho)}</loc>${data(p.atualizado_em) ? `<lastmod>${data(p.atualizado_em)}</lastmod>` : ''}` +
      fotos.map((f) => `<image:image><image:loc>${xml(f)}</image:loc><image:title>${xml(p.nome)}</image:title></image:image>`).join('') +
      '</url>');
  }

  const corpo = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n' +
    urls.join('\n') + '\n</urlset>\n';
  return new Response(corpo, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      // 1 h na borda; se o catálogo cair, segue servindo o anterior por 1 dia
      'Cache-Control': produtos.length ? 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400' : 'no-store',
    },
  });
}
