"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AvatarId, MaturityLevel } from "@/lib/avatars";
import { ACCENTS } from "@/lib/avatars";
import type { CatalogueEntry } from "@/lib/catalogue";
import { isPlayerId, type PlayerId, type Quality } from "@/lib/players";

export type Profile = {
  id: string;
  name: string;
  avatar: AvatarId;
  /** tint behind the avatar + the profile's own accent colour */
  accent: string;
  /** kids profiles only see family-safe titles */
  kids: boolean;
  maturity: MaturityLevel;
  autoplay: boolean;
  createdAt: number;
};

export type Settings = {
  /** UI accent colour, drives buttons, focuses and highlights */
  accent: string;
  /** how big shelf cards render */
  density: "compact" | "cozy" | "large";
  hoverPreviews: boolean;
  reduceMotion: boolean;
  autoplayTrailers: boolean;
  /** lighter data: fewer live rows, smaller artwork */
  dataSaver: boolean;
  defaultPlayer: PlayerId;
  quality: Quality;
  autoplayNext: boolean;
  language: string;
  hideMature: boolean;
  /** anime servers play subbed or dubbed */
  animeAudio: "sub" | "dub";
};

export const DEFAULT_SETTINGS: Settings = {
  accent: ACCENTS[0].value,
  density: "cozy",
  hoverPreviews: true,
  reduceMotion: false,
  autoplayTrailers: true,
  dataSaver: false,
  defaultPlayer: "framex",
  quality: "1080p",
  autoplayNext: true,
  language: "Inglês",
  hideMature: false,
  animeAudio: "sub",
};

export type WatchProgress = {
  season: number;
  episode: number;
  /** 0 – 1 */
  percent: number;
  /** playback position in seconds, used for `?t=` resumes */
  seconds?: number;
  /** total length in seconds */
  duration?: number;
  updated: number;
  /** tudo26: metadados para a fileira "Continuar assistindo" (Netflix) —
     sem eles a fileira não sabe nem o nome do título que parou. O player
     grava junto com a posição; títulos antigos sem metadados não aparecem
     na fileira (o progresso deles continua valendo para retomar). */
  name?: string;
  kind?: "movie" | "series";
  /** título do painel: tipo + id para montar a URL de retomada */
  panelType?: "movie" | "series" | "live";
  panelId?: number;
  year?: number;
};

type Toast = { id: number; message: string };

type Store = {
  hydrated: boolean;
  profile: Profile | null;
  setProfile: (p: Profile | null) => void;
  profiles: Profile[];
  addProfile: (input: Omit<Profile, "id" | "createdAt">) => Profile;
  updateProfile: (id: string, patch: Partial<Omit<Profile, "id">>) => void;
  removeProfile: (id: string) => void;
  myList: string[];
  inList: (slug: string) => boolean;
  toggleList: (slug: string) => void;
  progress: Record<string, WatchProgress>;
  setProgress: (slug: string, value: WatchProgress) => void;
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => void;
  resetSettings: () => void;
  clearEverything: () => void;
  activeSlug: string | null;
  openTitle: (slug: string | null) => void;
  /** tudo49: detalhe do painel — o modal do TMDB (activeSlug) não resolve
      entradas do painel (não estão no catálogo curado), então o cartão do
      painel abre o seu próprio modal com a entrada inteira. */
  activePanel: CatalogueEntry | null;
  openPanel: (entry: CatalogueEntry | null) => void;
  searchOpen: boolean;
  setSearchOpen: (open: boolean) => void;
  toast: (message: string) => void;
  toasts: Toast[];
};

const StoreContext = createContext<Store | null>(null);

const read = <T,>(key: string, fallback: T): T => {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

const write = (key: string, value: unknown) => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage might be full / disabled — ignore */
  }
};

const remove = (key: string) => {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
};

