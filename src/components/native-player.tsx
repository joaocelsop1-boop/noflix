"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FullscreenIcon,
  ChevronDownIcon,
  MuteIcon,
  PauseIcon,
  PlayIcon,
  ForwardIcon,
  RewindIcon,
  SubtitlesIcon,
  VolumeIcon,
} from "@/components/icons";
import { cn } from "@/lib/cn";
import { tvHistoryPushLayer, tvHistoryRemoveLayer } from "@/lib/tv-history";
import { decideSurfaceTap } from "@/lib/surface-tap";
import { ReportBrokenButton, type ReportBrokenInfo } from "@/components/report-broken-button";

/** tudoTV5 (item 6): o volume sobrevive ao play frio — guardado no
    localStorage a cada mudança e lido na abertura do player. Antes, cada
    título novo nascia com useState(2) e o volume voltava a 2. Escala 0–4
    (o ganho do Web Audio); fora do 0–4 ou sem valor guardado, volta a 2. */
const VOLUME_STORAGE_KEY = "cineplus:volume";
const DEFAULT_VOLUME = 2;
function readStoredVolume(): number {
  if (typeof window === "undefined") return DEFAULT_VOLUME;
  try {
    const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw === null) return DEFAULT_VOLUME;
    const value = Number(raw);
    return Number.isFinite(value)
      ? Math.min(4, Math.max(0, value))
      : DEFAULT_VOLUME;
  } catch {
    return DEFAULT_VOLUME;
  }
}

export type NativeSource = {
  /** the CDN itself — played straight from the viewer's IP */
  url: string;
  /** signed same-origin relay, used only if the CDN refuses the direct hit */
  proxy?: string;
  type: "hls" | "mp4";
  quality?: string;
  codec?: "h264" | "hevc" | "unknown";
  label: string;
};

/** Can this browser decode HEVC? Plenty of provider files are h265-only. */
function hevcSupported() {
  if (typeof document === "undefined") return true;
  try {
    const probe = document.createElement("video");
    return (
      probe.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') !== "" ||
      probe.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"') !== ""
    );
  } catch {
    return false;
  }
}

const fmt = (value: number) => {
  if (!Number.isFinite(value) || value < 0) return "0:00";
  const total = Math.floor(value);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
};

type Level = { index: number; label: string };

/**
 * CinePlus's own player.
 *
 * hls.js owns the transport, we own every pixel: Netflix-shaped controls,
 * resume, automatic (adaptive) quality, captions, PiP, fullscreen and
 * keyboard shortcuts. No third-party iframe, no someone else's menu, no ads
 * on top of the picture. tudo52: no manual quality selector — ABR only.
 */
