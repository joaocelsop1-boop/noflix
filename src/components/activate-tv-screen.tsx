"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiUrl, appUrl } from "@/lib/paths";
import { RenewQrModal } from "@/components/renew-qr-modal";

type MacRow = { mac: string; expireDate: string; active: boolean };

type Status = {
  ok: boolean;
  loggedIn: boolean;
  canWatch: boolean;
  planName: string | null;
  expiresAt: string | null;
  screensLimit: number;
  screensUsed: number;
  macs: MacRow[];
  error?: string;
};

const ENDPOINT = apiUrl("/php/ibo-shim/activate.php");

const ERROR_PT: Record<string, string> = {
  "not-logged-in": "Faça login para ativar sua TV.",
  "plan-inactive": "Seu plano está vencido ou inativo. Renove o plano para ativar a TV.",
  "invalid-mac": "MAC inválido. Confira o MAC que aparece no app da TV (12 ou 16 caracteres).",
  "mac-taken": "Este MAC já está ativado em outra conta.",
  "limit-reached": "Seu plano já tem o número máximo de TVs ativadas.",
  "pool-empty": "Sem linhas disponíveis no momento. Fale com o suporte.",
  "panel-error": "Não consegui falar com o painel agora. Tente de novo em instantes.",
  "activate-secret-missing": "Ativação indisponível no momento. Fale com o suporte.",
  "line-missing": "A linha desta TV não existe mais. Fale com o suporte.",
  "db-error": "Erro interno. Tente de novo em instantes.",
  "panel-unavailable": "Servidor indisponível. Tente de novo em instantes.",
};

function formatMacInput(value: string): string {
  const hex = value.replace(/[^0-9A-Fa-f]/g, "").toUpperCase().slice(0, 16);
  const parts: string[] = [];
  for (let i = 0; i < hex.length; i += 2) parts.push(hex.slice(i, i + 2));
  return parts.join(":");
}

function formatDateBR(iso: string | null): string {
  if (!iso) return "—";
  const d = iso.slice(0, 10).split("-");
  if (d.length !== 3) return iso;
  return `${d[2]}/${d[1]}/${d[0]}`;
}

