/**
 * URL do botão "Suporte" a partir do contato configurado no admin
 * (aba Servidor Sigma, seção Suporte — os valores chegam no /api/panel/me).
 *
 * WhatsApp tem prioridade; com só o Telegram, abre o Telegram. Sem contato
 * preenchido, devolve null e o botão "Suporte" não é renderizado.
 */

export function supportUrl(
  whatsapp?: string | null,
  telegram?: string | null,
): string | null {
  const wa = (whatsapp ?? "").trim();
  if (wa) {
    return `https://wa.me/${wa}`;
  }
  const tg = (telegram ?? "").trim().replace(/^@/, "");
  if (tg) {
    return `https://t.me/${tg}`;
  }
  return null;
}

export type SupportOption = {
  kind: "whatsapp" | "telegram";
  label: string;
  url: string;
};

/**
 * tudo34: as DUAS opções de suporte para o botão flutuante — o cliente
 * escolhe WhatsApp ou Telegram. Só entram as que estão configuradas no
 * admin (support_whatsapp / support_telegram); sem nenhuma, a lista vem
 * vazia e o botão não é renderizado. A ordem é WhatsApp primeiro.
 */
export function supportOptions(
  whatsapp?: string | null,
  telegram?: string | null,
): SupportOption[] {
  const options: SupportOption[] = [];
  const wa = (whatsapp ?? "").trim();
  if (wa) {
    options.push({ kind: "whatsapp", label: "WhatsApp", url: `https://wa.me/${wa}` });
  }
  const tg = (telegram ?? "").trim().replace(/^@/, "");
  if (tg) {
    options.push({ kind: "telegram", label: "Telegram", url: `https://t.me/${tg}` });
  }
  return options;
}

/**
 * tudoQR (QR dentro do app): mensagem pré-preenchida do QR / link de
 * ajuda — vai como ?text= no wa.me. Antes vivia só no login
 * (src/app/login/page.tsx); agora é compartilhada: o QR do login e o QR
 * do menu de suporte dentro do app são o MESMO link. O número NUNCA é
 * fixo aqui: vem de me.support.whatsapp em tempo de execução (admin,
 * aba Servidor Sigma, seção Suporte).
 */
export const SUPPORT_HELP_MESSAGE = "Olá, preciso de ajuda com o CinePlus na TV";

/**
 * tudoQR: URL do QR / link de ajuda do suporte — a MESMA do login.
 * Sem número, devolve null (fail-closed, igual ao botão "Suporte").
 */
export function waHelpUrlFor(whatsapp?: string | null): string | null {
  const wa = (whatsapp ?? "").trim();
  return wa
    ? `https://wa.me/${wa}?text=${encodeURIComponent(SUPPORT_HELP_MESSAGE)}`
    : null;
}
