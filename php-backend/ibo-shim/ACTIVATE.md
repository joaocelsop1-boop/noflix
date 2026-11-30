# Ativar minha TV — ativação automática de MAC no painel IBO

O cliente digita o MAC que aparece no app da TV na página **Ativar minha
TV** (`/app/ativar-tv`, link no menu da conta) e o sistema ativa sozinho:
confere o plano pago, pega uma linha Xtream livre do pool, grava o MAC no
painel IBO e mostra a validade. Ninguém precisa ativar na mão — nem de
madrugada.

## Peças

| Peça | Onde | O que faz |
|---|---|---|
| `a/activate.php` | painel IBO (`paineis.cineplus.shop`) | recebe `{mac, username, password, server_url, expire_date, title}` + header `X-Ibo-Activate-Secret`, insere/atualiza a linha do MAC na tabela `ibo` (mesmo formato da ativação manual em `users_create.php`) |
| `php-backend/ibo-shim/activate.php` | serviço PHP do NOFLIX | GET = status da conta; POST = valida login + plano + limite de telas, reserva uma linha do pool, chama o painel e registra a ativação |
| `src/app/ativar-tv/page.tsx` + `src/components/activate-tv-screen.tsx` | app Next.js | página + formulário do MAC |
| tabelas `ibo_lines` e `ibo_activations` | MySQL `minetv` | criadas sozinhas na primeira chamada (CREATE TABLE IF NOT EXISTS) |

## Fluxo (POST)

1. Sessão do site (`current_user`) + plano ativo (`user_can_watch`).
2. MAC normalizado para `AA:BB:CC:DD:EE:FF` ou `AA:BB:CC:DD:EE:FF:GG:HH`
   (12–16 hex; aceita com/sem `:`, minúsculo). O app mostra o MAC derivado
   do Android ID (8 pares, 16 hex) — a ponte aceitava só 12 e rejeitaria
   todo aparelho real; corrigido em 30/11.
3. MAC já ativado pelo mesmo usuário → **reutiliza a linha** e só atualiza
   a validade no painel (não consome linha nova). MAC de outro usuário →
   `409 mac-taken`.
4. MAC novo: conta os MACs com validade vigente; se já bateu o limite de
   telas do plano (`plans.screens`: Quinzenal 1, Mensal 1, Anual 2) →
   `409 limit-reached`.
5. Reserva a próxima linha `free` do pool (transação + `FOR UPDATE`).
6. Chama o painel; se falhar, **devolve a linha ao pool**.
7. Grava em `ibo_activations` e devolve `{ok, mac, expireDate}`.
8. Validade do MAC no painel = validade do plano do cliente. Quando o
   plano renova, o cliente reativa na página e a validade atualiza.

## Variáveis de ambiente (Coolify)

| App | Variável | Valor |
|---|---|---|
| painel-ibo-chatnew | `IBO_ACTIVATE_SECRET` | segredo compartilhado (o mesmo nos dois apps) |
| noflix (serviço PHP) | `IBO_ACTIVATE_SECRET` | o mesmo valor do painel |
| noflix (serviço PHP) | `IBO_PANEL_BASE_URL` | opcional, padrão `https://paineis.cineplus.shop` |

Sem o segredo, o endpoint do painel recusa tudo com
`activate-secret-missing` (fail-closed). O segredo **nunca** vai em
arquivo, log ou resposta — ele é entregue ao dono para colar nas envs.

## Pool de linhas Xtream (`ibo_lines`)

Uma linha = um login Xtream do painel do fornecedor
(`http://nslistam3u6olwz.xyz`, renovado em 29/11). Cada cliente (cada MAC)
consome UMA linha — a linha do app web (sigma) **não** pode ser usada aqui
(ela já serve o site; dividir a linha derruba quem está assistindo).

**Como o dono adiciona linhas** — criar a linha no painel do fornecedor e
rodar no MySQL do NOFLIX (terminal do contêiner `db` no Coolify, ou o
phpMyAdmin/adminer que ele usar):

```sql
INSERT INTO ibo_lines (server_url, username, password)
VALUES ('http://nslistam3u6olwz.xyz', 'USUARIO_DA_LINHA', 'SENHA_DA_LINHA');
```

- `server_url` pode ser `''` (vazio) — aí a ponte usa o `sigma_url` das
  settings do CinePlus.
- Uma linha por aparelho: o pool precisa de tantas linhas quantos clientes
  com TV ativa. Linha usada não volta sozinha — se um cliente cancelar, o
  dono libera na mão:
  ```sql
  UPDATE ibo_lines SET status='free', assigned_mac=NULL, assigned_email=NULL, assigned_at=NULL WHERE username='USUARIO_DA_LINHA';
  DELETE FROM ibo_activations WHERE mac='AA:BB:CC:DD:EE:FF';
  ```
  (e apaga a linha do MAC no painel IBO em `users.php`, se quiser).

**Ver o pool:**

```sql
SELECT id, username, status, assigned_mac, assigned_email FROM ibo_lines;
SELECT user_id, email, mac, expire_date FROM ibo_activations;
```

## Erros (o que cada um significa)

| Código | Significado / o que fazer |
|---|---|
| `not-logged-in` (401) | sem sessão — a página mostra o botão de login |
| `plan-inactive` (403) | plano vencido/inativo — renovar primeiro |
| `invalid-mac` (400) | MAC com formato errado |
| `mac-taken` (409) | MAC já ativado em outra conta |
| `limit-reached` (409) | plano já tem o máximo de TVs — trocar de plano ou liberar um MAC |
| `pool-empty` (503) | **pool sem linhas livres — adicionar linhas (ver acima)** |
| `panel-error` (502) | a ponte não conseguiu falar com o painel IBO |
| `activate-secret-missing` (500) | env `IBO_ACTIVATE_SECRET` faltando num dos dois apps |
| `bad-secret` (401, só no log do painel) | segredo diferente nos dois apps — conferir as envs |
| `rate-limited` (429, painel) | mais de 30 tentativas em 10 min do mesmo IP |

## Teste (junior)

1. Adicionar 1 linha no pool (SQL acima).
2. Instalar o APK final no aparelho e abrir — anotar o MAC da tela.
3. Entrar no app web como `junior@gmail.com` (Quinzenal, 1 tela) →
   menu da conta → **Ativar minha TV** → digitar o MAC → sucesso.
4. No painel IBO (`users.php`) o MAC aparece com a linha e a validade
   do plano do junior. No app da TV, o conteúdo carrega.
5. Repetir o mesmo MAC → reativação (não consome outra linha).
6. MAC errado → erro claro; plano vencido → erro claro (testar com uma
   conta sem plano ativo, se houver).

## O que NÃO muda

- Bloqueio de TV ao vivo no shim (o painel IBO não devolve canais).
- O fix do diagnóstico (`?diag=1`).
- O APK não foi tocado nesta entrega.