export function ActivateTvScreen() {
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [mac, setMac] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  /* tudoRenovarQR: abre o QR de renovação (escaneia com o celular e cai
     nos planos com o e-mail já preenchido) — na TV o "Ver planos" abria
     o site no navegador, que muitas TVs não têm. */
  const [renewOpen, setRenewOpen] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch(ENDPOINT, { cache: "no-store" });
      const data = (await res.json()) as Status;
      if (data.ok) {
        setStatus(data);
      } else {
        setStatus({
          ok: false,
          loggedIn: false,
          canWatch: false,
          planName: null,
          expiresAt: null,
          screensLimit: 1,
          screensUsed: 0,
          macs: [],
          error: data.error,
        });
      }
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function activate(targetMac: string) {
    const clean = formatMacInput(targetMac);
    const hexLen = clean.replace(/:/g, "").length;
    if (hexLen < 12 || hexLen > 16) {
      setMessage({ kind: "err", text: ERROR_PT["invalid-mac"] });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mac: clean }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        error?: string;
        expireDate?: string;
        reused?: boolean;
      };
      if (data.ok) {
        setMessage({
          kind: "ok",
          text: data.reused
            ? `TV ${clean} reativada até ${formatDateBR(data.expireDate ?? null)}.`
            : `TV ${clean} ativada até ${formatDateBR(data.expireDate ?? null)}. Abra o app da TV — o conteúdo já deve aparecer.`,
        });
        setMac("");
        await loadStatus();
      } else {
        setMessage({
          kind: "err",
          text: ERROR_PT[data.error ?? ""] ?? "Não foi possível ativar. Tente de novo.",
        });
      }
    } catch {
      setMessage({ kind: "err", text: ERROR_PT["panel-unavailable"] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#0f1220] text-white">
      <div className="mx-auto max-w-2xl px-4 py-10">
        <h1 className="text-2xl font-bold">Ativar minha TV</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-white/60">
          Digite o MAC que aparece no app da TV. A ativação é automática e
          vale até o fim do seu plano — não precisa esperar ninguém.
        </p>

        <div className="mt-4 rounded-md border border-white/10 bg-white/5 px-4 py-3 text-[13px] leading-relaxed text-white/70">
          Onde acho o MAC? No app IBO da TV, o MAC aparece na tela inicial
          ou nas configurações do app. São 12 ou 16 letras e números, com
          ou sem os dois-pontos.
        </div>

        {loading && <p className="mt-6 text-[14px] text-white/60">Carregando…</p>}

        {!loading && status === null && (
          <div className="mt-6 rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-[14px] text-red-200">
            Servidor indisponível. Tente de novo em instantes.
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void loadStatus();
              }}
              className="ml-3 font-bold underline"
            >
              Tentar de novo
            </button>
          </div>
        )}

        {!loading && status !== null && !status.loggedIn && (
          <div className="mt-6 rounded-md border border-white/10 bg-white/5 px-4 py-4">
            <p className="text-[14px] text-white/80">
              Você precisa estar logado para ativar sua TV.
            </p>
            <Link
              href={appUrl("/login")}
              className="mt-3 inline-flex rounded-full btn-neon px-5 py-2 text-[14px] font-bold"
            >
              Entrar
            </Link>
          </div>
        )}

        {!loading && status !== null && status.loggedIn && !status.canWatch && (
          <div className="mt-6 rounded-md border border-red-500/40 bg-red-500/10 px-4 py-4">
            <p className="text-[14px] text-red-200">
              Seu plano está vencido ou inativo. Renove o plano para ativar
              a TV.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRenewOpen(true)}
                className="inline-flex rounded-full btn-neon px-5 py-2 text-[14px] font-bold"
              >
                Renovar pelo celular
              </button>
              <Link
                href={appUrl("/planos")}
                className="inline-flex rounded-full border border-white/25 px-5 py-2 text-[14px] font-semibold text-white/85 transition hover:border-white/60 hover:text-white"
              >
                Ver planos
              </Link>
            </div>
            <RenewQrModal open={renewOpen} onClose={() => setRenewOpen(false)} />
          </div>
        )}

        {!loading && status !== null && status.loggedIn && status.canWatch && (
          <>
            <div className="mt-6 rounded-md border border-white/10 bg-white/5 px-4 py-3 text-[14px] text-white/80">
              {status.planName ? (
                <>
                  Plano <strong className="text-white">{status.planName}</strong> · válido
                  até <strong className="text-white">{formatDateBR(status.expiresAt)}</strong>
                </>
              ) : (
                <>Plano ativo até {formatDateBR(status.expiresAt)}</>
              )}
              <span className="text-white/50">
                {" "}
                · TVs ativadas: {status.screensUsed} de {status.screensLimit}
              </span>
            </div>

            <form
              className="mt-6"
              onSubmit={(e) => {
                e.preventDefault();
                void activate(mac);
              }}
            >
              <label
                htmlFor="mac"
                className="block text-[13px] font-bold uppercase tracking-[0.12em] text-white/50"
              >
                MAC da TV
              </label>
              <input
                id="mac"
                value={mac}
                onChange={(e) => setMac(formatMacInput(e.target.value))}
                placeholder="AA:BB:CC:DD:EE:FF:GG:HH"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="mt-2 w-full rounded-md border border-white/15 bg-black/40 px-4 py-3 font-mono text-[16px] tracking-[0.12em] text-white placeholder:text-white/30 focus:border-red-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={
                  busy ||
                  mac.replace(/:/g, "").length < 12 ||
                  mac.replace(/:/g, "").length > 16
                }
                className="mt-3 inline-flex rounded-full btn-neon px-6 py-2.5 text-[15px] font-bold disabled:opacity-40"
              >
                {busy ? "Ativando…" : "Ativar TV"}
              </button>
            </form>

            {message && (
              <div
                className={
                  message.kind === "ok"
                    ? "mt-4 rounded-md border border-green-500/40 bg-green-500/10 px-4 py-3 text-[14px] text-green-200"
                    : "mt-4 rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-[14px] text-red-200"
                }
              >
                {message.text}
              </div>
            )}

            {status.macs.length > 0 && (
              <div className="mt-8">
                <h2 className="text-[15px] font-bold">Suas TVs</h2>
                <ul className="mt-3 space-y-2">
                  {status.macs.map((m) => (
                    <li
                      key={m.mac}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/10 bg-white/5 px-4 py-3"
                    >
                      <span className="font-mono text-[14px] tracking-[0.08em]">{m.mac}</span>
                      <span className="flex items-center gap-3 text-[13px] text-white/60">
                        <span>
                          {m.active ? "Ativa" : "Vencida"} · até {formatDateBR(m.expireDate)}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void activate(m.mac)}
                          className="font-bold text-white underline disabled:opacity-40"
                        >
                          Renovar
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
