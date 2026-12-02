# Convenience wrapper around the steve deployment playbooks.
#
# Prereqs:
#   export DO_API_TOKEN=dop_v1_...      # DigitalOcean API token
#   a populated ../.env                 # copied to the droplet as runtime env
# Optional deploy-time auth (see README.md; demo values in ../.env.example):
#   export BESZEL_AGENT_TOKEN=...                 # Beszel agent token (from the hub)
#   export JAEGER_BASIC_AUTH_USER=eve             # Jaeger UI Basic auth user
#   export JAEGER_BASIC_AUTH_HASH='$2a$14$...'    # Jaeger UI Basic auth bcrypt hash
#
# Typical first run:  make deps && make provision && make bootstrap && make deploy
# Redeploy new code:  make deploy   (optionally: make deploy REF=my-branch)

ANSIBLE        ?= ansible-playbook
COLLECTIONS_DIR ?= ./.galaxy
REF            ?=
POSTGRES_USER  ?= world
POSTGRES_DB    ?= world
# Pass `make deploy REF=<git ref>` to deploy a specific branch/tag/SHA.
EXTRA          := $(if $(REF),-e git_ref=$(REF),)

# Deploy SSH key. Use IdentitiesOnly so a loaded ssh-agent (e.g. corp keys)
# doesn't exhaust auth attempts before this key is tried.
SSH_KEY        ?= ~/.ssh/steve_deploy
SSH            := ssh -i $(SSH_KEY) -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new

export ANSIBLE_COLLECTIONS_PATH := $(COLLECTIONS_DIR)

.PHONY: help deps provision bootstrap deploy redeploy all ssh status logs web-logs check demo-kill demo-restart demo-events destroy-hint

help:
	@echo "Targets:"
	@echo "  make deps        Install required Ansible collections (-> .galaxy)"
	@echo "  make provision   Create the DigitalOcean droplet (needs DO_API_TOKEN)"
	@echo "  make bootstrap   One-time security hardening on the droplet"
	@echo "  make deploy      Deploy / redeploy the app (REF=<git ref> optional)"
	@echo "  make all         provision -> bootstrap -> deploy"
	@echo "  make check       Syntax-check all playbooks"
	@echo "  make ssh         SSH into the droplet as the deploy user"
	@echo "  make status      Show service + container status on the droplet"
	@echo "  make logs        Tail the steve (agent) logs on the droplet"
	@echo "  make web-logs    Tail the steve-web (UI) logs on the droplet"
	@echo "  make demo-kill   Kill the agent mid-run (durability demo; see DEMO.md)"
	@echo "  make demo-events Show the durable event-log proof"
	@echo "  make demo-restart  Restart the agent cleanly"
	@echo "  make destroy-hint  How to tear the droplet down"

deps:
	ansible-galaxy collection install -r requirements.yml -p $(COLLECTIONS_DIR)

provision:
	$(ANSIBLE) -i localhost, provision.yml

bootstrap:
	$(ANSIBLE) bootstrap.yml

deploy:
	$(ANSIBLE) deploy.yml $(EXTRA)

# Alias for clarity.
redeploy: deploy

all: provision bootstrap deploy

check:
	@set -e; for pb in provision.yml bootstrap.yml deploy.yml; do \
	  echo "=== $$pb ==="; $(ANSIBLE) --syntax-check $$pb; \
	done

# --- droplet operations (read IP from the generated inventory) -------------
IP = $(shell awk '/^\[steve\]/{getline; print $$1; exit}' inventory.ini 2>/dev/null)

ssh:
	@test -n "$(IP)" || { echo "No droplet IP. Run 'make provision' first."; exit 1; }
	$(SSH) deploy@$(IP)

status:
	@test -n "$(IP)" || { echo "No droplet IP. Run 'make provision' first."; exit 1; }
	$(SSH) deploy@$(IP) 'systemctl status steve steve-web --no-pager; echo; docker ps --format "table {{.Names}}\t{{.Status}}"'

logs:
	@test -n "$(IP)" || { echo "No droplet IP. Run 'make provision' first."; exit 1; }
	$(SSH) deploy@$(IP) 'journalctl -u steve -f'

web-logs:
	@test -n "$(IP)" || { echo "No droplet IP. Run 'make provision' first."; exit 1; }
	$(SSH) deploy@$(IP) 'journalctl -u steve-web -f'

# --- demo helpers (see ../DEMO.md) -----------------------------------------
# Hard-kill the Eve agent mid-run to demonstrate durable resume. systemd
# (Restart=always) brings it right back; the in-flight run resumes from the
# Postgres event log without re-running completed steps.
# `cgroup.kill` sends SIGKILL to every process in the service at once.
# `systemctl kill --kill-whom=all` kills the same processes on Ubuntu 24.04's
# systemd 255, but then reports "Invalid argument" and exits 1.
demo-kill:
	@test -n "$(IP)" || { echo "No droplet IP."; exit 1; }
	@$(SSH) deploy@$(IP) 'cg=$$(systemctl show -p ControlGroup --value steve); test -n "$$cg" || { echo "steve service has no active cgroup." >&2; exit 1; }; echo 1 | sudo tee "/sys/fs/cgroup$$cg/cgroup.kill" >/dev/null'
	@echo "SIGKILLed the eve host. systemd (Restart=always) will bring it back;"
	@echo "the in-flight run resumes from Postgres. Watch the UI, then: make demo-events"

demo-restart:
	@test -n "$(IP)" || { echo "No droplet IP."; exit 1; }
	$(SSH) deploy@$(IP) 'sudo systemctl restart steve && echo restarted'

# Scope the durable event log to one Eve session and its child runs.
demo-events:
	@test -n "$(IP)" || { echo "No droplet IP."; exit 1; }
	@test -n "$(SESSION)" || { echo "Pass SESSION=<eve session id>."; exit 1; }
	$(SSH) deploy@$(IP) 'docker exec steve-postgres psql -U $(POSTGRES_USER) -d $(POSTGRES_DB) \
	  -c "select e.type, count(*) from workflow.workflow_events e join workflow.workflow_runs r on r.id = e.run_id where r.id = '\''$(SESSION)'\'' or r.attributes->>'\''\$$eve.root'\'' = '\''$(SESSION)'\'' group by e.type order by e.type;" \
	  -c "select id, name, status from workflow.workflow_runs where id = '\''$(SESSION)'\'' or attributes->>'\''\$$eve.root'\'' = '\''$(SESSION)'\'' order by created_at;"'

destroy-hint:
	@echo "Destroy the droplet from the DigitalOcean dashboard or API."
	@echo "Then delete inventory.ini."
