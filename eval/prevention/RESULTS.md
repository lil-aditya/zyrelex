# Prevention backtest

For each of 32 recorded runs (`eval/results.json`, `eval/ablation/closed-loop/results.json`), `scripts/eval-prevention.ts` takes the root-cause service the report named and writes the detection rule the shipped code would propose. No model calls.

A rule is chosen on the investigated incident only, among rules that never page on 12 calibration windows of normal traffic or in the incident's own first 20 minutes, and whose condition holds from the page to the alert. It is then tested on data it was never chosen on: 5 fresh recurrences of the same failure (other seeds of the twin) and 24 other normal windows (36 h per rule).

| | With the run's diagnosis | Control: alerting service only |
| --- | --- | --- |
| Rule found | 32 of 32 | 28 of 32 |
| Early warning on the incident (≥ 10 min before the alert) | **8 of 32** | 0 of 32 |
| Median lead on the incident | 2 min | 2 min |
| Held-out recurrences paged before their alert | 160 of 160 | 140 of 160 |
| Held-out recurrences warned ≥ 10 min early | **40 of 160** | 0 of 160 |
| False pages on held-out normal traffic | 0 in 1152 h | 0 in 1008 h |

Early warnings exist for `orders-intermittent-503`, `orders-db-disk-full`. The other incident types give no warning in the metrics: the rule pages a minute or three before the existing alert because it watches the right service, not because it saw it coming. For those, prevention has to come from the change side.

| Run | Diagnosis (from the run) | Rule | This incident | Recurrences caught early (median lead) | False pages | Alerting service only |
| --- | --- | --- | --- | --- | --- | --- |
| checkout-timeouts 200 | payments-svc | `payments-svc latency_p50_ms > 340 ms for 2 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| checkout-timeouts 201 | payments-svc | `payments-svc latency_p50_ms > 340 ms for 2 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| slow-product-pages 200 | inventory-svc | `inventory-svc latency_p50_ms > 22 ms for 2 min` | 3 min | 5/5 (3 min) | 0/24 | 2 min |
| slow-product-pages 201 | inventory-svc | `inventory-svc latency_p50_ms > 22 ms for 2 min` | 3 min | 5/5 (3 min) | 0/24 | 2 min |
| payment-auth-failures 200 | payments-svc | `payments-svc error_rate > 1.2% for 2 min` | 1 min | 5/5 (1 min) | 0/24 | 1 min |
| payment-auth-failures 201 | payments-svc | `payments-svc error_rate > 1.2% for 2 min` | 1 min | 5/5 (1 min) | 0/24 | 1 min |
| orders-intermittent-503 200 | orders-svc | `orders-svc memory_mb > 600 MiB for 2 min` | 37 min | 5/5 (35 min) | 0/24 | none |
| orders-intermittent-503 201 | orders-svc | `orders-svc memory_mb > 630 MiB for 1 min` | 36 min | 5/5 (36 min) | 0/24 | none |
| checkout-provider-errors 200 | payment-provider | `payment-provider probe_latency_ms > 470 ms for 2 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| checkout-provider-errors 201 | payment-provider | `payment-provider probe_latency_ms > 470 ms for 2 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| flash-sale-capacity 200 | catalog-svc | `catalog-svc latency_p50_ms > 45 ms for 1 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| flash-sale-capacity 201 | catalog-svc | `catalog-svc latency_p50_ms > 45 ms for 1 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| cert-expiry 200 | inventory-svc | `catalog-svc error_rate > 1.1% for 2 min` | 1 min | 5/5 (1 min) | 0/24 | 1 min |
| cert-expiry 201 | inventory-svc | `catalog-svc error_rate > 1.1% for 2 min` | 1 min | 5/5 (1 min) | 0/24 | 1 min |
| orders-db-disk-full 200 | orders-db | `orders-db disk_used_pct > 69% for 2 min` | 37 min | 5/5 (36 min) | 0/24 | 1 min |
| orders-db-disk-full 201 | orders-db | `orders-db disk_used_pct > 65% for 1 min` | 43 min | 5/5 (41 min) | 0/24 | 1 min |
| checkout-timeouts 300 | payments-svc | `payments-svc latency_p50_ms > 340 ms for 2 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| checkout-timeouts 301 | payments-svc | `payments-svc latency_p50_ms > 340 ms for 2 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| slow-product-pages 300 | inventory-svc | `inventory-svc latency_p50_ms > 22 ms for 2 min` | 3 min | 5/5 (3 min) | 0/24 | 2 min |
| slow-product-pages 301 | inventory-svc | `inventory-svc latency_p50_ms > 22 ms for 2 min` | 3 min | 5/5 (3 min) | 0/24 | 2 min |
| payment-auth-failures 300 | payments-svc | `payments-svc error_rate > 1.2% for 2 min` | 1 min | 5/5 (1 min) | 0/24 | 1 min |
| payment-auth-failures 301 | payments-svc | `payments-svc error_rate > 1.2% for 2 min` | 1 min | 5/5 (1 min) | 0/24 | 1 min |
| orders-intermittent-503 300 | orders-svc | `orders-svc memory_mb > 630 MiB for 1 min` | 34 min | 5/5 (36 min) | 0/24 | none |
| orders-intermittent-503 301 | orders-svc | `orders-svc memory_mb > 630 MiB for 1 min` | 36 min | 5/5 (36 min) | 0/24 | none |
| checkout-provider-errors 300 | payment-provider | `payment-provider probe_latency_ms > 470 ms for 2 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| checkout-provider-errors 301 | payment-provider | `payment-provider probe_latency_ms > 470 ms for 2 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| flash-sale-capacity 300 | catalog-svc | `catalog-svc latency_p50_ms > 45 ms for 1 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| flash-sale-capacity 301 | catalog-svc | `catalog-svc latency_p50_ms > 45 ms for 1 min` | 2 min | 5/5 (2 min) | 0/24 | 2 min |
| cert-expiry 300 | inventory-svc | `catalog-svc error_rate > 1.1% for 2 min` | 1 min | 5/5 (1 min) | 0/24 | 1 min |
| cert-expiry 301 | inventory-svc | `catalog-svc error_rate > 1.1% for 2 min` | 1 min | 5/5 (1 min) | 0/24 | 1 min |
| orders-db-disk-full 300 | orders-db | `orders-db disk_used_pct > 64% for 2 min` | 43 min | 5/5 (41 min) | 0/24 | 1 min |
| orders-db-disk-full 301 | orders-db | `orders-db disk_used_pct > 64% for 2 min` | 43 min | 5/5 (41 min) | 0/24 | 1 min |

Lead = minutes before the alert that actually fired. The twin's normal traffic shares the platform, load curve and noise model with the incidents, so these numbers say the rule is specific to the failure, not that it would survive a real production's seasonality.
