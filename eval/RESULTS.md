# WarRoom eval results

Generated 2026-12-26T03:41:32.965Z · mode `standard` · memory off · 14 runs · models: smart `gemini-3.5-flash`, fast `gemini-3.5-flash-lite`

| Metric | Value |
| --- | --- |
| runs | 14 |
| completed | 14 |
| rootCauseAccuracy | 86% |
| serviceAccuracy | 93% |
| recommendedFixResolves | 100% |
| meanEvidenceRecall | 0.87 |
| meanCitationPrecision | 1.00 |
| medianDurationS | 135 |
| meanLlmCalls | 22.1 |
| meanCacheHits | 2.3 |

| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 200 | payments-svc · code_regression · C-5247 | ✅ | 1.00 | 1.00 | ok | Roll back C-5247 (deploy v2.14.0 on payments-svc) (resolved · approve) | 22 | 274s |
| checkout-timeouts | 201 | payments-svc · code_regression · C-9497 | ✅ | 1.00 | 1.00 | ok | Roll back C-9497 (deploy v2.14.0 on payments-svc) (resolved · approve) | 20 | 163s |
| slow-product-pages | 200 | inventory-svc · config_change · C-1408 | ✅ | 0.75 | 1.00 | ok | Roll back C-1408 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 19 | 82s |
| slow-product-pages | 201 | inventory-svc · config_change · C-5093 | ✅ | 0.75 | 1.00 | ok | Roll back C-5093 (flag inventory.cache_key_v2 on inventory-svc) (resolved · approve) | 18 | 71s |
| payment-auth-failures | 200 | payment-provider · secret_or_credential · C-7844 | ❌ | 0.75 | 1.00 | ok | Roll back C-7844 (secret rotation on payments-svc) (resolved · escalate) | 22 | 102s |
| payment-auth-failures | 201 | payments-svc · secret_or_credential · C-2289 | ✅ | 1.00 | 1.00 | ok | Rolling restart of payments-svc (resolved · auto) | 21 | 190s |
| orders-intermittent-503 | 200 | orders-svc · code_regression · C-1503 | ✅ | 1.00 | 1.00 | ok | Roll back C-1503 (deploy v5.2.0 on orders-svc) (resolved · approve) | 22 | 189s |
| orders-intermittent-503 | 201 | orders-svc · code_regression · C-8024 | ✅ | 1.00 | 1.00 | ok | Roll back C-8024 (deploy v5.2.0 on orders-svc) (resolved · approve) | 21 | 169s |
| checkout-provider-errors | 200 | payment-provider · dependency_failure | ✅ | 0.33 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 20 | 64s |
| checkout-provider-errors | 201 | payment-provider · dependency_failure | ✅ | 1.00 | 1.00 | n/a | Fail over payment-provider to the standby provider (resolved · approve) | 21 | 149s |
| flash-sale-capacity | 200 | catalog-svc · config_change · C-4892 | ✅ | 1.00 | 1.00 | ok | Scale out catalog-svc (2× replicas, raise autoscaler ceiling) (resolved · auto) | 24 | 124s |
| flash-sale-capacity | 201 | catalog-svc · config_change · C-7394 | ✅ | 1.00 | 1.00 | ok | Roll back C-7394 (config on catalog-svc) (resolved · approve) | 23 | 94s |
| cert-expiry | 200 | inventory-svc · config_change | ❌ | 0.67 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 22 | 90s |
| cert-expiry | 201 | inventory-svc · secret_or_credential | ✅ | 1.00 | 1.00 | n/a | Issue a fresh certificate / credential for inventory-svc (resolved · approve) | 35 | 135s |
