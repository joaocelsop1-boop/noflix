-- Banco de dados para CinePlus WebPlayer + Painel ADM
-- IMPORTANTE (cPanel / hospedagem compartilhada): NÃO crie o banco por aqui.
-- Crie o banco em cPanel > MySQL Databases (o nome fica com prefixo, ex.:
-- storestreaming_minetv), adicione o usuário ao banco com TODOS os privilégios
-- e importe ESTE arquivo dentro desse banco pelo phpMyAdmin.
-- Todas as tabelas usam CREATE TABLE IF NOT EXISTS: reimportar é seguro.

-- 1. Tabela de Configurações Gerais e do Servidor Sigma
CREATE TABLE IF NOT EXISTS `settings` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `sigma_url` VARCHAR(255) NOT NULL DEFAULT 'http://seuservidor.com:8080',
  `sigma_username` VARCHAR(100) NOT NULL DEFAULT '',
  `sigma_password` VARCHAR(100) NOT NULL DEFAULT '',
  `panel_proxy` VARCHAR(255) NOT NULL DEFAULT '',
  `site_name` VARCHAR(100) NOT NULL DEFAULT 'CinePlus',
  `affiliate_percent` INT NOT NULL DEFAULT 10,
  `trial_hours` INT NOT NULL DEFAULT 3,
  `mp_access_token` VARCHAR(255) NOT NULL DEFAULT '',
  `pix_key` VARCHAR(255) NOT NULL DEFAULT '',
  `payment_gateway` VARCHAR(20) NOT NULL DEFAULT 'mp',
  `pix_fixed_code` TEXT NULL,
  `pix_fixed_qr` TEXT NULL,
  `pix_beneficiary` VARCHAR(120) NOT NULL DEFAULT '',
  `lynx_api_key` VARCHAR(255) NOT NULL DEFAULT '',
  `lynx_webhook_secret` VARCHAR(255) NOT NULL DEFAULT '',
  `efi_client_id` VARCHAR(255) NOT NULL DEFAULT '',
  `efi_client_secret` VARCHAR(255) NOT NULL DEFAULT '',
  `efi_cert_path` VARCHAR(255) NOT NULL DEFAULT '',
  `efi_cert_password` VARCHAR(255) NOT NULL DEFAULT '',
  `efi_pix_description` VARCHAR(140) NOT NULL DEFAULT '',
  `efi_sandbox` TINYINT(1) NOT NULL DEFAULT 0,
  `asaas_api_key` VARCHAR(255) NOT NULL DEFAULT '',
  `asaas_sandbox` TINYINT(1) NOT NULL DEFAULT 0,
  `nupay_merchant_key` VARCHAR(255) NOT NULL DEFAULT '',
  `nupay_merchant_token` VARCHAR(255) NOT NULL DEFAULT '',
  `nupay_sandbox` TINYINT(1) NOT NULL DEFAULT 0,
  `infinity_client_id` VARCHAR(255) NOT NULL DEFAULT '',
  `infinity_client_secret` VARCHAR(255) NOT NULL DEFAULT '',
  `picpay_token` VARCHAR(255) NOT NULL DEFAULT '',
  `support_whatsapp` VARCHAR(30) NOT NULL DEFAULT '',
  `support_telegram` VARCHAR(100) NOT NULL DEFAULT '',
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

INSERT INTO `settings` (`id`, `sigma_url`, `sigma_username`, `sigma_password`, `site_name`, `affiliate_percent`, `trial_hours`, `pix_fixed_code`, `pix_fixed_qr`)
VALUES (1, 'http://seuservidor.com:8080', 'demo_user', 'demo_pass', 'CinePlus', 10, 3, '', '')
ON DUPLICATE KEY UPDATE `id`=1;

-- 2. Tabela de Planos
CREATE TABLE IF NOT EXISTS `plans` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(50) NOT NULL,
  `price` DECIMAL(10,2) NOT NULL,
  `duration_days` INT NOT NULL,
  -- tudo51 (B5): quantas sessões simultâneas (telas) o plano permite.
  -- Decisão do usuário: Quinzenal 1, Mensal 1, Anual 2.
  `screens` INT NOT NULL DEFAULT 1,
  `is_recommended` TINYINT(1) DEFAULT 0,
  `active` TINYINT(1) DEFAULT 1
) ENGINE=InnoDB;

