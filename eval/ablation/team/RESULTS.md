# WarRoom eval results

Generated 2026-12-29T10:27:48.422Z · agent team · mode `standard` · memory off · 16 runs · models configured: smart `gemini-3.5-flash-lite`, fast `gemini-3.5-flash-lite` (with failover; see modelCallsServedBy)

| Metric | Value |
| --- | --- |
| runs | 16 |
| completed | 16 |
| rootCauseAccuracy | 88% |
| serviceAccuracy | 94% |
| recommendedFixResolves | 88% |
| meanEvidenceRecall | 0.79 |
| meanCitationPrecision | 1.00 |
| medianDurationS | 142 |
| meanLlmCalls | 23.8 |
| meanCacheHits | 2.1 |

| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 300 | payments-svc · code_regression · C-8735 | ✅ | 1.00 | 1.00 | ok | Roll back C-8735 (deploy v2.14.0 on payments-svc) (resolved · approve) | 21 | 97s |
| checkout-timeouts | 301 | payments-svc · code_regression · C-2817 | ✅ | 1.00 | 1.00 | ok | Roll back C-2817 (deploy v2.14.0 on payments-svc) (resolved · approve) | 23 | 138s |
| slow-product-pages | 300 | catalog-db · config_change · C-6825 | ❌ | 0.50 | 1.00 | ok | Roll back C-6825 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 25 | 150s |
| slow-product-pages | 301 | inventory-svc · config_change · C-8260 | ✅ | 1.00 | 1.00 | ok | Roll back C-8260 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 26 | 244s |
| payment-auth-failures | 300 | payments-svc · secret_or_credential · C-3766 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 23 | 138s |
| payment-auth-failures | 301 | payments-svc · secret_or_credential · C-2291 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 23 | 138s |
| orders-intermittent-503 | 300 | orders-svc · code_regression · C-8330 | ✅ | 0.75 | 1.00 | ok | Roll back C-8330 (deploy v5.2.0 on orders-svc) (resolved · approve) | 23 | 138s |
| orders-intermittent-503 | 301 | orders-svc · code_regression · C-5789 | ✅ | 1.00 | 1.00 | ok | Roll back C-5789 (deploy v5.2.0 on orders-svc) (resolved · approve) | 24 | 143s |
| checkout-provider-errors | 300 | payment-provider · dependency_failure | ✅ | 1.00 | 1.00 | n/a | Rolling restart of payments-svc (no effect · auto) | 21 | 126s |
| checkout-provider-errors | 301 | payment-provider · dependency_failure | ✅ | 1.00 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 21 | 126s |
| flash-sale-capacity | 300 | catalog-svc · config_change · C-3389 | ✅ | 0.75 | 1.00 | ok | Roll back C-3389 (config on catalog-svc) (mitigated · approve) | 23 | 140s |
| flash-sale-capacity | 301 | catalog-svc · config_change · C-8664 | ✅ | 0.75 | 1.00 | ok | Roll back C-8664 (config on catalog-svc) (resolved · approve) | 24 | 142s |
| cert-expiry | 300 | inventory-svc · secret_or_credential | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 25 | 150s |
| cert-expiry | 301 | inventory-svc · infrastructure | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 34 | 240s |
| orders-db-disk-full | 301 | orders-db · resource_exhaustion | ❌ | 0.50 | 1.00 | n/a | Roll back C-6707 (config on orders-db) (resolved · approve) | 22 | 158s |
| orders-db-disk-full | 300 | orders-db · config_change · C-3341 | ✅ | 0.50 | 1.00 | ok | Roll back C-3341 (config on orders-db) (resolved · approve) | 22 | 144s |
