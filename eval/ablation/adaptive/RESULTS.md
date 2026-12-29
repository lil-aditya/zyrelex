# WarRoom eval results

Generated 2026-12-29T08:33:41.435Z · **adaptive** (first responder, team on failed checks) · mode `standard` · memory off · 16 runs · models: smart `gemini-3.5-flash-lite`, fast `gemini-3.5-flash-lite`

| Metric | Value |
| --- | --- |
| runs | 16 |
| completed | 16 |
| rootCauseAccuracy | 100% |
| serviceAccuracy | 100% |
| recommendedFixResolves | 94% |
| meanEvidenceRecall | 0.71 |
| meanCitationPrecision | 0.99 |
| medianDurationS | 53 |
| meanLlmCalls | 9.6 |
| meanCacheHits | 1.2 |
| escalatedToTeam | 2/16 |

| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 300 | payments-svc · code_regression · C-8735 | ✅ | 0.75 | 1.00 | ok | Roll back C-8735 (deploy v2.14.0 on payments-svc) (resolved · approve) | 9 | 119s |
| checkout-timeouts | 301 | payments-svc · code_regression · C-2817 | ✅ | 0.75 | 1.00 | ok | Roll back C-2817 (deploy v2.14.0 on payments-svc) (resolved · approve) | 8 | 47s |
| slow-product-pages | 300 | inventory-svc · config_change · C-6825 | ✅ | 0.75 | 1.00 | ok | Roll back C-6825 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 7 | 19s |
| slow-product-pages | 301 | inventory-svc · config_change · C-8260 | ✅ | 0.75 | 1.00 | ok | Roll back C-8260 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 10 | 56s |
| payment-auth-failures | 300 | payments-svc · secret_or_credential · C-3766 | ✅ | 0.50 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 5 | 30s |
| payment-auth-failures | 301 | payments-svc · secret_or_credential · C-2291 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 7 | 81s |
| orders-intermittent-503 | 300 | orders-svc · code_regression · C-8330 | ✅ | 0.75 | 1.00 | ok | Roll back C-8330 (deploy v5.2.0 on orders-svc) (resolved · approve) | 7 | 40s |
| orders-intermittent-503 | 301 | orders-svc · code_regression · C-5789 | ✅ | 1.00 | 1.00 | ok | Roll back C-5789 (deploy v5.2.0 on orders-svc) (resolved · approve) | 6 | 38s |
| checkout-provider-errors | 300 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 7 | 22s |
| checkout-provider-errors | 301 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 6 | 73s |
| flash-sale-capacity | 300 | catalog-svc · config_change · C-3389 | ✅ | 0.75 | 1.00 | ok | Roll back C-3389 (config on catalog-svc) (mitigated · approve) | 9 | 53s |
| flash-sale-capacity | 301 | catalog-svc · config_change · C-8664 | ✅ | 0.75 | 1.00 | ok | Roll back C-8664 (config on catalog-svc) (resolved · approve) | 6 | 20s |
| cert-expiry | 300 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 6 | 59s |
| cert-expiry | 301 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 6 | 31s |
| orders-db-disk-full | 300 | orders-db · config_change · C-3341 | ✅ | 0.50 | 0.91 | ok | Roll back C-3341 (config on orders-db) (resolved · approve) | 28 | 152s |
| orders-db-disk-full | 301 | orders-db · config_change · C-6707 | ✅ | 0.75 | 1.00 | ok | Roll back C-6707 (config on orders-db) (resolved · approve) | 27 | 175s |
