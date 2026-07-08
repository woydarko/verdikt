.PHONY: up down logs ps restart migrate seed reset

up:
	docker compose up -d
	@echo "Postgres: localhost:5432  Redis: localhost:6379"

down:
	docker compose down

restart: down up

logs:
	docker compose logs -f

ps:
	docker compose ps

# db:migrate / db:seed land alongside VK-4 (Prisma schema) — these targets
# just forward to the api workspace's own scripts so the entrypoint stays
# stable regardless of which ticket fills them in.
migrate:
	pnpm --filter @verdikt/api run db:migrate

seed:
	pnpm --filter @verdikt/api run db:seed

# Drop dev containers and volumes entirely (destructive — asks for confirmation).
reset:
	docker compose down -v
