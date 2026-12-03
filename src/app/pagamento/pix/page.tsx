"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Navbar } from "@/components/navbar";
import { Footer } from "@/components/footer";
import {
  createPanelOrder,
  fetchPanelMe,
  fetchPanelOrderStatus,
  fetchPanelPendingOrder,
  fetchPanelPlans,
  formatBRL,
  type PanelOrder,
  type PanelPlan,
} from "@/lib/panel";
import { appUrl } from "@/lib/paths";
import QRCode from "qrcode";

/** tudoPix: página dedicada de pagamento — o QR/código aparecia embaixo
 * da grade de planos em /planos e o cliente tinha que rolar para ver.
 * Agora o "Assinar" cria o pedido e navega para cá com ?pedido=<id>;
 * o pedido pendente é retomado pelo endpoint de sempre
 * (fetchPanelPendingOrder) e o polling de 5s confirma sozinho, como
 * antes — só mudou o lugar da tela. Ao confirmar, vai para a Início. */
const QR_EXPIRY_MS = 65 * 60 * 1000;

export default function PagamentoPixPage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [order, setOrder] = useState<PanelOrder | null>(null);
  const [orderPlan, setOrderPlan] = useState<PanelPlan | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [approved, setApproved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [qrExpired, setQrExpired] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [cpf, setCpf] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const orderSinceRef = useRef<number>(0);
  const pollRef = useRef<number | null>(null);

  /* Pix a mostrar: QR do gateway ou QR fixo do admin (manual); o mesmo vale
     para o copia e cola. No modo manual não há pix_code do gateway. */
  const payQr = order?.pix_qr_url || order?.pix_fixed_qr || qrDataUrl || null;
  const payCode = order?.pix_code || order?.pix_fixed_code || null;
  const isManual = order?.mode === "manual";
  const isNuPay = order?.mode === "nupay";
  const isPicPay = order?.mode === "picpay";
  const manualEmpty =
    isManual && !payQr && !payCode && !order?.pix_key;

  useEffect(() => {
    let alive = true;
    void fetchPanelMe().then((me) => {
      if (!alive) return;
      if (!me?.loggedIn) {
        router.replace(appUrl("/login"));
        return;
      }
      const pedidoParam = new URLSearchParams(window.location.search).get("pedido");
      const resolvePlan = (o: PanelOrder | null) => {
        if (!o?.plan_id) return;
        void fetchPanelPlans()
          .then((list) => {
            if (alive) setOrderPlan(list.find((p) => p.id === o.plan_id) ?? null);
          })
          .catch(() => {
            /* sem a lista, o nome do plano some mas o valor (order.amount)
               continua vindo do pedido */
          });
      };
      void fetchPanelPendingOrder().then((pending) => {
        if (!alive) return;
        if (pending?.order_id && (!pedidoParam || String(pending.order_id) === pedidoParam)) {
          orderSinceRef.current = Date.now();
          setOrder(pending);
          setQrExpired(false);
          resolvePlan(pending);
          setChecking(false);
          return;
        }
        /* Sem pedido pendente correspondente: o ?pedido= pode ser um pedido
           já pago (refresh após aprovar) — confere o status antes de
           desistir, para não perder a tela de "PLANO LIBERADO!". */
        if (pedidoParam) {
          void fetchPanelOrderStatus(pedidoParam).then((status) => {
            if (!alive) return;
            if (status?.status === "approved") {
              setApproved(true);
            } else {
              setNotFound("Este pedido não foi encontrado, já foi pago ou foi cancelado. Gere um novo Pix em Planos.");
            }
            setChecking(false);
          });
          return;
        }
        /* Sem ?pedido= e sem pendente: nada para pagar aqui. */
        router.replace(appUrl("/planos"));
      });
    });
    return () => {
      alive = false;
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [router]);

  /* tudo42: o InfinityPay só devolve o copia e cola (sem imagem) — gera o
     QR no navegador a partir do código para o cliente escanear. */
  useEffect(() => {
    let alive = true;
    setQrDataUrl(null);
    if (payCode && !order?.pix_qr_url && !order?.pix_fixed_qr) {
      void QRCode.toDataURL(payCode, { margin: 1, width: 256 }).then((url) => {
        if (alive) setQrDataUrl(url);
      }).catch(() => {
        /* sem QR gerado o copia e cola continua funcionando */
      });
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payCode]);

  /* tudo51: idade do pedido — created_at do PHP ("2026-11-29 10:00:00",
     UTC) quando há; senão, o tempo desde que o pedido apareceu nesta
     sessão (fallback do restore/criação). */
  const orderAgeMs = (o: PanelOrder): number => {
    if (o.created_at) {
      const raw = o.created_at.trim();
      const iso = raw.includes("T") ? raw : raw.replace(" ", "T");
      const withZone = /([+-]\d{2}:?\d{2}|Z)$/.test(iso) ? iso : `${iso}Z`;
      const parsed = Date.parse(withZone);
      if (Number.isFinite(parsed)) return Date.now() - parsed;
    }
    return Date.now() - orderSinceRef.current;
  };

  /* polling do pedido a cada 5s até approved/cancelled — e até ~65 min
     (QR expirado: para e avisa, em vez de aguardar para sempre). */
  useEffect(() => {
    if (!order?.order_id || approved) return;
    const tick = async () => {
      if (orderAgeMs(order) > QR_EXPIRY_MS) {
        setQrExpired(true);
        if (pollRef.current) window.clearInterval(pollRef.current);
        return;
      }
      const status = await fetchPanelOrderStatus(order.order_id as number | string);
      if (!status) return;
      if (status.status === "approved") {
        setApproved(true);
        if (pollRef.current) window.clearInterval(pollRef.current);
      } else if (status.status === "cancelled") {
        setOrderError("Este pedido foi cancelado. Gere um novo pedido para tentar de novo.");
        if (pollRef.current) window.clearInterval(pollRef.current);
      }
    };
    void tick();
    pollRef.current = window.setInterval(() => void tick(), 5000);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.order_id, approved]);

  /* "Gerar novo Pix" (QR expirado): força uma cobrança nova na API em vez
     de devolver o QR antigo. NuPay e PicPay exigem o CPF de quem paga. */
  const regenerate = async () => {
    if (!orderPlan) return;
    const digits = cpf.replace(/\D/g, "");
    if ((isNuPay || isPicPay) && digits.length !== 11) {
      setOrderError("Informe o CPF (11 dígitos) para pagar.");
      return;
    }
    setOrderError(null);
    setQrExpired(false);
    setRegenerating(true);
    const result = await createPanelOrder(orderPlan.id, undefined, true, digits || undefined);
    setRegenerating(false);
    if (!result.ok) {
      setOrderError(result.error || "Não foi possível criar o pedido. Tente novamente.");
      return;
    }
    setOrder(result);
    orderSinceRef.current = Date.now();
  };

  const copyPix = async () => {
    if (!payCode) return;
    try {
      await navigator.clipboard.writeText(payCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      /* clipboard indisponível — o código continua visível para copiar à mão */
    }
  };

  if (checking || (!order && !approved && !notFound)) {
    return (
      <main className="grid min-h-screen place-items-center bg-black">
        <span className="h-8 w-8 animate-spin rounded-full border-2 border-white/25 border-t-[#22e6ff]" />
      </main>
    );
  }

  return (
    <>
      <Navbar />
      <main className="min-h-screen bg-[#07080f] pb-16 pt-24 md:pt-28">
        <div className="mx-auto max-w-[1100px] px-4 md:px-12">
          <Link
            href={appUrl("/planos")}
            className="text-[13px] font-semibold text-white/50 transition hover:text-white"
          >
            ← Voltar para os planos
          </Link>

          {notFound ? (
            <section className="mx-auto mt-8 max-w-lg rounded-[18px] border border-[#222842] bg-[#0f1220] p-6 text-center">
              <h1 className="font-display text-[28px] leading-none text-white">Pagamento não encontrado</h1>
              <p className="mt-2 text-sm text-white/60">{notFound}</p>
              <Link
                href={appUrl("/planos")}
                className="mt-5 inline-block rounded-md btn-neon px-6 py-3 text-sm font-bold transition"
              >
                Ver planos
              </Link>
            </section>
          ) : approved ? (
            <section className="mx-auto mt-8 max-w-lg rounded-[18px] border border-[#25d366]/40 bg-[#25d366]/10 p-6 text-center">
              <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#25d366]">
                Pagamento confirmado
              </p>
              <h1 className="mt-2 font-display text-[32px] leading-none text-white">PLANO LIBERADO!</h1>
              <p className="mt-2 text-sm text-white/60">
                {orderPlan ? `Seu plano ${orderPlan.name} já está ativo.` : "Seu plano já está ativo."} Bom filme!
              </p>
              <Link
                href={appUrl("/")}
                className="mt-5 inline-block rounded-md btn-neon px-6 py-3 text-sm font-bold transition"
              >
                Assistir agora
              </Link>
            </section>
          ) : order?.ok ? (
            <section className="mx-auto mt-8 max-w-lg rounded-[18px] border border-[#222842] bg-[#0f1220] p-6 text-center">
              <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#ff2bd6]">
                CinePlus · Pagamento
              </p>
              <h1 className="mt-2 font-display text-[32px] leading-none text-white">
                {isNuPay ? "Pague com NuPay para liberar" : isPicPay ? "Pague com PicPay para liberar" : "Pague com Pix para liberar"}
              </h1>
              <p className="mt-2 text-sm text-white/55">
                {orderPlan?.name ?? "Plano"} ·{" "}
                <span className="font-semibold text-white">
                  {formatBRL(order.amount ?? orderPlan?.price ?? 0)}
                </span>
                {orderPlan ? (
                  <>
                    {" · "}
                    {orderPlan.duration_days} dia{orderPlan.duration_days === 1 ? "" : "s"}
                    {` · ${orderPlan.screens ?? 1} ${(orderPlan.screens ?? 1) === 1 ? "tela" : "telas"}`}
                  </>
                ) : null}
              </p>

              {orderError && (
                <p role="alert" className="mt-5 rounded-md border border-[#ff6b6b]/40 bg-[#ff6b6b]/10 px-3 py-2 text-left text-sm text-[#ff6b6b]">
                  {orderError}
                </p>
              )}

              {qrExpired ? (
                <>
                  <p role="alert" className="mt-5 rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
                    QR expirado — o Pix vale por 1 hora. Gere outro para pagar.
                  </p>
                  {(isNuPay || isPicPay) && (
                    <div className="mt-5 text-left">
                      <label htmlFor="cpf" className="block text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
                        CPF (para pagar)
                      </label>
                      <input
                        id="cpf"
                        inputMode="numeric"
                        autoComplete="off"
                        value={cpf}
                        onChange={(e) => {
                          const d = e.target.value.replace(/\D/g, "").slice(0, 11);
                          setCpf(d.replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d{1,2})$/, "$1-$2"));
                        }}
                        placeholder="000.000.000-00"
                        className="mt-1.5 w-full rounded-md border border-white/15 bg-black/60 px-3 py-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#22e6ff] focus:outline-none"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={regenerating || !orderPlan}
                    onClick={() => void regenerate()}
                    className="mt-5 w-full rounded-md bg-white py-2.5 text-sm font-bold text-black transition hover:bg-white/85 disabled:opacity-60"
                  >
                    {regenerating ? "Gerando Pix…" : "Gerar novo Pix"}
                  </button>
                </>
              ) : isNuPay ? (
                <>
                  {order.payment_url ? (
                    <>
                      <a
                        href={order.payment_url}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-6 block w-full rounded-md bg-[#820ad1] py-3 text-sm font-bold text-white transition hover:bg-[#9b2ee8]"
                      >
                        Pagar com NuPay
                      </a>
                      <p className="mt-3 text-sm text-white/60">
                        Você vai para o app do Nubank autorizar o pagamento. O plano libera sozinho assim que você pagar — não precisa avisar ninguém.
                      </p>
                    </>
                  ) : (
                    <p role="alert" className="mt-5 rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
                      O NuPay não devolveu o link de pagamento. Gere um novo pedido para tentar de novo.
                    </p>
                  )}
                  <p className="mt-5 flex items-center justify-center gap-2 text-xs text-white/45">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                    Aguardando pagamento… conferimos automaticamente a cada 5 segundos.
                  </p>
                </>
              ) : isPicPay ? (
                <>
                  {payQr ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={payQr}
                      alt="QR Code PicPay"
                      className="mx-auto mt-6 h-64 w-64 rounded-lg bg-white p-2"
                    />
                  ) : null}
                  {order.payment_url ? (
                    <a
                      href={order.payment_url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-5 block w-full rounded-md bg-[#21c25e] py-3 text-sm font-bold text-white transition hover:bg-[#1da851]"
                    >
                      Pagar com PicPay
                    </a>
                  ) : null}
                  {payCode && (
                    <div className="mt-5 text-left">
                      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
                        Código copia e cola
                      </p>
                      <p className="mt-1.5 break-all rounded-md border border-white/15 bg-black/60 p-3 text-xs leading-relaxed text-white/80">
                        {payCode}
                      </p>
                      <button
                        type="button"
                        onClick={() => void copyPix()}
                        className="mt-3 w-full rounded-md bg-white py-2.5 text-sm font-bold text-black transition hover:bg-white/85"
                      >
                        {copied ? "Código copiado!" : "Copiar código Pix"}
                      </button>
                    </div>
                  )}
                  <p className="mt-3 text-sm text-white/60">
                    Escaneie o QR com o app PicPay, copie o código Pix ou toque no botão. O plano libera sozinho assim que você pagar — não precisa avisar ninguém.
                  </p>
                  <p className="mt-5 flex items-center justify-center gap-2 text-xs text-white/45">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                    Aguardando pagamento… conferimos automaticamente a cada 5 segundos.
                  </p>
                </>
              ) : manualEmpty ? (
                <p role="alert" className="mt-5 rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-left text-sm text-amber-200">
                  O pagamento manual ainda não foi configurado pelo administrador. Fale com o suporte para concluir sua assinatura.
                </p>
              ) : (
                <>
                  {payQr ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={payQr}
                      alt="QR Code Pix"
                      className="mx-auto mt-6 h-64 w-64 rounded-lg bg-white p-2"
                    />
                  ) : null}
                  <p className="mt-3 text-xs text-white/45">Este QR vale por 1 hora.</p>
                  {payCode && (
                    <div className="mt-5 text-left">
                      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
                        Código copia e cola
                      </p>
                      <p className="mt-1.5 break-all rounded-md border border-white/15 bg-black/60 p-3 text-xs leading-relaxed text-white/80">
                        {payCode}
                      </p>
                      <button
                        type="button"
                        onClick={() => void copyPix()}
                        className="mt-3 w-full rounded-md bg-white py-2.5 text-sm font-bold text-black transition hover:bg-white/85"
                      >
                        {copied ? "Código copiado!" : "Copiar código Pix"}
                      </button>
                    </div>
                  )}
                  {isManual && order.pix_key && (
                    <div className="mt-5 text-left">
                      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
                        Chave Pix
                      </p>
                      <p className="mt-1.5 break-all rounded-md border border-white/15 bg-black/60 p-3 text-sm text-white/80">
                        {order.pix_key}
                      </p>
                      {order.pix_beneficiary && (
                        <p className="mt-2 text-xs text-white/50">
                          Beneficiário: <span className="font-semibold text-white/80">{order.pix_beneficiary}</span>
                        </p>
                      )}
                    </div>
                  )}
                  <p className="mt-5 flex items-center justify-center gap-2 text-xs text-white/45">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                    {isManual
                      ? "Após pagar, seu acesso é liberado assim que confirmarmos o pagamento."
                      : "Aguardando pagamento… conferimos automaticamente a cada 5 segundos."}
                  </p>
                </>
              )}
            </section>
          ) : null}
        </div>
      </main>
      <Footer />
    </>
  );
}