INSERT INTO `plans` (`id`, `name`, `price`, `duration_days`, `screens`, `is_recommended`, `active`) VALUES
(1, 'Quinzenal', 15.00, 15, 1, 0, 1),
(2, 'Mensal', 25.00, 30, 1, 1, 1),
(3, 'Anual', 70.00, 365, 2, 0, 1)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`);

-- 3. Tabela de Usuários / Clientes e Administradores
CREATE TABLE IF NOT EXISTS `users` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(100) NOT NULL,
  `email` VARCHAR(150) NOT NULL UNIQUE,
  `password` VARCHAR(255) NOT NULL,
  `whatsapp` VARCHAR(30) DEFAULT NULL,
  `role` ENUM('client', 'admin') DEFAULT 'client',
  `plan_id` INT DEFAULT NULL,
  `expires_at` DATETIME DEFAULT NULL,
  `status` ENUM('active', 'expired', 'trial', 'blocked') DEFAULT 'expired',
  `session_token` VARCHAR(64) NOT NULL DEFAULT '',
  `pix_key` VARCHAR(255) DEFAULT NULL,
  `referral_code` VARCHAR(20) UNIQUE,
  `referred_by` INT DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Trava de login (tudo21): 5 senhas erradas travam o e-mail por 15 min.
-- Fica no banco (não na sessão) para não poder ser burlada limpando o cookie.
CREATE TABLE IF NOT EXISTS `login_attempts` (
  `email` VARCHAR(255) NOT NULL PRIMARY KEY,
  `attempts` INT NOT NULL DEFAULT 0,
  `lock_until` INT NOT NULL DEFAULT 0,
  `updated_at` INT NOT NULL DEFAULT 0
) ENGINE=InnoDB;

-- Usuário Admin padrão — tudo51 (B2): o seed NÃO traz mais senha. A senha
-- padrão que era documentada aqui foi removida do repo (repo público).
-- O valor abaixo é um placeholder que NUNCA valida (não é um hash bcrypt:
-- password_verify() sempre falha): crie o admin FORA do repo — gere o hash
-- com password_hash() e faça o INSERT/UPDATE direto no banco, ou crie por
-- outro admin na aba Administradores — e troque a senha no primeiro acesso.
-- Reimportar este arquivo NÃO altera a senha de um admin já existente
-- (ON DUPLICATE KEY UPDATE só toca o role).
INSERT INTO `users` (`id`, `name`, `email`, `password`, `role`, `status`, `referral_code`)
VALUES (1, 'Super Admin', 'admin@minetv.tv', '__SEM_SENHA_TROCAR_FORA_DO_REPO__', 'admin', 'active', 'ADMIN01')
ON DUPLICATE KEY UPDATE `role`='admin';

-- Sessões ativas por usuário (tudo51/B5): uma linha por aparelho logado.
-- O limite é plans.screens (Quinzenal 1, Mensal 1, Anual 2); ao estourar,
-- o login novo expulsa a sessão mais antiga (last_seen_at). A coluna legada
-- users.session_token continua guardando só o token MAIS RECENTE (migração
-- graciosa de quem já estava logado no deploy — ver current_user()).
CREATE TABLE IF NOT EXISTS `user_sessions` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `user_id` INT NOT NULL,
  `token` VARCHAR(255) NOT NULL UNIQUE,
  `device_label` VARCHAR(100) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX(`user_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 4. Tabela de Vendas / Transações Pix
CREATE TABLE IF NOT EXISTS `orders` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `user_id` INT NOT NULL,
  `plan_id` INT NOT NULL,
  `amount` DECIMAL(10,2) NOT NULL,
  `pix_code` TEXT,
  `pix_qr_url` TEXT,
  `gateway` VARCHAR(20) NOT NULL DEFAULT '',
  `gateway_ref` VARCHAR(100) NOT NULL DEFAULT '',
  `payment_url` TEXT NULL,
  `gateway_checked_at` DATETIME DEFAULT NULL,
  `status` ENUM('pending', 'approved', 'cancelled') DEFAULT 'pending',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `approved_at` DATETIME DEFAULT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 5. Tabela de Comissões de Afiliados (Indique e Ganhe)
