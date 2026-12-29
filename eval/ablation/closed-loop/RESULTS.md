# WarRoom eval results

Generated 2026-12-29T20:31:49.494Z · **adaptive** (first responder, team on failed checks) · mode `standard` · memory off · 16 runs · models configured: smart `gemini-3.5-flash-lite`, fast `gemini-3.5-flash-lite` (with failover; see modelCallsServedBy)

| Metric | Value |
| --- | --- |
| runs | 16 |
| completed | 16 |
| rootCauseAccuracy | 100% |
| serviceAccuracy | 100% |
| recommendedFixResolves | 94% |
| meanEvidenceRecall | 0.73 |
| meanCitationPrecision | 0.99 |
| medianDurationS | 54 |
| meanLlmCalls | 11.2 |
| meanCacheHits | 0.7 |
| escalatedToTeam | 2/16 |
| fixActsOnDiagnosis | 16/16 |
| twinSearchRan | 1/16 |
| fixFoundByTwinSearch | 0/16 |
| modelCallsServedBy | gemini-3.1-flash-lite: 176, gemini-3.5-flash-lite: 3 |

| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 300 | payments-svc · code_regression · C-8735 | ✅ | 0.75 | 1.00 | ok | Roll back C-8735 (deploy v2.14.0 on payments-svc) (resolved · approve) | 5 | 13s |
| checkout-timeouts | 301 | payments-svc · code_regression · C-2817 | ✅ | 0.75 | 1.00 | ok | Roll back C-2817 (deploy v2.14.0 on payments-svc) (resolved · approve) | 8 | 31s |
| slow-product-pages | 300 | inventory-svc · config_change · C-6825 | ✅ | 0.75 | 1.00 | ok | Roll back C-6825 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 33 | 210s |
| slow-product-pages | 301 | inventory-svc · config_change · C-8260 | ✅ | 0.75 | 1.00 | ok | Roll back C-8260 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 12 | 72s |
| payment-auth-failures | 300 | payments-svc · secret_or_credential · C-3766 | ✅ | 0.75 | 1.00 | ok | Roll back C-3766 (secret rotation on payments-svc) (resolved · escalate) | 9 | 54s |
| payment-auth-failures | 301 | payments-svc · secret_or_credential · C-2291 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 9 | 54s |
| orders-intermittent-503 | 300 | orders-svc · code_regression · C-8330 | ✅ | 0.75 | 1.00 | ok | Roll back C-8330 (deploy v5.2.0 on orders-svc) (resolved · approve) | 7 | 42s |
| orders-intermittent-503 | 301 | orders-svc · code_regression · C-5789 | ✅ | 0.75 | 1.00 | ok | Roll back C-5789 (deploy v5.2.0 on orders-svc) (resolved · approve) | 7 | 41s |
| checkout-provider-errors | 300 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 9 | 54s |
| checkout-provider-errors | 301 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 8 | 48s |
| flash-sale-capacity | 300 | catalog-svc · config_change · C-3389 | ✅ | 0.75 | 1.00 | ok | Roll back C-3389 (config on catalog-svc) (mitigated · approve) | 12 | 100s |
| flash-sale-capacity | 301 | catalog-svc · config_change · C-8664 | ✅ | 0.50 | 1.00 | ok | Roll back C-8664 (config on catalog-svc) (resolved · approve) | 8 | 22s |
| cert-expiry | 300 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 8 | 47s |
| cert-expiry | 301 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 9 | 54s |
| orders-db-disk-full | 300 | orders-db · config_change · C-3341 | ✅ | 1.00 | 1.00 | ok | Roll back C-3341 (config on orders-db) (resolved · approve) | 9 | 54s |
| orders-db-disk-full | 301 | orders-db · config_change · C-6707 | ✅ | 0.75 | 0.86 | ok | Roll back C-6707 (config on orders-db) (resolved · approve) | 26 | 284s |
