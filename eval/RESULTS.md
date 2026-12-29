# WarRoom eval results

Generated 2026-12-29T20:15:22.171Z · **adaptive** (first responder, team on failed checks) · mode `standard` · memory off · 16 runs · models configured: smart `gemini-3.5-flash-lite`, fast `gemini-3.5-flash-lite` (with failover; see modelCallsServedBy)

| Metric | Value |
| --- | --- |
| runs | 16 |
| completed | 16 |
| rootCauseAccuracy | 100% |
| serviceAccuracy | 100% |
| recommendedFixResolves | 100% |
| meanEvidenceRecall | 0.77 |
| meanCitationPrecision | 1.00 |
| medianDurationS | 60 |
| meanLlmCalls | 9.4 |
| meanCacheHits | 0.4 |
| escalatedToTeam | 1/16 |
| fixActsOnDiagnosis | 16/16 |
| twinSearchRan | 0/16 |
| fixFoundByTwinSearch | 0/16 |
| modelCallsServedBy | gemini-3.1-flash-lite: 145, gemini-3.5-flash-lite: 5 |

| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 200 | payments-svc · code_regression · C-5247 | ✅ | 1.00 | 1.00 | ok | Roll back C-5247 (deploy v2.14.0 on payments-svc) (resolved · approve) | 6 | 18s |
| checkout-timeouts | 201 | payments-svc · code_regression · C-9497 | ✅ | 0.75 | 1.00 | ok | Roll back C-9497 (deploy v2.14.0 on payments-svc) (resolved · approve) | 8 | 27s |
| slow-product-pages | 200 | inventory-svc · config_change · C-1408 | ✅ | 0.50 | 1.00 | ok | Roll back C-1408 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 12 | 72s |
| slow-product-pages | 201 | inventory-svc · config_change · C-5093 | ✅ | 0.50 | 1.00 | ok | Roll back C-5093 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 13 | 79s |
| payment-auth-failures | 200 | payments-svc · secret_or_credential · C-7844 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 8 | 48s |
| payment-auth-failures | 201 | payments-svc · secret_or_credential · C-2289 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 7 | 128s |
| orders-intermittent-503 | 200 | orders-svc · code_regression · C-1503 | ✅ | 1.00 | 1.00 | ok | Roll back C-1503 (deploy v5.2.0 on orders-svc) (resolved · approve) | 7 | 24s |
| orders-intermittent-503 | 201 | orders-svc · code_regression · C-8024 | ✅ | 0.75 | 1.00 | ok | Roll back C-8024 (deploy v5.2.0 on orders-svc) (resolved · approve) | 7 | 165s |
| checkout-provider-errors | 200 | payment-provider · dependency_failure | ✅ | 1.00 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 7 | 23s |
| checkout-provider-errors | 201 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 10 | 60s |
| flash-sale-capacity | 200 | catalog-svc · config_change · C-4892 | ✅ | 0.75 | 1.00 | ok | Roll back C-4892 (config on catalog-svc) (resolved · approve) | 11 | 69s |
| flash-sale-capacity | 201 | catalog-svc · capacity · C-7394 | ✅ | 0.75 | 1.00 | ok | Scale out catalog-svc (2× replicas, raise autoscaler ceiling) (resolved · auto) | 8 | 136s |
| cert-expiry | 200 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 8 | 24s |
| cert-expiry | 201 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 8 | 48s |
| orders-db-disk-full | 200 | orders-db · config_change · C-1478 | ✅ | 0.75 | 1.00 | ok | Roll back C-1478 (config on orders-db) (resolved · approve) | 23 | 175s |
| orders-db-disk-full | 201 | orders-db · config_change · C-5288 | ✅ | 1.00 | 1.00 | ok | Roll back C-5288 (config on orders-db) (resolved · approve) | 7 | 42s |
