# Run:ai notes: preview, rebuild and check the site in site/.
#
#   make serve                       preview at http://127.0.0.1:8000
#   make inventory RUNAI=<checkout>  rebuild site/data/inventory.json
#   make check RUNAI=<checkout>      run every check; changes nothing
#
# RUNAI is a checkout of https://github.com/dsx-ai-factory/run-ai.

PYTHON ?= python3
RUNAI  ?= ../run-ai-main
PORT   ?= 8000

export PYTHONIOENCODING := utf-8

.PHONY: help serve inventory check check-site check-inventory

help: ## list the targets
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  %-16s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

serve: ## preview the site on 127.0.0.1, port PORT (8000)
	$(PYTHON) -m http.server $(PORT) --directory site --bind 127.0.0.1

inventory: ## rebuild site/data/inventory.json from the checkout at RUNAI
	$(PYTHON) tools/build_inventory.py --runai $(RUNAI)

check: check-site check-inventory ## run every check

check-site: ## local links, anchors, page navigation and counts
	$(PYTHON) tools/check_site.py

check-inventory: ## every quoted line is still in the checkout and the data is current
	$(PYTHON) tools/build_inventory.py --runai $(RUNAI) --check
