/**
 * POST /api/navegacao — medição própria (medida.js → aqui → backend → banco).
 *
 * Fica no domínio da loja de propósito: bloqueador de anúncio barra GA4/Meta,
 * mas não barra uma rota do próprio site. Aqui só: confere a origem e o
 * tamanho, junta a localização aproximada que a Vercel dá (país, UF, cidade) e
 * o user-agent, e repassa pro backend (api/pedido/navegacao) com o segredo
 * LOJA_PROXY_SECRET. O IP vai só pra limitar abuso lá; não é gravado.
 *
 * Resposta: 204 quando gravou; 503 quando o backend falhou (o navegador guarda
 * o pacote e tenta de novo depois); 4xx quando o pacote é inválido (descarta).
 */
const BACKEND = process.env.NAVEGACAO_BACKEND_URL || 'https://api.soarmacao.com.br/api/pedido/navegacao';
const ORIGENS = /^https:\/\/(www\.)?soarmacao\.com\.br$/;

const resposta = (status) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request) {
  const origem = request.headers.get('origin');
  // Navegador sempre manda Origin num POST; outro site (ou preview) não conta.
  if (origem && !ORIGENS.test(origem)) return resposta(403);
  const tamanho = Number(request.headers.get('content-length') || 0);
  if (tamanho > 120_000) return resposta(413);

  let pacote;
  try {
    const texto = await request.text();
    if (texto.length > 120_000) return resposta(413);
    pacote = JSON.parse(texto);
  } catch {
    return resposta(400);
  }
  const h = (k) => request.headers.get(k) || '';
  const ip = h('x-forwarded-for').split(',')[0].trim() || h('x-real-ip');
  try {
    const r = await fetch(BACKEND, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-loja-proxy': process.env.LOJA_PROXY_SECRET || '', 'x-cliente-ip': ip },
      body: JSON.stringify({
        pacote,
        ua: h('user-agent').slice(0, 400),
        geo: { pais: h('x-vercel-ip-country'), uf: h('x-vercel-ip-country-region'), cidade: h('x-vercel-ip-city') },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) return resposta(204);
    if (r.status >= 500 || r.status === 429) {
      console.error('[navegacao] backend', r.status);
      return resposta(503);
    }
    return resposta(r.status === 403 ? 503 : 400);   // 403 = segredo errado: problema nosso, guarda e tenta depois
  } catch (e) {
    console.error('[navegacao] backend inacessível:', e.message);
    return resposta(503);
  }
}

export function GET() { return resposta(405); }
