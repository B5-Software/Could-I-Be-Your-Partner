ssl_protocols TLSv1.2 TLSv1.3;
server_tokens off;
access_log /var/log/nginx/cibyp-access.log cibyp_gateway;
error_log /var/log/nginx/cibyp-error.log warn;
add_header Strict-Transport-Security "max-age=86400" always;

if ($http_host = "") { return 400; }
if ($host != $ssl_server_name) { return 421; }

client_max_body_size 100m;
client_header_timeout 10s;
client_body_timeout 30s;
limit_req zone=cibyp_login burst=4 nodelay;
limit_req zone=cibyp_api_requests burst=60 nodelay;
limit_req zone=cibyp_requests burst=120 nodelay;
limit_req zone=cibyp_total_requests burst=200 nodelay;
limit_req_log_level info;
limit_req_status 429;
limit_conn cibyp_connections 24;
limit_conn cibyp_total_connections 96;
limit_conn_log_level info;
limit_conn_status 429;

proxy_http_version 1.1;
proxy_set_header Host $http_host;
proxy_set_header Forwarded "";
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Host $http_host;
proxy_set_header X-Forwarded-Port $server_port;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header X-TLS-SNI-Name $ssl_server_name;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $cibyp_connection;
proxy_cookie_flags cibyp_session secure httponly samesite=strict;
proxy_read_timeout 3600s;
proxy_send_timeout 60s;
proxy_request_buffering off;
proxy_buffering off;
