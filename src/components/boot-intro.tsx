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
    if (seen || calm || player) { kill(); return; }
    sessionStorage.setItem('nf.intro', '1');
  } catch (e) {
    /* private mode: still show it, the CSS timeout below cleans up */
  }
  window.setTimeout(kill, 1200); /* tudo54 (parte 3): 2,1s -> 1,2s — inspeção ao vivo 12:21 mediu ~5s de splash antes do login; reverte o tudo48 (0,9s -> 2,1s). A animação CSS foi reescalada junto (layout.tsx), então o efeito ainda toca até o fim, só mais rápido. */
})();`;

export function BootIntro() {
  return (
    <>
      <div id="nf-boot" aria-hidden="true">
        <span className="nf-boot-glow" />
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
