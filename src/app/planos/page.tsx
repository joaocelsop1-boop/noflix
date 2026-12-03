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
import { cn } from "@/lib/cn";
import { appUrl } from "@/lib/paths";
import QRCode from "qrcode";

/** tudo51: o QR Lynx expira em 1h — após ~65 min o polling para e a tela
 * avisa, em vez de ficar "aguardando" um QR morto para sempre. */
const QR_EXPIRY_MS = 65 * 60 * 1000;

/**
 * Planos do painel: cards com nome, preço, duração e selo RECOMENDADO.
 * "Assinar" cria o pedido (Pix) e faz polling do status a cada 5s até
 * approved → "PLANO LIBERADO!" com botão para /browse.
 * Sem login, redireciona para /login.
 */
export default function PlanosPage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [plans, setPlans] = useState<PanelPlan[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [order, setOrder] = useState<PanelOrder | null>(null);
  const [orderPlan, setOrderPlan] = useState<PanelPlan | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [ordering, setOrdering] = useState<number | null>(null);
  const [approved, setApproved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [preselectedId, setPreselectedId] = useState<number | null>(null);
  /* tudo51 (B3/QR): QR expirado + relógio de fallback quando o pedido não
     traz created_at (o polling para após ~65 min). */
  const [qrExpired, setQrExpired] = useState(false);
  const orderSinceRef = useRef<number>(0);
  const pollRef = useRef<number | null>(null);
  /* tudo42: gateway ativo (vem do me) + CPF p/ NuPay + QR gerado no
     navegador quando o gateway só devolve o copia e cola (InfinityPay). */
  const [paymentGateway, setPaymentGateway] = useState<string>("");
  const [cpf, setCpf] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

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
      setChecking(false);
      setPaymentGateway(me.paymentGateway ?? "");
      void fetchPanelPlans()
        .then((list) => {
          if (alive) {
            setPlans(list);
            // ?plano=<id ou nome> (vem do site de vendas): já deixa o plano
            // selecionado e rola até ele.
            const q = new URLSearchParams(window.location.search).get("plano");
            if (q) {
              const found = list.find(
                (p) => String(p.id) === q || p.name.toLowerCase() === q.toLowerCase(),
              );
              if (found) {
                setPreselectedId(found.id);
                setOrderPlan(found);
                requestAnimationFrame(() => {
                  document
                    .querySelector(`[data-plan-id="${found.id}"]`)
                    ?.scrollIntoView({ behavior: "smooth", block: "center" });
                });
              }
            }
            /* tudo51 (B3): pedido pendente? Restaura o QR/copia-e-cola e o
               polling retoma sozinho (o efeito do polling observa
               order.order_id) — sem criar pedido novo. O pedido pendente
               vence o ?plano= (é o que está por pagar). */
            void fetchPanelPendingOrder().then((pending) => {
              if (!alive || !pending?.order_id) return;
              const plan = list.find((p) => p.id === pending.plan_id) ?? null;
              orderSinceRef.current = Date.now();
              setOrder(pending);
              setOrderPlan(plan);
              setApproved(false);
              setQrExpired(false);
              if (plan) setPreselectedId(plan.id);
            });
          }
        })
        .catch(() => {
          if (alive) setLoadError("Não foi possível carregar os planos. Tente novamente.");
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
      void QRCode.toDataURL(payCode, { margin: 1, width: 224 }).then((url) => {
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

  const subscribe = async (plan: PanelPlan) => {
    setOrderError(null);
    setApproved(false);
    setQrExpired(false);
    /* tudo42: NuPay e PicPay exigem o CPF do cliente — sem ele o
       pagamento nem é criado. Valida antes de chamar o servidor. */
    const digits = cpf.replace(/\D/g, "");
    if ((paymentGateway === "nupay" || paymentGateway === "picpay") && digits.length !== 11) {
      setOrderError("Informe o CPF (11 dígitos) para pagar.");
      return;
    }
    /* "Gerar novo Pix" (já existe pedido deste plano): força uma cobrança
       nova na API em vez de devolver o QR antigo. O primeiro "Assinar"
       continua reaproveitando (proteção contra duplo clique). */
    const hadOrder = Boolean(order && orderPlan?.id === plan.id);
    setOrder(null);
    setOrderPlan(plan);
    setOrdering(plan.id);
    const result = await createPanelOrder(plan.id, undefined, hadOrder, digits || undefined);
    setOrdering(null);
    if (!result.ok) {
      // || em vez de ?? — "" ?? x devolve "" e a tela ficava sem erro nenhum.
      setOrderError(result.error || "Não foi possível criar o pedido. Tente novamente.");
      setOrderPlan(null);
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

  if (checking) {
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
          <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#ff2bd6]">
            CinePlus · Planos
          </p>
          <h1 className="mt-1 font-display text-[clamp(1.6rem,4vw,2.6rem)] leading-none text-white">
            Escolha seu plano
          </h1>
          <p className="mt-2 max-w-[60ch] text-[13px] text-white/50">
            Pague com Pix e assista na hora. O acesso libera automaticamente após a
            confirmação do pagamento.
          </p>

          {loadError && (
            <p role="alert" className="mt-6 rounded-md border border-[#ff6b6b]/40 bg-[#ff6b6b]/10 px-3 py-2 text-sm text-[#ff6b6b]">
              {loadError}
            </p>
          )}

          {!loadError && plans.length === 0 && (
            <p className="mt-8 text-sm text-white/50">Carregando planos…</p>
          )}

          {/* tudo42: CPF — só aparece quando o gateway é NuPay ou PicPay (os dois exigem o CPF de quem paga) */}
          {(paymentGateway === "nupay" || paymentGateway === "picpay") && (
            <div className="mx-auto mt-6 max-w-md">
              <label htmlFor="cpf" className="block text-left text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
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
              <p className="mt-1.5 text-left text-xs text-white/45">{paymentGateway === "nupay" ? "O NuPay exige o CPF de quem paga. O pagamento é autorizado no app do Nubank e o plano libera sozinho." : "O PicPay exige o CPF de quem paga. O pagamento é feito no app PicPay e o plano libera sozinho."}</p>
            </div>
          )}

          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {plans.map((plan) => {
              const recommended = Boolean(plan.is_recommended);
              const selected = orderPlan?.id === plan.id;
              const preselected = preselectedId === plan.id;
              return (
                <article
                  key={plan.id}
                  data-plan-id={plan.id}
                  className={cn(
                    "relative flex flex-col rounded-[18px] border bg-[#0f1220] p-6",
                    recommended ? "border-[#ff2bd6] shadow-[0_0_30px_rgba(255,43,214,0.25)]" : "border-[#222842]",
                    selected && "ring-2 ring-[#22e6ff]",
                    preselected && !selected && "ring-2 ring-[#22e6ff]/60",
                  )}
                >
                  {recommended && (
                    <span className="absolute -top-3 left-6 rounded-full bg-[#ff2bd6] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-white">
                      Recomendado
                    </span>
                  )}
                  {preselected && !recommended && (
                    <span className="absolute -top-3 left-6 rounded-full bg-[#ff2bd6] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-white">
                      Selecionado
                    </span>
                  )}
                  <h2 className="text-lg font-bold text-white">{plan.name}</h2>
                  <p className="mt-3 font-display text-[40px] leading-none text-white">{formatBRL(plan.price)}</p>
                  <p className="mt-1 text-[13px] text-white/50">
                    {plan.duration_days} dia{plan.duration_days === 1 ? "" : "s"} de acesso
                    {/* tudo51 (B5): nº de telas do plano (plan.screens do
                        banco, fallback 1) — Anual 2, Mensal 1, Quinzenal 1. */}
                    {` · ${plan.screens ?? 1} ${(plan.screens ?? 1) === 1 ? "tela" : "telas"}`}
                  </p>
                  <button
                    type="button"
                    disabled={ordering !== null}
                    onClick={() => void subscribe(plan)}
                    className={cn(
                      "mt-6 w-full rounded-md py-2.5 text-sm font-bold transition disabled:opacity-60",
                      recommended
                        ? "btn-neon"
                        : "bg-[#1b2036] text-[#f2f4ff] hover:bg-[#222842]",
                    )}
                  >
                    {ordering === plan.id ? ((paymentGateway === "nupay" || paymentGateway === "picpay") ? "Gerando pagamento…" : "Gerando Pix…") : selected ? "Gerar novo Pix" : "Assinar"}
                  </button>
                </article>
              );
            })}
          </div>

          {orderError && (
            <p role="alert" className="mt-6 rounded-md border border-[#ff6b6b]/40 bg-[#ff6b6b]/10 px-3 py-2 text-sm text-[#ff6b6b]">
              {orderError}
            </p>
          )}

          {/* Pix do pedido */}
          {order?.ok && !approved && (
            <section className="mx-auto mt-10 max-w-lg rounded-[18px] border border-[#222842] bg-[#0f1220] p-6 text-center">
              <h2 className="text-lg font-bold text-white">{isNuPay ? "Pague com NuPay para liberar" : isPicPay ? "Pague com PicPay para liberar" : "Pague com Pix para liberar"}</h2>
              <p className="mt-1 text-sm text-white/55">
                {orderPlan?.name} ·{" "}
                <span className="font-semibold text-white">
                  {formatBRL(order.amount ?? orderPlan?.price ?? 0)}
                </span>
              </p>
              {/* tudo51: QR expirado — o polling já parou; gera outro em vez
                  de mostrar um QR morto com "aguardando". */}
              {qrExpired ? (
                <>
                  <p role="alert" className="mt-5 rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
                    QR expirado — o Pix vale por 1 hora. Gere outro para pagar.
                  </p>
                  <button
                    type="button"
                    disabled={ordering !== null || !orderPlan}
                    onClick={() => orderPlan && void subscribe(orderPlan)}
                    className="mt-5 w-full rounded-md bg-white py-2.5 text-sm font-bold text-black transition hover:bg-white/85 disabled:opacity-60"
                  >
                    {ordering === orderPlan?.id ? "Gerando Pix…" : "Gerar novo Pix"}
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
                        className="mt-5 block w-full rounded-md bg-[#820ad1] py-3 text-sm font-bold text-white transition hover:bg-[#9b2ee8]"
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
                  <p className="mt-4 flex items-center justify-center gap-2 text-xs text-white/45">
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
                      className="mx-auto mt-5 h-56 w-56 rounded-lg bg-white p-2"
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
                  <p className="mt-4 flex items-center justify-center gap-2 text-xs text-white/45">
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
                      className="mx-auto mt-5 h-56 w-56 rounded-lg bg-white p-2"
                    />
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
                  <p className="mt-4 flex items-center justify-center gap-2 text-xs text-white/45">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                    {isManual
                      ? "Após pagar, seu acesso é liberado assim que confirmarmos o pagamento."
                      : "Aguardando pagamento… conferimos automaticamente a cada 5 segundos."}
                  </p>
                </>
              )}
            </section>
          )}

          {/* liberado */}
          {approved && (
            <section className="mx-auto mt-10 max-w-lg rounded-xl border border-[#25d366]/40 bg-[#25d366]/10 p-6 text-center">
              <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#25d366]">
                Pagamento confirmado
              </p>
              <h2 className="mt-2 text-2xl font-bold text-white">PLANO LIBERADO!</h2>
              <p className="mt-1 text-sm text-white/60">
                Seu plano {orderPlan?.name ?? ""} já está ativo. Bom filme!
              </p>
              <Link
                href={appUrl("/")}
                className="mt-5 inline-block rounded-md btn-neon px-6 py-3 text-sm font-bold transition"
              >
                Assistir agora
              </Link>
            </section>
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}