export function NativePlayer({
  sources,
  title,
  startAt,
  autoPlay = true,
  onTick,
  onEnded,
  onError,
  onFirstFrame,
  onAutoplayBlocked,
  onNext,
  nextLabel,
  isPanel = false,
  poster,
  /** tudo51 (K1): re-resolver o stream no servidor (o pai re-chama
   * /api/stream) — sem ele, o "Tentar novamente" só reiniciava o <video>
   * nas mesmas URLs mortas. Só títulos do painel usam. */
  onRetry,
  /** tudo29: dados do título para o botão "Avisar que não funcionou" —
   * só aparece na tela de erro de reprodução, e só quando o dono
   * configurou o Telegram no admin (enabled=true). */
  report,
  /** tudo52: o Player (pai) fecha o menu aberto do player com o Escape —
   * o pai chama menuRef.current.closeMenu() antes de fechar o player, e
   * o Escape NÃO pode cair no router.back() com o menu aberto. */
  menuRef,
}: {
  sources: NativeSource[];
  title: string;
  startAt?: number | null;
  autoPlay?: boolean;
  /** tudo23: backdrop grande como fundo do player (16:9) antes do vídeo */
  poster?: string;
  onTick?: (state: { current: number; total: number }) => void;
  onEnded?: () => void;
  onError?: () => void;
  /** tudo55 (FALHA 1): o pai segura a arte dele até o primeiro quadro de
      verdade — avisa aqui (ver markFirstFrame), em vez de o pai adivinhar
      pelo nativeState "ready". */
  onFirstFrame?: () => void;
  /** tudoTV4 (frente B, 7a): o autoplay foi bloqueado (nem mudo o vídeo
      andou) — NÃO é 1º quadro: o pai só deixa o overlay transparente
      para o botão central de play aparecer, sem derrubar o overlay. */
  onAutoplayBlocked?: () => void;
  /** play the next episode — powers the Netflix-style end card */
  onNext?: () => void;
  nextLabel?: string;
  /** título do painel: sem servidor de reserva (não há embed) */
  isPanel?: boolean;
  /** tudo51 (K1): re-resolver o stream no servidor antes de tentar de novo */
  onRetry?: () => void;
  report?: (ReportBrokenInfo & { enabled: boolean }) | null;
  menuRef?: { current: { closeMenu: () => boolean } | null };
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<import("hls.js").default | null>(null);
  /**
   * Reforço de volume (Web Audio): o volume do <video> só vai até 1 (100%)
   * e o áudio do painel chega baixo. O GainNode amplifica até 4x (400%).
   * Criado uma única vez por elemento (createMediaElementSource só pode
   * ser chamado uma vez) e reutilizado em todas as trocas de fonte.
   *
   * O boost é ligado quando a reprodução começa (não só quando o usuário
   * toca nos controles): sem isso, quem assiste no autoplay nunca tinha
   * o reforço e o volume ficava baixo mesmo com o padrão em 150%.
   */
  const audioBoost = useRef<{ ctx: AudioContext; gain: GainNode } | null>(null);
  /** Ganho alvo (0 a 4). O slider de volume controla este valor. */
  const gainTarget = useRef(readStoredVolume());
  const ensureAudioBoost = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (!audioBoost.current) {
      try {
        const Ctx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const gain = ctx.createGain();
        gain.gain.value = gainTarget.current;
        ctx.createMediaElementSource(video).connect(gain);
        gain.connect(ctx.destination);
        audioBoost.current = { ctx, gain };
      } catch {
        audioBoost.current = null;
      }
    }
    const boost = audioBoost.current;
    if (boost) {
      if (boost.ctx.state === "suspended") void boost.ctx.resume().catch(() => undefined);
      boost.gain.gain.value = gainTarget.current;
    }
    // O volume do elemento fica em 1: o ganho é quem controla o volume.
    video.volume = 1;
  }, []);
  /**
   * tudo55 (FALHA 1): o primeiro quadro DE VERDADE — o 'playing' sozinho
   * não basta: ele dispara quando a reprodução começa, mas o quadro pode
   * ainda não ter sido apresentado (o tudo54 desmontava a arte no
   * 'playing' e o <video> preto aparecia). requestVideoFrameCallback só
   * dispara quando um quadro foi apresentado ao compositor — é o sinal
   * certo de que o vídeo está visível. Sem ele (Safari antigo), cai no
   * 'playing' direto. Também avisa o pai (onFirstFrame), que segura a
   * arte dele até aqui. Chamar de novo depois do 1º quadro é inofensivo
   * (setState idempotente).
   * tudoTV4 (frente B — overlay final limpo): o rVFC tem um teto de 2s —
   * se o vídeo já está tocando e o callback não chega (WebView/TV que
   * não apresenta o quadro por essa via), o 1º quadro é dado como certo:
   * sem o teto, o overlay do pai ("Carregando vídeo…") ficava no DOM
   * com o vídeo já tocando — foi o que a amostra ao vivo mostrou. O
   * rVFC normal dispara em milissegundos, então o teto não reabre o
   * preto do tudo54; só impede o overlay de ficar preso para sempre.
   */
  const markFirstFrame = useCallback(() => {
    const done = () => {
      setHasFrame(true);
      /* tudoTV5 (item 11): o prazo absoluto morre aqui — o 1º quadro
         chegou, o carregamento inicial terminou. */
      firstFrameRef.current = true;
      onFirstFrameRef.current?.();
    };
    const video = videoRef.current;
    if (!video) {
      done();
      return;
    }
    const rVFC = (
      video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: (now: number, metadata: unknown) => void) => number;
      }
    ).requestVideoFrameCallback;
    if (typeof rVFC === "function") {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        done();
      };
      const fallback = window.setTimeout(finish, 2000);
      try {
        rVFC.call(video, () => {
          window.clearTimeout(fallback);
          finish();
        });
        return;
      } catch {
        window.clearTimeout(fallback);
        /* cai no imediato abaixo */
      }
    }
    done();
  }, []);
  const videoEl = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    /* no `crossOrigin`: provider CDNs rarely send CORS headers, and a plain
       media load plays opaquely. And no Referer, which is exactly what their
       hotlink checks look at — React's typings just don't know the attribute. */
    if (node) node.setAttribute("referrerpolicy", "no-referrer");
  }, []);
  const shellRef = useRef<HTMLDivElement>(null);
  /** tudoTV5 (item 7): o botão play/pause — alvo do foco inicial do
      player no modo TV (ver o efeito de mount abaixo). */
  const playPauseRef = useRef<HTMLButtonElement>(null);
  const hideTimer = useRef<number | null>(null);
  const lastSaved = useRef(0);
  const recovery = useRef({ network: 0, media: 0, escalated: false });
  /**
   * Mid-playback stall watchdog (tudo12): the 25s load timeout only guards
   * the initial load. Once playback has started, a hung upstream leaves the
   * spinner on forever — currentTime stops advancing and nothing retries.
   * resumeOverride carries the position to resume at when the watchdog
   * reloads the same source; stallRef tracks freeze / recovery budget.
   */
  const resumeOverride = useRef<number | null>(null);
  /* tudo30: última posição conhecida da reprodução (atualizada a cada
     timeupdate) — é o que impede o filme de recomeçar do 0 quando o
     transporte recarrega: o watchdog e a escalada setam resumeOverride,
     mas um erro de rede ou uma troca de fonte que passe por outro caminho
     caía no startAt (ponto do resume inicial) ou no 0. Com a última
     posição conhecida, qualquer recarga retoma exatamente onde parou. */
  const lastKnownTime = useRef(0);
  /** tudo57 (FALHA 4): posição PRETENDIDA do último seek (±10s, barra,
      pular intro) — os cliques partem dela, não do currentTime lido na
      hora. Durante um seek o currentTime pode estar no meio do caminho
      (ou revertido após falha de Range no proxy): basear o próximo
      clique nele acumulava erro e até invertia o sentido. Limpa quando o
      seek pousa (onSeeked/onTime abaixo). */
  const seekTargetRef = useRef<number | null>(null);
  /** tudo57 (FALHA 4): quantas vezes o seek já foi reaplicado por ter
      pousado longe do alvo (máx 1 por clique — nunca corrige em loop). */
  const seekFixupsRef = useRef(0);
  /** tudo57 (FALHA 2): quantas vezes a fonte atual já foi recarregada
     no mesmo endereço (erro de rede no meio do filme) antes de escalar
     para a próxima fonte. Zera ao trocar de fonte/título e no retry. */
  const sameSourceRetriesRef = useRef(0);
  const stallRef = useRef({
    lastTime: 0,
    stalledSince: null as number | null,
    recoveries: 0,
    hasPlayed: false,
    cooldownUntil: 0,
  });
  /** tudo58 (FALHA 3): quando começou o seek atual — o watchdog não pode
      tratar uma busca lenta como trava (ver o intervalo abaixo). */
  const seekingSinceRef = useRef<number | null>(null);
  const failedRef = useRef(false);
  const onErrorRef = useRef(onError);
  /* tudo55 (FALHA 1): espelho do onFirstFrame — o handler de 'playing'
     vive numa closure antiga (efeito de listeners), igual ao onErrorRef. */
  const onFirstFrameRef = useRef(onFirstFrame);
  /* tudoTV4 (frente B, 7a): espelho do onAutoplayBlocked — mesmo motivo. */
  const onAutoplayBlockedRef = useRef(onAutoplayBlocked);
  useEffect(() => {
    onErrorRef.current = onError;
    onFirstFrameRef.current = onFirstFrame;
    onAutoplayBlockedRef.current = onAutoplayBlocked;
  }, [onError, onFirstFrame, onAutoplayBlocked]);
  /** tudoTV4 (frente B, 5): guarda de "nenhum byte na recarga" — armado
      pelo recoverStall do watchdog; o intervalo o vigia (ver abaixo). */
  const reloadGuardRef = useRef<{ at: number; buffered: number } | null>(null);
  /** tudoTV4 (frente B, 5): o escalate do transporte, para o watchdog
      disparar a escalada sem esperar o ciclo inteiro quando a recarga
      não recebe nenhum byte. */
  const escalateRef = useRef<(() => void) | null>(null);
  /** tudoTV5 (item 11): prazo absoluto do carregamento inicial — ver o
      efeito do prazo abaixo. firstFrameRef é "grudento": marca o 1º
      quadro DESTE título e só zera na troca de título/episódio (ou no
      retry manual), para o prazo nunca disparar no meio de um filme que
      já toca. autoplayBlockedRef é o espelho do estado de mesmo nome. */
  const firstFrameRef = useRef(false);
  const autoplayBlockedRef = useRef(false);
  /* tudo20: o watchdog do intervalo roda numa closure antiga, então espelha
     sourceIndex/playable em refs para ele ver a fonte atual. trialRef marca
     que a fonte atual veio do watchdog (troca por trava no meio) — se ela
     falhar no carregamento, o escalonamento volta para a fonte de onde
     veio em vez de mostrar erro. */
  const sourceIndexRef = useRef(0);
  /* inicializa vazio (playable é declarado abaixo) — o useEffect de
     sincronização o preenche antes de qualquer trava acontecer. */
  const playableRef = useRef<NativeSource[]>([]);
  const trialRef = useRef<{ from: number; to: number } | null>(null);

  const [sourceIndex, setSourceIndex] = useState(0);
  /** 0 = straight to the CDN, 1 = through our relay */
  const [attempt, setAttempt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  /** tudo54: o primeiro quadro já renderizou — enquanto não, a arte do
      título cobre o <video> (abaixo) em vez do quadro preto do boot. */
  const [hasFrame, setHasFrame] = useState(false);
  /** tudo55 (FALHA 1): a URL da arte quebrou (o proxy devolveu 404) — sem
      isso o <img> quebrado pintava nada sobre o <video> preto. Com a
      falha, some o <img> e fica só o wash em gradiente (abaixo) até o
      primeiro quadro. */
  const [posterBroken, setPosterBroken] = useState(false);
  useEffect(() => setPosterBroken(false), [poster]);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState<number>(readStoredVolume);
  const [muted, setMuted] = useState(false);
  /* Sincroniza o ganho de volume (0 a 4) com o estado do slider — e
     persiste o valor (tudoTV5, item 6): o próximo título lê daqui. */
  useEffect(() => {
    gainTarget.current = volume;
    const boost = audioBoost.current;
    if (boost) boost.gain.gain.value = volume;
    const video = videoRef.current;
    if (video) video.volume = 1;
    try {
      window.localStorage.setItem(VOLUME_STORAGE_KEY, String(volume));
    } catch {
      /* armazenamento indisponível (privado, TV) — o volume da sessão
         continua valendo; só não sobrevive ao reload. */
    }
  }, [volume]);
  const [chrome, setChrome] = useState(true);
  const [menu, setMenu] = useState<null | "captions" | "source" | "speed" | "audio">(null);
  /* tudo52: SEM seletor manual de qualidade — o hls.js fica sempre no ABR
     automático (startLevel -1, sem nunca fixar currentLevel). O menu de
     qualidade foi removido: o NodeX não tem um, e fixar nível manual era o
     que deixava títulos presos em 640x266. Não há mais estado `level` /
     `levels` / `activeLevel` — o transporte decide sozinho. */
  const [captionTracks, setCaptionTracks] = useState<Level[]>([]);
  const [caption, setCaption] = useState(-1);
  const [audioTracks, setAudioTracks] = useState<Level[]>([]);
  const [audio, setAudio] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [failed, setFailed] = useState(false);
  /** tudoTV4 (frente B, 7a): o autoplay foi bloqueado neste título — o
      botão central de play é o único caminho, e o spinner do filho pode
      aparecer mesmo sem quadro (o overlay do pai está transparente). */
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  /* tudoTV5 (item 11): espelho do autoplayBlocked para o prazo absoluto
     (o efeito do prazo vive numa closure antiga, igual ao watchdog). */
  useEffect(() => {
    autoplayBlockedRef.current = autoplayBlocked;
  }, [autoplayBlocked]);
  const [flash, setFlash] = useState<null | "back" | "forward">(null);
  /* tudo53 (GAP 2): aviso transitório curto junto aos controles — ex.:
     "Sem legendas neste vídeo" quando o L/C é apertado sem faixas.
     Reaproveita o padrão do `flash` (±10s): pill pequena sobre o vídeo,
     some sozinha, sem nenhum sistema novo de toast. */
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef(0);
  /** tudo58 (FALHA 3): o vídeo já tocou alguma vez neste título — é o
      que liga o spinner do filho nas recargas no meio do filme (abaixo):
      antes do 1º play, o overlay do pai é dono da tela e o filho não
      mostra nada. Zera com o título/episódio (efeito de sourceKey). */
  const [everPlayed, setEverPlayed] = useState(false);
  const [nextIn, setNextIn] = useState<number | null>(null);
  const [generation, setGeneration] = useState(0);
  /** tudoTV5 (item 11): re-arma o prazo absoluto no "Tentar novamente"
      manual (retryAll) — sem isto, um retry depois do prazo estourado
      ficaria sem prazo nenhum. */
  const [loadEpoch, setLoadEpoch] = useState(0);
  const nextFired = useRef(false);
  const tap = useRef({ at: 0, x: 0, timer: 0 });
  /** tudoTV5 (item 6): último keydown de volume — dedup do passo duplo. */
  const lastVolumeKeyRef = useRef({ key: "", at: 0 });

  /* drop h265-only files when this browser cannot decode them: a black screen
     is worse than starting on a lower resolution */
  const playable = useMemo(() => {
    const supportsHevc = hevcSupported();
    const keep = sources.filter((entry) => supportsHevc || entry.codec !== "hevc");
    return keep.length ? keep : supportsHevc ? sources : [];
  }, [sources]);

  /**
   * How each source is attempted, in order.
   *
   * hls.js fetches playlists with XHR, so a cross-origin CDN has to answer with
   * CORS headers — most of these hosts do not. The relay is same-origin, so HLS
   * goes through it first and only tries the CDN directly as a fallback.
   * A plain MP4 load is opaque to the browser and needs no CORS, so it goes
   * straight to the CDN (which is kind to residential IPs) and relays second.
   */
  const attempts = useMemo(
    () =>
      playable.map((entry) => {
        const relay = entry.proxy;
        const direct = entry.url;
        /* tudo19: sem duplicar a mesma URL — nas fontes do painel,
           url e proxy são a MESMA (stream.php), então tentar 2x era
           gastar 25s a mais no mesmo endereço morto antes de escalar
           para a próxima fonte. Para fontes com url ≠ proxy (CDN),
           nada muda: as duas tentativas continuam. */
        return entry.type === "hls"
          ? Array.from(new Set([relay, direct].filter(Boolean))) as string[]
          : Array.from(new Set([direct, relay].filter(Boolean))) as string[];
      }),
    [playable],
  );

  const sourceKey = useMemo(
    () => playable.map((entry) => `${entry.url}|${entry.proxy ?? ""}`).join("~"),
    [playable],
  );

  /* a new title means a new source list: start again from the first one */
  useEffect(() => {
    setSourceIndex(0);
    setAttempt(0);
    sameSourceRetriesRef.current = 0;
    /* tudo54: sem quadro do título novo ainda — a arte volta a cobrir o
       <video> até o primeiro quadro renderizar. */
    setHasFrame(false);
    setEverPlayed(false);
    setAutoplayBlocked(false);
    /* tudoTV5 (item 11): novo título/episódio — o prazo absoluto rearma. */
    firstFrameRef.current = false;
    reloadGuardRef.current = null;
    trialRef.current = null;
    resumeOverride.current = null;
    /* tudo58 (FALHA 3): a última posição conhecida é DO TÍTULO/EPISÓDIO
       atual — sem o reset, o episódio seguinte nascia na posição do
       anterior (o transporte retomava nela: `resumeAt` preferia
       lastKnown a startAt). O seek em voo também morre aqui: o alvo
       era do episódio anterior. Recarga da MESMA fonte (generation)
       não passa por aqui — lastKnown continua valendo para ela. */
    lastKnownTime.current = 0;
    seekTargetRef.current = null;
    seekFixupsRef.current = 0;
    seekingSinceRef.current = null;
    stallRef.current = {
      lastTime: 0,
      stalledSince: null,
      recoveries: 0,
      hasPlayed: false,
      cooldownUntil: 0,
    };
  }, [sourceKey]);

  /* ------------------------------------------------------------- transport */

  useEffect(() => {
    const video = videoRef.current;
    const source = playable[sourceIndex];
    const url = source ? (attempts[sourceIndex]?.[attempt] ?? null) : null;
    /* tudo54: nova tentativa/fonte — a arte volta a cobrir o <video> até
       o primeiro quadro desta tentativa (sem quadro preto na troca de
       fonte ou na recuperação de trava no meio do filme). */
    setHasFrame(false);
    if (!video) return;
    /* tudoTV4 (frente B — convergência): estado terminal — depois de
       failed, só o "Tentar novamente" (retryAll, que zera o failedRef
       antes de bumpar a generation) reinicia o transporte. Sem isto,
       qualquer bump de generation/sourceKey ressuscitava o player
       depois do erro e o overlay voltava a ciclar estados sem parar. */
    if (failedRef.current) return;
    if (!source || !url) {
      /* tudoTV5 (item 11): sem fonte para tentar (ex.: só HEVC e o
         navegador não decodifica — playable vazio — ou fonte sem URL nem
         proxy) o efeito saía em silêncio: sem timer, sem escalada, sem
         erro — e o overlay do pai ficava em "Carregando vídeo…" para
         sempre. Sem transporte, é falha terminal de uma vez. */
      failedRef.current = true;
      setFailed(true);
      onErrorRef.current?.();
      return;
    }

    let hls: import("hls.js").default | null = null;
    let cancelled = false;

    setWaiting(true);
    setFailed(false);
    setCaptionTracks([]);
    recovery.current = { network: 0, media: 0, escalated: false };

    /* stall recovery resumes where playback stopped (not where the title
       started): resumeOverride is set by the watchdog before it bumps the
       generation, and consumed once here. */
    /* tudo30: a posição de retomada NUNCA é 0 no meio do filme — a ordem
       é: override do watchdog/escalada → última posição conhecida
       (timeupdate) → ponto do "Continuar assistindo" (startAt) → 0 (só
       no início, quando nada tocou ainda). */
    const lastKnown = lastKnownTime.current > 0 ? lastKnownTime.current : null;
    const resumeAt =
      resumeOverride.current ?? lastKnown ?? (startAt && startAt > 20 ? startAt : 0);
    resumeOverride.current = null;
    let resumeRetryArmed = false;
    const nudgeResume = () => {
      if (!resumeAt) return;
      if (Number.isFinite(video.duration)) {
        if (Math.abs(video.currentTime - resumeAt) > 3) {
          video.currentTime = resumeAt;
        }
        return;
      }
      /* tudo30: a duração ainda não é conhecida (HLS: o manifesto chegou
         mas o elemento ainda não tem duration) — tenta de novo quando ela
         chegar, em vez de pular o seek em silêncio e começar do 0. */
      if (!resumeRetryArmed) {
        resumeRetryArmed = true;
        video.addEventListener("durationchange", nudgeResume, { once: true });
      }
    };

    const startPlayback = () => {
      if (!autoPlay) return;
      /* liga o reforço de volume junto com a reprodução: no autoplay
         ninguém toca nos controles, e sem esta chamada o ganho nunca
         era criado (o áudio ficava no volume 1.0 do elemento). */
      ensureAudioBoost();
      void video
        .play()
        .then(() => setWaiting(false))
        .catch(() => {
          /* most browsers only allow muted autoplay until a gesture */
          video.muted = true;
          setMuted(true);
          void video.play().catch(() => {
            setWaiting(false);
            /* tudoTV4 (frente B, 7a): autoplay bloqueado mesmo mudo — o
               vídeo ficou parado no 0:00 esperando o toque. NÃO é 1º
               quadro: disparar o onFirstFrame aqui derrubava o overlay
               do pai (e descartava o prefetch) antes de qualquer quadro,
               e o overlay voltava no próximo retry — era uma das fontes
               do piscar. O sinal separado só mostra o botão central de
               play; o 1º quadro continua sendo o gatilho do
               markFirstFrame quando tocar. */
            setAutoplayBlocked(true);
            onAutoplayBlockedRef.current?.();
          });
        });
    };

    /** timers + element listeners we have to detach ourselves */
    const stalls: { src?: number; manifest?: number } = {};
    let mediaErrorHandler: (() => void) | null = null;

    /**
     * Give up on this attempt: the CDN refused, so relay it; the relay refused,
     * so move to the next source; nothing left, so hand the page to the embeds.
     */
    const escalate = () => {
      if (recovery.current.escalated) return;
      recovery.current.escalated = true;
      /* tudo58 (FALHA 3): resumePosition — o currentTime cru aqui podia
         ser o ponto ANTIGO (seek revertido pelo proxy) e o filme voltava
         sozinho na troca de fonte. */
      const resumeAt = resumePosition();
      if (resumeAt !== null) resumeOverride.current = resumeAt;
      /* tudo21: a fonte atual veio do watchdog (troca por trava no meio) e
         não carregou — volta para a fonte de onde veio, na posição atual,
         em vez de mostrar erro. (tudo20 voltava sempre para o MP4 porque o
         MP4 era a 1ª fonte; no tudo22 o MP4 voltou a ser a 1ª fonte, então
         a volta é genérica: volta para trialRef.from.) */
      if (trialRef.current && sourceIndex === trialRef.current.to) {
        const back = trialRef.current.from;
        trialRef.current = null;
        /* tudo58 (FALHA 3): o segundo capture NÃO pode sobrescrever com 0 —
           antes, sem o guarda `> 0`, um currentTime 0 (HLS que nunca
           carregou) apagava a posição salva acima e o transporte recomeçava
           do 0:00. Só sobrescreve quando há posição de verdade. */
        const backAt = resumePosition();
        if (backAt !== null) resumeOverride.current = backAt;
        sameSourceRetriesRef.current = 0;
        setAttempt(0);
        setSourceIndex(back);
        return;
      }
      /* tudo57 (FALHA 2): a conexão com o painel/proxy pode morrer no
         meio do filme (o painel derruba a conexão e o elemento dispara
         'error'; o stall em 2:44 do Moana 2 foi assim) — reabrir o título
         provou que uma conexão NOVA toca. Antes, o 1º erro já escalava
         para o HLS, que o painel não serve para VOD (tudo22): 10s de
         manifesto morto e tela de erro, sem nunca tentar o MP4 de novo.
         Agora a fonte atual é recarregada na mesma posição 2x, com uma
         conexão nova (generation+1), antes de trocar de fonte. O
         resumeOverride acima já guardou a posição; o transporte retoma
         nela (ordem: override → última posição conhecida → startAt). */
      /* tudoTV4 (frente B, 4b): no HLS do painel (VOD) NÃO se gasta
         orçamento de retry — o painel não serve HLS para VOD (tudo22) e
         cada recarga ali é 10s de manifesto morto. As recargas vão para
         o MP4 (acima, antes de trocar de fonte); no HLS, uma só chance
         e escala direto para a próxima fonte — ou para o erro. Fora do
         painel (CDN/TMDB), o HLS pode funcionar e o retry continua. */
      if (sameSourceRetriesRef.current < 2 && !(isPanel && source.type === "hls")) {
        sameSourceRetriesRef.current += 1;
        setGeneration((value) => value + 1);
        return;
      }
      if (attempt + 1 < (attempts[sourceIndex]?.length ?? 1)) {
        sameSourceRetriesRef.current = 0;
        setAttempt(attempt + 1);
        return;
      }
      if (sourceIndex + 1 < playable.length) {
        sameSourceRetriesRef.current = 0;
        setSourceIndex((index) => index + 1);
        setAttempt(0);
        return;
      }
      /* tudoTV5 (item 11): a escalada terminal também trava o failedRef
         — antes só o setFailed(true) era chamado e o guarda do efeito de
         transporte (failedRef, tudoTV4) continuava aberto: um bump de
         generation depois do erro podia ressuscitar o player. O watchdog
         já fazia assim; aqui faltava. O retryAll continua sendo a única
         saída (ele zera o failedRef). */
      failedRef.current = true;
      setFailed(true);
      onError?.();
    };

    /* tudoTV4 (frente B, 5): o watchdog usa este escalate para a recarga
       morta (nenhum byte) sem esperar o ciclo inteiro — ver o intervalo
       abaixo. É reatribuído a cada tentativa; o cleanup do efeito não o
       zera (o watchdog checa failedRef antes de usar). */
    escalateRef.current = escalate;

    const bootstrap = async () => {
      /* hls.js first whenever it can drive the file: it is the only path that
         gives us a quality menu, audio tracks and clean error reporting. The
         element's own HLS path stays for iOS/Safari and for MP4. */
      if (source.type === "mp4") {
        /* the platform's own HLS/MP4 path (Safari, iOS): no hls.js involved, so
           the element itself has to tell us when a source is dead */
        mediaErrorHandler = () => escalate();
        video.addEventListener("error", mediaErrorHandler);
        /* tudo51 (K1): 1º timeout do MP4 25s -> 14s — o arquivo morto do
           painel segurava o usuário ~50s (25s MP4 + 25s HLS) antes do
           erro; agora escala para o HLS bem antes.
           tudoTV4 (frente B, 4a): na 1ª tentativa de um play FRIO, 30s —
           o 1º byte lento do painel leva ~30s (stream.php) e o timeout
           de 14s matava a tentativa antes dele chegar, queimando os
           retries em recargas que também morriam aos 14s. Só a 1ª
           tentativa (fonte 0, attempt 0, sem retry ainda) ganha a janela
           longa; as recargas voltam aos 14s. */
        const firstColdAttempt =
          sourceIndex === 0 && attempt === 0 && sameSourceRetriesRef.current === 0;
        stalls.src = window.setTimeout(() => {
          if (video.readyState < 2) escalate();
        }, firstColdAttempt ? 30_000 : 14_000);
        video.addEventListener(
          "playing",
          () => {
            window.clearTimeout(stalls.src);
            /* tudo21: a fonte de teste do watchdog tocou — virou a fonte
               real; se falhar depois, escala normal (não volta mais). */
            trialRef.current = null;
          },
          { once: true },
        );
        video.src = url;
        video.addEventListener("loadedmetadata", nudgeResume, { once: true });
        startPlayback();
        return;
      }

      /* tudo19 + tudo21: timeouts DUROS no caminho hls.js — o MP4 e o HLS
         nativo (Safari) têm o timeout de 25s que escala se não houver dado
         (readyState < 2), mas o caminho hls.js NÃO tinha nenhum: se o
         manifest não carregasse nem desse erro, o player ficava preso
         em "Conectando ao Painel…" para sempre (o retry interno do
         hls.js sozinho levava minutos). 25s, igual ao MP4; limpa no
         primeiro `playing`, igual ao MP4. No tudo21 o HLS era a 1ª fonte
         e o manifesto ganhou um timer PRÓPRIO de 10s (abaixo, em
         MEDIA_ATTACHED): sem manifesto em 10s, cai para o MP4 na hora.
         No tudo22 o MP4 voltou a ser a 1ª fonte (o painel não serve HLS
         para VOD) e o timer de 10s continua valendo quando o HLS entra
         como socorro. */
      stalls.src = window.setTimeout(() => {
        if (video.readyState < 2) escalate();
      }, 25_000);
      video.addEventListener(
        "playing",
        () => {
          window.clearTimeout(stalls.src);
          /* tudo21: a fonte de teste do watchdog tocou — virou a fonte
             real; se falhar depois, escala normal (não volta mais). */
          trialRef.current = null;
        },
        { once: true },
      );

      const module = await import("hls.js");
      const Hls = module.default;
      if (cancelled) return;

      if (!Hls.isSupported()) {
        /* Safari/iOS (or an ancient browser): the element plays HLS itself */
        if (!video.canPlayType("application/vnd.apple.mpegurl")) {
          escalate();
          return;
        }
        mediaErrorHandler = () => escalate();
        video.addEventListener("error", mediaErrorHandler);
        stalls.src = window.setTimeout(() => {
          if (video.readyState < 2) escalate();
        }, 25_000);
        video.src = url;
        video.addEventListener("loadedmetadata", nudgeResume, { once: true });
        startPlayback();
        return;
      }

      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        /* Netflix-style quality: open on the best rendition the source has and
           only step *down* if bandwidth cannot keep up. The old settings made
           hls.js guess 500 kbps, so every title started on the 640x266 variant
           (and stayed there, because the small buffer kept ABR conservative). */
        startLevel: -1,
        abrEwmaDefaultEstimate: 6_000_000,
        abrBandWidthFactor: 0.9,
        abrBandWidthUpFactor: 0.85,
        capLevelToPlayerSize: false,
        testBandwidth: true,
        backBufferLength: 30,
        /* tudo21: buffer AGRESSIVO, igual a um app nativo — o player baixa
           bem mais vídeo à frente (até ~4 min ou 120 MB) para o buffer
           nunca esvaziar no meio do filme quando a internet oscila. Antes
           era 60s/120s/60 MB. */
        maxBufferLength: 90,
        maxMaxBufferLength: 240,
        maxBufferSize: 120 * 1000 * 1000,
        manifestLoadingTimeOut: 8_000,
        levelLoadingTimeOut: 8_000,
        fragLoadingTimeOut: 20_000,
        /* tudo19: falhar RÁPIDO — o padrão do hls.js é retentar o
           manifest até 6x (até 64s) antes de dar erro fatal, e o
           ERROR handler ainda dava 2x startLoad (cada um com o seu
           ciclo de 6 retries). Um manifest morto segurava o player
           por minutos em "Conectando ao Painel…". Com 1 retry o
           manifest morto vira erro fatal em ~25s, e o timeout duro
           abaixo garante a escalada de qualquer jeito. */
        manifestLoadingMaxRetry: 1,
        manifestLoadingRetryDelay: 1_000,
        manifestLoadingMaxRetryTimeout: 10_000,
        levelLoadingMaxRetry: 1,
        levelLoadingRetryDelay: 1_000,
        levelLoadingMaxRetryTimeout: 10_000,
        fragLoadingMaxRetry: 2,
        fragLoadingRetryDelay: 1_000,
        fragLoadingMaxRetryTimeout: 30_000,
        /* The CDNs hotlink on Referer, and a browser never lets us clear it on an
           XHR — but it does honour `referrerPolicy`. `context.url` is often a
           *relative* /api/hls path, and `new Request()` throws on those, which
           silently killed every playlist; resolve it against the page first. */
        fetchSetup: (context: { url: string }, initParams: RequestInit) =>
          new Request(new URL(context.url, window.location.href).toString(), {
            ...initParams,
            referrerPolicy: "no-referrer",
            credentials: "omit",
          }),
      });

      hlsRef.current = hls;
      hls.attachMedia(video);
      /* tudo30: o seek de retomada também no loadedmetadata — no
         MANIFEST_PARSED a duração do elemento pode ainda não existir. */
      video.addEventListener("loadedmetadata", nudgeResume, { once: true });

      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        hls?.loadSource(url);
        /* tudo21: timeout DURO de 10s no MANIFESTO — se a playlist .m3u8 não
           chegar nesse tempo (painel sem HLS para VOD, ou painel lento),
           cai para o MP4 na hora em vez de ficar preso em "Conectando…".
           É o que faltava no tudo18: lá o manifesto podia retentar por
           minutos. O timer de 25s (primeiro dado) continua valendo depois
           do manifesto carregado. */
        stalls.manifest = window.setTimeout(() => {
          if (!cancelled) escalate();
        }, 10_000);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        window.clearTimeout(stalls.manifest);
        /* tudo52: o manifesto continua sendo lido (é ele que dispara o
           play), mas as renditions NÃO viram menu — qualidade é sempre
           automática (ABR). O hls.js já nasce em startLevel -1. */
        nudgeResume();
        startPlayback();
      });
      hls.on(
        Hls.Events.AUDIO_TRACKS_UPDATED,
        (_event: unknown, data: { audioTracks: Array<{ name?: string; lang?: string }> }) => {
          setAudioTracks(
            data.audioTracks.map((track, index) => ({
              index,
              label: track.name || track.lang?.toUpperCase() || `Audio ${index + 1}`,
            })),
          );
        },
      );
      hls.on(
        Hls.Events.SUBTITLE_TRACKS_UPDATED,
        (_event: unknown, data: { subtitleTracks: Array<{ name?: string; lang?: string }> }) => {
          setCaptionTracks(
            data.subtitleTracks.map((track, index) => ({
              index,
              label: track.name || track.lang || `Track ${index + 1}`,
            })),
          );
        },
      );
      const escalateInside = escalate;

      hls.on(Hls.Events.ERROR, (_event: unknown, data: { fatal: boolean; type: string }) => {
        if (!data.fatal || !hls) return;
        /* a few recoveries per source, then hand over to the next one — never
           retry the same dead manifest forever */
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (recovery.current.network < 2) {
            recovery.current.network += 1;
            hls.startLoad();
            return;
          }
          escalateInside();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          if (recovery.current.media < 2) {
            recovery.current.media += 1;
            hls.recoverMediaError();
            return;
          }
          escalateInside();
          return;
        }
        escalateInside();
      });
    };

    void bootstrap();

    return () => {
      cancelled = true;
      window.clearTimeout(stalls.src);
      window.clearTimeout(stalls.manifest);
      if (mediaErrorHandler) video.removeEventListener("error", mediaErrorHandler);
      hlsRef.current = null;
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, sourceIndex, attempt, generation]);

  /**
   * tudoTV5 (item 11): prazo ABSOLUTO do carregamento inicial — 120s.
   *
   * A cadeia normal já termina sozinha (MP4 frio 30s + 2 recargas de 14s
   * + HLS 10s por tentativa ≈ 78s no pior caso do painel; cada tentativa
   * tem o seu timer e a escalada acaba em erro). Mas a cadeia só termina
   * se TODOS os caminhos tiverem timer — o 3º play frio de Academia
   * ficou ~30s em "Carregando vídeo…" 0:00 sem chegar ao fim, e um
   * caminho sem timer (ou uma escalada que não dispara) deixava o overlay
   * parado para sempre. Este prazo não depende de nenhum timer do
   * transporte: 120s sem 1º quadro e sem falha, o overlay chega ao estado
   * final — tela de erro de uma vez (o pai mostra "Tentar novamente" no
   * painel, ou cai para o embed fora dele). 120s passa folgado do pior
   * caso legítimo do painel (78s), então não corta play frio lento que
   * ia dar certo. Não rearma por tentativa (as recargas bumpam
   * generation, não sourceKey/loadEpoch) — é absoluto desde o início da
   * carga. Não dispara depois do 1º quadro (firstFrameRef é grudento)
   * nem com o autoplay bloqueado (ali o estado final é o botão central
   * de play, esperando o toque — não é erro).
   */
  useEffect(() => {
    if (firstFrameRef.current || failedRef.current) return;
    const id = window.setTimeout(() => {
      if (firstFrameRef.current || failedRef.current || autoplayBlockedRef.current)
        return;
      failedRef.current = true;
      setFailed(true);
      onErrorRef.current?.();
    }, 120_000);
    return () => window.clearTimeout(id);
  }, [sourceKey, loadEpoch]);

  /* --------------------------------------------------------------- listeners */

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const sync = () => {
      setTime(video.currentTime);
      setDuration(Number.isFinite(video.duration) ? video.duration : 0);
      const ranges = video.buffered;
      if (ranges.length) setBuffered(ranges.end(ranges.length - 1));
    };
    const onPlay = () => {
      setPlaying(true);
      setWaiting(false);
      /* retoma o AudioContext se a política de autoplay o suspendeu */
      ensureAudioBoost();
    };
    const onPause = () => setPlaying(false);
    const onWaiting = () => setWaiting(true);
    const onPlaying = () => {
      setWaiting(false);
      setEverPlayed(true);
      /* tudoTV4 (frente B, 5/7a): tocou — a recarga recebeu bytes (o
         guarda de nenhum-byte morre) e o bloqueio de autoplay acabou. */
      reloadGuardRef.current = null;
      setAutoplayBlocked(false);
      ensureAudioBoost();
      /* tudo55 (FALHA 1): a arte só sai quando o quadro foi apresentado
         (requestVideoFrameCallback dentro do markFirstFrame) — o 'playing'
         sozinho deixava o <video> preto aparecer. */
      markFirstFrame();
    };
    const onVolume = () => {
      // O volume do elemento fica sempre em 1 (o ganho do Web Audio é quem
      // controla o volume) — aqui só sincroniza o mudo.
      setMuted(video.muted);
    };
    const onEnded = () => {
      setPlaying(false);
      onTick?.({ current: video.duration || 0, total: video.duration || 0 });
      onEnded?.();
    };
    /* tudo57 (FALHA 4): o seek terminou longe do alvo (o proxy/painel
       ou o HLS pousou o vídeo noutro ponto — foi o salto 6:23 → 15:37) —
       reaplica o alvo UMA vez; se pousar certo (ou a correção já foi
       usada), limpa o alvo pendente. */
    const onSeeked = () => {
      const target = seekTargetRef.current;
      if (target === null) return;
      if (Math.abs(video.currentTime - target) > 2 && seekFixupsRef.current < 1) {
        seekFixupsRef.current += 1;
        video.currentTime = target;
        return;
      }
      seekTargetRef.current = null;
    };
    const onTime = () => {
      /* tudo30: marca a última posição conhecida — é ela que o transporte
         usa para retomar se recarregar no meio do filme. */
      if (Number.isFinite(video.currentTime) && video.currentTime > 0) {
        lastKnownTime.current = video.currentTime;
      }
      /* tudo57 (FALHA 4): o seek pousou no alvo — o próximo clique pode
         partir da posição real de novo. Só limpa perto do alvo: longe
         dele, o alvo pretendido continua valendo para o próximo clique. */
      if (
        seekTargetRef.current !== null &&
        Math.abs(video.currentTime - seekTargetRef.current) < 1.5
      ) {
        seekTargetRef.current = null;
      }
      sync();
      const now = Date.now();
      if (onTick && now - lastSaved.current > 5000) {
        lastSaved.current = now;
        onTick({ current: video.currentTime, total: video.duration || 0 });
      }
    };

    /* tudoTV4 (frente B, 6c): erro/esvaziamento do elemento derruba o
       estado de "tocando" — sem isto, o botão ficava preso em "Pausar"
       com o vídeo morto (o 'pause' nem sempre dispara no erro). O
       escalate do transporte (efeito acima) continua dono da troca de
       fonte; aqui só o estado do botão. */
    const onErrorEl = () => setPlaying(false);
    const onEmptied = () => setPlaying(false);

    video.addEventListener("timeupdate", onTime);
    video.addEventListener("progress", sync);
    video.addEventListener("durationchange", sync);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("volumechange", onVolume);
    video.addEventListener("ended", onEnded);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onErrorEl);
    video.addEventListener("emptied", onEmptied);

    return () => {
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("progress", sync);
      video.removeEventListener("durationchange", sync);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("volumechange", onVolume);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onErrorEl);
      video.removeEventListener("emptied", onEmptied);
    };
  }, [onTick, onEnded, markFirstFrame]);

  /* playback speed, remembered across episodes */
  useEffect(() => {
    const stored = Number(window.localStorage.getItem("nf.speed"));
    if (Number.isFinite(stored) && stored >= 0.5 && stored <= 2) setSpeed(stored);
  }, []);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
    try {
      window.localStorage.setItem("nf.speed", String(speed));
    } catch {
      /* private mode */
    }
  }, [speed]);

  useEffect(() => {
    if (hlsRef.current) hlsRef.current.audioTrack = audio;
  }, [audio]);

  /* mirror failed into a ref so the stall watchdog (interval) sees it */
  useEffect(() => {
    failedRef.current = failed;
  }, [failed]);

  /* espelha a fonte atual para o watchdog (closure do intervalo) */
  useEffect(() => {
    sourceIndexRef.current = sourceIndex;
  }, [sourceIndex]);
  useEffect(() => {
    playableRef.current = playable;
  }, [playable]);

  /**
   * tudo58 (FALHA 3): de onde retomar uma recarga no meio do filme — o
   * playhead NUNCA pode voltar sozinho. Ordem:
   *   1. alvo do seek em voo (o usuário pediu 9:30 e a busca ainda não
   *      pousou — a posição atual do elemento pode ser o ponto ANTIGO
   *      para onde a busca reverteu quando o Range do proxy falhou);
   *   2. posição atual do elemento;
   *   3. última posição conhecida (timeupdate).
   * null = nada conhecido (carga inicial) — nunca 0 no meio do filme.
   */
  const resumePosition = useCallback((): number | null => {
    const target = seekTargetRef.current;
    if (target !== null && Number.isFinite(target) && target >= 0) return target;
    const video = videoRef.current;
    if (video && Number.isFinite(video.currentTime) && video.currentTime > 0) {
      return video.currentTime;
    }
    if (lastKnownTime.current > 0) return lastKnownTime.current;
    return null;
  }, []);

  /** reload the same source at the last known position (stall recovery) */
  const recoverStall = useCallback(() => {
    /* tudo58 (FALHA 3): usa resumePosition — o currentTime cru podia ser
       o ponto ANTIGO (seek revertido) ou 0 (elemento recém-recarregado),
       e o filme voltava sozinho. */
    const at = resumePosition();
    if (at !== null) resumeOverride.current = at;
    /* tudoTV4 (frente B, 5): arma o guarda de nenhum-byte — se a recarga
       não receber nada em 5s, o watchdog escala sem esperar o ciclo. */
    const video = videoRef.current;
    reloadGuardRef.current = {
      at: Date.now(),
      buffered:
        video && video.buffered.length
          ? video.buffered.end(video.buffered.length - 1)
          : 0,
    };
    setGeneration((value) => value + 1);
  }, [resumePosition]);

  /**
   * tudo21: trava no MEIO da reprodução — troca para a PRÓXIMA fonte na
   * posição atual (tudo20 só trocava MP4→HLS porque o MP4 era a 1ª fonte;
   * a troca é genérica: MP4 travou → tenta o HLS; HLS travou → não há
   * próxima, recarrega). No tudo22 o MP4 voltou a ser a 1ª fonte (o
   * painel não serve HLS para VOD). Devolve false se não houver próxima
   * fonte para tentar.
   */
  const switchStallToNext = useCallback(() => {
    const list = playableRef.current;
    const current = list[sourceIndexRef.current];
    /* tudoTV4 (frente B, 4b): no painel (VOD), o HLS é morto (tudo22) —
       a troca por trava NÃO pode pousar nele: pula fontes HLS e, sem
       outra fonte, devolve false para o chamador recarregar o MP4. */
    const nextIndex = list.findIndex(
      (entry, i) => i > sourceIndexRef.current && !(isPanel && entry.type === "hls"),
    );
    if (!current || nextIndex < 0) return false;
    /* tudo58 (FALHA 3): idem recoverStall — resumePosition, nunca o
       currentTime cru (seek revertido) nem 0. */
    const at = resumePosition();
    if (at !== null) resumeOverride.current = at;
    trialRef.current = { from: sourceIndexRef.current, to: nextIndex };
    setAttempt(0);
    setSourceIndex(nextIndex);
    setGeneration((value) => value + 1);
    return true;
  }, [resumePosition, isPanel]);

  /**
   * Mid-playback stall watchdog (tudo20, generalizado no tudo21): se
   * currentTime congela ~5s enquanto o vídeo deveria tocar, a 1ª e a 2ª
   * vez recarregam a mesma fonte na última posição (conexão nova — é o
   * que recupera a trava do painel/proxy, tudo57 FALHA 2); na 3ª trava
   * troca para a OUTRA fonte (MP4 travou → HLS; HLS travou → não há
   * outra, recarrega). Até 4 recuperações automáticas, com 8s de
   * cooldown entre elas; depois disso, mostra a tela de falha. Antes
   * eram 3 recuperações e a troca para o HLS (morto para VOD) já vinha
   * na 2ª — o filme morria sem nunca tentar o MP4 de novo.
   * tudoTV4 (frente B, 5): detecção 8s → 5s, cooldown 15s → 8s — a trava
   * de 27s do Moana 2 em 2:35 passava 2 ciclos inteiros do watchdog
   * antigo antes de qualquer reação; mais o guarda de nenhum-byte
   * abaixo, que escala a recarga morta sem esperar o ciclo.
   */
  useEffect(() => {
    const id = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || failedRef.current) return;
      if (video.paused || video.ended) {
        stallRef.current.stalledSince = null;
        return;
      }
      const now = Date.now();
      if (now < stallRef.current.cooldownUntil) return;
      /* tudoTV4 (frente B, 5): guarda de "nenhum byte recebido" durante
         a recarga — o recoverStall armou reloadGuardRef; se em 5s o
         elemento continua sem dado (readyState < 2) e o buffer não
         cresceu além do playhead, a recarga está morta: escala na hora
         (o escalate recarrega/troca de fonte) sem esperar o ciclo de
         5s do watchdog. Dispara uma só vez por recarga. */
      const guard = reloadGuardRef.current;
      if (guard) {
        const bufferedEnd = video.buffered.length
          ? video.buffered.end(video.buffered.length - 1)
          : 0;
        if (now - guard.at >= 5_000) {
          reloadGuardRef.current = null;
          if (video.readyState < 2 && bufferedEnd <= video.currentTime + 0.5) {
            escalateRef.current?.();
            return;
          }
        } else if (bufferedEnd > guard.buffered + 0.5) {
          /* bytes chegaram — a recarga vive, o guarda morre. */
          reloadGuardRef.current = null;
        }
      }
      /* tudo58 (FALHA 3): buscando NÃO é travado — durante um seek o
         currentTime fica parado no alvo enquanto o proxy/painel busca o
         novo trecho, e o watchdog recarregava o transporte no meio da
         busca: a recarga retomava na posição ANTIGA (seek revertido) e o
         tempo voltava sozinho (9:30 → 8:56). Enquanto seeking, o relógio
         da trava nem começa. Só depois de 25s buscando sem sair do lugar
         é que a busca é tratada como trava — e a recarga retoma no ALVO
         do seek (resumePosition), nunca atrás dele. */
      if (video.seeking) {
        if (seekingSinceRef.current === null) seekingSinceRef.current = now;
        if (now - seekingSinceRef.current < 25_000) {
          stallRef.current.lastTime = video.currentTime;
          stallRef.current.stalledSince = null;
          return;
        }
      } else {
        seekingSinceRef.current = null;
      }
      if (video.currentTime > 0) {
        stallRef.current.hasPlayed = true;
        lastKnownTime.current = video.currentTime;
      }
      if (!stallRef.current.hasPlayed) return;
      if (Math.abs(video.currentTime - stallRef.current.lastTime) > 0.05) {
        stallRef.current.lastTime = video.currentTime;
        stallRef.current.stalledSince = null;
        return;
      }
      if (stallRef.current.stalledSince === null) {
        stallRef.current.stalledSince = now;
        return;
      }
      if (now - stallRef.current.stalledSince >= 5_000) {
        if (stallRef.current.recoveries < 4) {
          stallRef.current.recoveries += 1;
          stallRef.current.stalledSince = null;
          stallRef.current.cooldownUntil = now + 8_000;
          /* tudo57 (FALHA 2): 3ª trava em diante tenta a OUTRA fonte
             (segmentada, com retry). Antes era a 2ª — e para VOD do
             painel o HLS é morto, então a troca só queimava a chance de
             recarregar o MP4 com uma conexão nova. Se não houver outra,
             recarrega a mesma fonte. */
          if (stallRef.current.recoveries >= 3 && switchStallToNext()) {
            return;
          }
          recoverStall();
        } else {
          stallRef.current.stalledSince = null;
          failedRef.current = true;
          setFailed(true);
          onErrorRef.current?.();
        }
      }
    }, 2000);
    return () => window.clearInterval(id);
  }, [recoverStall, switchStallToNext]);

  /* user picks a caption track → apply it to the engine */
  useEffect(() => {
    if (!hlsRef.current) return;
    hlsRef.current.subtitleTrack = caption;
  }, [caption]);

  /* Netflix-style end card: offer the next episode during the last 25s */
  useEffect(() => {
    if (!onNext || !duration) {
      setNextIn(null);
      return;
    }
    const left = duration - time;
    if (left > 25 || left < 0) {
      setNextIn(null);
      return;
    }
    setNextIn(Math.max(0, Math.ceil(left)));
  }, [duration, time, onNext]);

  useEffect(() => {
    if (nextIn !== 0 || nextFired.current || !onNext) return;
    nextFired.current = true;
    onNext();
  }, [nextIn, onNext]);

  useEffect(() => {
    nextFired.current = false;
    setNextIn(null);
  }, [sourceKey]);

  /* ---------------------------------------------------------------- controls */

  const poke = useCallback(() => {
    setChrome(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setChrome(false), 2800);
  }, []);

  /* tudo53 (GAP 2): mostra o aviso transitório e o esconde sozinho em
     2s — tempo de ler a frase. Apertar de novo reinicia o timer. */
  const showNotice = useCallback(
    (message: string) => {
      setNotice(message);
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
      noticeTimer.current = window.setTimeout(() => setNotice(null), 2000);
      poke();
    },
    [poke],
  );

  useEffect(() => {
    poke();
    return () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
  }, [poke]);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    /* tudoTV4 (frente B, 6a): com a tela de erro aberta (failed), o botão
       não alterna nada — igual ao handler de teclado, que já retornava
       cedo com failed. Sem isto, o play/pause ficava preso em "Pausar"
       sobre o erro (o video.play() falhava em silêncio e o estado
       `playing` nunca caía). */
    if (failedRef.current) return;
    ensureAudioBoost();
    if (video.paused)
      void video.play().catch(() => {
        /* tudoTV4 (frente B, 6b): o play falhou — o botão volta para
           "Assistir" em vez de ficar preso em "Pausar". */
        setPlaying(false);
      });
    else video.pause();
  }, [ensureAudioBoost]);

  /* tudo57 (FALHA 4): o ±10s parte SEMPRE do alvo pretendido, não do
     currentTime lido na hora — durante um seek (ou com o seek anterior
     revertido por falha de Range no proxy) o currentTime lido está no
     meio do caminho: 5 cliques rápidos acumulavam o erro e o −10s até
     andava para frente (6:23 → 15:37 no teste ao vivo). O alvo persiste
     até o seek pousar (onSeeked/onTime) — cada clique soma exatamente
     ±10s a partir dele. O teto superior só vale com duração conhecida:
     `video.duration || 0` mandava o vídeo para 0:00 quando a duração
     ainda era NaN (logo após um recarregamento do transporte). */
  const seekBy = useCallback((delta: number) => {
    const video = videoRef.current;
    if (!video) return;
    const base = seekTargetRef.current ?? video.currentTime;
    if (!Number.isFinite(base)) return;
    const dur = video.duration;
    const max = Number.isFinite(dur) && dur > 0 ? dur : Number.POSITIVE_INFINITY;
    const target = Math.min(Math.max(base + delta, 0), max);
    seekTargetRef.current = target;
    seekFixupsRef.current = 0;
    /* tudo58 (FALHA 4): o relógio mostra o alvo NA HORA — antes, o tempo
       exibido só mudava no próximo timeupdate, e numa busca lenta ele
       ficava parado ~5s (o 2º clique parecia não ter feito nada). Se a
       busca reverter, o timeupdate corrige a leitura sozinho. */
    setTime(target);
    video.currentTime = target;
  }, []);

  const seekTo = useCallback((ratio: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    const target = Math.max(0, Math.min(1, ratio)) * video.duration;
    seekTargetRef.current = target;
    seekFixupsRef.current = 0;
    /* tudo58 (FALHA 4): idem seekBy — leitura imediata no alvo. */
    setTime(target);
    video.currentTime = target;
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    ensureAudioBoost();
    video.muted = !video.muted;
    if (!video.muted && volume === 0) setVolume(2);
  }, [ensureAudioBoost, volume]);

  const toggleFullscreen = useCallback(() => {
    const shell = shellRef.current;
    if (!shell) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void shell.requestFullscreen?.().catch(() => undefined);
  }, []);

  const togglePip = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      /* unsupported */
    }
  }, []);

  /* tudo52: espelho do menu aberto — o pai (Player) fecha o menu com o
     Escape antes de fechar o player, e precisa saber se há menu aberto
     sem depender da ordem de registro dos listeners de teclado. */
  const menuOpenRef = useRef(menu);
  useEffect(() => {
    menuOpenRef.current = menu;
  }, [menu]);
  useEffect(() => {
    if (!menuRef) return;
    menuRef.current = {
      closeMenu: () => {
        if (menuOpenRef.current === null) return false;
        setMenu(null);
        return true;
      },
    };
    return () => {
      menuRef.current = null;
    };
  }, [menuRef]);

  /* tudoTV2: o menu do player nativo (fonte/legendas/velocidade/áudio)
     é uma camada do Voltar — o Back fecha o menu antes de sair do
     player (menu → player → detalhe). Só no modo TV (classe tv-mode);
     fora dele, nada muda. Fechar por UI/Escape só tira da pilha. */
  useEffect(() => {
    if (!document.documentElement.classList.contains("tv-mode")) return;
    if (menu) tvHistoryPushLayer("native-menu", "menu", () => setMenu(null));
    else tvHistoryRemoveLayer("native-menu");
    return () => tvHistoryRemoveLayer("native-menu");
  }, [menu]);

  /** tudo52 (NodeX: L ou C): liga/desliga a legenda — alterna entre a
   * primeira faixa disponível e Off.
   * tudo53 (GAP 2): sem faixa, o botão continua visível (desabilitado) e
   * o L/C mostra "Sem legendas neste vídeo" em vez de não fazer nada —
   * o stream do painel não traz faixas separadas, então esconder o
   * controle parecia botão quebrado. */
  const toggleCaptions = useCallback(() => {
    if (captionTracks.length === 0) {
      showNotice("Sem legendas neste vídeo");
      return;
    }
    const next = caption === -1 ? captionTracks[0].index : -1;
    if (next === -1 && videoRef.current) {
      /* caminho HLS nativo (Safari): desliga as textTracks do elemento,
         igual ao que a opção "Off" do menu já fazia. */
      const tracks = videoRef.current.textTracks;
      for (let i = 0; i < tracks.length; i++) tracks[i].mode = "disabled";
    }
    setCaption(next);
    poke();
  }, [caption, captionTracks, poke, showNotice]);

  /* tudoTV5 (item 7): foco inicial do player SEMPRE no play/pause.
     A corrida: ao abrir o player, o "Assistir Agora" (o [data-tv-primary]
     do detalhe) desmonta e o foco cai no body; o provider de TV refoca
     em ~120ms — mas o NativePlayer só monta quando o stream resolve
     (segundos depois), então nesse instante NÃO existe [data-tv-primary]
     no player e o provider cai no 1º candidato, o "Voltar". Quando o
     NativePlayer monta, o foco já é válido e nada mais o move — por isso
     o foco caía no "Voltar" só às vezes (resolve rápido = primary a tempo;
     resolve lento = Voltar). O mount do NativePlayer é o instante exato
     em que o botão passa a existir: focar aqui fecha a corrida sem tocar
     no provider (ele só age com o foco perdido — o foco aqui é válido e
     ele registra como último conhecido; o observer dele só refoca
     escopos NOVOS, e o do player já é conhecido). Só no modo TV; fora
     dele, nada muda. Não rouba o foco de fora do player. */
  useEffect(() => {
    if (!document.documentElement.classList.contains("tv-mode")) return;
    const button = playPauseRef.current;
    if (!button) return;
    const active = document.activeElement as HTMLElement | null;
    if (active === button) return;
    if (active && active !== document.body && !shellRef.current?.contains(active)) return;
    button.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      /* tudo34: com a tela de erro de reprodução aberta (failed), nenhum
         atalho do player pode roubar as teclas — o Espaço era interceptado
         aqui (preventDefault + toggle) e o botão focado nunca ativava, e
         o Tab/Enter também não chegava. Com failed, as teclas vão direto
         para os botões da tela de erro ("Tentar novamente" / "Avisar"). */
      if (failed) return;
      /* tudoTV: com o sheet de episódios ou o menu de opções aberto NO
         MODO TV, as teclas pertencem aos botões focados (o motor espacial
         navega por eles) — o seek/volume daqui não pode disparar junto.
         Só no modo TV (classe tv-mode): no desktop o comportamento é o
         de sempre. */
      if (
        document.documentElement.classList.contains("tv-mode") &&
        document.querySelector("[data-tv-player-overlay]")
      )
        return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      /* tudoTV2: OK (Enter) do controle remoto = play/pause no player.
         Só no modo TV: fora dele, o Enter no desktop não muda nada.
         Com o foco num botão de controle, a ativação nativa vence (o
         Enter já clica o botão sozinho — nada aqui, sem duplicar); com o
         foco na área do vídeo/body, o Enter alterna play/pause (o Espaço
         já fazia isso; o OK não fazia nada). O overlay aberto (sheet/
         menu) já retornou lá em cima — aqui o player é dono do Enter. */
      if (
        event.key.toLowerCase() === "enter" &&
        document.documentElement.classList.contains("tv-mode")
      ) {
        if (
          target &&
          (target.closest("button, a, input, select, textarea, [role='button']") ||
            target.closest("[data-tv-card]"))
        )
          return;
        event.preventDefault();
        toggle();
        return;
      }
      switch (event.key.toLowerCase()) {
        case " ":
        case "k":
          event.preventDefault();
          toggle();
          break;
        case "arrowright":
          seekBy(10);
          poke();
          break;
        case "arrowleft":
          seekBy(-10);
          poke();
          break;
        case "f":
          toggleFullscreen();
          break;
        case "m":
          toggleMute();
          break;
        case "j":
          seekBy(-10);
          poke();
          break;
        /* tudo52: L e C são LEGENDA (NodeX) — antes o L avançava 10s
           (atalho do YouTube) e não havia como ligar a legenda pelo
           teclado. O avanço continua em → (e no botão +10s). */
        case "l":
        case "c":
          toggleCaptions();
          break;
        /* tudoTV2: passo de volume 0,1 → 0,4 por toque (escala 0–4, ou
           seja, 10% por toque na escala 0–100): 0,1 era 2,5% por toque
           e subir o volume do 0 ao máximo levava 40 toques. O slider de
           ponteiro continua com o passo fino (0,05); só as teclas ↑/↓
           mudam.
           tudoTV5 (item 6): UM passo por pressão — o teste ao vivo mediu
           +0,4 e depois +0,8 num só toque. Não há um segundo handler de
           volume no código (o provider de TV devolve as setas ao player
           e o pai não toca em volume): o passo duplo vinha de keydowns
           repetidos do mesmo toque — `event.repeat` (tecla segurada, ou
           o controle/WebView da TV que redispara o keydown) e um segundo
           keydown idêntico com repeat=false. O handler contava cada um.
           Agora repetição é ignorada e um segundo keydown igual dentro
           de 120ms também (um toque humano não repete a mesma tecla
           nesse intervalo). Com o foco no slider, o handler nem chega
           aqui (o return para INPUT acima deixa só o passo nativo de
           0,05); com o foco fora dele, o passo daqui é o único — nunca
           os dois juntos. */
        case "arrowup":
        case "arrowdown": {
          event.preventDefault();
          if (event.repeat) break;
          const now = Date.now();
          if (
            lastVolumeKeyRef.current.key === event.key &&
            now - lastVolumeKeyRef.current.at < 120
          )
            break;
          lastVolumeKeyRef.current = { key: event.key, at: now };
          const delta = event.key.toLowerCase() === "arrowup" ? 0.4 : -0.4;
          setVolume((v) =>
            Math.min(4, Math.max(0, Math.round((v + delta) * 100) / 100)),
          );
          poke();
          break;
        }
        /* tudo52: o Escape NÃO vive mais aqui — o Player (pai) é o dono
           do Escape: tela cheia → menu do player → episódios → menu de
           opções → detalhe → histórico. Antes os dois handlers (este e o
           do pai) disparavam juntos e o Escape saía da tela cheia E
           voltava no histórico ao mesmo tempo. */
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [failed, poke, seekBy, toggle, toggleFullscreen, toggleMute, toggleCaptions]);

  /** start the whole chain again — sources change, tokens expire, CDNs blink.
   * tudo51 (K1): com onRetry (títulos do painel), re-resolve o stream no
   * servidor em vez de só reiniciar o <video> nas mesmas URLs mortas. */
  const retryAll = useCallback(() => {
    if (onRetry) {
      onRetry();
      return;
    }
    nextFired.current = false;
    setFailed(false);
    failedRef.current = false;
    /* tudoTV4 (frente B): o retry manual é o único caminho que tira o
       transporte do estado terminal — zera também o bloqueio de autoplay
       e o guarda de nenhum-byte. */
    setAutoplayBlocked(false);
    /* tudoTV5 (item 11): nova tentativa manual — o prazo absoluto rearma. */
    firstFrameRef.current = false;
    setLoadEpoch((n) => n + 1);
    reloadGuardRef.current = null;
    resumeOverride.current = null;
    sameSourceRetriesRef.current = 0;
    seekTargetRef.current = null;
    stallRef.current = {
      lastTime: 0,
      stalledSince: null,
      recoveries: 0,
      hasPlayed: false,
      cooldownUntil: 0,
    };
    setSourceIndex(0);
    setAttempt(0);
    setGeneration((value) => value + 1);
  }, [onRetry]);

  /**
   * One surface for taps: a second tap inside 320ms on the left/right third is
   * a double-tap seek (how Netflix behaves on a phone), anything else is
   * play/pause after a short wait so the two do not fight.
   * tudo37b: a decisão vive em decideSurfaceTap (src/lib/surface-tap.ts) —
   * vídeo parado toca NA HORA (antes o 1º toque só agendava o play e o 2º
   * toque cancelava tudo), e toque durante o buffering não agenda pause.
   */
  const onSurfaceTap = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const video = videoRef.current;
      const rect = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const now = Date.now();
      const action = decideSurfaceTap({
        paused: video ? video.paused || video.ended : false,
        waiting,
        lastAt: tap.current.at,
        lastX: tap.current.x,
        x,
        width: rect.width,
        now,
      });

      if (action === "play-now") {
        window.clearTimeout(tap.current.timer);
        tap.current = { at: now, x, timer: 0 };
        toggle();
        poke();
        return;
      }

      if (action === "ignore") {
        window.clearTimeout(tap.current.timer);
        tap.current = { at: now, x, timer: 0 };
        return;
      }

      if (action === "seek-back" || action === "seek-forward") {
        window.clearTimeout(tap.current.timer);
        tap.current = { at: 0, x, timer: 0 };
        const back = action === "seek-back";
        seekBy(back ? -10 : 10);
        setFlash(back ? "back" : "forward");
        window.setTimeout(() => setFlash(null), 520);
        return;
      }

      tap.current.at = now;
      tap.current.x = x;
      tap.current.timer = window.setTimeout(() => {
        toggle();
        poke();
      }, 250);
    },
    [poke, seekBy, toggle, waiting],
  );

  const scrub = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    seekTo((event.clientX - rect.left) / rect.width);
  };

  const progress = duration > 0 ? (time / duration) * 100 : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (buffered / duration) * 100) : 0;
  /* tudoTV5 (item 6): % do volume na tela — escala 0–4, ou seja,
     volume/4 em %. Mudo = 0%. */
  const volumePct = Math.round(((muted ? 0 : volume) / 4) * 100);

  return (
    <div
      ref={shellRef}
      onMouseMove={poke}
      onTouchStart={poke}
      className="group absolute inset-0 z-20 bg-black text-white"
    >
      {/* playerfix: palco único — vídeo + barra + controles juntos no
          retrato do celular (ver globals.css). Em paisagem/desktop/TV o
          palco continua tela cheia, então nada muda fora do retrato. A
          tela de erro fica FORA do palco (fixed, tela cheia) — ver abaixo. */}
      <div className="nf-player-stage absolute inset-0">
      <video
        ref={videoEl}
        playsInline
        preload="auto"
        poster={poster}
        className="h-full w-full bg-black object-contain"
      />

      {/* tudo55 (FALHA 1): wash em gradiente (mesmas cores do placeholder
          do detalhe) SEMPRE atrás da arte enquanto não há quadro — sem
          ele, a arte lenta ou quebrada deixava o <video> preto à mostra.
          O <img> cobre o wash quando carrega; se quebrar, o wash fica. */}
      {!hasFrame && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-[4] bg-gradient-to-br from-[#1a1033] via-[#0d1526] to-black"
        />
      )}

      {/* tudo54: a arte/backdrop do título fica POR CIMA do <video> (que é
          preto enquanto não há quadro — o poster do <video> nem sempre
          pinta a tempo) até o primeiro quadro renderizar. Some quando o
          vídeo começa; a URL já vem do cache (detalhe + "Buscando o
          stream…"), então pinta na hora. Fica abaixo da superfície de
          toque (z-10) e nunca bloqueia cliques. */}
      {poster && !hasFrame && !posterBroken && (
        <img
          src={poster}
          alt=""
          aria-hidden
          onError={() => setPosterBroken(true)}
          className="pointer-events-none absolute inset-0 z-[5] h-full w-full object-cover"
        />
      )}

      {/* taps: play/pause, or double-tap either side to jump 10s */}
      <div className="absolute inset-0 z-10" onPointerUp={onSurfaceTap} />

      {flash && (
        <div
          className={cn(
            "pointer-events-none absolute inset-y-0 z-20 grid w-1/3 place-items-center bg-white/10",
            flash === "back" ? "left-0 rounded-r-full" : "right-0 rounded-l-full",
          )}
        >
          <span className="flex items-center gap-1 text-[13px] font-semibold text-white/90">
            {flash === "back" ? <RewindIcon width={18} height={18} /> : <ForwardIcon width={18} height={18} />}10s
          </span>
        </div>
      )}

      {/* tudo53 (GAP 2): aviso transitório — "Sem legendas neste vídeo",
          "Só uma faixa de áudio neste vídeo". Mesmo padrão visual do flash
          (±10s): pill sobre o vídeo, sem bloquear cliques, some sozinha. */}
      {notice && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2">
          <span className="whitespace-nowrap rounded-full border border-white/10 bg-black/80 px-3.5 py-1.5 text-[12.5px] font-medium text-white/90">
            {notice}
          </span>
        </div>
      )}

      {/* buffering — tudoTV4 (frente B, 7b — overlay ÚNICO, estado final
          limpo): o filho NÃO tem mais texto de carregamento — o rótulo
          "Conectando ao Painel…" foi removido daqui. O único texto de
          carga do player vive no overlay do pai ("Buscando o stream…" /
          "Carregando vídeo…", um só <p> que desmonta com o overlay), e
          por isso os dois textos nunca mais coexistem no DOM com o vídeo
          tocando (amostra ao vivo 15:40–15:45). O filho mostra só o
          spinner, e só depois do 1º play (everPlayed — no meio do filme,
          seek lento ou recarga do watchdog) ou no autoplay bloqueado
          (overlay do pai transparente ali). Antes do 1º quadro, o
          overlay do pai é dono da tela: nada do filho aparece. O portão
          é everPlayed e NÃO hasFrame de propósito: o transporte zera o
          hasFrame a cada recarga, e com ele o spinner sumiria justo na
          recarga no meio do filme, com o overlay do pai já fora. */}
      {waiting && !failed && (everPlayed || autoplayBlocked) && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
          <span className="h-10 w-10 animate-spin rounded-full border-2 border-white/25 border-t-[var(--nf-accent)]" />
        </div>
      )}

      {/* fatal: every source refused */}
      {failed && (
        /* playerfix: fixed (não absolute) — o palco vira aspect-video no
           retrato do celular, e a tela de erro tem que continuar ocupando
           a tela toda. O shell já é do tamanho da viewport, então fixed
           aqui é idêntico a absolute em paisagem/desktop/TV. */
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/85 px-6 text-center">
          <div className="w-full max-w-md">
            <p className="text-[15px] font-semibold">Este título não começou no player CinePlus</p>
            <p className="mt-1 text-[12.5px] text-white/55">
              {isPanel
                ? "Tente novamente — se persistir, confira o painel."
                : "Troque de servidor no menu — os embeds continuam lá."}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={retryAll}
                autoFocus
                className="rounded-full bg-white px-4 py-2 text-[12.5px] font-semibold text-black"
              >
                Tentar novamente
              </button>
              {!isPanel && (
                <button
                  type="button"
                  onClick={() => onError?.()}
                  className="rounded-full bg-white/15 px-4 py-2 text-[12.5px] font-semibold text-white"
                >
                  Servidor de reserva
                </button>
              )}
            </div>
            {/* tudo29: avisar o dono que este título não tocou — só aparece
                quando o Telegram está configurado no admin; depois do clique
                vira "Aviso enviado ✓" (1 por título por sessão). */}
            {report && (
              <div className="mt-3 flex justify-center">
                <ReportBrokenButton info={report} enabled={report.enabled} />
              </div>
            )}
            <p className="mt-2 text-[11px] text-white/35">
              {playable.length} source{playable.length === 1 ? "" : "s"} tried ·{" "}
              {playable.map((entry) => entry.label).join(", ") || "none available"}
            </p>
          </div>
        </div>
      )}

      {/* centre play affordance (the tap surface owns the click) */}
      {!playing && !waiting && !failed && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
          <span className="grid h-16 w-16 place-items-center rounded-full bg-black/55 ring-2 ring-white/70 backdrop-blur-sm">
            <PlayIcon width={22} height={22} />
          </span>
        </div>
      )}

      {/* skip intro */}
      {playing && time > 5 && time < 95 && (
        <button
          type="button"
          onClick={() => {
            seekBy(85);
            poke();
          }}
          className="absolute bottom-24 right-4 z-30 rounded-md bg-white/90 px-3.5 py-2 text-[12px] font-semibold text-black shadow-lg transition hover:bg-white md:right-6"
        >
          Pular introdução
        </button>
      )}

      {/* next episode card, like the real thing */}
      {nextIn !== null && onNext && !failed && (
        <div className="absolute bottom-24 right-4 z-30 w-[228px] rounded-lg border border-white/10 bg-[#0f1220]/95 p-3 shadow-2xl backdrop-blur-xl md:right-6">
          <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-white/45">
            {nextIn > 0 ? `Próximo episódio em ${nextIn}` : "Próximo episódio"}
          </p>
          <p className="mt-1 truncate text-[13px] font-semibold">{nextLabel ?? "A seguir"}</p>
          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                nextFired.current = true;
                onNext();
              }}
              className="flex-1 rounded-md bg-white px-3 py-1.5 text-[12px] font-semibold text-black"
            >
              Assistir agora
            </button>
            <button
              type="button"
              onClick={() => {
                nextFired.current = true;
                setNextIn(null);
              }}
              className="rounded-md bg-white/10 px-3 py-1.5 text-[12px] font-semibold text-white/80"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* chrome — tudoTV4 (frente B, 6d): com a tela de erro aberta
          (failed), a barra some — o overlay de erro já é dono da tela e
          os controles por baixo dela só confundiam (o "Pausar" preso). */}
      {!failed && (
      <div
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/85 via-black/35 to-transparent px-3 pb-3 pt-12 transition-opacity duration-200 focus-within:opacity-100 md:px-5 md:pb-4",
          chrome ? "opacity-100" : "opacity-0",
        )}
      >
        <div className="pointer-events-auto">
          {/* seek bar — playerfix: no celular a barra é mais grossa
              (trilho 3px → 5px, área de toque 16px → 28px) e a bolinha
              fica sempre visível — no toque não há hover, então o
              `group-hover/seek:opacity-100` nunca acendia e o usuário
              não via onde estava o polegar. No desktop nada muda. */}
          <div
            role="slider"
            aria-label="Buscar posição"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
            tabIndex={0}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              scrub(event);
            }}
            onPointerMove={(event) => {
              if (event.buttons === 1) scrub(event);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") seekBy(10);
              if (event.key === "ArrowLeft") seekBy(-10);
            }}
            className="group/seek relative h-4 cursor-pointer touch-none select-none max-md:h-7"
          >
            <span className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-white/25 max-md:h-[5px]" />
            <span
              className="absolute top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-white/40 max-md:h-[5px]"
              style={{ width: `${bufferedPct}%` }}
            />
            <span
              className="absolute top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-[var(--nf-accent)] max-md:h-[5px]"
              style={{ width: `${progress}%` }}
            />
            <span
              className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--nf-accent)] opacity-0 transition group-hover/seek:opacity-100 max-md:h-4 max-md:w-4 max-md:opacity-100"
              style={{ left: `${progress}%` }}
            />
          </div>

          <div className="mt-1.5 flex items-center gap-1.5 md:gap-2.5">
            <button type="button" onClick={() => seekBy(-10)} aria-label="Voltar 10 segundos" title="Voltar 10 segundos (←)" className="p-1.5 text-white/85 hover:text-white">
              <RewindIcon width={17} height={17} />
            </button>
            <button type="button" ref={playPauseRef} onClick={toggle} aria-label={playing ? "Pausar" : "Assistir"} title={playing ? "Pausar (Espaço)" : "Assistir (Espaço)"} data-tv-primary="true" className="p-1.5 text-white hover:text-white/80">
              {playing ? <PauseIcon width={19} height={19} /> : <PlayIcon width={19} height={19} />}
            </button>
            <button type="button" onClick={() => seekBy(10)} aria-label="Avançar 10 segundos" title="Avançar 10 segundos (→)" className="p-1.5 text-white/85 hover:text-white">
              <ForwardIcon width={17} height={17} />
            </button>

            <div className="ml-1 flex items-center gap-1.5">
              <button type="button" onClick={toggleMute} aria-label={muted ? "Ativar som" : "Silenciar"} title={muted ? "Ativar som (M)" : "Silenciar (M)"} className="p-1.5 text-white/85 hover:text-white">
                {muted || volume === 0 ? <MuteIcon width={17} height={17} /> : <VolumeIcon width={17} height={17} />}
              </button>
              <input
                type="range"
                min={0}
                max={4}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(event) => {
                  const video = videoRef.current;
                  if (!video) return;
                  const next = Number(event.target.value);
                  ensureAudioBoost();
                  setVolume(next);
                  video.muted = next === 0;
                }}
                aria-label="Volume"
                aria-valuetext={`${volumePct}%`}
                className="hidden h-1 w-16 cursor-pointer appearance-none rounded-full bg-white/30 accent-white sm:block"
              />
              {/* tudoTV5 (item 6): % visível — antes o volume só existia
                  na posição do slider, sem número nenhum na tela. O
                  chrome aparece a cada toque (poke), então o % está
                  visível durante o ajuste. */}
              <span className="w-9 shrink-0 text-[11.5px] tabular-nums text-white/70">
                {volumePct}%
              </span>
            </div>

            <span className="ml-1 text-[11.5px] tabular-nums text-white/70">
              {fmt(time)} <span className="text-white/35">/ {fmt(duration)}</span>
            </span>

            <div className="ml-auto flex items-center gap-1">
              {/* source switch */}
              {playable.length > 1 && (
                <MenuButton
                  label="Fonte"
                  active={menu === "source"}
                  onClick={() => setMenu(menu === "source" ? null : "source")}
                  text={playable[sourceIndex]?.label ?? "Fonte"}
                  chrome={chrome}
                  panel={
                    <Panel>
                      {playable.map((entry, index) => (
                        <Option
                          key={`${entry.url}-${index}`}
                          active={index === sourceIndex}
                          onClick={() => {
                            setSourceIndex(index);
                            setAttempt(0);
                            setMenu(null);
                          }}
                        >
                          {entry.label} {entry.quality ? `· ${entry.quality}` : ""}
                          {entry.codec === "hevc" ? " · HDR/HEVC" : ""}
                        </Option>
                      ))}
                    </Panel>
                  }
                />
              )}

              {/* captions — tudo52: o botão mostra quando a legenda está
                  ligada (destaque); L/C liga/desliga pelo teclado, o menu
                  escolhe a faixa quando há mais de uma.
                  tudo53 (GAP 2): o botão é SEMPRE renderizado — sem faixas
                  ele fica desabilitado ("Desligada") em vez de sumir, e o
                  clique mostra "Sem legendas neste vídeo", igual ao L/C.
                  O stream do painel não traz faixas separadas (NodeX mostra
                  "Legendas: Desligada" nesse caso, nunca some com o botão). */}
              <MenuButton
                icon={<SubtitlesIcon width={17} height={17} />}
                label="Legendas"
                title={
                  captionTracks.length === 0
                    ? "Legendas: Desligada — sem legendas neste vídeo"
                    : caption === -1
                      ? "Legendas: Desligada (L)"
                      : `Legendas: ${captionTracks.find((entry) => entry.index === caption)?.label ?? "ligada"} (L)`
                }
                disabled={captionTracks.length === 0}
                active={menu === "captions"}
                highlight={caption !== -1}
                onClick={() => {
                  if (captionTracks.length === 0) {
                    showNotice("Sem legendas neste vídeo");
                    return;
                  }
                  setMenu(menu === "captions" ? null : "captions");
                }}
                chrome={chrome}
                panel={
                  <Panel>
                    <Option
                      active={caption === -1}
                      onClick={() => {
                        if (videoRef.current) videoRef.current.textTracks[0] && (videoRef.current.textTracks[0].mode = "disabled");
                        setCaption(-1);
                        setMenu(null);
                      }}
                    >
                      Off
                    </Option>
                    {captionTracks.map((track) => (
                      <Option
                        key={track.index}
                        active={caption === track.index}
                        onClick={() => {
                          setCaption(track.index);
                          setMenu(null);
                        }}
                      >
                        {track.label}
                      </Option>
                    ))}
                  </Panel>
                }
              />

              {/* tudo52: SEM menu de qualidade — a qualidade é sempre
                  automática/adaptativa (ABR do hls.js, startLevel -1).
                  Não há seletor manual, igual ao NodeX. */}

              {/* audio track — tudo53 (GAP 2): o botão é SEMPRE renderizado,
                  igual ao de legendas. Com 1 faixa (ou nenhuma informação
                  de faixa alternativa — ex.: MP4, ou HLS sem
                  AUDIO_TRACKS_UPDATED) ele fica desabilitado mostrando a
                  faixa atual, e o clique avisa "Só uma faixa de áudio
                  neste vídeo" em vez de o controle sumir sem explicação. */}
              <MenuButton
                label="Áudio"
                title={
                  audioTracks.length > 1
                    ? `Áudio: ${audioTracks.find((entry) => entry.index === audio)?.label ?? "Áudio"}`
                    : audioTracks.length === 1
                      ? `Áudio: ${audioTracks[0].label} — só uma faixa neste vídeo`
                      : "Áudio — só uma faixa neste vídeo"
                }
                disabled={audioTracks.length <= 1}
                active={menu === "audio"}
                onClick={() => {
                  if (audioTracks.length <= 1) {
                    showNotice("Só uma faixa de áudio neste vídeo");
                    return;
                  }
                  setMenu(menu === "audio" ? null : "audio");
                }}
                text={audioTracks.find((entry) => entry.index === audio)?.label ?? "Áudio"}
                chrome={chrome}
                panel={
                  <Panel>
                    {audioTracks.map((track) => (
                      <Option
                        key={track.index}
                        active={audio === track.index}
                        onClick={() => {
                          setAudio(track.index);
                          setMenu(null);
                        }}
                      >
                        {track.label}
                      </Option>
                    ))}
                  </Panel>
                }
              />

              {/* playback speed */}
              <MenuButton
                label="Velocidade de reprodução"
                active={menu === "speed"}
                onClick={() => setMenu(menu === "speed" ? null : "speed")}
                text={speed === 1 ? "1x" : `${speed}x`}
                chrome={chrome}
                panel={
                  <Panel>
                    {[0.5, 0.75, 1, 1.25, 1.5, 2].map((value) => (
                      <Option
                        key={value}
                        active={speed === value}
                        onClick={() => {
                          setSpeed(value);
                          setMenu(null);
                        }}
                      >
                        {value === 1 ? "Normal" : `${value}x`}
                      </Option>
                    ))}
                  </Panel>
                }
              />

              <button type="button" onClick={() => void togglePip()} aria-label="Imagem em imagem" title="Imagem em imagem" className="hidden p-1.5 text-white/85 hover:text-white sm:block">
                <PiPIcon />
              </button>
              <button type="button" onClick={toggleFullscreen} aria-label="Tela cheia" title="Tela cheia (F)" className="p-1.5 text-white/85 hover:text-white">
                <FullscreenIcon width={17} height={17} />
              </button>
            </div>
          </div>
        </div>
      </div>
      )}
      </div>

      {/* tudo25: chip "CinePlus Player" + título REMOVIDO — ele ficava no
         mesmo canto superior esquerdo que o pill "Você está assistindo"
         do Player e os dois se sobrepunham (o "CINEPLUS" por cima do
         título e o fragmento "/ 3" solto). O pill do Player já mostra
         o título limpo; o NativePlayer não precisa repetir. */}
    </div>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute bottom-11 right-0 z-40 max-h-[46vh] w-[210px] overflow-y-auto overscroll-contain rounded-lg border border-white/10 bg-[#0f1220]/[0.98] p-1 shadow-2xl backdrop-blur-xl">
      {children}
    </div>
  );
}

