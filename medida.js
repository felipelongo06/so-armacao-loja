/* Só Armação — medição própria de navegação (nosso "GA4" dentro de casa).
 *
 * Anota as visitas e os passos do funil e manda, em pacotes, para
 * /api/navegacao (função da própria loja → backend → banco). Mesmo domínio:
 * bloqueador de anúncio não barra. Nada pessoal: o visitante é um código
 * aleatório deste navegador; nome, e-mail, CPF e CEP nunca saem daqui.
 *
 *  - Visitante: código aleatório guardado neste navegador (localStorage).
 *  - Visita (sessão): acaba depois de 30 min parada, ou quando a pessoa volta
 *    por outro anúncio/campanha. A origem (UTM, clique de anúncio, site de onde
 *    veio) é lida na página de chegada.
 *  - Tempo engajado: só conta com a aba aberta e na frente.
 *  - Envio: junta os eventos e manda a cada poucos segundos e ao sair da página
 *    (fetch keepalive). Se falhar — ou a aba fechar sem confirmação — o pacote fica
 *    numa fila e vai de novo depois (até 24 h); o banco ignora evento repetido.
 *  - Aparelho interno (?interno=1) e localhost: não mede nada (boot.js).
 *
 * O app.js chama window.saMedida.evento(nome, params) dentro do track().
 */
