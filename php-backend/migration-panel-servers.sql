-- Migração: Servidores do painel (tabela panel_servers)
-- Aplica no banco minetv do NOFLIX. Reimportar é seguro (CREATE TABLE IF
-- NOT EXISTS + INSERTs condicionais — nada é duplicado nem sobrescrito).
--
-- Como aplicar (terminal do serviço `db` no Coolify, ou docker compose):
--   docker compose exec -T db mysql -u root -p"$DB_ROOT_PASS" "$DB_NAME" \
--     < php-backend/migration-panel-servers.sql
-- No Coolify, rode o equivalente no terminal do serviço `db` com este
-- arquivo do repositório. Depois disso o admin "Servidores" (Configurações
-- no app) passa a listar/editar/ativar os servidores.
--
-- O que ela faz:
-- 1. Cria a tabela panel_servers (um servidor por linha; só um ativo).
-- 2. Semeia o servidor ATUAL (settings id=1) como "Principal" ativo.
-- 3. Semeia o servidor RESERVA http://zro1.site:80 como "Reserva"
--    inativo, SEM usuário/senha — o dono preenche no admin.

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