CREATE TABLE IF NOT EXISTS `commissions` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `order_id` INT NOT NULL,
  `affiliate_id` INT NOT NULL,
  `referred_id` INT NOT NULL,
  `amount` DECIMAL(10,2) NOT NULL,
  `status` ENUM('pending', 'paid') DEFAULT 'pending',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  -- tudo51 (P2): um pedido só pode gerar UMA comissão — sem isso, dois
  -- polls simultâneos aprovando o mesmo pedido duplicavam a comissão.
  UNIQUE KEY `uniq_commission_order` (`order_id`),
  FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`affiliate_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`referred_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 6. Tabela de Perfis (máximo 4 por usuário; perfil kids esconde conteúdo adulto)
CREATE TABLE IF NOT EXISTS `profiles` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `user_id` INT NOT NULL,
  `name` VARCHAR(50) NOT NULL,
  `is_kids` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 7. Tabela de Avaliações "SUA NOTA" (1 a 5 estrelas por título)
CREATE TABLE IF NOT EXISTS `user_ratings` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `user_id` INT NOT NULL,
  `stream_type` VARCHAR(20) NOT NULL,
  `stream_id` INT NOT NULL,
  `rating` TINYINT NOT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uniq_rating` (`user_id`, `stream_type`, `stream_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 8. Tabela de Servidores do painel (Xtream/Sigma) — o dono gerencia no
-- admin "Servidores" (Configurações no app): adicionar, editar, excluir e
-- ativar. Só um servidor fica ativo por vez; o ativo é o que o app web e
-- o shim usam (ver get_settings() em config.php e ibo_settings() no shim).
CREATE TABLE IF NOT EXISTS `panel_servers` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(100) NOT NULL,
  `url` VARCHAR(255) NOT NULL,
  `username` VARCHAR(100) NOT NULL DEFAULT '',
  `password` VARCHAR(100) NOT NULL DEFAULT '',
  `is_active` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Servidor atual (settings id=1) vira o "Principal" ativo — só se ainda
-- não existir nenhum servidor e a URL salva não estiver vazia.
INSERT INTO `panel_servers` (`name`, `url`, `username`, `password`, `is_active`)
SELECT 'Principal', `sigma_url`, `sigma_username`, `sigma_password`, 1
FROM `settings`
WHERE `id` = 1 AND `sigma_url` <> ''
  AND NOT EXISTS (SELECT 1 FROM `panel_servers`);

-- Servidor reserva (o dono preenche usuário/senha no admin depois).
INSERT INTO `panel_servers` (`name`, `url`, `username`, `password`, `is_active`)
SELECT 'Reserva', 'http://zro1.site:80', '', '', 0
WHERE NOT EXISTS (SELECT 1 FROM `panel_servers` WHERE `url` = 'http://zro1.site:80');

-- Colunas do Pix (reimportação por cima de um banco antigo): o CREATE TABLE
-- acima já inclui mp_access_token e pix_key, então estes ALTERs são só uma
-- rede de segurança. Eles ficam NO FIM de propósito: o "ADD COLUMN IF NOT
-- EXISTS" é sintaxe só do MariaDB — no MySQL puro ele dá erro de sintaxe e,
-- se estivesse no meio do arquivo, o phpMyAdmin pararia a importação ali e
-- as tabelas seguintes (plans, users, orders...) nunca seriam criadas.
-- Aqui no fim, mesmo que falhem, todas as tabelas já existem.
ALTER TABLE `settings` ADD COLUMN IF NOT EXISTS `mp_access_token` VARCHAR(255) NOT NULL DEFAULT '';
ALTER TABLE `settings` ADD COLUMN IF NOT EXISTS `pix_key` VARCHAR(255) NOT NULL DEFAULT '';