(function () {
  'use strict';
  var nada = { evento: function () {}, ids: function () { return null; } };
  if (window.__saInterno || !window.JSON || !window.fetch) { window.saMedida = nada; return; }

  var URL_ENVIO = '/api/navegacao';
  var SESSAO_MS = 30 * 60 * 1000;
  var FILA_MAX = 300, FILA_IDADE = 24 * 3600 * 1000, PACOTE_MAX = 50;
  var K_VIS = 'sa_nav_v', K_SES = 'sa_nav_s', K_FILA = 'sa_nav_fila';

  function agora() { return Date.now(); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); (window.crypto || window.msCrypto).getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  var RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var memoria = {};
  function ler(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return memoria[k] || null; } }
  function gravar(k, v) { memoria[k] = v; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  // ---------------------------------------------------------------- origem
  var CLIQUES = ['gclid', 'gbraid', 'wbraid', 'msclkid', 'fbclid', 'ttclid', 'srsltid'];
  // Voltar do pagamento, do login do Google ou da própria loja não é origem nova.
  var REF_INTERNA = /(^|\.)soarmacao\.com\.br$|(^|\.)asaas\.com$|^accounts\.google\.com$|(^|\.)supabase\.co$|^checkout\.stripe\.com$|(^|\.)vercel\.app$/;
  function origemDaChegada() {
    var o = {}, q;
    try { q = new URLSearchParams(location.search); } catch (e) { return o; }
    ['source', 'medium', 'campaign', 'content', 'term'].forEach(function (k) { var v = q.get('utm_' + k); if (v) o[k] = v.slice(0, 120); });
    // IDs do Meta (o nome nas UTMs fica velho quando o anúncio é renomeado): utm_id, adset_id, ad_id.
    [['cid', 'utm_id'], ['sid', 'adset_id'], ['aid', 'ad_id']].forEach(function (p) { var v = q.get(p[1]); if (v && /^\d{5,25}$/.test(v)) o[p[0]] = v; });
    for (var i = 0; i < CLIQUES.length; i++) if (q.get(CLIQUES[i])) { o.clique = CLIQUES[i]; break; }
    try {
      var r = document.referrer ? new URL(document.referrer).hostname.toLowerCase() : '';
      if (r && r !== location.hostname && !REF_INTERNA.test(r)) o.ref = r;
    } catch (e) {}
    return o;
  }
  function assinatura(o) { return o ? [o.source, o.medium, o.campaign, o.aid, o.clique].join('|') : ''; }
  function temCampanha(o) { return !!(o && (o.source || o.clique)); }

  // ---------------------------------------------------------------- visitante e visita
  var vis = ler(K_VIS);
  if (!vis || !RE_UUID.test(vis.id || '')) vis = { id: uuid(), n: 0, desde: agora() };
  var chegada = origemDaChegada();
  var ses = null;
  var metas = {};   // visitas desta aba (a fila pode ter eventos da anterior)

  function novaSessao(origem) {
    vis.n = (vis.n || 0) + 1; gravar(K_VIS, vis);
    ses = { id: uuid(), n: vis.n, ini: agora(), ult: agora(), o: origem || {}, ent: caminho() };
    metas[ses.id] = ses;
    gravar(K_SES, ses);
  }
  function sessao() {
    var s = ler(K_SES), t = agora();
    if (s && RE_UUID.test(s.id || '') && t - s.ult < SESSAO_MS) { ses = s; metas[s.id] = s; return ses; }
    novaSessao(chegada && temCampanha(chegada) || (chegada && chegada.ref) ? chegada : {});
    chegada = null;   // a origem vale uma vez (a da página de chegada)
    return ses;
  }
  (function iniciar() {
    var s = ler(K_SES);
    var valida = s && RE_UUID.test(s.id || '') && agora() - s.ult < SESSAO_MS;
    // Volta por outro anúncio/campanha (ou de outro site) no meio da visita: visita nova.
    if (valida && ((temCampanha(chegada) && assinatura(chegada) !== assinatura(s.o)) || (chegada.ref && !temCampanha(chegada) && chegada.ref !== s.o.ref && !temCampanha(s.o)))) valida = false;
    if (valida) { ses = s; metas[s.id] = s; chegada = null; } else { novaSessao(chegada); chegada = null; }
  })();

  // ---------------------------------------------------------------- página e engajamento
  function caminho() {
    var p = location.pathname || '/';
    try { var cor = new URLSearchParams(location.search).get('cor'); if (cor && /^[a-z0-9-]{1,60}$/.test(cor)) p += '?cor=' + cor; } catch (e) {}
    return p.slice(0, 220);
  }
  var visivel = document.visibilityState !== 'hidden', foco = true;
  var engMs = 0, desde = (visivel ? agora() : 0), paginaEng = caminho(), rolagem = 0;
  function ativo() { return visivel && foco; }
  function acumular() { if (desde) { engMs += Math.min(agora() - desde, SESSAO_MS); desde = ativo() ? agora() : 0; } }
  function pausar() { acumular(); desde = 0; }
  function retomar() { if (ativo() && !desde) desde = agora(); }
  function lerRolagem() {
    var h = document.documentElement, alto = Math.max(h.scrollHeight - window.innerHeight, 1);
    var pct = Math.round(Math.min(1, (window.scrollY || h.scrollTop || 0) / alto) * 100);
    if (pct > rolagem) rolagem = pct;
  }
  window.addEventListener('scroll', function () { if (!lerRolagem.t) lerRolagem.t = setTimeout(function () { lerRolagem.t = 0; lerRolagem(); }, 250); }, { passive: true });
  window.addEventListener('focus', function () { foco = true; retomar(); });
  window.addEventListener('blur', function () { pausar(); foco = false; });

  // Fecha o tempo da página atual num evento 'engajamento' (antes de trocar de página/sair).
  function fecharEngajamento() {
    acumular();
    var ms = Math.round(engMs);
    if (ms >= 1000) enfileirar('engajamento', { rolagem: rolagem }, paginaEng, ms);
    engMs = 0;
  }

  // ---------------------------------------------------------------- fila e envio
  var fila = [];
  var guardada = ler(K_FILA);
  if (guardada && guardada.length) { try { localStorage.removeItem(K_FILA); } catch (e) {} }
  var pendentes = (guardada || []).filter(function (p) { return p && p.ev && agora() - (p.criado || 0) < FILA_IDADE; });

  // Eventos de saída/fundo não abrem visita nova (senão uma aba esquecida vira "visita" fantasma).
  var SO_EM_VISITA = { cart_abandon: 1, engajamento: 1, erro_js: 1, pix_expired: 1 };
  function visitaAtiva() { var s = ler(K_SES); return !!(s && RE_UUID.test(s.id || '') && agora() - s.ult < SESSAO_MS); }
  function enfileirar(nome, dados, pagina, eng) {
    if (SO_EM_VISITA[nome] && !visitaAtiva()) return;
    var s = sessao(), t = agora();
    s.ult = t; gravar(K_SES, s);
    fila.push({ id: uuid(), n: nome, t: t, p: pagina || caminho(), eng: eng || 0, x: dados || undefined, s: s.id });
    if (fila.length >= PACOTE_MAX) enviar(false); else agendar();
  }
  var timer = 0;
  function agendar() { if (!timer) timer = setTimeout(function () { timer = 0; enviar(false); }, 5000); }

  function pacotes() {
    // Um pacote por visita (a fila pode ter eventos da visita anterior, se a sessão virou).
    var porSessao = {}, ordem = [];
    fila.forEach(function (e) { if (!porSessao[e.s]) { porSessao[e.s] = []; ordem.push(e.s); } var c = Object.assign({}, e); delete c.s; porSessao[e.s].push(c); });
    fila = [];
    return ordem.map(function (sid) {
      var meta = metas[sid] || { n: 1, ini: porSessao[sid][0].t, o: {}, ent: porSessao[sid][0].p };
      return {
        vis: vis.id, ses: sid, nses: meta.n, ini: meta.ini, criado: agora(),
        o: meta.o, ent: meta.ent,
        d: { sw: screen && screen.width || null, lang: (navigator.language || '').slice(0, 15), wd: navigator.webdriver === true, tq: navigator.maxTouchPoints || 0 },
        ev: porSessao[sid].slice(0, PACOTE_MAX),
      };
    });
  }
  function guardar(lista) {
    var atual = (ler(K_FILA) || []).concat(lista).filter(function (p) { return agora() - (p.criado || 0) < FILA_IDADE; });
    gravar(K_FILA, atual.slice(-Math.ceil(FILA_MAX / 10)));
  }
  function tirarDaFila(p) {
    var id = p.ev && p.ev[0] && p.ev[0].id;
    gravar(K_FILA, (ler(K_FILA) || []).filter(function (x) { return !(x.ev && x.ev[0] && x.ev[0].id === id); }));
  }
  // Entrega "pelo menos uma vez": ao sair, o pacote fica na fila ANTES de enviar e só
  // sai dela quando o servidor confirma. Se a aba fechar antes, vai de novo na próxima
  // visita — o banco ignora evento repetido (id), então reenviar nunca conta em dobro.
  function mandar(p, saindo) {
    // 'agora' = relógio deste aparelho NA HORA DO ENVIO: o servidor usa a diferença
    // pro relógio dele pra corrigir aparelho com hora errada (pacote da fila incluso).
    p.agora = agora();
    var corpo = JSON.stringify(p);
    if (saindo) guardar([p]);
    var ok = function (r) {
      if (r.status >= 500 || r.status === 429) { if (!saindo) guardar([p]); return; }
      if (saindo) tirarDaFila(p);   // gravou (ou foi recusado de vez: 4xx não adianta repetir)
    };
    try {
      fetch(URL_ENVIO, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: corpo, keepalive: corpo.length < 60000, credentials: 'same-origin' })
        .then(ok).catch(function () { if (!saindo) guardar([p]); });
    } catch (e) {
      if (saindo && navigator.sendBeacon) { try { navigator.sendBeacon(URL_ENVIO, new Blob([corpo], { type: 'application/json' })); } catch (e2) {} }
      else if (!saindo) guardar([p]);
    }
  }
  function enviar(saindo) {
    if (timer) { clearTimeout(timer); timer = 0; }
    var lista = fila.length ? pacotes() : [];
    if (pendentes.length) { lista = pendentes.concat(lista); pendentes = []; }
    lista.forEach(function (p) { mandar(p, saindo); });
  }

  // Sair/esconder a aba: fecha o tempo e manda tudo agora (keepalive sobrevive ao fechar).
  function saindo() { fecharEngajamento(); enviar(true); }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { visivel = false; saindo(); } else { visivel = true; retomar(); }
  });
  window.addEventListener('pagehide', saindo);

  // ---------------------------------------------------------------- erros de JS (só a contagem e a mensagem curta)
  var erros = 0;
  window.addEventListener('error', function (e) {
    if (++erros > 5 || !e || !e.message) return;
    enfileirar('erro_js', { msg: String(e.message).slice(0, 80), arq: String(e.filename || '').split('/').pop().slice(0, 40), linha: e.lineno || 0 });
  });

  // ---------------------------------------------------------------- API pro app.js
  var CHAVES = { value: 1, items: 1, page: 1, payment_type: 1, shipping_tier: 1, method: 1, reason: 1, promotion_name: 1, creative_name: 1, filtro: 1, tipo: 1, valor: 1, rolagem: 1, pagina: 1, origem: 1, pesquisa: 1, resposta: 1, gatilho: 1,
    // provador virtual (nunca imagem nem medida do rosto)
    sku: 1, segundos: 1, provados: 1, rosto: 1, saida: 1, camera: 1, tamanho_real: 1, achou_rosto: 1 };
  function limpar(params) {
    if (!params || typeof params !== 'object') return undefined;
    var out = {}, tem = false;
    Object.keys(params).forEach(function (k) {
      if (!CHAVES[k]) return;
      var v = params[k];
      if (k === 'items' && v && v.length) { out.items = v.slice(0, 20).map(function (i) { return { id: i.item_id || i.id, q: i.quantity, p: i.price }; }); tem = true; }
      else if (typeof v === 'number' || typeof v === 'boolean') { out[k] = v; tem = true; }
      else if (typeof v === 'string' && v) { out[k] = v.slice(0, 80); tem = true; }
    });
    return tem ? out : undefined;
  }
  window.saMedida = {
    evento: function (nome, params) {
      try {
        if (nome === 'page_view') {
          var nova = caminho();
          if (nova !== paginaEng) { fecharEngajamento(); paginaEng = nova; rolagem = 0; }
          retomar();
        }
        enfileirar(nome, limpar(params));
        if (nome === 'begin_checkout' || nome === 'add_payment_info') enviar(false);   // passos caros: manda já
      } catch (e) { /* medição nunca derruba a loja */ }
    },
    // O checkout manda junto: liga o pedido a esta visita.
    ids: function () { try { var s = sessao(); return { vis: vis.id, ses: s.id }; } catch (e) { return null; } },
  };
})();
