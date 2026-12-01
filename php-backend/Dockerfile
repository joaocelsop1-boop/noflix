FROM php:8.2-apache

# Extensão MySQL (PDO) usada pelo config.php
RUN docker-php-ext-install pdo_mysql

# IBO shim (php-backend/ibo-shim/): as URLs de stream chegam sem .php no
# caminho (/live|movie|series/<e-mail>/<senha>/<resto>) e o .htaccess do
# shim precisa de mod_rewrite + AllowOverride para reescrevê-las.
RUN a2enmod rewrite && sed -i 's/AllowOverride None/AllowOverride All/' /etc/apache2/apache2.conf

# Backend PHP (config/api/stream/login/logout/admin/profiles + database.sql)
COPY . /var/www/html/

# Permissões padrão + cache gravável (api.php usa __DIR__ . '/cache', TTL 3600s)
# + diretório privado do certificado Efí (fora da raiz pública; o volume
# efi-certs do compose faz o .pem sobreviver ao redeploy).
RUN mkdir -p /var/www/html/cache /var/www/private \
    && find /var/www/html -type d -exec chmod 755 {} \; \
    && find /var/www/html -type f -exec chmod 644 {} \; \
    && chown -R www-data:www-data /var/www/html/cache /var/www/private \
    && chmod 775 /var/www/html/cache \
    && chmod 700 /var/www/private

# Apache serve na porta 80; as URLs usam query string (?action=...),
# sem necessidade de mod_rewrite.
EXPOSE 80
