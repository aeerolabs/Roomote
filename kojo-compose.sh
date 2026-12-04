#!/bin/bash
cd /opt/roomote
exec docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.self-host.yml -f docker-compose.compute-docker.yml -f docker-compose.production.yml -f docker-compose.kojo.yml "$@"
