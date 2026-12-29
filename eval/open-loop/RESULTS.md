# WarRoom eval results

Generated 2026-12-29T08:33:32.277Z · **adaptive** (first responder, team on failed checks) · mode `standard` · memory off · 16 runs · models configured: smart `gemini-3.5-flash`, fast `gemini-3.5-flash-lite` (with failover; see modelCallsServedBy)

| Metric | Value |
| --- | --- |
| runs | 16 |
| completed | 16 |
| rootCauseAccuracy | 94% |
| serviceAccuracy | 94% |
| recommendedFixResolves | 94% |
| meanEvidenceRecall | 0.74 |
| meanCitationPrecision | 1.00 |
| medianDurationS | 63 |
| meanLlmCalls | 9.4 |
| meanCacheHits | 1.1 |
| escalatedToTeam | 2/16 |
| modelCallsServedBy | gemini-3.5-flash-lite: 151 |

| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 200 | payments-svc · code_regression · C-5247 | ✅ | 0.75 | 1.00 | ok | Roll back C-5247 (deploy v2.14.0 on payments-svc) (resolved · approve) | 5 | 253s |
| checkout-timeouts | 201 | payments-svc · code_regression · C-9497 | ✅ | 0.75 | 1.00 | ok | Roll back C-9497 (deploy v2.14.0 on payments-svc) (resolved · approve) | 8 | 176s |
| slow-product-pages | 200 | inventory-svc · config_change · C-1408 | ✅ | 0.50 | 1.00 | ok | Roll back C-1408 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 7 | 26s |
| slow-product-pages | 201 | inventory-svc · config_change · C-5093 | ✅ | 0.75 | 1.00 | ok | Roll back C-5093 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 7 | 85s |
| payment-auth-failures | 200 | payments-svc · secret_or_credential · C-7844 | ✅ | 0.50 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 8 | 60s |
| payment-auth-failures | 201 | payments-svc · secret_or_credential · C-2289 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 9 | 69s |
| orders-intermittent-503 | 200 | orders-svc · code_regression · C-1503 | ✅ | 1.00 | 1.00 | ok | Roll back C-1503 (deploy v5.2.0 on orders-svc) (resolved · approve) | 6 | 30s |
| orders-intermittent-503 | 201 | orders-svc · code_regression · C-8024 | ✅ | 0.75 | 1.00 | ok | Roll back C-8024 (deploy v5.2.0 on orders-svc) (resolved · approve) | 6 | 82s |
| checkout-provider-errors | 200 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 8 | 63s |
| checkout-provider-errors | 201 | payments-svc · dependency_failure | ❌ | 0.67 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 6 | 18s |
| flash-sale-capacity | 200 | catalog-svc · config_change · C-4892 | ✅ | 1.00 | 1.00 | ok | Roll back C-4892 (config on catalog-svc) (resolved · approve) | 9 | 57s |
| flash-sale-capacity | 201 | catalog-svc · config_change · C-7394 | ✅ | 0.75 | 1.00 | ok | Roll back C-7394 (config on catalog-svc) (resolved · approve) | 6 | 33s |
| cert-expiry | 200 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 8 | 48s |
| cert-expiry | 201 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Roll back C-7538 (deploy v4.2.1 on inventory-svc) (no effect · approve) | 6 | 37s |
| orders-db-disk-full | 200 | orders-db · config_change · C-1478 | ✅ | 1.00 | 1.00 | ok | Roll back C-1478 (config on orders-db) (resolved · approve) | 25 | 86s |
| orders-db-disk-full | 201 | orders-db · config_change · C-5288 | ✅ | 0.75 | 1.00 | ok | Roll back C-5288 (config on orders-db) (resolved · approve) | 27 | 114s |