/**
 * tudoFixHistorico (2026-12-03): o "Continuar assistindo" e a "Minha lista"
 * viviam só no localStorage com chaves globais (nf.progress / nf.mylist),
 * sem vínculo com a conta logada — um acesso novo aberto no mesmo navegador
 * via o histórico de quem usou antes. Ao entrar, compara a conta logada com
 * a última conta registrada (nf.lastUser): se mudou (ou se não há registro —
 * dados de antes deste fix, dono desconhecido), apaga o progresso e a lista
 * e grava a conta atual. Quem entra sempre recarrega a página, então a
 * store hidrata já com os dados certos.
 */
export function syncLocalDataForUser(email: string): void {
  if (typeof window === "undefined") return;
  const current = email.trim().toLowerCase();
  if (!current) return;
  try {
    const last = read<string | null>("nf.lastUser", null);
    if (last !== current) {
      remove("nf.progress");
      remove("nf.mylist");
      write("nf.lastUser", current);
    }
  } catch {
    /* ignore */
  }
}

/** Apaga o histórico/lista locais e o marcador de conta (logout). */
export function clearLocalUserData(): void {
  if (typeof window === "undefined") return;
  remove("nf.progress");
  remove("nf.mylist");
  remove("nf.lastUser");
}

const EMOJI_TO_AVATAR: Record<string, AvatarId> = {
  "🍿": "reel",
  "🎬": "reel",
  "🦸": "hero",
  "👽": "alien",
  "🐉": "dragon",
  "🎧": "ninja",
  "👾": "alien",
  "🐼": "panda",
  "🧑‍🚀": "astro",
  "🦊": "fox",
};

const MATURE: MaturityLevel[] = ["kids", "7", "13", "16", "all"];

