"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Navbar } from "@/components/navbar";
import { Footer } from "@/components/footer";
import {
  createPanelOrder,
  fetchPanelMe,
  fetchPanelPendingOrder,
  fetchPanelPlans,
  formatBRL,
  type PanelPlan,
} from "@/lib/panel";
import { cn } from "@/lib/cn";
import { appUrl } from "@/lib/paths";

/**
 * Planos do painel: cards com nome, preço, duração e selo RECOMENDADO.
 * "Assinar" cria o pedido (Pix) e NAVEGA para a página dedicada de
 * pagamento (/pagamento/pix?pedido=<id>) — o QR/código NÃO aparece mais
 * embaixo da grade (tudoPix). Sem login, redireciona para /login.
 */
export default function PlanosPage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [plans, setPlans] = useState<PanelPlan[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [ordering, setOrdering] = useState<number | null>(null);
  const [preselectedId, setPreselectedId] = useState<number | null>(null);
  /* tudoPix: plano com pedido pendente (o pagamento vive na página
     dedicada) — o card mostra "Ver pagamento" em vez de "Assinar". */
  const [pendingPlanId, setPendingPlanId] = useState<number | null>(null);
  /* tudo42: gateway ativo (vem do me) + CPF p/ NuPay/PicPay. */
  const [paymentGateway, setPaymentGateway] = useState<string>("");
  const [cpf, setCpf] = useState("");

  useEffect(() => {
    let alive = true;
    void fetchPanelMe().then((me) => {
      if (!alive) return;
      if (!me?.loggedIn) {
        /* tudoRenovarQR: quem veio pelo QR (?email=) cai no /login com o
           e-mail pré-preenchido e volta para os planos após entrar — o
           ?email= é aceito aqui e repassado, não perdido no redirect. */
        const q = new URLSearchParams(window.location.search);
        const emailParam = (q.get("email") ?? "").trim();
        const dest = emailParam
          ? `/login?email=${encodeURIComponent(emailParam)}&dest=planos`
          : "/login";
        router.replace(appUrl(dest));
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
                requestAnimationFrame(() => {
                  document
                    .querySelector(`[data-plan-id="${found.id}"]`)
                    ?.scrollIntoView({ behavior: "smooth", block: "center" });
                });
              }
            }
            /* tudo51 (B3) + tudoPix: pedido pendente? Só marca o card
               ("Ver pagamento") — o QR/copia-e-cola e o polling vivem na
               página dedicada de pagamento, não mais embaixo da grade.
               O pedido pendente vence o ?plano= na marcação. */
            void fetchPanelPendingOrder().then((pending) => {
              if (!alive || !pending?.order_id) return;
              if (pending.plan_id) setPendingPlanId(pending.plan_id);
              setPreselectedId(pending.plan_id ?? null);
            });
          }
        })
        .catch(() => {
          if (alive) setLoadError("Não foi possível carregar os planos. Tente novamente.");
        });
    });
    return () => {
      alive = false;
    };
  }, [router]);

  const subscribe = async (plan: PanelPlan) => {
    setOrderError(null);
    /* tudo42: NuPay e PicPay exigem o CPF do cliente — sem ele o
       pagamento nem é criado. Valida antes de chamar o servidor. */
    const digits = cpf.replace(/\D/g, "");
    if ((paymentGateway === "nupay" || paymentGateway === "picpay") && digits.length !== 11) {
      setOrderError("Informe o CPF (11 dígitos) para pagar.");
      return;
    }
    /* tudoPix: cria o pedido e NAVEGA para a página dedicada de pagamento
       com o id do pedido — o QR/código aparece lá, já visível sem rolar.
       Sem force_new: se já existe pedido pendente deste plano, a API
       devolve o QR antigo (proteção contra duplo clique). */
    setOrdering(plan.id);
    const result = await createPanelOrder(plan.id, undefined, undefined, digits || undefined);
    setOrdering(null);
    if (!result.ok) {
      // || em vez de ?? — "" ?? x devolve "" e a tela ficava sem erro nenhum.
      setOrderError(result.error || "Não foi possível criar o pedido. Tente novamente.");
      return;
    }
    const oid = result.order_id;
    router.push(
      appUrl(
        oid !== undefined && oid !== null && String(oid) !== ""
          ? `/pagamento/pix?pedido=${encodeURIComponent(String(oid))}`
          : "/pagamento/pix",
      ),
    );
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
              const preselected = preselectedId === plan.id;
              const hasPending = pendingPlanId === plan.id;
              return (
                <article
                  key={plan.id}
                  data-plan-id={plan.id}
                  className={cn(
                    "relative flex flex-col rounded-[18px] border bg-[#0f1220] p-6",
                    recommended ? "border-[#ff2bd6] shadow-[0_0_30px_rgba(255,43,214,0.25)]" : "border-[#222842]",
                    preselected && "ring-2 ring-[#22e6ff]/60",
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
                    {ordering === plan.id ? ((paymentGateway === "nupay" || paymentGateway === "picpay") ? "Gerando pagamento…" : "Gerando Pix…") : hasPending ? "Ver pagamento" : "Assinar"}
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

        </div>
      </main>
      <Footer />
    </>
  );
}
