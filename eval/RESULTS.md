# WarRoom eval results

Generated 2026-12-05T22:32:34.781Z · mode `standard` · 10 runs · models: smart `gemini-3.5-flash`, fast `gemini-3.5-flash-lite`

| Metric | Value |
| --- | --- |
| runs | 10 |
| completed | 10 |
| rootCauseAccuracy | 100% |
| serviceAccuracy | 100% |
| meanEvidenceRecall | 0.83 |
| meanCitationPrecision | 1.00 |
| medianDurationS | 90 |
| meanLlmCalls | 21.1 |

| Scenario | Seed | Status | Reported root cause | Correct | Evidence recall | Citations valid | Causality | LLM calls | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts | 200 | completed | payments-svc · code_regression · C-5247 | ✅ | 1.00 | 1.00 | ok | 17 | 56s |
| checkout-timeouts | 201 | completed | payments-svc · code_regression · C-9497 | ✅ | 1.00 | 1.00 | ok | 19 | 104s |
| slow-product-pages | 200 | completed | inventory-svc · config_change · C-1408 | ✅ | 0.75 | 1.00 | ok | 15 | 76s |
| slow-product-pages | 201 | completed | inventory-svc · config_change · C-5093 | ✅ | 0.75 | 1.00 | ok | 38 | 164s |
| payment-auth-failures | 200 | completed | payments-svc · secret_or_credential · C-7844 | ✅ | 0.75 | 1.00 | ok | 19 | 65s |
| payment-auth-failures | 201 | completed | payments-svc · secret_or_credential · C-2289 | ✅ | 0.75 | 1.00 | ok | 22 | 90s |
| orders-intermittent-503 | 200 | completed | orders-svc · code_regression · C-1503 | ✅ | 1.00 | 1.00 | ok | 20 | 95s |
| orders-intermittent-503 | 201 | completed | orders-svc · resource_exhaustion · C-8024 | ✅ | 1.00 | 1.00 | ok | 18 | 77s |
| checkout-provider-errors | 200 | completed | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | 20 | 80s |
| checkout-provider-errors | 201 | completed | payment-provider · dependency_failure | ✅ | 0.67 | 1.00 | n/a | 23 | 95s |