/** Upgrades profiles saved by older builds (emoji + tailwind gradient). */
function migrateProfile(raw: Record<string, unknown>): Profile {
  const emoji = typeof raw.emoji === "string" ? raw.emoji : "";
  const gradient = typeof raw.gradient === "string" ? raw.gradient : "";
  const hex = gradient.match(/#[0-9a-f]{6}/i)?.[0] ?? ACCENTS[0].value;
  const maturity = MATURE.includes(raw.maturity as MaturityLevel)
    ? (raw.maturity as MaturityLevel)
    : raw.kids
      ? "kids"
      : "all";
  return {
    id: typeof raw.id === "string" ? raw.id : `p_${Math.random().toString(36).slice(2)}`,
    name: typeof raw.name === "string" ? raw.name : "Perfil",
    avatar: (raw.avatar as AvatarId) ?? EMOJI_TO_AVATAR[emoji] ?? "robot",
    accent: typeof raw.accent === "string" ? raw.accent : hex,
    kids: Boolean(raw.kids) || maturity === "kids",
    maturity,
    autoplay: raw.autoplay === undefined ? true : Boolean(raw.autoplay),
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : Date.now(),
  };
}

/**
 * tudo34: login direto para o Início — garante um perfil local ativo.
 *
 * O portão de perfis ("Who's watching?" / "Crie sua conta") aparece sempre
 * que não há perfil local salvo, e ele cobria a Início logo após o login
 * (o cliente digitava usuário/senha e caía numa tela intermediária em vez
 * da home). A conta do painel JÁ é a identidade do cliente — o perfil
 * local é só um resto do clone Netflix. Então, ao entrar, se não houver
 * perfil nenhum, cria um padrão silencioso ("Você", ou o nome da conta)
 * e o deixa ativo: o portão nunca aparece e o cliente cai direto no Início.
 *
 * Quem já tem perfil não é tocado (nem a lista, nem o ativo). Se houver
 * lista sem ativo, ativa o primeiro. Função pura de localStorage (sem
 * depender da hidratação do React) para poder rodar na página de login
 * antes da navegação — com o reload total, a store hidrata já com ele.
 */
export function ensureDefaultProfile(name?: string): Profile | null {
  if (typeof window === "undefined") return null;
  try {
    const active = read<Record<string, unknown> | null>("nf.profile", null);
    if (active && typeof active === "object") return migrateProfile(active);
    const list = read<Record<string, unknown>[]>("nf.profiles", []);
    if (list.length > 0) {
      const first = migrateProfile(list[0]);
      write("nf.profile", first);
      return first;
    }
    const created: Profile = {
      id: `p_${Date.now().toString(36)}`,
      name: (name?.trim() || "Você").slice(0, 18),
      avatar: "robot",
      accent: ACCENTS[0].value,
      kids: false,
      maturity: "all",
      autoplay: true,
      createdAt: Date.now(),
    };
    write("nf.profiles", [created]);
    write("nf.profile", created);
    return created;
  } catch {
    return null;
  }
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [profile, setProfileState] = useState<Profile | null>(null);
  const [profiles, setProfilesState] = useState<Profile[]>([]);
  const [myList, setMyList] = useState<string[]>([]);
  const [progress, setProgressState] = useState<Record<string, WatchProgress>>({});
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [activePanel, setActivePanel] = useState<CatalogueEntry | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);

  useEffect(() => {
    // tudo40: o portão de perfis ("Crie sua conta") nunca pode bloquear a
    // entrada — o perfil padrão só era criado na página de login (tudo34),
    // então quem abria o app direto, pelo APK ou com a sessão restaurada
    // caía nessa tela e tinha que digitar o nome DE NOVO (depois do quiz).
    // Garante o perfil aqui também, na hidratação: a store já nasce com
    // ele e o portão nem chega a aparecer. No /login não cria — lá o login
    // cria o perfil com o nome da conta (tudo34).
    if (typeof window !== "undefined" && !window.location.pathname.endsWith("/login")) {
      ensureDefaultProfile();
    }
    const storedProfiles = read<Record<string, unknown>[]>("nf.profiles", []).map(migrateProfile);
    const storedProfile = read<Record<string, unknown> | null>("nf.profile", null);

    setProfilesState(storedProfiles);
    const active = storedProfile ? migrateProfile(storedProfile) : null;
    setProfileState(active);

    setMyList(read<string[]>("nf.mylist", []));
    setProgressState(read<Record<string, WatchProgress>>("nf.progress", {}));
    const storedSettings = read<Partial<Settings>>("nf.settings", {});
    if (!storedSettings.defaultPlayer) {
      const lastServer = window.localStorage.getItem("nf.player");
      if (lastServer && isPlayerId(lastServer)) storedSettings.defaultPlayer = lastServer;
    }
    setSettings({ ...DEFAULT_SETTINGS, ...storedSettings });
    setHydrated(true);
  }, []);

  /* keep the document in sync with the chosen look */
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.style.setProperty("--nf-accent", settings.accent);
    root.dataset.density = settings.density;
    root.dataset.motion = settings.reduceMotion ? "off" : "on";
    root.dataset.saver = settings.dataSaver ? "on" : "off";
    root.dataset.hover = settings.hoverPreviews ? "on" : "off";
    root.dataset.kids = profile?.kids ? "on" : "off";

    /* the player reads these plain (unquoted) keys on mount */
    try {
      window.localStorage.setItem("nf.player", settings.defaultPlayer);
      window.localStorage.setItem("nf.quality", settings.quality);
    } catch {
      /* ignore */
    }
  }, [settings, profile?.kids]);

  const setProfile = useCallback((p: Profile | null) => {
    setProfileState(p);
    write("nf.profile", p);
  }, []);

  const addProfile = useCallback((input: Omit<Profile, "id" | "createdAt">) => {
    const created: Profile = { ...input, id: `p_${Date.now().toString(36)}`, createdAt: Date.now() };
    setProfilesState((current) => {
      const next = [...current, created];
      write("nf.profiles", next);
      return next;
    });
    return created;
  }, []);

  const updateProfile = useCallback((id: string, patch: Partial<Omit<Profile, "id">>) => {
    setProfilesState((current) => {
      const next = current.map((p) => (p.id === id ? { ...p, ...patch } : p));
      write("nf.profiles", next);
      return next;
    });
    setProfileState((current) => {
      if (current?.id !== id) return current;
      const next = { ...current, ...patch };
      write("nf.profile", next);
      return next;
    });
  }, []);

  const removeProfile = useCallback((id: string) => {
    setProfilesState((current) => {
      const next = current.filter((p) => p.id !== id);
      write("nf.profiles", next);
      return next;
    });
    setProfileState((current) => {
      if (current?.id !== id) return current;
      write("nf.profile", null);
      return null;
    });
  }, []);

  const toggleList = useCallback((slug: string) => {
    setMyList((current) => {
      const has = current.includes(slug);
      const next = has ? current.filter((s) => s !== slug) : [slug, ...current];
      write("nf.mylist", next);
      return next;
    });
  }, []);

  const inList = useCallback((slug: string) => myList.includes(slug), [myList]);

  const setProgress = useCallback((slug: string, value: WatchProgress) => {
    setProgressState((current) => {
      /* tudo26: terminou (>= 97%)? Sai do "Continuar assistindo" — não há
         mais nada para continuar. O progresso de retomada some junto. */
      if (value.percent >= 0.97) {
        if (!(slug in current)) return current;
        const next = { ...current };
        delete next[slug];
        write("nf.progress", next);
        return next;
      }
      const next = { ...current, [slug]: value };
      write("nf.progress", next);
      return next;
    });
  }, []);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      write("nf.settings", next);
      return next;
    });
  }, []);

  const resetSettings = useCallback(() => {
    setSettings(DEFAULT_SETTINGS);
    write("nf.settings", DEFAULT_SETTINGS);
  }, []);

  const clearEverything = useCallback(() => {
    try {
      for (const key of Object.keys(window.localStorage)) {
        if (key.startsWith("nf.")) window.localStorage.removeItem(key);
      }
    } catch {
      /* ignore */
    }
    setProfilesState([]);
    setProfileState(null);
    setMyList([]);
    setProgressState({});
    setSettings(DEFAULT_SETTINGS);
  }, []);

  const toast = useCallback((message: string) => {
    const id = ++toastId.current;
    setToasts((current) => [...current, { id, message }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((t) => t.id !== id));
    }, 2600);
  }, []);

  /** Lock body scroll while a modal / gate is open. */
  useEffect(() => {
    const locked = Boolean(activeSlug) || Boolean(activePanel) || searchOpen;
    document.body.style.overflow = locked ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [activeSlug, activePanel, searchOpen]);

  /** Global keyboard shortcut: "/" opens search, Esc closes things. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (!typing && (event.key === "/" || (event.key === "k" && (event.metaKey || event.ctrlKey)))) {
        event.preventDefault();
        setSearchOpen(true);
      }
      if (event.key === "Escape") {
        setSearchOpen(false);
        setActiveSlug(null);
        setActivePanel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const value = useMemo<Store>(
    () => ({
      hydrated,
      profile,
      setProfile,
      profiles,
      addProfile,
      updateProfile,
      removeProfile,
      myList,
      inList,
      toggleList,
      progress,
      setProgress,
      settings,
      updateSettings,
      resetSettings,
      clearEverything,
      activeSlug,
      openTitle: setActiveSlug,
      activePanel,
      openPanel: setActivePanel,
      searchOpen,
      setSearchOpen,
      toast,
      toasts,
    }),
    [
      hydrated,
      profile,
      setProfile,
      profiles,
      addProfile,
      updateProfile,
      removeProfile,
      myList,
      inList,
      toggleList,
      progress,
      setProgress,
      settings,
      updateSettings,
      resetSettings,
      clearEverything,
      activeSlug,
      activePanel,
      searchOpen,
      toast,
      toasts,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}
