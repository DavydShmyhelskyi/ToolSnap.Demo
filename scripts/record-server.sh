#!/bin/bash
# Тимчасовий сервер для запису відповідей: база в оперативній пам'яті, випадкові ключі, жодних томів.
#   record-server.sh up | down
set -e
export MSYS_NO_PATHCONV=1
image=${IMAGE:-ghcr.io/davydshmyhelskyi/toolsnap-api:1.0.0}
if [ "$1" = down ]; then docker rm -f tsdemo-api tsdemo-db >/dev/null; docker network rm tsdemo >/dev/null; exit; fi
rand() { openssl rand -base64 32; }
db=$(openssl rand -hex 16)
docker network create tsdemo >/dev/null
docker run -d --name tsdemo-db --network tsdemo --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD="$db" -e POSTGRES_DB=toolsnap postgres:16 >/dev/null
until docker exec tsdemo-db pg_isready -U postgres -d toolsnap >/dev/null 2>&1; do sleep 1; done; sleep 2
docker run -d --name tsdemo-api --network tsdemo -p 127.0.0.1:5077:8080 --tmpfs /app/uploads:mode=1777 \
  -e ASPNETCORE_ENVIRONMENT=Demo -e ASPNETCORE_HTTP_PORTS=8080 \
  -e ConnectionStrings__DefaultConnection="Host=tsdemo-db;Database=toolsnap;Username=postgres;Password=$db" \
  -e Jwt__Secret="$(rand)" -e Encryption__Key="$(rand)" -e Encryption__LookupKey="$(rand)" \
  -e Seed__AdminEmail=owner@example.com -e Seed__AdminPassword=Demo-1234 -e Seed__DemoData=true \
  -e Seed__AppDeveloperEmail=dev@example.com -e Seed__AppDeveloperPassword=Demo-1234 \
  -e Email__Provider=log -e BackgroundJobs__InProcess=false "$image" >/dev/null
for i in $(seq 40); do curl -fs http://127.0.0.1:5077/health/ready >/dev/null 2>&1 && break; sleep 1; done
# Презентаційна компанія стає звичайною, а її людям дістається відомий пароль тимчасової бази.
docker exec tsdemo-db psql -U postgres -d toolsnap -qc "
  update users set password_hash=(select password_hash from users u join companies c on c.id=u.company_id where c.showcase_for_company_id is null order by u.created_at limit 1), must_change_password=false
  where company_id in (select id from companies where showcase_for_company_id is not null);
  update companies set showcase_for_company_id=null, name='Будівельна компанія «Приклад»' where showcase_for_company_id is not null;"
curl -s http://127.0.0.1:5077/health/ready
