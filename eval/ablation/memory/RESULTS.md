# WarRoom eval results

Generated 2026-12-29T10:25:00.236Z · agent team · mode `standard` · memory on · 16 runs · models configured: smart `gemini-3.5-flash-lite`, fast `gemini-3.5-flash-lite` (with failover; see modelCallsServedBy)

| Metric | Value |
| --- | --- |
| runs | 16 |
| completed | 16 |
| rootCauseAccuracy | 88% |
| serviceAccuracy | 100% |
| recommendedFixResolves | 94% |
| meanEvidenceRecall | 0.68 |
| meanCitationPrecision | 1.00 |
| medianDurationS | 177 |
| meanLlmCalls | 23.1 |
| meanCacheHits | 1.4 |

| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 300 | payments-svc · code_regression · C-8735 | ✅ | 0.75 | 1.00 | ok | Roll back C-8735 (deploy v2.14.0 on payments-svc) (resolved · approve) | 18 | 107s |
| checkout-timeouts | 301 | payments-svc · code_regression · C-2817 | ✅ | 0.50 | 1.00 | ok | Roll back C-2817 (deploy v2.14.0 on payments-svc) (resolved · approve) | 22 | 169s |
| slow-product-pages | 300 | inventory-svc · config_change · C-6825 | ✅ | 0.75 | 1.00 | ok | Roll back C-6825 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 24 | 144s |
| payment-auth-failures | 301 | payments-svc · secret_or_credential · C-2291 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 22 | 222s |
| orders-intermittent-503 | 300 | orders-svc · code_regression · C-8330 | ✅ | 1.00 | 1.00 | ok | Roll back C-8330 (deploy v5.2.0 on orders-svc) (resolved · approve) | 24 | 363s |
| orders-intermittent-503 | 301 | orders-svc · code_regression · C-5789 | ✅ | 1.00 | 1.00 | ok | Roll back C-5789 (deploy v5.2.0 on orders-svc) (resolved · approve) | 25 | 174s |
| checkout-provider-errors | 300 | payment-provider · dependency_failure | ✅ | 0.33 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 21 | 157s |
| checkout-provider-errors | 301 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 21 | 177s |
| flash-sale-capacity | 300 | catalog-svc · config_change · C-3389 | ✅ | 0.75 | 1.00 | ok | Roll back C-3389 (config on catalog-svc) (mitigated · approve) | 24 | 270s |
| flash-sale-capacity | 301 | catalog-svc · config_change · C-8664 | ✅ | 0.75 | 1.00 | ok | Roll back C-8664 (config on catalog-svc) (resolved · approve) | 25 | 239s |
| cert-expiry | 300 | inventory-svc · infrastructure · C-8756 | ❌ | 0.67 | 1.00 | ok | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 33 | 365s |
| cert-expiry | 301 | inventory-svc · secret_or_credential | ✅ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 23 | 184s |
| slow-product-pages | 301 | inventory-svc · config_change · C-8260 | ✅ | 0.75 | 1.00 | ok | Roll back C-8260 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 20 | 177s |
| payment-auth-failures | 300 | payments-svc · secret_or_credential · C-3766 | ✅ | 0.75 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 25 | 166s |
| orders-db-disk-full | 300 | orders-db · resource_exhaustion | ❌ | 0.25 | 1.00 | n/a | Roll back C-3341 (config on orders-db) (resolved · approve) | 23 | 135s |
| orders-db-disk-full | 301 | orders-db · config_change · C-6707 | ✅ | 0.50 | 1.00 | ok | Roll back C-6707 (config on orders-db) (resolved · approve) | 20 | 174s |