function Option({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] transition hover:bg-white/10",
        active ? "text-white" : "text-white/70",
      )}
    >
      <span className="truncate">{children}</span>
      {active && <span className="h-1.5 w-1.5 rounded-full bg-[var(--nf-accent)]" />}
    </button>
  );
}

function MenuButton({
  label,
  text,
  icon,
  active,
  highlight,
  disabled,
  title,
  onClick,
  panel,
}: {
  label: string;
  text?: string;
  icon?: React.ReactNode;
  active: boolean;
  /** tudo52: estado ligado (ex.: legenda ativa) — destaque visual sem
      abrir o menu. */
  highlight?: boolean;
  /** tudo53 (GAP 2): controle sem opção no stream atual (ex.: legenda
      sem faixas, áudio com 1 faixa) — fica visível, apagado, sem chevron
      e sem abrir menu; o clique mostra o aviso, não some. */
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  panel: React.ReactNode;
  chrome?: boolean;
}) {
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={title}
        aria-disabled={disabled || undefined}
        aria-pressed={highlight ?? undefined}
        className={cn(
          "flex items-center gap-1 rounded px-1.5 py-1 text-[11.5px] font-medium transition",
          disabled
            ? "cursor-default text-white/40"
            : active || highlight
              ? "bg-white/20 text-white"
              : "text-white/80 hover:text-white",
        )}
      >
        {icon ?? text ?? label}
        {!disabled && <ChevronDownIcon width={11} height={11} />}
      </button>
      {active && panel}
    </div>
  );
}

function PiPIcon() {
  return (
    <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <rect x="12" y="12" width="7" height="5" rx="1" fill="currentColor" stroke="none" />
    </svg>
  );
}
