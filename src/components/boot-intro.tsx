/**
 * The boot animation.
 *
 * This is deliberately a *server* component with its animation in CSS: it has
 * to be the first thing painted, before React hydrates and before a single
 * byte of JavaScript runs. Rendering it inside the client shell meant the
 * interface painted first and the title card then slammed in on top of it (or,
 * worse, never appeared at all because the state that showed it started
 * false).
 *
 * Rules the inline script enforces, before paint:
 *   • a session that has already seen it skips straight through (`nf.intro`)
 *   • the player routes (/watch, /play) never get a title card in front of a
 *     stream the visitor just asked for
 *   • reduced-motion visitors skip it
 *   • it plays exactly once per tab: the marker is written the moment we decide
 *     to show it, so a second mount cannot replay it
 */

const SCRIPT = `(function(){
  /* tudo50: kill() ESCONDE o #nf-boot com uma classe — NUNCA o remove do
     DOM. O #nf-boot é um nó que o React renderizou e possui; tirá-lo por
     fora (removeChild no tudo48, el.remove() no tudo49) quebra a
     hidratação do React 19: na visita seguinte o script tira o nó
     durante o parse e o React, ao hidratar, não o encontra — o
     canHydrateInstance pula o <script> e "rouba" o primeiro div do app
     como se fosse o boot, a reconciliação dos filhos estoura em
     mismatch e a recuperação tenta remover um nó que já saiu do DOM —
     é o "Failed to execute 'removeChild' on 'Node'" que aparecia no
     login (o tudo49 trocou removeChild por remove(), mas remover por
     fora é o problema, não a API usada). Esconder com classe mantém o
     nó no DOM e o React hidrata normal; a animação CSS já termina em
     visibility:hidden, a classe é só o corte definitivo. A classe
     sobrevive à hidratação: o div não tem prop className, então o
     React não toca no atributo class. */
  function kill(){
    try {
      var el = document.getElementById('nf-boot');
      if (el) el.classList.add('nf-boot-gone');
    } catch (e) { /* o classList abaixo sempre roda */ }
    document.documentElement.classList.add('nf-ready');
  }
  try {
    var seen = sessionStorage.getItem('nf.intro');
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var player = /^\\/(?:app\\/)?(watch|play)(\\/|$)/.test(location.pathname);
    /* tudoTV5 (item 10): na TV o boot toca DE NOVO na Início logada. O
       nf.intro é por aba/sessão, então o boot que tocou no login (a
       mesma aba, antes do redirect) matava o da Início no ato: o
       primeiro quadro logado era o esqueleto — é por isso que o efeito
       existia na carga sem sessão e sumia na logada. A classe tv-mode
       já está no html na primeira tinta (o layout a põe no servidor),
       então o script a lê aqui. Fora da TV nada muda (uma vez por aba,
       como antes); no player e com reduced-motion continua matando. */
    var tv = document.documentElement.classList.contains('tv-mode');
    if ((seen && !tv) || calm || player) { kill(); return; }
    sessionStorage.setItem('nf.intro', '1');
  } catch (e) {
    /* private mode: still show it, the CSS timeout below cleans up */
  }
  window.setTimeout(kill, 1200); /* tudo54 (parte 3): 2,1s -> 1,2s — inspeção ao vivo 12:21 mediu ~5s de splash antes do login; reverte o tudo48 (0,9s -> 2,1s). A animação CSS foi reescalada junto (layout.tsx), então o efeito ainda toca até o fim, só mais rápido. */
})();`;

export function BootIntro({ posters = [], hidden = false }: { posters?: string[]; hidden?: boolean }) {
  return (
    <>
      {/* tudo58 (falha 2): logado, o splash NÃO aparece — o div nasce já
          com .nf-boot-gone (display:none na primeira tinta) e o usuário
          cai direto na Início, com o catálogo. O nó continua no DOM (a
          regra do tudo50 — nunca remover, só esconder — vale aqui
          também: o React hidrata com o nó presente). O tudo55 decidiu
          que o boot logado não ganha o mural TMDB (o mural é do
          visitante; o splash em si não é do painel) — e o preto+logo com
          "Carregando seu catálogo…" não pode ficar. Pular o splash é o
          único desfecho compatível com as duas decisões: sem preto+logo,
          sem mural inventado no boot logado, e a primeira coisa que o
          cliente vê é a arte do catálogo dele. O caminho deslogado não
          muda (mural + animação de 1,2 s).
          tudoTV3: exceção NA TV — o layout passa hidden=false para o
          logado quando detecta TV (mesma lista de UA do cliente, ou o
          header `x-nf-tv` do middleware com `?tv=1`) E há capas para o
          mural; aí o boot nasce visível e o script inline abaixo toca
          a abertura completa (~1,2 s) antes de esconder. Sem capas, o
          hidden continua true e o preto+logo não volta.
          tudoTV5 (item 10): duas causas matavam esse boot na prática —
          o `?tv=1` se perdia no redirect do login (afterAuth agora o
          carrega) e o `nf.intro` da aba, já marcado pelo boot do login,
          matava o da Início no ato (o script agora ignora o marcador
          quando `html.tv-mode` está presente). Sem as duas, o primeiro
          quadro logado era o esqueleto. */}
      <div id="nf-boot" aria-hidden="true" className={hidden ? "nf-boot-gone" : undefined}>
        {/* tudo55: mural de capas REAIS atrás da marca — só quando o layout
            passa capas (visitante deslogado). As 8 primeiras carregam
            ansiosas e com prioridade alta (tudo58 3b: a primeira fileira
            do mural no desktop tem 8 capas — antes eram só 4, e o resto
            da fileira esperava o carregamento preguiçoso); sem capas, o
            span nem existe e o boot fica o preto de sempre.
            O mural é só mais um filho do #nf-boot: o mecanismo de esconder
            (classe .nf-boot-gone, nunca remover o nó — tudo50) não muda,
            e o script inline abaixo continua exatamente igual. */}
        {posters.length > 0 && (
          <span className="nf-boot-wall" aria-hidden="true">
            {posters.map((src, i) => (
              <img
                key={`${i}-${src}`}
                src={src}
                alt=""
                /* tudoTV2: o mural é a PRIMEIRA tinta da TV — as 12 capas
                   carregam ansiosas com prioridade alta. Antes só as 8
                   primeiras eram eager e o resto lazy: na TV o mural só
                   completava aos ~6 s (as lazy esperavam a primeira tinta
                   e a prioridade baixa). São 12 imagens pequenas (w342
                   via proxy) — o custo de deixar todas eager é menor que
                   o mural pela metade na entrada. */
                loading="eager"
                fetchPriority="high"
                decoding="async"
              />
            ))}
          </span>
        )}
        <span className="nf-boot-glow" />
        {/* tudoTV2: brilho que só existe no modo TV (ver globals.css) —
            o logo ganha um reflexo vermelho que atravessa a tela. */}
        <span className="nf-boot-tv-shine" aria-hidden="true" />
        <span className="nf-boot-bars">
          <i />
          <i />
          <i />
        </span>
        <span className="nf-boot-word">CinePlus</span>
        <span className="nf-boot-rule" />
      </div>
      <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
    </>
  );
}
