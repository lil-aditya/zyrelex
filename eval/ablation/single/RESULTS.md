# WarRoom eval results

Generated 2026-12-29T08:28:08.073Z · **single-agent baseline** · mode `standard` · memory off · 16 runs · models: smart `gemini-3.5-flash-lite`, fast `gemini-3.5-flash-lite`

| Metric | Value |
| --- | --- |
| runs | 16 |
| completed | 16 |
| rootCauseAccuracy | 94% |
| serviceAccuracy | 100% |
| recommendedFixResolves | 0% |
| meanEvidenceRecall | 0.78 |
| meanCitationPrecision | 1.00 |
| medianDurationS | 30 |
| meanLlmCalls | 5.5 |
| meanCacheHits | 0.0 |

| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 300 | payments-svc · code_regression · C-8735 | ✅ | 1.00 | 1.00 | ok | — | 6 | 11s |
| checkout-timeouts | 301 | payments-svc · code_regression · C-2817 | ✅ | 1.00 | 1.00 | ok | — | 3 | 18s |
| slow-product-pages | 300 | inventory-svc · config_change · C-6825 | ✅ | 0.75 | 1.00 | ok | — | 4 | 24s |
| slow-product-pages | 301 | inventory-svc · config_change · C-8260 | ✅ | 0.75 | 1.00 | ok | — | 3 | 18s |
| payment-auth-failures | 300 | payments-svc · secret_or_credential · C-3766 | ✅ | 0.75 | 1.00 | ok | — | 6 | 11s |
| payment-auth-failures | 301 | payments-svc · secret_or_credential · C-2291 | ✅ | 0.75 | 1.00 | ok | — | 6 | 36s |
| orders-intermittent-503 | 300 | orders-svc · code_regression · C-8330 | ✅ | 1.00 | 1.00 | ok | — | 5 | 30s |
| orders-intermittent-503 | 301 | orders-svc · code_regression · C-5789 | ✅ | 0.75 | 1.00 | ok | — | 5 | 30s |
| checkout-provider-errors | 300 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | — | 7 | 72s |
| checkout-provider-errors | 301 | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | — | 6 | 11s |
| flash-sale-capacity | 300 | catalog-svc · capacity · C-3389 | ✅ | 0.75 | 1.00 | ok | — | 9 | 57s |
| flash-sale-capacity | 301 | catalog-svc · config_change · C-8664 | ✅ | 0.50 | 1.00 | ok | — | 8 | 44s |
| cert-expiry | 300 | inventory-svc · infrastructure | ✅ | 1.00 | 1.00 | n/a | — | 6 | 35s |
| cert-expiry | 301 | inventory-svc · config_change | ❌ | 0.67 | 1.00 | n/a | — | 6 | 36s |
| orders-db-disk-full | 300 | orders-db · config_change · C-3341 | ✅ | 0.50 | 1.00 | ok | — | 4 | 12s |
| orders-db-disk-full | 301 | orders-db · config_change · C-6707 | ✅ | 1.00 | 1.00 | ok | — | 4 | 23s |
